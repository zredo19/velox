//! Remote access for the phone: a dedicated iroh endpoint (independent from the team's) that
//! speaks the same session protocol as the WebSocket, framed as 4-byte big-endian length + JSON.
//!
//! First frame from the phone (within 5 s): `pair` (one reply, then close) or `auth` (then the
//! regular session). The remote EndpointId is the phone's identity for rate limiting and for the
//! device binding.

use crate::domain::config::{velox_config_dir, MobileConfig};
use crate::mobile::devices::PairKey;
use crate::mobile::protocol::{
    RemoteFirst, RemotePairReply, ServerMsg, MAX_CLIENT_FRAME_BYTES, MAX_SERVER_FRAME_BYTES,
    MOBILE_ALPN,
};
use crate::mobile::server::AUTH_TIMEOUT;
use crate::mobile::service::{MobileService, RemoteStatus};
use crate::mobile::session::{run_session, FrameReader, FrameWriter, ReadEvent, SessionOpts};
use crate::team::framing::{read_frame, write_frame, FrameError};
use crate::team::identity::load_or_create_secret_key;
use futures_util::StreamExt;
use iroh::endpoint::{presets, Incoming, QuicTransportConfig, RecvStream, SendStream, VarInt};
use iroh::{Endpoint, RelayMode, RelayUrl, Watcher};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{oneshot, watch};
use tokio::task::{JoinHandle, JoinSet};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
/// Simultaneous iroh connections (authenticated or not); more are refused on arrival.
pub const MAX_REMOTE_CONNECTIONS: usize = 32;
const MAX_PAIR_REPLY_BYTES: usize = 4 * 1024;
const CLOSE_OK: u32 = 0;
const CLOSE_BAD_REQUEST: u32 = 400;
const CLOSE_UNAUTHORIZED: u32 = 401;

/// Secret key of the phone endpoint (`<config dir>/mobile_key`), separate from `team.key`.
pub fn mobile_key_path() -> PathBuf {
    velox_config_dir().join("mobile_key")
}

/// How the endpoint reaches the network. Tests use an in-process profile without relays.
#[derive(Clone)]
pub(crate) enum RemoteProfile {
    Production { key_path: PathBuf },
    /// Never start the endpoint (default in unit tests so they stay offline).
    Off,
    #[cfg(test)]
    LocalTest {
        lookup: iroh::address_lookup::memory::MemoryLookup,
        key_path: PathBuf,
    },
}

fn quic_transport_config() -> QuicTransportConfig {
    let mut builder =
        QuicTransportConfig::builder().keep_alive_interval(Duration::from_secs(10));
    if let Ok(idle) = Duration::from_secs(30).try_into() {
        builder = builder.max_idle_timeout(Some(idle));
    }
    builder.build()
}

async fn bind_endpoint(cfg: &MobileConfig, profile: &RemoteProfile) -> Result<Endpoint, String> {
    let load_key = |path: &PathBuf| {
        load_or_create_secret_key(path).map_err(|e| format!("Phone identity key unavailable: {e}"))
    };
    match profile {
        RemoteProfile::Off => Err("Remote access is disabled in this build".to_string()),
        RemoteProfile::Production { key_path } => {
            let mut builder = Endpoint::builder(presets::N0)
                .secret_key(load_key(key_path)?)
                .alpns(vec![MOBILE_ALPN.to_vec()])
                .transport_config(quic_transport_config());
            let relay = cfg.relay_url.trim();
            if !relay.is_empty() {
                let relay_url: RelayUrl = relay
                    .parse()
                    .map_err(|err| format!("Invalid custom relay URL '{relay}': {err}"))?;
                builder = builder.relay_mode(RelayMode::custom([relay_url]));
            }
            builder
                .bind()
                .await
                .map_err(|err| format!("Failed to bind iroh endpoint: {err}"))
        }
        #[cfg(test)]
        RemoteProfile::LocalTest { lookup, key_path } => {
            let ep = Endpoint::builder(presets::Minimal)
                .secret_key(load_key(key_path)?)
                .alpns(vec![MOBILE_ALPN.to_vec()])
                .relay_mode(RelayMode::Disabled)
                .clear_ip_transports()
                .bind_addr((std::net::Ipv4Addr::LOCALHOST, 0))
                .map_err(|err| format!("Failed to configure loopback bind address: {err}"))?
                .address_lookup(lookup.clone())
                .transport_config(quic_transport_config())
                .bind()
                .await
                .map_err(|err| format!("Failed to bind local test endpoint: {err}"))?;
            lookup.set_endpoint_info(ep.addr());
            Ok(ep)
        }
    }
}

