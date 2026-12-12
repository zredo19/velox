//! End-to-end tests of the iroh transport: two in-process endpoints, no relays.

use super::*;
use crate::mobile::protocol::MOBILE_ALPN;
use crate::mobile::remote::RemoteProfile;
use crate::team::framing::{read_frame, write_frame};
use iroh::address_lookup::memory::MemoryLookup;
use iroh::endpoint::{presets, Connection, RecvStream, SendStream};
use iroh::{Endpoint, EndpointId, RelayMode};

struct Remote {
    svc: Arc<MobileService>,
    lookup: MemoryLookup,
    pc: EndpointId,
    _dir: std::path::PathBuf,
}

async fn start_remote() -> Remote {
    start_remote_with(32).await
}

async fn start_remote_with(max_conns: usize) -> Remote {
    let fake = Arc::new(Fake::default());
    fake.sessions
        .lock()
        .unwrap()
        .push(record("s1", SessionStatus::Running));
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
    let lookup = MemoryLookup::new();
    let dir = std::env::temp_dir().join(format!("velox-mobile-iroh-{}", uuid::Uuid::new_v4()));
    svc.set_remote_profile(RemoteProfile::LocalTest {
        lookup: lookup.clone(),
        key_path: dir.join("mobile_key"),
    });
    svc.set_remote_max_conns(max_conns);
    svc.start(Arc::new(FakeBackend(fake)), Arc::new(FakeAssets), None);
    let deadline = Instant::now() + Duration::from_secs(10);
    let pc = loop {
        let status = svc.status();
        if status.remote.state == "online" && svc.listen_addr().is_some() {
            break status.remote.endpoint_id.unwrap().parse().unwrap();
        }
        assert!(Instant::now() < deadline, "remote endpoint did not come up");
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    Remote {
        svc,
        lookup,
        pc,
        _dir: dir,
    }
}

async fn phone(r: &Remote) -> Endpoint {
    Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Disabled)
        .clear_ip_transports()
        .bind_addr((std::net::Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .address_lookup(r.lookup.clone())
        .bind()
        .await
        .unwrap()
}

async fn open(ep: &Endpoint, pc: EndpointId) -> (Connection, SendStream, RecvStream) {
    let conn = ep.connect(pc, MOBILE_ALPN).await.unwrap();
    let (send, recv) = conn.open_bi().await.unwrap();
    (conn, send, recv)
}

async fn next(recv: &mut RecvStream) -> Option<Value> {
    tokio::time::timeout(Duration::from_secs(10), read_frame::<Value>(recv, 4 << 20))
        .await
        .expect("timed out waiting for the PC")
        .ok()
        .flatten()
}

/// True once the PC closed the stream/connection (after any pending frames).
async fn closed(recv: &mut RecvStream) -> bool {
    for _ in 0..5 {
        if next(recv).await.is_none() {
            return true;
        }
    }
    false
}

async fn pair_remote(ep: &Endpoint, pc: EndpointId, code: &str) -> Value {
    let (_c, mut send, mut recv) = open(ep, pc).await;
    write_frame(
        &mut send,
        &json!({"type":"pair","code":code,"deviceName":"Pixel"}),
        4096,
    )
    .await
    .unwrap();
    next(&mut recv).await.expect("pair reply")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pair_then_auth_over_iroh() {
    let r = start_remote().await;
    let ep = phone(&r).await;
    let info = r.svc.start_pairing().unwrap();
    assert!(info.url.contains(&format!("#pair={}&pc={}", info.code, r.pc)), "{}", info.url);

    let reply = pair_remote(&ep, r.pc, &info.code).await;
    assert_eq!(reply["type"], "paired");
    assert_eq!(reply["machineName"], "PC-TEST");
    let token = reply["token"].as_str().unwrap().to_string();
    let device = r.svc.devices.verify(&token).unwrap();
    assert_eq!(r.svc.devices.endpoint_id_of(&device), Some(ep.id().to_string()));

    // The code is single-use.
    let again = pair_remote(&ep, r.pc, &info.code).await;
    assert_eq!(again["type"], "pairError");

    let (_c, mut send, mut recv) = open(&ep, r.pc).await;
    write_frame(&mut send, &json!({"type":"auth","token":token}), 4096)
        .await
        .unwrap();
    let hello = next(&mut recv).await.unwrap();
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["machineName"], "PC-TEST");
    assert_eq!(next(&mut recv).await.unwrap()["type"], "sessions");
    assert_eq!(next(&mut recv).await.unwrap()["type"], "launchOptions");
    assert_eq!(r.svc.connection_count(), 1);

    // Same protocol as the WebSocket: an unknown session subscription is answered, not fatal.
    write_frame(&mut send, &json!({"type":"wake","requestId":"r1","sessionId":"nope"}), 4096)
        .await
        .unwrap();
    loop {
        let msg = next(&mut recv).await.expect("result frame");
        if msg["type"] == "result" {
            assert_eq!(msg["requestId"], "r1");
            assert_eq!(msg["ok"], false);
            break;
        }
    }
    r.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn wrong_code_and_rate_limit_by_endpoint() {
    let r = start_remote().await;
    let ep = phone(&r).await;
    let none = pair_remote(&ep, r.pc, "AAAAAAAA").await;
    assert_eq!(none["code"], "noPairing");
    r.svc.start_pairing().unwrap();
    let bad = pair_remote(&ep, r.pc, "AAAAAAAA").await;
    assert_eq!(bad["code"], "badCode");
    for _ in 0..3 {
        pair_remote(&ep, r.pc, "AAAAAAAA").await;
    }
    let limited = pair_remote(&ep, r.pc, "AAAAAAAA").await;
    assert_eq!(limited["code"], "rateLimited");
    // Another phone is not affected.
    let other = phone(&r).await;
    assert_eq!(pair_remote(&other, r.pc, "AAAAAAAA").await["code"], "badCode");
    assert!(r.svc.devices.list().is_empty());
    r.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bad_token_and_foreign_endpoint_are_rejected() {
    let r = start_remote().await;
    let ep = phone(&r).await;

    let (_c, mut send, mut recv) = open(&ep, r.pc).await;
    write_frame(&mut send, &json!({"type":"auth","token":"nope"}), 4096)
        .await
        .unwrap();
    assert_eq!(next(&mut recv).await.unwrap()["type"], "error");
    assert!(closed(&mut recv).await);

    // A token paired by another phone cannot be replayed from this endpoint.
    let info = r.svc.start_pairing().unwrap();
    let owner = phone(&r).await;
    let token = pair_remote(&owner, r.pc, &info.code).await["token"]
        .as_str()
        .unwrap()
        .to_string();
    let (_c2, mut send, mut recv) = open(&ep, r.pc).await;
    write_frame(&mut send, &json!({"type":"auth","token":token}), 4096)
        .await
        .unwrap();
    let msg = next(&mut recv).await.unwrap();
    assert_eq!(msg["type"], "error");
    assert!(closed(&mut recv).await);
    assert_eq!(r.svc.connection_count(), 0);

    // A phone paired over the LAN (no endpoint id) may use its token over iroh.
    let (_, lan_token) = r.svc.devices.add("LAN phone").unwrap();
    let (_c3, mut send, mut recv) = open(&ep, r.pc).await;
    write_frame(&mut send, &json!({"type":"auth","token":lan_token}), 4096)
        .await
        .unwrap();
    assert_eq!(next(&mut recv).await.unwrap()["type"], "hello");
    r.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn oversized_frames_close_the_connection() {
    let r = start_remote().await;
    let ep = phone(&r).await;

    // Before auth.
    let (_c, mut send, mut recv) = open(&ep, r.pc).await;
    send.write_all(&(10u32 * 1024 * 1024).to_be_bytes()).await.unwrap();
    assert!(closed(&mut recv).await);

    // After auth.
    let (_, token) = r.svc.devices.add("phone").unwrap();
    let (_c2, mut send, mut recv) = open(&ep, r.pc).await;
    write_frame(&mut send, &json!({"type":"auth","token":token}), 4096)
        .await
        .unwrap();
    assert_eq!(next(&mut recv).await.unwrap()["type"], "hello");
    send.write_all(&(10u32 * 1024 * 1024).to_be_bytes()).await.unwrap();
    assert!(closed(&mut recv).await);
    r.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn silent_phone_is_dropped_after_the_auth_window() {
    let r = start_remote().await;
    let ep = phone(&r).await;
    let started = Instant::now();
    let (_c, _send, mut recv) = open(&ep, r.pc).await;
    assert!(closed(&mut recv).await);
    assert!(started.elapsed() >= AUTH_TIMEOUT - Duration::from_millis(500));
    r.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn too_many_wrong_codes_burn_the_code_even_with_fresh_keys() {
    let r = start_remote().await;
    let info = r.svc.start_pairing().unwrap();
    assert!(!r.svc.status().pairing_expired);
    // Every attempt comes from a brand-new key, so the per-endpoint limit never kicks in.
    for _ in 0..10 {
        let ep = phone(&r).await;
        assert_eq!(pair_remote(&ep, r.pc, "AAAAAAAA").await["code"], "badCode");
    }
    assert!(r.svc.status().pairing_expired);
    let ep = phone(&r).await;
    let reply = pair_remote(&ep, r.pc, &info.code).await;
    assert_eq!(reply["type"], "pairError");
    assert_eq!(reply["code"], "expired");
    assert!(r.svc.devices.list().is_empty());
    // A new code works again and clears the flag.
    let fresh = r.svc.start_pairing().unwrap();
    assert!(!r.svc.status().pairing_expired);
    assert_eq!(pair_remote(&ep, r.pc, &fresh.code).await["type"], "paired");
    r.svc.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn simultaneous_connections_are_capped() {
    let r = start_remote_with(2).await;
    let ep = phone(&r).await;
    let (_, token) = r.svc.devices.add("phone").unwrap();
    // Two idle connections (no first frame yet) fill the slots.
    let (_c1, _s1, _r1) = open(&ep, r.pc).await;
    let (_c2, mut s2, mut r2) = open(&ep, r.pc).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    // The third is refused on arrival, long before the 5 s auth window.
    let started = Instant::now();
    let third = tokio::time::timeout(Duration::from_secs(3), async {
        let conn = ep.connect(r.pc, MOBILE_ALPN).await.ok()?;
        let (mut send, mut recv) = conn.open_bi().await.ok()?;
        write_frame(&mut send, &json!({"type":"auth","token":"x"}), 4096).await.ok()?;
        read_frame::<Value>(&mut recv, 4096).await.ok().flatten()
    })
    .await;
    assert!(matches!(third, Ok(None)), "third connection was not refused: {third:?}");
    assert!(started.elapsed() < Duration::from_secs(3));
    // The admitted ones still work.
    write_frame(&mut s2, &json!({"type":"auth","token":token}), 4096).await.unwrap();
    assert_eq!(next(&mut r2).await.unwrap()["type"], "hello");
    r.svc.shutdown().await;
}

#[test]
fn pairing_url_follows_the_contract() {
    use crate::mobile::service::pairing_url;
    assert_eq!(
        pairing_url("http://192.168.1.5:43140/mobile", "K7Q2M9XR", Some("abc123"), Some("https://use1-1.relay.n0.iroh.link./"), "PC DIP"),
        "http://192.168.1.5:43140/mobile#pair=K7Q2M9XR&pc=abc123&relay=https%3A%2F%2Fuse1-1.relay.n0.iroh.link.%2F&name=PC%20DIP"
    );
    assert_eq!(
        pairing_url("https://app.example/velox/#old", "CODE", None, None, ""),
        "https://app.example/velox/#pair=CODE"
    );
}