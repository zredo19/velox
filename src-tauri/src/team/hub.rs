//! `TeamHub`: central Velox Online state (config, local shared sessions, peers, tasks) and the
//! `TeamApi` implementation.

use crate::domain::agent::{AgentKind, AgentPreset};
use crate::domain::config::{
    default_max_spawned, OrchestrationConfig, PeerConfig, TeamConfig, UsageConfig,
};
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::{
    LaunchOptions, NewSessionExtras, SessionRecord, SessionStatus, WorktreeInfo,
};
use crate::git::ops as git_ops;
use crate::git::slug as git_slug;
use crate::git::RemoveWorktreeMode;
use crate::progress::tasks::{
    SessionProgressEvent, TaskProgress, TaskProgressStore, TaskUpdate, EVT_SESSION_PROGRESS,
};
use crate::pty::manager::StreamPos;
use crate::session::detector::{
    detect_activity_from_lines, last_osc_title, render_screen_lines, AgentActivity,
};
use crate::session::manager::{SessionManager, SessionTap};
use crate::team::api::{
    resolve_session_by_query, BoxFuture, LocalMessageEvent, LocalMessageReceipt,
    LocalMessageStatus, LocalSessionInfo, PeerConnectionKind, PeerStatus, SendLocalMessageRequest,
    SendTaskRequest, SessionTarget, SpawnRequestState, SpawnRequestTicket, SpawnSessionRequest,
    SpawnSessionResult, TaskDirection, TaskTicket, TeamApi, TeamSnapshot,
    EVT_SESSION_GRAPH_UPDATED, EVT_SPAWN_REQUESTS_UPDATED, EVT_TEAM_LOCAL_MESSAGE,
    EVT_TEAM_TASKS_UPDATED, EVT_TEAM_UPDATED,
};
use crate::team::client::PeerClient;
use crate::team::delivery::{build_task_input, CHUNK_DELAY_MS};
use crate::team::graph::{GraphMessageStatus, SessionGraphSnapshot, SessionGraphStore};
use crate::team::identity::{
    format_invite_code, load_or_create_secret_key, parse_peer_input, team_key_path,
};
use crate::team::protocol::{
    RemoteSessionInfo, ServerMsg, TaskState, MAX_READ_LINES, MAX_SNAPSHOT_BYTES,
    MAX_TASK_TEXT_BYTES, MAX_TERMINAL_INPUT_BYTES, TEAM_ALPN,
};
use crate::team::server::spawn_accept_loop;
use crate::team::summary::{
    refresh_summary_batch, SummaryBatchItem, SummaryBatchResult, TranscriptFileMeta,
};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::Utc;
use futures_util::StreamExt;
use iroh::address_lookup::memory::MemoryLookup;
use iroh::endpoint::{presets, QuicTransportConfig};
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl, SecretKey, Watcher};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock, Weak};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot, watch, Notify};
use tokio::task::JoinHandle;
use uuid::Uuid;

mod account_relay;
mod accounts;
mod cleanup;
mod initial_prompt;
mod orchestration;
pub(crate) use accounts::exact_preset_id;
use orchestration::RelayPhase;

const DEFAULT_PTY_COLS: u16 = 120;
const DEFAULT_PTY_ROWS: u16 = 30;
const HUB_TICK_INTERVAL: Duration = Duration::from_secs(2);
const IDLE_TASK_EXPIRE_INTERVAL: Duration = Duration::from_secs(30);
const SUMMARY_CACHE_TTL: Duration = Duration::from_secs(15);
const TASK_EXPIRY: Duration = Duration::from_secs(30 * 60);
const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);
const RATE_LIMIT_MAX_TASKS: usize = 20;
const MAX_TICKETS_RETAINED: usize = 200;
const MAX_TICKETS_RETURNED: usize = 50;
const ACTIVITY_SCROLLBACK_BYTES: usize = 256 * 1024;
const MAX_READ_SCROLLBACK_BYTES: usize = 512 * 1024;
const VT100_SCROLLBACK_LINES: usize = 2000;
/// Snapshots at or below this threshold are sent verbatim without VT100 compaction overhead.
pub(crate) const COMPACT_SNAPSHOT_THRESHOLD_BYTES: usize = 32 * 1024;
/// Maximum raw scrollback tail fed into the VT100 compactor when building a snapshot.
const COMPACT_SOURCE_MAX_BYTES: usize = 512 * 1024;
/// Recent scrollback rows retained above the visible viewport in a compacted normal-screen snapshot.
const COMPACT_SCROLLBACK_ROWS: usize = 150;
/// Upper bounds for terminal sizes fed to vt100. `cols`/`rows` can come from a remote peer:
/// unclamped, `65535 x 65535` makes vt100 allocate billions of cells and the app aborts (OOM).
const MAX_TERMINAL_COLS: u16 = 1000;
const MAX_TERMINAL_ROWS: u16 = 500;
const LOCAL_QUEUE_POLL_INTERVAL: Duration = Duration::from_millis(200);
const LOCAL_QUEUE_TIMEOUT: Duration = Duration::from_secs(120);
const LOCAL_SEND_WAIT_TIMEOUT: Duration = Duration::from_secs(15);

/// Minimal session backend interface so `TeamHub` can run against either `SessionManager` or a fake.
pub trait LocalSessions: Send + Sync {
    fn list_sessions(&self) -> Vec<SessionRecord>;
    fn pty_size(&self, session_id: &str) -> Option<(u16, u16)>;
    fn get_scrollback_with_pos(&self, session_id: &str) -> (Vec<u8>, StreamPos);
    fn get_scrollback_tail_with_pos(
        &self,
        session_id: &str,
        max_bytes: usize,
    ) -> (Vec<u8>, StreamPos) {
        let (mut bytes, pos) = self.get_scrollback_with_pos(session_id);
        if bytes.len() > max_bytes {
            let drain = bytes.len() - max_bytes;
            bytes.drain(..drain);
        }
        (bytes, pos)
    }
    fn write_pty_bytes(&self, session_id: &str, data: &[u8]) -> VeloxResult<()>;
    fn is_pty_alive(&self, session_id: &str) -> bool;
    /// The user has unsent text in that terminal, or just pressed a key there.
    fn user_is_typing(&self, _session_id: &str) -> bool {
        false
    }
    fn wake_session(
        &self,
        session_id: &str,
        cols: u16,
        rows: u16,
    ) -> VeloxResult<SessionRecord>;

    // == Lane I ==
    fn create_worktree_session(
        &self,
        _preset_id: &str,
        _worktree: WorktreeInfo,
        _title: Option<String>,
        _cols: u16,
        _rows: u16,
        _extras: NewSessionExtras,
    ) -> VeloxResult<SessionRecord> {
        Err(VeloxError::InvalidInput(
            "Creating worktree sessions is not supported by this backend".to_string(),
        ))
    }

    fn git_worktree_root(&self) -> String {
        String::new()
    }

    fn orchestration_max_spawned(&self) -> usize {
        default_max_spawned()
    }

    fn orchestration_auto_approve_spawn(&self) -> bool {
        false
    }

    fn list_presets(&self) -> Vec<AgentPreset> {
        Vec::new()
    }

    fn orchestration(&self) -> OrchestrationConfig {
        OrchestrationConfig {
            max_spawned: self.orchestration_max_spawned(),
            auto_approve_spawn: self.orchestration_auto_approve_spawn(),
            ..OrchestrationConfig::default()
        }
    }

    fn usage_config(&self) -> Option<UsageConfig> {
        None
    }

    /// Opens a fresh conversation in the same folder as `session_id`, on `preset_id` or else on the
    /// same account.
    fn create_successor(
        &self,
        _session_id: &str,
        _title: String,
        _preset_id: Option<&str>,
        _cols: u16,
        _rows: u16,
    ) -> VeloxResult<SessionRecord> {
        Err(VeloxError::InvalidInput(
            "Relaying sessions is not supported by this backend".to_string(),
        ))
    }

    fn sleep_session(&self, _session_id: &str) -> VeloxResult<SessionRecord> {
        Err(VeloxError::InvalidInput(
            "Putting sessions to sleep is not supported by this backend".to_string(),
        ))
    }

    fn close_session(&self, _session_id: &str) -> VeloxResult<()> {
        Err(VeloxError::InvalidInput(
            "Closing sessions is not supported by this backend".to_string(),
        ))
    }

    fn update_session(
        &self,
        session_id: &str,
        _update: &mut dyn FnMut(&mut SessionRecord),
    ) -> VeloxResult<SessionRecord> {
        Err(VeloxError::SessionNotFound(session_id.to_string()))
    }

    fn handoffs_dir(&self) -> PathBuf {
        crate::domain::config::velox_config_dir().join("handoffs")
    }

    /// Time since a live session last printed something. `None`: not known.
    fn quiet_for(&self, _session_id: &str) -> Option<Duration> {
        None
    }

    /// Whether `list_sessions` has every session that may own a folder in the worktree root.
    /// Without that, a folder with no session here cannot be taken for abandoned.
    fn knows_every_session(&self) -> bool {
        false
    }
}

impl LocalSessions for SessionManager {
    fn list_sessions(&self) -> Vec<SessionRecord> {
        SessionManager::list_sessions(self)
    }

    fn pty_size(&self, session_id: &str) -> Option<(u16, u16)> {
        SessionManager::pty_size(self, session_id)
    }

    fn get_scrollback_with_pos(&self, session_id: &str) -> (Vec<u8>, StreamPos) {
        SessionManager::get_scrollback_with_pos(self, session_id)
    }

    fn get_scrollback_tail_with_pos(
        &self,
        session_id: &str,
        max_bytes: usize,
    ) -> (Vec<u8>, StreamPos) {
        SessionManager::get_scrollback_tail_with_pos(self, session_id, max_bytes)
    }

    fn write_pty_bytes(&self, session_id: &str, data: &[u8]) -> VeloxResult<()> {
        SessionManager::write_pty_bytes(self, session_id, data)
    }

    fn is_pty_alive(&self, session_id: &str) -> bool {
        SessionManager::is_pty_alive(self, session_id)
    }

    fn user_is_typing(&self, session_id: &str) -> bool {
        SessionManager::user_is_typing(self, session_id)
    }

    fn wake_session(
        &self,
        session_id: &str,
        cols: u16,
        rows: u16,
    ) -> VeloxResult<SessionRecord> {
        SessionManager::wake_session_headless(self, session_id, cols, rows)
    }

    // == Lane I ==
    fn create_worktree_session(
        &self,
        preset_id: &str,
        worktree: WorktreeInfo,
        title: Option<String>,
        cols: u16,
        rows: u16,
        extras: NewSessionExtras,
    ) -> VeloxResult<SessionRecord> {
        SessionManager::create_worktree_session_headless(
            self, preset_id, worktree, title, cols, rows, extras,
        )
    }

    fn orchestration(&self) -> OrchestrationConfig {
        SessionManager::get_config(self).orchestration
    }

    fn usage_config(&self) -> Option<UsageConfig> {
        Some(SessionManager::get_config(self).usage)
    }

    fn create_successor(
        &self,
        session_id: &str,
        title: String,
        preset_id: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> VeloxResult<SessionRecord> {
        SessionManager::create_successor_headless(self, session_id, title, preset_id, cols, rows)
    }

    fn sleep_session(&self, session_id: &str) -> VeloxResult<SessionRecord> {
        SessionManager::sleep_session_headless(self, session_id)
    }

    fn close_session(&self, session_id: &str) -> VeloxResult<()> {
        SessionManager::close_session_headless(self, session_id)
    }

    fn update_session(
        &self,
        session_id: &str,
        update: &mut dyn FnMut(&mut SessionRecord),
    ) -> VeloxResult<SessionRecord> {
        SessionManager::update_session_headless(self, session_id, update)
    }

    fn quiet_for(&self, session_id: &str) -> Option<Duration> {
        SessionManager::quiet_for(self, session_id)
    }

    fn knows_every_session(&self) -> bool {
        SessionManager::knows_every_session(self)
    }

    fn git_worktree_root(&self) -> String {
        SessionManager::get_config(self).git.worktree_root
    }

    fn orchestration_max_spawned(&self) -> usize {
        SessionManager::get_config(self).orchestration.max_spawned
    }

    fn orchestration_auto_approve_spawn(&self) -> bool {
        SessionManager::get_config(self)
            .orchestration
            .auto_approve_spawn
    }

    fn list_presets(&self) -> Vec<AgentPreset> {
        SessionManager::list_presets(self)
    }
}

/// Event emission sink so `TeamHub` can emit to Tauri in production or a test sink in unit/integration tests.
pub trait EventSink: Send + Sync {
    fn emit_json(&self, event: &str, payload: Value);
}

enum HubEventSink {
    Tauri(AppHandle),
    Custom(Arc<dyn EventSink>),
}

enum TransportProfile {
    Production,
    LocalTest { lookup: MemoryLookup },
}

#[derive(Default)]
struct ServerRuntimeState {
    endpoint_ready: bool,
    endpoint_addr: Option<EndpointAddr>,
    home_relay_url: Option<String>,
    server_error: Option<String>,
}

#[derive(Default, Clone)]
struct PeerRuntimeState {
    online: bool,
    display_name: Option<String>,
    last_error: Option<String>,
    connection_kind: Option<PeerConnectionKind>,
    rtt_ms: Option<u32>,
    sessions: Vec<RemoteSessionInfo>,
    remote_full_control: bool,
}

struct ConnectionEntry {
    tx: mpsc::Sender<ServerMsg>,
    remote_id: EndpointId,
    peer_name: Option<String>,
    /// Canonical `PeerConfig.name` verified cryptographically via `conn.remote_id()`
    /// (never spoofable via `Hello.peerName`).
    verified_peer: String,
    revoke_tx: watch::Sender<bool>,
    remote_full_control: bool,
    last_sent_full_control: Option<bool>,
    last_sent_include_sleeping: bool,
    task_timestamps: VecDeque<Instant>,
}

fn normalized_peer_id(raw: &str) -> String {
    parse_peer_input(raw)
        .map(|(id, _)| id.to_string())
        .unwrap_or_else(|_| raw.trim().to_string())
}

fn peers_topology_eq(a: &[PeerConfig], b: &[PeerConfig]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b.iter()).all(|(x, y)| {
            x.name == y.name
                && normalized_peer_id(&x.endpoint_id) == normalized_peer_id(&y.endpoint_id)
        })
}

fn build_quic_transport_config() -> QuicTransportConfig {
    let mut builder =
        QuicTransportConfig::builder().keep_alive_interval(Duration::from_secs(10));
    if let Ok(idle) = Duration::from_secs(30).try_into() {
        builder = builder.max_idle_timeout(Some(idle));
    }
    builder.build()
}

#[derive(Default)]
struct SharedSessionsCache {
    local_sessions: Vec<LocalSessionInfo>,
    shared_live_ids: HashSet<String>,
    shared_all_sessions: Vec<RemoteSessionInfo>,
    shared_all_ids: HashSet<String>,
}

enum SubPhase {
    Buffering(Vec<(StreamPos, ServerMsg)>),
    Live {
        snap_generation: u64,
        snap_end_offset: u64,
    },
}

struct SubscriberEntry {
    tx: mpsc::Sender<ServerMsg>,
    phase: SubPhase,
}

#[derive(Default)]
struct SubscriberState {
    by_session: HashMap<String, HashMap<u64, SubscriberEntry>>,
    lagged: HashMap<u64, HashSet<String>>,
}

impl SubscriberState {
    fn sync_count(&self, counter: &AtomicUsize) {
        let total: usize = self.by_session.values().map(HashMap::len).sum();
        counter.store(total, Ordering::Release);
    }

    fn cleanup_session_subscribers(
        &mut self,
        session_id: &str,
        lagged_conns: &[u64],
        dead_conns: &[u64],
        counter: &AtomicUsize,
    ) {
        if lagged_conns.is_empty() && dead_conns.is_empty() {
            return;
        }
        if let Some(map) = self.by_session.get_mut(session_id) {
            for conn_id in lagged_conns {
                map.remove(conn_id);
            }
            for conn_id in dead_conns {
                map.remove(conn_id);
            }
            if map.is_empty() {
                self.by_session.remove(session_id);
            }
        }
        for &conn_id in lagged_conns {
            self.lagged
                .entry(conn_id)
                .or_default()
                .insert(session_id.to_string());
        }
        self.sync_count(counter);
    }
}

struct StoredTicket {
    seq: u64,
    ticket: TaskTicket,
    created_instant: Instant,
    requester_conn_id: Option<u64>,
}

struct SummaryCacheEntry {
    fetched_at: Instant,
    agent_session_id: Option<String>,
    transcript_path: Option<PathBuf>,
    file_meta: Option<TranscriptFileMeta>,
    summary: Option<String>,
}

struct ServerTaskHandle {
    shutdown_tx: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

struct LifecycleHandles {
    endpoint: Option<Endpoint>,
    server: Option<ServerTaskHandle>,
    relay_task: Option<JoinHandle<()>>,
    peers: Vec<(PeerConfig, Arc<PeerClient>)>,
    tick_shutdown: Option<oneshot::Sender<()>>,
    tick_task: Option<JoinHandle<()>>,
}

struct QueuedLocalMessage {
    message_id: String,
    from_session_id: Option<String>,
    from_title: String,
    to_session_id: String,
    to_title: String,
    payload: String,
    preview: String,
    woke_up: bool,
    waiting_after_wake: bool,
    enqueued_at: Instant,
    /// Quotes text from other people: never typed while the tab is a plain shell, which would run it.
    agent_only: bool,
    done_tx: Option<oneshot::Sender<Result<(), String>>>,
}

#[derive(Default)]
struct TargetLocalQueue {
    pending: VecDeque<QueuedLocalMessage>,
    worker_running: bool,
}

struct QueuedRemoteInput {
    conn_id: u64,
    tx: mpsc::Sender<ServerMsg>,
    bytes: Vec<u8>,
    enqueued_at: Instant,
}

#[derive(Default)]
struct TargetRemoteInputQueue {
    pending: VecDeque<QueuedRemoteInput>,
    worker_running: bool,
}

fn effective_kind(session: &SessionRecord) -> AgentKind {
    session.active_agent.unwrap_or(session.agent_kind)
}

enum TargetReadiness {
    Ready,
    Wait(String),
    Gone(String),
}

/// Central Velox Online coordinator.
pub struct TeamHub {
    self_weak: Weak<Self>,
    sessions: Arc<dyn LocalSessions>,
    event_sink: RwLock<Option<HubEventSink>>,
    profile: TransportProfile,
    secret_key: Option<SecretKey>,
    identity_error: Option<String>,
    config: RwLock<TeamConfig>,
    server_state: RwLock<ServerRuntimeState>,
    peer_states: RwLock<HashMap<String, PeerRuntimeState>>,
    shared_sessions: RwLock<SharedSessionsCache>,
    connections: Mutex<HashMap<u64, ConnectionEntry>>,
    next_conn_id: AtomicU64,
    subscribers: Mutex<SubscriberState>,
    subscriber_count: AtomicUsize,
    tickets: Mutex<Vec<StoredTicket>>,
    next_ticket_seq: AtomicU64,
    summary_cache: Mutex<HashMap<String, SummaryCacheEntry>>,
    last_emitted_snapshot: Mutex<Option<TeamSnapshot>>,
    local_queues: Mutex<HashMap<String, TargetLocalQueue>>,
    remote_input_queues: Mutex<HashMap<String, TargetRemoteInputQueue>>,
    /// Per-session async mutex serializing multi-chunk `write_prompt_to_pty` writes across the
    /// 150 ms paste-then-Enter delay so concurrent messages never interleave.
    pty_prompt_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    graph: SessionGraphStore,
    // == Lane I ==
    /// Tracks agent-spawned workers (`worker_id -> spawner_id`) and in-flight spawns to enforce
    /// `[orchestration] maxSpawned` atomically without TOCTOU races.
    spawn_tracker: Mutex<SpawnTracker>,
    /// Approval queue and history for `session_spawn` requests (30-min expiry while pending).
    spawn_requests: Mutex<Vec<SpawnRequestEntry>>,
    /// Usage meters of the agent accounts, to spread workers across them.
    usage: OnceLock<Arc<crate::usage::UsageService>>,
    /// Sessions being replaced by a fresh one, keyed by the old session.
    relays: Mutex<HashMap<String, RelayPhase>>,
    /// Last prompt each AGY session was given the orchestration policy for.
    agy_prompts: Mutex<HashMap<String, String>>,
    /// Conversations that already hold the whole orchestration policy, keyed by Velox session.
    policy_given: Mutex<HashMap<String, orchestration::PolicyGiven>>,
    /// Sessions whose agent hooks reach Velox, so a prompt they receive can be confirmed.
    hooked_sessions: Mutex<HashSet<String>>,
    /// Handoffs on their way to a fresh session: its ID, the file name, and whether it arrived.
    handoff_receipts: Mutex<HashMap<String, (String, bool)>>,
    /// What each session was told about its account running out.
    account_relays: Mutex<account_relay::AccountRelays>,
    /// A usage refresh asked for by a session near its limit is running.
    usage_refreshing: AtomicBool,
    /// Steps each agent reports as done.
    progress: TaskProgressStore,
    tick_notify: Notify,
    shutting_down: AtomicBool,
    lifecycle: tokio::sync::Mutex<LifecycleHandles>,
}

impl TeamHub {
    pub fn new(sessions: Arc<SessionManager>, config: TeamConfig) -> Arc<Self> {
        let (secret_key, identity_error) = match load_or_create_secret_key(&team_key_path()) {
            Ok(key) => (Some(key), None),
            Err(err) => {
                tracing::error!(%err, "Failed to load Velox team identity key");
                (None, Some(err.to_string()))
            }
        };
        Self::new_inner(
            sessions,
            None,
            config,
            TransportProfile::Production,
            secret_key,
            identity_error,
            SessionGraphStore::open_default(),
        )
    }

    pub fn new_with_backends(
        sessions: Arc<dyn LocalSessions>,
        event_sink: Option<Arc<dyn EventSink>>,
        config: TeamConfig,
    ) -> Arc<Self> {
        Self::new_for_local_test(
            sessions,
            event_sink,
            config,
            SecretKey::generate(),
            MemoryLookup::new(),
        )
    }

    /// Constructs a `TeamHub` bound to an offline loopback `iroh` profile (`presets::Minimal`,
    /// `RelayMode::Disabled`, shared `MemoryLookup`) for deterministic integration tests.
    pub fn new_for_local_test(
        sessions: Arc<dyn LocalSessions>,
        event_sink: Option<Arc<dyn EventSink>>,
        config: TeamConfig,
        secret_key: SecretKey,
        lookup: MemoryLookup,
    ) -> Arc<Self> {
        Self::new_inner(
            sessions,
            event_sink,
            config,
            TransportProfile::LocalTest { lookup },
            Some(secret_key),
            None,
            SessionGraphStore::in_memory(),
        )
    }

    fn new_inner(
        sessions: Arc<dyn LocalSessions>,
        event_sink: Option<Arc<dyn EventSink>>,
        config: TeamConfig,
        profile: TransportProfile,
        secret_key: Option<SecretKey>,
        identity_error: Option<String>,
        graph: SessionGraphStore,
    ) -> Arc<Self> {
        let initial_server_state = ServerRuntimeState {
            server_error: identity_error.clone(),
            ..ServerRuntimeState::default()
        };
        Arc::new_cyclic(|self_weak| Self {
            self_weak: self_weak.clone(),
            sessions,
            event_sink: RwLock::new(event_sink.map(HubEventSink::Custom)),
            profile,
            secret_key,
            identity_error,
            config: RwLock::new(config),
            server_state: RwLock::new(initial_server_state),
            peer_states: RwLock::new(HashMap::new()),
            shared_sessions: RwLock::new(SharedSessionsCache::default()),
            connections: Mutex::new(HashMap::new()),
            next_conn_id: AtomicU64::new(1),
            subscribers: Mutex::new(SubscriberState::default()),
            subscriber_count: AtomicUsize::new(0),
            tickets: Mutex::new(Vec::new()),
            next_ticket_seq: AtomicU64::new(1),
            summary_cache: Mutex::new(HashMap::new()),
            last_emitted_snapshot: Mutex::new(None),
            local_queues: Mutex::new(HashMap::new()),
            remote_input_queues: Mutex::new(HashMap::new()),
            pty_prompt_locks: Mutex::new(HashMap::new()),
            graph,
            // == Lane I ==
            spawn_tracker: Mutex::new(SpawnTracker::default()),
            spawn_requests: Mutex::new(Vec::new()),
            usage: OnceLock::new(),
            relays: Mutex::new(HashMap::new()),
            agy_prompts: Mutex::new(HashMap::new()),
            policy_given: Mutex::new(HashMap::new()),
            hooked_sessions: Mutex::new(HashSet::new()),
            handoff_receipts: Mutex::new(HashMap::new()),
            account_relays: Mutex::new(account_relay::AccountRelays::default()),
            usage_refreshing: AtomicBool::new(false),
            progress: TaskProgressStore::default(),
            tick_notify: Notify::new(),
            shutting_down: AtomicBool::new(false),
            lifecycle: tokio::sync::Mutex::new(LifecycleHandles {
                endpoint: None,
                server: None,
                relay_task: None,
                peers: Vec::new(),
                tick_shutdown: None,
                tick_task: None,
            }),
        })
    }

