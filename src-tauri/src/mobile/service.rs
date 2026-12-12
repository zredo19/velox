//! `MobileService`: `[mobile]` config, server lifecycle, paired devices, phone connections, and
//! the watcher that pushes `sessions` / `attention` frames while at least one phone is connected.

use crate::domain::config::MobileConfig;
use crate::domain::session::SessionStatus;
use crate::mobile::attention::AttentionTracker;
use crate::mobile::backend::MobileBackend;
use crate::mobile::devices::{DeviceInfo, DeviceStore, PairFailure, PairKey, Pairing};
use crate::mobile::mirror::MobileMirror;
use crate::mobile::protocol::{MobileSession, ServerMsg};
use crate::mobile::remote::{mobile_key_path, spawn_remote, RemoteProfile};
use crate::mobile::server::{spawn_server, AssetSource};
use crate::team::hub::LocalSessions;
use chrono::Utc;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot, watch, Notify};
use tokio::task::JoinHandle;

/// Tauri event carrying a fresh [`MobileStatus`] whenever it changes.
pub const EVT_MOBILE_UPDATED: &str = "mobile-updated";
const WATCH_INTERVAL: Duration = Duration::from_secs(1);

/// Desktop view of the mobile server (`get_mobile_status`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileStatus {
    pub enabled: bool,
    pub running: bool,
    /// `http://<ip>:<port>/mobile` once listening.
    pub url: Option<String>,
    pub listen_addr: Option<String>,
    /// The PC's LAN address the server listens on (when bound to one).
    pub lan_ip: Option<String>,
    /// State of the remote (iroh) endpoint.
    pub remote: RemoteStatus,
    /// e.g. "No local network detected".
    pub error: Option<String>,
    pub machine_name: String,
    /// False when the build has no `mobile.html` (dev build without assets).
    pub assets_available: bool,
    pub devices: Vec<DeviceInfo>,
    /// Ids of the devices connected right now.
    pub connected_device_ids: Vec<String>,
    /// The pairing code was invalidated by too many wrong attempts: generate a new one.
    pub pairing_expired: bool,
}

/// State of the remote (iroh) endpoint, shown in the desktop settings.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    /// "off" | "starting" | "online" | "error".
    pub state: &'static str,
    pub endpoint_id: Option<String>,
    pub home_relay: Option<String>,
    pub error: Option<String>,
}

impl Default for RemoteStatus {
    fn default() -> Self {
        Self {
            state: "off",
            endpoint_id: None,
            home_relay: None,
            error: None,
        }
    }
}

/// Reply of `start_mobile_pairing`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    pub code: String,
    /// What the QR encodes (see [`pairing_url`]).
    pub url: String,
    pub qr_svg: String,
    pub expires_at: String,
}

#[derive(Default)]
struct Runtime {
    listen_addr: Option<SocketAddr>,
    error: Option<String>,
    lan_ip: Option<Ipv4Addr>,
    remote: RemoteStatus,
}

struct Conn {
    device_id: String,
    tx: mpsc::Sender<ServerMsg>,
    kill: watch::Sender<bool>,
    /// Fingerprint of the last `sessions` list this phone received.
    last_sessions: String,
}

