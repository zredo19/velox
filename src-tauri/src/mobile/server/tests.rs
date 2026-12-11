//! End-to-end tests: real server on 127.0.0.1 with a free port, `tokio-tungstenite` client,
//! fake sessions/backend (no Tauri).

use super::*;
use crate::domain::config::MobileConfig;
use crate::domain::error::VeloxResult;
use crate::domain::session::{SessionRecord, SessionStatus};
use crate::mobile::backend::{folder_name, MobileBackend};
use crate::mobile::devices::DeviceStore;
use crate::mobile::protocol::{LaunchPreset, LaunchWorkspace, MobileSession};
use crate::pty::manager::StreamPos;
use crate::session::detector::AgentActivity;
use crate::session::manager::SessionTap;
use crate::team::api::BoxFuture;
use crate::team::hub::LocalSessions;
use serde_json::{json, Value};
use std::sync::Mutex as StdMutex;
use tokio_tungstenite::tungstenite::Message as TMessage;

#[derive(Default)]
struct Fake {
    sessions: StdMutex<Vec<SessionRecord>>,
    scrollback: StdMutex<Vec<u8>>,
    written: StdMutex<Vec<(String, Vec<u8>)>>,
    prompts: StdMutex<Vec<(String, String)>>,
    created: StdMutex<Vec<(String, String)>>,
}

fn record(id: &str, status: SessionStatus) -> SessionRecord {
    // Built from JSON so fields added later with `#[serde(default)]` do not break the test.
    serde_json::from_value(json!({
        "id": id, "title": format!("title {id}"), "agentKind": "claude", "activeAgent": null,
        "presetId": "claude", "profile": null, "cwd": "C:\\work\\velox",
        "status": status, "agentSessionId": null, "pid": null, "memoryMb": 0.0,
        "createdAt": "2026-12-11T00:00:00Z", "lastActiveAt": "2026-12-11T00:00:00Z",
        "exitCode": null, "shared": false
    }))
    .unwrap()
}

impl LocalSessions for Fake {
    fn list_sessions(&self) -> Vec<SessionRecord> {
        self.sessions.lock().unwrap().clone()
    }
    fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
        Some((100, 30))
    }
    fn get_scrollback_with_pos(&self, _: &str) -> (Vec<u8>, StreamPos) {
        let bytes = self.scrollback.lock().unwrap().clone();
        let len = bytes.len() as u64;
        (
            bytes,
            StreamPos {
                generation: 1,
                end_offset: len,
            },
        )
    }
    fn write_pty_bytes(&self, id: &str, data: &[u8]) -> VeloxResult<()> {
        self.written.lock().unwrap().push((id.into(), data.to_vec()));
        Ok(())
    }
    fn is_pty_alive(&self, id: &str) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .iter()
            .any(|s| s.id == id && s.status != SessionStatus::Sleeping)
    }
    fn wake_session(&self, id: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
        Ok(record(id, SessionStatus::Running))
    }
}

struct FakeBackend(Arc<Fake>);

impl MobileBackend for FakeBackend {
    fn sessions(&self) -> Vec<MobileSession> {
        self.0
            .list_sessions()
            .into_iter()
            .map(|s| MobileSession {
                folder: folder_name(&s.cwd),
                id: s.id,
                title: s.title,
                agent_kind: s.agent_kind,
                active_agent: s.active_agent,
                status: s.status,
                summary: None,
                leader_id: None,
                worktree_branch: None,
                cols: 100,
                rows: 30,
                last_active_at: s.last_active_at,
            })
            .collect()
    }
    fn launch_options(&self) -> (Vec<LaunchPreset>, Vec<LaunchWorkspace>) {
        (
            vec![LaunchPreset {
                id: "claude".into(),
                label: "Claude Code".into(),
                agent_kind: crate::domain::agent::AgentKind::Claude,
            }],
            vec![LaunchWorkspace {
                name: "velox".into(),
                path: "C:\\work\\velox".into(),
            }],
        )
    }
    fn write_input(&self, id: &str, data: &[u8]) -> Result<(), String> {
        self.0.write_pty_bytes(id, data).map_err(|e| e.to_string())
    }
    fn send_prompt(&self, id: String, text: String) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async move {
            self.0.prompts.lock().unwrap().push((id, text));
            Ok(())
        })
    }
    fn wake(&self, id: &str) -> Result<(), String> {
        let mut s = self.0.sessions.lock().unwrap();
        let r = s.iter_mut().find(|r| r.id == id).ok_or("Session not found")?;
        r.status = SessionStatus::Running;
        Ok(())
    }
    fn sleep(&self, id: &str) -> Result<(), String> {
        let mut s = self.0.sessions.lock().unwrap();
        let r = s.iter_mut().find(|r| r.id == id).ok_or("Session not found")?;
        r.status = SessionStatus::Sleeping;
        Ok(())
    }
    fn create(&self, preset: &str, cwd: &str, _: Option<String>) -> Result<String, String> {
        self.0
            .created
            .lock()
            .unwrap()
            .push((preset.into(), cwd.into()));
        self.0
            .sessions
            .lock()
            .unwrap()
            .push(record("new1", SessionStatus::Starting));
        Ok("new1".into())
    }
    fn screen_activity(&self, _: &str) -> Option<AgentActivity> {
        None
    }
}