    pub fn start(self: &Arc<Self>, app: AppHandle) {
        *self.event_sink.write().unwrap_or_else(|e| e.into_inner()) =
            Some(HubEventSink::Tauri(app));
        self.start_headless();
        self.start_cleanup();
    }

    /// Starts endpoint, accept loop, peer clients, and background tick using the configured `EventSink`.
    pub fn start_headless(self: &Arc<Self>) {
        let hub = Arc::clone(self);
        spawn_on_runtime(async move {
            let local = hub.refresh_local_sessions().await;
            {
                let mut lc = hub.lifecycle.lock().await;
                if hub.shutting_down.load(Ordering::SeqCst) {
                    return;
                }
                hub.restart_endpoint_locked(&mut lc).await;
                hub.restart_clients_locked(&mut lc).await;
                hub.start_tick_task_locked(&mut lc).await;
            }
            hub.emit_snapshot_if_changed(true, Some(local));
        });
    }

    pub async fn apply_config(self: &Arc<Self>, next: TeamConfig) {
        let mut lc = self.lifecycle.lock().await;
        if self.shutting_down.load(Ordering::SeqCst) {
            return;
        }

        let prev = {
            let mut guard = self.config.write().unwrap_or_else(|e| e.into_inner());
            let prev = guard.clone();
            *guard = next.clone();
            prev
        };

        let endpoint_changed = prev.enabled != next.enabled
            || prev.relay_url.trim() != next.relay_url.trim();

        let clients_changed = endpoint_changed
            || prev.display_name != next.display_name
            || !peers_topology_eq(&prev.peers, &next.peers);

        if endpoint_changed {
            self.stop_clients_locked(&mut lc).await;
            self.restart_endpoint_locked(&mut lc).await;
        }
        if clients_changed {
            self.restart_clients_locked(&mut lc).await;
        } else {
            // Hot-toggle full_control over existing PeerClient streams without tearing down mirrors.
            for (peer_cfg, client) in lc.peers.iter_mut() {
                if let Some(updated) = next.peers.iter().find(|p| p.name == peer_cfg.name) {
                    if peer_cfg.full_control != updated.full_control {
                        peer_cfg.full_control = updated.full_control;
                        client.set_full_control(updated.full_control);
                    }
                }
            }
        }
        drop(lc);

        if clients_changed {
            self.sync_inbound_allowlist();
        }

        // Immediately propagate full_control changes to every connected inbound teammate.
        self.sync_inbound_full_control();
        self.tick_notify.notify_one();
        self.emit_snapshot_if_changed(true, None);
    }

    pub async fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        {
            let mut queues = self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
            for (_, mut q) in queues.drain() {
                for mut item in q.pending.drain(..) {
                    if let Some(tx) = item.done_tx.take() {
                        let _ = tx.send(Err("Velox is shutting down".to_string()));
                    }
                }
            }
        }
        {
            let mut rqueues = self
                .remote_input_queues
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            rqueues.clear();
        }

        let mut lc = self.lifecycle.lock().await;
        if let Some(tx) = lc.tick_shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(h) = lc.tick_task.take() {
            h.abort();
            let _ = h.await;
        }
        self.stop_clients_locked(&mut lc).await;
        self.stop_endpoint_locked(&mut lc).await;
    }

    /// Returns this machine's persistent `EndpointId` (Ed25519 public key), if loaded.
    pub fn endpoint_id(&self) -> Option<EndpointId> {
        self.secret_key.as_ref().map(SecretKey::public)
    }

    /// Returns the currently bound `EndpointAddr` while the iroh endpoint is active.
    pub fn endpoint_addr(&self) -> Option<EndpointAddr> {
        self.server_state
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .endpoint_addr
            .clone()
    }

    pub async fn subscribe(&self, peer: &str, session_id: &str) -> VeloxResult<()> {
        let client = self.find_peer_client(peer).await?;
        client.subscribe(session_id).await;
        Ok(())
    }

    pub async fn unsubscribe(&self, peer: &str, session_id: &str) -> VeloxResult<()> {
        let client = self.find_peer_client(peer).await?;
        client.unsubscribe(session_id);
        Ok(())
    }

    /// Sends raw terminal keyboard bytes to a teammate's shared session.
    /// Enforces mutual "Control total" on the client side too (in addition to server enforcement).
    pub async fn send_remote_input(
        &self,
        peer: &str,
        session_id: &str,
        data: &str,
    ) -> VeloxResult<()> {
        let bytes = data.as_bytes();
        if bytes.is_empty() || bytes.len() > MAX_TERMINAL_INPUT_BYTES {
            return Err(VeloxError::InvalidInput(format!(
                "Terminal input must be 1..={MAX_TERMINAL_INPUT_BYTES} bytes"
            )));
        }

        let peer_local_fc = {
            let cfg = self.config.read().unwrap_or_else(|e| e.into_inner());
            if !cfg.enabled {
                return Err(VeloxError::InvalidInput(
                    "Team mode is disabled".to_string(),
                ));
            }
            cfg.peers
                .iter()
                .find(|p| p.name == peer)
                .map(|p| p.full_control)
                .ok_or_else(|| VeloxError::InvalidInput(format!("Unknown peer: {peer}")))?
        };

        let (online, remote_fc) = {
            let ps = self.peer_states.read().unwrap_or_else(|e| e.into_inner());
            ps.get(peer)
                .map(|st| (st.online, st.remote_full_control))
                .unwrap_or((false, false))
        };

        if !online {
            return Err(VeloxError::InvalidInput(format!("Peer '{peer}' is offline")));
        }
        if !(peer_local_fc && remote_fc) {
            return Err(VeloxError::InvalidInput(format!(
                "Control total is not active with '{peer}'"
            )));
        }

        let client = self.find_peer_client(peer).await?;
        client.send_terminal_input(session_id.to_string(), BASE64.encode(bytes))
    }

    pub fn list_tasks(&self) -> Vec<TaskTicket> {
        let guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        Self::recent_tickets_from(&guard)
    }

    fn all_known_session_ids(&self) -> Vec<String> {
        self.sessions
            .list_sessions()
            .into_iter()
            .map(|s| s.id)
            .collect()
    }

    pub fn session_graph_snapshot(&self) -> SessionGraphSnapshot {
        let ids = self.all_known_session_ids();
        self.graph.snapshot(&ids)
    }

    pub fn set_session_leader(
        &self,
        session_id: &str,
        leader_id: Option<&str>,
    ) -> VeloxResult<SessionGraphSnapshot> {
        let ids = self.all_known_session_ids();
        let snap = self.graph.set_leader(session_id, leader_id, &ids)?;
        self.emit_event(EVT_SESSION_GRAPH_UPDATED, &snap);
        Ok(snap)
    }

    pub fn reset_session_leader(&self, session_id: &str) -> SessionGraphSnapshot {
        let ids = self.all_known_session_ids();
        let snap = self.graph.reset_leader(session_id, &ids);
        self.emit_event(EVT_SESSION_GRAPH_UPDATED, &snap);
        snap
    }

    pub fn clear_session_graph_history(&self) -> SessionGraphSnapshot {
        let ids = self.all_known_session_ids();
        let snap = self.graph.clear_history(&ids);
        self.emit_event(EVT_SESSION_GRAPH_UPDATED, &snap);
        snap
    }

    /// Triggers an immediate local session refresh (called after session mutations such as `set_session_shared`).
    pub fn sync_local_sessions_now(self: &Arc<Self>) {
        self.tick_notify.notify_one();
        let hub = Arc::clone(self);
        spawn_on_runtime(async move {
            let local = hub.refresh_local_sessions().await;
            hub.emit_snapshot_if_changed(false, Some(local));
        });
    }

    /// Steps reported by the agent of each session.
    pub fn task_progress(&self) -> HashMap<String, TaskProgress> {
        self.progress.snapshot()
    }

    fn emit_progress(&self, session_id: String, progress: Option<TaskProgress>) {
        self.emit_event(
            EVT_SESSION_PROGRESS,
            &SessionProgressEvent {
                session_id,
                progress,
            },
        );
    }

    /// Drops the progress of sessions that are not in `sessions` anymore.
    fn forget_closed_progress(&self, sessions: &[SessionRecord]) {
        let open: HashSet<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        for closed in self.progress.retain(&open) {
            self.emit_progress(closed, None);
        }
    }

    pub async fn respond_task(&self, request_id: &str, accept: bool) -> VeloxResult<TaskTicket> {
        let (session_id, text, requester_conn_id) = {
            let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard
                .iter_mut()
                .find(|t| t.ticket.request_id == request_id)
                .ok_or_else(|| {
                    VeloxError::InvalidInput(format!("Unknown task request: {request_id}"))
                })?;

            if entry.ticket.direction != TaskDirection::Incoming {
                return Err(VeloxError::InvalidInput(
                    "Cannot respond to an outgoing task".to_string(),
                ));
            }
            if entry.ticket.state != TaskState::Pending {
                return Err(VeloxError::InvalidInput(format!(
                    "Task '{}' is no longer pending",
                    request_id
                )));
            }

            if !accept {
                entry.ticket.state = TaskState::Rejected;
                entry.ticket.updated_at = Utc::now().to_rfc3339();
                let ticket = entry.ticket.clone();
                let conn_id = entry.requester_conn_id;
                drop(guard);

                self.notify_requester(conn_id, request_id, TaskState::Rejected, None);
                self.emit_tasks_updated();
                return Ok(ticket);
            }

            // Atomically claim the ticket before releasing `self.tickets` so concurrent
            // Accept clicks or `expire_stale_tasks()` cannot double-deliver or race.
            entry.ticket.state = TaskState::Accepted;
            entry.ticket.updated_at = Utc::now().to_rfc3339();
            (
                entry.ticket.session_id.clone(),
                entry.ticket.text.clone(),
                entry.requester_conn_id,
            )
        };

        let target = self
            .sessions
            .list_sessions()
            .into_iter()
            .find(|s| s.id == session_id);
        let target_valid = match &target {
            Some(s) if is_live_status(s.status) => {
                requester_conn_id.is_none() || s.shared
            }
            _ => false,
        };

        if !target_valid {
            let msg = "Target session is unavailable or no longer shared".to_string();
            let ticket = self.update_ticket_state(request_id, TaskState::Failed, Some(msg.clone()));
            self.notify_requester(requester_conn_id, request_id, TaskState::Failed, Some(msg));
            self.emit_tasks_updated();
            return ticket.ok_or(VeloxError::SessionNotFound(session_id));
        }

        let kind = target
            .as_ref()
            .map(|s| s.active_agent.unwrap_or(s.agent_kind))
            .unwrap_or(crate::domain::agent::AgentKind::Shell);

        self.notify_requester(requester_conn_id, request_id, TaskState::Accepted, None);
        self.emit_tasks_updated();

        let delivery_error = self
            .write_prompt_to_pty(&session_id, kind, &text)
            .await
            .err();

        let (final_state, final_msg) = match delivery_error {
            None => (TaskState::Delivered, None),
            Some(err) => (TaskState::Failed, Some(err)),
        };

        let ticket = self
            .update_ticket_state(request_id, final_state, final_msg.clone())
            .ok_or_else(|| VeloxError::InvalidInput(format!("Task lost: {request_id}")))?;
        self.notify_requester(requester_conn_id, request_id, final_state, final_msg);
        self.emit_tasks_updated();
        Ok(ticket)
    }

    // -----------------------------------------------------------------------
    // Internal & server/client coordination helpers
    // -----------------------------------------------------------------------

    async fn stop_clients_locked(&self, lc: &mut LifecycleHandles) {
        let old_peers = std::mem::take(&mut lc.peers);
        for (_, client) in old_peers {
            client.shutdown().await;
        }
    }

    async fn stop_endpoint_locked(&self, lc: &mut LifecycleHandles) {
        if let Some(srv) = lc.server.take() {
            let _ = srv.shutdown_tx.send(());
            let _ = srv.task.await;
        }
        if let Some(relay_task) = lc.relay_task.take() {
            relay_task.abort();
            let _ = relay_task.await;
        }
        if let Some(ep) = lc.endpoint.take() {
            if let TransportProfile::LocalTest { ref lookup } = self.profile {
                lookup.remove_endpoint_info(ep.id());
            }
            ep.close().await;
        }
        self.set_endpoint_state(false, None, None, self.identity_error.clone());
    }

    async fn bind_endpoint(&self, cfg: &TeamConfig) -> Result<Endpoint, String> {
        let Some(secret_key) = self.secret_key.clone() else {
            return Err(self
                .identity_error
                .clone()
                .unwrap_or_else(|| "Team identity key is unavailable".to_string()));
        };

        let transport_cfg = build_quic_transport_config();

        match &self.profile {
            TransportProfile::LocalTest { lookup } => {
                let ep = Endpoint::builder(presets::Minimal)
                    .secret_key(secret_key)
                    .alpns(vec![TEAM_ALPN.to_vec()])
                    .relay_mode(RelayMode::Disabled)
                    .clear_ip_transports()
                    .bind_addr((Ipv4Addr::LOCALHOST, 0))
                    .map_err(|err| format!("Failed to configure loopback bind address: {err}"))?
                    .address_lookup(lookup.clone())
                    .transport_config(transport_cfg)
                    .bind()
                    .await
                    .map_err(|err| format!("Failed to bind local test iroh endpoint: {err}"))?;
                lookup.set_endpoint_info(ep.addr());
                Ok(ep)
            }
            TransportProfile::Production => {
                let mut builder = Endpoint::builder(presets::N0)
                    .secret_key(secret_key)
                    .alpns(vec![TEAM_ALPN.to_vec()])
                    .transport_config(transport_cfg);

                let relay_trimmed = cfg.relay_url.trim();
                if !relay_trimmed.is_empty() {
                    let relay_url: RelayUrl = relay_trimmed
                        .parse()
                        .map_err(|err| format!("Invalid custom relay URL '{relay_trimmed}': {err}"))?;
                    builder = builder.relay_mode(RelayMode::custom([relay_url]));
                }

                let ep = builder
                    .bind()
                    .await
                    .map_err(|err| format!("Failed to bind iroh P2P endpoint: {err}"))?;

                match iroh_mdns_address_lookup::MdnsAddressLookup::builder().build(ep.id()) {
                    Ok(mdns) => {
                        if let Ok(lookup) = ep.address_lookup() {
                            lookup.add(mdns);
                        }
                    }
                    Err(err) => {
                        tracing::warn!(
                            %err,
                            "LAN mDNS address lookup unavailable; continuing with WAN discovery"
                        );
                    }
                }

                Ok(ep)
            }
        }
    }

    async fn restart_endpoint_locked(self: &Arc<Self>, lc: &mut LifecycleHandles) {
        self.stop_endpoint_locked(lc).await;

        if self.shutting_down.load(Ordering::SeqCst) {
            return;
        }

        let cfg = self.config_snapshot();
        if !cfg.enabled {
            return;
        }

        let endpoint = match self.bind_endpoint(&cfg).await {
            Ok(ep) => ep,
            Err(err) => {
                tracing::warn!(%err, "Team iroh endpoint failed to start");
                self.set_endpoint_state(false, None, None, Some(err));
                return;
            }
        };

        let addr = endpoint.addr();
        tracing::info!(
            endpoint_id = %endpoint.id().fmt_short(),
            "Team iroh P2P endpoint ready"
        );
        self.set_endpoint_state(true, Some(addr), None, None);

        let (tx, rx) = oneshot::channel();
        let task = spawn_accept_loop(endpoint.clone(), Arc::clone(self), rx);
        lc.server = Some(ServerTaskHandle {
            shutdown_tx: tx,
            task,
        });

        if matches!(self.profile, TransportProfile::Production) {
            let relay_hub = Arc::clone(self);
            let relay_ep = endpoint.clone();
            let relay_task = tokio::spawn(async move {
                let mut stream = relay_ep.home_relay_status().stream();
                let closed = relay_ep.closed();
                tokio::pin!(closed);
                loop {
                    tokio::select! {
                        _ = &mut closed => break,
                        maybe_relays = stream.next() => {
                            let Some(relays) = maybe_relays else { break; };
                            let connected_url = relays
                                .iter()
                                .find(|r| r.is_connected())
                                .map(|r| r.url().to_string());
                            relay_hub.set_home_relay_url(connected_url);
                        }
                    }
                }
            });
            lc.relay_task = Some(relay_task);
        }

        lc.endpoint = Some(endpoint);
    }

    async fn restart_clients_locked(self: &Arc<Self>, lc: &mut LifecycleHandles) {
        self.stop_clients_locked(lc).await;

        if self.shutting_down.load(Ordering::SeqCst) {
            return;
        }

        let cfg = self.config_snapshot();
        {
            let mut ps = self.peer_states.write().unwrap_or_else(|e| e.into_inner());
            ps.clear();
            for peer in &cfg.peers {
                ps.insert(peer.name.clone(), PeerRuntimeState::default());
            }
        }

        if !cfg.enabled {
            return;
        }
        let Some(endpoint) = lc.endpoint.clone() else {
            return;
        };

        let mut started = Vec::with_capacity(cfg.peers.len());
        for peer in cfg.peers {
            let client = PeerClient::start(
                peer.clone(),
                endpoint.clone(),
                cfg.display_name.clone(),
                Arc::clone(self),
                None,
            );
            started.push((peer, client));
        }

        lc.peers = started;
    }

    async fn start_tick_task_locked(self: &Arc<Self>, lc: &mut LifecycleHandles) {
        if let Some(tx) = lc.tick_shutdown.take() {
            let _ = tx.send(());
        }
        if let Some(h) = lc.tick_task.take() {
            h.abort();
            let _ = h.await;
        }

        if self.shutting_down.load(Ordering::SeqCst) {
            return;
        }

        let (tx, mut rx) = oneshot::channel();
        let hub = Arc::clone(self);
        let task = tokio::spawn(async move {
            loop {
                let enabled = hub.config.read().unwrap_or_else(|e| e.into_inner()).enabled;
                if enabled {
                    let mut interval = tokio::time::interval(HUB_TICK_INTERVAL);
                    interval.tick().await;
                    loop {
                        tokio::select! {
                            _ = &mut rx => return,
                            _ = hub.tick_notify.notified() => break,
                            _ = interval.tick() => {
                                let local = hub.refresh_local_sessions().await;
                                hub.expire_stale_tasks();
                                hub.expire_stale_spawn_requests();
                                hub.emit_snapshot_if_changed(false, Some(local));
                                if !hub.config.read().unwrap_or_else(|e| e.into_inner()).enabled {
                                    break;
                                }
                            }
                        }
                    }
                } else {
                    let has_pending_tasks = hub
                        .tickets
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .iter()
                        .any(|t| t.ticket.state == TaskState::Pending);
                    let has_pending_spawns = hub
                        .spawn_requests
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .iter()
                        .any(|s| s.ticket.state == SpawnRequestState::Pending);
                    if has_pending_tasks || has_pending_spawns {
                        tokio::select! {
                            _ = &mut rx => return,
                            _ = hub.tick_notify.notified() => {}
                            _ = tokio::time::sleep(IDLE_TASK_EXPIRE_INTERVAL) => {
                                hub.expire_stale_tasks();
                                hub.expire_stale_spawn_requests();
                            }
                        }
                    } else {
                        tokio::select! {
                            _ = &mut rx => return,
                            _ = hub.tick_notify.notified() => {}
                        }
                    }
                }
            }
        });

        lc.tick_shutdown = Some(tx);
        lc.tick_task = Some(task);
    }

    async fn find_peer_client(&self, peer_name: &str) -> VeloxResult<Arc<PeerClient>> {
        let lc = self.lifecycle.lock().await;
        lc.peers
            .iter()
            .find(|(p, _)| p.name == peer_name)
            .map(|(_, c)| Arc::clone(c))
            .ok_or_else(|| VeloxError::InvalidInput(format!("Unknown peer: {peer_name}")))
    }

    fn collect_stale_summary_items(&self, live: &[&SessionRecord]) -> Vec<SummaryBatchItem> {
        let cache = self.summary_cache.lock().unwrap_or_else(|e| e.into_inner());
        live.iter()
            .filter_map(|s| {
                let existing = cache.get(&s.id);
                let fresh = existing.is_some_and(|entry| {
                    entry.fetched_at.elapsed() < SUMMARY_CACHE_TTL
                        && entry.agent_session_id == s.agent_session_id
                });
                if fresh {
                    return None;
                }
                let same_sid = existing.filter(|e| e.agent_session_id == s.agent_session_id);
                Some(SummaryBatchItem {
                    id: s.id.clone(),
                    kind: s.active_agent.unwrap_or(s.agent_kind),
                    profile: s.profile.clone(),
                    agent_session_id: s.agent_session_id.clone(),
                    cached_path: same_sid.and_then(|e| e.transcript_path.clone()),
                    cached_meta: same_sid.and_then(|e| e.file_meta.clone()),
                    cached_summary: same_sid.and_then(|e| e.summary.clone()),
                })
            })
            .collect()
    }

    fn store_summary_batch(&self, results: Vec<SummaryBatchResult>) {
        if results.is_empty() {
            return;
        }
        let mut cache = self.summary_cache.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        for res in results {
            cache.insert(
                res.id,
                SummaryCacheEntry {
                    fetched_at: now,
                    agent_session_id: res.agent_session_id,
                    transcript_path: res.transcript_path,
                    file_meta: res.file_meta,
                    summary: res.summary,
                },
            );
        }
    }

    async fn refresh_local_sessions(&self) -> Vec<LocalSessionInfo> {
        let raw_sessions = self.sessions.list_sessions();
        self.forget_closed_progress(&raw_sessions);
        let non_exited: Vec<SessionRecord> = raw_sessions
            .into_iter()
            .filter(|s| s.status != SessionStatus::Exited)
            .collect();
        let live: Vec<&SessionRecord> = non_exited
            .iter()
            .filter(|s| is_live_status(s.status))
            .collect();

        // When team mode is disabled, avoid background summary expiration/refresh every 15 s;
        // MCP/Team queries still refresh summaries on demand.
        let team_enabled = self.config.read().unwrap_or_else(|e| e.into_inner()).enabled;
        if team_enabled {
            let to_compute = self.collect_stale_summary_items(&live);
            if !to_compute.is_empty() {
                let computed =
                    tokio::task::spawn_blocking(move || refresh_summary_batch(to_compute))
                        .await
                        .unwrap_or_default();
                self.store_summary_batch(computed);
            }
        }

        let live_ids: HashSet<String> = live.iter().map(|s| s.id.clone()).collect();
        let active_ids: HashSet<String> = non_exited.iter().map(|s| s.id.clone()).collect();
        let mut next_local = Vec::with_capacity(live.len());
        let mut next_shared_live = Vec::new();
        let mut next_shared_live_ids = HashSet::new();
        let mut next_shared_all = Vec::new();
        let mut next_shared_all_ids = HashSet::new();

        {
            let mut cache = self.summary_cache.lock().unwrap_or_else(|e| e.into_inner());
            cache.retain(|id, _| live_ids.contains(id));

            for s in non_exited {
                let summary = cache.get(&s.id).and_then(|e| e.summary.clone());
                let is_live = is_live_status(s.status);
                let shared = s.shared;
                let local_item = self.session_info_from_record(s, summary);
                if shared {
                    next_shared_all_ids.insert(local_item.info.id.clone());
                    next_shared_all.push(local_item.info.clone());
                    if is_live {
                        next_shared_live_ids.insert(local_item.info.id.clone());
                        next_shared_live.push(local_item.info.clone());
                    }
                }
                if is_live {
                    next_local.push(local_item);
                }
            }
        }

        let (gone_ids, slept_ids, live_changed, all_changed) = {
            let mut shared = self
                .shared_sessions
                .write()
                .unwrap_or_else(|e| e.into_inner());

            let gone_ids: Vec<String> = shared
                .shared_all_ids
                .difference(&next_shared_all_ids)
                .cloned()
                .collect();
            let slept_ids: Vec<String> = shared
                .shared_live_ids
                .difference(&next_shared_live_ids)
                .filter(|id| next_shared_all_ids.contains(*id))
                .cloned()
                .collect();

            let prev_shared_live = shared
                .local_sessions
                .iter()
                .filter(|s| s.shared)
                .map(|s| &s.info);
            let live_changed = prev_shared_live.clone().count() != next_shared_live.len()
                || prev_shared_live.zip(next_shared_live.iter()).any(|(a, b)| a != b);
            let all_changed = shared.shared_all_sessions != next_shared_all;

            shared.local_sessions = next_local.clone();
            shared.shared_live_ids = next_shared_live_ids;
            shared.shared_all_sessions = next_shared_all.clone();
            shared.shared_all_ids = next_shared_all_ids;

            (gone_ids, slept_ids, live_changed, all_changed)
        };

        // Notify ALL subscribers of sessions that were unshared / exited / closed.
        for gone_id in &gone_ids {
            self.notify_session_gone(gone_id);
        }
        // Sessions that went to sleep (still shared): drop non-full-control subscribers only.
        for slept_id in &slept_ids {
            self.notify_session_gone_non_full_control(slept_id);
        }

        if live_changed || all_changed {
            self.broadcast_sessions_to_connections(
                live_changed.then_some(&next_shared_live),
                all_changed.then_some(&next_shared_all),
            );
        }

        // Prune idle per-session prompt locks for removed sessions.
        self.pty_prompt_locks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|id, lock| active_ids.contains(id) || Arc::strong_count(lock) > 1);

