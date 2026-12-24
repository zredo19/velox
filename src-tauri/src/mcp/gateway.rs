use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::{McpBackendStatus, McpGatewayMode, McpGatewaySnapshot};
use crate::mcp::backend::{
    default_schema_cache_path, load_schema_cache_from_disk, DiskSchemaCache, StdioMcpBackend,
};
use crate::mcp::config::{config_fingerprint, load_backends_config};
use crate::mcp::session_servers::{self, SessionServer};
use axum::extract::{Path as AxumPath, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use crate::mcp::builtin::BuiltinMcp;
use crate::team::mcp::TEAM_MCP_NAME;
use std::collections::{BTreeMap, HashMap};
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex, RwLock};
use tokio::task::JoinHandle;

const BYTES_PER_MB: f64 = 1_048_576.0;

/// `GatewayInner::serving`: whether this process answers on the gateway port.
const SERVING_UNKNOWN: u8 = 0;
const SERVING_YES: u8 = 1;
const SERVING_NO: u8 = 2;
/// Tabs restored at startup may be launched just before the gateway binds its port.
const SERVING_WAIT: Duration = Duration::from_secs(3);
/// Schema caches of folders and servers not used for this long are deleted.
const SESSION_CACHE_MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

type SessionBackends = HashMap<String, BTreeMap<String, Arc<StdioMcpBackend>>>;

struct GatewayInner {
    backends_path: PathBuf,
    /// Persisted schema cache; `None` keeps it in memory only (tests).
    schema_cache_path: Option<PathBuf>,
    port: u16,
    mode: RwLock<McpGatewayMode>,
    last_error: RwLock<Option<String>>,
    backends: RwLock<BTreeMap<String, Arc<StdioMcpBackend>>>,
    /// In-process MCP servers (e.g. `velox-team`), routed before stdio backends.
    builtins: RwLock<BTreeMap<String, Arc<dyn BuiltinMcp>>>,
    /// Lazy MCP servers of each Claude tab (see `session_servers`), by Velox session id.
    session_backends: std::sync::Mutex<SessionBackends>,
    serving: AtomicU8,
    sys: std::sync::Mutex<System>,
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
    server_task: Mutex<Option<JoinHandle<()>>>,
    reaper_task: Mutex<Option<JoinHandle<()>>>,
}

/// Embedded Streamable HTTP Lazy MCP Gateway with schema caching and scale-to-zero reaping.
#[derive(Clone)]
pub struct McpGatewayManager {
    inner: Arc<GatewayInner>,
}

fn build_backends_map(
    backends_path: &Path,
    schema_cache_path: Option<&Path>,
) -> BTreeMap<String, Arc<StdioMcpBackend>> {
    let Ok(file) = load_backends_config(backends_path) else {
        return BTreeMap::new();
    };
    if file.backends.is_empty() {
        return BTreeMap::new();
    }
    let disk_cache: DiskSchemaCache = load_schema_cache_from_disk(schema_cache_path);
    file.backends
        .into_iter()
        .map(|(name, cfg)| {
            let backend = Arc::new(
                StdioMcpBackend::new_with_schema_cache(
                    name.clone(),
                    cfg,
                    &disk_cache,
                    schema_cache_path.map(Path::to_path_buf),
                )
                .with_stats(crate::connectors::runtime::stats_for(&name)), // == Lane Q ==
            );
            (name, backend)
        })
        .collect()
}

impl McpGatewayManager {
    pub fn new(backends_path: PathBuf, port: u16) -> Self {
        Self::with_schema_cache_path(backends_path, port, Some(default_schema_cache_path()))
    }

    /// Like `new`, with an explicit schema cache file (`None`: memory only). Tests use this so
    /// they never touch the real `%APPDATA%\velox\mcp-schema-cache.json`.
    pub fn with_schema_cache_path(
        backends_path: PathBuf,
        port: u16,
        schema_cache_path: Option<PathBuf>,
    ) -> Self {
        let initial_map = build_backends_map(&backends_path, schema_cache_path.as_deref());

        Self {
            inner: Arc::new(GatewayInner {
                backends_path,
                schema_cache_path,
                port,
                mode: RwLock::new(McpGatewayMode::Disabled),
                last_error: RwLock::new(None),
                backends: RwLock::new(initial_map),
                builtins: RwLock::new(BTreeMap::new()),
                session_backends: std::sync::Mutex::new(HashMap::new()),
                serving: AtomicU8::new(SERVING_UNKNOWN),
                sys: std::sync::Mutex::new(System::new()),
                shutdown_tx: Mutex::new(None),
                server_task: Mutex::new(None),
                reaper_task: Mutex::new(None),
            }),
        }
    }

    /// Serve an in-process MCP server at `/mcp/{name}` (takes precedence over backends.json).
    pub async fn register_builtin(&self, name: impl Into<String>, handler: Arc<dyn BuiltinMcp>) {
        self.inner.builtins.write().await.insert(name.into(), handler);
    }

