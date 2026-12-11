//! Team `iroh` P2P client (dialing side: viewer/requester), one per configured peer.

use crate::domain::config::PeerConfig;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::pty::scrollback::RingScrollback;
use crate::team::api::{
    PeerConnectionKind, TeamPtyOutputEvent, TeamPtyResizeEvent, TeamPtySnapshotEvent,
    TeamSessionGoneEvent, EVT_TEAM_PTY_OUTPUT, EVT_TEAM_PTY_RESIZE, EVT_TEAM_PTY_SNAPSHOT,
    EVT_TEAM_SESSION_GONE,
};
use crate::team::framing::{read_frame, write_frame, FrameError};
use crate::team::hub::{compact_snapshot_bytes, TeamHub, COMPACT_SNAPSHOT_THRESHOLD_BYTES};
use crate::team::identity::parse_peer_input;
use crate::team::protocol::{
    ClientMsg, ServerMsg, MAX_CLIENT_FRAME_BYTES, MAX_SERVER_FRAME_BYTES, PROTOCOL_VERSION,
    TEAM_ALPN,
};
use crate::team::server::{CLOSE_CODE_REVOKED, CLOSE_CODE_UNAUTHORIZED};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use iroh::endpoint::{Connection, ConnectionError, ReadError, ReadExactError, VarInt, WriteError};
use iroh::{Endpoint, EndpointAddr};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;
use uuid::Uuid;

const INITIAL_BACKOFF: Duration = Duration::from_secs(2);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const OPEN_STREAM_TIMEOUT: Duration = Duration::from_secs(10);
const PATH_POLL_INTERVAL: Duration = Duration::from_secs(5);
const READ_TIMEOUT: Duration = Duration::from_secs(10);
const OUT_CHANNEL_CAPACITY: usize = 64;
/// How long a recently viewed remote mirror stays warm after closing its pane so switching back
/// renders instantly (<1 ms) without a network roundtrip.
const MIRROR_GRACE_PERIOD: Duration = Duration::from_secs(90);
/// Per-session cap for the local warm mirror cache; overflows trigger VT100 compaction.
const MIRROR_CACHE_MAX_BYTES: usize = 128 * 1024;
/// Minimum new bytes accumulated before re-compacting a mirror cache near `MIRROR_CACHE_MAX_BYTES`.
const MIRROR_COMPACT_GROWTH_BYTES: usize = 32 * 1024;
/// Maximum number of inactive remote sessions kept warm concurrently per peer.
const MAX_CACHED_MIRRORS: usize = 6;

struct CachedMirror {
    generation: u64,
    end_offset: u64,
    cols: u16,
    rows: u16,
    scrollback: RingScrollback,
    bytes_since_compact: usize,
    last_touched: Instant,
}

#[derive(Default)]
struct MirrorRegistry {
    /// Sessions currently displayed by an open `RemoteTerminalPane` (receive live UI events).
    active_viewers: HashSet<String>,
    /// Sessions subscribed on the remote server (`active_viewers` + warm grace-period sessions).
    server_subscribed: HashSet<String>,
    /// Bounded live mirror state kept warm during viewing and the grace window.
    cache: HashMap<String, CachedMirror>,
    /// Delayed unsubscribe handles keyed by session ID with a monotonic token to prevent races.
    grace_timers: HashMap<String, (u64, JoinHandle<()>)>,
    next_grace_token: u64,
}

impl MirrorRegistry {
    fn clear_warm_state_for_disconnect(&mut self) {
        for (_, (_, handle)) in self.grace_timers.drain() {
            handle.abort();
        }
        self.cache.clear();
        self.server_subscribed = self.active_viewers.clone();
    }

    fn cancel_grace(&mut self, session_id: &str) {
        if let Some((_, handle)) = self.grace_timers.remove(session_id) {
            handle.abort();
        }
    }
}