struct RemoteHandle {
    shutdown_tx: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

struct ServerHandle {
    shutdown_tx: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

type StatusListener = Arc<dyn Fn(&MobileStatus) + Send + Sync>;

pub struct MobileService {
    self_weak: Weak<Self>,
    config: RwLock<MobileConfig>,
    pub(crate) devices: DeviceStore,
    pub(crate) pairing: Pairing,
    mirror: Arc<MobileMirror>,
    backend: RwLock<Option<Arc<dyn MobileBackend>>>,
    assets: RwLock<Option<Arc<dyn AssetSource>>>,
    runtime: RwLock<Runtime>,
    conns: Mutex<HashMap<u64, Conn>>,
    next_conn_id: AtomicU64,
    lifecycle: tokio::sync::Mutex<Option<ServerHandle>>,
    remote_task: tokio::sync::Mutex<Option<RemoteHandle>>,
    remote_profile: RwLock<RemoteProfile>,
    remote_max_conns: AtomicUsize,
    watcher_running: AtomicBool,
    nudge: Notify,
    listener: RwLock<Option<StatusListener>>,
    last_status: Mutex<Option<MobileStatus>>,
    shutting_down: AtomicBool,
}

fn spawn_on_runtime<F>(fut: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(fut);
    } else {
        tauri::async_runtime::spawn(fut);
    }
}

/// `http://host:port` with IPv6 hosts bracketed.
pub fn base_url(addr: SocketAddr) -> String {
    match addr.ip() {
        IpAddr::V4(ip) => format!("http://{ip}:{}", addr.port()),
        IpAddr::V6(ip) => format!("http://[{ip}]:{}", addr.port()),
    }
}

/// Percent-encodes everything but RFC 3986 unreserved characters.
fn pct_encode(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `{base}#pair={code}&pc={endpointId}&relay={relay}&name={name}`: what the QR / copy-link carry.
/// `pc` and `relay` are omitted when unknown; any fragment already on `base` is dropped.
pub fn pairing_url(
    base: &str,
    code: &str,
    pc: Option<&str>,
    relay: Option<&str>,
    machine_name: &str,
) -> String {
    let base = base.trim().split('#').next().unwrap_or_default();
    let mut url = format!("{base}#pair={}", pct_encode(code));
    if let Some(pc) = pc {
        url.push_str(&format!("&pc={}", pct_encode(pc)));
    }
    if let Some(relay) = relay.filter(|r| !r.is_empty()) {
        url.push_str(&format!("&relay={}", pct_encode(relay)));
    }
    if !machine_name.is_empty() {
        url.push_str(&format!("&name={}", pct_encode(machine_name)));
    }
    url
}

pub fn render_qr_svg(data: &str) -> Result<String, String> {
    use qrcode::render::svg;
    let code = qrcode::QrCode::new(data.as_bytes()).map_err(|e| e.to_string())?;
    Ok(code
        .render::<svg::Color<'_>>()
        .min_dimensions(256, 256)
        .quiet_zone(true)
        .dark_color(svg::Color("#000000"))
        .light_color(svg::Color("#ffffff"))
        .build())
}

impl MobileService {
    pub fn new(
        sessions: Arc<dyn LocalSessions>,
        config: MobileConfig,
        devices: DeviceStore,
    ) -> Arc<Self> {
        Arc::new_cyclic(|self_weak| Self {
            self_weak: self_weak.clone(),
            config: RwLock::new(config),
            devices,
            pairing: Pairing::default(),
            mirror: MobileMirror::new(sessions),
            backend: RwLock::new(None),
            assets: RwLock::new(None),
            runtime: RwLock::new(Runtime::default()),
            conns: Mutex::new(HashMap::new()),
            next_conn_id: AtomicU64::new(1),
            lifecycle: tokio::sync::Mutex::new(None),
            remote_task: tokio::sync::Mutex::new(None),
            remote_max_conns: AtomicUsize::new(crate::mobile::remote::MAX_REMOTE_CONNECTIONS),
            // Unit tests stay offline unless they opt in with set_remote_profile.
            remote_profile: RwLock::new(if cfg!(test) {
                RemoteProfile::Off
            } else {
                RemoteProfile::Production {
                    key_path: mobile_key_path(),
                }
            }),
            watcher_running: AtomicBool::new(false),
            nudge: Notify::new(),
            listener: RwLock::new(None),
            last_status: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
        })
    }

    /// The tap that must receive PTY output (see `FanoutTap` in `lib.rs`).
    pub fn mirror(&self) -> Arc<MobileMirror> {
        Arc::clone(&self.mirror)
    }

    /// Wires the session backend, static files and status listener, then starts the server if
    /// `[mobile] enabled`.
    pub fn start(
        self: &Arc<Self>,
        backend: Arc<dyn MobileBackend>,
        assets: Arc<dyn AssetSource>,
        listener: Option<StatusListener>,
    ) {
        *self.backend.write().unwrap_or_else(|e| e.into_inner()) = Some(backend);
        *self.assets.write().unwrap_or_else(|e| e.into_inner()) = Some(assets);
        *self.listener.write().unwrap_or_else(|e| e.into_inner()) = listener;
        let svc = Arc::clone(self);
        spawn_on_runtime(async move {
            svc.restart_server().await;
        });
    }

    /// Applies a saved `[mobile]` section live (restarts the server only if it changed).
    pub async fn apply_config(self: &Arc<Self>, next: MobileConfig) {
        let changed = {
            let mut cfg = self.config.write().unwrap_or_else(|e| e.into_inner());
            // web_app_url and machine_name are read live; the rest needs a restart.
            let changed = cfg.enabled != next.enabled
                || cfg.port != next.port
                || cfg.bind_host != next.bind_host
                || cfg.remote != next.remote
                || cfg.relay_url != next.relay_url;
            *cfg = next;
            changed
        };
        if changed {
            self.restart_server().await;
        } else {
            self.notify_status();
        }
    }

    pub async fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        let mut lc = self.lifecycle.lock().await;
        if let Some(handle) = lc.take() {
            let _ = handle.shutdown_tx.send(());
            let _ = handle.task.await;
        }
        self.stop_remote().await;
    }

    async fn stop_remote(&self) {
        if let Some(handle) = self.remote_task.lock().await.take() {
            let _ = handle.shutdown_tx.send(());
            let _ = handle.task.await;
        }
        self.set_remote_status(RemoteStatus::default());
    }

    async fn start_remote(self: &Arc<Self>) {
        let cfg = self.config_snapshot();
        let mut slot = self.remote_task.lock().await;
        if let Some(handle) = slot.take() {
            let _ = handle.shutdown_tx.send(());
            let _ = handle.task.await;
        }
        if !cfg.enabled || !cfg.remote || self.shutting_down.load(Ordering::SeqCst) {
            drop(slot);
            self.set_remote_status(RemoteStatus::default());
            return;
        }
        let profile = self.remote_profile.read().unwrap_or_else(|e| e.into_inner()).clone();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let max_conns = self.remote_max_conns.load(Ordering::Relaxed);
        let task = spawn_remote(Arc::clone(self), cfg, profile, max_conns, shutdown_rx);
        *slot = Some(RemoteHandle { shutdown_tx, task });
    }

    #[cfg(test)]
    pub(crate) fn set_remote_profile(&self, profile: RemoteProfile) {
        *self.remote_profile.write().unwrap_or_else(|e| e.into_inner()) = profile;
    }

    #[cfg(test)]
    pub(crate) fn set_remote_max_conns(&self, max: usize) {
        self.remote_max_conns.store(max, Ordering::Relaxed);
    }

    pub(crate) fn set_remote_status(&self, status: RemoteStatus) {
        {
            let mut rt = self.runtime.write().unwrap_or_else(|e| e.into_inner());
            rt.remote = status;
        }
        self.notify_status();
    }

    pub(crate) fn set_remote_home_relay(&self, relay: Option<String>) {
        {
            let mut rt = self.runtime.write().unwrap_or_else(|e| e.into_inner());
            if rt.remote.home_relay == relay {
                return;
            }
            rt.remote.home_relay = relay;
        }
        self.notify_status();
    }

    async fn restart_server(self: &Arc<Self>) {
        let mut lc = self.lifecycle.lock().await;
        if let Some(handle) = lc.take() {
            let _ = handle.shutdown_tx.send(());
            let _ = handle.task.await;
        }
        self.close_all_connections();
        self.pairing.cancel();
        if self.shutting_down.load(Ordering::SeqCst) {
            return;
        }
        self.start_remote().await;
        if !self.config_snapshot().enabled {
            self.set_server_state(None, None, None);
            return;
        }
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let task = spawn_server(Arc::clone(self), shutdown_rx);
        *lc = Some(ServerHandle { shutdown_tx, task });
    }

    pub fn config_snapshot(&self) -> MobileConfig {
        self.config.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn machine_name(&self) -> String {
        let configured = self.config_snapshot().machine_name;
        let trimmed = configured.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
        std::env::var("COMPUTERNAME")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Velox".to_string())
    }

    pub(crate) fn backend(&self) -> Option<Arc<dyn MobileBackend>> {
        self.backend.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub(crate) fn assets(&self) -> Option<Arc<dyn AssetSource>> {
        self.assets.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub(crate) fn set_server_state(
        &self,
        listen_addr: Option<SocketAddr>,
        error: Option<String>,
        lan_ip: Option<Ipv4Addr>,
    ) {
        {
            let mut rt = self.runtime.write().unwrap_or_else(|e| e.into_inner());
            rt.listen_addr = listen_addr;
            rt.error = error;
            rt.lan_ip = lan_ip;
        }
        self.notify_status();
    }

    /// Base URL the phone uses on the LAN: `http://ip:port`.
    pub fn public_base(&self) -> Option<String> {
        self.listen_addr().map(base_url)
    }

    pub fn listen_addr(&self) -> Option<SocketAddr> {
        self.runtime
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .listen_addr
    }

    pub fn status(&self) -> MobileStatus {
        let cfg = self.config_snapshot();
        let public = self.public_base();
        let rt = self.runtime.read().unwrap_or_else(|e| e.into_inner());
        let mut connected: Vec<String> = self
            .conns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|c| c.device_id.clone())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        connected.sort();
        let assets_available = self
            .assets()
            .is_some_and(|a| a.get("mobile.html").is_some());
        MobileStatus {
            enabled: cfg.enabled,
            running: public.is_some(),
            url: public.as_ref().map(|b| format!("{b}/mobile")),
            listen_addr: rt.listen_addr.map(|a| a.to_string()),
            lan_ip: rt.lan_ip.map(|ip| ip.to_string()),
            remote: rt.remote.clone(),
            error: rt.error.clone(),
            machine_name: self.machine_name(),
            assets_available,
            devices: self.devices.list(),
            connected_device_ids: connected,
            pairing_expired: self.pairing.is_exhausted(),
        }
    }

    fn notify_status(&self) {
        let Some(listener) = self
            .listener
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        else {
            return;
        };
        let status = self.status();
        {
            let mut last = self.last_status.lock().unwrap_or_else(|e| e.into_inner());
            if last.as_ref() == Some(&status) {
                return;
            }
            *last = Some(status.clone());
        }
        listener(&status);
    }

    /// Opens a 5-minute window for one phone to pair; returns the code, URL and QR.
    pub fn start_pairing(&self) -> Result<PairingInfo, String> {
        let cfg = self.config_snapshot();
        let web_app = cfg.web_app_url.trim().to_string();
        let remote = self
            .runtime
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .remote
            .clone();
        let remote_ready = remote.state == "online" && remote.endpoint_id.is_some();
        let base = if !web_app.is_empty() {
            if !remote_ready {
                return Err("The remote endpoint is not ready yet".to_string());
            }
            web_app
        } else {
            let Some(base) = self.public_base() else {
                return Err("The mobile server is not running".to_string());
            };
            format!("{base}/mobile")
        };
        let now = Instant::now();
        let code = self.pairing.start(now);
        let url = pairing_url(
            &base,
            &code,
            remote
                .endpoint_id
                .as_deref()
                .filter(|_| remote_ready),
            remote.home_relay.as_deref(),
            &self.machine_name(),
        );
        let qr_svg = render_qr_svg(&url)?;
        let expires_at = (Utc::now()
            + chrono::Duration::from_std(crate::mobile::devices::PAIRING_CODE_TTL)
                .unwrap_or_default())
        .to_rfc3339();
        Ok(PairingInfo {
            code,
            url,
            qr_svg,
            expires_at,
        })
    }

    /// Redeems a pairing code for a new device token. `endpoint_id` is the phone's iroh id when
    /// it pairs remotely.
    pub(crate) fn pair(
        &self,
        code: &str,
        device_name: &str,
        key: PairKey,
        endpoint_id: Option<String>,
    ) -> Result<String, PairFailure> {
        if let Err(failure) = self.pairing.redeem_detailed(code, key, Instant::now()) {
            if self.pairing.is_exhausted() {
                self.notify_status();
            }
            return Err(failure);
        }
        match self.devices.add_with_endpoint(device_name, endpoint_id) {
            Ok((_, token)) => {
                self.notify_status();
                Ok(token)
            }
            Err(err) => {
                tracing::warn!(%err, "Failed to persist paired phone");
                Err(PairFailure::BadCode)
            }
        }
    }
    /// Removes a paired phone and closes its connections right away.
    pub fn revoke_device(&self, device_id: &str) -> Result<bool, String> {
        let existed = self.devices.revoke(device_id).map_err(|e| e.to_string())?;
        {
            let conns = self.conns.lock().unwrap_or_else(|e| e.into_inner());
            for conn in conns.values().filter(|c| c.device_id == device_id) {
                let _ = conn.kill.send(true);
            }
        }
        self.notify_status();
        Ok(existed)
    }

    fn close_all_connections(&self) {
        let conns = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        for conn in conns.values() {
            let _ = conn.kill.send(true);
        }
    }

    /// Registers an authenticated phone connection; returns its id and kill switch.
    pub(crate) fn register_connection(
        &self,
        device_id: String,
        tx: mpsc::Sender<ServerMsg>,
    ) -> (u64, watch::Receiver<bool>) {
        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        let (kill, kill_rx) = watch::channel(false);
        self.conns.lock().unwrap_or_else(|e| e.into_inner()).insert(
            conn_id,
            Conn {
                device_id,
                tx,
                kill,
                last_sessions: String::new(),
            },
        );
        self.mirror.set_tracking(true);
        self.ensure_watcher();
        self.notify_status();
        (conn_id, kill_rx)
    }

    pub(crate) fn unregister_connection(&self, conn_id: u64) {
        let empty = {
            let mut conns = self.conns.lock().unwrap_or_else(|e| e.into_inner());
            conns.remove(&conn_id);
            conns.is_empty()
        };
        self.mirror.remove_conn(conn_id);
        if empty {
            self.nudge.notify_one();
        }
        self.notify_status();
    }

    /// Records that `conn_id` was sent `sessions` (so the watcher only sends changes).
    pub(crate) fn mark_sessions_sent(&self, conn_id: u64, sessions: &[MobileSession]) {
        let fp = serde_json::to_string(sessions).unwrap_or_default();
        if let Some(c) = self
            .conns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(&conn_id)
        {
            c.last_sessions = fp;
        }
    }

    /// Wakes the watcher early (after a phone action changed something).
    pub(crate) fn nudge(&self) {
        self.nudge.notify_one();
    }

    pub(crate) async fn current_sessions(&self) -> Vec<MobileSession> {
        let Some(backend) = self.backend() else {
            return Vec::new();
        };
        tokio::task::spawn_blocking(move || backend.sessions())
            .await
            .unwrap_or_default()
    }

    fn ensure_watcher(&self) {
        if self.watcher_running.swap(true, Ordering::AcqRel) {
            return;
        }
        let Some(svc) = self.self_weak.upgrade() else {
            self.watcher_running.store(false, Ordering::Release);
            return;
        };
        spawn_on_runtime(async move { svc.watch_loop().await });
    }

    fn has_connections(&self) -> bool {
        !self
            .conns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_empty()
    }

    async fn watch_loop(self: Arc<Self>) {
        let mut tracker = AttentionTracker::default();
        let mut prev_status: HashMap<String, SessionStatus> = HashMap::new();
        loop {
            if !self.has_connections() {
                self.watcher_running.store(false, Ordering::Release);
                self.mirror.set_tracking(false);
                // A phone may have connected between the check and the flag reset.
                if self.has_connections() && !self.watcher_running.swap(true, Ordering::AcqRel) {
                    self.mirror.set_tracking(true);
                    continue;
                }
                return;
            }
            tokio::select! {
                _ = tokio::time::sleep(WATCH_INTERVAL) => {}
                _ = self.nudge.notified() => {
                    // Coalesce bursts of changes (~debounce).
                    tokio::time::sleep(Duration::from_millis(150)).await;
                }
            }
            if !self.has_connections() {
                continue;
            }
            self.watch_tick(&mut tracker, &mut prev_status).await;
        }
    }

    async fn watch_tick(
        &self,
        tracker: &mut AttentionTracker,
        prev_status: &mut HashMap<String, SessionStatus>,
    ) {
        let Some(backend) = self.backend() else {
            return;
        };
        let sessions = self.current_sessions().await;

        // 1. `sessions` to every phone whose last list differs.
        let fp = serde_json::to_string(&sessions).unwrap_or_default();
        let stale: Vec<mpsc::Sender<ServerMsg>> = {
            let mut conns = self.conns.lock().unwrap_or_else(|e| e.into_inner());
            conns
                .values_mut()
                .filter(|c| c.last_sessions != fp)
                .map(|c| {
                    c.last_sessions = fp.clone();
                    c.tx.clone()
                })
                .collect()
        };
        for tx in stale {
            let _ = tx.try_send(ServerMsg::Sessions {
                sessions: sessions.clone(),
            });
        }

        // 2. Mirrors: closed sessions end, woken sessions get a fresh snapshot.
        let status_now: HashMap<String, SessionStatus> =
            sessions.iter().map(|s| (s.id.clone(), s.status)).collect();
        for sid in self.mirror.subscribed_sessions() {
            match status_now.get(&sid) {
                None => self.mirror.session_gone(&sid),
                Some(&now) => {
                    let was_down = matches!(
                        prev_status.get(&sid),
                        Some(SessionStatus::Sleeping) | Some(SessionStatus::Exited)
                    );
                    let is_up = !matches!(now, SessionStatus::Sleeping | SessionStatus::Exited);
                    if was_down && is_up {
                        for (conn_id, tx) in self.mirror.subscribers_of(&sid) {
                            self.mirror.subscribe(conn_id, tx, &sid).await;
                        }
                    }
                }
            }
        }
        *prev_status = status_now;

        // 3. Attention for sessions that printed something since the last tick.
        let dirty = self.mirror.take_dirty();
        for sid in dirty {
            let Some(session) = sessions.iter().find(|s| s.id == sid) else {
                continue;
            };
            let b = Arc::clone(&backend);
            let id = sid.clone();
            let activity = tokio::task::spawn_blocking(move || b.screen_activity(&id))
                .await
                .ok()
                .flatten();
            if let Some(kind) = tracker.observe(&sid, activity, Instant::now()) {
                self.broadcast(ServerMsg::Attention {
                    session_id: sid.clone(),
                    kind,
                    title: session.title.clone(),
                });
            }
        }
        tracker.retain(|id| prev_status.contains_key(id));
    }

    fn broadcast(&self, msg: ServerMsg) {
        let txs: Vec<mpsc::Sender<ServerMsg>> = self
            .conns
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|c| c.tx.clone())
            .collect();
        for tx in txs {
            let _ = tx.try_send(msg.clone());
        }
    }

    #[cfg(test)]
    pub(crate) fn connection_count(&self) -> usize {
        self.conns.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}
