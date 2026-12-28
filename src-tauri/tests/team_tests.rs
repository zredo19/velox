use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use iroh::address_lookup::memory::MemoryLookup;
use iroh::endpoint::{presets, Connection, ConnectionError, RecvStream, SendStream, VarInt};
use iroh::{Endpoint, EndpointAddr, RelayMode, SecretKey};
use serde_json::Value;
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;
use velox_lib::domain::agent::AgentKind;
use velox_lib::domain::config::{PeerConfig, TeamConfig};
use velox_lib::domain::error::{VeloxError, VeloxResult};
use velox_lib::domain::session::{SessionRecord, SessionStatus};
use velox_lib::pty::manager::StreamPos;
use velox_lib::pty::scrollback::RingScrollback;
use velox_lib::session::manager::SessionTap;
use velox_lib::team::api::{
    LocalMessageStatus, PeerConnectionKind, SendLocalMessageRequest, SendTaskRequest,
    SessionTarget, TaskDirection, TeamApi, TeamPtyOutputEvent, TeamPtySnapshotEvent,
    TeamSessionGoneEvent, EVT_TEAM_LOCAL_MESSAGE, EVT_TEAM_PTY_OUTPUT, EVT_TEAM_PTY_SNAPSHOT,
    EVT_TEAM_SESSION_GONE,
};
use velox_lib::team::delivery::build_task_input;
use velox_lib::team::framing::{read_frame, write_frame};
use velox_lib::team::hub::{EventSink, LocalSessions, TeamHub};
use velox_lib::team::protocol::{
    ClientMsg, ServerMsg, TaskState, MAX_CLIENT_FRAME_BYTES, MAX_SERVER_FRAME_BYTES,
    MAX_TASK_TEXT_BYTES, PROTOCOL_VERSION, TEAM_ALPN,
};
use velox_lib::team::server::{CLOSE_CODE_REVOKED, CLOSE_CODE_UNAUTHORIZED};

struct FakeLocalSessions {
    sessions: Mutex<Vec<SessionRecord>>,
    scrollbacks: Mutex<HashMap<String, RingScrollback>>,
    sizes: Mutex<HashMap<String, (u16, u16)>>,
    written: Mutex<HashMap<String, Vec<Vec<u8>>>>,
    woken: Mutex<Vec<String>>,
}

impl FakeLocalSessions {
    fn new(initial: Vec<SessionRecord>) -> Self {
        let mut sizes = HashMap::new();
        let mut scrollbacks = HashMap::new();
        for s in &initial {
            sizes.insert(s.id.clone(), (100, 30));
            scrollbacks.insert(s.id.clone(), RingScrollback::new(256 * 1024));
        }
        Self {
            sessions: Mutex::new(initial),
            scrollbacks: Mutex::new(scrollbacks),
            sizes: Mutex::new(sizes),
            written: Mutex::new(HashMap::new()),
            woken: Mutex::new(Vec::new()),
        }
    }

    fn set_status(&self, session_id: &str, status: SessionStatus) {
        let mut guard = self.sessions.lock().unwrap();
        if let Some(s) = guard.iter_mut().find(|s| s.id == session_id) {
            s.status = status;
        }
    }

    fn clear_scrollback(&self, session_id: &str) {
        self.scrollbacks
            .lock()
            .unwrap()
            .insert(session_id.to_string(), RingScrollback::new(256 * 1024));
    }

    fn push_output(&self, hub: &TeamHub, session_id: &str, data: &[u8]) -> StreamPos {
        let end_offset = {
            let mut map = self.scrollbacks.lock().unwrap();
            let sb = map
                .entry(session_id.to_string())
                .or_insert_with(|| RingScrollback::new(256 * 1024));
            sb.push(data);
            sb.total()
        };
        let pos = StreamPos {
            generation: 1,
            end_offset,
        };
        hub.on_output(session_id, data, pos);
        pos
    }

    fn set_shared(&self, session_id: &str, shared: bool) {
        let mut guard = self.sessions.lock().unwrap();
        if let Some(s) = guard.iter_mut().find(|s| s.id == session_id) {
            s.shared = shared;
        }
    }

    fn written_bytes(&self, session_id: &str) -> Vec<u8> {
        self.written
            .lock()
            .unwrap()
            .get(session_id)
            .map(|chunks| chunks.concat())
            .unwrap_or_default()
    }
}

impl LocalSessions for FakeLocalSessions {
    fn list_sessions(&self) -> Vec<SessionRecord> {
        self.sessions.lock().unwrap().clone()
    }

    fn pty_size(&self, session_id: &str) -> Option<(u16, u16)> {
        self.sizes.lock().unwrap().get(session_id).copied()
    }

    fn get_scrollback_with_pos(&self, session_id: &str) -> (Vec<u8>, StreamPos) {
        let map = self.scrollbacks.lock().unwrap();
        match map.get(session_id) {
            Some(sb) => (
                sb.snapshot(),
                StreamPos {
                    generation: 1,
                    end_offset: sb.total(),
                },
            ),
            None => (
                Vec::new(),
                StreamPos {
                    generation: 0,
                    end_offset: 0,
                },
            ),
        }
    }

    fn write_pty_bytes(&self, session_id: &str, data: &[u8]) -> VeloxResult<()> {
        self.written
            .lock()
            .unwrap()
            .entry(session_id.to_string())
            .or_default()
            .push(data.to_vec());
        Ok(())
    }

    fn is_pty_alive(&self, session_id: &str) -> bool {
        self.sessions.lock().unwrap().iter().any(|s| {
            s.id == session_id && !matches!(s.status, SessionStatus::Sleeping | SessionStatus::Exited)
        })
    }

    fn wake_session(
        &self,
        session_id: &str,
        _cols: u16,
        _rows: u16,
    ) -> VeloxResult<SessionRecord> {
        self.woken.lock().unwrap().push(session_id.to_string());
        let mut guard = self.sessions.lock().unwrap();
        let s = guard
            .iter_mut()
            .find(|s| s.id == session_id)
            .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
        s.status = SessionStatus::Running;
        Ok(s.clone())
    }
}

struct FakeEventSink {
    events: Mutex<Vec<(String, Value)>>,
    notify: Notify,
}

impl FakeEventSink {
    fn new() -> Self {
        Self {
            events: Mutex::new(Vec::new()),
            notify: Notify::new(),
        }
    }

    async fn wait_for<F>(&self, timeout: Duration, mut predicate: F) -> Option<Value>
    where
        F: FnMut(&str, &Value) -> bool,
    {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            {
                let guard = self.events.lock().unwrap();
                for (name, val) in guard.iter() {
                    if predicate(name, val) {
                        return Some(val.clone());
                    }
                }
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                return None;
            }
            let _ = tokio::time::timeout(deadline - now, self.notify.notified()).await;
        }
    }
}

impl EventSink for FakeEventSink {
    fn emit_json(&self, event: &str, payload: Value) {
        self.events
            .lock()
            .unwrap()
            .push((event.to_string(), payload));
        self.notify.notify_waiters();
    }
}

fn make_session(id: &str, title: &str, shared: bool, status: SessionStatus) -> SessionRecord {
    SessionRecord {
        id: id.to_string(),
        title: title.to_string(),
        agent_kind: AgentKind::Claude,
        active_agent: Some(AgentKind::Claude),
        preset_id: "claude".to_string(),
        profile: None,
        cwd: r"D:\Workspace\velox".to_string(),
        status,
        agent_session_id: None,
        previous_agent_session_ids: Vec::new(),
        wake_as_shell: false,
        pid: Some(1234),
        memory_mb: 120.0,
        created_at: "2026-11-26T00:00:00Z".to_string(),
        last_active_at: "2026-11-26T00:00:00Z".to_string(),
        exit_code: None,
        shared,
        keep_awake: false,
        worktree: None,
        spawned_by: None,
        relayed_to: None,
        relayed_from: Vec::new(),
        launch_options: None,
    }
}