/// Manages the P2P QUIC connection to a single configured teammate.
pub struct PeerClient {
    peer: PeerConfig,
    hub: Weak<TeamHub>,
    local_full_control: AtomicBool,
    tx: Mutex<Option<mpsc::Sender<ClientMsg>>>,
    mirrors: Mutex<MirrorRegistry>,
    pending_reads: Mutex<HashMap<String, oneshot::Sender<Result<String, String>>>>,
    shutdown_tx: Mutex<Option<oneshot::Sender<()>>>,
    task: tokio::sync::Mutex<Option<JoinHandle<()>>>,
}

impl PeerClient {
    /// Spawns a background reconnect/reader loop for `peer` over the shared `iroh::Endpoint`.
    pub fn start(
        peer: PeerConfig,
        endpoint: Endpoint,
        display_name: String,
        hub: Arc<TeamHub>,
        target_override: Option<EndpointAddr>,
    ) -> Arc<Self> {
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let initial_fc = peer.full_control;
        let client = Arc::new(Self {
            peer: peer.clone(),
            hub: Arc::downgrade(&hub),
            local_full_control: AtomicBool::new(initial_fc),
            tx: Mutex::new(None),
            mirrors: Mutex::new(MirrorRegistry::default()),
            pending_reads: Mutex::new(HashMap::new()),
            shutdown_tx: Mutex::new(Some(shutdown_tx)),
            task: tokio::sync::Mutex::new(None),
        });

        let runner = Arc::clone(&client);
        let handle = tokio::spawn(async move {
            runner
                .run_loop(endpoint, display_name, target_override, shutdown_rx)
                .await;
        });
        if let Ok(mut guard) = client.task.try_lock() {
            *guard = Some(handle);
        }
        client
    }

