//! Spotify inside Velox, from least to most setup:
//!
//! 1. Desktop mode (default, no login): the Spotify app of this PC, seen and controlled through
//!    Windows (`smtc.rs`) and given music with `spotify:` links (`desktop.rs`).
//! 2. App mode: a login with the user's own Spotify app adds playlists, search and sound from
//!    Velox itself (`web.rs`). If Spotify refuses the saved login, `reconnect` is set and
//!    everything keeps working in desktop mode.
//! 3. librespot (legacy login, Premium): Velox as a Connect device. Many accounts get no audio
//!    keys and its shared client id is throttled, so it is only the last resort. Nothing of it
//!    runs until needed; after [`IDLE_DISCONNECT`] without playing, the session is closed.

mod api;
mod desktop;
mod lyrics;
mod problem;
mod smtc;
mod web;

pub use api::{Page, PlaylistItem, SearchResults, TrackItem};
pub use desktop::DesktopPlay;
pub(crate) use desktop::open_uri;
pub use lyrics::SpotifyLyrics;
pub use web::app_client_id as saved_app_client_id;

use librespot_connect::{
    ConnectConfig, LoadContextOptions, LoadRequest, LoadRequestOptions, Options, PlayingTrack,
    Spirc,
};
use librespot_core::{
    authentication::Credentials,
    cache::Cache,
    config::{DeviceType, SessionConfig},
    session::Session,
};
use librespot_metadata::audio::{AudioItem, UniqueFields};
use librespot_playback::{
    audio_backend,
    config::{AudioFormat, Bitrate, PlayerConfig},
    mixer::{self, MixerConfig},
    player::{Player, PlayerEvent},
};
use serde::Serialize;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Spotify only accepts these loopback redirect URIs for its desktop client id.
const REDIRECT_URI: &str = "http://127.0.0.1:8898/login";
const REDIRECT_ADDR: &str = "127.0.0.1:8898";
const SCOPES: &[&str] = &[
    "streaming",
    "user-read-private",
    "user-library-read",
    "playlist-read-private",
    "playlist-read-collaborative",
    "user-read-playback-state",
    "user-modify-playback-state",
    "user-read-currently-playing",
];
/// Close the session after this long without playing (frees the socket and audio thread).
const IDLE_DISCONNECT: Duration = Duration::from_secs(20 * 60);
/// Give up on a browser login nobody finished.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Let the app start before checking the saved login.
const RESTORE_DELAY: Duration = Duration::from_secs(5);
pub const STATE_EVENT: &str = "spotify-state";

const LOGIN_DONE_HTML: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>Velox</title></head>\
<body style=\"font-family:system-ui;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0\">\
<div style=\"text-align:center\"><h2>Listo &#10003;</h2><p>Ya puedes cerrar esta pestaña y volver a Velox.</p></div></body></html>";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub uri: String,
    pub name: String,
    pub artists: String,
    pub album: String,
    pub image: Option<String>,
    pub duration_ms: u32,
}

/// Everything the UI shows; pushed as [`STATE_EVENT`] whenever it changes.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpotifyState {
    /// Credentials are saved: Velox can connect without the browser.
    pub logged_in: bool,
    pub connected: bool,
    pub connecting: bool,
    /// Waiting for the user to finish the login in the browser.
    pub logging_in: bool,
    pub user: Option<String>,
    pub track: Option<NowPlaying>,
    pub playing: bool,
    pub position_ms: u32,
    /// Epoch ms when `position_ms` was measured (the UI advances it while playing).
    pub position_at: i64,
    pub shuffle: bool,
    /// 0..1
    pub volume: f32,
    pub error: Option<String>,
    /// App mode: the user's own Spotify app is connected and audio plays through the Web
    /// Playback SDK in the WebView (see `web.rs`).
    pub web_mode: bool,
    /// Active playback source: "none", "smtc", "librespot", or "web".
    pub source: String,
    /// Friendly label when synced via Windows SMTC (e.g. "Spotify Desktop").
    pub source_name: Option<String>,
    /// True when Windows SMTC currently detects a Spotify media session.
    pub desktop_detected: bool,
    /// The Spotify desktop app is installed on this PC.
    pub desktop_installed: bool,
    /// Spotify refused the saved login: desktop mode until the user logs in again.
    pub reconnect: bool,
}

struct Connection {
    session: Session,
    spirc: Arc<Spirc>,
    generation: u64,
}

#[derive(Default)]
struct Tokens {
    /// Web API token from the OAuth login (or its refresh) and when it expires.
    oauth: Option<(String, Instant)>,
    /// App mode: access token of the user's own app and when it expires.
    app: Option<(String, Instant)>,
    /// App mode: Spotify user id (for the liked-songs context).
    app_user: Option<String>,
}

struct ServiceInner {
    state: SpotifyState,
    /// True while librespot has an active track loaded in Velox.
    librespot_has_track: bool,
}

