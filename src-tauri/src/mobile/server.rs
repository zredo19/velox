//! Mobile HTTP + WebSocket server (axum), modeled on `team/server.rs`.
//!
//! Binds only to the Tailscale IPv4 or an explicit `bindHost` (never 0.0.0.0 / ::). Serves:
//! `GET /` (-> `/mobile`), `GET /mobile` (`mobile.html`), `GET /assets/*`, `GET /mobile/*`,
//! `POST /api/mobile/pair` and `GET /api/mobile/ws`. Nothing else.

use crate::mobile::devices::PairError;
use crate::mobile::protocol::{
    ClientMsg, PairRequest, PairResponse, ServerMsg, MAX_CLIENT_FRAME_BYTES, MAX_INPUT_BYTES,
    MAX_PROMPT_BYTES, PAIR_PATH, PROTOCOL_VERSION, WS_PATH,
};
use crate::mobile::service::MobileService;
use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::Router;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

const PING_INTERVAL: Duration = Duration::from_secs(20);
const SILENCE_TIMEOUT: Duration = Duration::from_secs(60);
pub const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
const RETRY_DELAY: Duration = Duration::from_secs(30);
const CONN_CHANNEL_CAPACITY: usize = 256;
const MAX_PAIR_BODY_BYTES: usize = 4 * 1024;

/// Built frontend files (`dist/`), so the server can be tested without Tauri.
pub trait AssetSource: Send + Sync {
    /// `path` is relative to the dist root, e.g. `mobile.html` or `assets/index-abc.js`.
    /// Returns `(bytes, mime type)`.
    fn get(&self, path: &str) -> Option<(Vec<u8>, String)>;
}

/// Tauri's embedded assets (release) or `frontendDist` on disk (dev).
pub struct TauriAssets {
    app: AppHandle,
    /// Embedded asset keys ("/mobile.html"...). Empty in dev builds, which read `dist/` directly.
    known: std::collections::HashSet<String>,
}

impl TauriAssets {
    pub fn new(app: AppHandle) -> Self {
        let known = app
            .asset_resolver()
            .iter()
            .map(|(k, _)| k.replace('\\', "/"))
            .collect();
        Self { app, known }
    }
}

impl AssetSource for TauriAssets {
    fn get(&self, path: &str) -> Option<(Vec<u8>, String)> {
        // In release, Tauri falls back to index.html for unknown paths: only serve real files.
        if !self.known.is_empty() && !self.known.contains(&format!("/{path}")) {
            return None;
        }
        self.app
            .asset_resolver()
            .get(path.to_string())
            .map(|a| (a.bytes, a.mime_type))
    }
}

/// Private IPv4 of the interface that holds the default route (the PC's LAN address), found by
/// "connecting" a UDP socket (no packet is sent). `None` when offline or not on a private network.
pub fn detect_lan_ipv4() -> Option<Ipv4Addr> {
    let sock = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    sock.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if ip.is_private() => Some(ip),
        _ => None,
    }
}