        next_local
    }

    fn expire_stale_tasks(&self) {
        let mut expired_notifications: Vec<(Option<u64>, String)> = Vec::new();
        {
            let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
            let now_str = Utc::now().to_rfc3339();
            for entry in guard.iter_mut() {
                if entry.ticket.state == TaskState::Pending
                    && entry.created_instant.elapsed() >= TASK_EXPIRY
                {
                    entry.ticket.state = TaskState::Expired;
                    entry.ticket.message = Some("Expired after 30 minutes".to_string());
                    entry.ticket.updated_at = now_str.clone();
                    expired_notifications
                        .push((entry.requester_conn_id, entry.ticket.request_id.clone()));
                }
            }
        }

        if !expired_notifications.is_empty() {
            let msg = Some("Expired after 30 minutes".to_string());
            for (conn_id, req_id) in expired_notifications {
                self.notify_requester(conn_id, &req_id, TaskState::Expired, msg.clone());
            }
            self.emit_tasks_updated();
        }
    }

    pub(crate) fn config_snapshot(&self) -> TeamConfig {
        self.config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub(crate) fn display_name(&self) -> String {
        self.config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .display_name
            .clone()
    }

    pub(crate) fn shared_sessions_for_full_control(
        &self,
        include_sleeping: bool,
    ) -> Vec<RemoteSessionInfo> {
        {
            let shared = self
                .shared_sessions
                .read()
                .unwrap_or_else(|e| e.into_inner());
            if include_sleeping {
                if !shared.shared_all_sessions.is_empty() {
                    return shared.shared_all_sessions.clone();
                }
            } else if !shared.local_sessions.is_empty() {
                return shared
                    .local_sessions
                    .iter()
                    .filter(|s| s.shared)
                    .map(|s| s.info.clone())
                    .collect();
            }
        }

        self.sessions
            .list_sessions()
            .into_iter()
            .filter(|s| {
                s.shared
                    && s.status != SessionStatus::Exited
                    && (include_sleeping || is_live_status(s.status))
            })
            .map(|s| {
                let (cols, rows) = self
                    .sessions
                    .pty_size(&s.id)
                    .unwrap_or((DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS));
                RemoteSessionInfo {
                    id: s.id,
                    title: s.title,
                    agent_kind: s.agent_kind,
                    active_agent: s.active_agent,
                    status: s.status,
                    folder: cwd_basename(&s.cwd),
                    last_active_at: s.last_active_at,
                    summary: None,
                    cols,
                    rows,
                }
            })
            .collect()
    }

    /// Checks whether a TLS-authenticated `EndpointId` is allowlisted in `config.team.peers`,
    /// returning the canonical `PeerConfig.name` if allowed.
    pub(crate) fn resolve_allowed_peer_by_id(&self, remote_id: EndpointId) -> Option<String> {
        let cfg = self.config.read().unwrap_or_else(|e| e.into_inner());
        if !cfg.enabled {
            return None;
        }
        cfg.peers.iter().find_map(|p| {
            let (parsed_id, _) = parse_peer_input(&p.endpoint_id).ok()?;
            (parsed_id == remote_id).then(|| p.name.clone())
        })
    }

    /// Re-evaluates all active inbound connections after a peer-list update:
    /// revokes (immediately terminates) any connection whose `EndpointId` was removed,
    /// and updates `verified_peer` if a peer was renamed.
    fn sync_inbound_allowlist(&self) {
        let snapshot: Vec<(u64, EndpointId)> = {
            self.connections
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .map(|(&cid, c)| (cid, c.remote_id))
                .collect()
        };

        let resolved: Vec<(u64, Option<String>)> = snapshot
            .into_iter()
            .map(|(cid, rid)| (cid, self.resolve_allowed_peer_by_id(rid)))
            .collect();

        let mut to_revoke = Vec::new();
        {
            let mut conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            for (cid, maybe_name) in resolved {
                if let Some(entry) = conns.get_mut(&cid) {
                    match maybe_name {
                        Some(canonical_name) => {
                            entry.verified_peer = canonical_name;
                        }
                        None => {
                            tracing::info!(
                                conn_id = cid,
                                remote_id = %entry.remote_id.fmt_short(),
                                "Revoking inbound iroh connection after peer removal"
                            );
                            to_revoke.push(entry.revoke_tx.clone());
                        }
                    }
                }
            }
        }

        for revoke_tx in to_revoke {
            let _ = revoke_tx.send(true);
        }
    }

    /// Resolves whether THIS machine enabled `full_control` for a cryptographically verified `PeerConfig.name`.
    fn local_full_control_for_verified_peer(&self, verified_peer: &str) -> bool {
        self.config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .peers
            .iter()
            .find(|p| p.name.eq_ignore_ascii_case(verified_peer))
            .is_some_and(|p| p.full_control)
    }

    fn is_conn_mutual_full_control(&self, conn_id: u64) -> bool {
        let (verified_peer, remote_fc) = {
            let conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            match conns.get(&conn_id) {
                Some(c) => (c.verified_peer.clone(), c.remote_full_control),
                None => return false,
            }
        };
        remote_fc && self.local_full_control_for_verified_peer(&verified_peer)
    }

    fn sync_inbound_full_control(&self) {
        let conn_peers: Vec<(u64, String, bool)> = {
            self.connections
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .filter(|(_, c)| c.peer_name.is_some())
                .map(|(&cid, c)| (cid, c.verified_peer.clone(), c.remote_full_control))
                .collect()
        };

        let mut to_notify: Vec<(mpsc::Sender<ServerMsg>, bool, Option<bool>)> = Vec::new();
        let mut drop_sleeping_conns: Vec<u64> = Vec::new();

        for (cid, verified_peer, remote_fc) in conn_peers {
            let local_fc = self.local_full_control_for_verified_peer(&verified_peer);
            let mutual = local_fc && remote_fc;
            let mut conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = conns.get_mut(&cid) {
                let fc_changed = entry.last_sent_full_control != Some(local_fc);
                let sleep_vis_changed = entry.last_sent_include_sleeping != mutual;
                if fc_changed || sleep_vis_changed {
                    entry.last_sent_full_control = Some(local_fc);
                    entry.last_sent_include_sleeping = mutual;
                    to_notify.push((
                        entry.tx.clone(),
                        local_fc,
                        sleep_vis_changed.then_some(mutual),
                    ));
                    if sleep_vis_changed && !mutual {
                        drop_sleeping_conns.push(cid);
                    }
                }
            }
        }

        for cid in drop_sleeping_conns {
            self.drop_sleeping_subs_for_conn(cid);
        }

        for (tx, local_fc, sessions_vis) in to_notify {
            let _ = tx.try_send(ServerMsg::FullControl { enabled: local_fc });
            if let Some(include_sleeping) = sessions_vis {
                let _ = tx.try_send(ServerMsg::Sessions {
                    sessions: self.shared_sessions_for_full_control(include_sleeping),
                });
            }
        }
    }

    fn drop_sleeping_subs_for_conn(&self, conn_id: u64) {
        let live_ids: HashSet<String> = self
            .sessions
            .list_sessions()
            .into_iter()
            .filter(|s| is_live_status(s.status))
            .map(|s| s.id)
            .collect();

        let mut gone: Vec<(mpsc::Sender<ServerMsg>, String)> = Vec::new();
        {
            let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(set) = subs.lagged.get_mut(&conn_id) {
                set.retain(|sid| live_ids.contains(sid));
            }
            subs.by_session.retain(|sid, map| {
                if !live_ids.contains(sid) {
                    if let Some(entry) = map.remove(&conn_id) {
                        gone.push((entry.tx, sid.clone()));
                    }
                }
                !map.is_empty()
            });
            subs.sync_count(&self.subscriber_count);
        }

        for (tx, session_id) in gone {
            let _ = tx.try_send(ServerMsg::SessionGone { session_id });
        }
    }

    pub(crate) fn register_connection(
        &self,
        tx: mpsc::Sender<ServerMsg>,
        remote_id: EndpointId,
        verified_peer: String,
        revoke_tx: watch::Sender<bool>,
    ) -> Option<(u64, bool)> {
        let initial_local_fc = self.local_full_control_for_verified_peer(&verified_peer);
        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        self.connections
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                conn_id,
                ConnectionEntry {
                    tx,
                    remote_id,
                    peer_name: None,
                    verified_peer,
                    revoke_tx,
                    remote_full_control: false,
                    last_sent_full_control: Some(initial_local_fc),
                    last_sent_include_sleeping: false,
                    task_timestamps: VecDeque::new(),
                },
            );

        // Re-check allowlist after insertion to close any race with a concurrent `apply_config`.
        if self.resolve_allowed_peer_by_id(remote_id).is_none() {
            self.connections
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&conn_id);
            return None;
        }
        Some((conn_id, initial_local_fc))
    }

    pub(crate) fn unregister_connection(&self, conn_id: u64) {
        let had_name = self
            .connections
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&conn_id)
            .and_then(|c| c.peer_name)
            .is_some();

        {
            let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            subs.lagged.remove(&conn_id);
            subs.by_session.retain(|_, map| {
                map.remove(&conn_id);
                !map.is_empty()
            });
            subs.sync_count(&self.subscriber_count);
        }

        if had_name {
            self.emit_snapshot_if_changed(false, None);
        }
    }

    pub(crate) fn handle_client_hello(
        &self,
        conn_id: u64,
        peer_name: String,
        remote_full_control: bool,
    ) {
        let verified_peer = {
            let conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            match conns.get(&conn_id) {
                Some(entry) => entry.verified_peer.clone(),
                None => return,
            }
        };
        let local_fc = self.local_full_control_for_verified_peer(&verified_peer);
        let mutual = local_fc && remote_full_control;
        let display = if peer_name.trim().is_empty() {
            verified_peer
        } else {
            peer_name
        };

        let (tx, send_fc, send_sleeping) = {
            let mut conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = conns.get_mut(&conn_id) else {
                return;
            };
            entry.peer_name = Some(display);
            entry.remote_full_control = remote_full_control;
            let send_fc = entry.last_sent_full_control != Some(local_fc);
            entry.last_sent_full_control = Some(local_fc);
            let send_sleeping = mutual && !entry.last_sent_include_sleeping;
            entry.last_sent_include_sleeping = mutual;
            (entry.tx.clone(), send_fc, send_sleeping)
        };

        if send_fc {
            let _ = tx.try_send(ServerMsg::FullControl { enabled: local_fc });
        }
        if send_sleeping {
            let _ = tx.try_send(ServerMsg::Sessions {
                sessions: self.shared_sessions_for_full_control(true),
            });
        }
        self.emit_snapshot_if_changed(false, None);
    }

    pub(crate) fn handle_client_full_control(&self, conn_id: u64, remote_full_control: bool) {
        let verified_peer = {
            let conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            match conns.get(&conn_id) {
                Some(c) => c.verified_peer.clone(),
                None => return,
            }
        };
        let local_fc = self.local_full_control_for_verified_peer(&verified_peer);
        let mutual = local_fc && remote_full_control;

        let update = {
            let mut conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            conns.get_mut(&conn_id).map(|entry| {
                entry.remote_full_control = remote_full_control;
                let prev_inc = entry.last_sent_include_sleeping;
                entry.last_sent_include_sleeping = mutual;
                (entry.tx.clone(), prev_inc != mutual)
            })
        };

        if let Some((tx, vis_changed)) = update {
            if vis_changed {
                if !mutual {
                    self.drop_sleeping_subs_for_conn(conn_id);
                }
                let _ = tx.try_send(ServerMsg::Sessions {
                    sessions: self.shared_sessions_for_full_control(mutual),
                });
            }
        }
        self.emit_snapshot_if_changed(false, None);
    }

    pub(crate) async fn handle_subscribe(&self, conn_id: u64, session_id: &str) {
        let tx = {
            let conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            match conns.get(&conn_id) {
                Some(c) => c.tx.clone(),
                None => return,
            }
        };

        let mutual_fc = self.is_conn_mutual_full_control(conn_id);
        let target = self
            .sessions
            .list_sessions()
            .into_iter()
            .find(|s| {
                s.id == session_id
                    && s.shared
                    && s.status != SessionStatus::Exited
                    && (mutual_fc || is_live_status(s.status))
            });

        let Some(session) = target else {
            let _ = tx.try_send(ServerMsg::SessionGone {
                session_id: session_id.to_string(),
            });
            return;
        };

        // Shared sleeping session under mutual full control: register subscriber ready for wake.
        if session.status == SessionStatus::Sleeping {
            let (cols, rows) = self
                .sessions
                .pty_size(session_id)
                .unwrap_or((DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS));
            let snapshot_msg = ServerMsg::Snapshot {
                session_id: session_id.to_string(),
                generation: 0,
                end_offset: 0,
                data_b64: String::new(),
                cols,
                rows,
            };
            let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(set) = subs.lagged.get_mut(&conn_id) {
                set.remove(session_id);
            }
            if tx.try_send(snapshot_msg).is_ok() {
                subs.by_session
                    .entry(session_id.to_string())
                    .or_default()
                    .insert(
                        conn_id,
                        SubscriberEntry {
                            tx,
                            phase: SubPhase::Live {
                                snap_generation: 0,
                                snap_end_offset: 0,
                            },
                        },
                    );
                subs.sync_count(&self.subscriber_count);
            }
            return;
        }

        // Register buffering subscriber BEFORE reading scrollback so no chunk is lost or duplicated.
        {
            let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(set) = subs.lagged.get_mut(&conn_id) {
                set.remove(session_id);
            }
            subs.by_session
                .entry(session_id.to_string())
                .or_default()
                .insert(
                    conn_id,
                    SubscriberEntry {
                        tx: tx.clone(),
                        phase: SubPhase::Buffering(Vec::new()),
                    },
                );
            subs.sync_count(&self.subscriber_count);
        }

        let (bytes, pos) = self
            .sessions
            .get_scrollback_tail_with_pos(session_id, COMPACT_SOURCE_MAX_BYTES);
        let (cols, rows) = self
            .sessions
            .pty_size(session_id)
            .unwrap_or((DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS));
        let payload = if bytes.len() > COMPACT_SNAPSHOT_THRESHOLD_BYTES {
            tokio::task::spawn_blocking(move || compact_snapshot_bytes(&bytes, cols, rows))
                .await
                .unwrap_or_default()
        } else {
            bytes
        };
        let snapshot_msg = ServerMsg::Snapshot {
            session_id: session_id.to_string(),
            generation: pos.generation,
            end_offset: pos.end_offset,
            data_b64: BASE64.encode(&payload),
            cols,
            rows,
        };

        let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = subs
            .by_session
            .get_mut(session_id)
            .and_then(|m| m.get_mut(&conn_id))
        else {
            return;
        };

        let buffered = match &mut entry.phase {
            SubPhase::Buffering(buf) => std::mem::take(buf),
            SubPhase::Live { .. } => return,
        };

        match entry.tx.try_send(snapshot_msg) {
            Ok(()) => {
                entry.phase = SubPhase::Live {
                    snap_generation: pos.generation,
                    snap_end_offset: pos.end_offset,
                };
                for (chunk_pos, msg) in buffered {
                    if chunk_pos.generation != pos.generation
                        || chunk_pos.end_offset > pos.end_offset
                    {
                        if let Err(mpsc::error::TrySendError::Full(_)) = entry.tx.try_send(msg) {
                            subs.cleanup_session_subscribers(
                                session_id,
                                &[conn_id],
                                &[],
                                &self.subscriber_count,
                            );
                            return;
                        }
                    }
                }
            }
            Err(mpsc::error::TrySendError::Full(_)) => {
                subs.cleanup_session_subscribers(
                    session_id,
                    &[conn_id],
                    &[],
                    &self.subscriber_count,
                );
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                subs.cleanup_session_subscribers(
                    session_id,
                    &[],
                    &[conn_id],
                    &self.subscriber_count,
                );
            }
        }
    }

    pub(crate) fn handle_unsubscribe(&self, conn_id: u64, session_id: &str) {
        let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(set) = subs.lagged.get_mut(&conn_id) {
            set.remove(session_id);
        }
        if let Some(m) = subs.by_session.get_mut(session_id) {
            m.remove(&conn_id);
            if m.is_empty() {
                subs.by_session.remove(session_id);
            }
        }
        subs.sync_count(&self.subscriber_count);
    }

    pub(crate) async fn flush_lagged_resubscribes(&self, conn_id: u64) {
        let sessions_to_resub: Vec<String> = {
            let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            subs.lagged
                .remove(&conn_id)
                .map(|set| set.into_iter().collect())
                .unwrap_or_default()
        };
        for session_id in sessions_to_resub {
            self.handle_subscribe(conn_id, &session_id).await;
        }
    }

    pub(crate) fn handle_incoming_task(
        &self,
        conn_id: u64,
        request_id: String,
        session_id: String,
        from_session: Option<String>,
        text: String,
    ) {
        let (tx, from_name, rate_limited) = {
            let mut conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            let Some(conn) = conns.get_mut(&conn_id) else {
                return;
            };
            let now = Instant::now();
            while conn
                .task_timestamps
                .front()
                .is_some_and(|t| now.duration_since(*t) >= RATE_LIMIT_WINDOW)
            {
                conn.task_timestamps.pop_front();
            }
            let limited = conn.task_timestamps.len() >= RATE_LIMIT_MAX_TASKS;
            if !limited {
                conn.task_timestamps.push_back(now);
            }
            (
                conn.tx.clone(),
                conn.peer_name.clone().unwrap_or_else(|| "Peer".to_string()),
                limited,
            )
        };

        if rate_limited {
            let _ = tx.try_send(ServerMsg::TaskUpdate {
                request_id,
                state: TaskState::Failed,
                message: Some("Rate limit exceeded (max 20 requests/min)".to_string()),
            });
            return;
        }

        if text.is_empty() || text.len() > MAX_TASK_TEXT_BYTES {
            let _ = tx.try_send(ServerMsg::TaskUpdate {
                request_id,
                state: TaskState::Failed,
                message: Some(format!(
                    "Task text must be 1..={MAX_TASK_TEXT_BYTES} bytes"
                )),
            });
            return;
        }

        let mutual_fc = self.is_conn_mutual_full_control(conn_id);

        let target = self
            .sessions
            .list_sessions()
            .into_iter()
            .find(|s| {
                s.id == session_id
                    && s.shared
                    && s.status != SessionStatus::Exited
                    && (mutual_fc || is_live_status(s.status))
            });

        let Some(session) = target else {
            let _ = tx.try_send(ServerMsg::TaskUpdate {
                request_id,
                state: TaskState::Failed,
                message: Some("Session is unavailable or not shared".to_string()),
            });
            return;
        };

        let now_str = Utc::now().to_rfc3339();
        if mutual_fc {
            let ticket = TaskTicket {
                request_id: request_id.clone(),
                direction: TaskDirection::Incoming,
                peer: Some(from_name.clone()),
                session_id: session.id.clone(),
                session_title: Some(session.title.clone()),
                from_name: from_name.clone(),
                from_session,
                text: text.clone(),
                state: TaskState::Accepted,
                message: Some("Control total".to_string()),
                created_at: now_str.clone(),
                updated_at: now_str,
            };

            self.insert_ticket(ticket, Some(conn_id));
            self.notify_requester(Some(conn_id), &request_id, TaskState::Accepted, None);
            self.emit_tasks_updated();

            if let Some(hub) = self.self_weak.upgrade() {
                spawn_on_runtime(async move {
                    hub.deliver_auto_approved_remote_task(
                        request_id,
                        conn_id,
                        from_name,
                        session,
                        text,
                    )
                    .await;
                });
            }
            return;
        }

        let ticket = TaskTicket {
            request_id: request_id.clone(),
            direction: TaskDirection::Incoming,
            peer: Some(from_name.clone()),
            session_id,
            session_title: Some(session.title),
            from_name,
            from_session,
            text,
            state: TaskState::Pending,
            message: None,
            created_at: now_str.clone(),
            updated_at: now_str,
        };

        self.insert_ticket(ticket, Some(conn_id));
        self.emit_tasks_updated();
    }

    #[allow(clippy::too_many_arguments)]
    fn fail_remote_task_delivery(
        &self,
        request_id: &str,
        conn_id: u64,
        from_name: &str,
        session: &SessionRecord,
        woke_up: bool,
        preview: &str,
        reason: String,
    ) {
        self.update_ticket_state(request_id, TaskState::Failed, Some(reason.clone()));
        self.notify_requester(Some(conn_id), request_id, TaskState::Failed, Some(reason));
        self.emit_tasks_updated();
        self.emit_local_message(
            request_id,
            None,
            from_name,
            &session.id,
            &session.title,
            LocalMessageStatus::Failed,
            woke_up,
            preview,
            true,
        );
    }

    async fn deliver_auto_approved_remote_task(
        self: Arc<Self>,
        request_id: String,
        conn_id: u64,
        from_name: String,
        session: SessionRecord,
        text: String,
    ) {
        let preview = make_message_preview(&text);
        let mut woke_up = false;
        let mut emitted_queued = false;

        if session.status == SessionStatus::Sleeping {
            match self
                .sessions
                .wake_session(&session.id, DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS)
            {
                Ok(_) => {
                    woke_up = true;
                    emitted_queued = true;
                    self.sync_local_sessions_now();
                    self.emit_local_message(
                        &request_id,
                        None,
                        &from_name,
                        &session.id,
                        &session.title,
                        LocalMessageStatus::Queued,
                        true,
                        &preview,
                        true,
                    );
                }
                Err(err) => {
                    self.fail_remote_task_delivery(
                        &request_id,
                        conn_id,
                        &from_name,
                        &session,
                        false,
                        &preview,
                        format!("Failed to wake sleeping session: {err}"),
                    );
                    return;
                }
            }
        }

        // Always verify readiness before writing (covers freshly woken, Starting, and Blocked tabs).
        let mut started_wait = Instant::now();
        loop {
            if self.shutting_down.load(Ordering::SeqCst) {
                let msg = "Velox is shutting down".to_string();
                self.update_ticket_state(&request_id, TaskState::Failed, Some(msg.clone()));
                self.notify_requester(Some(conn_id), &request_id, TaskState::Failed, Some(msg));
                self.emit_tasks_updated();
                return;
            }
            // Re-check mutual full control and shared flag before writing.
            if !self.is_conn_mutual_full_control(conn_id) {
                self.fail_remote_task_delivery(
                    &request_id,
                    conn_id,
                    &from_name,
                    &session,
                    woke_up,
                    &preview,
                    "Control total was turned off before delivery".to_string(),
                );
                return;
            }
            let current = self
                .sessions
                .list_sessions()
                .into_iter()
                .find(|s| s.id == session.id && s.shared);
            match current {
                None => {
                    self.fail_remote_task_delivery(
                        &request_id,
                        conn_id,
                        &from_name,
                        &session,
                        woke_up,
                        &preview,
                        "Target session is unavailable or no longer shared".to_string(),
                    );
                    return;
                }
                Some(cur) => match self.check_local_target_readiness(&cur, woke_up).await {
                    TargetReadiness::Ready => break,
                    TargetReadiness::Gone(reason) => {
                        self.fail_remote_task_delivery(
                            &request_id,
                            conn_id,
                            &from_name,
                            &session,
                            woke_up,
                            &preview,
                            reason,
                        );
                        return;
                    }
                    TargetReadiness::Wait(reason) => {
                        if !emitted_queued {
                            emitted_queued = true;
                            self.emit_local_message(
                                &request_id,
                                None,
                                &from_name,
                                &session.id,
                                &session.title,
                                LocalMessageStatus::Queued,
                                woke_up,
                                &preview,
                                true,
                            );
                        }
                        if self.sessions.user_is_typing(&session.id) {
                            // However long the user takes to write, the task is not lost.
                            started_wait = Instant::now();
                        }
                        if started_wait.elapsed() >= LOCAL_QUEUE_TIMEOUT {
                            self.fail_remote_task_delivery(
                                &request_id,
                                conn_id,
                                &from_name,
                                &session,
                                woke_up,
                                &preview,
                                format!("Timed out waiting for \"{}\": {reason}", session.title),
                            );
                            return;
                        }
                        tokio::time::sleep(LOCAL_QUEUE_POLL_INTERVAL).await;
                    }
                },
            }
        }

        let latest_kind = self
            .sessions
            .list_sessions()
            .into_iter()
            .find(|s| s.id == session.id)
            .map(|s| s.active_agent.unwrap_or(s.agent_kind))
            .unwrap_or_else(|| session.active_agent.unwrap_or(session.agent_kind));

        // Tasks stay sanitized via build_task_input inside write_prompt_to_pty.
        let delivery_error = self
            .write_prompt_to_pty(&session.id, latest_kind, &text)
            .await
            .err();

        let (final_state, final_msg, toast_status) = match delivery_error {
            None => (
                TaskState::Delivered,
                Some(if woke_up {
                    "Control total (sesión despertada)".to_string()
                } else {
                    "Control total".to_string()
                }),
                LocalMessageStatus::Delivered,
            ),
            Some(err) => (TaskState::Failed, Some(err), LocalMessageStatus::Failed),
        };

        self.update_ticket_state(&request_id, final_state, final_msg.clone());
        self.notify_requester(Some(conn_id), &request_id, final_state, final_msg);
        self.emit_tasks_updated();
        self.emit_local_message(
            &request_id,
            None,
            &from_name,
            &session.id,
            &session.title,
            toast_status,
            woke_up,
            &preview,
            true,
        );
    }

    async fn drain_remote_input_queue(self: Arc<Self>, session_id: String) {
        const REMOTE_WAKE_TIMEOUT: Duration = Duration::from_secs(15);
        const POLL: Duration = Duration::from_millis(50);

        loop {
            if self.shutting_down.load(Ordering::SeqCst) {
                return;
            }

            let front_info = {
                let mut map = self
                    .remote_input_queues
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let Some(q) = map.get_mut(&session_id) else {
                    return;
                };
                if let Some(front) = q.pending.front() {
                    Some((front.conn_id, front.enqueued_at))
                } else {
                    q.worker_running = false;
                    map.remove(&session_id);
                    return;
                }
            };
            let Some((conn_id, enqueued_at)) = front_info else {
                return;
            };

            let session = self
                .sessions
                .list_sessions()
                .into_iter()
                .find(|s| s.id == session_id && s.shared && s.status != SessionStatus::Exited);

            let wait_or_fail: Option<Result<(), String>> = match session {
                None => Some(Err("Session is unavailable or no longer shared".to_string())),
                Some(_) if !self.is_conn_mutual_full_control(conn_id) => Some(Err(
                    "Control total is not active; remote terminal input rejected".to_string(),
                )),
                Some(s) if s.status == SessionStatus::Sleeping => Some(Err(
                    "Session went back to sleep before remote input could be delivered".to_string(),
                )),
                Some(_) if self.sessions.is_pty_alive(&session_id) => Some(Ok(())),
                Some(_) => {
                    if enqueued_at.elapsed() >= REMOTE_WAKE_TIMEOUT {
                        Some(Err("Timed out waiting for woken session PTY".to_string()))
                    } else {
                        None
                    }
                }
            };

            match wait_or_fail {
                None => {
                    tokio::time::sleep(POLL).await;
                }
                Some(Ok(())) => {
                    let popped = {
                        let mut map = self
                            .remote_input_queues
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        map.get_mut(&session_id).and_then(|q| q.pending.pop_front())
                    };
                    if let Some(item) = popped {
                        if !self.is_conn_mutual_full_control(item.conn_id) {
                            let _ = item.tx.try_send(ServerMsg::Error {
                                message: "Control total is not active; remote terminal input rejected".to_string(),
                            });
                            continue;
                        }
                        if let Err(err) = self.sessions.write_pty_bytes(&session_id, &item.bytes) {
                            let _ = item.tx.try_send(ServerMsg::Error {
                                message: format!("Failed to write terminal input: {err}"),
                            });
                        }
                    }
                }
                Some(Err(err_msg)) => {
                    let popped = {
                        let mut map = self
                            .remote_input_queues
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        map.get_mut(&session_id).and_then(|q| q.pending.pop_front())
                    };
                    if let Some(item) = popped {
                        let _ = item.tx.try_send(ServerMsg::Error { message: err_msg });
                    }
                }
            }
        }
    }

    pub(crate) fn handle_terminal_input(
        &self,
        conn_id: u64,
        session_id: String,
        data_b64: String,
    ) {
        let tx = {
            let conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            match conns.get(&conn_id) {
                Some(c) => c.tx.clone(),
                None => return,
            }
        };

        if !self.is_conn_mutual_full_control(conn_id) {
            let _ = tx.try_send(ServerMsg::Error {
                message: "Control total is not active; remote terminal input rejected".to_string(),
            });
            return;
        }

        let Ok(bytes) = BASE64.decode(&data_b64) else {
            let _ = tx.try_send(ServerMsg::Error {
                message: "Invalid base64 terminal input".to_string(),
            });
            return;
        };
        if bytes.is_empty() || bytes.len() > MAX_TERMINAL_INPUT_BYTES {
            let _ = tx.try_send(ServerMsg::Error {
                message: format!(
                    "Terminal input must be 1..={MAX_TERMINAL_INPUT_BYTES} bytes"
                ),
            });
            return;
        }

        let target = self
            .sessions
            .list_sessions()
            .into_iter()
            .find(|s| s.id == session_id && s.shared && s.status != SessionStatus::Exited);

        let Some(session) = target else {
            let _ = tx.try_send(ServerMsg::Error {
                message: "Session is unavailable or not shared".to_string(),
            });
            return;
        };

        if session.status == SessionStatus::Sleeping {
            if let Err(err) = self
                .sessions
                .wake_session(&session.id, DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS)
            {
                let _ = tx.try_send(ServerMsg::Error {
                    message: format!("Failed to wake session: {err}"),
                });
                return;
            }
            if let Some(hub) = self.self_weak.upgrade() {
                hub.sync_local_sessions_now();
            }
        }

        let has_pending_queue = {
            let queues = self
                .remote_input_queues
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            queues
                .get(&session.id)
                .is_some_and(|q| !q.pending.is_empty() || q.worker_running)
        };

        // If the session is waking/starting asynchronously (PTY not alive yet) or earlier wake
        // keystrokes are still draining, buffer in FIFO order until the PTY comes alive.
        if has_pending_queue || !self.sessions.is_pty_alive(&session.id) {
            let should_spawn = {
                let mut queues = self
                    .remote_input_queues
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let q = queues.entry(session.id.clone()).or_default();
                q.pending.push_back(QueuedRemoteInput {
                    conn_id,
                    tx,
                    bytes,
                    enqueued_at: Instant::now(),
                });
                if !q.worker_running {
                    q.worker_running = true;
                    true
                } else {
                    false
                }
            };
            if should_spawn {
                if let Some(hub) = self.self_weak.upgrade() {
                    let sid = session.id;
                    spawn_on_runtime(async move {
                        hub.drain_remote_input_queue(sid).await;
                    });
                }
            }
            return;
        }

        // Under mutual full control, raw keyboard bytes (including Ctrl+C, arrows, ESC, Enter)
        // go directly to the owner's shared PTY without control-character stripping.
        if let Err(err) = self.sessions.write_pty_bytes(&session.id, &bytes) {
            let _ = tx.try_send(ServerMsg::Error {
                message: format!("Failed to write terminal input: {err}"),
            });
        }
    }

    pub(crate) async fn handle_read_request(
        &self,
        conn_id: u64,
        request_id: String,
        session_id: String,
        max_lines: u32,
    ) {
        let tx = {
            let conns = self.connections.lock().unwrap_or_else(|e| e.into_inner());
            match conns.get(&conn_id) {
                Some(c) => c.tx.clone(),
                None => return,
            }
        };

        let is_shared_live = self
            .sessions
            .list_sessions()
            .into_iter()
            .any(|s| s.id == session_id && is_live_status(s.status) && s.shared);

        if !is_shared_live {
            let _ = tx.try_send(ServerMsg::ReadResult {
                request_id,
                text: None,
                error: Some("Session is unavailable or not shared".to_string()),
            });
            return;
        }

        let text = self.render_session_text_async(&session_id, max_lines).await;
        let _ = tx.try_send(ServerMsg::ReadResult {
            request_id,
            text: Some(text),
            error: None,
        });
    }

    fn set_endpoint_state(
        &self,
        endpoint_ready: bool,
        endpoint_addr: Option<EndpointAddr>,
        home_relay_url: Option<String>,
        server_error: Option<String>,
    ) {
        {
            let mut st = self.server_state.write().unwrap_or_else(|e| e.into_inner());
            st.endpoint_ready = endpoint_ready;
            st.endpoint_addr = endpoint_addr;
            st.home_relay_url = home_relay_url;
            st.server_error = server_error;
        }
        self.emit_snapshot_if_changed(false, None);
    }

    fn set_home_relay_url(&self, home_relay_url: Option<String>) {
        let changed = {
            let mut st = self.server_state.write().unwrap_or_else(|e| e.into_inner());
            if st.home_relay_url != home_relay_url {
                st.home_relay_url = home_relay_url;
                true
            } else {
                false
            }
        };
        if changed {
            self.emit_snapshot_if_changed(false, None);
        }
    }

    pub(crate) fn set_peer_hello(&self, peer_name: &str, display_name: String, full_control: bool) {
        {
            let mut ps = self.peer_states.write().unwrap_or_else(|e| e.into_inner());
            let entry = ps.entry(peer_name.to_string()).or_default();
            entry.online = true;
            entry.display_name = Some(display_name);
            entry.last_error = None;
            entry.remote_full_control = full_control;
        }
        self.sync_inbound_full_control();
        self.emit_snapshot_if_changed(false, None);
    }

    pub(crate) fn set_peer_path(
        &self,
        peer_name: &str,
        connection_kind: Option<PeerConnectionKind>,
        rtt_ms: Option<u32>,
    ) {
        let changed = {
            let mut ps = self.peer_states.write().unwrap_or_else(|e| e.into_inner());
            let entry = ps.entry(peer_name.to_string()).or_default();
            if entry.connection_kind != connection_kind || entry.rtt_ms != rtt_ms {
                entry.connection_kind = connection_kind;
                entry.rtt_ms = rtt_ms;
                true
            } else {
                false
            }
        };
        if changed {
            self.emit_snapshot_if_changed(false, None);
        }
    }

    pub(crate) fn set_peer_remote_full_control(&self, peer_name: &str, enabled: bool) {
        {
            let mut ps = self.peer_states.write().unwrap_or_else(|e| e.into_inner());
            let entry = ps.entry(peer_name.to_string()).or_default();
            entry.remote_full_control = enabled;
        }
        self.emit_snapshot_if_changed(false, None);
    }

    pub(crate) fn set_peer_sessions(&self, peer_name: &str, sessions: Vec<RemoteSessionInfo>) {
        {
            let mut ps = self.peer_states.write().unwrap_or_else(|e| e.into_inner());
            let entry = ps.entry(peer_name.to_string()).or_default();
            entry.online = true;
            entry.sessions = sessions;
        }
        self.emit_snapshot_if_changed(false, None);
    }

    pub(crate) fn set_peer_offline(&self, peer_name: &str, error: Option<String>) {
        {
            let mut ps = self.peer_states.write().unwrap_or_else(|e| e.into_inner());
            let entry = ps.entry(peer_name.to_string()).or_default();
            entry.online = false;
            entry.remote_full_control = false;
            entry.connection_kind = None;
            entry.rtt_ms = None;
            entry.sessions.clear();
            entry.last_error = error;
        }
        self.emit_snapshot_if_changed(false, None);
    }

    pub(crate) fn set_peer_error(&self, peer_name: &str, error: String) {
        {
            let mut ps = self.peer_states.write().unwrap_or_else(|e| e.into_inner());
            let entry = ps.entry(peer_name.to_string()).or_default();
            entry.last_error = Some(error);
        }
        self.emit_snapshot_if_changed(false, None);
    }

    pub(crate) fn handle_remote_task_update(
        &self,
        _peer_name: &str,
        request_id: String,
        state: TaskState,
        message: Option<String>,
    ) {
        if self
            .update_ticket_state(&request_id, state, message)
            .is_some()
        {
            self.emit_tasks_updated();
        }
    }

    pub(crate) fn emit_event<T: Serialize>(&self, event: &str, payload: &T) {
        let sink = self.event_sink.read().unwrap_or_else(|e| e.into_inner());
        match sink.as_ref() {
            Some(HubEventSink::Tauri(app)) => {
                let _ = app.emit(event, payload);
            }
            Some(HubEventSink::Custom(custom)) => {
                let custom = Arc::clone(custom);
                drop(sink);
                if let Ok(json) = serde_json::to_value(payload) {
                    custom.emit_json(event, json);
                }
            }
            None => {}
        }
    }

    fn emit_snapshot_if_changed(
        &self,
        force: bool,
        precomputed_local: Option<Vec<LocalSessionInfo>>,
    ) {
        let snap = self.build_snapshot(precomputed_local, false);
        let should_emit = {
            let mut last = self
                .last_emitted_snapshot
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if force || last.as_ref() != Some(&snap) {
                *last = Some(snap.clone());
                true
            } else {
                false
            }
        };
        if should_emit {
            self.emit_event(EVT_TEAM_UPDATED, &snap);
        }
    }

    fn emit_tasks_updated(&self) {
        let tasks = self.list_tasks();
        self.emit_event(EVT_TEAM_TASKS_UPDATED, &tasks);
    }

    fn insert_ticket(&self, ticket: TaskTicket, requester_conn_id: Option<u64>) {
        let is_pending = ticket.state == TaskState::Pending;
        let seq = self.next_ticket_seq.fetch_add(1, Ordering::Relaxed);
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        guard.push(StoredTicket {
            seq,
            ticket,
            created_instant: Instant::now(),
            requester_conn_id,
        });
        Self::prune_tickets(&mut guard);
        drop(guard);
        if is_pending {
            self.tick_notify.notify_one();
        }
    }

    fn remove_ticket(&self, request_id: &str) {
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|t| t.ticket.request_id != request_id);
    }

    fn prune_tickets(tickets: &mut Vec<StoredTicket>) {
        while tickets.len() > MAX_TICKETS_RETAINED {
            let drop_idx = tickets
                .iter()
                .enumerate()
                .filter(|(_, t)| {
                    !matches!(t.ticket.state, TaskState::Pending | TaskState::Accepted)
                })
                .min_by_key(|(_, t)| t.seq)
                .map(|(idx, _)| idx)
                .or_else(|| tickets.iter().enumerate().min_by_key(|(_, t)| t.seq).map(|(i, _)| i));
            match drop_idx {
                Some(idx) => {
                    tickets.remove(idx);
                }
                None => break,
            }
        }
    }

    fn recent_tickets_from(tickets: &[StoredTicket]) -> Vec<TaskTicket> {
        let mut sorted: Vec<&StoredTicket> = tickets.iter().collect();
        sorted.sort_by_key(|a| std::cmp::Reverse(a.seq));
        sorted
            .into_iter()
            .take(MAX_TICKETS_RETURNED)
            .map(|s| s.ticket.clone())
            .collect()
    }

    fn update_ticket_state(
        &self,
        request_id: &str,
        state: TaskState,
        message: Option<String>,
    ) -> Option<TaskTicket> {
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard
            .iter_mut()
            .find(|t| t.ticket.request_id == request_id)?;
        entry.ticket.state = state;
        entry.ticket.message = message;
        entry.ticket.updated_at = Utc::now().to_rfc3339();
        Some(entry.ticket.clone())
    }

    fn notify_requester(
        &self,
        conn_id: Option<u64>,
        request_id: &str,
        state: TaskState,
        message: Option<String>,
    ) {
        let Some(cid) = conn_id else {
            return;
        };
        let tx = self
            .connections
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&cid)
            .map(|c| c.tx.clone());
        if let Some(tx) = tx {
            let _ = tx.try_send(ServerMsg::TaskUpdate {
                request_id: request_id.to_string(),
                state,
                message,
            });
        }
    }

    fn notify_session_gone(&self, session_id: &str) {
        let removed_subscribers: Vec<mpsc::Sender<ServerMsg>> = {
            let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            for set in subs.lagged.values_mut() {
                set.remove(session_id);
            }
            let removed = subs
                .by_session
                .remove(session_id)
                .map(|m| m.into_values().map(|e| e.tx).collect())
                .unwrap_or_default();
            subs.sync_count(&self.subscriber_count);
            removed
        };

        for tx in removed_subscribers {
            let _ = tx.try_send(ServerMsg::SessionGone {
                session_id: session_id.to_string(),
            });
        }
    }

    fn notify_session_gone_non_full_control(&self, session_id: &str) {
        let conn_ids: Vec<u64> = {
            let subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            subs.by_session
                .get(session_id)
                .map(|m| m.keys().copied().collect())
                .unwrap_or_default()
        };
        let to_drop: Vec<u64> = conn_ids
            .into_iter()
            .filter(|&cid| !self.is_conn_mutual_full_control(cid))
            .collect();
        if to_drop.is_empty() {
            return;
        }
        let mut removed_txs = Vec::new();
        {
            let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            for cid in &to_drop {
                if let Some(set) = subs.lagged.get_mut(cid) {
                    set.remove(session_id);
                }
            }
            if let Some(map) = subs.by_session.get_mut(session_id) {
                for cid in &to_drop {
                    if let Some(entry) = map.remove(cid) {
                        removed_txs.push(entry.tx);
                    }
                }
                if map.is_empty() {
                    subs.by_session.remove(session_id);
                }
            }
            subs.sync_count(&self.subscriber_count);
        }
        for tx in removed_txs {
            let _ = tx.try_send(ServerMsg::SessionGone {
                session_id: session_id.to_string(),
            });
        }
    }

    fn broadcast_sessions_to_connections(
        &self,
        live_sessions: Option<&[RemoteSessionInfo]>,
        all_sessions: Option<&[RemoteSessionInfo]>,
    ) {
        let conns: Vec<(u64, mpsc::Sender<ServerMsg>)> = {
            self.connections
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .map(|(&cid, c)| (cid, c.tx.clone()))
                .collect()
        };
        for (cid, tx) in conns {
            let mutual = self.is_conn_mutual_full_control(cid);
            if mutual {
                if let Some(list) = all_sessions {
                    let _ = tx.try_send(ServerMsg::Sessions {
                        sessions: list.to_vec(),
                    });
                }
            } else if let Some(list) = live_sessions {
                let _ = tx.try_send(ServerMsg::Sessions {
                    sessions: list.to_vec(),
                });
            }
        }
    }

    fn is_session_shared_and_live(&self, session_id: &str) -> bool {
        if self
            .shared_sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .shared_live_ids
            .contains(session_id)
        {
            return true;
        }
        self.sessions
            .list_sessions()
            .into_iter()
            .any(|s| s.id == session_id && is_live_status(s.status) && s.shared)
    }

    fn session_info_from_record(
        &self,
        s: SessionRecord,
        summary: Option<String>,
    ) -> LocalSessionInfo {
        let (cols, rows) = self
            .sessions
            .pty_size(&s.id)
            .unwrap_or((DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS));
        LocalSessionInfo {
            info: RemoteSessionInfo {
                id: s.id,
                title: s.title,
                agent_kind: s.agent_kind,
                active_agent: s.active_agent,
                status: s.status,
                folder: cwd_basename(&s.cwd),
                last_active_at: s.last_active_at,
                summary,
                cols,
                rows,
            },
            shared: s.shared,
            branch: s.worktree.map(|w| w.branch),
        }
    }

    /// Also used by the mobile server (lane L) so phone prompts share the per-session lock.
    pub(crate) async fn write_prompt_to_pty(
        &self,
        session_id: &str,
        kind: AgentKind,
        text: &str,
    ) -> Result<(), String> {
        let prompt_lock = {
            let mut locks = self
                .pty_prompt_locks
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            Arc::clone(
                locks
                    .entry(session_id.to_string())
                    .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
            )
        };
        let _guard = prompt_lock.lock().await;

        let chunks = build_task_input(kind, text);
        for (i, chunk) in chunks.iter().enumerate() {
            if i > 0 {
                tokio::time::sleep(Duration::from_millis(CHUNK_DELAY_MS)).await;
            }
            if let Err(err) = self.sessions.write_pty_bytes(session_id, chunk) {
                return Err(err.to_string());
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_local_message(
        &self,
        id: &str,
        from_session_id: Option<&str>,
        from_title: &str,
        to_session_id: &str,
        to_title: &str,
        status: LocalMessageStatus,
        woke_up: bool,
        preview: &str,
        is_remote: bool,
    ) {
        let timestamp = Utc::now().to_rfc3339();
        self.emit_event(
            EVT_TEAM_LOCAL_MESSAGE,
            &LocalMessageEvent {
                id: id.to_string(),
                from_session_id: from_session_id.map(str::to_string),
                from_title: from_title.to_string(),
                to_session_id: to_session_id.to_string(),
                to_title: to_title.to_string(),
                status,
                woke_up,
                preview: preview.to_string(),
                timestamp: timestamp.clone(),
                is_remote,
            },
        );

        let graph_status = match status {
            LocalMessageStatus::Delivered => Some(GraphMessageStatus::Delivered),
            LocalMessageStatus::Failed => Some(GraphMessageStatus::Failed),
            LocalMessageStatus::Queued => None,
        };
        if !is_remote {
            if let (Some(gstatus), Some(from_id)) = (graph_status, from_session_id) {
                if !from_id.is_empty() && from_id != to_session_id {
                    let existing_ids = self.all_known_session_ids();
                    if self.graph.record_message(
                        id.to_string(),
                        from_id.to_string(),
                        to_session_id.to_string(),
                        gstatus,
                        preview.to_string(),
                        timestamp,
                        Some(&existing_ids),
                    ) {
                        let snap = self.graph.snapshot(&existing_ids);
                        self.emit_event(EVT_SESSION_GRAPH_UPDATED, &snap);
                    }
                }
            }
        }
    }

    fn resolve_local_sender(
        &self,
        all_sessions: &[SessionRecord],
        candidates: &[SessionRecord],
        from_session_id: Option<&str>,
        from_session_query: Option<&str>,
    ) -> (Option<String>, String) {
        if let Some(raw_id) = from_session_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(found) = all_sessions.iter().find(|s| s.id.eq_ignore_ascii_case(raw_id)) {
                return (Some(found.id.clone()), found.title.clone());
            }
            let title = from_session_query
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| short_session_id(raw_id));
            return (Some(raw_id.to_string()), title);
        }

        if let Some(q) = from_session_query.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(found) =
                resolve_session_by_query(candidates, q, "this machine", |s| &s.id, |s| &s.title)
            {
                return (Some(found.id.clone()), found.title.clone());
            }
            return (None, q.to_string());
        }

        (None, self.display_name())
    }

    async fn check_local_target_readiness(
        &self,
        session: &SessionRecord,
        waiting_after_wake: bool,
    ) -> TargetReadiness {
        match self.check_agent_readiness(session, waiting_after_wake).await {
            // Last, because reading the screen takes a while.
            TargetReadiness::Ready if self.sessions.user_is_typing(&session.id) => {
                TargetReadiness::Wait("The user is writing in the target session".to_string())
            }
            readiness => readiness,
        }
    }

    async fn check_agent_readiness(
        &self,
        session: &SessionRecord,
        waiting_after_wake: bool,
    ) -> TargetReadiness {
        match session.status {
            SessionStatus::Exited => return TargetReadiness::Gone("Target session exited".to_string()),
            SessionStatus::Sleeping => {
                return TargetReadiness::Gone("Target session went back to sleep".to_string());
            }
            SessionStatus::Starting => {
                return TargetReadiness::Wait("Target session is still starting".to_string());
            }
            SessionStatus::Running | SessionStatus::Idle | SessionStatus::Blocked => {}
        }

        if !self.sessions.is_pty_alive(&session.id) {
            return TargetReadiness::Wait("Target PTY is not alive yet".to_string());
        }

        let (raw, _) = self
            .sessions
            .get_scrollback_tail_with_pos(&session.id, ACTIVITY_SCROLLBACK_BYTES);
        let (cols, rows) = self
            .sessions
            .pty_size(&session.id)
            .unwrap_or((DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS));
        let kind = session.active_agent.unwrap_or(session.agent_kind);

        if raw.is_empty() {
            if waiting_after_wake {
                return TargetReadiness::Wait("Waiting for woken agent prompt".to_string());
            }
            if session.status == SessionStatus::Blocked {
                return TargetReadiness::Wait(
                    "Target session is waiting on user confirmation".to_string(),
                );
            }
            return TargetReadiness::Ready;
        }

        let status = session.status;
        tokio::task::spawn_blocking(move || {
            let title = last_osc_title(&raw);
            let lines = render_screen_lines(&raw, cols, rows);
            let activity = detect_activity_from_lines(kind, &title, &lines);

            if activity == Some(AgentActivity::Blocked) {
                return TargetReadiness::Wait(
                    "Target session is blocked on a confirmation prompt".to_string(),
                );
            }

            if waiting_after_wake {
                if is_agent_ready_from_screen(kind, activity, &lines) {
                    return TargetReadiness::Ready;
                }
                return TargetReadiness::Wait("Waiting for woken agent prompt".to_string());
            }

            if kind == AgentKind::Claude && activity.is_none() {
                return TargetReadiness::Wait("Waiting for Claude prompt".to_string());
            }

            if status == SessionStatus::Blocked && activity != Some(AgentActivity::Idle) {
                return TargetReadiness::Wait(
                    "Target session is waiting on user confirmation".to_string(),
                );
            }

            TargetReadiness::Ready
        })
        .await
        .unwrap_or_else(|_| TargetReadiness::Wait("Readiness check interrupted".to_string()))
    }

    async fn drain_local_queue(self: Arc<Self>, target_id: String) {
        loop {
            if self.shutting_down.load(Ordering::SeqCst) {
                return;
            }

            let front_meta = {
                let mut queues = self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
                let Some(q) = queues.get_mut(&target_id) else {
                    return;
                };
                if let Some(front) = q.pending.front() {
                    Some((
                        front.message_id.clone(),
                        front.from_session_id.clone(),
                        front.from_title.clone(),
                        front.to_session_id.clone(),
                        front.to_title.clone(),
                        front.payload.clone(),
                        front.preview.clone(),
                        front.woke_up,
                        front.waiting_after_wake,
                        front.enqueued_at,
                        front.agent_only,
                    ))
                } else {
                    q.worker_running = false;
                    queues.remove(&target_id);
                    return;
                }
            };

            let Some((
                message_id,
                from_session_id,
                from_title,
                to_session_id,
                to_title,
                payload,
                preview,
                woke_up,
                waiting_after_wake,
                enqueued_at,
                agent_only,
            )) = front_meta
            else {
                return;
            };

            // What was waiting for a session that hands over goes to the fresh one.
            let sessions = self.sessions.list_sessions();
            let session = orchestration::successor_of(&sessions, &target_id)
                .or_else(|| sessions.iter().find(|s| s.id == target_id))
                .cloned();
            let handing_over = matches!(
                self.relay_phase(&target_id),
                Some(RelayPhase::Starting { .. })
            );

            let outcome: Option<Result<(), String>> = match session {
                None => Some(Err("Target session no longer exists".to_string())),
                Some(_) if handing_over => None,
                Some(s) => match self.check_local_target_readiness(&s, waiting_after_wake).await {
                    TargetReadiness::Ready if !(agent_only && effective_kind(&s) == AgentKind::Shell) => {
                        let kind = effective_kind(&s);
                        Some(self.write_prompt_to_pty(&s.id, kind, &payload).await)
                    }
                    TargetReadiness::Gone(reason) => Some(Err(reason)),
                    not_yet => {
                        let reason = match not_yet {
                            TargetReadiness::Wait(reason) => reason,
                            _ => "The agent is not running in this tab".to_string(),
                        };
                        if self.sessions.user_is_typing(&s.id) {
                            // However long the user takes to write, no message is lost.
                            let mut queues =
                                self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
                            if let Some(queue) = queues.get_mut(&target_id) {
                                for waiting in &mut queue.pending {
                                    waiting.enqueued_at = Instant::now();
                                }
                            }
                            None
                        } else if enqueued_at.elapsed() >= LOCAL_QUEUE_TIMEOUT {
                            Some(Err(format!(
                                "Timed out waiting for \"{to_title}\": {reason}"
                            )))
                        } else {
                            None
                        }
                    }
                },
            };

            match outcome {
                None => {
                    tokio::time::sleep(LOCAL_QUEUE_POLL_INTERVAL).await;
                }
                Some(res) => {
                    let final_status = if res.is_ok() {
                        LocalMessageStatus::Delivered
                    } else {
                        LocalMessageStatus::Failed
                    };
                    self.emit_local_message(
                        &message_id,
                        from_session_id.as_deref(),
                        &from_title,
                        &to_session_id,
                        &to_title,
                        final_status,
                        woke_up,
                        &preview,
                        false,
                    );

                    let popped = {
                        let mut queues = self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
                        queues.get_mut(&target_id).and_then(|q| q.pending.pop_front())
                    };
                    if let Some(mut item) = popped {
                        if let Some(tx) = item.done_tx.take() {
                            let _ = tx.send(res);
                        }
                    }
                }
            }
        }
    }

    async fn send_local_message_inner(
        &self,
        req: SendLocalMessageRequest,
    ) -> VeloxResult<LocalMessageReceipt> {
        self.send_local_message_waiting(req, LOCAL_SEND_WAIT_TIMEOUT).await
    }

    /// Waits up to `max_wait` for the delivery; after that the message stays queued.
    async fn send_local_message_waiting(
        &self,
        req: SendLocalMessageRequest,
        max_wait: Duration,
    ) -> VeloxResult<LocalMessageReceipt> {
        let trimmed_text = req.text.trim();
        if trimmed_text.is_empty() || req.text.len() > MAX_TASK_TEXT_BYTES {
            return Err(VeloxError::InvalidInput(format!(
                "Message text must be 1..={MAX_TASK_TEXT_BYTES} bytes"
            )));
        }

        let target = self.resolve_message_target(&req.to).await?;
        let all_sessions = self.sessions.list_sessions();
        let candidates: Vec<SessionRecord> = all_sessions
            .iter()
            .filter(|s| s.status != SessionStatus::Exited)
            .cloned()
            .collect();

        let has_explicit_sender = req
            .from_session_id
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
            || req
                .from_session_query
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty());

        let (sender_id, sender_title) = self.resolve_local_sender(
            &all_sessions,
            &candidates,
            req.from_session_id.as_deref(),
            req.from_session_query.as_deref(),
        );

        if sender_id.as_deref() == Some(target.id.as_str()) {
            return Err(VeloxError::InvalidInput(
                "Cannot send a message to the same session".to_string(),
            ));
        }

        let payload = format_direct_local_message(
            &sender_title,
            sender_id.as_deref(),
            trimmed_text,
            has_explicit_sender,
        );
        let preview = make_message_preview(trimmed_text);
        let message_id = Uuid::new_v4().to_string();

        let mut woke_up = false;
        let active_target = if target.status == SessionStatus::Sleeping {
            let woken = self
                .sessions
                .wake_session(&target.id, DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS)?;
            woke_up = true;
            if let Some(hub) = self.self_weak.upgrade() {
                hub.sync_local_sessions_now();
            }
            woken
        } else {
            target.clone()
        };

        let queue_has_pending = {
            let queues = self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
            queues
                .get(&active_target.id)
                .is_some_and(|q| !q.pending.is_empty() || q.worker_running)
        };

        if !woke_up
            && !queue_has_pending
            && matches!(
                self.check_local_target_readiness(&active_target, false).await,
                TargetReadiness::Ready
            )
        {
            let kind = active_target.active_agent.unwrap_or(active_target.agent_kind);
            return match self
                .write_prompt_to_pty(&active_target.id, kind, &payload)
                .await
            {
                Ok(()) => {
                    self.emit_local_message(
                        &message_id,
                        sender_id.as_deref(),
                        &sender_title,
                        &active_target.id,
                        &active_target.title,
                        LocalMessageStatus::Delivered,
                        false,
                        &preview,
                        false,
                    );
                    Ok(LocalMessageReceipt {
                        message_id,
                        from_session_id: sender_id,
                        from_title: sender_title,
                        to_session_id: active_target.id,
                        to_title: active_target.title,
                        status: LocalMessageStatus::Delivered,
                        woke_up: false,
                        detail: None,
                    })
                }
                Err(err) => {
                    self.emit_local_message(
                        &message_id,
                        sender_id.as_deref(),
                        &sender_title,
                        &active_target.id,
                        &active_target.title,
                        LocalMessageStatus::Failed,
                        false,
                        &preview,
                        false,
                    );
                    Err(VeloxError::InvalidInput(err))
                }
            };
        }

        let (done_tx, done_rx) = oneshot::channel();
        let should_spawn = {
            let mut queues = self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
            let entry = queues.entry(active_target.id.clone()).or_default();
            entry.pending.push_back(QueuedLocalMessage {
                message_id: message_id.clone(),
                from_session_id: sender_id.clone(),
                from_title: sender_title.clone(),
                to_session_id: active_target.id.clone(),
                to_title: active_target.title.clone(),
                payload,
                preview: preview.clone(),
                woke_up,
                waiting_after_wake: woke_up,
                enqueued_at: Instant::now(),
                agent_only: false,
                done_tx: Some(done_tx),
            });
            if !entry.worker_running {
                entry.worker_running = true;
                true
            } else {
                false
            }
        };

        self.emit_local_message(
            &message_id,
            sender_id.as_deref(),
            &sender_title,
            &active_target.id,
            &active_target.title,
            LocalMessageStatus::Queued,
            woke_up,
            &preview,
            false,
        );

        if should_spawn {
            let Some(hub) = self.self_weak.upgrade() else {
                let popped = {
                    let mut queues = self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
                    queues.remove(&active_target.id)
                };
                drop(popped);
                return Err(VeloxError::InvalidInput(
                    "TeamHub is no longer active".to_string(),
                ));
            };
            let target = active_target.id.clone();
            spawn_on_runtime(async move {
                hub.drain_local_queue(target).await;
            });
        }

        match tokio::time::timeout(max_wait, done_rx).await {
            Ok(Ok(Ok(()))) => Ok(LocalMessageReceipt {
                message_id,
                from_session_id: sender_id,
                from_title: sender_title,
                to_session_id: active_target.id,
                to_title: active_target.title,
                status: LocalMessageStatus::Delivered,
                woke_up,
                detail: woke_up.then(|| "Woke sleeping target session and delivered".to_string()),
            }),
            Ok(Ok(Err(err))) => Err(VeloxError::InvalidInput(err)),
            Ok(Err(_closed)) => Err(VeloxError::InvalidInput(
                "Delivery worker exited before completing delivery".to_string(),
            )),
            Err(_elapsed) => Ok(LocalMessageReceipt {
                message_id,
                from_session_id: sender_id,
                from_title: sender_title,
                to_session_id: active_target.id,
                to_title: active_target.title,
                status: LocalMessageStatus::Queued,
                woke_up,
                detail: Some(
                    "Target session is starting or blocked; message remains queued for delivery"
                        .to_string(),
                ),
            }),
        }
    }
}

