//! `MobileService`: `[mobile]` config, server lifecycle, paired devices, phone connections, and
//! the watcher that pushes `sessions` / `attention` frames while at least one phone is connected.

use crate::domain::config::MobileConfig;
use crate::domain::session::SessionStatus;
use crate::mobile::attention::AttentionTracker;
use crate::mobile::backend::MobileBackend;
use crate::mobile::devices::{DeviceInfo, DeviceStore, PairError, Pairing};
use crate::mobile::mirror::MobileMirror;
use crate::mobile::protocol::{MobileSession, ServerMsg};
use crate::mobile::serve::{SystemTailscale, TailscaleCli};
use crate::mobile::server::{spawn_server, AssetSource};
use crate::team::hub::LocalSessions;
use chrono::Utc;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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
    pub tailscale_ip: Option<String>,
    /// e.g. "Tailscale not detected".
    pub error: Option<String>,
    pub machine_name: String,
    /// False when the build has no `mobile.html` (dev build without assets).
    pub assets_available: bool,
    pub devices: Vec<DeviceInfo>,
    /// Ids of the devices connected right now.
    pub connected_device_ids: Vec<String>,
}

/// Reply of `start_mobile_pairing`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    pub code: String,
    /// `http://<ip>:<port>/mobile#pair=<code>` (what the QR encodes).
    pub url: String,
    pub qr_svg: String,
    pub expires_at: String,
}

#[derive(Default)]
struct Runtime {
    listen_addr: Option<SocketAddr>,
    /// `https://machine.tailnet.ts.net[:port]` while Tailscale Serve publishes the server.
    public_base: Option<String>,
    /// HTTPS port Velox turned on with `tailscale serve` (turned off on restart/disable).
    serve_port_active: Option<u16>,
    error: Option<String>,
    tailscale_ip: Option<Ipv4Addr>,
}

struct Conn {
    device_id: String,
    tx: mpsc::Sender<ServerMsg>,
    kill: watch::Sender<bool>,
    /// Fingerprint of the last `sessions` list this phone received.
    last_sessions: String,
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
    watcher_running: AtomicBool,
    nudge: Notify,
    listener: RwLock<Option<StatusListener>>,
    tailscale: RwLock<Arc<dyn TailscaleCli>>,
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
            watcher_running: AtomicBool::new(false),
            nudge: Notify::new(),
            listener: RwLock::new(None),
            tailscale: RwLock::new(Arc::new(SystemTailscale)),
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
            let changed = *cfg != next;
            *cfg = next;
            changed
        };
        if changed {
            self.restart_server().await;
        }
    }

    pub async fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        let mut lc = self.lifecycle.lock().await;
        if let Some(handle) = lc.take() {
            let _ = handle.shutdown_tx.send(());
            let _ = handle.task.await;
        }
    }

    async fn restart_server(self: &Arc<Self>) {
        let mut lc = self.lifecycle.lock().await;
        if let Some(handle) = lc.take() {
            let _ = handle.shutdown_tx.send(());
            let _ = handle.task.await;
        }
        self.close_all_connections();
        self.pairing.cancel();
        self.turn_off_serve().await;
        if self.shutting_down.load(Ordering::SeqCst) {
            return;
        }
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
        tailscale_ip: Option<Ipv4Addr>,
    ) {
        {
            let mut rt = self.runtime.write().unwrap_or_else(|e| e.into_inner());
            rt.listen_addr = listen_addr;
            rt.error = error;
            rt.tailscale_ip = tailscale_ip;
        }
        self.notify_status();
    }

    pub fn tailscale_cli(&self) -> Arc<dyn TailscaleCli> {
        Arc::clone(&self.tailscale.read().unwrap_or_else(|e| e.into_inner()))
    }

    /// Replaces the `tailscale` CLI (tests).
    pub fn set_tailscale_cli(&self, cli: Arc<dyn TailscaleCli>) {
        *self.tailscale.write().unwrap_or_else(|e| e.into_inner()) = cli;
    }

    /// Records the result of `tailscale serve` for the running server.
    pub(crate) fn set_serve_state(&self, https_port: u16, result: Result<String, String>) {
        {
            let mut rt = self.runtime.write().unwrap_or_else(|e| e.into_inner());
            match result {
                Ok(base) => {
                    rt.public_base = Some(base);
                    rt.serve_port_active = Some(https_port);
                    rt.error = None;
                }
                Err(err) => {
                    rt.public_base = None;
                    rt.error = Some(err);
                }
            }
        }
        self.notify_status();
    }

    /// Removes the Serve entry Velox created, if any.
    async fn turn_off_serve(&self) {
        let port = {
            let mut rt = self.runtime.write().unwrap_or_else(|e| e.into_inner());
            rt.public_base = None;
            rt.serve_port_active.take()
        };
        if let Some(port) = port {
            let cli = self.tailscale_cli();
            let res = tokio::task::spawn_blocking(move || crate::mobile::serve::disable(&*cli, port))
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
            if let Err(err) = res {
                tracing::warn!(%err, port, "Failed to turn off tailscale serve");
            }
        }
    }

    /// Base URL the phone uses: the Serve HTTPS URL in that mode, else `http://ip:port`.
    pub fn public_base(&self) -> Option<String> {
        let serve = self.config_snapshot().tailscale_serve;
        let rt = self.runtime.read().unwrap_or_else(|e| e.into_inner());
        if serve {
            rt.public_base.clone()
        } else {
            rt.listen_addr.map(base_url)
        }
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
            tailscale_ip: rt.tailscale_ip.map(|ip| ip.to_string()),
            error: rt.error.clone(),
            machine_name: self.machine_name(),
            assets_available,
            devices: self.devices.list(),
            connected_device_ids: connected,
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
        let Some(base) = self.public_base() else {
            return Err("The mobile server is not running".to_string());
        };
        let now = Instant::now();
        let code = self.pairing.start(now);
        let url = format!("{base}/mobile#pair={code}");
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

    /// Redeems a pairing code for a new device token.
    pub(crate) fn pair(&self, code: &str, device_name: &str, ip: IpAddr) -> Result<String, PairError> {
        self.pairing.redeem(code, ip, Instant::now())?;
        match self.devices.add(device_name) {
            Ok((_, token)) => {
                self.notify_status();
                Ok(token)
            }
            Err(err) => {
                tracing::warn!(%err, "Failed to persist paired phone");
                Err(PairError::Invalid)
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
