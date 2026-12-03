use crate::domain::config::velox_config_dir;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::McpBackendStatus;
use crate::mcp::config::{config_fingerprint, McpBackendConfig};
use crate::pty::job_object::ProcessJobObject;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{Mutex as AsyncMutex, Notify};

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

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct CachedBackendEntry {
    fingerprint: String,
    methods: HashMap<String, Value>,
}

pub(crate) type DiskSchemaCache = HashMap<String, CachedBackendEntry>;

fn schema_cache_path() -> PathBuf {
    velox_config_dir().join("mcp-schema-cache.json")
}

pub(crate) fn load_schema_cache_from_disk() -> DiskSchemaCache {
    let path = schema_cache_path();
    let Ok(raw) = std::fs::read_to_string(&path) else {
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

fn persist_cached_methods(name: &str, fingerprint: &str, methods: &HashMap<String, Value>) {
    let _guard = SCHEMA_CACHE_LOCK
        .get_or_init(|| StdMutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    let path = schema_cache_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut store: DiskSchemaCache = std::fs::read_to_string(&path)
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
            std::fs::rename(&tmp, &path)?;
            Ok(())
        })();
        if write_ok.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

struct ActiveProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    job: Option<Arc<ProcessJobObject>>,
    cancel: Arc<Notify>,
    pid: Option<u32>,
    generation: u64,
    initialized: bool,
}

impl ActiveProcess {
    fn has_exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)) | Err(_))
    }

    async fn kill_cleanly(mut self) {
        self.cancel.notify_waiters();
        if let Some(job) = self.job.take() {
            let _ = job.terminate();
        }
        let _ = self.child.kill().await;
    }
}

/// Fast-path state protected by a synchronous mutex and NEVER held across `.await`.
struct BackendMeta {
    running: bool,
    pid: Option<u32>,
    in_flight: usize,
    last_used_instant: Option<Instant>,
    last_used_at: Option<DateTime<Utc>>,
    schema_cache: HashMap<String, Value>,
    next_internal_id: u64,
    generation: u64,
    active_job: Option<Arc<ProcessJobObject>>,
    cancel_notify: Option<Arc<Notify>>,
}

struct InFlightGuard<'a> {
    meta: &'a StdMutex<BackendMeta>,
}

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        let mut guard = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        guard.in_flight = guard.in_flight.saturating_sub(1);
        guard.last_used_instant = Some(Instant::now());
        guard.last_used_at = Some(Utc::now());
    }
}

/// On-demand stdio MCP backend with persistent schema caching and idle scale-to-zero.
pub struct StdioMcpBackend {
    name: String,
    config: McpBackendConfig,
    fingerprint: String,
    meta: StdMutex<BackendMeta>,
    io: AsyncMutex<Option<ActiveProcess>>,
}

impl StdioMcpBackend {
    pub fn new(name: String, config: McpBackendConfig) -> Self {
        let disk_cache = load_schema_cache_from_disk();
        Self::new_with_schema_cache(name, config, &disk_cache)
    }

    pub(crate) fn new_with_schema_cache(
        name: String,
        config: McpBackendConfig,
        disk_cache: &DiskSchemaCache,
    ) -> Self {
        let fingerprint = config_fingerprint(&config);
        let schema_cache = cached_methods_from_store(disk_cache, &name, &fingerprint);
        Self {
            name,
            config,
            fingerprint,
            meta: StdMutex::new(BackendMeta {
                running: false,
                pid: None,
                in_flight: 0,
                last_used_instant: None,
                last_used_at: None,
                schema_cache,
                next_internal_id: 1,
                generation: 0,
                active_job: None,
                cancel_notify: None,
            }),
            io: AsyncMutex::new(None),
        }
    }

    fn clear_meta_if_generation(&self, generation: u64) {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        if meta.generation == generation {
            meta.running = false;
            meta.pid = None;
            meta.active_job = None;
            meta.cancel_notify = None;
        }
    }