impl SessionTap for TeamHub {
    fn on_output(&self, session_id: &str, data: &[u8], pos: StreamPos) {
        if self.subscriber_count.load(Ordering::Relaxed) == 0 {
            return;
        }

        let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
        if !subs
            .by_session
            .get(session_id)
            .is_some_and(|m| !m.is_empty())
        {
            return;
        }

        // Fast check against cached shared_live_ids; only fall back to list_sessions() if absent.
        let cached_live = self
            .shared_sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .shared_live_ids
            .contains(session_id);
        if !cached_live {
            drop(subs);
            if !self.is_session_shared_and_live(session_id) {
                self.notify_session_gone(session_id);
                return;
            }
            subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
        }

        let mut lagged_conns = Vec::new();
        let mut dead_conns = Vec::new();
        let mut encoded_msg: Option<ServerMsg> = None;

        if let Some(map) = subs.by_session.get_mut(session_id) {
            let mut remaining = map.len();
            for (&conn_id, entry) in map.iter_mut() {
                remaining -= 1;
                if let SubPhase::Live {
                    snap_generation,
                    snap_end_offset,
                } = entry.phase
                {
                    if pos.generation == snap_generation && pos.end_offset <= snap_end_offset {
                        continue;
                    }
                }

                let base = encoded_msg.get_or_insert_with(|| ServerMsg::Output {
                    session_id: session_id.to_string(),
                    generation: pos.generation,
                    end_offset: pos.end_offset,
                    data_b64: BASE64.encode(data),
                });
                let msg = if remaining == 0 {
                    encoded_msg.take().expect("just initialized")
                } else {
                    base.clone()
                };

                match &mut entry.phase {
                    SubPhase::Buffering(buf) => {
                        buf.push((pos, msg));
                    }
                    SubPhase::Live { .. } => match entry.tx.try_send(msg) {
                        Ok(()) => {}
                        Err(mpsc::error::TrySendError::Full(_)) => {
                            lagged_conns.push(conn_id);
                        }
                        Err(mpsc::error::TrySendError::Closed(_)) => {
                            dead_conns.push(conn_id);
                        }
                    },
                }
            }
        }

        subs.cleanup_session_subscribers(
            session_id,
            &lagged_conns,
            &dead_conns,
            &self.subscriber_count,
        );
    }

