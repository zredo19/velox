//! Native iroh echo server for end-to-end smoke testing against the wasm mobile client
//! over public n0 relays (`ALPN = velox/mobile/1`, 4-byte BE length + UTF-8 JSON framing).
//!
//! Run with:
//!   cargo run --example echo_server

#[cfg(target_arch = "wasm32")]
fn main() {
    panic!("echo_server is a native host example");
}

#[cfg(not(target_arch = "wasm32"))]
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    use iroh::endpoint::presets;
    use iroh::Endpoint;
    use std::io::Write;
    use std::time::Duration;
    use velox_mobile_iroh::framing::{
        read_json_frame, write_json_frame, MAX_RECV_FRAME_BYTES, MAX_SEND_FRAME_BYTES,
    };
    use velox_mobile_iroh::MOBILE_ALPN;

    let endpoint = Endpoint::builder(presets::N0)
        .alpns(vec![MOBILE_ALPN.to_vec()])
        .bind()
        .await?;

    eprintln!("[echo_server] waiting for n0 home relay...");
    tokio::time::timeout(Duration::from_secs(30), endpoint.online())
        .await
        .map_err(|_| "timed out waiting for iroh endpoint to connect to n0 relay")?;

    let addr = endpoint.addr();
    let endpoint_id = addr.id.to_string();
    let relay_url = addr.relay_urls().next().map(|u| u.to_string());

    let ready_json = serde_json::json!({
        "endpointId": endpoint_id,
        "relayUrl": relay_url,
    });
    println!("READY {ready_json}");
    std::io::stdout().flush()?;

    eprintln!("[echo_server] EndpointId: {endpoint_id}");
    eprintln!(
        "[echo_server] Home relay: {}",
        relay_url.as_deref().unwrap_or("<none>")
    );
    eprintln!("[echo_server] ALPN: {}", String::from_utf8_lossy(MOBILE_ALPN));
    eprintln!("[echo_server] waiting for incoming connections (Ctrl+C to stop)...");

    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                eprintln!("[echo_server] shutting down...");
                break;
            }
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else {
                    break;
                };
                tokio::spawn(async move {
                    let conn = match incoming.await {
                        Ok(c) => c,
                        Err(err) => {
                            eprintln!("[echo_server] accept failed: {err}");
                            return;
                        }
                    };
                    let remote_short = conn.remote_id().fmt_short();
                    eprintln!("[echo_server] connected: {remote_short}");

                    let (mut send, mut recv) = match conn.accept_bi().await {
                        Ok(streams) => streams,
                        Err(err) => {
                            eprintln!("[echo_server] accept_bi failed ({remote_short}): {err}");
                            return;
                        }
                    };

                    let mut count = 0usize;
                    loop {
                        match read_json_frame(&mut recv, MAX_SEND_FRAME_BYTES).await {
                            Ok(Some(json)) => {
                                count += 1;
                                let should_finish = serde_json::from_str::<serde_json::Value>(&json)
                                    .ok()
                                    .and_then(|v| v.get("finishAfterEcho").and_then(|b| b.as_bool()))
                                    .unwrap_or(false);

                                if let Err(err) = write_json_frame(&mut send, &json, MAX_RECV_FRAME_BYTES).await {
                                    eprintln!("[echo_server] write error ({remote_short}): {err}");
                                    conn.close(1u32.into(), b"write error");
                                    return;
                                }
                                if should_finish {
                                    let _ = send.finish();
                                    eprintln!("[echo_server] echoed {count} frame(s) and finished stream ({remote_short})");
                                    return;
                                }
                            }
                            Ok(None) => {
                                let _ = send.finish();
                                eprintln!("[echo_server] clean EOF after {count} frame(s) ({remote_short})");
                                return;
                            }
                            Err(err) => {
                                eprintln!("[echo_server] read error ({remote_short}): {err}");
                                if err.should_close_connection() {
                                    conn.close(1u32.into(), b"invalid frame");
                                }
                                return;
                            }
                        }
                    }
                });
            }
        }
    }

    endpoint.close().await;
    Ok(())
}