    /// Reaps a crashed idle child without blocking if a JSON-RPC request is currently in flight.
    fn prune_crashed_idle_nonblocking(&self) {
        let Ok(mut io_guard) = self.io.try_lock() else {
            return;
        };
        if let Some(proc_ref) = io_guard.as_mut() {
            if proc_ref.has_exited() {
                if let Some(dead) = io_guard.take() {
                    tracing::info!(
                        backend = %self.name,
                        pid = ?dead.pid,
                        "Detected crashed idle MCP backend; clearing stale process state"
                    );
                    self.clear_meta_if_generation(dead.generation);
                }
            }
        }
    }

    pub fn pid(&self) -> Option<u32> {
        self.prune_crashed_idle_nonblocking();
        self.meta.lock().unwrap_or_else(|e| e.into_inner()).pid
    }

    pub fn status(&self, memory_mb: f64) -> McpBackendStatus {
        self.prune_crashed_idle_nonblocking();
        self.status_snapshot(memory_mb)
    }

    /// Reads status from `meta` without re-checking `try_lock` on `io` (for callers that already pruned).
    pub(crate) fn status_snapshot(&self, memory_mb: f64) -> McpBackendStatus {
        let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let running = meta.running;
        let pid = meta.pid;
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
            name: self.name.clone(),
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

    /// Terminate the active child process tree cleanly, returning backend to 0 MB sleeping state.
    /// Never stalls waiting for a 120 s hung JSON-RPC call: cancels and kills via Job Object first.
    pub async fn sleep(&self) {
        let (target_gen, prev_pid, job, cancel) = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            let prev_pid = meta.pid;
            meta.running = false;
            meta.pid = None;
            meta.generation = meta.generation.wrapping_add(1);
            (
                meta.generation,
                prev_pid,
                meta.active_job.take(),
                meta.cancel_notify.take(),
            )
        };

        if let Some(notify) = cancel {
            notify.notify_waiters();
        }
        if let Some(job_obj) = job {
            tracing::info!(backend = %self.name, pid = ?prev_pid, "Scaling MCP backend to zero");
            let _ = job_obj.terminate();
        }

        // Wait briefly for any interrupted I/O task to release `io`, then kill any remaining handle.
        if let Ok(mut io_guard) = tokio::time::timeout(Duration::from_secs(2), self.io.lock()).await
        {
            if io_guard
                .as_ref()
                .is_some_and(|p| p.generation < target_gen)
            {
                if let Some(proc_handle) = io_guard.take() {
                    drop(io_guard);
                    proc_handle.kill_cleanly().await;
                }
            }
        }
    }

    /// Reap this backend if `idle_ms > 0`, `in_flight == 0`, and idle duration has elapsed.
    /// Uses `try_lock` on `io` so busy backends never stall reaping and there is zero TOCTOU.
    pub async fn reap_if_idle(&self) -> bool {
        if self.config.idle_ms == 0 {
            return false;
        }
        let Ok(mut io_guard) = self.io.try_lock() else {
            return false;
        };

        if let Some(proc_ref) = io_guard.as_mut() {
            if proc_ref.has_exited() {
                if let Some(dead) = io_guard.take() {
                    self.clear_meta_if_generation(dead.generation);
                }
                return true;
            }
        }

        let should_sleep = {
            let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            io_guard.is_some()
                && meta.in_flight == 0
                && meta
                    .last_used_instant
                    .is_some_and(|t| t.elapsed().as_millis() as u64 >= self.config.idle_ms)
        };
        if !should_sleep {
            return false;
        }

        let proc_handle = io_guard.take();
        if let Some(ref p) = proc_handle {
            self.clear_meta_if_generation(p.generation);
        }
        drop(io_guard);

        if let Some(proc_handle) = proc_handle {
            tracing::info!(
                backend = %self.name,
                pid = ?proc_handle.pid,
                "Scaling idle MCP backend to zero"
            );
            proc_handle.kill_cleanly().await;
            true
        } else {
            false
        }
    }