    fn on_resize(&self, session_id: &str, cols: u16, rows: u16) {
        if self.subscriber_count.load(Ordering::Relaxed) == 0 {
            return;
        }

        let mut subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
        if !subs
            .by_session
            .get(session_id)
            .is_some_and(|m| !m.is_empty())
        {
            return;
        }

        let cached_live = self
            .shared_sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .shared_live_ids
            .contains(session_id);
        if !cached_live {
            drop(subs);
            if !self.is_session_shared_and_live(session_id) {
                self.notify_session_gone(session_id);
                return;
            }
            subs = self.subscribers.lock().unwrap_or_else(|e| e.into_inner());
        }

        let mut lagged_conns = Vec::new();
        let mut dead_conns = Vec::new();
        let mut base_msg: Option<ServerMsg> = None;

        if let Some(map) = subs.by_session.get_mut(session_id) {
            let mut remaining = map.len();
            for (&conn_id, entry) in map.iter_mut() {
                remaining -= 1;
                if let SubPhase::Live { .. } = entry.phase {
                    let base = base_msg.get_or_insert_with(|| ServerMsg::Resize {
                        session_id: session_id.to_string(),
                        cols,
                        rows,
                    });
                    let msg = if remaining == 0 {
                        base_msg.take().expect("just initialized")
                    } else {
                        base.clone()
                    };
                    match entry.tx.try_send(msg) {
                        Ok(()) => {}
                        Err(mpsc::error::TrySendError::Full(_)) => lagged_conns.push(conn_id),
                        Err(mpsc::error::TrySendError::Closed(_)) => dead_conns.push(conn_id),
                    }
                }
            }
        }

        subs.cleanup_session_subscribers(
            session_id,
            &lagged_conns,
            &dead_conns,
            &self.subscriber_count,
        );
    }
}

impl TeamHub {
    fn collect_local_sessions(
        &self,
        live_only: bool,
        refresh_summaries_if_disabled: bool,
    ) -> Vec<LocalSessionInfo> {
        let records: Vec<SessionRecord> = self
            .sessions
            .list_sessions()
            .into_iter()
            .filter(|s| {
                if live_only {
                    is_live_status(s.status)
                } else {
                    s.status != SessionStatus::Exited
                }
            })
            .collect();

        if refresh_summaries_if_disabled && !self.config.read().unwrap_or_else(|e| e.into_inner()).enabled
        {
            let live: Vec<&SessionRecord> = records
                .iter()
                .filter(|s| is_live_status(s.status))
                .collect();
            let to_compute = self.collect_stale_summary_items(&live);
            if !to_compute.is_empty() {
                self.store_summary_batch(refresh_summary_batch(to_compute));
            }
        }

        let cache = self.summary_cache.lock().unwrap_or_else(|e| e.into_inner());
        records
            .into_iter()
            .map(|s| {
                let summary = cache.get(&s.id).and_then(|e| e.summary.clone());
                self.session_info_from_record(s, summary)
            })
            .collect()
    }

    fn build_snapshot(
        &self,
        local_sessions_override: Option<Vec<LocalSessionInfo>>,
        refresh_summaries_if_disabled: bool,
    ) -> TeamSnapshot {
        let cfg = self.config_snapshot();
        let srv = self
            .server_state
            .read()
            .unwrap_or_else(|e| e.into_inner());
        let peer_states = self
            .peer_states
            .read()
            .unwrap_or_else(|e| e.into_inner());

        let conn_snapshot: Vec<(String, String, bool)> = {
            self.connections
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .values()
                .filter_map(|c| {
                    c.peer_name
                        .as_ref()
                        .map(|n| (n.clone(), c.verified_peer.clone(), c.remote_full_control))
                })
                .collect()
        };

        let mut full_control_peers: Vec<String> = Vec::new();
        let mut push_fc_peer = |name: String| {
            if !full_control_peers
                .iter()
                .any(|existing| existing.eq_ignore_ascii_case(&name))
            {
                full_control_peers.push(name);
            }
        };

        let peers: Vec<PeerStatus> = cfg
            .peers
            .iter()
            .map(|p| {
                let st = peer_states.get(&p.name).cloned().unwrap_or_default();
                let inbound_remote_fc = conn_snapshot
                    .iter()
                    .any(|(_, verified, rfc)| *rfc && verified.eq_ignore_ascii_case(&p.name));
                let remote_full_control = if st.online {
                    st.remote_full_control
                } else {
                    inbound_remote_fc
                };
                let full_control_active =
                    (st.online || inbound_remote_fc) && p.full_control && remote_full_control;
                if full_control_active {
                    push_fc_peer(p.name.clone());
                }
                PeerStatus {
                    name: p.name.clone(),
                    endpoint_id: normalized_peer_id(&p.endpoint_id),
                    online: st.online,
                    display_name: st.display_name,
                    last_error: st.last_error,
                    connection_kind: if st.online { st.connection_kind } else { None },
                    rtt_ms: if st.online { st.rtt_ms } else { None },
                    sessions: st.sessions,
                    local_full_control: p.full_control,
                    remote_full_control,
                    full_control_active,
                }
            })
            .collect();

        let local_sessions = local_sessions_override
            .unwrap_or_else(|| self.collect_local_sessions(true, refresh_summaries_if_disabled));

        let watchers: Vec<String> = conn_snapshot.into_iter().map(|(n, _, _)| n).collect();
        let endpoint_id_val = self.secret_key.as_ref().map(SecretKey::public);
        let endpoint_id = endpoint_id_val.map(|id| id.to_string());
        let invite_code = endpoint_id_val.map(|id| format_invite_code(id, &cfg.display_name));

        TeamSnapshot {
            enabled: cfg.enabled,
            display_name: cfg.display_name,
            endpoint_id,
            invite_code,
            endpoint_ready: srv.endpoint_ready,
            home_relay_url: srv.home_relay_url.clone(),
            server_error: srv.server_error.clone(),
            peers,
            local_sessions,
            watchers,
            full_control_peers,
        }
    }

    async fn render_session_text_async(&self, session_id: &str, max_lines: u32) -> String {
        let (bytes, _) = self
            .sessions
            .get_scrollback_tail_with_pos(session_id, MAX_READ_SCROLLBACK_BYTES);
        if bytes.is_empty() {
            return String::new();
        }
        let (cols, rows) = self
            .sessions
            .pty_size(session_id)
            .unwrap_or((DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS));
        tokio::task::spawn_blocking(move || render_session_text_from_bytes(&bytes, cols, rows, max_lines))
            .await
            .unwrap_or_default()
    }
}

impl TeamApi for TeamHub {
    fn snapshot(&self) -> TeamSnapshot {
        self.build_snapshot(None, true)
    }

    fn send_task(&self, req: SendTaskRequest) -> BoxFuture<'_, VeloxResult<TaskTicket>> {
        Box::pin(async move {
            if req.text.is_empty() || req.text.len() > MAX_TASK_TEXT_BYTES {
                return Err(VeloxError::InvalidInput(format!(
                    "Task text must be 1..={MAX_TASK_TEXT_BYTES} bytes"
                )));
            }

            let cfg = self.config_snapshot();
            let request_id = Uuid::new_v4().to_string();
            let now_str = Utc::now().to_rfc3339();
            let target_peer = req.peer.as_deref().filter(|p| !p.trim().is_empty());

            match target_peer {
                None => {
                    let target = self
                        .sessions
                        .list_sessions()
                        .into_iter()
                        .find(|s| s.id == req.session_id && is_live_status(s.status))
                        .ok_or_else(|| VeloxError::SessionNotFound(req.session_id.clone()))?;

                    let ticket = TaskTicket {
                        request_id: request_id.clone(),
                        direction: TaskDirection::Incoming,
                        peer: None,
                        session_id: req.session_id,
                        session_title: Some(target.title),
                        from_name: cfg.display_name,
                        from_session: req.from_session,
                        text: req.text,
                        state: TaskState::Pending,
                        message: None,
                        created_at: now_str.clone(),
                        updated_at: now_str,
                    };

                    self.insert_ticket(ticket.clone(), None);
                    self.emit_tasks_updated();

                    if cfg.auto_approve_local {
                        return self.respond_task(&request_id, true).await;
                    }
                    Ok(ticket)
                }
                Some(peer_name) => {
                    if !cfg.enabled {
                        return Err(VeloxError::InvalidInput(
                            "Team mode is disabled".to_string(),
                        ));
                    }

                    let client = self.find_peer_client(peer_name).await?;
                    let session_title = self
                        .peer_states
                        .read()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(peer_name)
                        .and_then(|st| st.sessions.iter().find(|s| s.id == req.session_id))
                        .map(|s| s.title.clone());

                    let ticket = TaskTicket {
                        request_id: request_id.clone(),
                        direction: TaskDirection::Outgoing,
                        peer: Some(peer_name.to_string()),
                        session_id: req.session_id.clone(),
                        session_title,
                        from_name: cfg.display_name,
                        from_session: req.from_session.clone(),
                        text: req.text.clone(),
                        state: TaskState::Pending,
                        message: None,
                        created_at: now_str.clone(),
                        updated_at: now_str,
                    };

                    self.insert_ticket(ticket.clone(), None);
                    if let Err(err) = client.send_task(
                        request_id.clone(),
                        req.session_id,
                        req.from_session,
                        req.text,
                    ) {
                        self.remove_ticket(&request_id);
                        return Err(err);
                    }

                    self.emit_tasks_updated();
                    Ok(ticket)
                }
            }
        })
    }

    fn task_status(&self, request_id: &str) -> Option<TaskTicket> {
        self.tickets
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|t| t.ticket.request_id == request_id)
            .map(|t| t.ticket.clone())
    }

    fn read_session(
        &self,
        target: SessionTarget,
        max_lines: u32,
    ) -> BoxFuture<'_, VeloxResult<String>> {
        Box::pin(async move {
            let lines = max_lines.clamp(1, MAX_READ_LINES);
            let target_peer = target.peer.as_deref().filter(|p| !p.trim().is_empty());

            match target_peer {
                None => {
                    let exists = self
                        .sessions
                        .list_sessions()
                        .into_iter()
                        .any(|s| s.id == target.session_id && is_live_status(s.status));
                    if !exists {
                        return Err(VeloxError::SessionNotFound(target.session_id));
                    }
                    Ok(self
                        .render_session_text_async(&target.session_id, lines)
                        .await)
                }
                Some(peer_name) => {
                    let client = self.find_peer_client(peer_name).await?;
                    client.read_session(&target.session_id, lines).await
                }
            }
        })
    }

    fn all_local_sessions(&self) -> Vec<LocalSessionInfo> {
        self.collect_local_sessions(false, true)
    }

    fn send_local_message(
        &self,
        req: SendLocalMessageRequest,
    ) -> BoxFuture<'_, VeloxResult<LocalMessageReceipt>> {
        Box::pin(async move { self.send_local_message_inner(req).await })
    }

    fn session_graph(&self) -> SessionGraphSnapshot {
        self.session_graph_snapshot()
    }

    fn set_session_leader(
        &self,
        session_id: &str,
        leader_id: Option<&str>,
    ) -> VeloxResult<SessionGraphSnapshot> {
        TeamHub::set_session_leader(self, session_id, leader_id)
    }

    fn reset_session_leader(&self, session_id: &str) -> VeloxResult<SessionGraphSnapshot> {
        Ok(TeamHub::reset_session_leader(self, session_id))
    }

    fn local_session_titles(&self) -> HashMap<String, String> {
        self.sessions
            .list_sessions()
            .into_iter()
            .map(|s| (s.id, s.title))
            .collect()
    }

    fn agent_hook_event(&self, session_id: &str, agent: &str, payload: &Value) -> Option<Value> {
        self.handle_hook_event(session_id, agent, payload)
    }

    fn relay_session(&self, session_id: &str, handoff: &str) -> VeloxResult<String> {
        self.start_relay(session_id, handoff)
    }

    fn set_session_progress(
        &self,
        session_id: &str,
        update: Option<TaskUpdate>,
    ) -> VeloxResult<()> {
        let session = self
            .sessions
            .list_sessions()
            .into_iter()
            .find(|s| s.id.eq_ignore_ascii_case(session_id))
            .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
        let progress = self.progress.set(&session.id, update);
        self.emit_progress(session.id, progress);
        Ok(())
    }

    fn sleep_worker_session(
        &self,
        caller_id: &str,
        worker: &str,
    ) -> BoxFuture<'_, VeloxResult<String>> {
        let (caller_id, worker) = (caller_id.to_string(), worker.to_string());
        Box::pin(async move { self.sleep_worker(&caller_id, &worker).await })
    }

    fn remove_worker_session(
        &self,
        caller_id: &str,
        worker: &str,
        discard_uncommitted: bool,
    ) -> BoxFuture<'_, VeloxResult<String>> {
        let (caller_id, worker) = (caller_id.to_string(), worker.to_string());
        Box::pin(async move {
            self.remove_worker(&caller_id, &worker, discard_uncommitted)
                .await
        })
    }

    // == Lane I ==
    fn spawn_session(
        &self,
        req: SpawnSessionRequest,
    ) -> BoxFuture<'_, VeloxResult<SpawnSessionResult>> {
        Box::pin(async move { self.spawn_session_inner(req).await })
    }

    fn spawn_request_status(&self, request_id: &str) -> Option<SpawnRequestTicket> {
        TeamHub::spawn_request_status(self, request_id)
    }

    fn list_spawn_requests(&self) -> Vec<SpawnRequestTicket> {
        TeamHub::list_spawn_requests(self)
    }

    fn respond_spawn_request(
        &self,
        request_id: &str,
        accept: bool,
    ) -> BoxFuture<'_, VeloxResult<SpawnRequestTicket>> {
        let id = request_id.to_string();
        Box::pin(async move { TeamHub::respond_spawn_request(self, &id, accept).await })
    }
}