pub struct SpotifyService {
    inner: Mutex<ServiceInner>,
    conn: tokio::sync::Mutex<Option<Connection>>,
    tokens: tokio::sync::Mutex<Tokens>,
    generation: AtomicU64,
    login_id: AtomicU64,
    http: reqwest::Client,
    /// Spotify answered 429: no Web API call goes out before this instant.
    rate_limited_until: Mutex<Option<Instant>>,
    /// App mode: device id of the Web Playback SDK player in the WebView.
    web_device: Mutex<Option<String>>,
    /// In-memory LRCLIB cache (hits and confirmed misses).
    lyrics_cache: Mutex<lyrics::LyricsCache>,
    /// Latest Windows SMTC snapshot (live desktop Spotify sync, zero login required).
    smtc_snapshot: Mutex<Option<smtc::SmtcSnapshot>>,
    /// Handle to send transport commands to the Windows SMTC worker thread.
    smtc: OnceLock<smtc::SmtcHandle>,
    app: OnceLock<AppHandle>,
}

/// Decide whether a playback command or seek should route to Windows SMTC instead of OAuth/Web.
fn should_route_to_smtc(
    st: &SpotifyState,
    action: Option<&str>,
    target_smtc: Option<bool>,
) -> bool {
    if action == Some("here") {
        return false;
    }
    match target_smtc {
        Some(true) => true,
        Some(false) => false,
        None => (!st.web_mode || st.reconnect) && st.source == "smtc",
    }
}

/// Longest `Retry-After` Velox waits out by itself; longer ones are reported to the user.
const MAX_AUTO_WAIT: Duration = Duration::from_secs(8);

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn cache_dir() -> PathBuf {
    crate::domain::config::velox_config_dir().join("spotify")
}

fn refresh_token_path() -> PathBuf {
    cache_dir().join("refresh_token")
}

fn open_cache() -> Result<Cache, String> {
    let dir = cache_dir();
    // Credentials and volume only: no audio file cache on disk.
    Cache::new(Some(&dir), Some(&dir), None, None)
        .map_err(|e| {
            tracing::warn!(error = %e, "could not open the Spotify cache");
            problem::UNKNOWN.to_string()
        })
}

/// Same device id every launch, so Spotify keeps one "Velox" device instead of a new one.
fn stable_device_id() -> String {
    let path = cache_dir().join("device_id");
    if let Ok(id) = std::fs::read_to_string(&path) {
        let id = id.trim().to_string();
        if !id.is_empty() {
            return id;
        }
    }
    let id = uuid::Uuid::new_v4().as_hyphenated().to_string();
    let _ = std::fs::create_dir_all(cache_dir());
    let _ = std::fs::write(&path, &id);
    id
}

fn oauth_client() -> Result<librespot_oauth::OAuthClient, String> {
    librespot_oauth::OAuthClientBuilder::new(
        &SessionConfig::default().client_id,
        REDIRECT_URI,
        SCOPES.to_vec(),
    )
    .open_in_browser()
    .with_custom_message(LOGIN_DONE_HTML)
    .build()
    .map_err(|_| problem::LOGIN_FAILED.to_string())
}

/// Smallest cover at least `min` px wide (lists use tiny covers to keep memory low).
fn pick_cover(item: &AudioItem, min: i32) -> Option<String> {
    let mut covers: Vec<_> = item.covers.iter().collect();
    covers.sort_by_key(|c| c.width);
    covers
        .iter()
        .find(|c| c.width >= min)
        .or(covers.last())
        .map(|c| c.url.clone())
}

fn now_playing(item: &AudioItem) -> NowPlaying {
    let (artists, album) = match &item.unique_fields {
        UniqueFields::Track { artists, album, .. } => (
            artists.iter().map(|a| a.name.as_str()).collect::<Vec<_>>().join(", "),
            album.clone(),
        ),
        UniqueFields::Episode { show_name, .. } => (show_name.clone(), String::new()),
        UniqueFields::Local { artists, album, .. } => (
            artists.clone().unwrap_or_default(),
            album.clone().unwrap_or_default(),
        ),
    };
    NowPlaying {
        uri: item.uri.clone(),
        name: item.name.clone(),
        artists,
        album,
        image: pick_cover(item, 300),
        duration_ms: item.duration_ms,
    }
}

fn connect_error_code(text: &str) -> &'static str {
    let text = text.to_ascii_lowercase();
    if text.contains("premium") {
        problem::PREMIUM
    } else if text.contains("credentials") {
        problem::SESSION_EXPIRED
    } else {
        problem::OFFLINE
    }
}