    /// Handle a single JSON-RPC 2.0 request using schema cache when sleeping, or waking on demand.
    pub async fn handle_jsonrpc(&self, body: Value) -> VeloxResult<Option<Value>> {
        let req_id = body.get("id").cloned();
        let method = body
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        // Notifications must not wake a sleeping backend
        if req_id.is_none() || method == "notifications/initialized" {
            return Ok(None);
        }

        let is_cacheable = CACHED_METHODS.contains(&method.as_str());

        if is_cacheable {
            let cached = {
                let meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
                meta.schema_cache.get(&method).cloned()
            };
            if let Some(mut resp) = cached {
                if let Some(obj) = resp.as_object_mut() {
                    if let Some(id_val) = req_id {
                        obj.insert("id".to_string(), id_val);
                    }
                }
                return Ok(Some(resp));
            }
        }

        {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.in_flight = meta.in_flight.saturating_add(1);
        }
        let _in_flight_guard = InFlightGuard { meta: &self.meta };

        let mut io_guard = self.io.lock().await;
        let result = self
            .forward_live_request(&mut io_guard, &method, body, req_id, is_cacheable)
            .await;

        if result.is_err() {
            // Reset broken stdio process so next request respawns cleanly
            if let Some(broken) = io_guard.take() {
                self.clear_meta_if_generation(broken.generation);
                broken.kill_cleanly().await;
            }
        }

        result
    }

    fn next_wire_id(&self) -> u64 {
        let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
        let id = meta.next_internal_id;
        meta.next_internal_id = meta.next_internal_id.wrapping_add(1);
        id
    }