// == Lane I ==
const SPAWN_REQUEST_EXPIRY: Duration = Duration::from_secs(30 * 60);

#[derive(Clone)]
struct SpawnRequestEntry {
    ticket: SpawnRequestTicket,
    created_instant: Instant,
    in_flight: bool,
    explicit_branch: bool,
}

#[derive(Default)]
struct SpawnTracker {
    /// `worker_session_id -> spawner_session_id`
    workers: HashMap<String, String>,
    /// Spawns currently creating a worktree / session, per spawner.
    in_flight: HashMap<String, usize>,
    /// `request_id -> preset_id` of spawns that have an account but no worker yet, including
    /// those waiting for approval.
    reserved: HashMap<String, String>,
}

impl SpawnTracker {
    fn release(&mut self, spawner_id: &str) {
        if let Some(n) = self.in_flight.get_mut(spawner_id) {
            *n = n.saturating_sub(1);
            if *n == 0 {
                self.in_flight.remove(spawner_id);
            }
        }
    }
}

struct InFlightSpawnGuard<'a> {
    tracker: &'a Mutex<SpawnTracker>,
    spawner_id: String,
    request_id: String,
    committed: bool,
}

impl<'a> InFlightSpawnGuard<'a> {
    fn commit(mut self, worker_id: String) {
        let mut guard = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
        guard.release(&self.spawner_id);
        guard.reserved.remove(&self.request_id);
        guard.workers.insert(worker_id, self.spawner_id.clone());
        self.committed = true;
    }
}

impl Drop for InFlightSpawnGuard<'_> {
    fn drop(&mut self) {
        if !self.committed {
            let mut guard = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
            guard.release(&self.spawner_id);
        }
    }
}

fn format_spawned_task_prompt(task: &str, leader_id: &str) -> String {
    let trimmed = task.trim();
    let clean_leader = leader_id.replace(['\r', '\n', '"'], "");
    format!(
        "{trimmed}\n\nCuando termines, avisa a tu líder con: velox msg \"{clean_leader}\" \"<resumen>\"\n\
         El resumen va corto: qué hiciste, qué comprobaste y con qué resultado, y qué falló o falta. Los detalles largos van en el commit o en un archivo.\n\
         Después cierra con una sola línea, como \"Listo, ya avisé al líder\": el usuario lee al líder, no esta sesión. Si velox msg falla, deja aquí el resumen completo. Si el usuario te escribe directamente, respóndele normal."
    )
}

fn resolve_spawn_preset(
    requested: Option<&str>,
    caller_preset_id: &str,
    presets: &[AgentPreset],
) -> VeloxResult<(String, String)> {
    let label_for = |id: &str| -> String {
        presets
            .iter()
            .find(|p| p.id.eq_ignore_ascii_case(id))
            .map(|p| p.label.clone())
            .unwrap_or_else(|| id.to_string())
    };
    let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok((caller_preset_id.to_string(), label_for(caller_preset_id)));
    };
    if presets.is_empty() {
        return Ok((raw.to_string(), raw.to_string()));
    }
    if let Some(exact) = presets.iter().find(|p| p.id.eq_ignore_ascii_case(raw)) {
        return Ok((exact.id.clone(), exact.label.clone()));
    }
    if let Some(kind) = accounts::kind_from_word(raw) {
        // Prefer a default (non-profile) preset of that kind if one exists, else the first matching one.
        if let Some(p) = presets
            .iter()
            .find(|p| p.kind == kind && p.profile.is_none())
            .or_else(|| presets.iter().find(|p| p.kind == kind))
        {
            return Ok((p.id.clone(), p.label.clone()));
        }
    }
    let available: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
    Err(VeloxError::InvalidInput(format!(
        "Unknown agent preset '{raw}'. Available presets: {}",
        available.join(", ")
    )))
}

fn resolve_unique_spawn_branch(
    explicit_branch: Option<&str>,
    slug_source: &str,
    existing_branches: &[String],
) -> String {
    if let Some(branch) = explicit_branch.map(str::trim).filter(|s| !s.is_empty()) {
        return branch.to_string();
    }
    let base_slug = git_slug::slugify(slug_source);
    let first = format!("velox/{base_slug}");
    if !existing_branches
        .iter()
        .any(|b| b.eq_ignore_ascii_case(&first))
    {
        return first;
    }
    for n in 2u32..10_000 {
        let suffix = format!("-{n}");
        let max_prefix = git_slug::MAX_SLUG_LEN.saturating_sub(suffix.len());
        let prefix = base_slug
            .get(..max_prefix.min(base_slug.len()))
            .unwrap_or(&base_slug)
            .trim_end_matches('-');
        let candidate = if prefix.is_empty() {
            format!("velox/task{suffix}")
        } else {
            format!("velox/{prefix}{suffix}")
        };
        if !existing_branches
            .iter()
            .any(|b| b.eq_ignore_ascii_case(&candidate))
        {
            return candidate;
        }
    }
    format!("velox/task-{}", &Uuid::new_v4().to_string()[..8])
}

struct ExecutedSpawn {
    session_id: String,
    title: String,
    branch: String,
    worktree_path: String,
}

fn resolve_unique_spawn_title(base: &str, existing_sessions: &[SessionRecord]) -> String {
    let trimmed = base.trim();
    let root = if trimmed.is_empty() { "worker" } else { trimmed };
    if !existing_sessions
        .iter()
        .any(|s| s.title.eq_ignore_ascii_case(root))
    {
        return root.to_string();
    }
    for n in 2u32..10_000 {
        let candidate = format!("{root} #{n}");
        if !existing_sessions
            .iter()
            .any(|s| s.title.eq_ignore_ascii_case(&candidate))
        {
            return candidate;
        }
    }
    format!("{root} #{}", &Uuid::new_v4().to_string()[..6])
}

impl TeamHub {
    pub fn list_spawn_requests(&self) -> Vec<SpawnRequestTicket> {
        self.expire_stale_spawn_requests();
        let guard = self
            .spawn_requests
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard
            .iter()
            .rev()
            .take(MAX_TICKETS_RETURNED)
            .map(|e| e.ticket.clone())
            .collect()
    }

    pub fn spawn_request_status(&self, request_id: &str) -> Option<SpawnRequestTicket> {
        self.expire_stale_spawn_requests();
        let guard = self
            .spawn_requests
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard
            .iter()
            .find(|e| e.ticket.request_id == request_id)
            .map(|e| e.ticket.clone())
    }

    fn emit_spawn_requests(&self) {
        let list: Vec<SpawnRequestTicket> = {
            let guard = self
                .spawn_requests
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard
                .iter()
                .rev()
                .take(MAX_TICKETS_RETURNED)
                .map(|e| e.ticket.clone())
                .collect()
        };
        self.emit_event(EVT_SPAWN_REQUESTS_UPDATED, &list);
    }

    fn expire_stale_spawn_requests(&self) {
        let expired = {
            let mut guard = self
                .spawn_requests
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let now_str = Utc::now().to_rfc3339();
            let mut expired = Vec::new();
            for entry in guard.iter_mut() {
                if entry.ticket.state == SpawnRequestState::Pending
                    && !entry.in_flight
                    && entry.created_instant.elapsed() >= SPAWN_REQUEST_EXPIRY
                {
                    entry.ticket.state = SpawnRequestState::Expired;
                    entry.ticket.message = Some("Expired after 30 minutes without approval".to_string());
                    entry.ticket.updated_at = now_str.clone();
                    expired.push(entry.ticket.request_id.clone());
                }
            }
            expired
        };
        if !expired.is_empty() {
            self.release_accounts(&expired);
            self.emit_spawn_requests();
        }
    }

    fn requester_leader_title_for(
        &self,
        caller_id: &str,
        all_sessions: &[SessionRecord],
    ) -> Option<String> {
        let spawner_id = {
            let tracker = self
                .spawn_tracker
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            tracker.workers.get(caller_id).cloned()
        }?;
        let title = all_sessions
            .iter()
            .find(|s| s.id == spawner_id)
            .map(|s| s.title.clone())
            .unwrap_or_else(|| short_session_id(&spawner_id));
        Some(title)
    }

    async fn spawn_session_inner(
        &self,
        req: SpawnSessionRequest,
    ) -> VeloxResult<SpawnSessionResult> {
        self.expire_stale_spawn_requests();

        let trimmed_task = req.task.trim();
        if trimmed_task.is_empty() || req.task.len() > MAX_TASK_TEXT_BYTES {
            return Err(VeloxError::InvalidInput(format!(
                "Task must be 1..={MAX_TASK_TEXT_BYTES} bytes"
            )));
        }
        // Reject tasks that collapse to empty after control-byte stripping (same rule as team tasks).
        if build_task_input(AgentKind::Claude, trimmed_task).is_empty() {
            return Err(VeloxError::InvalidInput(
                "Task is empty after stripping disallowed control characters".to_string(),
            ));
        }

        let all_sessions = self.sessions.list_sessions();
        let caller = self.resolve_spawn_caller(
            &all_sessions,
            req.from_session_id.as_deref(),
            req.from_session_query.as_deref(),
        )?;

        let orchestration = self.sessions.orchestration();
        if orchestration.auto_orchestrate && self.is_spawned_worker(&caller) {
            return Err(VeloxError::InvalidInput(
                "Workers cannot spawn workers. Do the task yourself, or tell your leader if it needs splitting."
                    .to_string(),
            ));
        }
        let default_effort = orchestration.auto_orchestrate.then_some("medium");
        let launch_options = LaunchOptions::parse(
            req.model.as_deref(),
            req.effort.as_deref().filter(|e| !e.trim().is_empty()).or(default_effort),
        )
        .map_err(VeloxError::InvalidInput)?;

        {
            let tracker = self.spawn_tracker.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(err) = self.spawn_limit_error(&tracker, &all_sessions, &caller.id) {
                return Err(VeloxError::InvalidInput(err));
            }
        }

        let presets = self.sessions.list_presets();
        let target = accounts::resolve_spawn_target(
            req.preset.as_deref(),
            &caller,
            &presets,
            orchestration.balance_accounts,
        )?;
        let usage = match target {
            accounts::SpawnTarget::AnyAccount(_) | accounts::SpawnTarget::AnyAgent(_) => {
                self.usage_for_spawn().await
            }
            accounts::SpawnTarget::Preset { .. } => Vec::new(),
        };

        let repo_source = caller
            .worktree
            .as_ref()
            .map(|w| w.repo_root.clone())
            .unwrap_or_else(|| caller.cwd.clone());
        let repo_source_for_info = repo_source.clone();
        let repo_info = tokio::task::spawn_blocking(move || {
            git_ops::repo_info(Path::new(&repo_source_for_info))
        })
        .await
        .map_err(|e| VeloxError::Git(format!("Git inspection task failed: {e}")))?;

        if !repo_info.is_repo {
            return Err(VeloxError::Git(format!(
                "Calling session's folder is not a git repository: {repo_source}"
            )));
        }

        let base_branch = req
            .base_branch
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| caller.worktree.as_ref().map(|w| w.base_branch.clone()))
            .unwrap_or_else(|| repo_info.current_branch.clone());

        let first_task_line = trimmed_task.lines().next().unwrap_or(trimmed_task);
        let slug_source = req
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(first_task_line);

        let explicit_branch = req
            .branch
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty());

        // Avoid branch collisions with both existing repo branches and already-pending requests.
        let mut taken_branches = repo_info.branches.clone();
        {
            let guard = self
                .spawn_requests
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for entry in guard.iter() {
                if entry.ticket.state == SpawnRequestState::Pending {
                    taken_branches.push(entry.ticket.branch.clone());
                }
            }
        }
        let branch =
            resolve_unique_spawn_branch(req.branch.as_deref(), slug_source, &taken_branches);
        let raw_title = req
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                branch
                    .strip_prefix("velox/")
                    .unwrap_or(&branch)
                    .to_string()
            });
        let title = resolve_unique_spawn_title(&raw_title, &all_sessions);
        let requester_leader_title = self.requester_leader_title_for(&caller.id, &all_sessions);

        let request_id = format!("spawn-{}", Uuid::new_v4());
        let model = launch_options.as_ref().and_then(|o| o.model.as_deref());
        let (picked, account_reservation) =
            self.reserve_account(&request_id, &target, &presets, model, &usage)?;
        let now_str = Utc::now().to_rfc3339();
        let mut ticket = SpawnRequestTicket {
            request_id: request_id.clone(),
            state: SpawnRequestState::Pending,
            from_session_id: caller.id.clone(),
            from_session_title: caller.title.clone(),
            requester_leader_title,
            preset_id: picked.preset_id,
            preset_label: picked.preset_label,
            account: picked.choice,
            repo_root: repo_info.repo_root,
            branch,
            base_branch,
            title,
            task: trimmed_task.to_string(),
            launch_options,
            session_id: None,
            worktree_path: None,
            message: None,
            created_at: now_str.clone(),
            updated_at: now_str,
        };

        // By default (`autoApproveSpawn == false`), NO worktree or session is created until the
        // human approves. Queue the request and answer `pending` immediately.
        if !(orchestration.auto_approve_spawn || orchestration.auto_orchestrate) {
            let dropped: Vec<String> = {
                let mut guard = self
                    .spawn_requests
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                guard.push(SpawnRequestEntry {
                    ticket: ticket.clone(),
                    created_instant: Instant::now(),
                    in_flight: false,
                    explicit_branch,
                });
                let overflow = guard.len().saturating_sub(MAX_TICKETS_RETAINED);
                guard.drain(..overflow).map(|e| e.ticket.request_id).collect()
            };
            account_reservation.keep();
            self.release_accounts(&dropped);
            self.tick_notify.notify_one();
            self.emit_spawn_requests();

            return Ok(SpawnSessionResult {
                request_id: ticket.request_id,
                status: "pending".to_string(),
                session_id: None,
                title: ticket.title,
                branch: ticket.branch,
                worktree_path: None,
                preset_id: ticket.preset_id,
                account: ticket.account,
            });
        }

        // Auto-approve enabled: execute immediately and record the approved ticket for uniformity.
        let executed = self.execute_approved_spawn(&ticket, explicit_branch).await?;
        ticket.state = SpawnRequestState::Approved;
        ticket.session_id = Some(executed.session_id.clone());
        ticket.branch = executed.branch.clone();
        ticket.title = executed.title.clone();
        ticket.worktree_path = Some(executed.worktree_path.clone());
        ticket.updated_at = Utc::now().to_rfc3339();

        {
            let mut guard = self
                .spawn_requests
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard.push(SpawnRequestEntry {
                ticket: ticket.clone(),
                created_instant: Instant::now(),
                in_flight: false,
                explicit_branch,
            });
            if guard.len() > MAX_TICKETS_RETAINED {
                let overflow = guard.len() - MAX_TICKETS_RETAINED;
                guard.drain(..overflow);
            }
        }
        self.emit_spawn_requests();

        Ok(SpawnSessionResult {
            request_id: ticket.request_id,
            status: "approved".to_string(),
            session_id: Some(executed.session_id),
            title: executed.title,
            branch: executed.branch,
            worktree_path: Some(executed.worktree_path),
            preset_id: ticket.preset_id,
            account: ticket.account,
        })
    }

    pub async fn respond_spawn_request(
        &self,
        request_id: &str,
        accept: bool,
    ) -> VeloxResult<SpawnRequestTicket> {
        self.expire_stale_spawn_requests();

        let (ticket_snapshot, explicit_branch) = {
            let mut guard = self
                .spawn_requests
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let entry = guard
                .iter_mut()
                .find(|e| e.ticket.request_id == request_id)
                .ok_or_else(|| {
                    VeloxError::InvalidInput(format!("Unknown spawn request: {request_id}"))
                })?;

            if entry.ticket.state != SpawnRequestState::Pending || entry.in_flight {
                return Err(VeloxError::InvalidInput(format!(
                    "Spawn request {request_id} is no longer pending (state: {:?})",
                    entry.ticket.state
                )));
            }

            if !accept {
                entry.ticket.state = SpawnRequestState::Rejected;
                entry.ticket.message = Some("Rejected by user".to_string());
                entry.ticket.updated_at = Utc::now().to_rfc3339();
                let rejected = entry.ticket.clone();
                drop(guard);
                self.release_accounts([&rejected.request_id]);
                self.emit_spawn_requests();
                return Ok(rejected);
            }

            // Atomically claim so concurrent Approve clicks cannot double-spawn.
            entry.in_flight = true;
            (entry.ticket.clone(), entry.explicit_branch)
        };

        match self
            .execute_approved_spawn(&ticket_snapshot, explicit_branch)
            .await
        {
            Ok(executed) => {
                let updated = {
                    let mut guard = self
                        .spawn_requests
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    let entry = guard
                        .iter_mut()
                        .find(|e| e.ticket.request_id == request_id)
                        .expect("claimed spawn request must exist");
                    entry.in_flight = false;
                    entry.ticket.state = SpawnRequestState::Approved;
                    entry.ticket.session_id = Some(executed.session_id);
                    entry.ticket.title = executed.title;
                    entry.ticket.branch = executed.branch;
                    entry.ticket.worktree_path = Some(executed.worktree_path);
                    entry.ticket.message = None;
                    entry.ticket.updated_at = Utc::now().to_rfc3339();
                    entry.ticket.clone()
                };
                self.emit_spawn_requests();
                Ok(updated)
            }
            Err(err) => {
                // Release claim so the user can see the error and either reject or retry.
                {
                    let mut guard = self
                        .spawn_requests
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    if let Some(entry) = guard
                        .iter_mut()
                        .find(|e| e.ticket.request_id == request_id)
                    {
                        entry.in_flight = false;
                        entry.ticket.message = Some(err.to_string());
                        entry.ticket.updated_at = Utc::now().to_rfc3339();
                    }
                }
                self.emit_spawn_requests();
                Err(err)
            }
        }
    }

    async fn execute_approved_spawn(
        &self,
        ticket: &SpawnRequestTicket,
        explicit_branch: bool,
    ) -> VeloxResult<ExecutedSpawn> {
        let all_sessions = self.sessions.list_sessions();

        // Atomically check and reserve a live spawned worker slot under `[orchestration] maxSpawned`.
        let reservation = {
            let known_ids: HashSet<&str> = all_sessions.iter().map(|s| s.id.as_str()).collect();
            let mut tracker = self
                .spawn_tracker
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            tracker.workers.retain(|wid, _| known_ids.contains(wid.as_str()));
            if let Some(err) = self.spawn_limit_error(&tracker, &all_sessions, &ticket.from_session_id)
            {
                return Err(VeloxError::InvalidInput(err));
            }
            *tracker
                .in_flight
                .entry(ticket.from_session_id.clone())
                .or_default() += 1;
            InFlightSpawnGuard {
                tracker: &self.spawn_tracker,
                spawner_id: ticket.from_session_id.clone(),
                request_id: ticket.request_id.clone(),
                committed: false,
            }
        };

        // Re-check branch uniqueness right before creating the worktree if auto-generated.
        let branch = if explicit_branch {
            ticket.branch.clone()
        } else {
            let repo_for_branches = ticket.repo_root.clone();
            let current_branches = tokio::task::spawn_blocking(move || {
                git_ops::repo_info(Path::new(&repo_for_branches)).branches
            })
            .await
            .unwrap_or_default();
            if current_branches
                .iter()
                .any(|b| b.eq_ignore_ascii_case(&ticket.branch))
            {
                resolve_unique_spawn_branch(None, &ticket.title, &current_branches)
            } else {
                ticket.branch.clone()
            }
        };

        let title = resolve_unique_spawn_title(&ticket.title, &all_sessions);
        let worktree_root = self.sessions.git_worktree_root();
        let repo_root_for_wt = PathBuf::from(&ticket.repo_root);
        let branch_for_wt = branch.clone();
        let base_for_wt = ticket.base_branch.clone();
        let title_for_wt = title.clone();
        let worktree = tokio::task::spawn_blocking(move || {
            git_ops::create_worktree(
                &repo_root_for_wt,
                &worktree_root,
                &branch_for_wt,
                &base_for_wt,
                Some(&title_for_wt),
            )
        })
        .await
        .map_err(|e| VeloxError::Git(format!("Worktree creation task failed: {e}")))??;

        let created = match self.sessions.create_worktree_session(
            &ticket.preset_id,
            worktree.clone(),
            Some(title.clone()),
            DEFAULT_PTY_COLS,
            DEFAULT_PTY_ROWS,
            NewSessionExtras {
                spawned_by: Some(ticket.from_session_id.clone()),
                launch_options: ticket.launch_options.clone(),
                ..Default::default()
            },
        ) {
            Ok(rec) => rec,
            Err(err) => {
                let wt_rollback = worktree.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    git_ops::remove_worktree(&wt_rollback, RemoveWorktreeMode::Delete, true, true)
                })
                .await;
                return Err(err);
            }
        };

        reservation.commit(created.id.clone());

        if let Some(hub) = self.self_weak.upgrade() {
            hub.sync_local_sessions_now();
        }

        // Pin caller as explicit leader of the new worker session in the hierarchy graph. It may
        // have handed over to a fresh session while the worktree was being created.
        let sessions = self.sessions.list_sessions();
        let leader = orchestration::successor_of(&sessions, &ticket.from_session_id)
            .map_or(ticket.from_session_id.as_str(), |s| s.id.as_str());
        let _ = self.set_session_leader(&created.id, Some(leader));

        // Deliver the task once the new worker's prompt is ready (using existing activity
        // detection via `drain_local_queue` with `waiting_after_wake = true` — no fixed sleep).
        let payload = format_spawned_task_prompt(&ticket.task, &ticket.from_session_id);
        let preview = make_message_preview(&ticket.task);
        let message_id = Uuid::new_v4().to_string();

        if matches!(
            self.check_local_target_readiness(&created, true).await,
            TargetReadiness::Ready
        ) {
            let kind = created.active_agent.unwrap_or(created.agent_kind);
            match self.write_prompt_to_pty(&created.id, kind, &payload).await {
                Ok(()) => {
                    self.emit_local_message(
                        &message_id,
                        Some(&ticket.from_session_id),
                        &ticket.from_session_title,
                        &created.id,
                        &created.title,
                        LocalMessageStatus::Delivered,
                        false,
                        &preview,
                        false,
                    );
                }
                Err(err) => {
                    self.emit_local_message(
                        &message_id,
                        Some(&ticket.from_session_id),
                        &ticket.from_session_title,
                        &created.id,
                        &created.title,
                        LocalMessageStatus::Failed,
                        false,
                        &preview,
                        false,
                    );
                    return Err(VeloxError::InvalidInput(err));
                }
            }
        } else {
            let should_spawn = {
                let mut queues = self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
                let entry = queues.entry(created.id.clone()).or_default();
                entry.pending.push_back(QueuedLocalMessage {
                    message_id: message_id.clone(),
                    from_session_id: Some(ticket.from_session_id.clone()),
                    from_title: ticket.from_session_title.clone(),
                    to_session_id: created.id.clone(),
                    to_title: created.title.clone(),
                    payload,
                    preview: preview.clone(),
                    woke_up: false,
                    waiting_after_wake: true,
                    enqueued_at: Instant::now(),
                    agent_only: false,
                    done_tx: None,
                });
                if !entry.worker_running {
                    entry.worker_running = true;
                    true
                } else {
                    false
                }
            };

            self.emit_local_message(
                &message_id,
                Some(&ticket.from_session_id),
                &ticket.from_session_title,
                &created.id,
                &created.title,
                LocalMessageStatus::Queued,
                false,
                &preview,
                false,
            );

            if should_spawn {
                if let Some(hub) = self.self_weak.upgrade() {
                    let target_id = created.id.clone();
                    spawn_on_runtime(async move {
                        hub.drain_local_queue(target_id).await;
                    });
                }
            }
        }

        Ok(ExecutedSpawn {
            session_id: created.id,
            title: created.title,
            branch: worktree.branch,
            worktree_path: worktree.path,
        })
    }

    fn resolve_spawn_caller(
        &self,
        all_sessions: &[SessionRecord],
        from_session_id: Option<&str>,
        from_session_query: Option<&str>,
    ) -> VeloxResult<SessionRecord> {
        if let Some(raw_id) = from_session_id.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(found) = all_sessions.iter().find(|s| s.id.eq_ignore_ascii_case(raw_id)) {
                return Ok(found.clone());
            }
        }
        if let Some(q) = from_session_query.map(str::trim).filter(|s| !s.is_empty()) {
            let candidates: Vec<SessionRecord> = all_sessions
                .iter()
                .filter(|s| s.status != SessionStatus::Exited)
                .cloned()
                .collect();
            let found = resolve_session_by_query(
                &candidates,
                q,
                "this machine",
                |s| &s.id,
                |s| &s.title,
            )
            .map_err(VeloxError::InvalidInput)?;
            return Ok(found.clone());
        }
        Err(VeloxError::InvalidInput(
            "Could not identify calling session (missing X-Velox-Session header or from_session)"
                .to_string(),
        ))
    }
}

