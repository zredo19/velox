use crate::connectors::runtime::BackendStats; // == Lane Q ==
use crate::domain::config::velox_config_dir;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::McpBackendStatus;
use crate::mcp::config::{config_fingerprint, McpBackendConfig};
use crate::pty::job_object::ProcessJobObject;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use tokio::task::JoinHandle;

static SCHEMA_CACHE_LOCK: OnceLock<StdMutex<()>> = OnceLock::new();
static NEXT_SCHEMA_TMP_ID: AtomicU64 = AtomicU64::new(1);

const CACHED_METHODS: &[&str] = &[
    "initialize",
    "tools/list",
    "resources/list",
    "resources/templates/list",
    "prompts/list",
    "server/discover",
];

/// Used for the gateway's own `initialize` when no client ever negotiated a version.
const FALLBACK_PROTOCOL_VERSION: &str = "2024-11-05";

/// The gateway's own handshake and the lists never need longer, whatever `timeoutMs` allows a
/// tool call.
const MAX_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(120);

const INVALID_REQUEST: i64 = -32600;
const INVALID_PARAMS: i64 = -32602;

/// JSON-RPC code for a request the client cancelled (as in LSP).
const REQUEST_CANCELLED: i64 = -32800;

/// JSON-RPC "Method not found", sent back for server→client requests (roots, sampling,
/// elicitation): one shared process cannot ask "the" client, there are several.
const METHOD_NOT_FOUND: i64 = -32601;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct CachedBackendEntry {
    fingerprint: String,
    methods: HashMap<String, Value>,
}

pub(crate) type DiskSchemaCache = HashMap<String, CachedBackendEntry>;

/// Default location of the persisted schema cache (`%APPDATA%\velox\mcp-schema-cache.json`).
pub fn default_schema_cache_path() -> PathBuf {
    velox_config_dir().join("mcp-schema-cache.json")
}

/// Reads the schema cache at `path`; `None` (tests, cache disabled) yields an empty cache.
pub(crate) fn load_schema_cache_from_disk(path: Option<&Path>) -> DiskSchemaCache {
    let Some(path) = path else {
        return HashMap::new();
    };
    let Ok(raw) = std::fs::read_to_string(path) else {
        return HashMap::new();
    };
    serde_json::from_str::<DiskSchemaCache>(&raw).unwrap_or_default()
}

fn cached_methods_from_store(
    store: &DiskSchemaCache,
    name: &str,
    fingerprint: &str,
) -> HashMap<String, Value> {
    match store.get(name) {
        Some(entry) if entry.fingerprint == fingerprint => entry.methods.clone(),
        _ => HashMap::new(),
    }
}

fn persist_cached_methods(
    path: &Path,
    name: &str,
    fingerprint: &str,
    methods: &HashMap<String, Value>,
) {
    let _guard = SCHEMA_CACHE_LOCK
        .get_or_init(|| StdMutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut store: DiskSchemaCache = std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();

    store.insert(
        name.to_string(),
        CachedBackendEntry {
            fingerprint: fingerprint.to_string(),
            methods: methods.clone(),
        },
    );

    if let Ok(serialized) = serde_json::to_string_pretty(&store) {
        let seq = NEXT_SCHEMA_TMP_ID.fetch_add(1, Ordering::Relaxed);
        let tmp = PathBuf::from(format!(
            "{}.{}.{seq}.tmp",
            path.display(),
            std::process::id()
        ));
        let write_ok = (|| -> std::io::Result<()> {
            let mut file = std::fs::File::create(&tmp)?;
            file.write_all(serialized.as_bytes())?;
            file.sync_all()?;
            drop(file);
            std::fs::rename(&tmp, path)?;
            Ok(())
        })();
        if write_ok.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

/* ---- Transport -------------------------------------------------------------------------- */

pub(crate) type BoxedWriter = Box<dyn AsyncWrite + Send + Unpin>;
pub(crate) type BoxedReader = Box<dyn AsyncRead + Send + Unpin>;

/// A freshly started backend: its stdio pipes plus the OS handles needed to stop it.
/// Tests build one from in-memory `tokio::io::duplex` pipes with no process at all.
pub(crate) struct SpawnedTransport {
    pub writer: BoxedWriter,
    pub reader: BoxedReader,
    pub child: Option<Child>,
    pub job: Option<Arc<ProcessJobObject>>,
    pub pid: Option<u32>,
    // == Lane Q == stderr goes to the connector log; `secrets` are the values the process got,
    // so the log can redact them.
    pub stderr: Option<BoxedReader>,
    pub secrets: Vec<String>,
}

pub(crate) type SpawnFn = Arc<dyn Fn() -> VeloxResult<SpawnedTransport> + Send + Sync>;

type PendingMap = HashMap<u64, oneshot::Sender<Value>>;
type NotificationHook = Arc<dyn Fn(&str) + Send + Sync>;

enum RequestError {
    /// No answer in time. The shared process stays alive: other clients may be using it.
    Timeout,
    /// The pipe broke or the process stopped: the connection is unusable.
    Closed(String),
}

impl From<RequestError> for VeloxError {
    fn from(err: RequestError) -> Self {
        match err {
            RequestError::Timeout => VeloxError::Mcp("MCP backend request timed out".to_string()),
            RequestError::Closed(msg) => VeloxError::Mcp(msg),
        }
    }
}

/// One running backend process shared by every client of the gateway.
///
/// A single reader task owns stdout and routes each response to the `oneshot` registered under
/// its wire id, so requests from different clients run concurrently. Writes are serialized by
/// the `writer` lock (one JSON line at a time); nothing else is held while a request waits.
struct Connection {
    pid: Option<u32>,
    writer: Arc<AsyncMutex<BoxedWriter>>,
    pending: Arc<StdMutex<PendingMap>>,
    closed: Arc<AtomicBool>,
    child: StdMutex<Option<Child>>,
    job: Option<Arc<ProcessJobObject>>,
    reader_task: StdMutex<Option<JoinHandle<()>>>,
    /// The backend's answer to the one `initialize` this process receives.
    init_response: OnceLock<Value>,
}

impl Connection {
    fn start(transport: SpawnedTransport, on_notification: NotificationHook) -> Arc<Self> {
        let writer = Arc::new(AsyncMutex::new(transport.writer));
        let pending: Arc<StdMutex<PendingMap>> = Arc::new(StdMutex::new(HashMap::new()));
        let closed = Arc::new(AtomicBool::new(false));

        let reader_task = tokio::spawn(read_loop(
            transport.reader,
            Arc::clone(&writer),
            Arc::clone(&pending),
            Arc::clone(&closed),
            on_notification,
        ));

        Arc::new(Self {
            pid: transport.pid,
            writer,
            pending,
            closed,
            child: StdMutex::new(transport.child),
            job: transport.job,
            reader_task: StdMutex::new(Some(reader_task)),
            init_response: OnceLock::new(),
        })
    }

    fn is_alive(&self) -> bool {
        if self.closed.load(Ordering::Acquire) {
            return false;
        }
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        match child.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(None)),
            None => true,
        }
    }

    fn is_initialized(&self) -> bool {
        self.init_response.get().is_some()
    }

    /// Stops the process tree and fails every pending request. Never blocks.
    fn shutdown(&self) {
        self.closed.store(true, Ordering::Release);
        if let Some(task) = self
            .reader_task
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            task.abort();
        }
        // Dropping the senders wakes every waiter with an error.
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        if let Some(job) = &self.job {
            let _ = job.terminate();
        }
        if let Some(mut child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = child.start_kill();
        }
    }

    async fn write(&self, payload: &Value) -> Result<(), RequestError> {
        let res = write_json_line(&self.writer, payload).await;
        if let Err(err) = &res {
            self.closed.store(true, Ordering::Release);
            return Err(RequestError::Closed(err.to_string()));
        }
        Ok(())
    }

    /// Sends `payload` (its `id` already set to `wire_id`) and waits for the matching response.
    async fn request(
        &self,
        payload: &Value,
        wire_id: u64,
        timeout: Duration,
    ) -> Result<Value, RequestError> {
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(wire_id, tx);

        if let Err(err) = self.write(payload).await {
            self.forget(wire_id);
            return Err(err);
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(response)) => Ok(response),
            Ok(Err(_)) => Err(RequestError::Closed(
                "MCP backend stopped before responding".to_string(),
            )),
            Err(_) => {
                self.forget(wire_id);
                // Best effort: let the server drop the work. The process itself stays up.
                let cancel = json!({
                    "jsonrpc": "2.0",
                    "method": "notifications/cancelled",
                    "params": { "requestId": wire_id, "reason": "Velox gateway timeout" }
                });
                let _ = self.write(&cancel).await;
                Err(RequestError::Timeout)
            }
        }
    }

    /// Passes a client's cancellation on and ends its request, answered or not.
    async fn cancel(&self, wire_id: u64, reason: Option<Value>) {
        let waiter = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&wire_id);
        let Some(waiter) = waiter else {
            return;
        };
        let mut params = json!({ "requestId": wire_id });
        if let Some(reason) = reason {
            params["reason"] = reason;
        }
        let _ = self
            .write(&json!({
                "jsonrpc": "2.0",
                "method": "notifications/cancelled",
                "params": params,
            }))
            .await;
        let _ = waiter.send(json!({
            "jsonrpc": "2.0",
            "id": wire_id,
            "error": { "code": REQUEST_CANCELLED, "message": "Request cancelled" },
        }));
    }

    fn forget(&self, wire_id: u64) {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&wire_id);
    }
}

