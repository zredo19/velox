//! Length-prefixed JSON framing over `iroh` QUIC streams with strict pre-allocation size caps.

use iroh::endpoint::{ReadExactError, RecvStream, SendStream, WriteError};
use serde::de::DeserializeOwned;
use serde::Serialize;
use thiserror::Error;

/// Errors returned by [`write_frame`] and [`read_frame`].
#[derive(Debug, Error)]
pub enum FrameError {
    #[error("failed to serialize JSON frame: {0}")]
    Serialize(#[source] serde_json::Error),
    #[error("failed to deserialize JSON frame: {0}")]
    Deserialize(#[source] serde_json::Error),
    #[error("frame size {len} bytes is outside allowed range 1..={max}")]
    TooLarge { len: usize, max: usize },
    #[error("stream write error: {0}")]
    Write(#[source] WriteError),
    #[error("stream read error: {0}")]
    Read(#[source] ReadExactError),
}

/// Serializes `msg` as JSON and writes a 4-byte big-endian length prefix followed by the payload.
pub async fn write_frame<T: Serialize>(
    send: &mut SendStream,
    msg: &T,
    max_bytes: usize,
) -> Result<(), FrameError> {
    let payload = serde_json::to_vec(msg).map_err(FrameError::Serialize)?;
    if payload.is_empty() || payload.len() > max_bytes {
        return Err(FrameError::TooLarge {
            len: payload.len(),
            max: max_bytes,
        });
    }
    let len = u32::try_from(payload.len()).map_err(|_| FrameError::TooLarge {
        len: payload.len(),
        max: max_bytes,
    })?;
    send.write_all(&len.to_be_bytes())
        .await
        .map_err(FrameError::Write)?;
    send.write_all(&payload).await.map_err(FrameError::Write)?;
    Ok(())
}

/// Reads one length-prefixed JSON frame from `recv`.
///
/// Returns `Ok(None)` when the peer cleanly closes the stream on a frame boundary.
/// Rejects empty or oversized length prefixes **before** allocating the payload buffer.
pub async fn read_frame<T: DeserializeOwned>(
    recv: &mut RecvStream,
    max_bytes: usize,
) -> Result<Option<T>, FrameError> {
    let mut len_buf = [0u8; 4];
    match recv.read_exact(&mut len_buf).await {
        Ok(()) => {}
        Err(ReadExactError::FinishedEarly(0)) => return Ok(None),
        Err(err) => return Err(FrameError::Read(err)),
    }
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 || len > max_bytes {
        return Err(FrameError::TooLarge {
            len,
            max: max_bytes,
        });
    }
    let mut buf = vec![0u8; len];
    recv.read_exact(&mut buf).await.map_err(FrameError::Read)?;
    let msg = serde_json::from_slice(&buf).map_err(FrameError::Deserialize)?;
    Ok(Some(msg))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::protocol::{ClientMsg, ServerMsg, PROTOCOL_VERSION};
    use iroh::endpoint::presets;
    use iroh::{Endpoint, RelayMode};

    const TEST_ALPN: &[u8] = b"velox-framing-test/1";

    async fn loopback_stream_pair() -> (
        Endpoint,
        Endpoint,
        (SendStream, RecvStream),
        (SendStream, RecvStream),
    ) {
        let server_ep = Endpoint::builder(presets::Minimal)
            .relay_mode(RelayMode::Disabled)
            .alpns(vec![TEST_ALPN.to_vec()])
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
            async { client_ep.connect(server_addr, TEST_ALPN).await.expect("connect") },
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
        // Write a tiny priming frame from client so server `accept_bi` resolves cleanly.
        let hello = ClientMsg::Hello {
            protocol: PROTOCOL_VERSION,
            peer_name: "Tester".into(),
            full_control: false,
        };
        let (write_res, srv_bi) = tokio::join!(
            write_frame(&mut cli_send, &hello, 4096),
            srv_conn.accept_bi()
        );
        write_res.expect("write priming hello");
        let (srv_send, mut srv_recv) = srv_bi.expect("accept_bi");
        let got: Option<ClientMsg> = read_frame(&mut srv_recv, 4096)
            .await
            .expect("read priming hello");
        assert_eq!(got, Some(hello));

        (server_ep, client_ep, (cli_send, cli_recv), (srv_send, srv_recv))
    }

    #[tokio::test]
    async fn roundtrips_frames_and_returns_none_on_clean_eof() {
        let (srv_ep, cli_ep, (mut cli_send, mut cli_recv), (mut srv_send, mut srv_recv)) =
            loopback_stream_pair().await;

        let msg = ServerMsg::FullControl { enabled: true };
        write_frame(&mut srv_send, &msg, 4096)
            .await
            .expect("write server msg");
        let read_back: Option<ServerMsg> = read_frame(&mut cli_recv, 4096)
            .await
            .expect("read server msg");
        assert_eq!(read_back, Some(msg));

        cli_send.finish().expect("finish cli_send");
        let eof: Option<ClientMsg> = read_frame(&mut srv_recv, 4096).await.expect("clean eof");
        assert_eq!(eof, None);

        srv_ep.close().await;
        cli_ep.close().await;
    }

    #[tokio::test]
    async fn rejects_oversized_and_zero_length_frames_before_allocation() {
        let (srv_ep, cli_ep, (mut cli_send, _cli_recv), (_srv_send, mut srv_recv)) =
            loopback_stream_pair().await;

        // Send a 4-byte length header claiming 1 GiB without sending any payload bytes.
        // `read_frame` must reject immediately before trying to allocate 1 GiB.
        cli_send
            .write_all(&(1024u32 * 1024 * 1024).to_be_bytes())
            .await
            .expect("write huge len");
        let err = read_frame::<ClientMsg>(&mut srv_recv, 64 * 1024)
            .await
            .expect_err("must reject oversized frame");
        assert!(matches!(
            err,
            FrameError::TooLarge {
                len: 1_073_741_824,
                max: 65_536
            }
        ));

        // Zero-length frame is also rejected.
        cli_send
            .write_all(&0u32.to_be_bytes())
            .await
            .expect("write zero len");
        let err_zero = read_frame::<ClientMsg>(&mut srv_recv, 64 * 1024)
            .await
            .expect_err("must reject zero-length frame");
        assert!(matches!(err_zero, FrameError::TooLarge { len: 0, max: 65_536 }));

        // Outbound write_frame enforces max_bytes too.
        let big = ClientMsg::TaskRequest {
            request_id: "r1".into(),
            session_id: "s1".into(),
            from_session: None,
            text: "x".repeat(2048),
        };
        let write_err = write_frame(&mut cli_send, &big, 128)
            .await
            .expect_err("must reject oversized write");
        assert!(matches!(write_err, FrameError::TooLarge { max: 128, .. }));

        srv_ep.close().await;
        cli_ep.close().await;
    }
}