fn short_session_id(id: &str) -> String {
    id.trim().chars().take(8).collect()
}

fn format_direct_local_message(
    sender_title: &str,
    sender_id: Option<&str>,
    text: &str,
    include_reply_hint: bool,
) -> String {
    let clean_title = sender_title.replace(['\r', '\n'], " ");
    let short_id = sender_id
        .map(short_session_id)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "external".to_string());
    if include_reply_hint {
        format!(
            "[Velox · mensaje de \"{clean_title}\" ({short_id})]\n{text}\n\n(Para responder: velox msg \"{clean_title}\" \"<tu respuesta>\")"
        )
    } else {
        format!("[Velox · mensaje de \"{clean_title}\" ({short_id})]\n{text}")
    }
}

fn make_message_preview(text: &str) -> String {
    let single_line: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = single_line.chars().count();
    if count <= 80 {
        single_line
    } else {
        let mut s: String = single_line.chars().take(77).collect();
        s.push_str("...");
        s
    }
}

fn spawn_on_runtime<F>(fut: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(fut);
    } else {
        tauri::async_runtime::spawn(fut);
    }
}

fn has_horiz_rule(line: &str) -> bool {
    line.trim_start()
        .chars()
        .take_while(|&c| c == '─' || c == '━')
        .count()
        >= 8
}

fn is_agent_ready_from_screen(
    kind: AgentKind,
    activity: Option<AgentActivity>,
    lines: &[String],
) -> bool {
    if activity == Some(AgentActivity::Blocked) {
        return false;
    }
    match kind {
        AgentKind::Shell => lines.iter().any(|l| !l.trim().is_empty()),
        AgentKind::Claude => matches!(
            activity,
            Some(AgentActivity::Idle | AgentActivity::Working)
        ),
        AgentKind::Agy => {
            let has_rule = lines.iter().any(|l| has_horiz_rule(l));
            let has_agy_cue = lines.iter().any(|l| {
                let t = l.trim();
                t == ">"
                    || t.starts_with("> ")
                    || l.contains("Antigravity")
                    || l.contains("Gemini")
            });
            has_rule && has_agy_cue
        }
        AgentKind::Codex | AgentKind::OpenCode => lines.iter().any(|l| {
            let t = l.trim();
            t.starts_with('›')
                || t == ">"
                || t.starts_with("> ")
                || l.to_ascii_lowercase().contains("ask anything")
                || has_horiz_rule(l)
        }),
    }
}

fn is_live_status(status: SessionStatus) -> bool {
    !matches!(status, SessionStatus::Sleeping | SessionStatus::Exited)
}

fn cwd_basename(cwd: &str) -> String {
    Path::new(cwd)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("workspace")
        .to_string()
}

/// Compacts a large raw ConPTY scrollback buffer into a minimal ANSI stream that reproduces the
/// exact current screen (colors, attributes, cursor, input modes, and alt-screen state) plus recent
/// formatted scrollback lines for normal-screen sessions.
///
/// Small payloads (`<= 32 KiB`) are returned verbatim so fresh/quiet sessions pay zero VT100 cost.
pub fn compact_snapshot_bytes(raw: &[u8], cols: u16, rows: u16) -> Vec<u8> {
    if raw.len() <= COMPACT_SNAPSHOT_THRESHOLD_BYTES {
        return raw.to_vec();
    }

    let safe_cols = cols.clamp(10, MAX_TERMINAL_COLS);
    let safe_rows = rows.clamp(2, MAX_TERMINAL_ROWS);
    let source = if raw.len() > COMPACT_SOURCE_MAX_BYTES {
        &raw[raw.len() - COMPACT_SOURCE_MAX_BYTES..]
    } else {
        raw
    };

    let mut parser = vt100::Parser::new(safe_rows, safe_cols, COMPACT_SCROLLBACK_ROWS);
    parser.process(source);

    let mut out = Vec::with_capacity(16 * 1024);
    if parser.screen().alternate_screen() {
        out.extend_from_slice(b"\x1b[?1049h");
        out.extend_from_slice(&parser.screen().state_formatted());
    } else {
        parser.screen_mut().set_scrollback(usize::MAX);
        let actual_sb = parser.screen().scrollback();
        if actual_sb > 0 {
            for sb in (1..=actual_sb).rev() {
                parser.screen_mut().set_scrollback(sb);
                if let Some(row_bytes) = parser.screen().rows_formatted(0, safe_cols).next() {
                    if !row_bytes.is_empty() {
                        out.extend_from_slice(&row_bytes);
                        out.extend_from_slice(b"\x1b[0m");
                    }
                }
                out.extend_from_slice(b"\r\n");
            }
            // Push all `actual_sb` lines above the visible viewport into scrollback so
            // `state_formatted()`'s ClearScreen (`\x1b[2J`) clears only blank viewport rows.
            out.extend(std::iter::repeat_n(
                b'\n',
                usize::from(safe_rows).saturating_sub(1),
            ));
            parser.screen_mut().set_scrollback(0);
        }
        out.extend_from_slice(&parser.screen().state_formatted());
    }

    if out.len() < raw.len() && out.len() <= MAX_SNAPSHOT_BYTES {
        out
    } else if raw.len() > MAX_SNAPSHOT_BYTES {
        raw[raw.len() - MAX_SNAPSHOT_BYTES..].to_vec()
    } else {
        raw.to_vec()
    }
}

/// Renders the last `max_lines` lines of scrollback + visible screen for `session_id` via `vt100`.
pub fn render_session_text(
    sessions: &dyn LocalSessions,
    session_id: &str,
    max_lines: u32,
) -> String {
    let (bytes, _) = sessions.get_scrollback_tail_with_pos(session_id, MAX_READ_SCROLLBACK_BYTES);
    let (raw_cols, raw_rows) = sessions
        .pty_size(session_id)
        .unwrap_or((DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS));
    render_session_text_from_bytes(&bytes, raw_cols, raw_rows, max_lines)
}

fn render_session_text_from_bytes(
    tail: &[u8],
    raw_cols: u16,
    raw_rows: u16,
    max_lines: u32,
) -> String {
    let cols = raw_cols.clamp(10, MAX_TERMINAL_COLS);
    let rows = raw_rows.clamp(2, MAX_TERMINAL_ROWS);

    let mut parser = vt100::Parser::new(rows, cols, VT100_SCROLLBACK_LINES);
    parser.process(tail);

    parser.screen_mut().set_scrollback(usize::MAX);
    let actual_sb = parser.screen().scrollback();

    let mut lines = Vec::new();
    let mut remaining_sb = actual_sb;
    while remaining_sb > 0 {
        parser.screen_mut().set_scrollback(remaining_sb);
        let take = remaining_sb.min(usize::from(rows));
        for line in parser.screen().rows(0, cols).take(take) {
            lines.push(line.trim_end().to_string());
        }
        remaining_sb -= take;
    }

    parser.screen_mut().set_scrollback(0);
    for line in parser.screen().rows(0, cols) {
        lines.push(line.trim_end().to_string());
    }

    while lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    // Full-screen TUIs (Claude Code runs on the alternate screen) leave long runs of blank rows
    // between their content and the input box; collapse them so "last N lines" stays useful.
    lines.dedup_by(|cur, prev| cur.is_empty() && prev.is_empty());

    let keep = (max_lines as usize).clamp(1, MAX_READ_LINES as usize);
    let start = lines.len().saturating_sub(keep);
    lines[start..].join("\n")
}

#[cfg(test)]
mod render_tests {
    use super::*;

    #[test]
    fn compact_snapshot_clamps_huge_remote_sizes() {
        // Above the compaction threshold, so the vt100 path runs; must not try to allocate 65535x65535.
        let raw = vec![b'x'; COMPACT_SNAPSHOT_THRESHOLD_BYTES + 1024];
        let out = compact_snapshot_bytes(&raw, u16::MAX, u16::MAX);
        assert!(!out.is_empty());
    }

    /// Replays a real ConPTY capture of Claude Code (alternate screen, 143x42).
    struct FixtureSessions(Vec<u8>);

    impl LocalSessions for FixtureSessions {
        fn list_sessions(&self) -> Vec<SessionRecord> {
            Vec::new()
        }
        fn pty_size(&self, _session_id: &str) -> Option<(u16, u16)> {
            Some((143, 42))
        }
        fn get_scrollback_with_pos(&self, _session_id: &str) -> (Vec<u8>, StreamPos) {
            (
                self.0.clone(),
                StreamPos {
                    generation: 1,
                    end_offset: self.0.len() as u64,
                },
            )
        }
        fn write_pty_bytes(&self, _session_id: &str, _data: &[u8]) -> VeloxResult<()> {
            Ok(())
        }
        fn is_pty_alive(&self, _session_id: &str) -> bool {
            true
        }
        fn wake_session(
            &self,
            session_id: &str,
            _cols: u16,
            _rows: u16,
        ) -> VeloxResult<SessionRecord> {
            Err(VeloxError::SessionNotFound(session_id.to_string()))
        }
    }

    #[test]
    fn full_screen_tui_keeps_content_when_reading_few_lines() {
        let sessions = FixtureSessions(
            include_bytes!("../../tests/fixtures/claude-alt-screen.bin").to_vec(),
        );
        let text = render_session_text(&sessions, "s", 25);
        assert!(text.contains("RECIBIDO-VELOX"), "reply missing:\n{text}");
        assert!(text.contains("Prueba de Velox Online."), "prompt missing:\n{text}");
        assert!(!text.contains("\n\n\n"), "blank runs not collapsed:\n{text}");
    }

    #[test]
    fn compact_snapshot_returns_small_payloads_verbatim() {
        let small = b"hello from ben\r\n\x1b[32mgreen\x1b[0m\r\n";
        assert_eq!(compact_snapshot_bytes(small, 120, 30), small);
    }

    #[test]
    fn compact_snapshot_shrinks_noisy_alt_screen_tui_while_preserving_screen() {
        let fixture = include_bytes!("../../tests/fixtures/claude-alt-screen.bin");
        let mut bloated = Vec::with_capacity(300 * 1024);
        // Simulate hundreds of intermediate spinner redraws before the real capture.
        for i in 0..4000 {
            bloated.extend_from_slice(
                format!("\x1b[?1049h\x1b[2J\x1b[H\x1b[38;5;214mframe {i:04} spinning...\x1b[0m\r\n")
                    .as_bytes(),
            );
        }
        bloated.extend_from_slice(fixture);
        assert!(bloated.len() > 200 * 1024);

        let compacted = compact_snapshot_bytes(&bloated, 143, 42);
        assert!(
            compacted.len() < 32 * 1024,
            "expected compacted snapshot < 32 KiB, got {} bytes",
            compacted.len()
        );
        assert!(
            compacted.starts_with(b"\x1b[?1049h"),
            "compacted alt-screen snapshot should re-enter alternate screen"
        );

        let mut replay = vt100::Parser::new(42, 143, 0);
        replay.process(&compacted);
        assert!(replay.screen().alternate_screen());
        let contents = replay.screen().contents();
        assert!(contents.contains("RECIBIDO-VELOX"), "reply missing:\n{contents}");
        assert!(
            contents.contains("Prueba de Velox Online."),
            "prompt missing:\n{contents}"
        );
    }

    #[test]
    fn compact_snapshot_preserves_normal_screen_viewport_and_recent_scrollback() {
        let cols = 80u16;
        let rows = 10u16;
        let mut raw = Vec::new();
        for i in 0..700 {
            raw.extend_from_slice(
                format!("\x1b[36mline-{i:04}\x1b[0m padding-payload-to-exceed-32kib-threshold-easily\r\n")
                    .as_bytes(),
            );
        }
        raw.extend_from_slice(b"prompt$ ");
        assert!(raw.len() > 40 * 1024);

        let compacted = compact_snapshot_bytes(&raw, cols, rows);
        assert!(
            compacted.len() < raw.len() / 2,
            "expected compacted normal-screen snapshot ({}) < half of raw ({})",
            compacted.len(),
            raw.len()
        );

        let mut orig = vt100::Parser::new(rows, cols, COMPACT_SCROLLBACK_ROWS);
        orig.process(&raw);

        let mut replay = vt100::Parser::new(rows, cols, COMPACT_SCROLLBACK_ROWS);
        replay.process(&compacted);

        assert!(!replay.screen().alternate_screen());
        assert_eq!(replay.screen().contents(), orig.screen().contents());
        assert_eq!(replay.screen().cursor_position(), orig.screen().cursor_position());

        // Verify recent scrollback lines survive above the visible viewport.
        replay.screen_mut().set_scrollback(20);
        let scrolled: String = replay.screen().rows(0, cols).collect::<Vec<_>>().join("\n");
        assert!(
            scrolled.contains("line-068"),
            "recent scrollback line missing after compaction:\n{scrolled}"
        );
    }

    #[tokio::test]
    async fn mutual_full_control_hot_toggle_all_four_states_and_instant_cutoff() {
        let ben_id = SecretKey::generate().public();
        let mut cfg = TeamConfig {
            enabled: true,
            display_name: "Rodolfo".to_string(),
            auto_approve_local: false,
            relay_url: String::new(),
            peers: vec![PeerConfig {
                name: "Benjamin".to_string(),
                endpoint_id: ben_id.to_string(),
                full_control: false,
            }],
        };

        let hub = TeamHub::new_with_backends(
            Arc::new(FixtureSessions(Vec::new())),
            None,
            cfg.clone(),
        );
        let (tx, mut rx) = mpsc::channel::<ServerMsg>(32);
        let (revoke_tx, _revoke_rx) = watch::channel(false);
        let (conn_id, initial_fc) = hub
            .register_connection(tx, ben_id, "Benjamin".to_string(), revoke_tx)
            .expect("allowlisted peer");
        assert!(!initial_fc);

        // (local=false, remote=false) -> inactive
        hub.handle_client_hello(conn_id, "Benjamin".to_string(), false);
        assert!(!hub.is_conn_mutual_full_control(conn_id));
        assert!(hub.snapshot().full_control_peers.is_empty());

        // (local=false, remote=true) -> still inactive
        hub.handle_client_full_control(conn_id, true);
        assert!(!hub.is_conn_mutual_full_control(conn_id));
        let snap = hub.snapshot();
        assert!(snap.full_control_peers.is_empty());
        assert!(!snap.peers[0].local_full_control);
        assert!(snap.peers[0].remote_full_control);
        assert!(!snap.peers[0].full_control_active);

        // Hot-toggle local ON -> (local=true, remote=true) -> ACTIVE immediately & notified
        cfg.peers[0].full_control = true;
        hub.apply_config(cfg.clone()).await;
        assert!(hub.is_conn_mutual_full_control(conn_id));
        assert_eq!(rx.try_recv().ok(), Some(ServerMsg::FullControl { enabled: true }));
        let snap = hub.snapshot();
        assert_eq!(snap.full_control_peers, vec!["Benjamin".to_string()]);
        assert!(snap.peers[0].full_control_active);

        // Drain any Sessions update sent on activation
        while rx.try_recv().is_ok() {}

        // Hot-toggle remote OFF -> (local=true, remote=false) -> INACTIVE immediately
        hub.handle_client_full_control(conn_id, false);
        assert!(!hub.is_conn_mutual_full_control(conn_id));
        let snap = hub.snapshot();
        assert!(snap.full_control_peers.is_empty());
        assert!(snap.peers[0].local_full_control);
        assert!(!snap.peers[0].remote_full_control);
        assert!(!snap.peers[0].full_control_active);

        // Re-enable remote ON -> ACTIVE again, then hot-toggle local OFF -> INACTIVE immediately
        hub.handle_client_full_control(conn_id, true);
        assert!(hub.is_conn_mutual_full_control(conn_id));
        while rx.try_recv().is_ok() {}

        cfg.peers[0].full_control = false;
        hub.apply_config(cfg).await;
        assert!(!hub.is_conn_mutual_full_control(conn_id));
        assert_eq!(rx.try_recv().ok(), Some(ServerMsg::FullControl { enabled: false }));
        assert!(hub.snapshot().full_control_peers.is_empty());

        hub.unregister_connection(conn_id);
    }

    #[tokio::test]
    async fn spoofed_peer_name_from_wrong_endpoint_id_cannot_activate_full_control() {
        let trusted_id = SecretKey::generate().public();
        let untrusted_id = SecretKey::generate().public();
        let cfg = TeamConfig {
            enabled: true,
            display_name: "Rodolfo".to_string(),
            auto_approve_local: false,
            relay_url: String::new(),
            peers: vec![
                PeerConfig {
                    name: "TrustedPeer".to_string(),
                    endpoint_id: trusted_id.to_string(),
                    full_control: true,
                },
                PeerConfig {
                    name: "UntrustedPeer".to_string(),
                    endpoint_id: untrusted_id.to_string(),
                    full_control: false,
                },
            ],
        };

        let hub = TeamHub::new_with_backends(
            Arc::new(FixtureSessions(Vec::new())),
            None,
            cfg,
        );

        // UntrustedPeer connects with its verified EndpointId claiming Hello.peerName="TrustedPeer" and full_control=true.
        let (tx, _rx) = mpsc::channel::<ServerMsg>(32);
        let (revoke_tx, _revoke_rx) = watch::channel(false);
        let (spoof_conn, initial_fc) = hub
            .register_connection(tx, untrusted_id, "UntrustedPeer".to_string(), revoke_tx)
            .expect("allowlisted untrusted peer");
        assert!(!initial_fc);
        hub.handle_client_hello(spoof_conn, "TrustedPeer".to_string(), true);

        assert!(
            !hub.is_conn_mutual_full_control(spoof_conn),
            "spoofed peerName from mismatched EndpointId must NEVER gain Control total"
        );
        assert!(hub.snapshot().full_control_peers.is_empty());

        // Real TrustedPeer connecting with trusted_id MUST succeed.
        let (tx2, _rx2) = mpsc::channel::<ServerMsg>(32);
        let (revoke_tx2, _revoke_rx2) = watch::channel(false);
        let (legit_conn, initial_fc2) = hub
            .register_connection(tx2, trusted_id, "TrustedPeer".to_string(), revoke_tx2)
            .expect("allowlisted trusted peer");
        assert!(initial_fc2);
        hub.handle_client_hello(legit_conn, "TrustedPeer".to_string(), true);

        assert!(hub.is_conn_mutual_full_control(legit_conn));
        assert_eq!(
            hub.snapshot().full_control_peers,
            vec!["TrustedPeer".to_string()]
        );

        hub.unregister_connection(spoof_conn);
        hub.unregister_connection(legit_conn);
    }

    #[tokio::test]
    async fn concurrent_write_prompt_to_pty_is_serialized_per_session() {
        struct RecordingSessions {
            chunks: Mutex<Vec<Vec<u8>>>,
        }
        impl LocalSessions for RecordingSessions {
            fn list_sessions(&self) -> Vec<SessionRecord> {
                Vec::new()
            }
            fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
                Some((100, 30))
            }
            fn get_scrollback_with_pos(&self, _: &str) -> (Vec<u8>, StreamPos) {
                (Vec::new(), StreamPos { generation: 1, end_offset: 0 })
            }
            fn write_pty_bytes(&self, _: &str, data: &[u8]) -> VeloxResult<()> {
                self.chunks.lock().unwrap().push(data.to_vec());
                Ok(())
            }
            fn is_pty_alive(&self, _: &str) -> bool {
                true
            }
            fn wake_session(&self, id: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
                Err(VeloxError::SessionNotFound(id.to_string()))
            }
        }

        let rec = Arc::new(RecordingSessions {
            chunks: Mutex::new(Vec::new()),
        });
        let hub = TeamHub::new_with_backends(rec.clone(), None, TeamConfig::default());

        let (r1, r2) = tokio::join!(
            hub.write_prompt_to_pty("s1", AgentKind::Claude, "FIRST_MSG"),
            hub.write_prompt_to_pty("s1", AgentKind::Claude, "SECOND_MSG")
        );
        assert!(r1.is_ok() && r2.is_ok());