async fn write_json_line(writer: &AsyncMutex<BoxedWriter>, payload: &Value) -> VeloxResult<()> {
    let mut line = serde_json::to_string(payload)?;
    line.push('\n');
    let mut w = writer.lock().await;
    w.write_all(line.as_bytes())
        .await
        .map_err(|e| VeloxError::Mcp(format!("MCP stdin write failed: {e}")))?;
    w.flush()
        .await
        .map_err(|e| VeloxError::Mcp(format!("MCP stdin flush failed: {e}")))?;
    Ok(())
}

/// Owns the backend's stdout for the lifetime of the process.
async fn read_loop(
    reader: BoxedReader,
    writer: Arc<AsyncMutex<BoxedWriter>>,
    pending: Arc<StdMutex<PendingMap>>,
    closed: Arc<AtomicBool>,
    on_notification: NotificationHook,
) {
    let mut lines = BufReader::new(reader);
    let mut buf: Vec<u8> = Vec::new();
    loop {
        buf.clear();
        match lines.read_until(b'\n', &mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        // Servers sometimes print logs to stdout: anything that is not JSON is skipped.
        let Ok(message) = serde_json::from_slice::<Value>(&buf) else {
            continue;
        };
        match message {
            Value::Array(batch) => {
                for item in batch {
                    route_incoming(item, &writer, &pending, &on_notification);
                }
            }
            other => route_incoming(other, &writer, &pending, &on_notification),
        }
    }
    closed.store(true, Ordering::Release);
    pending.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

fn route_incoming(
    message: Value,
    writer: &Arc<AsyncMutex<BoxedWriter>>,
    pending: &StdMutex<PendingMap>,
    on_notification: &NotificationHook,
) {
    let method = message.get("method").and_then(Value::as_str);
    let id = message.get("id").filter(|id| !id.is_null());
    match (method, id) {
        // Server → client request. Answer it so the server never hangs waiting for a client.
        (Some(method), Some(id)) => {
            let reply = if method == "ping" {
                json!({ "jsonrpc": "2.0", "id": id, "result": {} })
            } else {
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {
                        "code": METHOD_NOT_FOUND,
                        "message": format!(
                            "{method} is not supported: this server is shared by several clients through the Velox gateway"
                        )
                    }
                })
            };
            // Written from a separate task so a full stdin pipe can never stall stdout reading.
            let writer = Arc::clone(writer);
            tokio::spawn(async move {
                let _ = write_json_line(&writer, &reply).await;
            });
        }
        (Some(method), None) => on_notification(method),
        (None, Some(id)) => {
            if let Some(wire_id) = id.as_u64() {
                let tx = pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&wire_id);
                if let Some(tx) = tx {
                    let _ = tx.send(message);
                }
            }
        }
        (None, None) => {}
    }
}

/* ---- Backend ---------------------------------------------------------------------------- */

/// Fast-path state protected by a synchronous mutex and NEVER held across `.await`.
struct BackendMeta {
    conn: Option<Arc<Connection>>,
    in_flight: usize,
    last_used_instant: Option<Instant>,
    last_used_at: Option<DateTime<Utc>>,
    schema_cache: HashMap<String, Value>,
    /// Bumped by every `list_changed` invalidation, so a list response that was in flight
    /// while the server announced a change is not cached as current.
    cache_epoch: u64,
    next_internal_id: u64,
    /// Client request id (as JSON) → wire id, for backends with a single client.
    client_calls: HashMap<String, u64>,
}

struct InFlightGuard<'a> {
    meta: &'a StdMutex<BackendMeta>,
    client_id: Option<String>,
}

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        let mut guard = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        guard.in_flight = guard.in_flight.saturating_sub(1);
        if let Some(id) = &self.client_id {
            guard.client_calls.remove(id);
        }
        guard.last_used_instant = Some(Instant::now());
        guard.last_used_at = Some(Utc::now());
    }
}

/// On-demand stdio MCP backend shared by every gateway client, with persistent schema caching
/// and idle scale-to-zero.
///
/// - One process and one `initialize` per process; later client `initialize` calls are answered
///   from the stored response.
/// - Requests from different clients run concurrently (responses routed by wire id).
/// - Server→client requests get `-32601`; a timeout fails only that request.
pub struct StdioMcpBackend {
    name: String,
    config: McpBackendConfig,
    fingerprint: String,
    cache_path: Option<PathBuf>,
    meta: Arc<StdMutex<BackendMeta>>,
    /// Serializes spawning and the `initialize` handshake. Never held while a request waits.
    start_lock: AsyncMutex<()>,
    spawner: SpawnFn,
    /// Serves one session only, so request ids are unique and cancellations can be forwarded.
    single_client: bool,
    /// Name shown to the user and used to address this backend; `name` keys its cache.
    label: String,
    // == Lane Q == call counters, health and logs (atomics on the hot path).
    stats: Arc<BackendStats>,
}

impl StdioMcpBackend {
    pub fn new(name: String, config: McpBackendConfig) -> Self {
        let cache_path = Some(default_schema_cache_path());
        let disk_cache = load_schema_cache_from_disk(cache_path.as_deref());
        Self::new_with_schema_cache(name, config, &disk_cache, cache_path)
    }

    /// `cache_path: None` keeps the schema cache in memory only.
    pub(crate) fn new_with_schema_cache(
        name: String,
        config: McpBackendConfig,
        disk_cache: &DiskSchemaCache,
        cache_path: Option<PathBuf>,
    ) -> Self {
        let spawn_name = name.clone();
        let spawn_config = config.clone();
        let spawner: SpawnFn = Arc::new(move || spawn_stdio_process(&spawn_name, &spawn_config));
        Self::with_spawner(name, config, disk_cache, cache_path, spawner)
    }

    pub(crate) fn with_spawner(
        name: String,
        config: McpBackendConfig,
        disk_cache: &DiskSchemaCache,
        cache_path: Option<PathBuf>,
        spawner: SpawnFn,
    ) -> Self {
        let fingerprint = config_fingerprint(&config);
        let schema_cache = cached_methods_from_store(disk_cache, &name, &fingerprint);
        Self {
            label: name.clone(),
            name,
            config,
            fingerprint,
            cache_path,
            meta: Arc::new(StdMutex::new(BackendMeta {
                conn: None,
                in_flight: 0,
                last_used_instant: None,
                last_used_at: None,
                schema_cache,
                cache_epoch: 0,
                next_internal_id: 1,
                client_calls: HashMap::new(),
            })),
            start_lock: AsyncMutex::new(()),
            spawner,
            single_client: false,
            stats: Arc::new(BackendStats::new()),
        }
    }