fn team_config(name: &str, peers: Vec<PeerConfig>) -> TeamConfig {
    TeamConfig {
        enabled: true,
        display_name: name.to_string(),
        auto_approve_local: false,
        relay_url: String::new(),
        peers,
    }
}

fn peer_entry(name: &str, key: &SecretKey, full_control: bool) -> PeerConfig {
    PeerConfig {
        name: name.to_string(),
        endpoint_id: key.public().to_string(),
        full_control,
    }
}

async fn wait_for_endpoint_addr(hub: &TeamHub) -> EndpointAddr {
    for _ in 0..150 {
        if let Some(addr) = hub.endpoint_addr() {
            return addr;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!(
        "iroh endpoint did not bind in time; snapshot={:?}",
        hub.snapshot()
    );
}

struct RawIrohPeer {
    endpoint: Endpoint,
    conn: Connection,
    send: SendStream,
    recv: RecvStream,
}

impl RawIrohPeer {
    async fn dial(target_addr: EndpointAddr, secret_key: SecretKey, hello: ClientMsg) -> Self {
        let endpoint = Endpoint::builder(presets::Minimal)
            .secret_key(secret_key)
            .relay_mode(RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr((Ipv4Addr::LOCALHOST, 0))
            .unwrap()
            .bind()
            .await
            .expect("bind raw test endpoint");
        let conn = endpoint
            .connect(target_addr, TEAM_ALPN)
            .await
            .expect("connect to server endpoint");
        let (mut send, recv) = conn.open_bi().await.expect("open_bi");
        // QUIC streams are lazy: write ClientMsg::Hello immediately so server accept_bi resolves.
        write_frame(&mut send, &hello, MAX_CLIENT_FRAME_BYTES)
            .await
            .expect("write initial Hello");
        Self {
            endpoint,
            conn,
            send,
            recv,
        }
    }

    async fn send(&mut self, msg: &ClientMsg) {
        write_frame(&mut self.send, msg, MAX_CLIENT_FRAME_BYTES)
            .await
            .expect("write ClientMsg");
    }

    async fn recv(&mut self) -> ServerMsg {
        tokio::time::timeout(
            Duration::from_secs(5),
            read_frame::<ServerMsg>(&mut self.recv, MAX_SERVER_FRAME_BYTES),
        )
        .await
        .expect("timed out waiting for ServerMsg")
        .expect("frame read ok")
        .expect("unexpected EOF waiting for ServerMsg")
    }

    async fn close(self) {
        self.conn.close(VarInt::from_u32(0), b"test complete");
        self.endpoint.close().await;
    }
}

#[tokio::test]
async fn test_1_unauthorized_endpoint_id_rejected_immediately_no_hello() {
    let srv_key = SecretKey::generate();
    let allowed_key = SecretKey::generate();
    let rogue_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let sessions = Arc::new(FakeLocalSessions::new(vec![make_session(
        "s1",
        "Shared",
        true,
        SessionStatus::Running,
    )]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_for_local_test(
        sessions,
        Some(sink),
        team_config("ServerA", vec![peer_entry("Allowed", &allowed_key, false)]),
        srv_key,
        lookup,
    );
    hub.start_headless();
    let addr = wait_for_endpoint_addr(&hub).await;

    // Rogue EndpointId (not in server allowlist) connects and must be closed with code 401
    // before receiving Hello or Sessions.
    let rogue_ep = Endpoint::builder(presets::Minimal)
        .secret_key(rogue_key)
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .bind()
        .await
        .unwrap();

    if let Ok(conn) = rogue_ep.connect(addr, TEAM_ALPN).await {
        if let Ok((mut send, mut recv)) = conn.open_bi().await {
            let _ = write_frame(
                &mut send,
                &ClientMsg::Hello {
                    protocol: PROTOCOL_VERSION,
                    peer_name: "Allowed".to_string(),
                    full_control: true,
                },
                MAX_CLIENT_FRAME_BYTES,
            )
            .await;
            let read_res = tokio::time::timeout(
                Duration::from_secs(3),
                read_frame::<ServerMsg>(&mut recv, MAX_SERVER_FRAME_BYTES),
            )
            .await
            .expect("server must close unauthorized connection promptly");
            assert!(
                !matches!(read_res, Ok(Some(_))),
                "unauthorized peer must NEVER receive any ServerMsg, got {read_res:?}"
            );
        }
        let close_err = tokio::time::timeout(Duration::from_secs(3), conn.closed())
            .await
            .expect("connection must close promptly");
        match close_err {
            ConnectionError::ApplicationClosed(app_close) => {
                assert_eq!(
                    app_close.error_code.into_inner(),
                    u64::from(CLOSE_CODE_UNAUTHORIZED)
                );
            }
            other => panic!("expected ApplicationClosed(401), got {other:?}"),
        }
    }

    assert!(hub.snapshot().watchers.is_empty());
    rogue_ep.close().await;
    hub.shutdown().await;
}

#[tokio::test]
async fn test_2_allowlisted_peer_receives_hello_and_only_shared_sessions() {
    let srv_key = SecretKey::generate();
    let cli_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let sessions = Arc::new(FakeLocalSessions::new(vec![
        make_session("s1", "Public One", true, SessionStatus::Running),
        make_session("s2", "Private Two", false, SessionStatus::Running),
        make_session("s3", "Asleep Shared", true, SessionStatus::Sleeping),
    ]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_for_local_test(
        sessions,
        Some(sink),
        team_config("Rodolfo", vec![peer_entry("Benjamin", &cli_key, false)]),
        srv_key,
        lookup,
    );
    hub.start_headless();
    let addr = wait_for_endpoint_addr(&hub).await;

    let mut raw = RawIrohPeer::dial(
        addr,
        cli_key,
        ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Benjamin".to_string(),
            full_control: false,
        },
    )
    .await;

    match raw.recv().await {
        ServerMsg::Hello {
            protocol,
            peer_name,
            full_control,
        } => {
            assert_eq!(protocol, PROTOCOL_VERSION);
            assert_eq!(peer_name, "Rodolfo");
            assert!(!full_control);
        }
        other => panic!("expected Hello, got {other:?}"),
    }

    assert_eq!(raw.recv().await, ServerMsg::FullControl { enabled: false });

    match raw.recv().await {
        ServerMsg::Sessions { sessions } => {
            assert_eq!(sessions.len(), 1);
            assert_eq!(sessions[0].id, "s1");
            assert_eq!(sessions[0].title, "Public One");
            assert_eq!(sessions[0].folder, "velox");
        }
        other => panic!("expected Sessions, got {other:?}"),
    }

    raw.close().await;
    hub.shutdown().await;
}

#[tokio::test]
async fn test_3_subscribe_sends_snapshot_then_live_output_and_blocks_unshared() {
    let srv_key = SecretKey::generate();
    let cli_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let sessions = Arc::new(FakeLocalSessions::new(vec![
        make_session("s1", "Shared", true, SessionStatus::Running),
        make_session("s2", "Private", false, SessionStatus::Running),
    ]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_for_local_test(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        Some(sink),
        team_config("Rodolfo", vec![peer_entry("Benjamin", &cli_key, false)]),
        srv_key,
        lookup,
    );
    hub.start_headless();
    let addr = wait_for_endpoint_addr(&hub).await;

    sessions.push_output(&hub, "s1", b"initial scrollback\r\n");

    let mut raw = RawIrohPeer::dial(
        addr,
        cli_key,
        ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Benjamin".to_string(),
            full_control: false,
        },
    )
    .await;
    let _hello = raw.recv().await;
    let _fc = raw.recv().await;
    let _sessions = raw.recv().await;

    // Subscribe to unshared session -> SessionGone, no Snapshot/Output
    raw.send(&ClientMsg::Subscribe {
        session_id: "s2".to_string(),
    })
    .await;
    match raw.recv().await {
        ServerMsg::SessionGone { session_id } => assert_eq!(session_id, "s2"),
        other => panic!("expected SessionGone for private session, got {other:?}"),
    }
    sessions.push_output(&hub, "s2", b"secret bytes");

    // Subscribe to shared session -> Snapshot then live Output
    raw.send(&ClientMsg::Subscribe {
        session_id: "s1".to_string(),
    })
    .await;
    match raw.recv().await {
        ServerMsg::Snapshot {
            session_id,
            data_b64,
            cols,
            rows,
            ..
        } => {
            assert_eq!(session_id, "s1");
            assert_eq!(cols, 100);
            assert_eq!(rows, 30);
            let decoded = BASE64.decode(data_b64).unwrap();
            assert_eq!(decoded, b"initial scrollback\r\n");
        }
        other => panic!("expected Snapshot, got {other:?}"),
    }

    sessions.push_output(&hub, "s1", b"live-chunk-2");
    match raw.recv().await {
        ServerMsg::Output {
            session_id,
            data_b64,
            ..
        } => {
            assert_eq!(session_id, "s1");
            let decoded = BASE64.decode(data_b64).unwrap();
            assert_eq!(decoded, b"live-chunk-2");
        }
        other => panic!("expected Output, got {other:?}"),
    }

    raw.close().await;
    hub.shutdown().await;
}

#[tokio::test]
async fn test_4_task_request_pending_accept_delivers_bytes_and_updates() {
    let srv_key = SecretKey::generate();
    let cli_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let sessions = Arc::new(FakeLocalSessions::new(vec![make_session(
        "s1",
        "Shared Claude",
        true,
        SessionStatus::Running,
    )]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_for_local_test(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        Some(sink),
        team_config("Rodolfo", vec![peer_entry("Benjamin", &cli_key, false)]),
        srv_key,
        lookup,
    );
    hub.start_headless();
    let addr = wait_for_endpoint_addr(&hub).await;

    let mut raw = RawIrohPeer::dial(
        addr,
        cli_key,
        ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Benjamin".to_string(),
            full_control: false,
        },
    )
    .await;
    let _hello = raw.recv().await;
    assert_eq!(raw.recv().await, ServerMsg::FullControl { enabled: false });
    let _sessions = raw.recv().await;

    raw.send(&ClientMsg::TaskRequest {
        request_id: "req-42".to_string(),
        session_id: "s1".to_string(),
        from_session: Some("Ben Agent".to_string()),
        text: "run cargo test".to_string(),
    })
    .await;

    // Wait for Pending ticket on the server hub
    let mut found_pending = false;
    for _ in 0..50 {
        if let Some(ticket) = hub.task_status("req-42") {
            assert_eq!(ticket.state, TaskState::Pending);
            assert_eq!(ticket.direction, TaskDirection::Incoming);
            assert_eq!(ticket.from_name, "Benjamin");
            assert_eq!(ticket.from_session.as_deref(), Some("Ben Agent"));
            found_pending = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(found_pending, "Pending ticket was not created");

    // Accept the task
    let final_ticket = hub.respond_task("req-42", true).await.expect("accept task");
    assert_eq!(final_ticket.state, TaskState::Delivered);

    let expected_bytes: Vec<u8> = build_task_input(AgentKind::Claude, "run cargo test")
        .into_iter()
        .flatten()
        .collect();
    assert_eq!(sessions.written_bytes("s1"), expected_bytes);

    // Client must receive Accepted then Delivered TaskUpdate frames
    let mut seen_states = Vec::new();
    for _ in 0..2 {
        match raw.recv().await {
            ServerMsg::TaskUpdate {
                request_id, state, ..
            } => {
                assert_eq!(request_id, "req-42");
                seen_states.push(state);
            }
            other => panic!("expected TaskUpdate, got {other:?}"),
        }
    }
    assert_eq!(seen_states, vec![TaskState::Accepted, TaskState::Delivered]);

    raw.close().await;
    hub.shutdown().await;
}

#[tokio::test]
async fn test_5_read_request_returns_rendered_ansi_stripped_text() {
    let srv_key = SecretKey::generate();
    let cli_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let sessions = Arc::new(FakeLocalSessions::new(vec![
        make_session("s1", "Shared", true, SessionStatus::Running),
        make_session("s2", "Private", false, SessionStatus::Running),
    ]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_for_local_test(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        Some(sink),
        team_config("Rodolfo", vec![peer_entry("Benjamin", &cli_key, false)]),
        srv_key,
        lookup,
    );
    hub.start_headless();
    let addr = wait_for_endpoint_addr(&hub).await;

    sessions.push_output(
        &hub,
        "s1",
        b"\x1b[32mline one\x1b[0m\r\n\x1b[1mline two\x1b[0m\r\nline three\r\n",
    );

    let mut raw = RawIrohPeer::dial(
        addr,
        cli_key,
        ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Benjamin".to_string(),
            full_control: false,
        },
    )
    .await;
    let _hello = raw.recv().await;
    let _fc = raw.recv().await;
    let _sessions = raw.recv().await;

    raw.send(&ClientMsg::ReadRequest {
        request_id: "read-1".to_string(),
        session_id: "s1".to_string(),
        max_lines: 2,
    })
    .await;

    match raw.recv().await {
        ServerMsg::ReadResult {
            request_id,
            text,
            error,
        } => {
            assert_eq!(request_id, "read-1");
            assert_eq!(error, None);
            assert_eq!(text.as_deref(), Some("line two\nline three"));
        }
        other => panic!("expected ReadResult, got {other:?}"),
    }

    // Private session read must fail
    raw.send(&ClientMsg::ReadRequest {
        request_id: "read-priv".to_string(),
        session_id: "s2".to_string(),
        max_lines: 10,
    })
    .await;
    match raw.recv().await {
        ServerMsg::ReadResult {
            request_id,
            text,
            error,
        } => {
            assert_eq!(request_id, "read-priv");
            assert_eq!(text, None);
            assert!(error.is_some());
        }
        other => panic!("expected ReadResult error, got {other:?}"),
    }

    raw.close().await;
    hub.shutdown().await;
}

#[tokio::test]
async fn test_6_client_reconnects_after_server_restart_and_resubscribes() {
    let srv_key = SecretKey::generate();
    let cli_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let srv_sessions = Arc::new(FakeLocalSessions::new(vec![make_session(
        "s1",
        "Shared",
        true,
        SessionStatus::Running,
    )]));
    let srv_sink = Arc::new(FakeEventSink::new());
    let srv_hub = TeamHub::new_for_local_test(
        Arc::clone(&srv_sessions) as Arc<dyn LocalSessions>,
        Some(srv_sink),
        team_config("Benjamin", vec![peer_entry("Rodolfo", &cli_key, false)]),
        srv_key.clone(),
        lookup.clone(),
    );
    srv_hub.start_headless();
    let _ = wait_for_endpoint_addr(&srv_hub).await;

    srv_sessions.push_output(&srv_hub, "s1", b"before-restart\r\n");

    let cli_sessions = Arc::new(FakeLocalSessions::new(vec![]));
    let cli_sink = Arc::new(FakeEventSink::new());
    let cli_hub = TeamHub::new_for_local_test(
        cli_sessions,
        Some(cli_sink.clone()),
        team_config("Rodolfo", vec![peer_entry("Benjamin", &srv_key, false)]),
        cli_key.clone(),
        lookup.clone(),
    );
    cli_hub.start_headless();

    // Wait until client sees Benjamin online with session s1 and live Direct path telemetry
    let mut connected = false;
    for _ in 0..120 {
        let snap = cli_hub.snapshot();
        if snap.peers.first().is_some_and(|p| p.online && p.sessions.len() == 1) {
            assert_eq!(snap.peers[0].connection_kind, Some(PeerConnectionKind::Direct));
            assert!(snap.peers[0].rtt_ms.is_some());
            connected = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(connected, "client did not connect initially");

    // Subscribe via client hub -> receives initial Snapshot
    cli_hub.subscribe("Benjamin", "s1").await.unwrap();
    let snap_val = cli_sink
        .wait_for(Duration::from_secs(3), |evt, _| evt == EVT_TEAM_PTY_SNAPSHOT)
        .await
        .expect("initial snapshot event");
    let snap_ev: TeamPtySnapshotEvent = serde_json::from_value(snap_val).unwrap();
    assert_eq!(
        BASE64.decode(snap_ev.data_b64).unwrap(),
        b"before-restart\r\n"
    );

    // Shutdown server and wait for client to go offline
    srv_hub.shutdown().await;
    let mut went_offline = false;
    for _ in 0..120 {
        if !cli_hub.snapshot().peers[0].online {
            went_offline = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(went_offline, "client did not mark peer offline");

    // Restart server with the SAME SecretKey (new ephemeral UDP port published into MemoryLookup)
    let srv_sessions_2 = Arc::new(FakeLocalSessions::new(vec![make_session(
        "s1",
        "Shared",
        true,
        SessionStatus::Running,
    )]));
    let srv_sink_2 = Arc::new(FakeEventSink::new());
    let srv_hub_2 = TeamHub::new_for_local_test(
        Arc::clone(&srv_sessions_2) as Arc<dyn LocalSessions>,
        Some(srv_sink_2),
        team_config("Benjamin", vec![peer_entry("Rodolfo", &cli_key, false)]),
        srv_key,
        lookup,
    );
    srv_hub_2.start_headless();
    let _ = wait_for_endpoint_addr(&srv_hub_2).await;
    srv_sessions_2.push_output(&srv_hub_2, "s1", b"after-restart\r\n");

    // Client reconnects (2s initial backoff) and re-subscribes automatically
    let mut reconnected = false;
    for _ in 0..160 {
        let snap = cli_hub.snapshot();
        if snap.peers[0].online && snap.peers[0].sessions.len() == 1 {
            reconnected = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(reconnected, "client did not reconnect after server restart");

    let snap_val_2 = cli_sink
        .wait_for(Duration::from_secs(4), |evt, val| {
            if evt != EVT_TEAM_PTY_SNAPSHOT {
                return false;
            }
            serde_json::from_value::<TeamPtySnapshotEvent>(val.clone())
                .ok()
                .and_then(|e| BASE64.decode(e.data_b64).ok())
                .is_some_and(|b| b == b"after-restart\r\n")
        })
        .await
        .expect("reconnected client should receive fresh Snapshot on active mirror");
    let snap_ev_2: TeamPtySnapshotEvent = serde_json::from_value(snap_val_2).unwrap();
    assert_eq!(snap_ev_2.peer, "Benjamin");

    // Live output after reconnect also arrives
    srv_sessions_2.push_output(&srv_hub_2, "s1", b"live-after-reconnect");
    let out_val = cli_sink
        .wait_for(Duration::from_secs(3), |evt, val| {
            if evt != EVT_TEAM_PTY_OUTPUT {
                return false;
            }
            serde_json::from_value::<TeamPtyOutputEvent>(val.clone())
                .ok()
                .and_then(|e| BASE64.decode(e.data_b64).ok())
                .is_some_and(|b| b == b"live-after-reconnect")
        })
        .await
        .expect("live output after reconnect");
    let out_ev: TeamPtyOutputEvent = serde_json::from_value(out_val).unwrap();
    assert_eq!(out_ev.session_id, "s1");

    // Test read_session end-to-end across client -> server
    let read_back = cli_hub
        .read_session(
            SessionTarget {
                peer: Some("Benjamin".to_string()),
                session_id: "s1".to_string(),
            },
            10,
        )
        .await
        .expect("remote read_session");
    assert!(read_back.contains("after-restart"));

    // Unsharing emits SessionGone
    srv_sessions_2.set_shared("s1", false);
    srv_hub_2.sync_local_sessions_now();
    let gone_val = cli_sink
        .wait_for(Duration::from_secs(3), |evt, _| evt == EVT_TEAM_SESSION_GONE)
        .await
        .expect("session gone event when unshared");
    let gone_ev: TeamSessionGoneEvent = serde_json::from_value(gone_val).unwrap();
    assert_eq!(gone_ev.session_id, "s1");

    cli_hub.shutdown().await;
    srv_hub_2.shutdown().await;
}

#[tokio::test]
async fn test_hot_peer_revocation_closes_active_inbound_connection_and_local_auto_approve() {
    let srv_key = SecretKey::generate();
    let cli_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let sessions = Arc::new(FakeLocalSessions::new(vec![make_session(
        "s1",
        "Local",
        false,
        SessionStatus::Running,
    )]));
    let sink = Arc::new(FakeEventSink::new());
    let mut cfg = team_config("Rodolfo", vec![peer_entry("Benjamin", &cli_key, false)]);
    cfg.auto_approve_local = true;

    let hub = TeamHub::new_for_local_test(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        Some(sink),
        cfg.clone(),
        srv_key,
        lookup,
    );
    hub.start_headless();
    let addr = wait_for_endpoint_addr(&hub).await;

    // Connect as allowlisted peer
    let mut raw = RawIrohPeer::dial(
        addr,
        cli_key,
        ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Benjamin".to_string(),
            full_control: false,
        },
    )
    .await;
    let _hello = raw.recv().await;
    let _fc = raw.recv().await;
    let _sessions = raw.recv().await;

    // Wait for watcher registration
    let mut saw_watcher = false;
    for _ in 0..50 {
        if hub.snapshot().watchers.iter().any(|w| w == "Benjamin") {
            saw_watcher = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(saw_watcher, "watcher should be registered before revocation");

    // Hot-remove peer via apply_config -> active QUIC connection must be revoked immediately
    cfg.peers.clear();
    hub.apply_config(cfg).await;

    let closed_err = tokio::time::timeout(Duration::from_secs(3), raw.conn.closed())
        .await
        .expect("revoked peer connection must close promptly");
    match closed_err {
        ConnectionError::ApplicationClosed(app_close) => {
            assert_eq!(
                app_close.error_code.into_inner(),
                u64::from(CLOSE_CODE_REVOKED)
            );
        }
        other => panic!("expected ApplicationClosed(403), got {other:?}"),
    }

    let mut watcher_cleared = false;
    for _ in 0..50 {
        if hub.snapshot().watchers.is_empty() {
            watcher_cleared = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(watcher_cleared, "revoked peer should be removed from watchers");

    // Local send_task with autoApproveLocal = true delivers immediately without needing shared=true
    let ticket = hub
        .send_task(SendTaskRequest {
            peer: None,
            session_id: "s1".to_string(),
            text: "local hello".to_string(),
            from_session: Some("Other".to_string()),
        })
        .await
        .expect("local task");
    assert_eq!(ticket.state, TaskState::Delivered);
    assert!(!sessions.written_bytes("s1").is_empty());

    raw.endpoint.close().await;
    hub.shutdown().await;
}

#[tokio::test]
async fn test_task_reject_and_rate_limit_20_per_min() {
    let srv_key = SecretKey::generate();
    let cli_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let sessions = Arc::new(FakeLocalSessions::new(vec![make_session(
        "s1",
        "Shared",
        true,
        SessionStatus::Running,
    )]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_for_local_test(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        Some(sink),
        team_config("Rodolfo", vec![peer_entry("Benjamin", &cli_key, false)]),
        srv_key,
        lookup,
    );
    hub.start_headless();
    let addr = wait_for_endpoint_addr(&hub).await;

    let mut raw = RawIrohPeer::dial(
        addr,
        cli_key,
        ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Benjamin".to_string(),
            full_control: false,
        },
    )
    .await;
    let _hello = raw.recv().await;
    let _fc = raw.recv().await;
    let _sessions = raw.recv().await;

    // Send 20 tasks (all succeed into Pending)
    for i in 0..20 {
        raw.send(&ClientMsg::TaskRequest {
            request_id: format!("r-{i}"),
            session_id: "s1".to_string(),
            from_session: None,
            text: format!("task {i}"),
        })
        .await;
    }

    // 21st task within 60 s must fail with rate limit
    raw.send(&ClientMsg::TaskRequest {
        request_id: "r-over".to_string(),
        session_id: "s1".to_string(),
        from_session: None,
        text: "too many".to_string(),
    })
    .await;

    match raw.recv().await {
        ServerMsg::TaskUpdate {
            request_id,
            state,
            message,
        } => {
            assert_eq!(request_id, "r-over");
            assert_eq!(state, TaskState::Failed);
            assert!(message.unwrap_or_default().contains("Rate limit"));
        }
        other => panic!("expected TaskUpdate Failed, got {other:?}"),
    }

    // Reject r-0 -> Rejected + no bytes written
    let rejected = hub.respond_task("r-0", false).await.expect("reject task");
    assert_eq!(rejected.state, TaskState::Rejected);
    assert!(sessions.written_bytes("s1").is_empty());

    match raw.recv().await {
        ServerMsg::TaskUpdate {
            request_id, state, ..
        } => {
            assert_eq!(request_id, "r-0");
            assert_eq!(state, TaskState::Rejected);
        }
        other => panic!("expected TaskUpdate Rejected, got {other:?}"),
    }

    raw.close().await;
    hub.shutdown().await;
}

#[tokio::test]
async fn local_messaging_delivers_directly_without_inbox_and_formats_prompt() {
    let sessions = Arc::new(FakeLocalSessions::new(vec![
        make_session("11111111-aaaa-bbbb-cccc-000000000001", "velox 1", false, SessionStatus::Idle),
        make_session("22222222-aaaa-bbbb-cccc-000000000002", "velox 2", false, SessionStatus::Running),
    ]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_with_backends(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        Some(Arc::clone(&sink) as Arc<dyn EventSink>),
        TeamConfig::default(),
    );

    let receipt = hub
        .send_local_message(SendLocalMessageRequest {
            to: "velox 2".to_string(),
            text: "Revisa auth.rs".to_string(),
            from_session_id: Some("11111111-aaaa-bbbb-cccc-000000000001".to_string()),
            from_session_query: None,
        })
        .await
        .expect("direct local message");

    assert_eq!(receipt.status, LocalMessageStatus::Delivered);
    assert!(!receipt.woke_up);
    assert_eq!(receipt.from_title, "velox 1");
    assert_eq!(receipt.to_title, "velox 2");
    assert!(hub.list_tasks().is_empty());

    let expected_prompt = "[Velox · mensaje de \"velox 1\" (11111111)]\nRevisa auth.rs\n\n(Para responder: velox msg \"velox 1\" \"<tu respuesta>\")";
    let expected_bytes: Vec<u8> = build_task_input(AgentKind::Claude, expected_prompt).concat();
    assert_eq!(
        sessions.written_bytes("22222222-aaaa-bbbb-cccc-000000000002"),
        expected_bytes
    );

    let ev = sink
        .wait_for(Duration::from_secs(2), |name, val| {
            name == EVT_TEAM_LOCAL_MESSAGE && val["status"] == "delivered"
        })
        .await
        .expect("local message event");
    assert_eq!(ev["fromTitle"], "velox 1");
    assert_eq!(ev["toTitle"], "velox 2");
}

#[tokio::test]
async fn local_messaging_rejects_self_send_exited_and_oversized() {
    let sessions = Arc::new(FakeLocalSessions::new(vec![
        make_session("s1-aaaa", "Lider", false, SessionStatus::Idle),
        make_session("s2-exit", "Closed Tab", false, SessionStatus::Exited),
    ]));
    let hub = TeamHub::new_with_backends(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        None,
        TeamConfig::default(),
    );

    let self_err = hub
        .send_local_message(SendLocalMessageRequest {
            to: "Lider".to_string(),
            text: "hola yo".to_string(),
            from_session_id: Some("s1-aaaa".to_string()),
            from_session_query: None,
        })
        .await
        .expect_err("self-send should fail");
    assert!(self_err.to_string().contains("same session"));

    let exited_err = hub
        .send_local_message(SendLocalMessageRequest {
            to: "Closed Tab".to_string(),
            text: "ping".to_string(),
            from_session_id: Some("s1-aaaa".to_string()),
            from_session_query: None,
        })
        .await
        .expect_err("exited target should fail");
    assert!(exited_err.to_string().contains("Unknown session"));

    let big_err = hub
        .send_local_message(SendLocalMessageRequest {
            to: "s1-aaaa".to_string(),
            text: "x".repeat(MAX_TASK_TEXT_BYTES + 1),
            from_session_id: None,
            from_session_query: None,
        })
        .await
        .expect_err("oversized text should fail");
    assert!(big_err.to_string().contains("bytes"));
}

#[tokio::test]
async fn local_messaging_wakes_sleeping_target_and_delivers_when_ready() {
    let sessions = Arc::new(FakeLocalSessions::new(vec![
        make_session("sender-11", "velox 1", false, SessionStatus::Idle),
        make_session("sleep-22", "velox 2", false, SessionStatus::Sleeping),
    ]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_with_backends(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        Some(Arc::clone(&sink) as Arc<dyn EventSink>),
        TeamConfig::default(),
    );

    let sessions_bg = Arc::clone(&sessions);
    let hub_bg = Arc::clone(&hub);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        sessions_bg.push_output(&hub_bg, "sleep-22", b"Windows PowerShell\r\n");
        tokio::time::sleep(Duration::from_millis(250)).await;
        sessions_bg.set_status("sleep-22", SessionStatus::Idle);
        sessions_bg.push_output(
            &hub_bg,
            "sleep-22",
            "────────────\n❯ \n────────────\n".as_bytes(),
        );
    });

    let receipt = hub
        .send_local_message(SendLocalMessageRequest {
            to: "velox 2".to_string(),
            text: "Desperta!".to_string(),
            from_session_id: Some("sender-11".to_string()),
            from_session_query: None,
        })
        .await
        .expect("wake + deliver");

    assert_eq!(receipt.status, LocalMessageStatus::Delivered);
    assert!(receipt.woke_up);
    assert_eq!(*sessions.woken.lock().unwrap(), vec!["sleep-22".to_string()]);
    assert!(String::from_utf8_lossy(&sessions.written_bytes("sleep-22")).contains("Desperta!"));

    sink.wait_for(Duration::from_secs(2), |n, v| {
        n == EVT_TEAM_LOCAL_MESSAGE && v["status"] == "queued"
    })
    .await
    .expect("queued event");
    sink.wait_for(Duration::from_secs(2), |n, v| {
        n == EVT_TEAM_LOCAL_MESSAGE && v["status"] == "delivered"
    })
    .await
    .expect("delivered event");
    hub.shutdown().await;
}

#[tokio::test]
async fn local_messaging_queues_when_blocked_and_delivers_into_busy_agy() {
    let mut agy_busy = make_session("agy-1111", "AGY Busy", false, SessionStatus::Running);
    agy_busy.agent_kind = AgentKind::Agy;
    agy_busy.active_agent = Some(AgentKind::Agy);
    let mut agy_blocked = make_session("agy-2222", "AGY Blocked", false, SessionStatus::Blocked);
    agy_blocked.agent_kind = AgentKind::Agy;
    agy_blocked.active_agent = Some(AgentKind::Agy);

    let sessions = Arc::new(FakeLocalSessions::new(vec![agy_busy, agy_blocked]));
    let sink = Arc::new(FakeEventSink::new());
    let hub = TeamHub::new_with_backends(
        Arc::clone(&sessions) as Arc<dyn LocalSessions>,
        Some(Arc::clone(&sink) as Arc<dyn EventSink>),
        TeamConfig::default(),
    );

    sessions.push_output(
        &hub,
        "agy-2222",
        "Do you trust the contents of this project?\n> Yes\n  ↑/↓ Navigate · enter Confirm\n"
            .as_bytes(),
    );
    let sessions_bg = Arc::clone(&sessions);
    let hub_bg = Arc::clone(&hub);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        assert!(sessions_bg.written_bytes("agy-2222").is_empty());
        sessions_bg.clear_scrollback("agy-2222");
        sessions_bg.set_status("agy-2222", SessionStatus::Idle);
        sessions_bg.push_output(
            &hub_bg,
            "agy-2222",
            "\x1b[2J\x1b[HAntigravity CLI 1.5.3\n────────────────────────\n>\n────────────────────────\n"
                .as_bytes(),
        );
    });

    let blocked_receipt = hub
        .send_local_message(SendLocalMessageRequest {
            to: "agy-2222".to_string(),
            text: "Listo el fix".to_string(),
            from_session_id: Some("agy-1111".to_string()),
            from_session_query: None,
        })
        .await
        .expect("blocked -> delivered");
    assert_eq!(blocked_receipt.status, LocalMessageStatus::Delivered);
    assert!(String::from_utf8_lossy(&sessions.written_bytes("agy-2222")).contains("Listo el fix"));

    sessions.push_output(
        &hub,
        "agy-1111",
        "Antigravity CLI 1.5.3\n────────────────────────\n⣷  Generating...\n────────────────────────\n".as_bytes(),
    );
    let busy_receipt = hub
        .send_local_message(SendLocalMessageRequest {
            to: "agy-1111".to_string(),
            text: "Queued turn".to_string(),
            from_session_id: Some("agy-2222".to_string()),
            from_session_query: None,
        })
        .await
        .expect("busy agy delivery");
    assert_eq!(busy_receipt.status, LocalMessageStatus::Delivered);
    assert!(String::from_utf8_lossy(&sessions.written_bytes("agy-1111")).contains("Queued turn"));

    hub.shutdown().await;
}

#[tokio::test]
async fn full_control_two_hubs_mutual_task_and_remote_input_and_hot_cutoff_and_anti_spoof() {
    let key_a = SecretKey::generate();
    let key_b = SecretKey::generate();
    let key_untrusted = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let sessions_a = Arc::new(FakeLocalSessions::new(vec![
        make_session("s-live", "velox 1", true, SessionStatus::Idle),
        make_session("s-priv", "Privada", false, SessionStatus::Idle),
        make_session("s-sleep", "Dormida", true, SessionStatus::Sleeping),
    ]));
    let sink_a = Arc::new(FakeEventSink::new());
    let mut cfg_a = team_config(
        "Rodolfo",
        vec![
            peer_entry("Benjamin", &key_b, false),
            peer_entry("UntrustedPeer", &key_untrusted, false),
        ],
    );
    let hub_a = TeamHub::new_for_local_test(
        Arc::clone(&sessions_a) as Arc<dyn LocalSessions>,
        Some(Arc::clone(&sink_a) as Arc<dyn EventSink>),
        cfg_a.clone(),
        key_a.clone(),
        lookup.clone(),
    );

    let sessions_b = Arc::new(FakeLocalSessions::new(vec![]));
    let sink_b = Arc::new(FakeEventSink::new());
    let mut cfg_b = team_config("Benjamin", vec![peer_entry("Rodolfo", &key_a, false)]);
    let hub_b = TeamHub::new_for_local_test(
        Arc::clone(&sessions_b) as Arc<dyn LocalSessions>,
        Some(Arc::clone(&sink_b) as Arc<dyn EventSink>),
        cfg_b.clone(),
        key_b.clone(),
        lookup.clone(),
    );

    hub_a.start_headless();
    hub_b.start_headless();
    let addr_a = wait_for_endpoint_addr(&hub_a).await;
    let _addr_b = wait_for_endpoint_addr(&hub_b).await;

    // Wait for both hubs to connect online
    let mut both_online = false;
    for _ in 0..120 {
        let sa = hub_a.snapshot();
        let sb = hub_b.snapshot();
        if sa.peers[0].online && sb.peers[0].online && sb.peers[0].sessions.len() == 1 {
            both_online = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(both_online, "both hubs must connect online");

    // 1. Both OFF: remote input rejected on client AND rejected on raw QUIC stream; task stays Pending.
    assert!(hub_b
        .send_remote_input("Rodolfo", "s-live", "\x03")
        .await
        .is_err());

    let mut raw_b = RawIrohPeer::dial(
        addr_a.clone(),
        key_b.clone(),
        ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Benjamin".to_string(),
            full_control: true, // Claiming remote=true while A still has local=false
        },
    )
    .await;
    let _ = raw_b.recv().await; // Hello
    assert_eq!(raw_b.recv().await, ServerMsg::FullControl { enabled: false });
    let _ = raw_b.recv().await; // Sessions

    raw_b
        .send(&ClientMsg::TerminalInput {
            session_id: "s-live".to_string(),
            data_b64: BASE64.encode(b"\x03"),
        })
        .await;
    match raw_b.recv().await {
        ServerMsg::Error { message } => {
            assert!(message.to_lowercase().contains("control total"));
        }
        other => panic!("expected Error rejecting unauthorized TerminalInput, got {other:?}"),
    }
    assert!(
        sessions_a.written_bytes("s-live").is_empty(),
        "unauthorized TerminalInput must never write to PTY"
    );

    // 2. Only B enables full_control (A stays OFF): still NOT active, task stays Pending.
    cfg_b.peers[0].full_control = true;
    hub_b.apply_config(cfg_b.clone()).await;
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(!hub_b.snapshot().peers[0].full_control_active);
    assert!(hub_a.snapshot().full_control_peers.is_empty());
    assert!(hub_b
        .send_remote_input("Rodolfo", "s-live", "hello\r")
        .await
        .is_err());

    let pending_ticket = hub_b
        .send_task(SendTaskRequest {
            peer: Some("Rodolfo".to_string()),
            session_id: "s-live".to_string(),
            text: "needs approval".to_string(),
            from_session: None,
        })
        .await
        .expect("send pending task");
    let mut saw_pending = false;
    for _ in 0..50 {
        if let Some(t) = hub_a.task_status(&pending_ticket.request_id) {
            assert_eq!(t.state, TaskState::Pending);
            saw_pending = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(saw_pending, "one-sided full_control must still keep task Pending");
    assert!(sessions_a.written_bytes("s-live").is_empty());

    // 3. A ALSO enables full_control for Benjamin -> MUTUAL ACTIVE (hot, without dropping connections!).
    cfg_a.peers[0].full_control = true;
    hub_a.apply_config(cfg_a.clone()).await;

    let mut mutual_active = false;
    for _ in 0..100 {
        let sa = hub_a.snapshot();
        let sb = hub_b.snapshot();
        if sa.peers[0].full_control_active
            && sb.peers[0].full_control_active
            && sa.full_control_peers == vec!["Benjamin".to_string()]
            && sb.full_control_peers == vec!["Rodolfo".to_string()]
            && sb.peers[0].sessions.len() == 2
        {
            mutual_active = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(
        mutual_active,
        "mutual full_control must activate on both hubs; A={:?}, B={:?}",
        hub_a.snapshot(),
        hub_b.snapshot()
    );
    assert!(
        !hub_b.snapshot().peers[0]
            .sessions
            .iter()
            .any(|s| s.id == "s-priv"),
        "unshared session must stay invisible even under Control total"
    );

    // 3-spoof: Cryptographic anti-spoofing over real QUIC:
    // Allowlisted UntrustedPeer (full_control=false) claims Hello.peerName="Benjamin" with
    // full_control=true. Because EndpointId maps to UntrustedPeer, Control total MUST be denied!
    let mut spoof_peer = RawIrohPeer::dial(
        addr_a,
        key_untrusted,
        ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Benjamin".to_string(),
            full_control: true,
        },
    )
    .await;
    let _ = spoof_peer.recv().await; // Hello
    assert_eq!(
        spoof_peer.recv().await,
        ServerMsg::FullControl { enabled: false },
        "spoofed Hello.peerName from UntrustedPeer must receive FullControl(false)"
    );
    let _ = spoof_peer.recv().await; // Sessions
    spoof_peer
        .send(&ClientMsg::TerminalInput {
            session_id: "s-live".to_string(),
            data_b64: BASE64.encode(b"spoofed-evil\r"),
        })
        .await;
    match spoof_peer.recv().await {
        ServerMsg::Error { message } => {
            assert!(message.to_lowercase().contains("control total"));
        }
        other => panic!("expected Error rejecting spoofed TerminalInput, got {other:?}"),
    }
    assert!(
        sessions_a.written_bytes("s-live").is_empty(),
        "spoofed peer must NEVER write bytes to PTY"
    );
    spoof_peer.close().await;

    // 3a. Task delivers automatically WITHOUT Accept/Reject card, stays in history, emits toast.
    let auto_ticket = hub_b
        .send_task(SendTaskRequest {
            peer: Some("Rodolfo".to_string()),
            session_id: "s-live".to_string(),
            text: "run cargo test".to_string(),
            from_session: Some("Ben Tab".to_string()),
        })
        .await
        .expect("send auto-approved task");

    let mut delivered_on_both = false;
    for _ in 0..100 {
        let ta = hub_a.task_status(&auto_ticket.request_id);
        let tb = hub_b.task_status(&auto_ticket.request_id);
        if ta.as_ref().is_some_and(|t| t.state == TaskState::Delivered)
            && tb.as_ref().is_some_and(|t| t.state == TaskState::Delivered)
        {
            delivered_on_both = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(delivered_on_both, "task must auto-deliver on both hubs");

    let expected_task_bytes: Vec<u8> = build_task_input(AgentKind::Claude, "run cargo test")
        .into_iter()
        .flatten()
        .collect();
    assert_eq!(sessions_a.written_bytes("s-live"), expected_task_bytes);

    let toast_ev = sink_a
        .wait_for(Duration::from_secs(2), |evt, val| {
            evt == EVT_TEAM_LOCAL_MESSAGE
                && val["isRemote"] == true
                && val["status"] == "delivered"
                && val["fromTitle"] == "Benjamin"
                && val["toTitle"] == "velox 1"
        })
        .await
        .expect("remote auto-delivery toast event on Hub A");
    assert_eq!(toast_ev["preview"], "run cargo test");

    // 3b. Direct raw keyboard input (Ctrl+C + Arrow Up + 'y' + Enter) arrives UNFILTERED in shared session!
    let raw_keys = "\x03\x1b[Ay\r";
    hub_b
        .send_remote_input("Rodolfo", "s-live", raw_keys)
        .await
        .expect("send remote raw input");
    let mut got_raw = false;
    for _ in 0..80 {
        if sessions_a
            .written_bytes("s-live")
            .ends_with(raw_keys.as_bytes())
        {
            got_raw = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(got_raw, "raw control keys must reach owner's shared PTY verbatim");

    // 3c. Unshared session stays completely inaccessible even with mutual full control ON!
    hub_b
        .send_remote_input("Rodolfo", "s-priv", "secret\r")
        .await
        .expect("frame dispatched to server");
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(
        sessions_a.written_bytes("s-priv").is_empty(),
        "unshared session must NEVER receive remote input"
    );

    // 3d. Sleeping shared session wakes automatically when tasked under mutual full control!
    let sessions_a_bg = Arc::clone(&sessions_a);
    let hub_a_bg = Arc::clone(&hub_a);
    tokio::spawn(async move {
        for _ in 0..100 {
            if sessions_a_bg
                .woken
                .lock()
                .unwrap()
                .iter()
                .any(|id| id == "s-sleep")
            {
                tokio::time::sleep(Duration::from_millis(100)).await;
                sessions_a_bg.set_status("s-sleep", SessionStatus::Idle);
                sessions_a_bg.push_output(
                    &hub_a_bg,
                    "s-sleep",
                    "────────────\n❯ \n────────────\n".as_bytes(),
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    });

    let wake_ticket = hub_b
        .send_task(SendTaskRequest {
            peer: Some("Rodolfo".to_string()),
            session_id: "s-sleep".to_string(),
            text: "despierta y revisa".to_string(),
            from_session: None,
        })
        .await
        .expect("send task to sleeping shared session");

    let mut wake_delivered = false;
    for _ in 0..150 {
        if hub_b
            .task_status(&wake_ticket.request_id)
            .is_some_and(|t| t.state == TaskState::Delivered)
        {
            wake_delivered = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    assert!(wake_delivered, "sleeping shared session must wake and receive task");
    assert!(sessions_a.woken.lock().unwrap().contains(&"s-sleep".to_string()));
    assert!(String::from_utf8_lossy(&sessions_a.written_bytes("s-sleep"))
        .contains("despierta y revisa"));

    // 4. Hot cutoff: A turns OFF full_control -> immediately stops control on both sides!
    let bytes_before_cutoff = sessions_a.written_bytes("s-live").len();
    cfg_a.peers[0].full_control = false;
    hub_a.apply_config(cfg_a).await;

    let mut cut_off = false;
    for _ in 0..100 {
        let sa = hub_a.snapshot();
        let sb = hub_b.snapshot();
        if !sa.peers[0].full_control_active
            && !sb.peers[0].full_control_active
            && sa.full_control_peers.is_empty()
            && sb.full_control_peers.is_empty()
        {
            cut_off = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(cut_off, "turning off full_control must cut off immediately on both hubs");

    assert!(hub_b
        .send_remote_input("Rodolfo", "s-live", "after-off\r")
        .await
        .is_err());

    // Even a raw QUIC frame on the already-open raw_b connection is rejected on the server.
    raw_b
        .send(&ClientMsg::TerminalInput {
            session_id: "s-live".to_string(),
            data_b64: BASE64.encode(b"rogue\r"),
        })
        .await;
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert_eq!(
        sessions_a.written_bytes("s-live").len(),
        bytes_before_cutoff,
        "no bytes may be written after full_control cutoff"
    );

    // Subsequent task goes back to Pending (manual approval).
    let after_off_ticket = hub_b
        .send_task(SendTaskRequest {
            peer: Some("Rodolfo".to_string()),
            session_id: "s-live".to_string(),
            text: "needs approval again".to_string(),
            from_session: None,
        })
        .await
        .expect("send task after cutoff");
    let mut back_to_pending = false;
    for _ in 0..50 {
        if let Some(t) = hub_a.task_status(&after_off_ticket.request_id) {
            assert_eq!(t.state, TaskState::Pending);
            back_to_pending = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(back_to_pending, "after cutoff, tasks must require manual approval again");

    raw_b.close().await;
    hub_b.shutdown().await;
    hub_a.shutdown().await;
}

#[tokio::test]
async fn test_warm_mirror_cache_and_compact_snapshot_instant_reopen() {
    let srv_key = SecretKey::generate();
    let cli_key = SecretKey::generate();
    let lookup = MemoryLookup::new();

    let srv_sessions = Arc::new(FakeLocalSessions::new(vec![make_session(
        "s1",
        "Benja Claude",
        true,
        SessionStatus::Running,
    )]));
    let srv_sink = Arc::new(FakeEventSink::new());
    let srv_hub = TeamHub::new_for_local_test(
        Arc::clone(&srv_sessions) as Arc<dyn LocalSessions>,
        Some(srv_sink),
        team_config("Benjamin", vec![peer_entry("Rodolfo", &cli_key, false)]),
        srv_key.clone(),
        lookup.clone(),
    );
    srv_hub.start_headless();
    let _ = wait_for_endpoint_addr(&srv_hub).await;

    // Seed > 200 KiB of repetitive TUI redraws ending with a clear final screen.
    let mut noisy = Vec::with_capacity(240 * 1024);
    for i in 0..3500 {
        noisy.extend_from_slice(
            format!("\x1b[?1049h\x1b[2J\x1b[Hframe {i:04} spinning...\r\n").as_bytes(),
        );
    }
    noisy.extend_from_slice(b"\x1b[?1049h\x1b[2J\x1b[HFINAL-SCREEN-STATE\r\n");
    srv_sessions.push_output(&srv_hub, "s1", &noisy);

    let cli_sessions = Arc::new(FakeLocalSessions::new(vec![]));
    let cli_sink = Arc::new(FakeEventSink::new());
    let cli_hub = TeamHub::new_for_local_test(
        cli_sessions,
        Some(cli_sink.clone()),
        team_config("Rodolfo", vec![peer_entry("Benjamin", &srv_key, false)]),
        cli_key,
        lookup,
    );
    cli_hub.start_headless();

    let mut online = false;
    for _ in 0..120 {
        if cli_hub
            .snapshot()
            .peers
            .first()
            .is_some_and(|p| p.online && p.sessions.len() == 1)
        {
            online = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(online, "client should connect to Benjamin");

    // 1. Cold open gets a compact (< 32 KiB) snapshot preserving the final screen.
    cli_hub.subscribe("Benjamin", "s1").await.unwrap();
    let cold_val = cli_sink
        .wait_for(Duration::from_secs(3), |evt, _| evt == EVT_TEAM_PTY_SNAPSHOT)
        .await
        .expect("cold compact snapshot");
    let cold_ev: TeamPtySnapshotEvent = serde_json::from_value(cold_val).unwrap();
    let cold_bytes = BASE64.decode(&cold_ev.data_b64).unwrap();
    assert!(
        cold_bytes.len() < 32 * 1024,
        "cold snapshot should be compacted (<32 KiB), got {} bytes",
        cold_bytes.len()
    );
    assert!(String::from_utf8_lossy(&cold_bytes).contains("FINAL-SCREEN-STATE"));

    // 2. Unsubscribe keeps the mirror warm during the grace period without emitting UI output.
    cli_hub.unsubscribe("Benjamin", "s1").await.unwrap();
    let count_before_away = cli_sink.events.lock().unwrap().len();
    srv_sessions.push_output(&srv_hub, "s1", b"WHILE-AWAY-UPDATE\r\n");
    tokio::time::sleep(Duration::from_millis(120)).await;
    let emitted_while_away = cli_sink.events.lock().unwrap()[count_before_away..]
        .iter()
        .any(|(evt, _)| evt == EVT_TEAM_PTY_OUTPUT);
    assert!(
        !emitted_while_away,
        "UI output events must not fire while pane is closed during grace period"
    );

    // 3. Re-subscribing within grace period emits an instant local snapshot including updates
    //    received while away, and immediately resumes live output forwarding.
    let before_reopen_idx = cli_sink.events.lock().unwrap().len();
    cli_hub.subscribe("Benjamin", "s1").await.unwrap();

    let warm_ev: TeamPtySnapshotEvent = cli_sink.events.lock().unwrap()[before_reopen_idx..]
        .iter()
        .find_map(|(evt, val)| {
            if evt == EVT_TEAM_PTY_SNAPSHOT {
                serde_json::from_value(val.clone()).ok()
            } else {
                None
            }
        })
        .expect("warm re-subscribe should emit cached snapshot synchronously");
    let warm_bytes = BASE64.decode(&warm_ev.data_b64).unwrap();
    let warm_text = String::from_utf8_lossy(&warm_bytes);
    assert!(
        warm_text.contains("FINAL-SCREEN-STATE") && warm_text.contains("WHILE-AWAY-UPDATE"),
        "warm snapshot must preserve screen + updates received while away:\n{warm_text}"
    );
    assert!(warm_ev.end_offset > cold_ev.end_offset);

    // 4. Subsequent live output streams directly to the re-opened pane.
    srv_sessions.push_output(&srv_hub, "s1", b"AFTER-REOPEN-LIVE");
    let live_val = cli_sink
        .wait_for(Duration::from_secs(3), |evt, val| {
            if evt != EVT_TEAM_PTY_OUTPUT {
                return false;
            }
            serde_json::from_value::<TeamPtyOutputEvent>(val.clone())
                .ok()
                .and_then(|e| BASE64.decode(e.data_b64).ok())
                .is_some_and(|b| b == b"AFTER-REOPEN-LIVE")
        })
        .await
        .expect("live output should stream after warm re-subscribe");
    let live_ev: TeamPtyOutputEvent = serde_json::from_value(live_val).unwrap();
    assert_eq!(live_ev.session_id, "s1");

    cli_hub.shutdown().await;
    srv_hub.shutdown().await;
}