/// Spawns the server supervisor until `shutdown_rx` resolves.
pub fn spawn_server(svc: Arc<MobileService>, mut shutdown_rx: oneshot::Receiver<()>) -> JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            let cfg = svc.config_snapshot();
            if !cfg.enabled {
                svc.set_server_state(None, None, None);
                return;
            }

            let (target_ip, tailscale_ip): (IpAddr, Option<Ipv4Addr>) =
                if cfg.tailscale_serve {
                    // Tailscale Serve proxies to localhost: never listen on a network here.
                    (IpAddr::V4(Ipv4Addr::LOCALHOST), None)
                } else if !cfg.bind_host.trim().is_empty() {
                    let raw = cfg.bind_host.trim();
                    match raw.parse::<IpAddr>() {
                        Ok(ip) if !ip.is_unspecified() => (ip, None),
                        Ok(_) => {
                            svc.set_server_state(
                                None,
                                Some(
                                    "Refusing to bind unspecified address (0.0.0.0 / ::)"
                                        .to_string(),
                                ),
                                None,
                            );
                            let _ = shutdown_rx.await;
                            return;
                        }
                        Err(err) => {
                            svc.set_server_state(
                                None,
                                Some(format!("Invalid bindHost '{raw}': {err}")),
                                None,
                            );
                            let _ = shutdown_rx.await;
                            return;
                        }
                    }
                } else {
                    // Upstream removed Tailscale: default to the PC's LAN address.
                    let lan_ip = tokio::task::spawn_blocking(detect_lan_ipv4)
                        .await
                        .ok()
                        .flatten();
                    match lan_ip {
                        Some(ip) => (IpAddr::V4(ip), None),
                        None => {
                            svc.set_server_state(
                                None,
                                Some("No local network detected".to_string()),
                                None,
                            );
                            tokio::select! {
                                _ = &mut shutdown_rx => return,
                                _ = tokio::time::sleep(RETRY_DELAY) => continue,
                            }
                        }
                    }
                };

            let bind_addr = SocketAddr::new(target_ip, cfg.port);
            let listener = match TcpListener::bind(bind_addr).await {
                Ok(l) => l,
                Err(err) => {
                    svc.set_server_state(
                        None,
                        Some(format!("Failed to bind {bind_addr}: {err}")),
                        tailscale_ip,
                    );
                    tokio::select! {
                        _ = &mut shutdown_rx => return,
                        _ = tokio::time::sleep(RETRY_DELAY) => continue,
                    }
                }
            };

            let local_addr = listener.local_addr().ok();
            tracing::info!(?local_addr, "Mobile server listening");
            svc.set_server_state(local_addr, None, tailscale_ip);
            if let (true, Some(addr)) = (cfg.tailscale_serve, local_addr) {
                let cli = svc.tailscale_cli();
                let https_port = cfg.serve_https_port;
                let res = tokio::task::spawn_blocking(move || {
                    crate::mobile::serve::enable(&*cli, https_port, addr.port())
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                svc.set_serve_state(https_port, res);
            }

            let (conn_shutdown_tx, conn_shutdown_rx) = watch::channel(false);
            let router = build_router(ServerState {
                svc: Arc::clone(&svc),
                conn_shutdown_rx,
            });
            let serve_res = axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
                let _ = conn_shutdown_tx.send(true);
            })
            .await;
            if let Err(err) = serve_res {
                tracing::warn!(%err, "Mobile server exited with error");
            }
            svc.set_server_state(None, None, tailscale_ip);
            return;
        }
    })
}

#[derive(Clone)]
struct ServerState {
    svc: Arc<MobileService>,
    conn_shutdown_rx: watch::Receiver<bool>,
}

fn build_router(state: ServerState) -> Router {
    Router::new()
        .route("/", get(|| async { Redirect::temporary("/mobile") }))
        .route("/mobile", get(mobile_index))
        .route("/mobile/", get(mobile_index))
        .route("/mobile/{*path}", get(mobile_file))
        .route("/assets/{*path}", get(assets_file))
        .route(
            PAIR_PATH,
            post(pair_handler).layer(DefaultBodyLimit::max(MAX_PAIR_BODY_BYTES)),
        )
        .route(WS_PATH, get(ws_handler))
        .fallback(|| async { StatusCode::NOT_FOUND })
        .with_state(state)
}

fn is_safe_asset_path(path: &str) -> bool {
    !path.is_empty()
        && !path.contains('\\')
        && !path.contains(':')
        && path
            .split('/')
            .all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

fn serve_asset(svc: &MobileService, path: &str, immutable: bool) -> Response {
    if !is_safe_asset_path(path) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Some(assets) = svc.assets() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some((bytes, mime)) = assets.get(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut resp = Response::new(Body::from(bytes));
    let headers = resp.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&mime) {
        headers.insert(header::CONTENT_TYPE, v);
    }
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if immutable {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        }),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    resp
}

async fn mobile_index(State(state): State<ServerState>) -> Response {
    let available = state
        .svc
        .assets()
        .is_some_and(|a| a.get("mobile.html").is_some());
    if !available {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            "Velox mobile app is not available in this build (no mobile.html). Use a release build of Velox.",
        )
            .into_response();
    }
    serve_asset(&state.svc, "mobile.html", false)
}

