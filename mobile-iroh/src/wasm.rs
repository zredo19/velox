//! WebAssembly bindings implementing the Velox Mobile iroh client contract.

use crate::framing::{
    read_json_frame, write_json_frame, MAX_RECV_FRAME_BYTES, MAX_SEND_FRAME_BYTES,
};
use crate::identity::{build_target_addr, parse_or_generate_secret_key, secret_key_to_hex};
use crate::MOBILE_ALPN;
use iroh::address_lookup::PkarrResolver;
use iroh::endpoint::{presets, Connection, RecvStream, SendStream};
use iroh::{Endpoint, RelayMode};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Mutex;
use wasm_bindgen::prelude::*;

const CLOSE_CODE_NORMAL: u32 = 0;
const CLOSE_CODE_PROTOCOL_ERROR: u32 = 1;

fn js_error(msg: impl std::fmt::Display) -> JsValue {
    js_sys::Error::new(&msg.to_string()).into()
}

/// Browser-side iroh endpoint managing outbound connections to a Velox desktop host.
#[wasm_bindgen]
pub struct VeloxIrohClient {
    endpoint: Endpoint,
}

#[wasm_bindgen]
impl VeloxIrohClient {
    /// Creates and binds an iroh endpoint backed by n0 relays and HTTPS pkarr lookup.
    ///
    /// If `secret_key_hex` is omitted or blank, a fresh Ed25519 keypair is generated.
    /// Call `secretKeyHex()` to persist the key across reloads in `localStorage`.
    pub async fn create(secret_key_hex: Option<String>) -> Result<VeloxIrohClient, JsValue> {
        let secret_key = parse_or_generate_secret_key(secret_key_hex.as_deref()).map_err(js_error)?;

        // Use Minimal + PkarrResolver (read-only lookup over HTTPS) + default n0 relays:
        // mobile clients only dial out, so they do not need to publish their own address
        // to the public pkarr relay.
        let endpoint = Endpoint::builder(presets::Minimal)
            .secret_key(secret_key)
            .address_lookup(PkarrResolver::n0_dns())
            .relay_mode(RelayMode::Default)
            .bind()
            .await
            .map_err(|err| js_error(format!("failed to bind iroh endpoint: {err}")))?;

        Ok(VeloxIrohClient { endpoint })
    }

    /// Returns this client's 64-character lowercase hex Ed25519 secret key.
    #[wasm_bindgen(js_name = secretKeyHex)]
    pub fn secret_key_hex(&self) -> String {
        secret_key_to_hex(self.endpoint.secret_key())
    }

    /// Returns this client's public `EndpointId` string.
    #[wasm_bindgen(js_name = endpointId)]
    pub fn endpoint_id(&self) -> String {
        self.endpoint.id().to_string()
    }

    /// Connects to a Velox desktop PC by `EndpointId` (and optional home `relayUrl` hint)
    /// over ALPN `velox/mobile/1` and opens one bidirectional framed JSON stream.
    pub async fn connect(
        &self,
        pc_endpoint_id: String,
        relay_url: Option<String>,
    ) -> Result<VeloxIrohStream, JsValue> {
        let target =
            build_target_addr(&pc_endpoint_id, relay_url.as_deref()).map_err(js_error)?;

        let conn = self
            .endpoint
            .connect(target, MOBILE_ALPN)
            .await
            .map_err(|err| js_error(format!("failed to connect to desktop peer: {err}")))?;

        let (send, recv) = conn.open_bi().await.map_err(|err| {
            conn.close(CLOSE_CODE_PROTOCOL_ERROR.into(), b"open_bi failed");
            js_error(format!("failed to open bidirectional stream: {err}"))
        })?;

        Ok(VeloxIrohStream {
            conn,
            send: Arc::new(Mutex::new(send)),
            recv: Arc::new(Mutex::new(recv)),
            closed: Arc::new(AtomicBool::new(false)),
        })
    }

    /// Gracefully closes the underlying iroh endpoint and any active connections.
    pub async fn close(&self) {
        self.endpoint.close().await;
    }
}

/// Framed bidirectional JSON stream over a single iroh QUIC connection.
///
/// `send`, `recv`, and `close` all take `&self` with independent send/recv locks so
/// JavaScript callers can concurrently await `recv()` while calling `send()` or `close()`.
#[wasm_bindgen]
pub struct VeloxIrohStream {
    conn: Connection,
    send: Arc<Mutex<SendStream>>,
    recv: Arc<Mutex<RecvStream>>,
    closed: Arc<AtomicBool>,
}

#[wasm_bindgen]
impl VeloxIrohStream {
    /// Sends one UTF-8 JSON message prefixed with its 4-byte big-endian length.
    ///
    /// Rejects empty, invalid JSON, or payloads larger than 64 KiB before writing.
    pub async fn send(&self, json: String) -> Result<(), JsValue> {
        if self.closed.load(Ordering::Acquire) {
            return Err(js_error("stream is closed"));
        }
        let mut send = self.send.lock().await;
        write_json_frame(&mut send, &json, MAX_SEND_FRAME_BYTES)
            .await
            .map_err(js_error)
    }

    /// Receives the next length-prefixed JSON frame (up to 4 MiB).
    ///
    /// Resolves to `undefined` (`None`) on clean stream EOF or local `close()`.
    /// Closes the underlying connection if the peer sends an out-of-range or malformed frame.
    pub async fn recv(&self) -> Result<Option<String>, JsValue> {
        let mut recv = self.recv.lock().await;
        match read_json_frame(&mut recv, MAX_RECV_FRAME_BYTES).await {
            Ok(frame) => Ok(frame),
            Err(err) => {
                if self.closed.load(Ordering::Acquire) {
                    return Ok(None);
                }
                if err.should_close_connection() {
                    self.closed.store(true, Ordering::Release);
                    self.conn
                        .close(CLOSE_CODE_PROTOCOL_ERROR.into(), b"invalid frame");
                }
                Err(js_error(err))
            }
        }
    }

    /// Closes the underlying QUIC connection immediately.
    pub fn close(&self) {
        if !self.closed.swap(true, Ordering::AcqRel) {
            self.conn.close(CLOSE_CODE_NORMAL.into(), b"client closed");
        }
    }
}

impl Drop for VeloxIrohStream {
    fn drop(&mut self) {
        self.close();
    }
}
