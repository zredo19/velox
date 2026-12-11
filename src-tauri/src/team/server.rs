//! Team `iroh` QUIC server accept loop (accepting side: publisher/executor).

use crate::team::framing::{read_frame, write_frame, FrameError};
use crate::team::hub::TeamHub;
use crate::team::protocol::{
    ClientMsg, ServerMsg, MAX_CLIENT_FRAME_BYTES, MAX_SERVER_FRAME_BYTES, PROTOCOL_VERSION,
};
use iroh::endpoint::{Incoming, VarInt};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::{JoinHandle, JoinSet};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const CONN_CHANNEL_CAPACITY: usize = 256;

/// QUIC application error codes used when closing peer connections.
pub const CLOSE_CODE_OK: u32 = 0;
pub const CLOSE_CODE_UNAUTHORIZED: u32 = 401;
pub const CLOSE_CODE_REVOKED: u32 = 403;
pub const CLOSE_CODE_TIMEOUT: u32 = 408;

/// Spawns the inbound `iroh::Endpoint` accept loop until `shutdown_rx` resolves or the endpoint
/// closes.
pub fn spawn_accept_loop(
    endpoint: iroh::Endpoint,
    hub: Arc<TeamHub>,
    mut shutdown_rx: oneshot::Receiver<()>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let (conn_shutdown_tx, conn_shutdown_rx) = watch::channel(false);
        let mut active_conns: JoinSet<()> = JoinSet::new();

        loop {
            while active_conns.try_join_next().is_some() {}

            tokio::select! {
                _ = &mut shutdown_rx => break,
                maybe_incoming = endpoint.accept() => {
                    let Some(incoming) = maybe_incoming else {
                        break;
                    };
                    let conn_hub = Arc::clone(&hub);
                    let conn_shutdown = conn_shutdown_rx.clone();
                    active_conns.spawn(async move {
                        handle_incoming(incoming, conn_hub, conn_shutdown).await;
                    });
                }
            }
        }

        let _ = conn_shutdown_tx.send(true);
        let drain = async {
            while active_conns.join_next().await.is_some() {}
        };
        let _ = tokio::time::timeout(Duration::from_secs(2), drain).await;
    })
}