    pub async fn shutdown(&self) {
        {
            let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
            m.active_viewers.clear();
            m.clear_warm_state_for_disconnect();
        }
        if let Some(tx) = self
            .shutdown_tx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = tx.send(());
        }
        let handle = self.task.lock().await.take();
        if let Some(h) = handle {
            let _ = tokio::time::timeout(Duration::from_secs(2), h).await;
        }
        *self.tx.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.fail_all_pending_reads("Peer client shut down");
    }

    pub async fn subscribe(&self, session_id: &str) {
        let tx_opt = self.tx.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let warm_hit = {
            let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
            m.cancel_grace(session_id);
            m.active_viewers.insert(session_id.to_string());
            if tx_opt.is_some() && m.server_subscribed.contains(session_id) {
                if let Some(entry) = m.cache.get_mut(session_id) {
                    entry.last_touched = Instant::now();
                    Some((
                        entry.scrollback.snapshot(),
                        entry.generation,
                        entry.end_offset,
                        entry.cols,
                        entry.rows,
                    ))
                } else {
                    None
                }
            } else {
                m.server_subscribed.insert(session_id.to_string());
                None
            }
        };

        if let Some((raw, generation, end_offset, cols, rows)) = warm_hit {
            if let Some(hub) = self.hub.upgrade() {
                let compact = if raw.len() > COMPACT_SNAPSHOT_THRESHOLD_BYTES {
                    tokio::task::spawn_blocking(move || compact_snapshot_bytes(&raw, cols, rows))
                        .await
                        .unwrap_or_default()
                } else {
                    raw
                };
                hub.emit_event(
                    EVT_TEAM_PTY_SNAPSHOT,
                    &TeamPtySnapshotEvent {
                        peer: self.peer.name.clone(),
                        session_id: session_id.to_string(),
                        generation,
                        end_offset,
                        data_b64: BASE64.encode(&compact),
                        cols,
                        rows,
                    },
                );
            }
            return;
        }

        if let Some(tx) = tx_opt {
            let _ = tx.try_send(ClientMsg::Subscribe {
                session_id: session_id.to_string(),
            });
        }
    }

    pub fn unsubscribe(self: &Arc<Self>, session_id: &str) {
        let evicted = {
            let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
            m.active_viewers.remove(session_id);
            if !m.server_subscribed.contains(session_id) {
                return;
            }
            m.cancel_grace(session_id);
            if let Some(entry) = m.cache.get_mut(session_id) {
                entry.last_touched = Instant::now();
            }

            m.next_grace_token = m.next_grace_token.wrapping_add(1);
            let token = m.next_grace_token;
            let weak_self = Arc::downgrade(self);
            let sid = session_id.to_string();
            let handle = tokio::spawn(async move {
                tokio::time::sleep(MIRROR_GRACE_PERIOD).await;
                let Some(client) = weak_self.upgrade() else {
                    return;
                };
                let should_unsub = {
                    let mut m = client.mirrors.lock().unwrap_or_else(|e| e.into_inner());
                    let is_current = m
                        .grace_timers
                        .get(&sid)
                        .is_some_and(|(tok, _)| *tok == token);
                    if !is_current {
                        false
                    } else {
                        m.grace_timers.remove(&sid);
                        if !m.active_viewers.contains(&sid) && m.server_subscribed.remove(&sid) {
                            m.cache.remove(&sid);
                            true
                        } else {
                            false
                        }
                    }
                };
                if should_unsub {
                    if let Some(tx) = client.tx.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                        let _ = tx.try_send(ClientMsg::Unsubscribe { session_id: sid });
                    }
                }
            });
            m.grace_timers.insert(session_id.to_string(), (token, handle));

            // Keep inactive warm mirrors bounded per peer; evict the oldest inactive session first.
            let mut evicted = Vec::new();
            while m.grace_timers.len() > MAX_CACHED_MIRRORS {
                let oldest = m
                    .grace_timers
                    .keys()
                    .filter(|id| id.as_str() != session_id && !m.active_viewers.contains(*id))
                    .min_by_key(|id| {
                        m.cache
                            .get(*id)
                            .map(|c| c.last_touched)
                            .unwrap_or_else(Instant::now)
                    })
                    .cloned();
                let Some(victim) = oldest else {
                    break;
                };
                m.cancel_grace(&victim);
                m.server_subscribed.remove(&victim);
                m.cache.remove(&victim);
                evicted.push(victim);
            }
            evicted
        };

        if !evicted.is_empty() {
            if let Some(tx) = self.tx.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                for sid in evicted {
                    let _ = tx.try_send(ClientMsg::Unsubscribe { session_id: sid });
                }
            }
        }
    }

    pub fn set_full_control(&self, enabled: bool) {
        self.local_full_control.store(enabled, Ordering::SeqCst);
        if let Some(tx) = self.tx.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            let _ = tx.try_send(ClientMsg::FullControl { enabled });
        }
    }

    fn send_msg(&self, msg: ClientMsg) -> VeloxResult<()> {
        let tx = self
            .tx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| {
                VeloxError::InvalidInput(format!("Peer '{}' is offline", self.peer.name))
            })?;
        tx.try_send(msg).map_err(|_| {
            VeloxError::InvalidInput(format!(
                "Peer '{}' connection is congested or closed",
                self.peer.name
            ))
        })
    }

    pub fn send_terminal_input(&self, session_id: String, data_b64: String) -> VeloxResult<()> {
        self.send_msg(ClientMsg::TerminalInput {
            session_id,
            data_b64,
        })
    }

    pub fn send_task(
        &self,
        request_id: String,
        session_id: String,
        from_session: Option<String>,
        text: String,
    ) -> VeloxResult<()> {
        self.send_msg(ClientMsg::TaskRequest {
            request_id,
            session_id,
            from_session,
            text,
        })
    }

    pub async fn read_session(&self, session_id: &str, max_lines: u32) -> VeloxResult<String> {
        let request_id = Uuid::new_v4().to_string();
        let (otx, orx) = oneshot::channel();
        {
            let mut pending = self.pending_reads.lock().unwrap_or_else(|e| e.into_inner());
            pending.insert(request_id.clone(), otx);
        }

        let send_res = self.send_msg(ClientMsg::ReadRequest {
            request_id: request_id.clone(),
            session_id: session_id.to_string(),
            max_lines,
        });

        if let Err(err) = send_res {
            self.pending_reads
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&request_id);
            return Err(err);
        }

        match tokio::time::timeout(READ_TIMEOUT, orx).await {
            Ok(Ok(Ok(text))) => Ok(text),
            Ok(Ok(Err(err))) => Err(VeloxError::InvalidInput(err)),
            Ok(Err(_)) => Err(VeloxError::InvalidInput(format!(
                "Peer '{}' disconnected before answering ReadRequest",
                self.peer.name
            ))),
            Err(_) => {
                self.pending_reads
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&request_id);
                Err(VeloxError::InvalidInput(format!(
                    "Timed out reading session from peer '{}'",
                    self.peer.name
                )))
            }
        }
    }

    async fn run_loop(
        self: Arc<Self>,
        endpoint: Endpoint,
        display_name: String,
        target_override: Option<EndpointAddr>,
        mut shutdown_rx: oneshot::Receiver<()>,
    ) {
        let remote_id = match parse_peer_input(&self.peer.endpoint_id) {
            Ok((id, _)) => id,
            Err(_) => {
                if let Some(hub) = self.hub.upgrade() {
                    hub.set_peer_offline(
                        &self.peer.name,
                        Some("Missing or invalid Velox Peer ID".to_string()),
                    );
                }
                let _ = shutdown_rx.await;
                return;
            }
        };

        if remote_id == endpoint.id() {
            if let Some(hub) = self.hub.upgrade() {
                hub.set_peer_offline(
                    &self.peer.name,
                    Some("Cannot connect to this machine's own Velox ID".to_string()),
                );
            }
            let _ = shutdown_rx.await;
            return;
        }

        let mut backoff = INITIAL_BACKOFF;

        loop {
            if shutdown_rx.try_recv().is_ok() || endpoint.is_closed() {
                return;
            }

            let target = target_override
                .clone()
                .unwrap_or_else(|| EndpointAddr::new(remote_id));

            let conn = tokio::select! {
                _ = &mut shutdown_rx => return,
                res = tokio::time::timeout(CONNECT_TIMEOUT, endpoint.connect(target, TEAM_ALPN)) => {
                    match res {
                        Ok(Ok(conn)) => conn,
                        Ok(Err(err)) => {
                            if let Some(hub) = self.hub.upgrade() {
                                hub.set_peer_offline(&self.peer.name, Some(err.to_string()));
                            }
                            if !wait_backoff(&mut shutdown_rx, &mut backoff).await {
                                return;
                            }
                            continue;
                        }
                        Err(_) => {
                            if let Some(hub) = self.hub.upgrade() {
                                hub.set_peer_offline(
                                    &self.peer.name,
                                    Some("Connection timed out".to_string()),
                                );
                            }
                            if !wait_backoff(&mut shutdown_rx, &mut backoff).await {
                                return;
                            }
                            continue;
                        }
                    }
                }
            };

            let (mut send, mut recv) = tokio::select! {
                _ = &mut shutdown_rx => {
                    conn.close(VarInt::from_u32(0), b"client shutting down");
                    return;
                }
                res = tokio::time::timeout(OPEN_STREAM_TIMEOUT, conn.open_bi()) => {
                    match res {
                        Ok(Ok(streams)) => streams,
                        Ok(Err(err)) => {
                            if let Some(hub) = self.hub.upgrade() {
                                hub.set_peer_offline(
                                    &self.peer.name,
                                    Some(friendly_conn_error(&err)),
                                );
                            }
                            if !wait_backoff(&mut shutdown_rx, &mut backoff).await {
                                return;
                            }
                            continue;
                        }
                        Err(_) => {
                            conn.close(VarInt::from_u32(0), b"open stream timeout");
                            if let Some(hub) = self.hub.upgrade() {
                                hub.set_peer_offline(
                                    &self.peer.name,
                                    Some("Timed out opening P2P stream".to_string()),
                                );
                            }
                            if !wait_backoff(&mut shutdown_rx, &mut backoff).await {
                                return;
                            }
                            continue;
                        }
                    }
                }
            };

            // QUIC streams are lazy: write `ClientMsg::Hello` immediately after `open_bi()` so the
            // server's `accept_bi()` resolves without deadlock.
            let hello = ClientMsg::Hello {
                protocol: PROTOCOL_VERSION,
                peer_name: display_name.clone(),
                full_control: self.local_full_control.load(Ordering::SeqCst),
            };
            if let Err(err) = write_frame(&mut send, &hello, MAX_CLIENT_FRAME_BYTES).await {
                if let Some(hub) = self.hub.upgrade() {
                    hub.set_peer_offline(&self.peer.name, Some(friendly_frame_error(&err)));
                }
                if !wait_backoff(&mut shutdown_rx, &mut backoff).await {
                    return;
                }
                continue;
            }

            let (out_tx, mut out_rx) = mpsc::channel::<ClientMsg>(OUT_CHANNEL_CAPACITY);
            *self.tx.lock().unwrap_or_else(|e| e.into_inner()) = Some(out_tx.clone());

            let mirrors: Vec<String> = {
                let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
                m.server_subscribed = m.active_viewers.clone();
                m.active_viewers.iter().cloned().collect()
            };
            for session_id in mirrors {
                let _ = out_tx.try_send(ClientMsg::Subscribe { session_id });
            }

            // Dedicated writer + path-telemetry task keeps `read_frame` 100% cancel-safe in the
            // reader loop below.
            let (writer_cancel_tx, mut writer_cancel_rx) = watch::channel(false);
            let (writer_err_tx, mut writer_err_rx) = oneshot::channel::<String>();
            let conn_for_paths = conn.clone();
            let hub_for_paths = self.hub.clone();
            let peer_name_for_paths = self.peer.name.clone();

            let writer_task = tokio::spawn(async move {
                let mut path_tick = tokio::time::interval(PATH_POLL_INTERVAL);
                path_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                path_tick.tick().await;
                let mut writer_err_tx = Some(writer_err_tx);

                loop {
                    if *writer_cancel_rx.borrow() {
                        break;
                    }
                    tokio::select! {
                        _ = writer_cancel_rx.changed() => break,
                        _ = path_tick.tick() => {
                            if let Some(hub) = hub_for_paths.upgrade() {
                                let (kind, rtt_ms) = sample_conn_path(&conn_for_paths);
                                hub.set_peer_path(&peer_name_for_paths, kind, rtt_ms);
                            }
                        }
                        maybe_out = out_rx.recv() => {
                            let Some(msg) = maybe_out else {
                                break;
                            };
                            if let Err(err) = write_frame(&mut send, &msg, MAX_CLIENT_FRAME_BYTES).await {
                                if let Some(tx) = writer_err_tx.take() {
                                    let _ = tx.send(friendly_frame_error(&err));
                                }
                                break;
                            }
                            while let Ok(next_msg) = out_rx.try_recv() {
                                if let Err(err) = write_frame(&mut send, &next_msg, MAX_CLIENT_FRAME_BYTES).await {
                                    if let Some(tx) = writer_err_tx.take() {
                                        let _ = tx.send(friendly_frame_error(&err));
                                    }
                                    return;
                                }
                            }
                        }
                    }
                }
                let _ = send.finish();
            });

            let disconnect_reason: Option<String>;

            loop {
                let frame = tokio::select! {
                    _ = &mut shutdown_rx => {
                        let _ = writer_cancel_tx.send(true);
                        *self.tx.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        conn.close(VarInt::from_u32(0), b"client shutting down");
                        let _ = writer_task.await;
                        self.fail_all_pending_reads("Peer client shut down");
                        return;
                    }
                    res = &mut writer_err_rx => {
                        disconnect_reason = res.ok();
                        break;
                    }
                    res = read_frame::<ServerMsg>(&mut recv, MAX_SERVER_FRAME_BYTES) => res,
                };

                match frame {
                    Ok(Some(msg)) => {
                        if matches!(
                            msg,
                            ServerMsg::Hello { protocol, .. } if protocol == PROTOCOL_VERSION
                        ) {
                            backoff = INITIAL_BACKOFF;
                            if let Some(hub) = self.hub.upgrade() {
                                let (kind, rtt_ms) = sample_conn_path(&conn);
                                hub.set_peer_path(&self.peer.name, kind, rtt_ms);
                            }
                        }
                        if let Err(err) = self.handle_server_msg(msg).await {
                            disconnect_reason = Some(err);
                            break;
                        }
                    }
                    Ok(None) => {
                        disconnect_reason = Some("Connection closed by peer".to_string());
                        break;
                    }
                    Err(FrameError::Deserialize(err)) => {
                        tracing::warn!(peer = %self.peer.name, %err, "Failed to parse ServerMsg");
                    }
                    Err(err) => {
                        disconnect_reason = Some(friendly_frame_error(&err));
                        break;
                    }
                }
            }

            let _ = writer_cancel_tx.send(true);
            *self.tx.lock().unwrap_or_else(|e| e.into_inner()) = None;
            conn.close(VarInt::from_u32(0), b"disconnecting");
            let _ = writer_task.await;
            {
                let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
                m.clear_warm_state_for_disconnect();
            }
            self.fail_all_pending_reads(
                disconnect_reason
                    .as_deref()
                    .unwrap_or("Disconnected from peer"),
            );
            if let Some(hub) = self.hub.upgrade() {
                hub.set_peer_offline(&self.peer.name, disconnect_reason);
            }

            if !wait_backoff(&mut shutdown_rx, &mut backoff).await {
                return;
            }
        }
    }

    async fn handle_server_msg(&self, msg: ServerMsg) -> Result<(), String> {
        let Some(hub) = self.hub.upgrade() else {
            return Err("TeamHub dropped".to_string());
        };
        match msg {
            ServerMsg::Hello {
                protocol,
                peer_name,
                full_control,
            } => {
                if protocol != PROTOCOL_VERSION {
                    return Err(format!(
                        "Protocol mismatch: expected {PROTOCOL_VERSION}, got {protocol}"
                    ));
                }
                hub.set_peer_hello(&self.peer.name, peer_name, full_control);
            }
            ServerMsg::FullControl { enabled } => {
                hub.set_peer_remote_full_control(&self.peer.name, enabled);
            }
            ServerMsg::Sessions { sessions } => {
                hub.set_peer_sessions(&self.peer.name, sessions);
            }
            ServerMsg::Snapshot {
                session_id,
                generation,
                end_offset,
                mut data_b64,
                cols,
                rows,
            } => {
                // Client-side compaction fallback if an older peer sends a huge raw snapshot.
                let decoded = if data_b64.is_empty() {
                    Some(Vec::new())
                } else {
                    BASE64.decode(&data_b64).ok()
                };
                let cached_bytes = if let Some(raw) = decoded {
                    if raw.len() > COMPACT_SNAPSHOT_THRESHOLD_BYTES {
                        let compacted = tokio::task::spawn_blocking(move || {
                            compact_snapshot_bytes(&raw, cols, rows)
                        })
                        .await
                        .unwrap_or_default();
                        data_b64 = BASE64.encode(&compacted);
                        Some(compacted)
                    } else {
                        Some(raw)
                    }
                } else {
                    None
                };

                let should_emit = {
                    let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
                    if m.server_subscribed.contains(&session_id) {
                        if let Some(bytes) = cached_bytes {
                            let mut scrollback = RingScrollback::new(
                                MIRROR_CACHE_MAX_BYTES + MIRROR_COMPACT_GROWTH_BYTES,
                            );
                            scrollback.push(&bytes);
                            m.cache.insert(
                                session_id.clone(),
                                CachedMirror {
                                    generation,
                                    end_offset,
                                    cols,
                                    rows,
                                    scrollback,
                                    bytes_since_compact: 0,
                                    last_touched: Instant::now(),
                                },
                            );
                        }
                        m.active_viewers.contains(&session_id)
                    } else {
                        false
                    }
                };

                if should_emit {
                    hub.emit_event(
                        EVT_TEAM_PTY_SNAPSHOT,
                        &TeamPtySnapshotEvent {
                            peer: self.peer.name.clone(),
                            session_id,
                            generation,
                            end_offset,
                            data_b64,
                            cols,
                            rows,
                        },
                    );
                }
            }
            ServerMsg::Output {
                session_id,
                generation,
                end_offset,
                data_b64,
            } => {
                // Base64-decode outside `self.mirrors.lock()`.
                let decoded = if data_b64.is_empty() {
                    None
                } else {
                    BASE64.decode(&data_b64).ok()
                };

                let (should_emit, compact_job) = {
                    let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
                    let mut compact_job = None;
                    if let Some(entry) = m.cache.get_mut(&session_id) {
                        if generation >= entry.generation {
                            if generation > entry.generation {
                                entry.scrollback.clear();
                                entry.generation = generation;
                                entry.end_offset = 0;
                                entry.bytes_since_compact = 0;
                            }
                            if end_offset > entry.end_offset {
                                if let Some(ref bytes) = decoded {
                                    let start = end_offset.saturating_sub(bytes.len() as u64);
                                    let slice = if start < entry.end_offset {
                                        let skip = (entry.end_offset - start) as usize;
                                        &bytes[skip.min(bytes.len())..]
                                    } else {
                                        &bytes[..]
                                    };
                                    if !slice.is_empty() {
                                        entry.scrollback.push(slice);
                                        entry.bytes_since_compact =
                                            entry.bytes_since_compact.saturating_add(slice.len());
                                    }
                                    entry.end_offset = end_offset;
                                    entry.last_touched = Instant::now();

                                    // Compact outside the mutex only after accumulating enough
                                    // new bytes so near-128 KiB mirrors do not re-compact per chunk.
                                    if entry.scrollback.len() >= MIRROR_CACHE_MAX_BYTES
                                        && entry.bytes_since_compact >= MIRROR_COMPACT_GROWTH_BYTES
                                    {
                                        entry.bytes_since_compact = 0;
                                        compact_job = Some((
                                            entry.scrollback.snapshot(),
                                            entry.generation,
                                            entry.end_offset,
                                            entry.cols,
                                            entry.rows,
                                        ));
                                    }
                                }
                            }
                        }
                    }
                    (m.active_viewers.contains(&session_id), compact_job)
                };

                if should_emit {
                    hub.emit_event(
                        EVT_TEAM_PTY_OUTPUT,
                        &TeamPtyOutputEvent {
                            peer: self.peer.name.clone(),
                            session_id: session_id.clone(),
                            generation,
                            end_offset,
                            data_b64,
                        },
                    );
                }

                if let Some((raw, snap_gen, snap_offset, cols, rows)) = compact_job {
                    if let Ok(compacted) =
                        tokio::task::spawn_blocking(move || compact_snapshot_bytes(&raw, cols, rows))
                            .await
                    {
                        let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(entry) = m.cache.get_mut(&session_id) {
                            if entry.generation == snap_gen && entry.end_offset == snap_offset {
                                entry.scrollback.clear();
                                entry.scrollback.push(&compacted);
                            }
                        }
                    }
                }
            }
            ServerMsg::Resize {
                session_id,
                cols,
                rows,
            } => {
                let should_emit = {
                    let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(entry) = m.cache.get_mut(&session_id) {
                        entry.cols = cols;
                        entry.rows = rows;
                        entry.last_touched = Instant::now();
                    }
                    m.active_viewers.contains(&session_id)
                };
                if should_emit {
                    hub.emit_event(
                        EVT_TEAM_PTY_RESIZE,
                        &TeamPtyResizeEvent {
                            peer: self.peer.name.clone(),
                            session_id,
                            cols,
                            rows,
                        },
                    );
                }
            }
            ServerMsg::SessionGone { session_id } => {
                {
                    let mut m = self.mirrors.lock().unwrap_or_else(|e| e.into_inner());
                    m.active_viewers.remove(&session_id);
                    m.server_subscribed.remove(&session_id);
                    m.cache.remove(&session_id);
                    m.cancel_grace(&session_id);
                }
                hub.emit_event(
                    EVT_TEAM_SESSION_GONE,
                    &TeamSessionGoneEvent {
                        peer: self.peer.name.clone(),
                        session_id,
                    },
                );
            }
            ServerMsg::TaskUpdate {
                request_id,
                state,
                message,
            } => {
                hub.handle_remote_task_update(&self.peer.name, request_id, state, message);
            }
            ServerMsg::ReadResult {
                request_id,
                text,
                error,
            } => {
                if let Some(tx) = self
                    .pending_reads
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&request_id)
                {
                    let result = match (text, error) {
                        (Some(t), _) => Ok(t),
                        (None, Some(e)) => Err(e),
                        (None, None) => Err("Empty ReadResult from peer".to_string()),
                    };
                    let _ = tx.send(result);
                }
            }
            ServerMsg::Error { message } => {
                tracing::warn!(peer = %self.peer.name, %message, "Peer reported error");
                hub.set_peer_error(&self.peer.name, message);
            }
        }
        Ok(())
    }

    fn fail_all_pending_reads(&self, reason: &str) {
        let drained: Vec<_> = self
            .pending_reads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain()
            .collect();
        for (_, tx) in drained {
            let _ = tx.send(Err(reason.to_string()));
        }
    }
}