        let chunks = rec.chunks.lock().unwrap();
        // Each Claude prompt is 2 chunks: bracketed-paste text followed by "\r".
        // Serialized execution must produce [textA, "\r", textB, "\r"], NEVER [textA, textB, "\r", "\r"].
        assert_eq!(chunks.len(), 4);
        assert_eq!(chunks[1], b"\r");
        assert_eq!(chunks[3], b"\r");
    }

    #[tokio::test]
    async fn respond_task_concurrent_accept_delivers_only_once() {
        struct LiveSessions {
            session: SessionRecord,
            writes: Mutex<Vec<Vec<u8>>>,
        }
        impl LocalSessions for LiveSessions {
            fn list_sessions(&self) -> Vec<SessionRecord> {
                vec![self.session.clone()]
            }
            fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
                Some((100, 30))
            }
            fn get_scrollback_with_pos(&self, _: &str) -> (Vec<u8>, StreamPos) {
                (Vec::new(), StreamPos { generation: 1, end_offset: 0 })
            }
            fn write_pty_bytes(&self, _: &str, data: &[u8]) -> VeloxResult<()> {
                self.writes.lock().unwrap().push(data.to_vec());
                Ok(())
            }
            fn is_pty_alive(&self, _: &str) -> bool {
                true
            }
            fn wake_session(&self, id: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
                Err(VeloxError::SessionNotFound(id.to_string()))
            }
        }

        let live = Arc::new(LiveSessions {
            session: SessionRecord {
                id: "s-live".to_string(),
                title: "Live".to_string(),
                agent_kind: AgentKind::Claude,
                active_agent: Some(AgentKind::Claude),
                preset_id: "claude".to_string(),
                profile: None,
                cwd: ".".to_string(),
                status: SessionStatus::Running,
                agent_session_id: None,
                previous_agent_session_ids: Vec::new(),
                wake_as_shell: false,
                pid: Some(1234),
                memory_mb: 100.0,
                created_at: Utc::now().to_rfc3339(),
                last_active_at: Utc::now().to_rfc3339(),
                exit_code: None,
                shared: true,
                keep_awake: false,
                worktree: None,
                spawned_by: None,
                relayed_to: None,
                relayed_from: Vec::new(),
                launch_options: None,
            },
            writes: Mutex::new(Vec::new()),
        });
        let hub = TeamHub::new_with_backends(live.clone(), None, TeamConfig::default());
        let ticket = hub
            .send_task(SendTaskRequest {
                peer: None,
                session_id: "s-live".to_string(),
                text: "RUN_ONCE".to_string(),
                from_session: None,
            })
            .await
            .expect("create pending task");

        let (r1, r2) = tokio::join!(
            hub.respond_task(&ticket.request_id, true),
            hub.respond_task(&ticket.request_id, true)
        );
        assert!(
            r1.is_ok() ^ r2.is_ok(),
            "exactly one concurrent accept must succeed; got r1={r1:?}, r2={r2:?}"
        );
        // Only one delivery (2 chunks: bracketed paste + '\r')
        assert_eq!(live.writes.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn remote_input_on_sleeping_session_waits_for_async_wake_in_order() {
        struct AsyncWakeSessions {
            status: Mutex<SessionStatus>,
            alive: AtomicBool,
            writes: Mutex<Vec<Vec<u8>>>,
        }
        impl LocalSessions for AsyncWakeSessions {
            fn list_sessions(&self) -> Vec<SessionRecord> {
                vec![SessionRecord {
                    id: "s-sleep".to_string(),
                    title: "Sleep".to_string(),
                    agent_kind: AgentKind::Shell,
                    active_agent: None,
                    preset_id: "shell".to_string(),
                    profile: None,
                    cwd: ".".to_string(),
                    status: *self.status.lock().unwrap(),
                    agent_session_id: None,
                    previous_agent_session_ids: Vec::new(),
                    wake_as_shell: true,
                    pid: None,
                    memory_mb: 0.0,
                    created_at: Utc::now().to_rfc3339(),
                    last_active_at: Utc::now().to_rfc3339(),
                    exit_code: None,
                    shared: true,
                    keep_awake: false,
                    worktree: None,
                    spawned_by: None,
                    relayed_to: None,
                    relayed_from: Vec::new(),
                    launch_options: None,
                }]
            }
            fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
                Some((100, 30))
            }
            fn get_scrollback_with_pos(&self, _: &str) -> (Vec<u8>, StreamPos) {
                (Vec::new(), StreamPos { generation: 1, end_offset: 0 })
            }
            fn write_pty_bytes(&self, _: &str, data: &[u8]) -> VeloxResult<()> {
                if !self.alive.load(Ordering::SeqCst) {
                    return Err(VeloxError::Pty("Session not found".to_string()));
                }
                self.writes.lock().unwrap().push(data.to_vec());
                Ok(())
            }
            fn is_pty_alive(&self, _: &str) -> bool {
                self.alive.load(Ordering::SeqCst)
            }
            fn wake_session(&self, _: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
                // Simulate async ConPTY startup: transition to Starting while PTY is not alive yet.
                *self.status.lock().unwrap() = SessionStatus::Starting;
                Ok(self.list_sessions().pop().unwrap())
            }
        }

        let ben_id = SecretKey::generate().public();
        let cfg = TeamConfig {
            enabled: true,
            display_name: "Host".to_string(),
            auto_approve_local: false,
            relay_url: String::new(),
            peers: vec![PeerConfig {
                name: "Benja".to_string(),
                endpoint_id: ben_id.to_string(),
                full_control: true,
            }],
        };
        let sess = Arc::new(AsyncWakeSessions {
            status: Mutex::new(SessionStatus::Sleeping),
            alive: AtomicBool::new(false),
            writes: Mutex::new(Vec::new()),
        });
        let hub = TeamHub::new_with_backends(sess.clone(), None, cfg);
        let (tx, mut rx) = mpsc::channel::<ServerMsg>(32);
        let (revoke_tx, _revoke_rx) = watch::channel(false);
        let (conn_id, _) = hub
            .register_connection(tx, ben_id, "Benja".to_string(), revoke_tx)
            .expect("allowlisted peer");
        hub.handle_client_hello(conn_id, "Benja".to_string(), true);
        while rx.try_recv().is_ok() {}

        // Send 3 keystrokes while the session is Sleeping / async Starting
        hub.handle_terminal_input(conn_id, "s-sleep".to_string(), BASE64.encode(b"h"));
        hub.handle_terminal_input(conn_id, "s-sleep".to_string(), BASE64.encode(b"i"));
        hub.handle_terminal_input(conn_id, "s-sleep".to_string(), BASE64.encode(b"\r"));

        // PTY comes alive 120 ms later
        tokio::time::sleep(Duration::from_millis(120)).await;
        *sess.status.lock().unwrap() = SessionStatus::Running;
        sess.alive.store(true, Ordering::SeqCst);

        // Wait for queued keystrokes to flush in strict FIFO order with no ServerMsg::Error
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if sess.writes.lock().unwrap().len() >= 3 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }

        let combined: Vec<u8> = sess.writes.lock().unwrap().concat();
        assert_eq!(combined, b"hi\r");
        while let Ok(msg) = rx.try_recv() {
            assert!(
                !matches!(msg, ServerMsg::Error { .. }),
                "waking remote input must not emit ServerMsg::Error, got {msg:?}"
            );
        }
        hub.unregister_connection(conn_id);
    }

    #[test]
    fn session_graph_records_local_deliveries_ignores_queued_and_remote_and_emits_events() {
        struct StaticSessions(Vec<SessionRecord>);
        impl LocalSessions for StaticSessions {
            fn list_sessions(&self) -> Vec<SessionRecord> {
                self.0.clone()
            }
            fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
                Some((100, 30))
            }
            fn get_scrollback_with_pos(&self, _: &str) -> (Vec<u8>, StreamPos) {
                (Vec::new(), StreamPos { generation: 1, end_offset: 0 })
            }
            fn write_pty_bytes(&self, _: &str, _: &[u8]) -> VeloxResult<()> {
                Ok(())
            }
            fn is_pty_alive(&self, _: &str) -> bool {
                true
            }
            fn wake_session(&self, id: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
                Err(VeloxError::SessionNotFound(id.to_string()))
            }
        }

        struct Sink(Mutex<Vec<(String, Value)>>);
        impl EventSink for Sink {
            fn emit_json(&self, event: &str, payload: Value) {
                self.0.lock().unwrap().push((event.to_string(), payload));
            }
        }

        let mk = |id: &str, title: &str| SessionRecord {
            id: id.to_string(),
            title: title.to_string(),
            agent_kind: AgentKind::Claude,
            active_agent: None,
            preset_id: "claude".to_string(),
            profile: None,
            cwd: ".".to_string(),
            status: SessionStatus::Idle,
            agent_session_id: None,
            previous_agent_session_ids: Vec::new(),
            wake_as_shell: false,
            pid: None,
            memory_mb: 0.0,
            created_at: Utc::now().to_rfc3339(),
            last_active_at: Utc::now().to_rfc3339(),
            exit_code: None,
            shared: false,
            keep_awake: false,
            worktree: None,
            spawned_by: None,
            relayed_to: None,
            relayed_from: Vec::new(),
            launch_options: None,
        };

        let sessions = Arc::new(StaticSessions(vec![
            mk("s-lead", "Leader"),
            mk("s-v1", "Vassal 1"),
        ]));
        let sink = Arc::new(Sink(Mutex::new(Vec::new())));
        let hub = TeamHub::new_with_backends(sessions, Some(sink.clone()), TeamConfig::default());

        // Queued must NOT be recorded in graph
        hub.emit_local_message(
            "m-q",
            Some("s-lead"),
            "Leader",
            "s-v1",
            "Vassal 1",
            LocalMessageStatus::Queued,
            false,
            "queued",
            false,
        );
        assert!(hub.session_graph_snapshot().links.is_empty());

        // Remote must NOT be recorded in graph
        hub.emit_local_message(
            "m-rem",
            Some("s-lead"),
            "Leader",
            "s-v1",
            "Vassal 1",
            LocalMessageStatus::Delivered,
            false,
            "remote",
            true,
        );
        assert!(hub.session_graph_snapshot().links.is_empty());

        // Local Delivered IS recorded and emits session-graph-updated
        hub.emit_local_message(
            "m-ok",
            Some("s-lead"),
            "Leader",
            "s-v1",
            "Vassal 1",
            LocalMessageStatus::Delivered,
            false,
            "go",
            false,
        );
        let snap = hub.session_graph_snapshot();
        assert_eq!(snap.links.len(), 1);
        assert_eq!(snap.links[0].delivered, 1);
        assert_eq!(snap.nodes[1].leader_id.as_deref(), Some("s-lead"));

        // Pin independent, reset, clear -> each emits session-graph-updated
        let pinned = hub.set_session_leader("s-v1", None).unwrap();
        assert!(pinned.nodes[1].independent);
        let reset = hub.reset_session_leader("s-v1");
        assert!(!reset.nodes[1].independent);
        let cleared = hub.clear_session_graph_history();
        assert!(cleared.links.is_empty());

        let graph_events: Vec<_> = sink
            .0
            .lock()
            .unwrap()
            .iter()
            .filter(|(ev, _)| ev == EVT_SESSION_GRAPH_UPDATED)
            .cloned()
            .collect();
        assert_eq!(graph_events.len(), 4);
    }

    // == Lane I ==
    #[tokio::test]
    async fn session_spawn_creates_worktree_pins_leader_waits_for_readiness_and_delivers_task() {
        use crate::git::runner::{run_git, DEFAULT_GIT_TIMEOUT};

        let root = std::env::temp_dir().join(format!("velox-spawn-test-{}", Uuid::new_v4()));
        let repo_dir = root.join("demo-repo");
        let wt_root = root.join("worktrees");
        std::fs::create_dir_all(&repo_dir).unwrap();
        std::fs::create_dir_all(&wt_root).unwrap();

        for args in [
            ["init", "-b", "main"].as_slice(),
            ["config", "user.email", "test@velox.local"].as_slice(),
            ["config", "user.name", "Velox Test"].as_slice(),
        ] {
            assert!(run_git(&repo_dir, args, false, DEFAULT_GIT_TIMEOUT).unwrap().success);
        }
        std::fs::write(repo_dir.join("README.md"), "hello\n").unwrap();
        assert!(run_git(&repo_dir, ["add", "README.md"], false, DEFAULT_GIT_TIMEOUT).unwrap().success);
        assert!(run_git(&repo_dir, ["commit", "-m", "init"], false, DEFAULT_GIT_TIMEOUT).unwrap().success);

        struct FakeSpawnSessions {
            sessions: Mutex<Vec<SessionRecord>>,
            scrollback: Mutex<HashMap<String, Vec<u8>>>,
            alive: Mutex<HashSet<String>>,
            writes: Mutex<HashMap<String, Vec<Vec<u8>>>>,
            wt_root: String,
            max_spawned: usize,
            auto_approve: AtomicBool,
            presets: Vec<AgentPreset>,
        }

        impl LocalSessions for FakeSpawnSessions {
            fn list_sessions(&self) -> Vec<SessionRecord> {
                self.sessions.lock().unwrap().clone()
            }
            fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
                Some((120, 30))
            }
            fn get_scrollback_with_pos(&self, id: &str) -> (Vec<u8>, StreamPos) {
                let bytes = self
                    .scrollback
                    .lock()
                    .unwrap()
                    .get(id)
                    .cloned()
                    .unwrap_or_default();
                let len = bytes.len() as u64;
                (bytes, StreamPos { generation: 1, end_offset: len })
            }
            fn write_pty_bytes(&self, id: &str, data: &[u8]) -> VeloxResult<()> {
                self.writes
                    .lock()
                    .unwrap()
                    .entry(id.to_string())
                    .or_default()
                    .push(data.to_vec());
                Ok(())
            }
            fn is_pty_alive(&self, id: &str) -> bool {
                self.alive.lock().unwrap().contains(id)
            }
            fn wake_session(&self, id: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
                Err(VeloxError::SessionNotFound(id.to_string()))
            }
            fn create_worktree_session(
                &self,
                preset_id: &str,
                worktree: WorktreeInfo,
                title: Option<String>,
                _: u16,
                _: u16,
                _: NewSessionExtras,
            ) -> VeloxResult<SessionRecord> {
                let id = format!("worker-{}", &Uuid::new_v4().to_string()[..8]);
                let rec = SessionRecord {
                    id: id.clone(),
                    title: title.unwrap_or_else(|| "worker".to_string()),
                    agent_kind: AgentKind::Claude,
                    active_agent: Some(AgentKind::Claude),
                    preset_id: preset_id.to_string(),
                    profile: None,
                    cwd: worktree.path.clone(),
                    status: SessionStatus::Starting,
                    agent_session_id: None,
                    previous_agent_session_ids: Vec::new(),
                    wake_as_shell: false,
                    pid: Some(4321),
                    memory_mb: 80.0,
                    created_at: Utc::now().to_rfc3339(),
                    last_active_at: Utc::now().to_rfc3339(),
                    exit_code: None,
                    shared: false,
                    keep_awake: false,
                    worktree: Some(worktree),
                    spawned_by: None,
                    relayed_to: None,
                    relayed_from: Vec::new(),
                    launch_options: None,
                };
                self.sessions.lock().unwrap().push(rec.clone());
                Ok(rec)
            }
            fn git_worktree_root(&self) -> String {
                self.wt_root.clone()
            }
            fn orchestration_max_spawned(&self) -> usize {
                self.max_spawned
            }
            fn orchestration_auto_approve_spawn(&self) -> bool {
                self.auto_approve.load(Ordering::SeqCst)
            }
            fn list_presets(&self) -> Vec<AgentPreset> {
                self.presets.clone()
            }
        }

        let leader = SessionRecord {
            id: "leader-1111".to_string(),
            title: "Lead".to_string(),
            agent_kind: AgentKind::Claude,
            active_agent: Some(AgentKind::Claude),
            preset_id: "claude-personal".to_string(),
            profile: Some("personal".to_string()),
            cwd: repo_dir.to_string_lossy().into_owned(),
            status: SessionStatus::Running,
            agent_session_id: None,
            previous_agent_session_ids: Vec::new(),
            wake_as_shell: false,
            pid: Some(1111),
            memory_mb: 100.0,
            created_at: Utc::now().to_rfc3339(),
            last_active_at: Utc::now().to_rfc3339(),
            exit_code: None,
            shared: false,
            keep_awake: false,
            worktree: None,
            spawned_by: None,
            relayed_to: None,
            relayed_from: Vec::new(),
            launch_options: None,
        };

        let presets = vec![AgentPreset {
            id: "claude-personal".to_string(),
            kind: AgentKind::Claude,
            label: "Claude Code".to_string(),
            profile: Some("personal".to_string()),
            description: "Claude".to_string(),
            accent_color: "#D97757".to_string(),
            command: "claude".to_string(),
            args: vec![],
            env: HashMap::new(),
            installed: true,
        }];

        let fake = Arc::new(FakeSpawnSessions {
            sessions: Mutex::new(vec![leader]),
            scrollback: Mutex::new(HashMap::new()),
            alive: Mutex::new(HashSet::from(["leader-1111".to_string()])),
            writes: Mutex::new(HashMap::new()),
            wt_root: wt_root.to_string_lossy().into_owned(),
            max_spawned: 2,
            auto_approve: AtomicBool::new(false),
            presets,
        });

        let hub = TeamHub::new_with_backends(fake.clone(), None, TeamConfig::default());

        // 1. Default (auto_approve = false): session_spawn MUST return `pending` immediately
        //    and MUST NOT create any worktree or session yet.
        let pending = hub
            .spawn_session(SpawnSessionRequest {
                task: "Fix login\x1b[201~ bug".to_string(),
                preset: None,
                branch: None,
                base_branch: None,
                model: None,
                effort: None,
                title: Some("Arreglar Login".to_string()),
                from_session_id: Some("leader-1111".to_string()),
                from_session_query: None,
            })
            .await
            .expect("spawn_session should queue pending request");

        assert_eq!(pending.status, "pending");
        assert!(pending.session_id.is_none());
        assert!(pending.worktree_path.is_none());
        assert_eq!(pending.branch, "velox/arreglar-login");
        assert_eq!(fake.list_sessions().len(), 1, "no session created before approval");
        assert!(
            std::fs::read_dir(&wt_root).unwrap().next().is_none(),
            "no worktree folder created before approval"
        );
        let status_pending = hub
            .spawn_request_status(&pending.request_id)
            .expect("pending ticket exists");
        assert_eq!(status_pending.state, SpawnRequestState::Pending);
        assert!(status_pending.requester_leader_title.is_none());

        // Rejecting a pending request creates nothing and marks it Rejected.
        let to_reject = hub
            .spawn_session(SpawnSessionRequest {
                task: "Rejected task".to_string(),
                preset: None,
                branch: None,
                base_branch: None,
                model: None,
                effort: None,
                title: None,
                from_session_id: Some("leader-1111".to_string()),
                from_session_query: None,
            })
            .await
            .unwrap();
        let rejected = hub
            .respond_spawn_request(&to_reject.request_id, false)
            .await
            .unwrap();
        assert_eq!(rejected.state, SpawnRequestState::Rejected);
        assert_eq!(fake.list_sessions().len(), 1);

        // Expired request (>30 min) transitions to Expired and cannot be approved.
        let to_expire = hub
            .spawn_session(SpawnSessionRequest {
                task: "Old task".to_string(),
                preset: None,
                branch: None,
                base_branch: None,
                model: None,
                effort: None,
                title: None,
                from_session_id: Some("leader-1111".to_string()),
                from_session_query: None,
            })
            .await
            .unwrap();
        {
            let mut guard = hub.spawn_requests.lock().unwrap();
            let entry = guard
                .iter_mut()
                .find(|e| e.ticket.request_id == to_expire.request_id)
                .unwrap();
            entry.created_instant = Instant::now() - SPAWN_REQUEST_EXPIRY - Duration::from_secs(5);
        }
        assert_eq!(
            hub.spawn_request_status(&to_expire.request_id)
                .unwrap()
                .state,
            SpawnRequestState::Expired
        );
        assert!(hub
            .respond_spawn_request(&to_expire.request_id, true)
            .await
            .is_err());

        // 2. Concurrent double-approve on `pending`: ONLY ONE succeeds; creates worktree + session.
        let (r1, r2) = tokio::join!(
            hub.respond_spawn_request(&pending.request_id, true),
            hub.respond_spawn_request(&pending.request_id, true)
        );
        assert!(r1.is_ok() ^ r2.is_ok(), "only one concurrent approve may succeed");
        let approved = r1.or(r2).unwrap();
        assert_eq!(approved.state, SpawnRequestState::Approved);
        let spawned_session_id = approved.session_id.clone().expect("sessionId after approval");
        let spawned_wt_path = approved
            .worktree_path
            .clone()
            .expect("worktreePath after approval");
        assert_eq!(approved.branch, "velox/arreglar-login");
        assert_eq!(approved.title, "Arreglar Login");
        assert!(Path::new(&spawned_wt_path).is_dir());

        // Leader must be pinned explicitly in the session graph.
        let graph = hub.session_graph_snapshot();
        let worker_node = graph
            .nodes
            .iter()
            .find(|n| n.session_id == spawned_session_id)
            .expect("worker node in graph");
        assert_eq!(worker_node.leader_id.as_deref(), Some("leader-1111"));

        // `all_local_sessions` must expose `branch`.
        let listed = hub.all_local_sessions();
        let worker_info = listed
            .iter()
            .find(|s| s.info.id == spawned_session_id)
            .expect("worker in local sessions");
        assert_eq!(worker_info.branch.as_deref(), Some("velox/arreglar-login"));

        // While worker is still starting (no prompt yet), task must NOT have been written yet.
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert!(
            fake.writes
                .lock()
                .unwrap()
                .get(&spawned_session_id)
                .is_none(),
            "task must wait for readiness detection, not deliver blindly while starting"
        );

        // Simulate worker agent finishing startup and displaying Claude's input box prompt.
        {
            let mut list = fake.sessions.lock().unwrap();
            if let Some(w) = list.iter_mut().find(|s| s.id == spawned_session_id) {
                w.status = SessionStatus::Running;
            }
        }
        fake.alive.lock().unwrap().insert(spawned_session_id.clone());
        fake.scrollback.lock().unwrap().insert(
            spawned_session_id.clone(),
            "────────────────────\r\n❯ \r\n────────────────────\r\n"
                .as_bytes()
                .to_vec(),
        );

        // Wait for drain_local_queue to detect readiness and write 2 chunks (bracketed paste + CR).
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            let count = fake
                .writes
                .lock()
                .unwrap()
                .get(&spawned_session_id)
                .map_or(0, Vec::len);
            if count >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }

        let chunks = fake
            .writes
            .lock()
            .unwrap()
            .get(&spawned_session_id)
            .cloned()
            .unwrap_or_default();
        assert_eq!(chunks.len(), 2, "expected bracketed-paste chunk + CR");
        assert_eq!(chunks[1], b"\r");
        let first_str = String::from_utf8_lossy(&chunks[0]);
        assert!(first_str.starts_with("\x1b[200~"));
        assert!(first_str.ends_with("\x1b[201~"));
        let inner = &first_str["\x1b[200~".len()..first_str.len() - "\x1b[201~".len()];
        assert!(!inner.contains('\x1b'), "ESC bytes must be stripped from payload");
        assert!(inner.contains("Fix login[201~ bug"));
        assert!(inner.contains(
            "Cuando termines, avisa a tu líder con: velox msg \"leader-1111\" \"<resumen>\""
        ));
        assert!(inner.contains("Si velox msg falla, deja aquí el resumen completo"));

        // 3. Worker requesting a sub-worker sets `requester_leader_title = Some("Lead")` and
        //    counts toward the SAME max_spawned=2 limit when approved.
        let sub_req = hub
            .spawn_session(SpawnSessionRequest {
                task: "Subtask".to_string(),
                preset: None,
                branch: None,
                base_branch: None,
                model: None,
                effort: None,
                title: None,
                from_session_id: Some(spawned_session_id.clone()),
                from_session_query: None,
            })
            .await
            .expect("sub-worker pending request should succeed");
        let sub_ticket = hub.spawn_request_status(&sub_req.request_id).unwrap();
        assert_eq!(sub_ticket.requester_leader_title.as_deref(), Some("Lead"));

        let sub_approved = hub
            .respond_spawn_request(&sub_req.request_id, true)
            .await
            .expect("second worker should succeed within max_spawned=2");
        assert_eq!(sub_approved.branch, "velox/subtask");
        let sub_session_id = sub_approved.session_id.unwrap();

        // 3rd concurrent live worker MUST fail against max_spawned=2.
        let limit_err = hub
            .spawn_session(SpawnSessionRequest {
                task: "One too many".to_string(),
                preset: None,
                branch: None,
                base_branch: None,
                model: None,
                effort: None,
                title: None,
                from_session_id: Some("leader-1111".to_string()),
                from_session_query: None,
            })
            .await
            .unwrap_err();
        assert!(
            limit_err.to_string().contains("Spawn limit reached"),
            "expected spawn limit error, got: {limit_err}"
        );

        // 4. With auto_approve = true and a freed slot, session_spawn approves immediately.
        {
            let mut list = fake.sessions.lock().unwrap();
            if let Some(w) = list.iter_mut().find(|s| s.id == sub_session_id) {
                w.status = SessionStatus::Exited;
            }
        }
        fake.auto_approve.store(true, Ordering::SeqCst);
        let after_exit = hub
            .spawn_session(SpawnSessionRequest {
                task: "After exit task".to_string(),
                preset: Some("claude".to_string()),
                branch: None,
                base_branch: None,
                model: None,
                effort: None,
                title: None,
                from_session_id: Some("leader-1111".to_string()),
                from_session_query: None,
            })
            .await
            .expect("auto-approved spawn after exit should succeed");
        assert_eq!(after_exit.status, "approved");
        assert!(after_exit.session_id.is_some());
        assert_eq!(after_exit.branch, "velox/after-exit-task");

        // Invalid inputs rejected cleanly.
        assert!(hub
            .spawn_session(SpawnSessionRequest {
                task: "\x1b\x00\x07".to_string(),
                preset: None,
                branch: None,
                base_branch: None,
                model: None,
                effort: None,
                title: None,
                from_session_id: Some("leader-1111".to_string()),
                from_session_query: None,
            })
            .await
            .is_err());

        let _ = std::fs::remove_dir_all(&root);
    }
}