async fn mobile_file(State(state): State<ServerState>, Path(path): Path<String>) -> Response {
    serve_asset(&state.svc, &format!("mobile/{path}"), false)
}

async fn assets_file(State(state): State<ServerState>, Path(path): Path<String>) -> Response {
    serve_asset(&state.svc, &format!("assets/{path}"), true)
}

fn canonical_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        IpAddr::V4(_) => ip,
    }
}

async fn pair_handler(
    ConnectInfo(remote): ConnectInfo<SocketAddr>,
    State(state): State<ServerState>,
    body: Bytes,
) -> Response {
    let Ok(req) = serde_json::from_slice::<PairRequest>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match state
        .svc
        .pair(&req.code, &req.device_name, canonical_ip(remote.ip()))
    {
        Ok(token) => axum::Json(PairResponse {
            token,
            machine_name: state.svc.machine_name(),
        })
        .into_response(),
        Err(PairError::RateLimited) => StatusCode::TOO_MANY_REQUESTS.into_response(),
        Err(PairError::Invalid) => StatusCode::UNAUTHORIZED.into_response(),
    }
}

async fn ws_handler(State(state): State<ServerState>, ws: WebSocketUpgrade) -> Response {
    ws.max_frame_size(MAX_CLIENT_FRAME_BYTES)
        .max_message_size(MAX_CLIENT_FRAME_BYTES)
        .on_upgrade(move |socket| handle_socket(socket, state.svc, state.conn_shutdown_rx))
}

type WsSink = futures_util::stream::SplitSink<WebSocket, Message>;

async fn send_now(ws_tx: &mut WsSink, msg: &ServerMsg) {
    if let Ok(payload) = serde_json::to_string(msg) {
        let _ = ws_tx.send(Message::Text(payload.into())).await;
    }
}

/// Waits for the first frame: it must be `auth` with a valid device token, within 5 s.
async fn authenticate(
    svc: &MobileService,
    ws_rx: &mut futures_util::stream::SplitStream<WebSocket>,
) -> Result<String, &'static str> {
    let deadline = tokio::time::Instant::now() + AUTH_TIMEOUT;
    loop {
        let frame = match tokio::time::timeout_at(deadline, ws_rx.next()).await {
            Ok(Some(Ok(frame))) => frame,
            Ok(_) => return Err("Connection closed"),
            Err(_) => return Err("Authentication timed out"),
        };
        match frame {
            Message::Text(text) => {
                return match serde_json::from_str::<ClientMsg>(text.as_str()) {
                    Ok(ClientMsg::Auth { token }) => {
                        svc.devices.verify(&token).ok_or("Invalid device token")
                    }
                    _ => Err("First frame must be auth"),
                };
            }
            Message::Ping(_) | Message::Pong(_) => continue,
            _ => return Err("First frame must be auth"),
        }
    }
}