/// Starts the endpoint and its accept loop; runs until `shutdown_rx` resolves.
pub(crate) fn spawn_remote(
    svc: Arc<MobileService>,
    cfg: MobileConfig,
    profile: RemoteProfile,
    max_conns: usize,
    shutdown_rx: oneshot::Receiver<()>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut shutdown_rx = shutdown_rx;
        svc.set_remote_status(RemoteStatus {
            state: "starting",
            ..RemoteStatus::default()
        });
        let endpoint = match bind_endpoint(&cfg, &profile).await {
            Ok(ep) => ep,
            Err(err) => {
                tracing::warn!(%err, "Mobile iroh endpoint failed to start");
                svc.set_remote_status(RemoteStatus {
                    state: "error",
                    error: Some(err),
                    ..RemoteStatus::default()
                });
                let _ = shutdown_rx.await;
                return;
            }
        };
        let endpoint_id = endpoint.id().to_string();
        tracing::info!(endpoint_id = %endpoint.id().fmt_short(), "Mobile iroh endpoint ready");
        svc.set_remote_status(RemoteStatus {
            state: "online",
            endpoint_id: Some(endpoint_id.clone()),
            ..RemoteStatus::default()
        });

        // Keep the home relay in the status (it goes into the pairing link).
        let relay_task = {
            let svc = Arc::clone(&svc);
            let ep = endpoint.clone();
            tokio::spawn(async move {
                let mut stream = ep.home_relay_status().stream();
                while let Some(relays) = stream.next().await {
                    let home = relays
                        .iter()
                        .find(|r| r.is_connected())
                        .map(|r| r.url().to_string());
                    svc.set_remote_home_relay(home);
                }
            })
        };

        let (conn_shutdown_tx, conn_shutdown_rx) = watch::channel(false);
        let mut active: JoinSet<()> = JoinSet::new();
        let slots = Arc::new(tokio::sync::Semaphore::new(max_conns));
        loop {
            while active.try_join_next().is_some() {}
            tokio::select! {
                _ = &mut shutdown_rx => break,
                maybe = endpoint.accept() => {
                    let Some(incoming) = maybe else { break };
                    let Ok(permit) = Arc::clone(&slots).try_acquire_owned() else {
                        tracing::debug!("Refusing iroh connection: too many simultaneous phones");
                        incoming.refuse();
                        continue;
                    };
                    let svc = Arc::clone(&svc);
                    let conn_shutdown = conn_shutdown_rx.clone();
                    active.spawn(async move {
                        let _permit = permit;
                        handle_incoming(incoming, svc, conn_shutdown).await;
                    });
                }
            }
        }
        relay_task.abort();
        let _ = conn_shutdown_tx.send(true);
        let drain = async { while active.join_next().await.is_some() {} };
        let _ = tokio::time::timeout(Duration::from_secs(2), drain).await;
        endpoint.close().await;
    })
}

async fn finish_and_wait(send: &mut SendStream) {
    let _ = send.finish();
    let _ = tokio::time::timeout(Duration::from_secs(2), send.stopped()).await;
}

async fn reply_error(send: &mut SendStream, message: &str) {
    let _ = write_frame(
        send,
        &ServerMsg::Error {
            message: message.to_string(),
        },
        MAX_PAIR_REPLY_BYTES,
    )
    .await;
    finish_and_wait(send).await;
}