async fn wait_backoff(shutdown_rx: &mut oneshot::Receiver<()>, backoff: &mut Duration) -> bool {
    tokio::select! {
        _ = shutdown_rx => false,
        _ = tokio::time::sleep(*backoff) => {
            *backoff = (*backoff * 2).min(MAX_BACKOFF);
            true
        }
    }
}

/// Buckets raw RTT to 10 ms increments (with stable low-latency floors) so minor 1–3 ms network
/// jitter does not trigger unnecessary `team-updated` IPC events or React re-renders.
pub(crate) fn bucket_rtt_ms(rtt: Duration) -> u32 {
    let raw = rtt.as_millis().min(u32::MAX as u128) as u32;
    if raw <= 2 {
        1
    } else if raw < 10 {
        5
    } else {
        ((raw.saturating_add(5)) / 10) * 10
    }
}

fn sample_conn_path(conn: &Connection) -> (Option<PeerConnectionKind>, Option<u32>) {
    let paths = conn.paths();
    let mut selected: Option<(PeerConnectionKind, u32)> = None;
    let mut best_ip: Option<u32> = None;
    let mut best_relay: Option<u32> = None;

    for path in paths.iter() {
        let rtt_ms = bucket_rtt_ms(path.rtt());
        let kind = if path.is_ip() {
            best_ip = Some(best_ip.map_or(rtt_ms, |prev| prev.min(rtt_ms)));
            Some(PeerConnectionKind::Direct)
        } else if path.is_relay() {
            best_relay = Some(best_relay.map_or(rtt_ms, |prev| prev.min(rtt_ms)));
            Some(PeerConnectionKind::Relay)
        } else {
            None
        };
        if path.is_selected() {
            if let Some(k) = kind {
                selected = Some((k, rtt_ms));
            }
        }
    }

    if let Some((kind, rtt)) = selected {
        return (Some(kind), Some(rtt));
    }
    if let Some(rtt) = best_ip {
        return (Some(PeerConnectionKind::Direct), Some(rtt));
    }
    if let Some(rtt) = best_relay {
        return (Some(PeerConnectionKind::Relay), Some(rtt));
    }
    (None, None)
}

fn friendly_conn_error(err: &ConnectionError) -> String {
    if let ConnectionError::ApplicationClosed(close) = err {
        let code = close.error_code.into_inner();
        if code == u64::from(CLOSE_CODE_UNAUTHORIZED) {
            return "Not authorized by peer (add this PC's Velox ID on their side)".to_string();
        }
        if code == u64::from(CLOSE_CODE_REVOKED) {
            return "Removed from peer's allowlist".to_string();
        }
    }
    err.to_string()
}

fn friendly_frame_error(err: &FrameError) -> String {
    match err {
        FrameError::Read(ReadExactError::ReadError(ReadError::ConnectionLost(conn_err)))
        | FrameError::Write(WriteError::ConnectionLost(conn_err)) => friendly_conn_error(conn_err),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::bucket_rtt_ms;
    use std::time::Duration;

    #[test]
    fn rtt_bucketing_absorbs_small_jitter() {
        assert_eq!(bucket_rtt_ms(Duration::from_millis(0)), 1);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(1)), 1);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(2)), 1);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(3)), 5);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(9)), 5);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(10)), 10);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(14)), 10);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(15)), 20);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(24)), 20);
        assert_eq!(bucket_rtt_ms(Duration::from_millis(128)), 130);
    }
}