async fn handle_socket(
    socket: WebSocket,
    svc: Arc<MobileService>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let (mut ws_tx, mut ws_rx) = socket.split();

    let device_id = match authenticate(&svc, &mut ws_rx).await {
        Ok(id) => id,
        Err(reason) => {
            send_now(
                &mut ws_tx,
                &ServerMsg::Error {
                    message: reason.to_string(),
                },
            )
            .await;
            let _ = ws_tx.send(Message::Close(None)).await;
            return;
        }
    };
    svc.devices.touch(&device_id);

    let (tx, mut rx) = mpsc::channel::<ServerMsg>(CONN_CHANNEL_CAPACITY);
    let (conn_id, mut kill_rx) = svc.register_connection(device_id.clone(), tx.clone());

    // Handshake: hello, sessions, launchOptions (in that order, before any mirror frame).
    let sessions = svc.current_sessions().await;
    svc.mark_sessions_sent(conn_id, &sessions);
    let (presets, workspaces) = svc
        .backend()
        .map(|b| b.launch_options())
        .unwrap_or_default();
    send_now(
        &mut ws_tx,
        &ServerMsg::Hello {
            protocol: PROTOCOL_VERSION,
            machine_name: svc.machine_name(),
        },
    )
    .await;
    send_now(&mut ws_tx, &ServerMsg::Sessions { sessions }).await;
    send_now(
        &mut ws_tx,
        &ServerMsg::LaunchOptions {
            presets,
            workspaces,
        },
    )
    .await;

    let last_activity = Arc::new(Mutex::new(Instant::now()));
    let last_activity_writer = Arc::clone(&last_activity);
    let svc_writer = Arc::clone(&svc);
    let mut writer_shutdown = shutdown_rx.clone();
    let mut writer_kill = kill_rx.clone();
    // Weak: the writer must not keep its own channel open after the reader is gone.
    let weak_tx = tx.downgrade();

    let writer_task = tokio::spawn(async move {
        let mut ping_interval = tokio::time::interval(PING_INTERVAL);
        ping_interval.tick().await;
        loop {
            tokio::select! {
                _ = writer_shutdown.changed() => {
                    let _ = ws_tx.send(Message::Close(None)).await;
                    break;
                }
                _ = writer_kill.changed() => {
                    let _ = ws_tx.send(Message::Close(None)).await;
                    break;
                }
                maybe_msg = rx.recv() => {
                    let Some(msg) = maybe_msg else { break };
                    if feed(&mut ws_tx, &msg).await.is_err() {
                        break;
                    }
                    let mut failed = false;
                    while let Ok(next) = rx.try_recv() {
                        if feed(&mut ws_tx, &next).await.is_err() {
                            failed = true;
                            break;
                        }
                    }
                    if failed || ws_tx.flush().await.is_err() {
                        break;
                    }
                    if rx.is_empty() {
                        let lagged = svc_writer.mirror().take_lagged(conn_id);
                        if let (false, Some(own_tx)) = (lagged.is_empty(), weak_tx.upgrade()) {
                            for sid in lagged {
                                svc_writer.mirror().subscribe(conn_id, own_tx.clone(), &sid).await;
                            }
                        }
                    }
                }
                _ = ping_interval.tick() => {
                    let silent = last_activity_writer
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .elapsed();
                    if silent >= SILENCE_TIMEOUT {
                        let _ = ws_tx.send(Message::Close(None)).await;
                        break;
                    }
                    if ws_tx.send(Message::Ping(Default::default())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    loop {
        if *shutdown_rx.borrow() || *kill_rx.borrow() {
            break;
        }
        let frame = tokio::select! {
            _ = shutdown_rx.changed() => break,
            _ = kill_rx.changed() => break,
            next = tokio::time::timeout(SILENCE_TIMEOUT, ws_rx.next()) => match next {
                Ok(Some(Ok(frame))) => frame,
                _ => break,
            },
        };
        *last_activity.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();

        match frame {
            Message::Text(text) => {
                if text.len() > MAX_CLIENT_FRAME_BYTES {
                    let _ = tx.try_send(ServerMsg::Error {
                        message: "Frame exceeds 64 KB limit".to_string(),
                    });
                    break;
                }
                match serde_json::from_str::<ClientMsg>(text.as_str()) {
                    Ok(msg) => handle_client_msg(&svc, conn_id, &tx, msg).await,
                    Err(err) => {
                        let _ = tx.try_send(ServerMsg::Error {
                            message: format!("Invalid client message: {err}"),
                        });
                    }
                }
            }
            Message::Binary(bytes) => {
                if bytes.len() > MAX_CLIENT_FRAME_BYTES {
                    break;
                }
            }
            Message::Ping(_) | Message::Pong(_) => {}
            Message::Close(_) => break,
        }
    }

    svc.unregister_connection(conn_id);
    drop(tx);
    // The writer exits once every sender is gone, on shutdown or on the kill switch.
    let _ = writer_task.await;
}

async fn feed(ws_tx: &mut WsSink, msg: &ServerMsg) -> Result<(), ()> {
    let Ok(payload) = serde_json::to_string(msg) else {
        return Ok(());
    };
    ws_tx
        .feed(Message::Text(payload.into()))
        .await
        .map_err(|_| ())
}

fn result_msg(request_id: String, res: Result<Option<String>, String>) -> ServerMsg {
    match res {
        Ok(session_id) => ServerMsg::Result {
            request_id,
            ok: true,
            error: None,
            session_id,
        },
        Err(error) => ServerMsg::Result {
            request_id,
            ok: false,
            error: Some(error),
            session_id: None,
        },
    }
}

async fn handle_client_msg(
    svc: &Arc<MobileService>,
    conn_id: u64,
    tx: &mpsc::Sender<ServerMsg>,
    msg: ClientMsg,
) {
    let Some(backend) = svc.backend() else {
        let _ = tx.try_send(ServerMsg::Error {
            message: "Velox is still starting".to_string(),
        });
        return;
    };
    match msg {
        ClientMsg::Auth { .. } => {}
        ClientMsg::Subscribe { session_id } => {
            svc.mirror().subscribe(conn_id, tx.clone(), &session_id).await;
        }
        ClientMsg::Unsubscribe { session_id } => {
            svc.mirror().unsubscribe(conn_id, &session_id);
        }
        ClientMsg::Input {
            session_id,
            data_b64,
        } => {
            let bytes = match BASE64.decode(data_b64.as_bytes()) {
                Ok(b) if !b.is_empty() && b.len() <= MAX_INPUT_BYTES => b,
                Ok(_) => {
                    let _ = tx.try_send(ServerMsg::Error {
                        message: format!("Input must be 1..={MAX_INPUT_BYTES} bytes"),
                    });
                    return;
                }
                Err(_) => {
                    let _ = tx.try_send(ServerMsg::Error {
                        message: "Input is not valid base64".to_string(),
                    });
                    return;
                }
            };
            if let Err(err) = backend.write_input(&session_id, &bytes) {
                let _ = tx.try_send(ServerMsg::Error { message: err });
            }
        }
        ClientMsg::SendPrompt {
            request_id,
            session_id,
            text,
        } => {
            if text.trim().is_empty() || text.len() > MAX_PROMPT_BYTES {
                let _ = tx.try_send(result_msg(
                    request_id,
                    Err(format!("Prompt must be 1..={MAX_PROMPT_BYTES} bytes")),
                ));
                return;
            }
            let tx = tx.clone();
            tokio::spawn(async move {
                let res = backend.send_prompt(session_id, text).await.map(|_| None);
                let _ = tx.send(result_msg(request_id, res)).await;
            });
        }
        ClientMsg::Wake {
            request_id,
            session_id,
        } => {
            spawn_blocking_request(svc, tx, request_id, move || {
                backend.wake(&session_id).map(|_| None)
            });
        }
        ClientMsg::Sleep {
            request_id,
            session_id,
        } => {
            spawn_blocking_request(svc, tx, request_id, move || {
                backend.sleep(&session_id).map(|_| None)
            });
        }
        ClientMsg::CreateSession {
            request_id,
            preset_id,
            workspace_path,
            title,
        } => {
            spawn_blocking_request(svc, tx, request_id, move || {
                let (presets, workspaces) = backend.launch_options();
                let Some(ws) = workspaces
                    .iter()
                    .find(|w| w.path.eq_ignore_ascii_case(workspace_path.trim()))
                else {
                    return Err("Workspace is not one of the offered workspaces".to_string());
                };
                if !presets.iter().any(|p| p.id == preset_id) {
                    return Err("Unknown agent preset".to_string());
                }
                let title = title
                    .map(|t| t.chars().filter(|c| !c.is_control()).take(80).collect::<String>())
                    .filter(|t| !t.trim().is_empty());
                backend.create(&preset_id, &ws.path, title).map(Some)
            });
        }
    }
}

fn spawn_blocking_request<F>(
    svc: &Arc<MobileService>,
    tx: &mpsc::Sender<ServerMsg>,
    request_id: String,
    work: F,
) where
    F: FnOnce() -> Result<Option<String>, String> + Send + 'static,
{
    let tx = tx.clone();
    let svc = Arc::clone(svc);
    tokio::spawn(async move {
        let res = tokio::task::spawn_blocking(work)
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        let _ = tx.send(result_msg(request_id, res)).await;
        svc.nudge();
    });
}

#[cfg(test)]
mod tests;