impl SpotifyService {
    pub fn new() -> Arc<Self> {
        let http = reqwest::Client::builder()
            .user_agent(concat!("velox/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_default();
        let web_mode = web::app_mode_ready();
        let logged_in = web_mode || open_cache().is_ok_and(|c| c.credentials().is_some());
        Arc::new(Self {
            inner: Mutex::new(ServiceInner {
                state: SpotifyState {
                    logged_in,
                    web_mode,
                    volume: 0.5,
                    source: "none".to_string(),
                    desktop_installed: desktop::installed(),
                    ..Default::default()
                },
                librespot_has_track: false,
            }),
            conn: tokio::sync::Mutex::new(None),
            tokens: tokio::sync::Mutex::new(Tokens::default()),
            generation: AtomicU64::new(0),
            login_id: AtomicU64::new(0),
            http,
            rate_limited_until: Mutex::new(None),
            web_device: Mutex::new(None),
            lyrics_cache: Mutex::new(lyrics::LyricsCache::default()),
            smtc_snapshot: Mutex::new(None),
            smtc: OnceLock::new(),
            app: OnceLock::new(),
        })
    }

    pub fn set_app_handle(&self, app: AppHandle) {
        let _ = self.app.set(app);
    }

    /// Start the background Windows SMTC monitor once so Spotify Desktop syncs with zero login.
    pub fn start_smtc(self: &Arc<Self>) {
        if self.smtc.get().is_some() {
            return;
        }
        let svc = Arc::clone(self);
        let handle = smtc::spawn_monitor(move |snap| {
            svc.on_smtc_update(snap);
        });
        let _ = self.smtc.set(handle);
    }

    /// Check the saved app login shortly after launch, in silence. A refused login only sets
    /// `reconnect`; without a network nothing changes and the next use tries again.
    pub fn restore_login(self: &Arc<Self>) {
        if !self.state().web_mode {
            return;
        }
        let svc = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(RESTORE_DELAY).await;
            if svc.app_token(false).await.is_ok() {
                svc.fetch_profile().await;
            }
        });
    }

    /// App login saved and not refused by Spotify.
    fn account_usable(&self) -> bool {
        let st = self.state();
        st.web_mode && !st.reconnect
    }

    fn on_smtc_update(&self, snap: Option<smtc::SmtcSnapshot>) {
        if let Ok(mut guard) = self.smtc_snapshot.lock() {
            *guard = snap.clone();
        }
        self.apply_smtc_snapshot(snap);
    }

    fn apply_smtc_snapshot(&self, snap: Option<smtc::SmtcSnapshot>) {
        self.update_inner(|inner| {
            let s = &mut inner.state;
            s.desktop_detected = snap.is_some();
            // Installed while Velox was open.
            s.desktop_installed |= snap
                .as_ref()
                .is_some_and(|snap| snap.source_label == "Spotify Desktop");
            if inner.librespot_has_track && s.connected && !s.web_mode {
                return;
            }
            match snap {
                Some(snap) => {
                    s.source = "smtc".to_string();
                    s.source_name = Some(snap.source_label);
                    s.track = Some(snap.track);
                    s.playing = snap.playing;
                    s.position_ms = snap.position_ms;
                    s.position_at = snap.position_at;
                    s.shuffle = snap.shuffle;
                }
                None => {
                    if s.source == "smtc" {
                        s.source = if s.connected {
                            "librespot"
                        } else {
                            "none"
                        }
                        .to_string();
                        s.source_name = None;
                        s.track = None;
                        s.playing = false;
                        s.position_ms = 0;
                        s.position_at = 0;
                    }
                }
            }
        });
    }

    fn reapply_cached_smtc(&self) {
        let snap = self.smtc_snapshot.lock().ok().and_then(|g| g.clone());
        self.apply_smtc_snapshot(snap);
    }

    pub fn state(&self) -> SpotifyState {
        self.inner
            .lock()
            .map(|inner| inner.state.clone())
            .unwrap_or_default()
    }

    fn update(&self, f: impl FnOnce(&mut SpotifyState)) {
        self.update_inner(|inner| f(&mut inner.state));
    }

    fn update_inner(&self, f: impl FnOnce(&mut ServiceInner)) {
        let snapshot = {
            let Ok(mut guard) = self.inner.lock() else {
                return;
            };
            f(&mut guard);
            guard.state.clone()
        };
        if let Some(app) = self.app.get() {
            let _ = app.emit(STATE_EVENT, snapshot);
        }
    }

    fn handle_librespot_stopped(&self) {
        self.update_inner(|inner| {
            inner.librespot_has_track = false;
            let s = &mut inner.state;
            if s.source == "librespot" {
                s.playing = false;
                s.position_ms = 0;
                s.position_at = now_ms();
                s.track = None;
                s.source = "none".to_string();
            }
        });
        self.reapply_cached_smtc();
    }

    // ---------------------------------------------------------------- login / connection