    pub fn port(&self) -> u16 {
        self.inner.port
    }

    pub fn backends_path(&self) -> &Path {
        &self.inner.backends_path
    }

    pub async fn mode(&self) -> McpGatewayMode {
        *self.inner.mode.read().await
    }

    /// Shared backends plus the ones of every session.
    async fn all_backends(&self) -> Vec<Arc<StdioMcpBackend>> {
        let mut all: Vec<Arc<StdioMcpBackend>> =
            self.inner.backends.read().await.values().cloned().collect();
        all.extend(self.lock_sessions().values().flat_map(|s| s.values().cloned()));
        all
    }

    fn lock_sessions(&self) -> std::sync::MutexGuard<'_, SessionBackends> {
        self.inner
            .session_backends
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    /// Waits (startup only) until it is known whether this process serves the gateway port.
    fn is_serving(&self) -> bool {
        let deadline = std::time::Instant::now() + SERVING_WAIT;
        loop {
            match self.inner.serving.load(Ordering::Acquire) {
                SERVING_UNKNOWN if std::time::Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                state => return state == SERVING_YES,
            }
        }
    }

    /// Prepares lazy instances of the stdio servers in `claude_config` for one tab and writes
    /// the `--mcp-config` file that points Claude at them. `None` leaves Claude as it is.
    pub fn begin_session(
        &self,
        session_id: &str,
        claude_config: &Path,
        cwd: &Path,
        env: &HashMap<String, String>,
        launch_dir: &Path,
    ) -> Option<PathBuf> {
        self.end_session(session_id);
        if !self.is_serving() {
            return None;
        }
        let root: Value = serde_json::from_str(&std::fs::read_to_string(claude_config).ok()?).ok()?;
        let mut servers = session_servers::session_servers(&root, cwd, env);
        if servers.is_empty() {
            return None;
        }
        if let Ok(shared) = self.inner.backends.try_read() {
            for server in &mut servers {
                let shared = shared.iter().map(|(n, b)| (n.as_str(), b.config()));
                if session_servers::is_stateful(server, shared) {
                    server.config.idle_ms = session_servers::STATEFUL_IDLE_MS;
                }
            }
        }

        let path = launch_dir.join(format!("{session_id}.json"));
        let doc = session_servers::launch_config(&servers, self.inner.port, session_id);
        if let Err(err) = std::fs::create_dir_all(launch_dir)
            .and_then(|()| std::fs::write(&path, doc.to_string()))
        {
            tracing::warn!(%err, "Could not write the session MCP config; Claude starts its own servers");
            return None;
        }
        let backends = servers
            .into_iter()
            .map(|server| (server.name.clone(), Arc::new(self.session_backend(session_id, server))))
            .collect();
        self.lock_sessions().insert(session_id.to_string(), backends);
        Some(path)
    }

    fn session_backend(&self, session_id: &str, server: SessionServer) -> StdioMcpBackend {
        // One cache file per server and folder: what a server announces may depend on both.
        let cache_path = self.session_cache_dir().map(|dir| {
            dir.join(format!("{}-{}.json", server.name, config_fingerprint(&server.config)))
        });
        let short_id: String = session_id.chars().take(8).collect();
        let name = format!("{} · {short_id}", server.name);
        // The cache is keyed by backend name, so it must not carry the session.
        let disk_cache = load_schema_cache_from_disk(cache_path.as_deref());
        StdioMcpBackend::new_with_schema_cache(server.name, server.config, &disk_cache, cache_path)
            .for_single_client(name)
    }

    fn session_cache_dir(&self) -> Option<PathBuf> {
        let shared = self.inner.schema_cache_path.as_deref()?;
        Some(shared.with_file_name("mcp-session-cache"))
    }

    /// Stops and forgets the MCP servers of a tab that slept, closed or is starting again.
    pub fn end_session(&self, session_id: &str) {
        let ended = self.lock_sessions().remove(session_id);
        for backend in ended.iter().flat_map(|backends| backends.values()) {
            backend.stop();
        }
    }

    /// PIDs of the backend processes running right now.
    pub async fn backend_pids(&self) -> Vec<u32> {
        let backends = self.all_backends().await;
        backends.iter().filter_map(|b| b.pid()).collect()
    }