struct FakeAssets;

impl AssetSource for FakeAssets {
    fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        match path {
            "mobile.html" => Some((b"<html>mobile</html>".to_vec(), "text/html".into())),
            "assets/app.js" => Some((b"console.log(1)".to_vec(), "text/javascript".into())),
            _ => None,
        }
    }
}

struct Harness {
    svc: Arc<MobileService>,
    fake: Arc<Fake>,
    base: String,
    ws_url: String,
}

async fn start() -> Harness {
    let fake = Arc::new(Fake::default());
    fake.sessions
        .lock()
        .unwrap()
        .push(record("s1", SessionStatus::Running));
    fake.sessions
        .lock()
        .unwrap()
        .push(record("s2", SessionStatus::Sleeping));
    *fake.scrollback.lock().unwrap() = b"hello".to_vec();
    let svc = MobileService::new(
        Arc::clone(&fake) as Arc<dyn LocalSessions>,
        MobileConfig {
            enabled: true,
            port: 0,
            bind_host: "127.0.0.1".into(),
            machine_name: "PC-TEST".into(),
            ..MobileConfig::default()
        },
        DeviceStore::in_memory(),
    );
    svc.start(
        Arc::new(FakeBackend(Arc::clone(&fake))),
        Arc::new(FakeAssets),
        None,
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    let addr = loop {
        if let Some(a) = svc.listen_addr() {
            break a;
        }
        assert!(Instant::now() < deadline, "server did not start");
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    Harness {
        svc,
        fake,
        base: format!("http://{addr}"),
        ws_url: format!("ws://{addr}{WS_PATH}"),
    }
}

async fn pair(h: &Harness) -> String {
    let info = h.svc.start_pairing().unwrap();
    assert!(info.url.ends_with(&format!("/mobile#pair={}", info.code)));
    assert!(info.qr_svg.contains("<svg"));
    let resp = reqwest::Client::new()
        .post(format!("{}{PAIR_PATH}", h.base))
        .json(&json!({"code": info.code, "deviceName": "Test phone"}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["machineName"], "PC-TEST");
    body["token"].as_str().unwrap().to_string()
}

type Client = tokio_tungstenite::WebSocketStream<
    tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
>;

async fn connect(h: &Harness) -> Client {
    tokio_tungstenite::connect_async(h.ws_url.as_str())
        .await
        .unwrap()
        .0
}

async fn send(ws: &mut Client, v: Value) {
    ws.send(TMessage::Text(v.to_string().into())).await.unwrap();
}

/// Next JSON frame, or None when the socket closes. Skips pings.
async fn recv(ws: &mut Client) -> Option<Value> {
    loop {
        let next = tokio::time::timeout(Duration::from_secs(10), ws.next())
            .await
            .expect("timed out waiting for a frame");
        match next {
            Some(Ok(TMessage::Text(t))) => return Some(serde_json::from_str(t.as_str()).unwrap()),
            Some(Ok(TMessage::Ping(_))) | Some(Ok(TMessage::Pong(_))) => continue,
            Some(Ok(TMessage::Close(_))) | None | Some(Err(_)) => return None,
            Some(Ok(_)) => continue,
        }
    }
}

/// Next frame of the given type, skipping others (e.g. a `sessions` refresh).
async fn recv_type(ws: &mut Client, ty: &str) -> Value {
    loop {
        let v = recv(ws).await.unwrap_or_else(|| panic!("closed before {ty}"));
        if v["type"] == ty {
            return v;
        }
    }
}

async fn authed(h: &Harness, token: &str) -> Client {
    let mut ws = connect(h).await;
    send(&mut ws, json!({"type":"auth","token":token})).await;
    let hello = recv(&mut ws).await.unwrap();
    assert_eq!(hello, json!({"type":"hello","protocol":1,"machineName":"PC-TEST"}));
    let sessions = recv(&mut ws).await.unwrap();
    assert_eq!(sessions["type"], "sessions");
    assert_eq!(sessions["sessions"].as_array().unwrap().len(), 2);
    assert_eq!(sessions["sessions"][0]["folder"], "velox");
    let launch = recv(&mut ws).await.unwrap();
    assert_eq!(launch["type"], "launchOptions");
    assert_eq!(launch["workspaces"][0]["path"], "C:\\work\\velox");
    ws
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn static_files_only_what_the_contract_lists() {
    let h = start().await;
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let root = http.get(format!("{}/", h.base)).send().await.unwrap();
    assert!(root.status().is_redirection());
    assert_eq!(root.headers()["location"], "/mobile");
    let page = http.get(format!("{}/mobile", h.base)).send().await.unwrap();
    assert_eq!(page.status(), 200);
    assert_eq!(page.text().await.unwrap(), "<html>mobile</html>");
    let js = http
        .get(format!("{}/assets/app.js", h.base))
        .send()
        .await
        .unwrap();
    assert_eq!(js.status(), 200);
    for path in ["/index.html", "/assets/missing.js", "/assets/../mobile.html", "/api/other"] {
        let r = http.get(format!("{}{path}", h.base)).send().await.unwrap();
        assert_eq!(r.status(), 404, "{path}");
    }
    h.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pairing_is_single_use_and_rate_limited() {
    let h = start().await;
    let http = reqwest::Client::new();
    let info = h.svc.start_pairing().unwrap();
    let ok = http
        .post(format!("{}{PAIR_PATH}", h.base))
        .json(&json!({"code": info.code, "deviceName": "A"}))
        .send()
        .await
        .unwrap();
    assert_eq!(ok.status(), 200);
    let token = ok.json::<Value>().await.unwrap()["token"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(token.len(), 64);
    // Already used.
    let again = http
        .post(format!("{}{PAIR_PATH}", h.base))
        .json(&json!({"code": info.code, "deviceName": "B"}))
        .send()
        .await
        .unwrap();
    assert_eq!(again.status(), 401);
    // 2 attempts so far from 127.0.0.1; 3 more wrong ones hit the limit of 5/min.
    for _ in 0..3 {
        let r = http
            .post(format!("{}{PAIR_PATH}", h.base))
            .json(&json!({"code": "WRONGCOD", "deviceName": "B"}))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 401);
    }
    let fresh = h.svc.start_pairing().unwrap();
    let limited = http
        .post(format!("{}{PAIR_PATH}", h.base))
        .json(&json!({"code": fresh.code, "deviceName": "B"}))
        .send()
        .await
        .unwrap();
    assert_eq!(limited.status(), 429);
    assert_eq!(h.svc.status().devices.len(), 1);
    h.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ws_without_auth_is_closed_after_timeout() {
    let h = start().await;
    let mut ws = connect(&h).await;
    let started = Instant::now();
    let first = recv(&mut ws).await;
    assert_eq!(first.unwrap()["type"], "error");
    assert!(recv(&mut ws).await.is_none());
    assert!(started.elapsed() >= AUTH_TIMEOUT - Duration::from_millis(200));
    h.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ws_with_bad_token_or_non_auth_first_frame_is_closed() {
    let h = start().await;
    let mut ws = connect(&h).await;
    send(&mut ws, json!({"type":"auth","token":"0".repeat(64)})).await;
    assert_eq!(recv(&mut ws).await.unwrap()["type"], "error");
    assert!(recv(&mut ws).await.is_none());

    let mut ws = connect(&h).await;
    send(&mut ws, json!({"type":"subscribe","sessionId":"s1"})).await;
    assert_eq!(recv(&mut ws).await.unwrap()["type"], "error");
    assert!(recv(&mut ws).await.is_none());
    h.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoked_device_is_disconnected_and_cannot_reconnect() {
    let h = start().await;
    let token = pair(&h).await;
    let mut ws = authed(&h, &token).await;
    let device_id = h.svc.status().devices[0].id.clone();
    assert_eq!(h.svc.status().connected_device_ids, vec![device_id.clone()]);
    assert!(h.svc.revoke_device(&device_id).unwrap());
    assert!(recv(&mut ws).await.is_none(), "revoked socket must close");

    let mut ws = connect(&h).await;
    send(&mut ws, json!({"type":"auth","token":token})).await;
    assert_eq!(recv(&mut ws).await.unwrap()["type"], "error");
    assert!(recv(&mut ws).await.is_none());
    h.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn full_session_flow() {
    let h = start().await;
    let token = pair(&h).await;
    let mut ws = authed(&h, &token).await;

    // Mirror: snapshot of the scrollback, then live output newer than it.
    send(&mut ws, json!({"type":"subscribe","sessionId":"s1"})).await;
    let snap = recv_type(&mut ws, "snapshot").await;
    assert_eq!(snap["sessionId"], "s1");
    assert_eq!(snap["endOffset"], 5);
    assert_eq!(snap["dataB64"], BASE64.encode(b"hello"));
    assert_eq!((snap["cols"].as_u64(), snap["rows"].as_u64()), (Some(100), Some(30)));
    let mirror = h.svc.mirror();
    // Already covered by the snapshot: skipped.
    mirror.on_output(
        "s1",
        b"hello",
        StreamPos {
            generation: 1,
            end_offset: 5,
        },
    );
    mirror.on_output(
        "s1",
        b" world",
        StreamPos {
            generation: 1,
            end_offset: 11,
        },
    );
    let out = recv_type(&mut ws, "output").await;
    assert_eq!(out["endOffset"], 11);
    assert_eq!(out["dataB64"], BASE64.encode(b" world"));
    mirror.on_resize("s1", 90, 20);
    let rs = recv_type(&mut ws, "resize").await;
    assert_eq!(rs, json!({"type":"resize","sessionId":"s1","cols":90,"rows":20}));

    // Unknown session: sessionGone.
    send(&mut ws, json!({"type":"subscribe","sessionId":"nope"})).await;
    assert_eq!(
        recv_type(&mut ws, "sessionGone").await,
        json!({"type":"sessionGone","sessionId":"nope"})
    );

    // Raw input reaches the PTY untouched (Ctrl+C).
    send(&mut ws, json!({"type":"input","sessionId":"s1","dataB64":"Aw=="})).await;
    // Prompt goes through the safe delivery path.
    send(
        &mut ws,
        json!({"type":"sendPrompt","requestId":"r1","sessionId":"s1","text":"corre los tests"}),
    )
    .await;
    let res = recv_type(&mut ws, "result").await;
    assert_eq!(res, json!({"type":"result","requestId":"r1","ok":true,"error":null}));
    assert_eq!(
        h.fake.written.lock().unwrap().as_slice(),
        &[("s1".to_string(), vec![3u8])]
    );
    assert_eq!(
        h.fake.prompts.lock().unwrap().as_slice(),
        &[("s1".to_string(), "corre los tests".to_string())]
    );

    // Oversized prompt is refused.
    send(
        &mut ws,
        json!({"type":"sendPrompt","requestId":"r9","sessionId":"s1","text":"x".repeat(MAX_PROMPT_BYTES + 1)}),
    )
    .await;
    let res = recv_type(&mut ws, "result").await;
    assert_eq!(res["requestId"], "r9");
    assert_eq!(res["ok"], false);

    // Wake / sleep.
    send(&mut ws, json!({"type":"wake","requestId":"r2","sessionId":"s2"})).await;
    let res = recv_type(&mut ws, "result").await;
    assert_eq!((res["requestId"].as_str(), res["ok"].as_bool()), (Some("r2"), Some(true)));
    send(&mut ws, json!({"type":"sleep","requestId":"r3","sessionId":"missing"})).await;
    let res = recv_type(&mut ws, "result").await;
    assert_eq!((res["requestId"].as_str(), res["ok"].as_bool()), (Some("r3"), Some(false)));

    // createSession only in an offered workspace.
    send(
        &mut ws,
        json!({"type":"createSession","requestId":"r4","presetId":"claude","workspacePath":"C:\\elsewhere","title":null}),
    )
    .await;
    let res = recv_type(&mut ws, "result").await;
    assert_eq!(res["requestId"], "r4");
    assert_eq!(res["ok"], false);
    assert!(h.fake.created.lock().unwrap().is_empty());
    send(
        &mut ws,
        json!({"type":"createSession","requestId":"r5","presetId":"claude","workspacePath":"c:\\work\\velox","title":null}),
    )
    .await;
    let res = recv_type(&mut ws, "result").await;
    assert_eq!(
        res,
        json!({"type":"result","requestId":"r5","ok":true,"error":null,"sessionId":"new1"})
    );
    // The new session shows up in a pushed `sessions` frame.
    loop {
        let s = recv_type(&mut ws, "sessions").await;
        if s["sessions"].as_array().unwrap().iter().any(|x| x["id"] == "new1") {
            break;
        }
    }

    // A closed session ends its mirror.
    h.fake.sessions.lock().unwrap().retain(|s| s.id != "s1");
    h.svc.nudge();
    assert_eq!(
        recv_type(&mut ws, "sessionGone").await,
        json!({"type":"sessionGone","sessionId":"s1"})
    );

    drop(ws);
    let deadline = Instant::now() + Duration::from_secs(5);
    while h.svc.connection_count() > 0 {
        assert!(Instant::now() < deadline, "connection not unregistered");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(mirror.subscriber_count(), 0);
    h.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refuses_unspecified_bind_and_disabled_config() {
    let fake = Arc::new(Fake::default());
    let svc = MobileService::new(
        Arc::clone(&fake) as Arc<dyn LocalSessions>,
        MobileConfig {
            enabled: true,
            port: 0,
            bind_host: "0.0.0.0".into(),
            machine_name: String::new(),
            ..MobileConfig::default()
        },
        DeviceStore::in_memory(),
    );
    svc.start(Arc::new(FakeBackend(fake)), Arc::new(FakeAssets), None);
    let deadline = Instant::now() + Duration::from_secs(5);
    while svc.status().error.is_none() {
        assert!(Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let status = svc.status();
    assert!(!status.running);
    assert!(status.error.unwrap().contains("unspecified"));
    assert!(svc.start_pairing().is_err());

    svc.apply_config(MobileConfig::default()).await;
    let status = svc.status();
    assert!(!status.enabled && !status.running && status.error.is_none());
    svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tailscale_serve_mode_publishes_https_and_turns_off() {
    use crate::mobile::serve::tests::FakeCli;
    let fake = Arc::new(Fake::default());
    let cli = Arc::new(FakeCli::default());
    let svc = MobileService::new(
        Arc::clone(&fake) as Arc<dyn LocalSessions>,
        MobileConfig {
            enabled: true,
            port: 0,
            // Ignored in Serve mode: it always listens on 127.0.0.1.
            bind_host: "100.64.0.9".into(),
            tailscale_serve: true,
            serve_https_port: 8443,
            ..MobileConfig::default()
        },
        DeviceStore::in_memory(),
    );
    svc.set_tailscale_cli(cli.clone());
    svc.start(Arc::new(FakeBackend(fake)), Arc::new(FakeAssets), None);
    let deadline = Instant::now() + Duration::from_secs(5);
    while !svc.status().running {
        assert!(Instant::now() < deadline, "serve mode did not come up");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let status = svc.status();
    assert!(svc.listen_addr().unwrap().ip().is_loopback());
    assert_eq!(
        status.url.as_deref(),
        Some("https://pc-dip.tail1234.ts.net:8443/mobile")
    );
    let pairing = svc.start_pairing().unwrap();
    assert!(pairing
        .url
        .starts_with("https://pc-dip.tail1234.ts.net:8443/mobile#pair="));
    let local_port = svc.listen_addr().unwrap().port();
    assert_eq!(
        cli.calls.lock().unwrap().last().unwrap(),
        &crate::mobile::serve::serve_on_args(8443, local_port)
    );

    svc.apply_config(MobileConfig::default()).await;
    assert_eq!(
        cli.calls.lock().unwrap().last().unwrap(),
        &crate::mobile::serve::serve_off_args(8443)
    );
    assert!(!svc.status().running);
    svc.shutdown().await;
}