    async fn forward_live_request(
        &self,
        io_guard: &mut Option<ActiveProcess>,
        method: &str,
        mut body: Value,
        orig_id: Option<Value>,
        is_cacheable: bool,
    ) -> VeloxResult<Option<Value>> {
        // Detect children that crashed while idle and transparently respawn them.
        if let Some(existing) = io_guard.as_mut() {
            if existing.has_exited() {
                if let Some(dead) = io_guard.take() {
                    tracing::warn!(
                        backend = %self.name,
                        pid = ?dead.pid,
                        "MCP backend exited while idle; respawning before forwarding request"
                    );
                    self.clear_meta_if_generation(dead.generation);
                }
            }
        }

        if io_guard.is_none() {
            let spawned = self.spawn_process()?;
            *io_guard = Some(spawned);
        }

        let timeout_dur = Duration::from_millis(self.config.timeout_ms.max(1_000));

        // Perform MCP initialize handshake first when waking for a non-initialize tool call
        if let Some(ref mut active) = io_guard {
            if !active.initialized && method != "initialize" {
                let init_id = self.next_wire_id();
                let init_req = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": init_id,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2024-11-05",
                        "capabilities": {},
                        "clientInfo": { "name": "velox-lazy-mcp", "version": "0.1.0" }
                    }
                });
                let _ = send_and_await_jsonrpc(active, &init_req, init_id, timeout_dur).await?;
                let notif = serde_json::json!({
                    "jsonrpc": "2.0",
                    "method": "notifications/initialized"
                });
                write_json_line(&mut active.stdin, &notif).await?;
                active.initialized = true;
            }
        }

        let wire_id = self.next_wire_id();
        if let Some(obj) = body.as_object_mut() {
            obj.insert("id".to_string(), Value::from(wire_id));
        }

        let active = io_guard
            .as_mut()
            .ok_or_else(|| VeloxError::Mcp(format!("Backend {} not running", self.name)))?;

        let mut response = send_and_await_jsonrpc(active, &body, wire_id, timeout_dur).await?;
        if method == "initialize" {
            active.initialized = true;
            let notif = serde_json::json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            });
            let _ = write_json_line(&mut active.stdin, &notif).await;
        }

        if let Some(obj) = response.as_object_mut() {
            if let Some(id_val) = orig_id {
                obj.insert("id".to_string(), id_val);
            }
        }

        if is_cacheable && response.get("error").is_none() {
            let snapshot_to_persist = {
                let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
                meta.schema_cache
                    .insert(method.to_string(), response.clone());
                meta.schema_cache.clone()
            };
            let name = self.name.clone();
            let fingerprint = self.fingerprint.clone();
            let _ = tokio::task::spawn_blocking(move || {
                persist_cached_methods(&name, &fingerprint, &snapshot_to_persist);
            })
            .await;
        }

        Ok(Some(response))
    }

    fn spawn_process(&self) -> VeloxResult<ActiveProcess> {
        let mut cmd = Command::new(&self.config.command);
        cmd.args(&self.config.args);
        if let Some(ref cwd) = self.config.cwd {
            cmd.current_dir(cwd);
        }
        for (k, v) in &self.config.env {
            cmd.env(k, v);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let mut child = cmd.spawn().map_err(|e| {
            VeloxError::Mcp(format!("Failed to spawn MCP backend '{}': {e}", self.name))
        })?;

        let pid = child.id();
        let job = ProcessJobObject::new().ok().map(Arc::new);
        if let (Some(ref job_obj), Some(p)) = (&job, pid) {
            let _ = job_obj.assign_pid(p);
        }

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| VeloxError::Mcp(format!("MCP backend '{}' missing stdin", self.name)))?;
        let stdout = child.stdout.take().ok_or_else(|| {
            VeloxError::Mcp(format!("MCP backend '{}' missing stdout", self.name))
        })?;

        let cancel = Arc::new(Notify::new());
        let generation = {
            let mut meta = self.meta.lock().unwrap_or_else(|e| e.into_inner());
            meta.generation = meta.generation.wrapping_add(1);
            meta.running = true;
            meta.pid = pid;
            meta.active_job = job.clone();
            meta.cancel_notify = Some(Arc::clone(&cancel));
            meta.generation
        };

        tracing::info!(backend = %self.name, ?pid, "Woke on-demand stdio MCP backend");

        Ok(ActiveProcess {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            job,
            cancel,
            pid,
            generation,
            initialized: false,
        })
    }
}

async fn write_json_line(stdin: &mut ChildStdin, payload: &Value) -> VeloxResult<()> {
    let mut line = serde_json::to_string(payload)?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|e| VeloxError::Mcp(format!("MCP stdin write failed: {e}")))?;
    stdin
        .flush()
        .await
        .map_err(|e| VeloxError::Mcp(format!("MCP stdin flush failed: {e}")))?;
    Ok(())
}

async fn send_and_await_jsonrpc(
    active: &mut ActiveProcess,
    payload: &Value,
    expected_id: u64,
    timeout_dur: Duration,
) -> VeloxResult<Value> {
    let cancel = Arc::clone(&active.cancel);
    write_json_line(&mut active.stdin, payload).await?;

    let read_fut = async {
        let mut line = String::new();
        loop {
            line.clear();
            let n = active
                .stdout
                .read_line(&mut line)
                .await
                .map_err(|e| VeloxError::Mcp(format!("MCP stdout read failed: {e}")))?;
            if n == 0 {
                return Err(VeloxError::Mcp(
                    "MCP backend closed stdout before responding".to_string(),
                ));
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                if val.get("id").and_then(Value::as_u64) == Some(expected_id) {
                    return Ok(val);
                }
            }
        }
    };

    tokio::select! {
        _ = cancel.notified() => Err(VeloxError::Mcp("MCP backend put to sleep while request was in flight".to_string())),
        res = tokio::time::timeout(timeout_dur, read_fut) => {
            res.map_err(|_| VeloxError::Mcp("MCP backend request timed out".to_string()))?
        }
    }
}
