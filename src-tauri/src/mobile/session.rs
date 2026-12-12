//! Transport-agnostic phone session: handshake (`hello`, `sessions`, `launchOptions`), the writer
//! task and the `ClientMsg` dispatcher. Used by the WebSocket handler and the iroh handler, which
//! only provide a [`FrameReader`] / [`FrameWriter`] pair.

use crate::mobile::protocol::{
    ClientMsg, ServerMsg, MAX_INPUT_BYTES, MAX_PROMPT_BYTES, PROTOCOL_VERSION,
};
use crate::mobile::service::MobileService;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, watch};

pub(crate) const PING_INTERVAL: Duration = Duration::from_secs(20);
pub(crate) const SILENCE_TIMEOUT: Duration = Duration::from_secs(60);
const CONN_CHANNEL_CAPACITY: usize = 256;

/// What the transport read from the phone.
pub(crate) enum ReadEvent {
    Msg(ClientMsg),
    /// A frame that is not a valid `ClientMsg`: the phone gets an `error` frame.
    Invalid(String),
    /// A frame above the limit. `notify`: tell the phone before closing.
    TooLarge { notify: bool },
    /// Transport-level traffic (pings, pongs, ignored binary): counts as activity.
    Skip,
    Closed,
}

pub(crate) trait FrameReader: Send + 'static {
    fn next(&mut self) -> impl Future<Output = ReadEvent> + Send;
}

pub(crate) trait FrameWriter: Send + 'static {
    /// Queues one frame (no flush).
    fn feed(&mut self, msg: &ServerMsg) -> impl Future<Output = Result<(), ()>> + Send;
    fn flush(&mut self) -> impl Future<Output = Result<(), ()>> + Send;
    /// Transport keep-alive ping (no-op where the transport has its own).
    fn ping(&mut self) -> impl Future<Output = Result<(), ()>> + Send;
    /// Polite close requested by Velox (shutdown, revoked device, silence).
    fn close(&mut self) -> impl Future<Output = ()> + Send;
    /// Called once when the writer task ends, whatever the reason.
    fn finish(&mut self) -> impl Future<Output = ()> + Send;
}

/// Per-transport timing. `None` = the transport handles it itself.
pub(crate) struct SessionOpts {
    pub ping_interval: Option<Duration>,
    pub silence_timeout: Option<Duration>,
}

async fn send_now<W: FrameWriter>(writer: &mut W, msg: &ServerMsg) {
    if writer.feed(msg).await.is_ok() {
        let _ = writer.flush().await;
    }
}

/// Runs an authenticated phone session until it ends. `device_id` is already verified.
pub(crate) async fn run_session<R: FrameReader, W: FrameWriter>(
    svc: Arc<MobileService>,
    device_id: String,
    mut reader: R,
    mut writer: W,
    mut shutdown_rx: watch::Receiver<bool>,
    opts: SessionOpts,
) {
    svc.devices.touch(&device_id);

    let (tx, mut rx) = mpsc::channel::<ServerMsg>(CONN_CHANNEL_CAPACITY);
    let (conn_id, mut kill_rx) = svc.register_connection(device_id, tx.clone());

    // Handshake: hello, sessions, launchOptions (in that order, before any mirror frame).
    let sessions = svc.current_sessions().await;
    svc.mark_sessions_sent(conn_id, &sessions);
    let (presets, workspaces) = svc
        .backend()
        .map(|b| b.launch_options())
        .unwrap_or_default();
    send_now(
        &mut writer,
        &ServerMsg::Hello {
            protocol: PROTOCOL_VERSION,
            machine_name: svc.machine_name(),
        },
    )
    .await;
    send_now(&mut writer, &ServerMsg::Sessions { sessions }).await;
    send_now(
        &mut writer,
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
    let ping_every = opts.ping_interval;
    let silence = opts.silence_timeout;

    let writer_task = tokio::spawn(async move {
        let mut ping_interval = ping_every.map(|d| {
            let mut i = tokio::time::interval(d);
            i.reset();
            i
        });
        loop {
            tokio::select! {
                _ = writer_shutdown.changed() => {
                    writer.close().await;
                    break;
                }
                _ = writer_kill.changed() => {
                    writer.close().await;
                    break;
                }
                maybe_msg = rx.recv() => {
                    let Some(msg) = maybe_msg else { break };
                    if writer.feed(&msg).await.is_err() {
                        break;
                    }
                    let mut failed = false;
                    while let Ok(next) = rx.try_recv() {
                        if writer.feed(&next).await.is_err() {
                            failed = true;
                            break;
                        }
                    }
                    if failed || writer.flush().await.is_err() {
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
                _ = async {
                    match ping_interval.as_mut() {
                        Some(i) => { i.tick().await; }
                        None => std::future::pending::<()>().await,
                    }
                } => {
                    if let Some(limit) = silence {
                        let idle = last_activity_writer
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .elapsed();
                        if idle >= limit {
                            writer.close().await;
                            break;
                        }
                    }
                    if writer.ping().await.is_err() {
                        break;
                    }
                }
            }
        }
        writer.finish().await;
    });

    loop {
        if *shutdown_rx.borrow() || *kill_rx.borrow() {
            break;
        }
        let event = tokio::select! {
            _ = shutdown_rx.changed() => break,
            _ = kill_rx.changed() => break,
            ev = async {
                match silence {
                    Some(limit) => tokio::time::timeout(limit, reader.next())
                        .await
                        .unwrap_or(ReadEvent::Closed),
                    None => reader.next().await,
                }
            } => ev,
        };
        if matches!(event, ReadEvent::Closed) {
            break;
        }
        *last_activity.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();

        match event {
            ReadEvent::Msg(msg) => handle_client_msg(&svc, conn_id, &tx, msg).await,
            ReadEvent::Invalid(message) => {
                let _ = tx.try_send(ServerMsg::Error { message });
            }
            ReadEvent::TooLarge { notify } => {
                if notify {
                    let _ = tx.try_send(ServerMsg::Error {
                        message: "Frame exceeds 64 KB limit".to_string(),
                    });
                }
                break;
            }
            ReadEvent::Skip => {}
            ReadEvent::Closed => break,
        }
    }

    svc.unregister_connection(conn_id);
    drop(tx);
    // The writer exits once every sender is gone, on shutdown or on the kill switch.
    let _ = writer_task.await;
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