    /// Re-reads `backends.json` without restarting the gateway. Unchanged backends keep their
    /// process and cache; changed or removed ones are put to sleep; new ones start asleep.
    pub async fn reload_backends(&self) -> VeloxResult<McpGatewaySnapshot> {
        let file = load_backends_config(&self.inner.backends_path)?;
        let disk_cache = load_schema_cache_from_disk(self.inner.schema_cache_path.as_deref());
        let retired: Vec<Arc<StdioMcpBackend>> = {
            let mut guard = self.inner.backends.write().await;
            let mut next = BTreeMap::new();
            for (name, cfg) in file.backends {
                let backend = match guard.get(&name) {
                    Some(existing) if existing.config() == &cfg => Arc::clone(existing),
                    _ => Arc::new(
                        StdioMcpBackend::new_with_schema_cache(
                            name.clone(),
                            cfg,
                            &disk_cache,
                            self.inner.schema_cache_path.clone(),
                        )
                        .with_stats(crate::connectors::runtime::stats_for(&name)), // == Lane Q ==
                    ),
                };
                next.insert(name, backend);
            }
            let previous = std::mem::replace(&mut *guard, next);
            previous
                .into_iter()
                .filter(|(name, old)| !guard.get(name).is_some_and(|kept| Arc::ptr_eq(kept, old)))
                .map(|(_, old)| old)
                .collect()
        };
        for backend in retired {
            backend.sleep().await;
        }
        Ok(self.snapshot().await)
    }

    // == Lane K ==
    /// Sends one JSON-RPC request to a stdio backend from inside Velox (connector tests).
    pub async fn call_backend(&self, name: &str, body: Value) -> VeloxResult<Option<Value>> {
        let backend = self.inner.backends.read().await.get(name).cloned();
        match backend {
            Some(b) => b.handle_jsonrpc(body).await,
            None => Err(VeloxError::Mcp(format!("Unknown MCP backend: {name}"))),
        }
    }

    // == Lane Q ==
    /// Stops backend `name` and starts it again in the background (the hub's "Restart"). The
    /// start (which may wait for an OAuth sign-in) is reported through the connector runtime.
    pub async fn restart_backend(&self, name: &str) -> VeloxResult<()> {
        let backend = self
            .inner
            .backends
            .read()
            .await
            .get(name)
            .cloned()
            .ok_or_else(|| VeloxError::Mcp(format!("Unknown MCP backend: {name}")))?;
        backend.sleep().await;
        backend.stats().event("Restart requested");
        tokio::spawn(async move {
            let _ = backend.wake().await;
        });
        Ok(())
    }

    #[cfg(test)]
    async fn backend(&self, name: &str) -> Option<Arc<StdioMcpBackend>> {
        self.inner.backends.read().await.get(name).cloned()
    }