    /// Dedicates this backend to one session, shown as `label`.
    pub(crate) fn for_single_client(mut self, label: String) -> Self {
        self.single_client = true;
        self.label = label;
        self
    }

    pub(crate) fn label(&self) -> &str {
        &self.label
    }

    pub fn config(&self) -> &McpBackendConfig {
        &self.config
    }

    // == Lane Q ==
    /// Shares `stats` (kept by backend name in `connectors::runtime`) with this backend.
    pub(crate) fn with_stats(mut self, stats: Arc<BackendStats>) -> Self {
        self.stats = stats;
        self
    }

    pub fn stats(&self) -> &Arc<BackendStats> {
        &self.stats
    }

    /// Starts the process (and its `initialize`) now instead of on the next request.
    pub async fn wake(&self) -> VeloxResult<()> {
        self.ensure_ready(None).await.map(|_| ())
    }

    /// Drops the connection if its process died while idle (cheap, never blocks).
    fn prune_dead(&self) {
        let dead = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            match meta.conn.as_ref() {
                Some(conn) if !conn.is_alive() => meta.conn.take(),
                _ => None,
            }
        };
        if let Some(dead) = dead {
            tracing::info!(
                backend = %self.name,
                pid = ?dead.pid,
                "Detected crashed MCP backend; clearing stale process state"
            );
            dead.shutdown();
            self.stats.process_stopped("The process exited on its own"); // == Lane Q ==
        }
    }

    /// The live connection, if any (initialized or not).
    fn live_connection(&self) -> Option<Arc<Connection>> {
        self.prune_dead();
        self.meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .conn
            .clone()
    }

    /// Removes `conn` if it is still the current connection, then stops it.
    fn discard_connection(&self, conn: &Arc<Connection>) {
        let was_current = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            if meta
                .conn
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, conn))
            {
                meta.conn = None;
                true
            } else {
                false
            }
        };
        conn.shutdown();
        if was_current {
            self.stats.process_stopped("Stopped after the connection broke"); // == Lane Q ==
        }
    }

    pub fn pid(&self) -> Option<u32> {
        self.prune_dead();
        self.meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .conn
            .as_ref()
            .and_then(|c| c.pid)
    }

    pub fn status(&self, memory_mb: f64) -> McpBackendStatus {
        self.prune_dead();
        self.status_snapshot(memory_mb)
    }

    /// Reads status from `meta` without re-checking the process (for callers that already pruned).
    pub(crate) fn status_snapshot(&self, memory_mb: f64) -> McpBackendStatus {
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let running = meta.conn.is_some();
        let pid = meta.conn.as_ref().and_then(|c| c.pid);
        let remaining_idle_ms = if running && self.config.idle_ms > 0 {
            let elapsed = meta
                .last_used_instant
                .map(|t| t.elapsed().as_millis() as u64)
                .unwrap_or(0);
            Some(self.config.idle_ms.saturating_sub(elapsed))
        } else {
            None
        };

        McpBackendStatus {
            name: self.label.clone(),
            running,
            pid,
            memory_mb: if running { memory_mb } else { 0.0 },
            idle_ms: self.config.idle_ms,
            remaining_idle_ms,
            in_flight: meta.in_flight,
            cached_methods: meta.schema_cache.len(),
            last_used_at: meta.last_used_at.map(|t| t.to_rfc3339()),
        }
    }

    /// Terminate the active child process tree, returning the backend to its 0 MB sleeping state.
    /// Requests still waiting on it fail right away instead of hanging until their timeout.
    pub async fn sleep(&self) {
        self.stop();
    }

    /// `sleep` for synchronous callers. Never blocks.
    pub(crate) fn stop(&self) {
        let victim = self
            .meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .conn
            .take();
        if let Some(conn) = victim {
            tracing::info!(backend = %self.name, pid = ?conn.pid, "Scaling MCP backend to zero");
            conn.shutdown();
            self.stats.process_stopped("Stopped"); // == Lane Q ==
        }
    }

    /// Reap this backend if `idle_ms > 0`, nothing is in flight and the idle time has elapsed.
    /// The check and the removal happen under one lock, so a request that is starting either
    /// keeps the process alive (`in_flight > 0`) or spawns a fresh one.
    pub async fn reap_if_idle(&self) -> bool {
        if self.config.idle_ms == 0 {
            return false;
        }
        let victim = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            let Some(conn) = meta.conn.as_ref() else {
                return false;
            };
            let idle = meta.in_flight == 0
                && meta
                    .last_used_instant
                    .is_some_and(|t| t.elapsed().as_millis() as u64 >= self.config.idle_ms);
            if conn.is_alive() && !idle {
                return false;
            }
            meta.conn.take()
        };
        if let Some(conn) = victim {
            tracing::info!(backend = %self.name, pid = ?conn.pid, "Scaling idle MCP backend to zero");
            conn.shutdown();
            self.stats.process_stopped("Stopped after being idle (starts again on the next call)"); // == Lane Q ==
        }
        true
    }

    /// Handle a single JSON-RPC 2.0 message from one gateway client.
    pub async fn handle_jsonrpc(&self, body: Value) -> VeloxResult<Option<Value>> {
        // == Lane Q == count agents' tool calls (atomics only, no lock on success).
        let is_tool_call = body.get("method").and_then(Value::as_str) == Some("tools/call")
            && body.get("id").is_some_and(|id| !id.is_null());
        if !is_tool_call {
            return self.forward_jsonrpc(body).await;
        }
        let started = Instant::now();
        let result = self.forward_jsonrpc(body).await;
        let latency_ms = started.elapsed().as_millis() as u64;
        let error = match &result {
            Ok(Some(response)) => crate::connectors::tools::call_error(response),
            Ok(None) => None,
            Err(err) => Some(err.to_string()),
        };
        self.stats.record_call(latency_ms, error.as_deref());
        result
    }

    async fn forward_jsonrpc(&self, body: Value) -> VeloxResult<Option<Value>> {
        let req_id = body.get("id").filter(|id| !id.is_null()).cloned();
        let method = body
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        // Client notifications (initialized, cancelled, roots changed) are not forwarded: the
        // process has a single gateway-owned session and must not wake up for them. A message
        // with an id but no method would be a client's answer to a server request, which the
        // gateway never forwards either.
        let Some(req_id) = req_id else {
            // With a single client its cancellations are unambiguous: they must stop the work.
            if self.single_client && method == "notifications/cancelled" {
                self.cancel_client_call(&body).await;
            }
            return Ok(None);
        };
        if method.is_empty() {
            return Ok(None);
        }

        // Liveness check of the gateway itself: never wakes the backend.
        if method == "ping" {
            return Ok(Some(
                json!({ "jsonrpc": "2.0", "id": req_id, "result": {} }),
            ));
        }

        let cacheable = is_cacheable_request(&method, &body);
        if cacheable {
            if let Some(cached) = self.cached_response(&method, &req_id) {
                return Ok(Some(cached));
            }
        }

        {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.in_flight = meta.in_flight.saturating_add(1);
        }
        let _in_flight_guard = InFlightGuard {
            meta: &self.meta,
            client_id: self.single_client.then(|| req_id.to_string()),
        };

        let client_init = (method == "initialize").then(|| body.get("params").cloned());
        let conn = self.ensure_ready(client_init.flatten().as_ref()).await?;

        if method == "initialize" {
            let mut response = conn.init_response.get().cloned().ok_or_else(|| {
                VeloxError::Mcp(format!("MCP backend {} is not initialized", self.name))
            })?;
            set_id(&mut response, req_id);
            return Ok(Some(response));
        }

        let (wire_id, epoch) = self.next_wire_id_and_epoch();
        let mut forwarded = body;
        set_id(&mut forwarded, Value::from(wire_id));
        if self.single_client {
            self.meta
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .client_calls
                .insert(req_id.to_string(), wire_id);
        }

        let timeout = if cacheable {
            self.timeout().min(MAX_HANDSHAKE_TIMEOUT)
        } else {
            self.timeout()
        };
        match conn.request(&forwarded, wire_id, timeout).await {
            Ok(mut response) => {
                set_id(&mut response, req_id);
                if cacheable && is_lasting_answer(&method, &response) {
                    self.store_in_cache_if_fresh(&method, &response, epoch);
                }
                Ok(Some(response))
            }
            Err(RequestError::Timeout) => Err(RequestError::Timeout.into()),
            Err(closed) => {
                // Broken pipe or dead process: the next request respawns cleanly.
                self.discard_connection(&conn);
                Err(closed.into())
            }
        }
    }

    async fn cancel_client_call(&self, notification: &Value) {
        let Some(client_id) = notification.pointer("/params/requestId") else {
            return;
        };
        let (conn, wire_id) = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            let wire_id = meta.client_calls.remove(&client_id.to_string());
            (meta.conn.clone(), wire_id)
        };
        if let (Some(conn), Some(wire_id)) = (conn, wire_id) {
            let reason = notification.pointer("/params/reason").cloned();
            conn.cancel(wire_id, reason).await;
        }
    }

    fn timeout(&self) -> Duration {
        Duration::from_millis(self.config.timeout_ms.max(1_000))
    }

    fn cached_response(&self, method: &str, req_id: &Value) -> Option<Value> {
        let mut cached = self
            .meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .schema_cache
            .get(method)
            .cloned()?;
        set_id(&mut cached, req_id.clone());
        Some(cached)
    }

    /// Returns an initialized connection, spawning the process and running the single
    /// `initialize` handshake if needed. Concurrent callers wait for the same handshake.
    async fn ensure_ready(&self, client_init: Option<&Value>) -> VeloxResult<Arc<Connection>> {
        if let Some(conn) = self.live_connection() {
            if conn.is_initialized() {
                return Ok(conn);
            }
        }

        let _start = self.start_lock.lock().await;
        let conn = match self.live_connection() {
            Some(conn) => conn,
            None => {
                // == Lane Q == lifecycle + stderr into the connector log.
                let mut transport = match (self.spawner)() {
                    Ok(t) => t,
                    Err(err) => {
                        self.stats.start_failed(&err.to_string());
                        return Err(err);
                    }
                };
                self.stats
                    .process_started(transport.pid, std::mem::take(&mut transport.secrets));
                if let Some(stderr) = transport.stderr.take() {
                    tokio::spawn(crate::connectors::runtime::pump_stderr(
                        Arc::clone(&self.stats),
                        stderr,
                    ));
                }
                let conn = Connection::start(transport, self.notification_hook());
                tracing::info!(backend = %self.name, pid = ?conn.pid, "Woke on-demand stdio MCP backend");
                self.meta.lock().unwrap_or_else(|e| e.into_inner()).conn = Some(Arc::clone(&conn));
                conn
            }
        };
        if conn.is_initialized() {
            return Ok(conn);
        }

        let wire_id = self.next_wire_id();
        let init_request = json!({
            "jsonrpc": "2.0",
            "id": wire_id,
            "method": "initialize",
            "params": self.initialize_params(client_init),
        });
        let timeout = self.timeout().min(MAX_HANDSHAKE_TIMEOUT);
        let response = match conn.request(&init_request, wire_id, timeout).await {
            Ok(response) => response,
            Err(err) => {
                // A process that cannot finish its handshake is useless to every client.
                self.discard_connection(&conn);
                let err: VeloxError = err.into();
                self.stats.start_failed(&format!("initialize failed: {err}")); // == Lane Q ==
                return Err(err);
            }
        };
        if let Some(error) = response.get("error") {
            self.discard_connection(&conn);
            let err = VeloxError::Mcp(format!(
                "MCP backend {} rejected initialize: {error}",
                self.name
            ));
            self.stats.start_failed(&err.to_string()); // == Lane Q ==
            return Err(err);
        }
        let initialized = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        if let Err(err) = conn.write(&initialized).await {
            self.discard_connection(&conn);
            let err: VeloxError = err.into();
            self.stats.start_failed(&format!("initialize failed: {err}")); // == Lane Q ==
            return Err(err);
        }
        self.forget_lists_of_another_version(&response);
        self.store_in_cache("initialize", &response);
        let _ = conn.init_response.set(response);
        Ok(conn)
    }

    /// Params for the one `initialize` the process receives. Client capabilities are emptied:
    /// the gateway answers server→client requests (roots, sampling, elicitation) with -32601,
    /// so it must not advertise them.
    fn initialize_params(&self, client_params: Option<&Value>) -> Value {
        let mut params = client_params
            .filter(|p| p.is_object())
            .cloned()
            .unwrap_or_else(|| json!({}));
        let cached_version = self
            .meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .schema_cache
            .get("initialize")
            .and_then(|r| r.pointer("/result/protocolVersion"))
            .cloned();
        if let Some(obj) = params.as_object_mut() {
            obj.insert("capabilities".to_string(), json!({}));
            if !obj.get("protocolVersion").is_some_and(Value::is_string) {
                obj.insert(
                    "protocolVersion".to_string(),
                    cached_version.unwrap_or_else(|| Value::from(FALLBACK_PROTOCOL_VERSION)),
                );
            }
            if !obj.contains_key("clientInfo") {
                obj.insert(
                    "clientInfo".to_string(),
                    json!({ "name": "velox-gateway", "version": env!("CARGO_PKG_VERSION") }),
                );
            }
        }
        params
    }

    fn next_wire_id(&self) -> u64 {
        self.next_wire_id_and_epoch().0
    }

    fn next_wire_id_and_epoch(&self) -> (u64, u64) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let id = meta.next_internal_id;
        meta.next_internal_id = meta.next_internal_id.wrapping_add(1);
        (id, meta.cache_epoch)
    }

    /// An updated server may offer other tools: lists cached from its old version are dropped.
    fn forget_lists_of_another_version(&self, init_response: &Value) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let changed = meta.schema_cache.get("initialize").is_some_and(|cached| {
            cached.pointer("/result/serverInfo") != init_response.pointer("/result/serverInfo")
        });
        if changed {
            meta.schema_cache.clear();
        }
    }

    fn store_in_cache(&self, method: &str, response: &Value) {
        self.meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .schema_cache
            .insert(method.to_string(), response.clone());
        self.schedule_persist();
    }

    /// Caches `response` unless a `list_changed` arrived since the request was sent.
    fn store_in_cache_if_fresh(&self, method: &str, response: &Value, epoch: u64) {
        {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            if meta.cache_epoch != epoch {
                return;
            }
            meta.schema_cache
                .insert(method.to_string(), response.clone());
        }
        self.schedule_persist();
    }

    /// Writes the cache off the async executor. The snapshot is taken when the write runs, so
    /// the last write always carries the newest state.
    fn schedule_persist(&self) {
        schedule_persist(
            self.cache_path.clone(),
            Arc::clone(&self.meta),
            self.name.clone(),
            self.fingerprint.clone(),
        );
    }

    /// `notifications/*/list_changed` from the server invalidates the matching cached lists.
    fn notification_hook(&self) -> NotificationHook {
        let meta = Arc::clone(&self.meta);
        let cache_path = self.cache_path.clone();
        let name = self.name.clone();
        let fingerprint = self.fingerprint.clone();
        Arc::new(move |method: &str| {
            if method == "notifications/tools/list_changed" {
                crate::connectors::tools::forget_tools(&name); // == Lane Q ==
            }
            let stale: &[&str] = match method {
                "notifications/tools/list_changed" => &["tools/list"],
                "notifications/prompts/list_changed" => &["prompts/list"],
                "notifications/resources/list_changed" => {
                    &["resources/list", "resources/templates/list"]
                }
                _ => return,
            };
            let removed = {
                let mut guard = meta.lock().unwrap_or_else(|e| e.into_inner());
                guard.cache_epoch = guard.cache_epoch.wrapping_add(1);
                stale
                    .iter()
                    .filter(|m| guard.schema_cache.remove(**m).is_some())
                    .count()
            };
            if removed > 0 {
                schedule_persist(
                    cache_path.clone(),
                    Arc::clone(&meta),
                    name.clone(),
                    fingerprint.clone(),
                );
            }
        })
    }
}