    /// Run a browser OAuth login; `None` when the user cancelled it.
    async fn browser_login(
        self: &Arc<Self>,
        client: librespot_oauth::OAuthClient,
    ) -> Result<Option<librespot_oauth::OAuthToken>, String> {
        if self.state().logging_in {
            return Err(problem::LOGIN_BUSY.into());
        }
        self.update(|s| {
            s.logging_in = true;
            s.error = None;
        });

        // The listener blocks until the browser comes back; time it out so the port is freed.
        let login_id = self.login_id.fetch_add(1, Ordering::SeqCst) + 1;
        let svc = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(LOGIN_TIMEOUT).await;
            if svc.login_id.load(Ordering::SeqCst) == login_id && svc.state().logging_in {
                svc.cancel_login();
            }
        });

        let result = tauri::async_runtime::spawn_blocking(move || client.get_access_token())
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r.map_err(|e| e.to_string()));
        let was_cancelled = !self.state().logging_in;
        self.update(|s| s.logging_in = false);

        match result {
            Ok(token) => Ok(Some(token)),
            Err(_) if was_cancelled => Ok(None),
            Err(e) => {
                tracing::warn!(error = %e, "Spotify login failed");
                Err(problem::LOGIN_FAILED.into())
            }
        }
    }

    /// One-click login. With a saved client id it is always the app login: the legacy one must
    /// never replace a working app configuration.
    pub async fn login(self: &Arc<Self>) -> Result<(), String> {
        if let Some(client_id) = web::app_client_id() {
            return self.app_login(client_id).await;
        }
        let client = oauth_client()?;
        let Some(token) = self.browser_login(client).await? else {
            return Ok(()); // cancelled
        };
        if !token.refresh_token.is_empty() {
            let _ = std::fs::create_dir_all(cache_dir());
            let _ = std::fs::write(refresh_token_path(), &token.refresh_token);
        }
        self.tokens.lock().await.oauth = Some((token.access_token.clone(), token.expires_at));
        self.disconnect().await;
        self.connect(Some(Credentials::with_access_token(token.access_token)))
            .await
    }

    /// Stop waiting for the browser login (frees the local port).
    pub fn cancel_login(&self) {
        if !self.state().logging_in {
            return;
        }
        self.update(|s| s.logging_in = false);
        // Wake the blocking listener with a request that carries no code.
        if let Ok(mut stream) = std::net::TcpStream::connect(REDIRECT_ADDR) {
            use std::io::Write;
            let _ = stream.write_all(b"GET /login?error=cancelled HTTP/1.1\r\n\r\n");
        }
    }

    /// Connect with saved credentials when not connected yet.
    pub async fn ensure_connected(self: &Arc<Self>) -> Result<(), String> {
        // App mode plays through the WebView: no librespot session.
        if self.state().web_mode {
            return Ok(());
        }
        if self.conn.lock().await.is_some() {
            return Ok(());
        }
        self.connect(None).await
    }

    async fn connect(self: &Arc<Self>, credentials: Option<Credentials>) -> Result<(), String> {
        let mut guard = self.conn.lock().await;
        if guard.is_some() {
            return Ok(());
        }
        let cache = open_cache()?;
        let Some(credentials) = credentials.or_else(|| cache.credentials()) else {
            self.update(|s| s.logged_in = false);
            return Err(problem::SESSION_EXPIRED.to_string());
        };
        self.update(|s| {
            s.connecting = true;
            s.error = None;
        });

        let session_config = SessionConfig {
            device_id: stable_device_id(),
            ..SessionConfig::default()
        };
        let session = Session::new(session_config, Some(cache.clone()));

        let built = (|| {
            let mixer_fn = mixer::find(Some("softvol")).ok_or("Mezclador de audio no disponible")?;
            let mixer = mixer_fn(MixerConfig::default())
                .map_err(|_| "No se pudo crear el mezclador de audio")?;
            let sink_builder = audio_backend::find(None).ok_or("No hay salida de audio")?;
            let player_config = PlayerConfig {
                // 160 kbps: plenty for background music, half the decode work of 320.
                bitrate: Bitrate::Bitrate160,
                // No position ticks: the UI extrapolates from play/pause/seek events.
                position_update_interval: None,
                ..PlayerConfig::default()
            };
            let player = Player::new(
                player_config,
                session.clone(),
                mixer.get_soft_volume(),
                move || sink_builder(None, AudioFormat::default()),
            );
            Ok::<_, &str>((mixer, player))
        })();
        let (mixer, player) = match built {
            Ok(parts) => parts,
            Err(e) => {
                self.update(|s| s.connecting = false);
                tracing::warn!(error = %e, "could not start the Spotify player");
                return Err(problem::PLAYER_FAILED.into());
            }
        };
        let events = player.get_player_event_channel();
        let initial_volume = cache.volume().unwrap_or(u16::MAX / 2);
        let connect_config = ConnectConfig {
            name: "Velox".to_string(),
            device_type: DeviceType::Computer,
            initial_volume,
            ..ConnectConfig::default()
        };

        let (spirc, task) =
            match Spirc::new(connect_config, session.clone(), credentials, player, mixer).await {
                Ok(parts) => parts,
                Err(e) => {
                    tracing::warn!(error = %e, "could not connect to Spotify");
                    self.update(|s| s.connecting = false);
                    return Err(connect_error_code(&e.to_string()).into());
                }
            };

        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let svc = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            task.await;
            svc.on_disconnected(generation).await;
        });
        let svc = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            svc.event_loop(events, cache, generation).await;
        });

        *guard = Some(Connection {
            session,
            spirc: Arc::new(spirc),
            generation,
        });
        drop(guard);
        self.update(|s| {
            s.logged_in = true;
            s.connected = true;
            s.connecting = false;
            s.volume = f32::from(initial_volume) / f32::from(u16::MAX);
        });

        tauri::async_runtime::spawn(Arc::clone(self).fetch_profile());
        Ok(())
    }

    /// Name of the account. Boxed with an explicit `Send` type: it calls back into
    /// `api_get` (which may `connect`), and the compiler cannot prove `Send` through that cycle.
    fn fetch_profile(self: Arc<Self>) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        let svc = self;
        Box::pin(async move {
            if let Ok(me) = svc.api_get("/me").await {
                let name = me
                    .get("display_name")
                    .and_then(|v| v.as_str())
                    .or_else(|| me.get("id").and_then(|v| v.as_str()))
                    .map(ToOwned::to_owned);
                // No warning about the plan here: `product` is missing for Personal tier apps, and
                // the desktop app works without Premium. Playing in Velox reports it if needed.
                svc.update(|s| s.user = name);
            }
        })
    }

    async fn on_disconnected(&self, generation: u64) {
        let mut guard = self.conn.lock().await;
        if guard.as_ref().is_some_and(|c| c.generation == generation) {
            *guard = None;
            drop(guard);
            self.update_inner(|inner| {
                inner.librespot_has_track = false;
                let s = &mut inner.state;
                s.connected = false;
                s.connecting = false;
                if s.source == "librespot" {
                    s.playing = false;
                    s.source = "none".to_string();
                }
            });
            self.reapply_cached_smtc();
        }
    }

    /// Close the session (the "Velox" device disappears from Spotify).
    pub async fn disconnect(&self) {
        let conn = self.conn.lock().await.take();
        if let Some(conn) = conn {
            let _ = conn.spirc.shutdown();
        }
        self.update_inner(|inner| {
            inner.librespot_has_track = false;
            let s = &mut inner.state;
            s.connected = false;
            s.connecting = false;
            if s.source == "librespot" {
                s.playing = false;
                s.source = "none".to_string();
            }
        });
        self.reapply_cached_smtc();
    }

    /// Forget the account: disconnect and delete the saved credentials.
    pub async fn logout(&self) {
        self.disconnect().await;
        {
            let mut tokens = self.tokens.lock().await;
            tokens.oauth = None;
            tokens.app = None;
            tokens.app_user = None;
        }
        self.app_forget();
        self.set_web_device(None);
        let dir = cache_dir();
        let _ = std::fs::remove_file(dir.join("credentials.json"));
        let _ = std::fs::remove_file(refresh_token_path());
        self.update_inner(|inner| {
            inner.librespot_has_track = false;
            let vol = inner.state.volume;
            inner.state = SpotifyState {
                volume: vol,
                source: "none".to_string(),
                desktop_installed: inner.state.desktop_installed,
                ..Default::default()
            };
        });
        self.reapply_cached_smtc();
    }

    async fn event_loop(
        self: Arc<Self>,
        mut events: librespot_playback::player::PlayerEventChannel,
        cache: Cache,
        generation: u64,
    ) {
        let mut last_active = Instant::now();
        loop {
            let event = tokio::select! {
                ev = events.recv() => ev,
                _ = tokio::time::sleep(Duration::from_secs(60)) => {
                    let st = self.state();
                    let librespot_playing = st.source == "librespot" && st.playing;
                    let idle = !librespot_playing && last_active.elapsed() >= IDLE_DISCONNECT;
                    let current = self.conn.lock().await.as_ref().map(|c| c.generation);
                    if current != Some(generation) {
                        break;
                    }
                    if idle {
                        self.disconnect().await;
                        break;
                    }
                    continue;
                }
            };
            let Some(event) = event else { break };
            match event {
                PlayerEvent::TrackChanged { audio_item } => {
                    let track = now_playing(&audio_item);
                    self.update_inner(|inner| {
                        inner.librespot_has_track = true;
                        let s = &mut inner.state;
                        s.source = "librespot".to_string();
                        s.source_name = None;
                        s.track = Some(track);
                    });
                }
                PlayerEvent::Playing { position_ms, .. } => {
                    last_active = Instant::now();
                    self.update_inner(|inner| {
                        inner.librespot_has_track = true;
                        let s = &mut inner.state;
                        s.source = "librespot".to_string();
                        s.source_name = None;
                        s.playing = true;
                        s.position_ms = position_ms;
                        s.position_at = now_ms();
                        s.error = None;
                    });
                }
                PlayerEvent::Paused { position_ms, .. } => {
                    last_active = Instant::now();
                    self.update_inner(|inner| {
                        if !inner.librespot_has_track {
                            return;
                        }
                        let s = &mut inner.state;
                        s.playing = false;
                        s.position_ms = position_ms;
                        s.position_at = now_ms();
                    });
                }
                PlayerEvent::Stopped { .. } => {
                    self.handle_librespot_stopped();
                }
                PlayerEvent::Loading { position_ms, .. }
                | PlayerEvent::Seeked { position_ms, .. }
                | PlayerEvent::PositionCorrection { position_ms, .. } => {
                    self.update_inner(|inner| {
                        if !inner.librespot_has_track {
                            return;
                        }
                        let s = &mut inner.state;
                        s.position_ms = position_ms;
                        s.position_at = now_ms();
                    });
                }
                PlayerEvent::VolumeChanged { volume } => {
                    cache.save_volume(volume);
                    self.update(|s| s.volume = f32::from(volume) / f32::from(u16::MAX));
                }
                PlayerEvent::ShuffleChanged { shuffle } => {
                    self.update_inner(|inner| {
                        if inner.librespot_has_track {
                            inner.state.shuffle = shuffle;
                        }
                    });
                }
                PlayerEvent::Unavailable { .. } => {
                    self.update(|s| s.error = Some(problem::TRACK_UNAVAILABLE.into()));
                }
                _ => {}
            }
        }
    }

    async fn spirc(self: &Arc<Self>) -> Result<(Arc<Spirc>, String), String> {
        self.ensure_connected().await?;
        let guard = self.conn.lock().await;
        let conn = guard.as_ref().ok_or(problem::OFFLINE)?;
        Ok((Arc::clone(&conn.spirc), conn.session.username()))
    }

    // ---------------------------------------------------------------- playback

    /// Play a context (playlist, album, "liked") from `track_uri`, or a single track.
    pub async fn play(
        self: &Arc<Self>,
        context_uri: Option<String>,
        track_uri: Option<String>,
        shuffle: bool,
    ) -> Result<(), String> {
        if self.state().web_mode {
            return self.web_play(context_uri, track_uri, shuffle).await;
        }
        let (spirc, username) = self.spirc().await?;
        let context_uri = context_uri.map(|c| {
            if c == "liked" {
                format!("spotify:user:{username}:collection")
            } else {
                c
            }
        });
        let options = LoadRequestOptions {
            start_playing: true,
            seek_to: 0,
            context_options: Some(LoadContextOptions::Options(Options {
                shuffle,
                repeat: false,
                repeat_track: false,
            })),
            playing_track: if shuffle {
                None
            } else {
                track_uri.clone().map(PlayingTrack::Uri)
            },
        };
        let request = match (context_uri, track_uri) {
            (Some(context), _) => LoadRequest::from_context_uri(context, options),
            (None, Some(track)) => LoadRequest::from_tracks(vec![track], options),
            (None, None) => return Err(problem::NOT_FOUND.into()),
        };
        let send = || -> Result<(), librespot_core::Error> {
            spirc.activate()?;
            spirc.load(request)?;
            Ok(())
        };
        send().map_err(|_| problem::PLAYBACK.to_string())
    }

    /// `toggle`, `play`, `pause`, `next`, `prev`, `shuffle_on`, `shuffle_off`, `here`.
    pub async fn control(
        self: &Arc<Self>,
        action: &str,
        target_smtc: Option<bool>,
    ) -> Result<(), String> {
        let st = self.state();
        if should_route_to_smtc(&st, Some(action), target_smtc) {
            let smtc = self
                .smtc
                .get()
                .ok_or(problem::DESKTOP_FAILED)?;
            return smtc.control(action).await;
        }
        if st.web_mode {
            return self.web_control(action).await;
        }
        let (spirc, _) = self.spirc().await?;
        let nothing_loaded = !self
            .inner
            .lock()
            .map(|inner| inner.librespot_has_track)
            .unwrap_or(false);
        let result = match action {
            // With nothing loaded here, take over what plays on the phone/PC ("listen here").
            "here" => spirc.transfer(None),
            "toggle" if nothing_loaded => spirc.transfer(None),
            "toggle" => spirc.play_pause(),
            "play" => spirc.play(),
            "pause" => spirc.pause(),
            "next" => spirc.next(),
            "prev" => spirc.prev(),
            "shuffle_on" => spirc.shuffle(true),
            "shuffle_off" => spirc.shuffle(false),
            _ => return Err(problem::UNKNOWN.into()),
        };
        result.map_err(|_| problem::PLAYBACK.to_string())
    }

    pub async fn set_volume(self: &Arc<Self>, volume: f32) -> Result<(), String> {
        if self.state().web_mode {
            return self.web_set_volume(volume).await;
        }
        let (spirc, _) = self.spirc().await?;
        let v = (volume.clamp(0.0, 1.0) * f32::from(u16::MAX)).round() as u16;
        self.update(|s| s.volume = volume.clamp(0.0, 1.0));
        spirc.set_volume(v).map_err(|_| problem::PLAYBACK.to_string())
    }

    pub async fn seek(
        self: &Arc<Self>,
        position_ms: u32,
        target_smtc: Option<bool>,
    ) -> Result<(), String> {
        let st = self.state();
        if should_route_to_smtc(&st, None, target_smtc) {
            let smtc = self
                .smtc
                .get()
                .ok_or(problem::DESKTOP_FAILED)?;
            return smtc.seek(position_ms).await;
        }
        if st.web_mode {
            return self.web_seek(position_ms).await;
        }
        let (spirc, _) = self.spirc().await?;
        spirc
            .set_position_ms(position_ms)
            .map_err(|_| problem::PLAYBACK.to_string())
    }

    // ---------------------------------------------------------------- Web API token

    /// Bearer token for api.spotify.com: the OAuth token (refreshed with the saved refresh
    /// token), or the session's own token when that is unavailable.
    async fn api_token(self: &Arc<Self>, skip_oauth: bool) -> Result<String, String> {
        // App mode: only the user's app token (the shared one is throttled).
        if self.state().web_mode {
            return self.app_token(skip_oauth).await;
        }
        if !skip_oauth {
            let mut tokens = self.tokens.lock().await;
            if let Some((token, expires)) = &tokens.oauth {
                if Instant::now() + Duration::from_secs(60) < *expires {
                    return Ok(token.clone());
                }
            }
            if let Ok(refresh) = std::fs::read_to_string(refresh_token_path()) {
                let refresh = refresh.trim().to_string();
                if !refresh.is_empty() {
                    if let Ok(client) = oauth_client() {
                        if let Ok(new) = client.refresh_token_async(&refresh).await {
                            if !new.refresh_token.is_empty() && new.refresh_token != refresh {
                                let _ = std::fs::write(refresh_token_path(), &new.refresh_token);
                            }
                            tokens.oauth = Some((new.access_token.clone(), new.expires_at));
                            return Ok(new.access_token);
                        }
                    }
                }
            }
        }
        self.ensure_connected().await?;
        let session = {
            let guard = self.conn.lock().await;
            guard.as_ref().map(|c| c.session.clone())
        }
        .ok_or(problem::OFFLINE)?;
        if let Ok(token) = session.login5().auth_token().await {
            return Ok(token.access_token);
        }
        session
            .token_provider()
            .get_token(&SCOPES.join(","))
            .await
            .map(|t| t.access_token)
            .map_err(|_| problem::SESSION_EXPIRED.to_string())
    }

    pub(crate) async fn api_get(self: &Arc<Self>, path: &str) -> Result<serde_json::Value, String> {
        self.api_send("GET", path, None).await
    }

    /// Web API call; 204/empty answers come back as `Null`. Waits out short 429s by itself.
    pub(crate) async fn api_send(
        self: &Arc<Self>,
        method: &str,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<serde_json::Value, String> {
        let url = format!("https://api.spotify.com/v1{path}");
        let method = reqwest::Method::from_bytes(method.as_bytes())
            .map_err(|_| problem::UNKNOWN.to_string())?;
        let mut auth_retries = 0;
        let mut rate_retries = 0;
        loop {
            // Respect a 429 from any earlier call instead of hammering the API.
            let blocked = self
                .rate_limited_until
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .and_then(|until| until.checked_duration_since(Instant::now()));
            if let Some(wait) = blocked {
                if wait > MAX_AUTO_WAIT {
                    return Err(problem::rate_limited(wait.as_secs() + 1));
                }
                tokio::time::sleep(wait).await;
            }

            let token = self.api_token(auth_retries > 0).await?;
            let mut req = self.http.request(method.clone(), &url).bearer_auth(&token);
            req = match &body {
                Some(b) => req.json(b),
                // PUT/POST without a body still need a length for Spotify.
                None if method != reqwest::Method::GET => req.header("Content-Length", "0"),
                None => req,
            };
            let resp = req
                .send()
                .await
                .map_err(|_| problem::OFFLINE.to_string())?;
            let status = resp.status();
            if status.is_success() {
                let bytes = resp
                    .bytes()
                    .await
                    .map_err(|_| problem::UNKNOWN.to_string())?;
                if bytes.iter().all(u8::is_ascii_whitespace) {
                    return Ok(serde_json::Value::Null);
                }
                return serde_json::from_slice(&bytes)
                    .map_err(|_| problem::UNKNOWN.to_string());
            }
            match status.as_u16() {
                401 if auth_retries == 0 => {
                    self.tokens.lock().await.oauth = None;
                    auth_retries += 1;
                }
                401 => {
                    // A token renewed a moment ago is refused too: the login is no longer good.
                    if self.state().web_mode {
                        self.update(|s| s.reconnect = true);
                    }
                    return Err(problem::SESSION_EXPIRED.into());
                }
                429 => {
                    let secs = resp
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.trim().parse::<u64>().ok())
                        .unwrap_or(5)
                        .max(1);
                    let wait = Duration::from_secs(secs);
                    {
                        let mut until =
                            self.rate_limited_until.lock().unwrap_or_else(|e| e.into_inner());
                        let next = Instant::now() + wait;
                        if until.is_none_or(|u| u < next) {
                            *until = Some(next);
                        }
                    }
                    rate_retries += 1;
                    if wait > MAX_AUTO_WAIT || rate_retries > 3 {
                        return Err(problem::rate_limited(secs));
                    }
                    // Loop: the check at the top sleeps until the window passes.
                }
                403 if self.state().web_mode => {
                    let detail = resp.text().await.unwrap_or_default();
                    return Err(if detail.to_ascii_lowercase().contains("premium") {
                        problem::PREMIUM.to_string()
                    } else if path.starts_with("/playlists/") {
                        problem::PRIVATE_LIST.to_string()
                    } else {
                        problem::APP_ACCESS.to_string()
                    });
                }
                404 if path.starts_with("/me/player") => {
                    return Err(problem::PLAYER_LOST.to_string());
                }
                404 => return Err(problem::NOT_FOUND.to_string()),
                code => {
                    tracing::warn!(code, "unexpected answer from the Spotify Web API");
                    return Err(if code >= 500 { problem::OFFLINE } else { problem::UNKNOWN }.into());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_smtc_snap(title: &str, playing: bool) -> smtc::SmtcSnapshot {
        smtc::SmtcSnapshot {
            track: NowPlaying {
                uri: smtc::build_smtc_uri("Daft Punk", title),
                name: title.to_string(),
                artists: "Daft Punk".to_string(),
                album: "Discovery".to_string(),
                image: None,
                duration_ms: 210_000,
            },
            playing,
            position_ms: 42_000,
            position_at: 1_700_000_000_000,
            shuffle: true,
            source_label: "Spotify Desktop".to_string(),
        }
    }

    #[test]
    fn smtc_updates_state_without_oauth_login_and_clears_when_closed() {
        let svc = SpotifyService::new();
        svc.update(|s| {
            s.logged_in = false;
            s.web_mode = false;
            s.connected = false;
            s.source = "none".to_string();
        });

        svc.on_smtc_update(Some(test_smtc_snap("Harder, Better, Faster, Stronger", true)));
        let st = svc.state();
        assert_eq!(st.source, "smtc");
        assert_eq!(st.source_name.as_deref(), Some("Spotify Desktop"));
        assert!(st.desktop_detected);
        assert!(st.playing);
        assert!(st.shuffle);
        assert_eq!(
            st.track.as_ref().map(|t| t.name.as_str()),
            Some("Harder, Better, Faster, Stronger")
        );

        svc.on_smtc_update(None);
        let cleared = svc.state();
        assert_eq!(cleared.source, "none");
        assert!(!cleared.desktop_detected);
        assert!(!cleared.playing);
        assert!(cleared.track.is_none());
    }

    #[test]
    fn smtc_does_not_clobber_active_librespot_track_and_reclaims_after_stopped() {
        let svc = SpotifyService::new();
        svc.update_inner(|inner| {
            inner.librespot_has_track = true;
            let s = &mut inner.state;
            s.logged_in = true;
            s.web_mode = false;
            s.connected = true;
            s.source = "librespot".to_string();
            s.playing = true;
            s.track = Some(NowPlaying {
                uri: "spotify:track:123".to_string(),
                name: "In Velox".to_string(),
                artists: "Artist".to_string(),
                album: "Album".to_string(),
                image: None,
                duration_ms: 180_000,
            });
        });

        svc.on_smtc_update(Some(test_smtc_snap("Other Song", true)));
        let st = svc.state();
        assert!(st.desktop_detected);
        assert_eq!(st.source, "librespot");
        assert_eq!(st.track.as_ref().map(|t| t.name.as_str()), Some("In Velox"));

        // When playback stops in librespot, SMTC seamlessly takes over again.
        svc.handle_librespot_stopped();
        let after_stop = svc.state();
        assert_eq!(after_stop.source, "smtc");
        assert_eq!(
            after_stop.track.as_ref().map(|t| t.name.as_str()),
            Some("Other Song")
        );
    }

    #[test]
    fn web_mode_control_routing_never_hijacks_active_web_playback_to_smtc() {
        let web_with_smtc_bg = SpotifyState {
            logged_in: true,
            web_mode: true,
            source: "smtc".to_string(),
            desktop_detected: true,
            ..Default::default()
        };
        // Explicit web target or implicit web_mode stays on web API
        assert!(!should_route_to_smtc(&web_with_smtc_bg, Some("shuffle_on"), Some(false)));
        assert!(!should_route_to_smtc(&web_with_smtc_bg, Some("shuffle_on"), None));
        // Transfer "here" never routes to SMTC
        assert!(!should_route_to_smtc(&web_with_smtc_bg, Some("here"), Some(true)));
        // Explicit SMTC target (when frontend shows SMTC fallback) routes to SMTC
        assert!(should_route_to_smtc(&web_with_smtc_bg, Some("toggle"), Some(true)));
        assert!(should_route_to_smtc(&web_with_smtc_bg, None, Some(true)));
    }
    #[test]
    fn desktop_mode_keeps_working_with_a_refused_login() {
        let svc = SpotifyService::new();
        svc.update(|s| {
            s.logged_in = true;
            s.web_mode = true;
            s.reconnect = false;
        });
        assert!(svc.account_usable());
        svc.note_refresh_failure(problem::RefreshFailure::Temporary);
        assert!(svc.account_usable(), "a network failure keeps the login");

        svc.note_refresh_failure(problem::RefreshFailure::Expired);
        assert!(!svc.account_usable());
        let st = svc.state();
        assert!(st.reconnect && st.logged_in && st.web_mode);
        assert_eq!(st.error, None, "no error on screen, only the reconnect action");

        svc.on_smtc_update(Some(test_smtc_snap("Song", true)));
        let st = svc.state();
        assert_eq!(st.source, "smtc");
        assert!(should_route_to_smtc(&st, Some("toggle"), None));
    }
}