    pub async fn start(&self) -> VeloxResult<McpGatewaySnapshot> {
        // Load backends.json only if not already populated in `new()`
        if self.inner.backends.read().await.is_empty() {
            let loaded = build_backends_map(
                &self.inner.backends_path,
                self.inner.schema_cache_path.as_deref(),
            );
            if !loaded.is_empty() {
                let mut guard = self.inner.backends.write().await;
                if guard.is_empty() {
                    *guard = loaded;
                }
            }
        }

        let port = self.inner.port;
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            Ok(listener) => {
                *self.inner.mode.write().await = McpGatewayMode::Embedded;
                self.inner.serving.store(SERVING_YES, Ordering::Release);
                if let Some(dir) = self.session_cache_dir() {
                    tokio::task::spawn_blocking(move || prune_old_files(&dir));
                }
                *self.inner.last_error.write().await = None;

                let (tx, rx) = oneshot::channel::<()>();
                *self.inner.shutdown_tx.lock().await = Some(tx);

                let router = Router::new()
                    .route("/health", get(health_route))
                    .route("/status", get(status_route))
                    .route("/mcp/{name}", post(mcp_rpc_route))
                    .route("/session/{session}/mcp/{name}", post(session_mcp_route))
                    .route("/session/{session}/mcp/{name}", delete(session_mcp_delete_route))
                    .route("/hooks/{agent}", post(agent_hook_route))
                    .route("/mcp/{name}", delete(mcp_delete_route))
                    .route("/admin/sleep/{name}", post(sleep_backend_route))
                    .route("/admin/sleep-all", post(sleep_all_route))
                    .with_state(self.clone());

                let server_handle = tokio::spawn(async move {
                    let serve_res = axum::serve(listener, router)
                        .with_graceful_shutdown(async move {
                            let _ = rx.await;
                        })
                        .await;
                    if let Err(err) = serve_res {
                        tracing::warn!(%err, "Embedded Lazy MCP Gateway server exited with error");
                    }
                });
                *self.inner.server_task.lock().await = Some(server_handle);

                // Background idle scale-to-zero reaper (every 5 seconds)
                let mgr_reaper = self.clone();
                let reaper_handle = tokio::spawn(async move {
                    let mut interval = tokio::time::interval(Duration::from_secs(5));
                    interval.tick().await;
                    loop {
                        interval.tick().await;
                        mgr_reaper.reap_idle_backends().await;
                    }
                });
                *self.inner.reaper_task.lock().await = Some(reaper_handle);

                tracing::info!(port, "Started embedded Rust Lazy MCP Gateway");
                Ok(self.snapshot().await)
            }
            Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
                tracing::info!(
                    port,
                    "Port already bound by external lazy-mcp-gateway; attaching in read-only ExternalAttached mode"
                );
                *self.inner.mode.write().await = McpGatewayMode::ExternalAttached;
                self.inner.serving.store(SERVING_NO, Ordering::Release);
                *self.inner.last_error.write().await = None;
                Ok(self.snapshot().await)
            }
            Err(err) => {
                let msg = format!("Failed to bind Lazy MCP Gateway on 127.0.0.1:{port}: {err}");
                *self.inner.mode.write().await = McpGatewayMode::Error;
                self.inner.serving.store(SERVING_NO, Ordering::Release);
                *self.inner.last_error.write().await = Some(msg.clone());
                Err(VeloxError::Mcp(msg))
            }
        }
    }

    async fn reap_idle_backends(&self) {
        for backend in self.all_backends().await {
            let _ = backend.reap_if_idle().await;
        }
    }

    pub async fn snapshot(&self) -> McpGatewaySnapshot {
        let mode = *self.inner.mode.read().await;
        let error = self.inner.last_error.read().await.clone();
        let mut backends: Vec<Arc<StdioMcpBackend>> =
            self.inner.backends.read().await.values().cloned().collect();
        // Sessions' servers are listed only while they run: asleep they are nothing to manage.
        let sessions: Vec<Arc<StdioMcpBackend>> = self
            .lock_sessions()
            .values()
            .flat_map(|s| s.values().cloned())
            .collect();
        backends.extend(sessions.into_iter().filter(|b| b.pid().is_some()));

        // Collect live PIDs once (pruning crashed idle backends in the same pass) so we only
        // refresh sysinfo on a blocking thread when at least 1 backend is awake.
        let pids: Vec<Option<u32>> = backends.iter().map(|b| b.pid()).collect();

        let target_pids: Vec<Pid> = pids.iter().flatten().map(|&p| Pid::from_u32(p)).collect();
        let mem_by_pid: std::collections::HashMap<u32, f64> = if !target_pids.is_empty() {
            let inner = Arc::clone(&self.inner);
            tokio::task::spawn_blocking(move || {
                let mut sys = inner.sys.lock().unwrap_or_else(|e| e.into_inner());
                sys.refresh_processes_specifics(
                    ProcessesToUpdate::Some(&target_pids),
                    true,
                    ProcessRefreshKind::nothing().with_memory(),
                );
                target_pids
                    .into_iter()
                    .map(|p| {
                        let mb = sys
                            .process(p)
                            .map(|proc_info| {
                                ((proc_info.memory() as f64 / BYTES_PER_MB) * 10.0).round() / 10.0
                            })
                            .unwrap_or(0.0);
                        (p.as_u32(), mb)
                    })
                    .collect()
            })
            .await
            .unwrap_or_default()
        } else {
            std::collections::HashMap::new()
        };

        let mut statuses: Vec<McpBackendStatus> = Vec::with_capacity(backends.len());
        let mut active_backends = 0usize;
        let mut total_memory_mb = 0.0;

        for (backend, pid_opt) in backends.iter().zip(pids) {
            let mb = pid_opt
                .and_then(|p| mem_by_pid.get(&p).copied())
                .unwrap_or(0.0);
            let st = backend.status_snapshot(mb);
            if st.running {
                active_backends += 1;
                total_memory_mb += st.memory_mb;
            }
            statuses.push(st);
        }

        McpGatewaySnapshot {
            mode,
            listen_addr: format!("127.0.0.1:{}", self.inner.port),
            total_backends: statuses.len(),
            active_backends,
            total_memory_mb: (total_memory_mb * 10.0).round() / 10.0,
            backends: statuses,
            error,
        }
    }

    pub async fn sleep_backend(&self, name: &str) -> VeloxResult<McpGatewaySnapshot> {
        let backend = self
            .all_backends()
            .await
            .into_iter()
            .find(|b| b.label() == name);
        if let Some(b) = backend {
            b.sleep().await;
            Ok(self.snapshot().await)
        } else {
            Err(VeloxError::Mcp(format!("Unknown MCP backend: {name}")))
        }
    }

    pub async fn sleep_all(&self) -> VeloxResult<McpGatewaySnapshot> {
        let backends = self.all_backends().await;
        futures_util::future::join_all(backends.iter().map(|b| b.sleep())).await;
        Ok(self.snapshot().await)
    }

    pub async fn shutdown(&self) {
        if let Some(tx) = self.inner.shutdown_tx.lock().await.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.inner.reaper_task.lock().await.take() {
            handle.abort();
        }
        if let Some(handle) = self.inner.server_task.lock().await.take() {
            handle.abort();
        }
        let _ = self.sleep_all().await;
    }
}

/// Deletes files not written for `SESSION_CACHE_MAX_AGE` (a cache is rewritten on every start
/// of its server, so only the ones out of use are that old).
fn prune_old_files(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > SESSION_CACHE_MAX_AGE);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