fn schedule_persist(
    cache_path: Option<PathBuf>,
    meta: Arc<StdMutex<BackendMeta>>,
    name: String,
    fingerprint: String,
) {
    let Some(path) = cache_path else {
        return;
    };
    tokio::task::spawn_blocking(move || {
        let snapshot = meta
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .schema_cache
            .clone();
        persist_cached_methods(&path, &name, &fingerprint, &snapshot);
    });
}

fn set_id(message: &mut Value, id: Value) {
    if let Some(obj) = message.as_object_mut() {
        obj.insert("id".to_string(), id);
    }
}

/// Paginated list calls (`params.cursor`) are never served from or stored in the cache: the
/// cache keeps only the first page of each list.
fn is_cacheable_request(method: &str, body: &Value) -> bool {
    CACHED_METHODS.contains(&method) && body.pointer("/params/cursor").is_none_or(Value::is_null)
}

/// Results, and "this server has no such method": asking again would only wake the process to
/// hear the same. Any other error may be temporary, except for `server/discover`: it asks for a
/// protocol without handshake, which a server the gateway did shake hands with may also turn
/// down as an invalid request.
fn is_lasting_answer(method: &str, response: &Value) -> bool {
    let Some(error) = response.get("error") else {
        return true;
    };
    match error.get("code").and_then(Value::as_i64) {
        Some(METHOD_NOT_FOUND) => true,
        Some(INVALID_REQUEST | INVALID_PARAMS) => method == "server/discover",
        _ => false,
    }
}

