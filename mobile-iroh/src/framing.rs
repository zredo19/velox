//! Length-prefixed JSON framing over `iroh` QUIC streams.
//!
//! Wire format matches `src-tauri/src/team/framing.rs` and the Velox Mobile iroh protocol:
//! 4-byte big-endian unsigned payload length followed by UTF-8 JSON bytes.
//! Length headers are validated against the configured upper bound **before** allocating
//! the payload buffer.

use iroh::endpoint::{
    ConnectionError, ReadError, ReadExactError, RecvStream, SendStream, WriteError,
};
use serde::de::IgnoredAny;
use thiserror::Error;

/// Maximum outbound frame size from the mobile client to the desktop PC (64 KiB).
pub const MAX_SEND_FRAME_BYTES: usize = 64 * 1024;

/// Maximum inbound frame size from the desktop PC to the mobile client (4 MiB).
pub const MAX_RECV_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// Byte length of the big-endian frame length prefix.
pub const FRAME_HEADER_BYTES: usize = 4;

/// Errors returned while encoding, decoding, reading, or writing length-prefixed JSON frames.
#[derive(Debug, Error)]
pub enum FrameError {
    #[error("frame payload is not valid JSON: {0}")]
    InvalidJson(#[source] serde_json::Error),
    #[error("frame payload is not valid UTF-8: {0}")]
    InvalidUtf8(#[source] std::string::FromUtf8Error),
    #[error("frame size {len} bytes is outside allowed range 1..={max}")]
    OutOfRange { len: usize, max: usize },
    #[error("stream write error: {0}")]
    Write(#[source] WriteError),
    #[error("stream read error: {0}")]
    Read(#[source] ReadExactError),
}

impl FrameError {
    /// Returns true if the error indicates a protocol-level framing violation that
    /// leaves the stream desynchronized or untrusted and requires closing the connection.
    pub fn should_close_connection(&self) -> bool {
        matches!(
            self,
            FrameError::OutOfRange { .. }
                | FrameError::InvalidUtf8(_)
                | FrameError::InvalidJson(_)
        )
    }
}

/// Validates `json` as non-empty UTF-8 JSON within `max_bytes` and encodes it with a
/// 4-byte big-endian length prefix.
pub fn encode_json_frame(json: &str, max_bytes: usize) -> Result<Vec<u8>, FrameError> {
    let payload = json.as_bytes();
    if payload.is_empty() || payload.len() > max_bytes {
        return Err(FrameError::OutOfRange {
            len: payload.len(),
            max: max_bytes,
        });
    }
    let len = u32::try_from(payload.len()).map_err(|_| FrameError::OutOfRange {
        len: payload.len(),
        max: max_bytes,
    })?;
    // Validate JSON syntax without allocating a DOM tree.
    serde_json::from_str::<IgnoredAny>(json).map_err(FrameError::InvalidJson)?;

    let mut frame = Vec::with_capacity(FRAME_HEADER_BYTES + payload.len());
    frame.extend_from_slice(&len.to_be_bytes());
    frame.extend_from_slice(payload);
    Ok(frame)
}

/// Parses and range-checks a 4-byte big-endian frame header before any payload allocation.
pub fn decode_frame_len(header: [u8; FRAME_HEADER_BYTES], max_bytes: usize) -> Result<usize, FrameError> {
    let len = u32::from_be_bytes(header) as usize;
    if len == 0 || len > max_bytes {
        return Err(FrameError::OutOfRange { len, max: max_bytes });
    }
    Ok(len)
}

/// Validates raw payload bytes as UTF-8 JSON without allocating a parsed JSON value tree.
pub fn decode_json_payload(bytes: Vec<u8>) -> Result<String, FrameError> {
    let text = String::from_utf8(bytes).map_err(FrameError::InvalidUtf8)?;
    serde_json::from_str::<IgnoredAny>(&text).map_err(FrameError::InvalidJson)?;
    Ok(text)
}

/// Writes one length-prefixed JSON frame to `send`, enforcing `max_bytes` before writing.
pub async fn write_json_frame(
    send: &mut SendStream,
    json: &str,
    max_bytes: usize,
) -> Result<(), FrameError> {
    let frame = encode_json_frame(json, max_bytes)?;
    send.write_all(&frame).await.map_err(FrameError::Write)?;
    Ok(())
}

/// Reads one length-prefixed JSON frame from `recv`.
///
/// Returns `Ok(None)` when the peer cleanly finishes the stream or closes the connection
/// with application error code `0` on a frame boundary.
/// Rejects zero-length or oversized frames **before** allocating the payload buffer.
pub async fn read_json_frame(
    recv: &mut RecvStream,
    max_bytes: usize,
) -> Result<Option<String>, FrameError> {
    let mut header = [0u8; FRAME_HEADER_BYTES];
    match recv.read_exact(&mut header).await {
        Ok(()) => {}
        Err(ReadExactError::FinishedEarly(0)) => return Ok(None),
        Err(ReadExactError::ReadError(ReadError::ConnectionLost(
            ConnectionError::LocallyClosed,
        ))) => return Ok(None),
        Err(ReadExactError::ReadError(ReadError::ConnectionLost(
            ConnectionError::ApplicationClosed(ref close),
        ))) if close.error_code == 0u32.into() => return Ok(None),
        Err(err) => return Err(FrameError::Read(err)),
    }
    let len = decode_frame_len(header, max_bytes)?;
    let mut buf = vec![0u8; len];
    recv.read_exact(&mut buf).await.map_err(FrameError::Read)?;
    let text = decode_json_payload(buf)?;
    Ok(Some(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_and_decode_roundtrip_pure() {
        let input = r#"{"type":"auth","token":"abc"}"#;
        let wire = encode_json_frame(input, MAX_SEND_FRAME_BYTES).expect("encode");
        assert_eq!(wire.len(), FRAME_HEADER_BYTES + input.len());

        let header: [u8; 4] = wire[..4].try_into().unwrap();
        let len = decode_frame_len(header, MAX_RECV_FRAME_BYTES).expect("decode len");
        assert_eq!(len, input.len());

        let decoded = decode_json_payload(wire[4..].to_vec()).expect("decode payload");
        assert_eq!(decoded, input);
    }

    #[test]
    fn encode_rejects_empty_oversized_and_invalid_json() {
        assert!(matches!(
            encode_json_frame("", MAX_SEND_FRAME_BYTES),
            Err(FrameError::OutOfRange { len: 0, max: MAX_SEND_FRAME_BYTES })
        ));

        let exact_limit = format!("\"{}\"", "a".repeat(MAX_SEND_FRAME_BYTES - 2));
        assert_eq!(exact_limit.len(), MAX_SEND_FRAME_BYTES);
        assert!(encode_json_frame(&exact_limit, MAX_SEND_FRAME_BYTES).is_ok());

        let over_limit = format!("\"{}\"", "a".repeat(MAX_SEND_FRAME_BYTES - 1));
        assert_eq!(over_limit.len(), MAX_SEND_FRAME_BYTES + 1);
        assert!(matches!(
            encode_json_frame(&over_limit, MAX_SEND_FRAME_BYTES),
            Err(FrameError::OutOfRange { len, max: MAX_SEND_FRAME_BYTES }) if len == MAX_SEND_FRAME_BYTES + 1
        ));

        assert!(matches!(
            encode_json_frame("{not-json", MAX_SEND_FRAME_BYTES),
            Err(FrameError::InvalidJson(_))
        ));
    }

    #[test]
    fn decode_frame_len_rejects_zero_and_oversized() {
        assert!(matches!(
            decode_frame_len(0u32.to_be_bytes(), MAX_RECV_FRAME_BYTES),
            Err(FrameError::OutOfRange { len: 0, max: MAX_RECV_FRAME_BYTES })
        ));
        assert_eq!(
            decode_frame_len((MAX_RECV_FRAME_BYTES as u32).to_be_bytes(), MAX_RECV_FRAME_BYTES)
                .expect("exact 4 MiB allowed"),
            MAX_RECV_FRAME_BYTES
        );
        assert!(matches!(
            decode_frame_len(((MAX_RECV_FRAME_BYTES as u32) + 1).to_be_bytes(), MAX_RECV_FRAME_BYTES),
            Err(FrameError::OutOfRange { len, max: MAX_RECV_FRAME_BYTES }) if len == MAX_RECV_FRAME_BYTES + 1
        ));
        assert!(matches!(
            decode_frame_len(u32::MAX.to_be_bytes(), MAX_RECV_FRAME_BYTES),
            Err(FrameError::OutOfRange { .. })
        ));
    }

    #[test]
    fn decode_payload_rejects_invalid_utf8_and_json() {
        assert!(matches!(
            decode_json_payload(vec![0xff, 0xfe]),
            Err(FrameError::InvalidUtf8(_))
        ));
        assert!(matches!(
            decode_json_payload(b"not json at all".to_vec()),
            Err(FrameError::InvalidJson(_))
        ));
    }

    #[cfg(not(target_arch = "wasm32"))]
    mod loopback {
        use super::*;
        use crate::MOBILE_ALPN;
        use iroh::endpoint::presets;
        use iroh::{Endpoint, RelayMode};

        async fn loopback_stream_pair() -> (
            Endpoint,
            Endpoint,
            (SendStream, RecvStream),
            (SendStream, RecvStream),
        ) {
            let server_ep = Endpoint::builder(presets::Minimal)
                .relay_mode(RelayMode::Disabled)
                .alpns(vec![MOBILE_ALPN.to_vec()])
                .bind()
                .await
                .expect("bind server");
            let client_ep = Endpoint::builder(presets::Minimal)
                .relay_mode(RelayMode::Disabled)
                .bind()
                .await
                .expect("bind client");

            let server_addr = server_ep.addr();
            let (cli_conn, srv_conn) = tokio::join!(
                async {
                    client_ep
                        .connect(server_addr, MOBILE_ALPN)
                        .await
                        .expect("connect")
                },
                async {
                    server_ep
                        .accept()
                        .await
                        .expect("incoming")
                        .await
                        .expect("accept")
                }
            );

            let (mut cli_send, cli_recv) = cli_conn.open_bi().await.expect("open_bi");
            let priming = r#"{"type":"ping"}"#;
            let (write_res, srv_bi) = tokio::join!(
                write_json_frame(&mut cli_send, priming, MAX_SEND_FRAME_BYTES),
                srv_conn.accept_bi()
            );
            write_res.expect("write priming frame");
            let (srv_send, mut srv_recv) = srv_bi.expect("accept_bi");
            let got = read_json_frame(&mut srv_recv, MAX_SEND_FRAME_BYTES)
                .await
                .expect("read priming frame");
            assert_eq!(got.as_deref(), Some(priming));

            (server_ep, client_ep, (cli_send, cli_recv), (srv_send, srv_recv))
        }

        #[tokio::test]
        async fn quic_stream_roundtrip_clean_eof_and_bounds() {
            let (srv_ep, cli_ep, (mut cli_send, mut cli_recv), (mut srv_send, mut srv_recv)) =
                loopback_stream_pair().await;

            // Server -> client frame up to 4 MiB works (test with 256 KiB payload > 64 KiB client cap).
            let large_server_msg = format!(r#"{{"type":"snapshot","data":"{}"}}"#, "x".repeat(256 * 1024));
            write_json_frame(&mut srv_send, &large_server_msg, MAX_RECV_FRAME_BYTES)
                .await
                .expect("write large server frame");
            let read_back = read_json_frame(&mut cli_recv, MAX_RECV_FRAME_BYTES)
                .await
                .expect("read large server frame");
            assert_eq!(read_back.as_deref(), Some(large_server_msg.as_str()));

            // Oversized length header is rejected before allocation.
            cli_send
                .write_all(&(1024u32 * 1024 * 1024).to_be_bytes())
                .await
                .expect("write oversized header");
            let err = read_json_frame(&mut srv_recv, MAX_SEND_FRAME_BYTES)
                .await
                .expect_err("must reject oversized frame");
            assert!(matches!(err, FrameError::OutOfRange { len: 1_073_741_824, max: MAX_SEND_FRAME_BYTES }));
            assert!(err.should_close_connection());

            // Clean finish on frame boundary returns Ok(None).
            srv_send.finish().expect("finish server send");
            let eof = read_json_frame(&mut cli_recv, MAX_RECV_FRAME_BYTES)
                .await
                .expect("clean eof");
            assert_eq!(eof, None);

            srv_ep.close().await;
            cli_ep.close().await;
        }
    }
}