async fn health_route(State(mgr): State<McpGatewayManager>) -> (StatusCode, Json<Value>) {
    let mode = *mgr.inner.mode.read().await;
    (StatusCode::OK, Json(json!({ "ok": true, "mode": mode })))
}

async fn status_route(
    State(mgr): State<McpGatewayManager>,
) -> (StatusCode, Json<McpGatewaySnapshot>) {
    (StatusCode::OK, Json(mgr.snapshot().await))
}

fn extract_velox_session_id(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get("x-velox-session")?.to_str().ok()?.trim();
    if raw.is_empty() || raw.starts_with("${") {
        None
    } else {
        Some(raw.to_string())
    }
}

async fn mcp_rpc_route(
    AxumPath(name): AxumPath<String>,
    State(mgr): State<McpGatewayManager>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let session_id = extract_velox_session_id(&headers);
    let builtin = mgr.inner.builtins.read().await.get(&name).cloned();
    if let Some(handler) = builtin {
        return match handler.handle_jsonrpc_with_session(body, session_id).await {
            Some(response) => (StatusCode::OK, Json(response)),
            None => (StatusCode::ACCEPTED, Json(json!({ "ok": true }))),
        };
    }

    let backend = mgr.inner.backends.read().await.get(&name).cloned();
    let Some(backend) = backend else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Unknown MCP backend: {name}") })),
        );
    };

    answer_from(backend, body).await
}

/// MCP endpoint of one tab: `begin_session` hands these URLs to its Claude.
async fn session_mcp_route(
    AxumPath((session, name)): AxumPath<(String, String)>,
    State(mgr): State<McpGatewayManager>,
    Json(body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let backend = mgr
        .lock_sessions()
        .get(&session)
        .and_then(|backends| backends.get(&name))
        .cloned();
    match backend {
        Some(backend) => answer_from(backend, body).await,
        None => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Unknown MCP server for this session: {name}") })),
        ),
    }
}

async fn session_mcp_delete_route(
    AxumPath(_target): AxumPath<(String, String)>,
) -> StatusCode {
    StatusCode::NO_CONTENT
}

/// Runs the request in its own task: a client that stops waiting (Claude Code gives its first
/// probe little time, and a server may be slow to start) must not discard an answer that, once
/// cached, spares the next start.
async fn answer_from(backend: Arc<StdioMcpBackend>, body: Value) -> (StatusCode, Json<Value>) {
    let req_id = body.get("id").cloned().unwrap_or(Value::Null);
    let answer = tokio::spawn(async move { backend.handle_jsonrpc(body).await })
        .await
        .unwrap_or_else(|err| Err(VeloxError::Mcp(format!("MCP request failed: {err}"))));
    match answer {
        Ok(Some(response)) => (StatusCode::OK, Json(response)),
        Ok(None) => (StatusCode::ACCEPTED, Json(json!({ "ok": true }))),
        // A JSON-RPC error tied to the request id fails only that call on the client; an HTTP
        // 5xx would look like a broken transport for the whole server.
        Err(err) => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": { "code": -32000, "message": err.to_string() }
            })),
        ),
    }
}

/// Agent lifecycle hooks (Claude Code HTTP hooks, AGY hook script). The body is the hook's input;
/// the answer is its JSON output, or empty when the agent should carry on undisturbed.
async fn agent_hook_route(
    AxumPath(agent): AxumPath<String>,
    State(mgr): State<McpGatewayManager>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    let session_id = extract_velox_session_id(&headers);
    let handler = mgr.inner.builtins.read().await.get(TEAM_MCP_NAME).cloned();
    let reply = match (handler, session_id) {
        (Some(handler), Some(sid)) => handler.handle_agent_hook(&sid, &agent, payload).await,
        _ => None,
    };
    match reply {
        Some(json) => Json(json).into_response(),
        None => StatusCode::OK.into_response(),
    }
}

async fn mcp_delete_route(AxumPath(_name): AxumPath<String>) -> StatusCode {
    StatusCode::NO_CONTENT
}