/* ---- Process spawning ------------------------------------------------------------------- */

/// Expands `${VAR}` and `${VAR:-default}` like Claude Code does in `mcpServers` entries, so a
/// shared entry behaves as it did in the agent config. Unknown variables without a default are
/// left as written.
pub(crate) fn expand_env_refs(input: &str, lookup: &dyn Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let inner = &after[..end];
        let (var, default) = match inner.split_once(":-") {
            Some((var, default)) => (var, Some(default)),
            None => (inner, None),
        };
        // `${VAR:-default}` also applies the default when VAR is set but empty (shell semantics).
        let value = lookup(var).filter(|v| !(v.is_empty() && default.is_some()));
        match (value, default) {
            (Some(value), _) => out.push_str(&value),
            (None, Some(default)) => out.push_str(default),
            (None, None) => out.push_str(&rest[start..start + 2 + end + 1]),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

/// Resolves a bare command name (`npx`, `uvx`) through `PATH` the way a shell would, including
/// `.cmd`/`.bat` shims, which `CreateProcess` alone does not find.
pub(crate) fn resolve_program(command: &str, path_var: Option<&std::ffi::OsStr>) -> PathBuf {
    let as_path = Path::new(command);
    if cfg!(not(windows)) || as_path.extension().is_some() || as_path.components().count() > 1 {
        return as_path.to_path_buf();
    }
    let Some(path_var) = path_var else {
        return as_path.to_path_buf();
    };
    for dir in std::env::split_paths(path_var) {
        for ext in ["exe", "cmd", "bat", "com"] {
            let candidate = dir.join(format!("{command}.{ext}"));
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    as_path.to_path_buf()
}

/// Command-line arguments as launched. `${VAR}` expands from Velox's own environment only,
/// never from `config.env`: a connector secret lives there, and argv is visible to every
/// process on the machine (`mcp-remote --header Authorization:${X}` expands it itself).
pub(crate) fn spawn_args(
    config: &McpBackendConfig,
    lookup: &dyn Fn(&str) -> Option<String>,
) -> Vec<String> {
    config
        .args
        .iter()
        .map(|a| expand_env_refs(a, lookup))
        .collect()
}

fn spawn_stdio_process(name: &str, config: &McpBackendConfig) -> VeloxResult<SpawnedTransport> {
    let lookup = |var: &str| std::env::var(var).ok();
    // == Lane K == connector secrets (`${secret:…}`) come from the Credential Manager, only here.
    // == Lane Q == the values are also kept (in memory) so the connector log can redact them.
    let secrets = std::cell::RefCell::new(Vec::<String>::new());
    let store = crate::connectors::secrets::system_store();
    let env: Vec<(String, String)> = config
        .env
        .iter()
        .map(|(k, v)| {
            let v = crate::connectors::secrets::resolve_secret_refs(v, &|secret| {
                let value = store.get(secret)?;
                if let Some(value) = &value {
                    secrets.borrow_mut().push(value.clone());
                }
                Ok(value)
            })
            .map_err(|e| VeloxError::Mcp(format!("MCP backend '{name}': {e}")))?;
            Ok((k.clone(), expand_env_refs(&v, &lookup)))
        })
        .collect::<VeloxResult<_>>()?;
    let path_var = env
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
        .map(|(_, v)| std::ffi::OsString::from(v))
        .or_else(|| std::env::var_os("PATH"));
    let program = resolve_program(
        &expand_env_refs(&config.command, &lookup),
        path_var.as_deref(),
    );

    let mut cmd = Command::new(&program);
    cmd.args(spawn_args(config, &lookup));
    if let Some(ref cwd) = config.cwd {
        cmd.current_dir(cwd);
    }
    for (k, v) in &env {
        cmd.env(k, v);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped()); // == Lane Q == drained into the connector log

    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    let mut child = cmd
        .spawn()
        .map_err(|e| VeloxError::Mcp(format!("Failed to spawn MCP backend '{name}': {e}")))?;

    let pid = child.id();
    let job = ProcessJobObject::new().ok().map(Arc::new);
    if let (Some(ref job_obj), Some(p)) = (&job, pid) {
        let _ = job_obj.assign_pid(p);
    }

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| VeloxError::Mcp(format!("MCP backend '{name}' missing stdin")))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| VeloxError::Mcp(format!("MCP backend '{name}' missing stdout")))?;

    let stderr = child.stderr.take().map(|s| Box::new(s) as BoxedReader);

    Ok(SpawnedTransport {
        writer: Box::new(stdin),
        reader: Box::new(stdout),
        child: Some(child),
        job,
        pid,
        stderr,
        secrets: secrets.into_inner(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// What the fake server saw, shared with the test.
    #[derive(Default)]
    struct FakeLog {
        spawns: AtomicUsize,
        initializes: AtomicUsize,
        initialized_notifications: AtomicUsize,
        init_params: StdMutex<Vec<Value>>,
        cancelled: StdMutex<Vec<Value>>,
        tools_list_calls: AtomicUsize,
    }

    /// In-memory MCP server. Tool calls by name:
    /// - `echo`: returns its arguments right away;
    /// - `slow`: answers after 400 ms;
    /// - `hang`: never answers;
    /// - `ask_roots`: sends a `roots/list` request to the client first and returns the error
    ///   code it got back;
    /// - `crash`: closes stdout (the process "dies").
    ///
    /// After `tools/list`, it sends `notifications/tools/list_changed` when `list_changed` is set.
    async fn fake_server(
        reader: tokio::io::DuplexStream,
        writer: tokio::io::DuplexStream,
        log: Arc<FakeLog>,
        list_changed: bool,
    ) {
        let writer = Arc::new(AsyncMutex::new(writer));
        let mut lines = BufReader::new(reader).lines();
        let (roots_tx, roots_rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
        let roots_rx = Arc::new(AsyncMutex::new(roots_rx));

        async fn send(writer: &AsyncMutex<tokio::io::DuplexStream>, v: Value) {
            let mut line = v.to_string();
            line.push('\n');
            let _ = writer.lock().await.write_all(line.as_bytes()).await;
        }

        while let Ok(Some(line)) = lines.next_line().await {
            let msg: Value = serde_json::from_str(&line).expect("gateway sends JSON lines");
            let id = msg.get("id").cloned();
            let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
            match (method, id) {
                ("", Some(_)) => {
                    // Client's answer to our roots/list request.
                    let _ = roots_tx.send(msg.clone());
                }
                ("initialize", Some(id)) => {
                    log.initializes.fetch_add(1, Ordering::SeqCst);
                    log.init_params.lock().unwrap().push(msg["params"].clone());
                    let version = msg["params"]["protocolVersion"].clone();
                    send(
                        &writer,
                        json!({"jsonrpc":"2.0","id":id,"result":{
                            "protocolVersion": version,
                            "capabilities": {"tools": {"listChanged": true}},
                            "serverInfo": {"name": "fake", "version": "1"}
                        }}),
                    )
                    .await;
                }
                ("notifications/initialized", None) => {
                    log.initialized_notifications.fetch_add(1, Ordering::SeqCst);
                }
                ("notifications/cancelled", None) => {
                    log.cancelled.lock().unwrap().push(msg["params"].clone());
                }
                ("prompts/list" | "resources/list" | "server/discover", Some(id)) => {
                    let code = match method {
                        "prompts/list" => -32601,
                        "server/discover" => -32600,
                        _ => -32001,
                    };
                    send(
                        &writer,
                        json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":"no"}}),
                    )
                    .await;
                }
                ("tools/list", Some(id)) => {
                    let n = log.tools_list_calls.fetch_add(1, Ordering::SeqCst) + 1;
                    send(
                        &writer,
                        json!({"jsonrpc":"2.0","id":id,"result":{"tools":[{"name": format!("v{n}")}]}}),
                    )
                    .await;
                    if list_changed {
                        send(
                            &writer,
                            json!({"jsonrpc":"2.0","method":"notifications/tools/list_changed"}),
                        )
                        .await;
                    }
                }
                ("tools/call", Some(id)) => {
                    let tool = msg["params"]["name"].as_str().unwrap_or("").to_string();
                    let args = msg["params"]["arguments"].clone();
                    let writer = Arc::clone(&writer);
                    let roots_rx = Arc::clone(&roots_rx);
                    match tool.as_str() {
                        "crash" => return,
                        "hang" => {}
                        _ => {
                            tokio::spawn(async move {
                                let result = match tool.as_str() {
                                    "slow" => {
                                        tokio::time::sleep(Duration::from_millis(400)).await;
                                        json!({"tool": "slow"})
                                    }
                                    "ask_roots" => {
                                        send(
                                            &writer,
                                            json!({"jsonrpc":"2.0","id":"srv-1","method":"roots/list"}),
                                        )
                                        .await;
                                        let reply = roots_rx.lock().await.recv().await.unwrap();
                                        json!({"rootsReply": reply})
                                    }
                                    _ => json!({"echo": args}),
                                };
                                send(&writer, json!({"jsonrpc":"2.0","id":id,"result":result}))
                                    .await;
                            });
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn fake_backend_with(
        timeout_ms: u64,
        idle_ms: u64,
        list_changed: bool,
        disk_cache: &DiskSchemaCache,
        cache_path: Option<PathBuf>,
    ) -> (StdioMcpBackend, Arc<FakeLog>) {
        let log = Arc::new(FakeLog::default());
        let spawn_log = Arc::clone(&log);
        let spawner: SpawnFn = Arc::new(move || {
            spawn_log.spawns.fetch_add(1, Ordering::SeqCst);
            let (client_w, server_r) = tokio::io::duplex(64 * 1024);
            let (server_w, client_r) = tokio::io::duplex(64 * 1024);
            tokio::spawn(fake_server(
                server_r,
                server_w,
                Arc::clone(&spawn_log),
                list_changed,
            ));
            Ok(SpawnedTransport {
                writer: Box::new(client_w),
                reader: Box::new(client_r),
                child: None,
                job: None,
                pid: Some(4242),
                stderr: None,
                secrets: Vec::new(),
            })
        });
        let config = McpBackendConfig {
            command: "fake".to_string(),
            args: vec![],
            cwd: None,
            env: HashMap::new(),
            idle_ms,
            timeout_ms,
        };
        let backend = StdioMcpBackend::with_spawner(
            "fake".to_string(),
            config,
            disk_cache,
            cache_path,
            spawner,
        );
        (backend, log)
    }

    fn fake_backend() -> (StdioMcpBackend, Arc<FakeLog>) {
        fake_backend_with(5_000, 60_000, false, &HashMap::new(), None)
    }

    fn call(id: Value, tool: &str) -> Value {
        json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":tool,"arguments":{"n":1}}})
    }

    fn client_initialize(id: i64) -> Value {
        json!({"jsonrpc":"2.0","id":id,"method":"initialize","params":{
            "protocolVersion":"2025-06-18",
            "capabilities":{"roots":{"listChanged":true},"sampling":{}},
            "clientInfo":{"name":"claude-code","version":"2"}
        }})
    }

    #[tokio::test]
    async fn concurrent_clients_share_one_process_and_one_initialize() {
        let (backend, log) = fake_backend();
        let backend = Arc::new(backend);

        // Eight "tabs" all use id 1, as independent MCP clients do.
        let calls = (0..8).map(|_| {
            let b = Arc::clone(&backend);
            tokio::spawn(async move { b.handle_jsonrpc(call(json!(1), "echo")).await })
        });
        for joined in futures_util::future::join_all(calls).await {
            let response = joined.unwrap().unwrap().unwrap();
            assert_eq!(response["id"], json!(1));
            assert_eq!(response["result"]["echo"]["n"], json!(1));
        }

        assert_eq!(log.spawns.load(Ordering::SeqCst), 1);
        assert_eq!(log.initializes.load(Ordering::SeqCst), 1);
        assert_eq!(log.initialized_notifications.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn slow_call_from_one_client_does_not_block_another() {
        let (backend, _log) = fake_backend();
        let backend = Arc::new(backend);
        // Warm up so the handshake is not part of the measurement.
        backend
            .handle_jsonrpc(call(json!(0), "echo"))
            .await
            .unwrap();

        let slow_backend = Arc::clone(&backend);
        let slow = tokio::spawn(async move {
            slow_backend
                .handle_jsonrpc(call(json!("slow-id"), "slow"))
                .await
        });
        tokio::time::sleep(Duration::from_millis(30)).await;

        let started = Instant::now();
        let fast = backend
            .handle_jsonrpc(call(json!("fast-id"), "echo"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(fast["id"], json!("fast-id"));
        assert!(
            started.elapsed() < Duration::from_millis(250),
            "fast call waited for the slow one"
        );
        assert!(!slow.is_finished(), "slow call should still be running");

        let slow = slow.await.unwrap().unwrap().unwrap();
        assert_eq!(slow["id"], json!("slow-id"));
        assert_eq!(slow["result"]["tool"], json!("slow"));
    }

    #[tokio::test]
    async fn client_initialize_is_forwarded_once_with_empty_capabilities() {
        let (backend, log) = fake_backend();
        let backend = Arc::new(backend);

        let inits = (1..=3).map(|i| {
            let b = Arc::clone(&backend);
            tokio::spawn(async move { b.handle_jsonrpc(client_initialize(i)).await })
        });
        for (i, joined) in futures_util::future::join_all(inits)
            .await
            .into_iter()
            .enumerate()
        {
            let response = joined.unwrap().unwrap().unwrap();
            assert_eq!(response["id"], json!(i as i64 + 1));
            assert_eq!(response["result"]["serverInfo"]["name"], json!("fake"));
        }

        assert_eq!(log.initializes.load(Ordering::SeqCst), 1);
        let params = log.init_params.lock().unwrap()[0].clone();
        assert_eq!(params["capabilities"], json!({}));
        assert_eq!(params["protocolVersion"], json!("2025-06-18"));
    }

    #[tokio::test]
    async fn synthetic_initialize_reuses_cached_protocol_version() {
        let mut methods = HashMap::new();
        methods.insert(
            "initialize".to_string(),
            json!({"jsonrpc":"2.0","id":7,"result":{"protocolVersion":"2025-03-26"}}),
        );
        let config_fp = config_fingerprint(&McpBackendConfig {
            command: "fake".to_string(),
            args: vec![],
            cwd: None,
            env: HashMap::new(),
            idle_ms: 60_000,
            timeout_ms: 5_000,
        });
        let mut disk = DiskSchemaCache::new();
        disk.insert(
            "fake".to_string(),
            CachedBackendEntry {
                fingerprint: config_fp,
                methods,
            },
        );
        let (backend, log) = fake_backend_with(5_000, 60_000, false, &disk, None);

        // A cached initialize is answered without waking the process at all.
        let init = backend
            .handle_jsonrpc(client_initialize(5))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(init["id"], json!(5));
        assert_eq!(log.spawns.load(Ordering::SeqCst), 0);

        backend
            .handle_jsonrpc(call(json!(1), "echo"))
            .await
            .unwrap();
        let params = log.init_params.lock().unwrap()[0].clone();
        assert_eq!(params["protocolVersion"], json!("2025-03-26"));
        assert_eq!(params["capabilities"], json!({}));
    }

    #[tokio::test]
    async fn server_to_client_requests_get_method_not_found() {
        let (backend, _log) = fake_backend();
        let response = backend
            .handle_jsonrpc(call(json!(9), "ask_roots"))
            .await
            .unwrap()
            .unwrap();
        let reply = &response["result"]["rootsReply"];
        assert_eq!(reply["id"], json!("srv-1"));
        assert_eq!(reply["error"]["code"], json!(METHOD_NOT_FOUND));
    }

    #[tokio::test]
    async fn timeout_fails_the_request_but_keeps_the_shared_process() {
        let (backend, log) = fake_backend_with(1_000, 60_000, false, &HashMap::new(), None);

        let err = backend
            .handle_jsonrpc(call(json!(1), "hang"))
            .await
            .unwrap_err();
        assert!(err.to_string().contains("timed out"), "{err}");

        // Same process, still usable by everyone.
        let ok = backend
            .handle_jsonrpc(call(json!(2), "echo"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(ok["id"], json!(2));
        assert_eq!(log.spawns.load(Ordering::SeqCst), 1);
        assert!(backend.status_snapshot(0.0).running);

        let cancelled = log.cancelled.lock().unwrap().clone();
        assert_eq!(cancelled.len(), 1);
        assert!(cancelled[0]["requestId"].is_u64());
    }

    // == Lane Q ==
    #[tokio::test]
    async fn tool_calls_are_counted_with_latency_errors_and_lifecycle_log() {
        use crate::connectors::runtime::{ConnectorHealth, LogStream};
        let (backend, _log) = fake_backend_with(1_000, 60_000, false, &HashMap::new(), None);
        // Lists and pings are not tool calls.
        backend
            .handle_jsonrpc(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}))
            .await
            .unwrap();
        assert_eq!(backend.stats().snapshot().call_count, 0);

        backend.handle_jsonrpc(call(json!(2), "echo")).await.unwrap();
        let snap = backend.stats().snapshot();
        assert_eq!((snap.call_count, snap.error_count), (1, 0));
        assert!(snap.last_latency_ms.is_some());
        assert_eq!(snap.health, ConnectorHealth::Ok);
        assert!(snap.started_at.is_some());

        let _ = backend.handle_jsonrpc(call(json!(3), "hang")).await;
        let snap = backend.stats().snapshot();
        assert_eq!((snap.call_count, snap.error_count), (2, 1));
        assert!(snap.last_error.unwrap().contains("timed out"));
        assert_eq!(snap.health, ConnectorHealth::Degraded);

        backend.sleep().await;
        let logs = backend.stats().logs();
        assert!(logs.iter().all(|l| l.stream == LogStream::Event));
        assert_eq!(logs.first().unwrap().text, "Started (pid 4242)");
        assert_eq!(logs.last().unwrap().text, "Stopped");
        assert_eq!(backend.stats().snapshot().started_at, None);
    }

    #[tokio::test]
    async fn a_spawn_failure_marks_the_backend_down() {
        use crate::connectors::runtime::ConnectorHealth;
        let spawner: SpawnFn =
            Arc::new(|| Err(VeloxError::Mcp("Failed to spawn MCP backend 'x': not found".into())));
        let config = McpBackendConfig {
            command: "missing".to_string(),
            args: vec![],
            cwd: None,
            env: HashMap::new(),
            idle_ms: 0,
            timeout_ms: 1_000,
        };
        let backend =
            StdioMcpBackend::with_spawner("x".to_string(), config, &HashMap::new(), None, spawner);
        assert!(backend.handle_jsonrpc(call(json!(1), "echo")).await.is_err());
        let snap = backend.stats().snapshot();
        assert_eq!(snap.health, ConnectorHealth::Down);
        assert_eq!((snap.call_count, snap.error_count), (1, 1));
        assert!(backend.stats().logs()[0].text.starts_with("Could not start:"));
    }

    #[tokio::test]
    async fn crashed_process_fails_waiters_and_respawns_on_next_request() {
        let (backend, log) = fake_backend();
        let backend = Arc::new(backend);
        backend
            .handle_jsonrpc(call(json!(0), "echo"))
            .await
            .unwrap();

        let waiting = {
            let b = Arc::clone(&backend);
            tokio::spawn(async move { b.handle_jsonrpc(call(json!(1), "hang")).await })
        };
        tokio::time::sleep(Duration::from_millis(30)).await;
        let crash = backend.handle_jsonrpc(call(json!(2), "crash")).await;
        assert!(crash.is_err());
        let waiting = tokio::time::timeout(Duration::from_secs(2), waiting)
            .await
            .expect("waiter must not hang until its timeout")
            .unwrap();
        assert!(waiting.is_err());

        let ok = backend
            .handle_jsonrpc(call(json!(3), "echo"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(ok["id"], json!(3));
        assert_eq!(log.spawns.load(Ordering::SeqCst), 2);
        assert_eq!(log.initializes.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn sleep_fails_in_flight_requests_and_next_request_respawns() {
        let (backend, log) = fake_backend();
        let backend = Arc::new(backend);
        backend
            .handle_jsonrpc(call(json!(0), "echo"))
            .await
            .unwrap();

        let waiting = {
            let b = Arc::clone(&backend);
            tokio::spawn(async move { b.handle_jsonrpc(call(json!(1), "hang")).await })
        };
        tokio::time::sleep(Duration::from_millis(30)).await;
        backend.sleep().await;
        assert!(!backend.status_snapshot(0.0).running);
        let waiting = tokio::time::timeout(Duration::from_secs(2), waiting)
            .await
            .expect("sleep must release waiters")
            .unwrap();
        assert!(waiting.is_err());

        backend
            .handle_jsonrpc(call(json!(2), "echo"))
            .await
            .unwrap();
        assert_eq!(log.spawns.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn ping_and_client_notifications_never_wake_the_backend() {
        let (backend, log) = fake_backend();
        let pong = backend
            .handle_jsonrpc(json!({"jsonrpc":"2.0","id":"p","method":"ping"}))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(pong, json!({"jsonrpc":"2.0","id":"p","result":{}}));
        let none = backend
            .handle_jsonrpc(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await
            .unwrap();
        assert!(none.is_none());
        assert_eq!(log.spawns.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn tools_list_is_cached_but_paginated_calls_are_not() {
        let (backend, log) = fake_backend();
        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        let first = backend.handle_jsonrpc(list.clone()).await.unwrap().unwrap();
        let second = backend.handle_jsonrpc(list).await.unwrap().unwrap();
        assert_eq!(first["result"], second["result"]);
        assert_eq!(log.tools_list_calls.load(Ordering::SeqCst), 1);

        let page = json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{"cursor":"p2"}});
        backend.handle_jsonrpc(page).await.unwrap().unwrap();
        assert_eq!(log.tools_list_calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn an_unsupported_list_does_not_wake_the_backend_twice() {
        let (backend, log) = fake_backend();
        let list = |method: &str| json!({"jsonrpc":"2.0","id":7,"method":method});
        for (method, code) in [
            ("prompts/list", METHOD_NOT_FOUND),
            ("server/discover", INVALID_REQUEST),
        ] {
            for _ in 0..2 {
                let answer = backend.handle_jsonrpc(list(method)).await.unwrap().unwrap();
                assert_eq!(answer["error"]["code"], json!(code));
                assert_eq!(answer["id"], json!(7));
                backend.sleep().await;
            }
        }
        assert_eq!(log.spawns.load(Ordering::SeqCst), 2);

        // Other errors may be temporary: ask again.
        for _ in 0..2 {
            backend.handle_jsonrpc(list("resources/list")).await.unwrap();
            backend.sleep().await;
        }
        assert_eq!(log.spawns.load(Ordering::SeqCst), 4);
    }

    #[tokio::test]
    async fn an_updated_server_drops_the_lists_of_its_old_version() {
        let old = |method: &str, result: Value| {
            (method.to_string(), json!({"jsonrpc":"2.0","id":1,"result":result}))
        };
        let disk = HashMap::from([(
            "fake".to_string(),
            CachedBackendEntry {
                fingerprint: config_fingerprint(&McpBackendConfig {
                    command: "fake".to_string(),
                    args: vec![],
                    cwd: None,
                    env: HashMap::new(),
                    idle_ms: 0,
                    timeout_ms: 0,
                }),
                methods: HashMap::from([
                    old("initialize", json!({"serverInfo": {"name": "fake", "version": "0"}})),
                    old("tools/list", json!({"tools": [{"name": "old"}]})),
                ]),
            },
        )]);
        let (backend, _log) = fake_backend_with(5_000, 60_000, false, &disk, None);
        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        let before = backend.handle_jsonrpc(list.clone()).await.unwrap().unwrap();
        assert_eq!(before["result"]["tools"][0]["name"], json!("old"));
        backend.handle_jsonrpc(call(json!(2), "echo")).await.unwrap();
        let after = backend.handle_jsonrpc(list).await.unwrap().unwrap();
        assert_eq!(after["result"]["tools"][0]["name"], json!("v1"));
    }

    #[tokio::test]
    async fn a_single_client_can_cancel_its_call_and_the_process_survives() {
        let (backend, log) = fake_backend();
        let backend = Arc::new(backend.for_single_client("fake · c".to_string()));
        let waiting = {
            let backend = Arc::clone(&backend);
            tokio::spawn(async move { backend.handle_jsonrpc(call(json!("c-9"), "hang")).await })
        };
        while backend.meta.lock().unwrap().client_calls.is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        backend
            .handle_jsonrpc(json!({"jsonrpc":"2.0","method":"notifications/cancelled",
                "params":{"requestId":"c-9","reason":"user pressed Esc"}}))
            .await
            .unwrap();
        let answer = waiting.await.unwrap().unwrap().unwrap();
        assert_eq!(answer["error"]["code"], json!(REQUEST_CANCELLED));
        backend.handle_jsonrpc(call(json!(2), "echo")).await.unwrap();
        assert_eq!(log.cancelled.lock().unwrap()[0]["reason"], json!("user pressed Esc"));
        assert_eq!(log.spawns.load(Ordering::SeqCst), 1);
        assert_eq!(backend.status(0.0).in_flight, 0);
    }

    #[tokio::test]
    async fn list_changed_notification_invalidates_cached_tools_list() {
        let (backend, log) = fake_backend_with(5_000, 60_000, true, &HashMap::new(), None);
        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        backend.handle_jsonrpc(list.clone()).await.unwrap().unwrap();
        // Let the reader task process the list_changed notification sent after the response.
        tokio::time::sleep(Duration::from_millis(50)).await;
        let again = backend.handle_jsonrpc(list).await.unwrap().unwrap();
        assert_eq!(again["result"]["tools"][0]["name"], json!("v2"));
        assert_eq!(log.tools_list_calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn schema_cache_is_written_only_to_the_configured_path() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-cache-{}", uuid::Uuid::new_v4()));
        let path = dir.join("cache.json");
        let (backend, _log) =
            fake_backend_with(5_000, 60_000, false, &HashMap::new(), Some(path.clone()));
        backend
            .handle_jsonrpc(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}))
            .await
            .unwrap();

        let mut stored = DiskSchemaCache::new();
        for _ in 0..50 {
            stored = load_schema_cache_from_disk(Some(&path));
            if stored
                .get("fake")
                .is_some_and(|e| e.methods.contains_key("tools/list"))
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let _ = std::fs::remove_dir_all(&dir);
        let entry = stored.get("fake").expect("cache entry written");
        assert!(entry.methods.contains_key("tools/list"));
        assert!(entry.methods.contains_key("initialize"));
    }

    #[tokio::test]
    async fn idle_reaper_stops_the_process_only_when_nothing_is_in_flight() {
        let (backend, log) = fake_backend_with(5_000, 1, false, &HashMap::new(), None);
        let backend = Arc::new(backend);
        backend
            .handle_jsonrpc(call(json!(0), "echo"))
            .await
            .unwrap();

        let busy = {
            let b = Arc::clone(&backend);
            tokio::spawn(async move { b.handle_jsonrpc(call(json!(1), "slow")).await })
        };
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(
            !backend.reap_if_idle().await,
            "busy backend must not be reaped"
        );
        busy.await.unwrap().unwrap();

        tokio::time::sleep(Duration::from_millis(5)).await;
        assert!(backend.reap_if_idle().await);
        assert!(!backend.status_snapshot(0.0).running);
        assert_eq!(log.spawns.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn expand_env_refs_matches_claude_code_syntax() {
        let lookup = |var: &str| match var {
            "HOME_DIR" => Some("C:\\Users\\dev".to_string()),
            "EMPTY" => Some(String::new()),
            _ => None,
        };
        assert_eq!(
            expand_env_refs("${HOME_DIR}\\x", &lookup),
            "C:\\Users\\dev\\x"
        );
        assert_eq!(expand_env_refs("${MISSING:-fallback}", &lookup), "fallback");
        assert_eq!(expand_env_refs("${EMPTY:-fallback}", &lookup), "fallback");
        assert_eq!(expand_env_refs("${MISSING}", &lookup), "${MISSING}");
        assert_eq!(
            expand_env_refs("a ${HOME_DIR} b ${", &lookup),
            "a C:\\Users\\dev b ${"
        );
        assert_eq!(expand_env_refs("plain", &lookup), "plain");
    }

    #[cfg(windows)]
    #[test]
    fn resolve_program_finds_cmd_shims_on_path() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-path-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fakenpx.cmd"), "@echo off\r\n").unwrap();
        let path_var = std::env::join_paths([dir.clone()]).unwrap();

        let resolved = resolve_program("fakenpx", Some(&path_var));
        let explicit = resolve_program("C:\\tools\\python.exe", Some(&path_var));
        let missing = resolve_program("nothing-here", Some(&path_var));
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(resolved, dir.join("fakenpx.cmd"));
        assert_eq!(explicit, PathBuf::from("C:\\tools\\python.exe"));
        assert_eq!(missing, PathBuf::from("nothing-here"));
    }
}