async fn handle_incoming(
    incoming: Incoming,
    hub: Arc<TeamHub>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let conn = tokio::select! {
        _ = shutdown_rx.changed() => return,
        res = tokio::time::timeout(HANDSHAKE_TIMEOUT, incoming) => match res {
            Ok(Ok(conn)) => conn,
            Ok(Err(err)) => {
                tracing::debug!(%err, "Inbound iroh QUIC handshake failed");
                return;
            }
            Err(_) => {
                tracing::debug!("Inbound iroh QUIC handshake timed out");
                return;
            }
        }
    };

    let remote_id = conn.remote_id();
    let Some(verified_peer) = hub.resolve_allowed_peer_by_id(remote_id) else {
        tracing::warn!(
            remote_id = %remote_id.fmt_short(),
            "Rejecting unauthorized inbound iroh peer (not in config.team.peers)"
        );
        conn.close(VarInt::from_u32(CLOSE_CODE_UNAUTHORIZED), b"peer not allowlisted");
        return;
    };

    let (mut send, mut recv) = tokio::select! {
        _ = shutdown_rx.changed() => {
            conn.close(VarInt::from_u32(CLOSE_CODE_OK), b"server shutting down");
            return;
        }
        res = tokio::time::timeout(HANDSHAKE_TIMEOUT, conn.accept_bi()) => match res {
            Ok(Ok(streams)) => streams,
            Ok(Err(err)) => {
                tracing::debug!(
                    remote_id = %remote_id.fmt_short(),
                    %err,
                    "Failed to accept bidirectional stream from peer"
                );
                return;
            }
            Err(_) => {
                tracing::debug!(
                    remote_id = %remote_id.fmt_short(),
                    "Timed out waiting for initial client stream"
                );
                conn.close(VarInt::from_u32(CLOSE_CODE_TIMEOUT), b"stream handshake timeout");
                return;
            }
        }
    };

    let (tx, mut rx) = mpsc::channel::<ServerMsg>(CONN_CHANNEL_CAPACITY);
    let (revoke_tx, mut revoke_rx) = watch::channel(false);
    let Some((conn_id, initial_local_fc)) =
        hub.register_connection(tx.clone(), remote_id, verified_peer, revoke_tx)
    else {
        conn.close(VarInt::from_u32(CLOSE_CODE_UNAUTHORIZED), b"peer not allowlisted");
        return;
    };

    let _ = tx.try_send(ServerMsg::Hello {
        protocol: PROTOCOL_VERSION,
        peer_name: hub.display_name(),
        full_control: initial_local_fc,
    });
    let _ = tx.try_send(ServerMsg::FullControl {
        enabled: initial_local_fc,
    });
    let _ = tx.try_send(ServerMsg::Sessions {
        sessions: hub.shared_sessions_for_full_control(false),
    });

    let hub_writer = Arc::clone(&hub);
    let mut writer_shutdown = shutdown_rx.clone();
    let mut writer_revoke = revoke_rx.clone();

    let writer_task = tokio::spawn(async move {
        loop {
            if *writer_shutdown.borrow() || *writer_revoke.borrow() {
                break;
            }
            tokio::select! {
                _ = writer_shutdown.changed() => break,
                _ = writer_revoke.changed() => break,
                maybe_msg = rx.recv() => {
                    let Some(msg) = maybe_msg else {
                        break;
                    };
                    if write_frame(&mut send, &msg, MAX_SERVER_FRAME_BYTES).await.is_err() {
                        break;
                    }
                    while let Ok(next_msg) = rx.try_recv() {
                        if write_frame(&mut send, &next_msg, MAX_SERVER_FRAME_BYTES).await.is_err() {
                            return;
                        }
                    }
                    if rx.is_empty() {
                        hub_writer.flush_lagged_resubscribes(conn_id).await;
                    }
                }
            }
        }
        let _ = send.finish();
    });

    let mut close_code: Option<(u32, &'static [u8])> = None;

    loop {
        if *shutdown_rx.borrow() {
            close_code = Some((CLOSE_CODE_OK, b"server shutting down"));
            break;
        }
        if *revoke_rx.borrow() {
            close_code = Some((CLOSE_CODE_REVOKED, b"peer revoked"));
            break;
        }

        let frame = tokio::select! {
            _ = shutdown_rx.changed() => {
                close_code = Some((CLOSE_CODE_OK, b"server shutting down"));
                break;
            }
            _ = revoke_rx.changed() => {
                close_code = Some((CLOSE_CODE_REVOKED, b"peer revoked"));
                break;
            }
            res = read_frame::<ClientMsg>(&mut recv, MAX_CLIENT_FRAME_BYTES) => res,
        };

        match frame {
            Ok(Some(ClientMsg::Hello {
                protocol,
                peer_name,
                full_control,
            })) => {
                if protocol != PROTOCOL_VERSION {
                    let _ = tx.try_send(ServerMsg::Error {
                        message: format!(
                            "Protocol mismatch: expected {PROTOCOL_VERSION}, got {protocol}"
                        ),
                    });
                    break;
                }
                hub.handle_client_hello(conn_id, peer_name, full_control);
            }
            Ok(Some(ClientMsg::FullControl { enabled })) => {
                hub.handle_client_full_control(conn_id, enabled);
            }
            Ok(Some(ClientMsg::Subscribe { session_id })) => {
                hub.handle_subscribe(conn_id, &session_id).await;
            }
            Ok(Some(ClientMsg::Unsubscribe { session_id })) => {
                hub.handle_unsubscribe(conn_id, &session_id);
            }
            Ok(Some(ClientMsg::TerminalInput {
                session_id,
                data_b64,
            })) => {
                hub.handle_terminal_input(conn_id, session_id, data_b64);
            }
            Ok(Some(ClientMsg::TaskRequest {
                request_id,
                session_id,
                from_session,
                text,
            })) => {
                hub.handle_incoming_task(conn_id, request_id, session_id, from_session, text);
            }
            Ok(Some(ClientMsg::ReadRequest {
                request_id,
                session_id,
                max_lines,
            })) => {
                hub.handle_read_request(conn_id, request_id, session_id, max_lines)
                    .await;
            }
            Ok(None) => break,
            Err(FrameError::TooLarge { .. }) => {
                let _ = tx.try_send(ServerMsg::Error {
                    message: "Frame exceeds 64 KB limit".to_string(),
                });
                break;
            }
            Err(FrameError::Deserialize(err)) => {
                let _ = tx.try_send(ServerMsg::Error {
                    message: format!("Invalid client message: {err}"),
                });
            }
            Err(err) => {
                tracing::debug!(
                    conn_id,
                    remote_id = %remote_id.fmt_short(),
                    %err,
                    "Team iroh client stream ended"
                );
                break;
            }
        }
    }

    hub.unregister_connection(conn_id);
    drop(tx);
    let _ = writer_task.await;
    if let Some((code, reason)) = close_code {
        conn.close(VarInt::from_u32(code), reason);
    }
}