async fn sleep_backend_route(
    AxumPath(name): AxumPath<String>,
    State(mgr): State<McpGatewayManager>,
) -> (StatusCode, Json<Value>) {
    match mgr.sleep_backend(&name).await {
        Ok(snap) => (StatusCode::OK, Json(json!(snap))),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn sleep_all_route(State(mgr): State<McpGatewayManager>) -> (StatusCode, Json<Value>) {
    match mgr.sleep_all().await {
        Ok(snap) => (StatusCode::OK, Json(json!(snap))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn gateway_snapshot_reports_sleeping_backends_at_zero_mb() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-gw-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("backends.json");
        std::fs::write(
            &file,
            r#"{"backends":{"demo":{"command":"node.exe","args":["--version"],"idleMs":60000}}}"#,
        )
        .expect("write backends.json");

        let mgr = McpGatewayManager::with_schema_cache_path(file, 0, None);
        let snap = mgr.snapshot().await;
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(snap.total_backends, 1);
        assert_eq!(snap.active_backends, 0);
        assert_eq!(snap.total_memory_mb, 0.0);
        assert!(!snap.backends[0].running);
        assert_eq!(snap.backends[0].memory_mb, 0.0);
    }

    #[tokio::test]
    async fn reload_keeps_unchanged_backends_and_applies_edits() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-reload-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let file = dir.join("backends.json");
        std::fs::write(
            &file,
            r#"{"backends":{"keep":{"command":"a.exe"},"edit":{"command":"b.exe"},"drop":{"command":"c.exe"}}}"#,
        )
        .expect("write backends.json");
        let mgr = McpGatewayManager::with_schema_cache_path(file.clone(), 0, None);
        let keep_before = mgr.backend("keep").await.expect("keep");
        let edit_before = mgr.backend("edit").await.expect("edit");

        std::fs::write(
            &file,
            r#"{"backends":{"keep":{"command":"a.exe"},"edit":{"command":"b2.exe"},"new":{"command":"d.exe"}}}"#,
        )
        .expect("rewrite backends.json");
        let snap = mgr.reload_backends().await.expect("reload");
        let _ = std::fs::remove_dir_all(&dir);

        let names: Vec<&str> = snap.backends.iter().map(|b| b.name.as_str()).collect();
        assert_eq!(names, vec!["edit", "keep", "new"]);
        assert!(Arc::ptr_eq(&keep_before, &mgr.backend("keep").await.unwrap()));
        let edit_after = mgr.backend("edit").await.unwrap();
        assert!(!Arc::ptr_eq(&edit_before, &edit_after));
        assert_eq!(edit_after.config().command, "b2.exe");
    }

    /// Minimal line-delimited MCP server: answers every request with its own PID.
    #[cfg(windows)]
    const PS_FAKE_SERVER: &str = r#"
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $m = $line | ConvertFrom-Json
  if ($null -eq $m.id -or $null -eq $m.method) { continue }
  if ($m.method -eq 'initialize') {
    $r = @{ jsonrpc = '2.0'; id = $m.id; result = @{ protocolVersion = $m.params.protocolVersion; capabilities = @{}; serverInfo = @{ name = 'ps' } } }
  } else {
    $r = @{ jsonrpc = '2.0'; id = $m.id; result = @{ pid = $PID; method = $m.method } }
  }
  [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress -Depth 6))
}
"#;

    #[cfg(windows)]
    #[tokio::test]
    async fn real_stdio_process_is_shared_through_the_http_route_and_killed_on_sleep() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-real-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let script = dir.join("server.ps1");
        std::fs::write(&script, PS_FAKE_SERVER).expect("write script");
        let file = dir.join("backends.json");
        let backends = json!({ "backends": { "ps": {
            "command": "powershell",
            "args": ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
            "idleMs": 60000
        }}});
        std::fs::write(&file, backends.to_string()).expect("write backends.json");
        let mgr = McpGatewayManager::with_schema_cache_path(file, 0, None);

        let call = |client: &str| {
            let mgr = mgr.clone();
            let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":client}});
            async move {
                mcp_rpc_route(
                    AxumPath("ps".to_string()),
                    State(mgr),
                    HeaderMap::new(),
                    Json(body),
                )
                .await
            }
        };
        let ((s1, Json(r1)), (s2, Json(r2))) = tokio::join!(call("tab-1"), call("tab-2"));
        assert_eq!(s1, StatusCode::OK, "{r1}");
        assert_eq!(s2, StatusCode::OK, "{r2}");
        assert_eq!(r1["id"], json!(1));
        assert_eq!(r2["id"], json!(1));
        let pid = r1["result"]["pid"].as_u64().expect("pid from the server");
        assert_eq!(r2["result"]["pid"].as_u64(), Some(pid), "both tabs hit one process");

        let snap = mgr.snapshot().await;
        assert_eq!(snap.active_backends, 1);
        assert_eq!(snap.backends[0].pid, Some(pid as u32));

        mgr.sleep_all().await.expect("sleep all");
        let mut sys = System::new();
        let mut gone = false;
        for _ in 0..40 {
            sys.refresh_processes(ProcessesToUpdate::Some(&[Pid::from_u32(pid as u32)]), true);
            if sys.process(Pid::from_u32(pid as u32)).is_none() {
                gone = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let _ = std::fs::remove_dir_all(&dir);
        assert!(gone, "backend process {pid} should be killed by sleep");
        assert_eq!(mgr.snapshot().await.active_backends, 0);
    }

    /// Two tabs with the same server: no process until the first call, one each after it, in the
    /// tab's folder, and gone when the tab ends.
    #[cfg(windows)]
    #[tokio::test]
    async fn session_servers_start_on_first_call_per_tab_and_stop_with_it() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-tab-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let script = dir.join("server.ps1");
        std::fs::write(&script, PS_FAKE_SERVER).expect("write script");
        let claude = dir.join(".claude.json");
        let config = json!({ "mcpServers": { "ps": { "command": "powershell", "args":
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script] }}});
        std::fs::write(&claude, config.to_string()).expect("write config");
        let cache = dir.join("cache").join("schemas.json");
        let mgr =
            McpGatewayManager::with_schema_cache_path(dir.join("none.json"), 0, Some(cache));
        let begin = |sid: &str| mgr.begin_session(sid, &claude, &dir, &HashMap::new(), &dir);

        mgr.inner.serving.store(SERVING_NO, Ordering::Release);
        assert_eq!(begin("tab-1"), None, "without a gateway Claude starts its own servers");
        mgr.inner.serving.store(SERVING_YES, Ordering::Release);
        let written = begin("tab-1").expect("launch config");
        assert!(std::fs::read_to_string(written).expect("read").contains("/session/tab-1/mcp/ps"));
        begin("tab-2").expect("launch config");
        assert!(mgr.backend_pids().await.is_empty(), "nothing runs before it is used");

        let send = |sid: &str, method: &str| {
            let body = json!({"jsonrpc":"2.0","id":1,"method":method,"params":{}});
            session_mcp_route(
                AxumPath((sid.to_string(), "ps".to_string())),
                State(mgr.clone()),
                Json(body),
            )
        };
        let ((_, Json(r1)), (_, Json(r2))) =
            tokio::join!(send("tab-1", "tools/call"), send("tab-2", "tools/call"));
        let pid1 = r1["result"]["pid"].as_u64().expect("pid") as u32;
        let pid2 = r2["result"]["pid"].as_u64().expect("pid") as u32;
        assert_ne!(pid1, pid2, "each tab has its own process");
        let shown = mgr.snapshot().await;
        assert_eq!(shown.active_backends, 2);
        assert!(shown.backends.iter().any(|b| b.name == "ps · tab-1"));

        // Listed once, then answered from the cache, also for a tab opened later and even if
        // the client that asked did not wait for the answer.
        let impatient = futures_util::FutureExt::now_or_never(send("tab-1", "tools/list"));
        assert!(impatient.is_none());
        tokio::time::sleep(Duration::from_millis(1_500)).await;
        mgr.end_session("tab-1");
        assert_eq!(mgr.backend_pids().await, [pid2]);
        assert_eq!(send("tab-1", "tools/list").await.0, StatusCode::NOT_FOUND);
        let mut cached = false;
        for _ in 0..40 {
            begin("tab-3").expect("launch config");
            let _ = send("tab-3", "tools/list").await;
            cached = mgr.backend_pids().await == [pid2];
            if cached {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(cached, "a known server answers its lists without starting");

        mgr.sleep_all().await.expect("sleep all");
        assert!(mgr.backend_pids().await.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    // == Lane Q ==
    /// A real process whose stderr prints its secret: the connector log must show `••••`, the
    /// tool call must be counted, and a restart must start a new process.
    #[cfg(windows)]
    #[tokio::test]
    async fn real_backend_stderr_is_logged_redacted_and_calls_are_counted() {
        use crate::connectors::runtime::{existing_stats, LogStream};
        use crate::connectors::secrets::{secret_name, secret_ref, system_store};

        let dir = std::env::temp_dir().join(format!("velox-mcp-q-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let script = dir.join("server.ps1");
        let noisy = format!(
            "[Console]::Error.WriteLine(\"booting with token $env:Q_TOKEN\")\n{PS_FAKE_SERVER}"
        );
        std::fs::write(&script, noisy).expect("write script");

        let connector = format!("q-test-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
        let secret = secret_name(&connector, "token");
        let value = format!("qsecret-{}", uuid::Uuid::new_v4().simple());
        system_store().set(&secret, &value).expect("store secret");

        let backend_name = format!("{connector}-gw");
        let file = dir.join("backends.json");
        let backends = json!({ "backends": { backend_name.clone(): {
            "command": "powershell",
            "args": ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
            "env": { "Q_TOKEN": secret_ref(&secret) },
            "idleMs": 60000
        }}});
        std::fs::write(&file, backends.to_string()).expect("write backends.json");
        let mgr = McpGatewayManager::with_schema_cache_path(file, 0, None);

        let call = json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"x"}});
        let response = mgr.call_backend(&backend_name, call).await;
        let stats = existing_stats(&backend_name).expect("gateway registered stats");
        let first_pid = mgr.backend(&backend_name).await.unwrap().pid();

        // stderr arrives asynchronously.
        let mut stderr_line = None;
        for _ in 0..50 {
            stderr_line = stats
                .logs()
                .into_iter()
                .find(|l| l.stream == LogStream::Stderr)
                .map(|l| l.text);
            if stderr_line.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        mgr.restart_backend(&backend_name).await.expect("restart");
        let mut second_pid = None;
        for _ in 0..80 {
            second_pid = mgr.backend(&backend_name).await.unwrap().pid();
            if second_pid.is_some() && second_pid != first_pid {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        mgr.sleep_all().await.expect("sleep all");
        let _ = system_store().delete(&secret);
        let _ = std::fs::remove_dir_all(&dir);

        response.expect("tool call").expect("answer");
        assert_eq!(stats.snapshot().call_count, 1);
        assert_eq!(stderr_line.as_deref(), Some("booting with token ••••"));
        assert!(stats.logs().iter().all(|l| !l.text.contains(&value)));
        assert!(stats.logs().iter().any(|l| l.text == "Restart requested"));
        assert!(second_pid.is_some() && second_pid != first_pid, "restart starts a new process");
    }

    struct CaptureSessionBuiltin {
        seen: std::sync::Mutex<Vec<Option<String>>>,
    }

    impl BuiltinMcp for CaptureSessionBuiltin {
        fn handle_jsonrpc(&self, _request: Value) -> crate::team::api::BoxFuture<'_, Option<Value>> {
            Box::pin(async { Some(json!({ "ok": true })) })
        }

        fn handle_jsonrpc_with_session(
            &self,
            _request: Value,
            session_id: Option<String>,
        ) -> crate::team::api::BoxFuture<'_, Option<Value>> {
            self.seen.lock().unwrap().push(session_id);
            Box::pin(async { Some(json!({ "ok": true })) })
        }
    }

    struct HookBuiltin;

    impl BuiltinMcp for HookBuiltin {
        fn handle_jsonrpc(&self, _request: Value) -> crate::team::api::BoxFuture<'_, Option<Value>> {
            Box::pin(async { None })
        }

        fn handle_agent_hook(
            &self,
            session_id: &str,
            agent: &str,
            payload: Value,
        ) -> crate::team::api::BoxFuture<'_, Option<Value>> {
            let reply = (payload["say"] == true).then(|| json!({ "sid": session_id, "agent": agent }));
            Box::pin(async move { reply })
        }
    }

    #[tokio::test]
    async fn agent_hook_route_answers_json_or_an_empty_ok() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-hook-{}", uuid::Uuid::new_v4()));
        let mgr = McpGatewayManager::with_schema_cache_path(dir.join("backends.json"), 0, None);
        mgr.register_builtin(TEAM_MCP_NAME, Arc::new(HookBuiltin)).await;
        let call = |sid: Option<&str>, payload: Value| {
            let mut headers = HeaderMap::new();
            if let Some(sid) = sid {
                headers.insert("X-Velox-Session", sid.parse().unwrap());
            }
            let route = agent_hook_route(
                AxumPath("claude".to_string()),
                State(mgr.clone()),
                headers,
                Json(payload),
            );
            async move {
                let response = route.await;
                assert_eq!(response.status(), StatusCode::OK);
                let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
                String::from_utf8(body.to_vec()).unwrap()
            }
        };
        let spoken = call(Some("s1"), json!({ "say": true })).await;
        assert_eq!(
            serde_json::from_str::<Value>(&spoken).unwrap(),
            json!({ "sid": "s1", "agent": "claude" })
        );
        assert_eq!(call(Some("s1"), json!({})).await, "");
        assert_eq!(call(None, json!({ "say": true })).await, "");
    }

    #[tokio::test]
    async fn mcp_rpc_route_forwards_valid_velox_session_header_only() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-hdr-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let mgr = McpGatewayManager::with_schema_cache_path(dir.join("backends.json"), 0, None);
        let builtin = Arc::new(CaptureSessionBuiltin {
            seen: std::sync::Mutex::new(Vec::new()),
        });
        mgr.register_builtin("cap", builtin.clone()).await;

        let mut h1 = HeaderMap::new();
        h1.insert("X-Velox-Session", "  sess-123  ".parse().unwrap());
        let _ = mcp_rpc_route(
            AxumPath("cap".to_string()),
            State(mgr.clone()),
            h1,
            Json(json!({"jsonrpc": "2.0", "id": 1})),
        )
        .await;

        let mut h2 = HeaderMap::new();
        h2.insert("X-Velox-Session", "${VELOX_SESSION_ID}".parse().unwrap());
        let _ = mcp_rpc_route(
            AxumPath("cap".to_string()),
            State(mgr.clone()),
            h2,
            Json(json!({"jsonrpc": "2.0", "id": 2})),
        )
        .await;

        let mut h3 = HeaderMap::new();
        h3.insert("X-Velox-Session", "   ".parse().unwrap());
        let _ = mcp_rpc_route(
            AxumPath("cap".to_string()),
            State(mgr),
            h3,
            Json(json!({"jsonrpc": "2.0", "id": 3})),
        )
        .await;

        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            *builtin.seen.lock().unwrap(),
            vec![Some("sess-123".to_string()), None, None]
        );
    }
}