async fn handle_incoming(
    incoming: Incoming,
    svc: Arc<MobileService>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let conn = tokio::select! {
        _ = shutdown_rx.changed() => return,
        res = tokio::time::timeout(HANDSHAKE_TIMEOUT, incoming) => match res {
            Ok(Ok(conn)) => conn,
            _ => return,
        }
    };
    let remote_key = conn.remote_id().to_string();

    let deadline = tokio::time::Instant::now() + AUTH_TIMEOUT;
    let Ok(Ok((mut send, mut recv))) = tokio::time::timeout_at(deadline, conn.accept_bi()).await
    else {
        conn.close(VarInt::from_u32(CLOSE_BAD_REQUEST), b"no stream");
        return;
    };
    let first = tokio::time::timeout_at(
        deadline,
        read_frame::<RemoteFirst>(&mut recv, MAX_CLIENT_FRAME_BYTES),
    )
    .await;
    let first = match first {
        Ok(Ok(Some(first))) => first,
        Ok(Err(FrameError::Deserialize(_))) => {
            reply_error(&mut send, "First frame must be pair or auth").await;
            conn.close(VarInt::from_u32(CLOSE_BAD_REQUEST), b"bad first frame");
            return;
        }
        _ => {
            conn.close(VarInt::from_u32(CLOSE_BAD_REQUEST), b"no first frame");
            return;
        }
    };

    match first {
        RemoteFirst::Pair { code, device_name } => {
            let reply = match svc.pair(
                &code,
                &device_name,
                PairKey::Endpoint(remote_key.clone()),
                Some(remote_key),
            ) {
                Ok(token) => RemotePairReply::Paired {
                    token,
                    machine_name: svc.machine_name(),
                },
                Err(failure) => RemotePairReply::PairError {
                    code: failure.code().to_string(),
                    message: match failure.code() {
                        "rateLimited" => "Too many attempts, try again in a minute",
                        "expired" => "The pairing code expired",
                        "noPairing" => "Pairing is not open on the PC",
                        _ => "Wrong pairing code",
                    }
                    .to_string(),
                },
            };
            let _ = write_frame(&mut send, &reply, MAX_PAIR_REPLY_BYTES).await;
            finish_and_wait(&mut send).await;
            conn.close(VarInt::from_u32(CLOSE_OK), b"paired");
        }
        RemoteFirst::Auth { token } => {
            let Some(device_id) = svc.devices.verify(&token) else {
                reply_error(&mut send, "Invalid device token").await;
                conn.close(VarInt::from_u32(CLOSE_UNAUTHORIZED), b"invalid token");
                return;
            };
            if let Some(bound) = svc.devices.endpoint_id_of(&device_id) {
                if bound != remote_key {
                    reply_error(&mut send, "Device is bound to another endpoint").await;
                    conn.close(VarInt::from_u32(CLOSE_UNAUTHORIZED), b"endpoint mismatch");
                    return;
                }
            }
            run_session(
                Arc::clone(&svc),
                device_id,
                IrohReader(recv),
                IrohWriter(send),
                shutdown_rx,
                // QUIC keep-alive and idle timeout cover liveness; phones may be quiet for long.
                SessionOpts {
                    ping_interval: None,
                    silence_timeout: None,
                },
            )
            .await;
            conn.close(VarInt::from_u32(CLOSE_OK), b"bye");
        }
    }
}

struct IrohReader(RecvStream);

impl FrameReader for IrohReader {
    async fn next(&mut self) -> ReadEvent {
        match read_frame::<crate::mobile::protocol::ClientMsg>(&mut self.0, MAX_CLIENT_FRAME_BYTES)
            .await
        {
            Ok(Some(msg)) => ReadEvent::Msg(msg),
            Ok(None) => ReadEvent::Closed,
            Err(FrameError::TooLarge { .. }) => ReadEvent::TooLarge { notify: true },
            Err(FrameError::Deserialize(err)) => {
                ReadEvent::Invalid(format!("Invalid client message: {err}"))
            }
            Err(_) => ReadEvent::Closed,
        }
    }
}

struct IrohWriter(SendStream);

impl FrameWriter for IrohWriter {
    async fn feed(&mut self, msg: &ServerMsg) -> Result<(), ()> {
        match write_frame(&mut self.0, msg, MAX_SERVER_FRAME_BYTES).await {
            Ok(()) => Ok(()),
            // Too big to send: drop this frame, keep the connection.
            Err(FrameError::TooLarge { .. }) | Err(FrameError::Serialize(_)) => Ok(()),
            Err(_) => Err(()),
        }
    }

    async fn flush(&mut self) -> Result<(), ()> {
        Ok(())
    }

    async fn ping(&mut self) -> Result<(), ()> {
        Ok(())
    }

    async fn close(&mut self) {
        finish_and_wait(&mut self.0).await;
    }

    async fn finish(&mut self) {
        finish_and_wait(&mut self.0).await;
    }
}
