//! Windows System Media Transport Controls (SMTC) live Spotify sync.
//!
//! Reads the active Spotify Desktop (or browser music) media session directly from Windows
//! with zero OAuth login, zero Client ID, and zero Premium requirement, feeding Now Playing,
//! cover art, accurate timeline anchors for synced lyrics, and transport controls.
//!
//! The worker thread sleeps until Windows reports a change (or a command arrives): no polling.

use super::{problem, NowPlaying};
#[cfg(windows)]
use super::now_ms;
use std::sync::mpsc;
use std::time::Duration;
use tokio::sync::oneshot;

/// Windows FILETIME epoch (1601-01-01) to Unix epoch (1970-01-01) in 100-nanosecond ticks.
const WINDOWS_TO_UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;
/// Maximum plausible drift for WinRT `LastUpdatedTime` before falling back to local clock.
const MAX_PLAUSIBLE_UPDATE_AGE_MS: i64 = 12 * 60 * 60 * 1000;
/// Ignore sub-1.2s position jitter when nothing else changed to keep lyrics/progress smooth.
const POSITION_DRIFT_EMIT_THRESHOLD_MS: i64 = 1200;
/// Cap thumbnail reads to 2 MiB to prevent unbounded memory allocations from malformed streams.
#[cfg(windows)]
const MAX_THUMBNAIL_BYTES: usize = 2 * 1024 * 1024;
/// Safety net only: changes arrive as events. Covers a lost subscription (e.g. Explorer restart).
const RESYNC: Duration = Duration::from_secs(30);
/// Retry when Windows media control is not available yet.
const RETRY_MANAGER: Duration = Duration::from_secs(5);
/// Spotify publishes the cover a moment after the title, sometimes without another event.
const RETRY_COVER: Duration = Duration::from_millis(900);
const MAX_COVER_RETRIES: u32 = 4;
/// One song change fires several events: read once after they settle.
#[cfg(windows)]
const SETTLE: Duration = Duration::from_millis(60);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SmtcSnapshot {
    pub track: NowPlaying,
    pub playing: bool,
    pub position_ms: u32,
    pub position_at: i64,
    pub shuffle: bool,
    pub source_label: String,
}

#[derive(Debug)]
pub(crate) enum SmtcCommand {
    /// Windows reported a change; `sessions` when apps appeared or went away.
    Changed { sessions: bool },
    Control {
        action: String,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Seek {
        position_ms: u32,
        reply: oneshot::Sender<Result<(), String>>,
    },
}

#[derive(Clone)]
pub(crate) struct SmtcHandle {
    tx: mpsc::Sender<SmtcCommand>,
}

impl SmtcHandle {
    pub(crate) async fn control(&self, action: &str) -> Result<(), String> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(SmtcCommand::Control {
                action: action.to_string(),
                reply: reply_tx,
            })
            .map_err(|_| problem::DESKTOP_FAILED.to_string())?;
        reply_rx
            .await
            .map_err(|_| problem::DESKTOP_FAILED.to_string())?
    }

    pub(crate) async fn seek(&self, position_ms: u32) -> Result<(), String> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(SmtcCommand::Seek {
                position_ms,
                reply: reply_tx,
            })
            .map_err(|_| problem::DESKTOP_FAILED.to_string())?;
        reply_rx
            .await
            .map_err(|_| problem::DESKTOP_FAILED.to_string())?
    }
}

/// Returns whether a Windows AUMID belongs to a desktop web browser (excluding embedded WebViews).
fn is_browser_aumid(aumid_lower: &str) -> bool {
    if aumid_lower.contains("webview") || aumid_lower.contains("velox") {
        return false;
    }
    const BROWSERS: &[&str] = &[
        "chrome", "msedge", "edge", "brave", "firefox", "opera", "vivaldi", "zen", "arc",
    ];
    BROWSERS.iter().any(|b| aumid_lower.contains(b))
}

/// Rank candidate SMTC sessions (lower is better; `None` ignores the session).
///
/// Priority:
/// - 0: Spotify app (Desktop / MS Store / PWA) currently playing
/// - 1: Spotify app paused/idle (keeps track + lyrics visible when paused)
/// - 2: Browser playing music with both artist and album metadata (e.g. open.spotify.com)
/// - 3: Browser paused with both artist and album metadata
pub(crate) fn select_session_rank(
    aumid: &str,
    playing: bool,
    has_artist: bool,
    has_album: bool,
) -> Option<u8> {
    let lower = aumid.to_ascii_lowercase();
    if lower.contains("spotify") {
        return Some(if playing { 0 } else { 1 });
    }
    if is_browser_aumid(&lower) && has_artist && has_album {
        return Some(if playing { 2 } else { 3 });
    }
    None
}

/// Human-friendly source label derived from a Windows AUMID.
pub(crate) fn source_label_from_aumid(aumid: &str) -> String {
    let lower = aumid.to_ascii_lowercase();
    if lower.contains("spotify") {
        "Spotify Desktop".to_string()
    } else if lower.contains("brave") {
        "Brave".to_string()
    } else if lower.contains("msedge") || lower.contains("edge") {
        "Edge".to_string()
    } else if lower.contains("chrome") {
        "Chrome".to_string()
    } else if lower.contains("firefox") {
        "Firefox".to_string()
    } else if lower.contains("opera") {
        "Opera".to_string()
    } else if lower.contains("vivaldi") {
        "Vivaldi".to_string()
    } else if lower.contains("arc") {
        "Arc".to_string()
    } else if lower.contains("zen") {
        "Zen".to_string()
    } else {
        "Windows Media".to_string()
    }
}

/// Convert a WinRT `DateTime.UniversalTime` (100ns ticks since 1601-01-01) to Unix epoch ms.
pub(crate) fn filetime_100ns_to_unix_ms(universal_time: i64) -> Option<i64> {
    if universal_time <= WINDOWS_TO_UNIX_EPOCH_100NS {
        return None;
    }
    Some((universal_time - WINDOWS_TO_UNIX_EPOCH_100NS) / 10_000)
}

/// Anchor `(position_ms, position_at)` so UI clock interpolation stays smooth even when
/// Spotify Desktop only refreshes `TimelineProperties` on play/pause/seek/track changes.
pub(crate) fn resolve_timeline_anchor(
    raw_pos_ms: u32,
    last_updated_unix_ms: Option<i64>,
    playing: bool,
    current_ms: i64,
    prev: Option<(u32, bool, i64)>,
) -> (u32, i64) {
    let stale_resume = matches!(
        (prev, last_updated_unix_ms),
        (Some((_, false, prev_anchor)), Some(updated)) if playing && updated <= prev_anchor
    );
    if !stale_resume {
        if let Some(updated) = last_updated_unix_ms {
            if (current_ms - updated).abs() <= MAX_PLAUSIBLE_UPDATE_AGE_MS {
                return (raw_pos_ms, updated.min(current_ms));
            }
        }
    }
    if let Some((prev_pos, prev_playing, prev_anchor)) = prev {
        if prev_pos == raw_pos_ms && prev_playing == playing {
            return (raw_pos_ms, prev_anchor);
        }
    }
    (raw_pos_ms, current_ms)
}

/// Predict playback position at `at_ms` for drift comparison.
fn extrapolated_position(snap: &SmtcSnapshot, at_ms: i64) -> i64 {
    let base = i64::from(snap.position_ms);
    let advanced = if snap.playing {
        base + (at_ms - snap.position_at).max(0)
    } else {
        base
    };
    if snap.track.duration_ms > 0 {
        advanced.min(i64::from(snap.track.duration_ms))
    } else {
        advanced.max(0)
    }
}

/// Decide whether `next` carries a meaningful change over `prev` worth emitting over IPC.
pub(crate) fn should_emit_smtc_update(
    prev: Option<&SmtcSnapshot>,
    next: Option<&SmtcSnapshot>,
    current_ms: i64,
) -> bool {
    match (prev, next) {
        (None, None) => false,
        (Some(_), None) | (None, Some(_)) => true,
        (Some(a), Some(b)) => {
            if a.track != b.track
                || a.playing != b.playing
                || a.shuffle != b.shuffle
                || a.source_label != b.source_label
            {
                return true;
            }
            let pos_a = extrapolated_position(a, current_ms);
            let pos_b = extrapolated_position(b, current_ms);
            (pos_a - pos_b).abs() >= POSITION_DRIFT_EMIT_THRESHOLD_MS
        }
    }
}

/// How long the worker sleeps when nothing happens.
pub(crate) fn next_wait(has_manager: bool, missing_cover: bool, cover_retries: u32) -> Duration {
    if !has_manager {
        RETRY_MANAGER
    } else if missing_cover && cover_retries < MAX_COVER_RETRIES {
        RETRY_COVER
    } else {
        RESYNC
    }
}

/// Sniff MIME type from image magic bytes for thumbnail data URLs.
pub(crate) fn detect_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        "image/png"
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/jpeg"
    }
}

pub(crate) fn build_smtc_uri(artists: &str, title: &str) -> String {
    format!("smtc:{}:{}", artists.trim(), title.trim())
}

/// Spawn the Windows SMTC monitor thread and invoke `on_update` whenever the session changes.
#[cfg(windows)]
pub(crate) fn spawn_monitor<F>(on_update: F) -> SmtcHandle
where
    F: Fn(Option<SmtcSnapshot>) + Send + 'static,
{
    let (tx, rx) = mpsc::channel();
    let events = tx.clone();
    let _ = std::thread::Builder::new()
        .name("velox-smtc".into())
        .spawn(move || win::run_loop(rx, events, on_update));
    SmtcHandle { tx }
}

#[cfg(not(windows))]
pub(crate) fn spawn_monitor<F>(_on_update: F) -> SmtcHandle
where
    F: Fn(Option<SmtcSnapshot>) + Send + 'static,
{
    let (tx, _rx) = mpsc::channel();
    SmtcHandle { tx }
}

#[cfg(windows)]
mod win {
    use super::*;
    use base64::Engine as _;
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    struct ComGuard(bool);
    impl ComGuard {
        fn init_mta() -> Self {
            // SAFETY: Standard per-thread COM MTA initialization paired with CoUninitialize.
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            Self(hr.is_ok())
        }
    }
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: Matches the successful CoInitializeEx call on this thread.
                unsafe { CoUninitialize() };
            }
        }
    }

    struct CoverCache {
        key: String,
        data_url: Option<String>,
    }

    type Manager = GlobalSystemMediaTransportControlsSessionManager;
    type MediaSession = GlobalSystemMediaTransportControlsSession;

    /// Event handler that only wakes the worker thread up.
    macro_rules! wake {
        ($tx:expr, $sessions:expr) => {{
            let tx = $tx.clone();
            TypedEventHandler::new(move |_, _| {
                let _ = tx.send(SmtcCommand::Changed {
                    sessions: $sessions,
                });
                Ok(())
            })
        }};
    }

    /// Change events of one media session; unsubscribed on drop.
    struct SessionEvents {
        session: MediaSession,
        media: Option<i64>,
        playback: Option<i64>,
        timeline: Option<i64>,
    }

    impl SessionEvents {
        fn new(session: MediaSession, tx: &mpsc::Sender<SmtcCommand>) -> Self {
            Self {
                media: session.MediaPropertiesChanged(&wake!(tx, false)).ok(),
                playback: session.PlaybackInfoChanged(&wake!(tx, false)).ok(),
                timeline: session.TimelinePropertiesChanged(&wake!(tx, false)).ok(),
                session,
            }
        }
    }

    impl Drop for SessionEvents {
        fn drop(&mut self) {
            if let Some(t) = self.media {
                let _ = self.session.RemoveMediaPropertiesChanged(t);
            }
            if let Some(t) = self.playback {
                let _ = self.session.RemovePlaybackInfoChanged(t);
            }
            if let Some(t) = self.timeline {
                let _ = self.session.RemoveTimelinePropertiesChanged(t);
            }
        }
    }

    /// Windows media manager plus the subscriptions to the apps Velox cares about.
    struct Watch {
        manager: Manager,
        sessions_token: Option<i64>,
        sessions: Vec<SessionEvents>,
    }

    impl Watch {
        fn new(tx: &mpsc::Sender<SmtcCommand>) -> Option<Self> {
            let manager = Manager::RequestAsync().ok()?.join().ok()?;
            let sessions_token = manager.SessionsChanged(&wake!(tx, true)).ok();
            let mut watch = Self {
                manager,
                sessions_token,
                sessions: Vec::new(),
            };
            watch.subscribe(tx);
            Some(watch)
        }

        fn subscribe(&mut self, tx: &mpsc::Sender<SmtcCommand>) {
            self.sessions.clear();
            let Ok(list) = self.manager.GetSessions() else {
                return;
            };
            for idx in 0..list.Size().unwrap_or(0) {
                let Ok(session) = list.GetAt(idx) else {
                    continue;
                };
                let aumid = session
                    .SourceAppUserModelId()
                    .map(|s| s.to_string_lossy())
                    .unwrap_or_default();
                if select_session_rank(&aumid, true, true, true).is_some() {
                    self.sessions.push(SessionEvents::new(session, tx));
                }
            }
        }
    }

    impl Drop for Watch {
        fn drop(&mut self) {
            if let Some(t) = self.sessions_token {
                let _ = self.manager.RemoveSessionsChanged(t);
            }
        }
    }

    pub(super) fn run_loop<F>(
        rx: mpsc::Receiver<SmtcCommand>,
        tx: mpsc::Sender<SmtcCommand>,
        on_update: F,
    ) where
        F: Fn(Option<SmtcSnapshot>) + Send + 'static,
    {
        let _com = ComGuard::init_mta();
        let mut watch: Option<Watch> = None;
        let mut last_emitted: Option<SmtcSnapshot> = None;
        let mut prev_timeline: Option<(String, u32, bool, i64)> = None;
        let mut cover_cache: Option<CoverCache> = None;
        let mut cover_retries: (String, u32) = Default::default();
        let mut pending: Option<SmtcCommand> = None;

        loop {
            if watch.is_none() {
                watch = Watch::new(&tx);
            }
            let next = match watch.as_ref() {
                Some(w) => {
                    match read_best_snapshot(&w.manager, &mut prev_timeline, &mut cover_cache) {
                        Ok(snap) => snap,
                        Err(()) => {
                            // Manager handle went stale (e.g. Explorer restart): start over.
                            watch = None;
                            None
                        }
                    }
                }
                None => None,
            };

            let missing_cover = match next.as_ref().filter(|s| s.track.image.is_none()) {
                Some(snap) => {
                    if cover_retries.0 != snap.track.uri {
                        cover_retries = (snap.track.uri.clone(), 0);
                    }
                    true
                }
                None => false,
            };
            let wait = next_wait(watch.is_some(), missing_cover, cover_retries.1);

            if should_emit_smtc_update(last_emitted.as_ref(), next.as_ref(), now_ms()) {
                last_emitted = next.clone();
                on_update(next);
            } else if next.is_none() {
                prev_timeline = None;
            }

            let command = match pending.take() {
                Some(cmd) => Ok(cmd),
                None => rx.recv_timeout(wait),
            };
            match command {
                Ok(SmtcCommand::Changed { mut sessions }) => {
                    std::thread::sleep(SETTLE);
                    // Merge the burst; a user command in between runs right after this read.
                    while let Ok(cmd) = rx.try_recv() {
                        if let SmtcCommand::Changed { sessions: s } = cmd {
                            sessions |= s;
                        } else {
                            pending = Some(cmd);
                            break;
                        }
                    }
                    if sessions {
                        if let Some(w) = watch.as_mut() {
                            w.subscribe(&tx);
                        }
                    }
                }
                Ok(cmd) => {
                    let is_seek = matches!(cmd, SmtcCommand::Seek { .. });
                    let Some(w) = watch.as_ref() else {
                        reply_err(cmd, problem::DESKTOP_FAILED.to_string());
                        continue;
                    };
                    if let Err(err) = execute_command(&w.manager, cmd) {
                        tracing::debug!(error = %err, "SMTC command failed");
                    }
                    // Force a fresh authoritative state emit after seek so rejected/clamped seeks
                    // immediately reconcile the frontend progress bar and synced lyrics.
                    if is_seek {
                        last_emitted = None;
                        prev_timeline = None;
                        std::thread::sleep(Duration::from_millis(140));
                    } else {
                        std::thread::sleep(Duration::from_millis(80));
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if missing_cover {
                        cover_retries.1 += 1;
                    }
                    if wait == RESYNC {
                        if let Some(w) = watch.as_mut() {
                            w.subscribe(&tx);
                        }
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    }

    fn reply_err(cmd: SmtcCommand, msg: String) {
        match cmd {
            SmtcCommand::Control { reply, .. } | SmtcCommand::Seek { reply, .. } => {
                let _ = reply.send(Err(msg));
            }
            SmtcCommand::Changed { .. } => {}
        }
    }

    fn find_best_session(
        mgr: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Result<Option<(GlobalSystemMediaTransportControlsSession, String)>, ()> {
        let sessions = mgr.GetSessions().map_err(|_| ())?;
        let count = sessions.Size().map_err(|_| ())?;
        let mut best: Option<(u8, GlobalSystemMediaTransportControlsSession, String)> = None;

        for idx in 0..count {
            let Ok(session) = sessions.GetAt(idx) else {
                continue;
            };
            let aumid = session
                .SourceAppUserModelId()
                .map(|s| s.to_string_lossy())
                .unwrap_or_default();
            let playing = session
                .GetPlaybackInfo()
                .and_then(|p| p.PlaybackStatus())
                .is_ok_and(|s| s == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing);

            let lower = aumid.to_ascii_lowercase();
            let rank = if lower.contains("spotify") {
                select_session_rank(&aumid, playing, true, true)
            } else if is_browser_aumid(&lower) {
                let props = session
                    .TryGetMediaPropertiesAsync()
                    .ok()
                    .and_then(|op| op.join().ok());
                let (has_artist, has_album) = props
                    .map(|p| {
                        let artist = p.Artist().map(|s| s.to_string_lossy()).unwrap_or_default();
                        let album = p.AlbumTitle().map(|s| s.to_string_lossy()).unwrap_or_default();
                        (!artist.trim().is_empty(), !album.trim().is_empty())
                    })
                    .unwrap_or((false, false));
                select_session_rank(&aumid, playing, has_artist, has_album)
            } else {
                None
            };

            if let Some(r) = rank {
                let replace = best.as_ref().is_none_or(|(best_r, _, _)| r < *best_r);
                if replace {
                    best = Some((r, session, aumid));
                    if r == 0 {
                        break;
                    }
                }
            }
        }
        Ok(best.map(|(_, s, aumid)| (s, aumid)))
    }

    fn read_best_snapshot(
        mgr: &GlobalSystemMediaTransportControlsSessionManager,
        prev_timeline: &mut Option<(String, u32, bool, i64)>,
        cover_cache: &mut Option<CoverCache>,
    ) -> Result<Option<SmtcSnapshot>, ()> {
        let Some((session, aumid)) = find_best_session(mgr)? else {
            return Ok(None);
        };
        let Some(props) = session
            .TryGetMediaPropertiesAsync()
            .ok()
            .and_then(|op| op.join().ok())
        else {
            return Ok(None);
        };
        let title = props.Title().map(|s| s.to_string_lossy()).unwrap_or_default();
        let title = title.trim().to_string();
        if title.is_empty() {
            return Ok(None);
        }
        let artist_raw = props.Artist().map(|s| s.to_string_lossy()).unwrap_or_default();
        let artists = if artist_raw.trim().is_empty() {
            props
                .AlbumArtist()
                .map(|s| s.to_string_lossy())
                .unwrap_or_default()
                .trim()
                .to_string()
        } else {
            artist_raw.trim().to_string()
        };
        let album = props
            .AlbumTitle()
            .map(|s| s.to_string_lossy())
            .unwrap_or_default()
            .trim()
            .to_string();

        let playback = session.GetPlaybackInfo().ok();
        let playing = playback
            .as_ref()
            .and_then(|p| p.PlaybackStatus().ok())
            .is_some_and(|s| s == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing);
        let shuffle = playback
            .as_ref()
            .and_then(|p| p.IsShuffleActive().ok())
            .and_then(|r| r.Value().ok())
            .unwrap_or(false);

        let timeline = session.GetTimelineProperties().ok();
        let (duration_ms, raw_pos_ms, last_updated_unix_ms) = match timeline {
            Some(tl) => {
                let start = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
                let end = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
                let pos = tl.Position().map(|t| t.Duration).unwrap_or(0);
                let updated = tl
                    .LastUpdatedTime()
                    .ok()
                    .and_then(|dt| filetime_100ns_to_unix_ms(dt.UniversalTime));
                let dur = ((end - start).max(0) / 10_000).min(i64::from(u32::MAX)) as u32;
                let pos_ms = ((pos - start).max(0) / 10_000).min(i64::from(u32::MAX)) as u32;
                (dur, pos_ms, updated)
            }
            None => (0, 0, None),
        };

        let track_key = format!("{artists}\0{title}\0{album}");
        let prev_for_track = prev_timeline
            .as_ref()
            .filter(|(k, _, _, _)| k == &track_key)
            .map(|(_, p, pl, a)| (*p, *pl, *a));
        let now = now_ms();
        let (position_ms, position_at) =
            resolve_timeline_anchor(raw_pos_ms, last_updated_unix_ms, playing, now, prev_for_track);
        *prev_timeline = Some((track_key.clone(), position_ms, playing, position_at));

        // Only reuse cached thumbnails when a cover was actually loaded: Spotify Desktop often
        // populates `Thumbnail()` asynchronously after Title/Artist change, so `None` must retry.
        let image = match cover_cache.as_ref() {
            Some(cached) if cached.key == track_key && cached.data_url.is_some() => {
                cached.data_url.clone()
            }
            _ => {
                let loaded = props
                    .Thumbnail()
                    .ok()
                    .and_then(|thumb| read_thumbnail_data_url(&thumb));
                if loaded.is_some() {
                    *cover_cache = Some(CoverCache {
                        key: track_key,
                        data_url: loaded.clone(),
                    });
                }
                loaded
            }
        };

        Ok(Some(SmtcSnapshot {
            track: NowPlaying {
                uri: build_smtc_uri(&artists, &title),
                name: title,
                artists,
                album,
                image,
                duration_ms,
            },
            playing,
            position_ms,
            position_at,
            shuffle,
            source_label: source_label_from_aumid(&aumid),
        }))
    }

    fn read_thumbnail_data_url(thumb: &IRandomAccessStreamReference) -> Option<String> {
        let stream = thumb.OpenReadAsync().ok()?.join().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || size > MAX_THUMBNAIL_BYTES as u64 {
            return None;
        }
        let count = u32::try_from(size).ok()?;
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        let loaded = reader.LoadAsync(count).ok()?.join().ok()?;
        if loaded == 0 {
            return None;
        }
        let mut bytes = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut bytes).ok()?;
        let mime = detect_image_mime(&bytes);
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Some(format!("data:{mime};base64,{encoded}"))
    }

    fn execute_command(
        mgr: &GlobalSystemMediaTransportControlsSessionManager,
        cmd: SmtcCommand,
    ) -> Result<(), String> {
        let Some((session, _)) = find_best_session(mgr).ok().flatten() else {
            let msg = problem::DESKTOP_CLOSED.to_string();
            reply_err(cmd, msg.clone());
            return Err(msg);
        };

        match cmd {
            SmtcCommand::Changed { .. } => Ok(()),
            SmtcCommand::Control { action, reply } => {
                let res = match action.as_str() {
                    "toggle" => session.TryTogglePlayPauseAsync().and_then(|op| op.join()),
                    "play" => session.TryPlayAsync().and_then(|op| op.join()),
                    "pause" => session.TryPauseAsync().and_then(|op| op.join()),
                    "next" => session.TrySkipNextAsync().and_then(|op| op.join()),
                    "prev" => session.TrySkipPreviousAsync().and_then(|op| op.join()),
                    "shuffle_on" => session
                        .TryChangeShuffleActiveAsync(true)
                        .and_then(|op| op.join()),
                    "shuffle_off" => session
                        .TryChangeShuffleActiveAsync(false)
                        .and_then(|op| op.join()),
                    _ => {
                        let msg = problem::UNKNOWN.to_string();
                        let _ = reply.send(Err(msg.clone()));
                        return Err(msg);
                    }
                }
                .map(|_| ())
                .map_err(|_| problem::DESKTOP_FAILED.to_string());
                let _ = reply.send(res.clone());
                res
            }
            SmtcCommand::Seek { position_ms, reply } => {
                let start = session
                    .GetTimelineProperties()
                    .ok()
                    .and_then(|tl| tl.StartTime().ok())
                    .map(|t| t.Duration)
                    .unwrap_or(0);
                let target_100ns = start + i64::from(position_ms) * 10_000;
                let res = match session
                    .TryChangePlaybackPositionAsync(target_100ns)
                    .and_then(|op| op.join())
                {
                    Ok(true) => Ok(()),
                    Ok(false) => {
                        // Spotify Desktop may reject or ignore SMTC seeks; the loop forces a fresh
                        // timeline snapshot emit right after this command so the UI snaps back.
                        Ok(())
                    }
                    Err(_) => Err(problem::DESKTOP_FAILED.to_string()),
                };
                let _ = reply.send(res.clone());
                res
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_snap(title: &str, playing: bool, pos: u32, at: i64) -> SmtcSnapshot {
        SmtcSnapshot {
            track: NowPlaying {
                uri: build_smtc_uri("Artist", title),
                name: title.into(),
                artists: "Artist".into(),
                album: "Album".into(),
                image: None,
                duration_ms: 200_000,
            },
            playing,
            position_ms: pos,
            position_at: at,
            shuffle: false,
            source_label: "Spotify Desktop".into(),
        }
    }

    #[test]
    fn session_rank_prefers_spotify_desktop_and_filters_non_music_browser_tabs() {
        assert_eq!(select_session_rank("Spotify.exe", true, true, false), Some(0));
        assert_eq!(
            select_session_rank("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify", false, true, true),
            Some(1)
        );
        // Browser music with artist+album (Spotify Web) is accepted after Spotify Desktop
        assert_eq!(select_session_rank("Chrome", true, true, true), Some(2));
        assert_eq!(select_session_rank("MSEdge", false, true, true), Some(3));
        // YouTube video without album metadata is ignored
        assert_eq!(select_session_rank("Chrome", true, true, false), None);
        // Unrelated app is ignored
        assert_eq!(select_session_rank("Discord.exe", true, true, true), None);
        // Velox's own embedded WebView2 must never self-match as a browser SMTC session
        assert_eq!(select_session_rank("msedgewebview2.exe", true, true, true), None);
        assert_eq!(select_session_rank("Velox.exe", true, true, true), None);
    }

    #[test]
    fn worker_sleeps_unless_something_is_missing() {
        assert_eq!(next_wait(true, false, 0), RESYNC);
        assert_eq!(next_wait(false, false, 0), RETRY_MANAGER);
        assert_eq!(next_wait(true, true, 0), RETRY_COVER);
        // A song without a cover does not keep the worker awake.
        assert_eq!(next_wait(true, true, MAX_COVER_RETRIES), RESYNC);
    }

    /// Reads the real Spotify app of this PC (no commands). Run by hand with music playing:
    /// `cargo test --lib spotify::smtc::tests::live -- --ignored --nocapture`
    #[test]
    #[ignore = "needs Spotify playing on this PC"]
    #[cfg(windows)]
    fn live_session_is_seen_without_polling() {
        let (seen_tx, seen) = mpsc::channel();
        let _handle = spawn_monitor(move |snap| {
            let _ = seen_tx.send(snap);
        });
        let first = seen.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        println!(
            "source={} playing={} duration={} cover={}",
            first.source_label,
            first.playing,
            first.track.duration_ms,
            first.track.image.is_some()
        );
        std::thread::sleep(Duration::from_secs(10));
        println!("updates in the next 10 s: {}", seen.try_iter().count());
    }

    #[test]
    fn filetime_100ns_converts_to_unix_ms_accurately() {
        assert_eq!(filetime_100ns_to_unix_ms(0), None);
        assert_eq!(filetime_100ns_to_unix_ms(WINDOWS_TO_UNIX_EPOCH_100NS), None);
        let unix_ms = 1_700_000_000_123_i64;
        let filetime = WINDOWS_TO_UNIX_EPOCH_100NS + unix_ms * 10_000;
        assert_eq!(filetime_100ns_to_unix_ms(filetime), Some(unix_ms));
    }

    #[test]
    fn resolve_timeline_anchor_uses_valid_last_updated_and_keeps_fallback_stable() {
        let now = 1_700_000_050_000_i64;
        // Valid WinRT LastUpdatedTime 12s ago preserves exact anchor for synced lyrics
        assert_eq!(
            resolve_timeline_anchor(10_000, Some(now - 12_000), true, now, None),
            (10_000, now - 12_000)
        );
        // Future clock skew clamps to now
        assert_eq!(
            resolve_timeline_anchor(10_000, Some(now + 5_000), true, now, None),
            (10_000, now)
        );
        // Missing LastUpdatedTime keeps prior anchor when raw position and playing state didn't change
        assert_eq!(
            resolve_timeline_anchor(10_000, None, true, now, Some((10_000, true, now - 4_000))),
            (10_000, now - 4_000)
        );
        // Changed raw position re-anchors to now
        assert_eq!(
            resolve_timeline_anchor(25_000, None, true, now, Some((10_000, true, now - 4_000))),
            (25_000, now)
        );
        // Resuming from paused with a stale pause-era LastUpdatedTime re-anchors to now
        assert_eq!(
            resolve_timeline_anchor(
                10_000,
                Some(now - 60_000),
                true,
                now,
                Some((10_000, false, now - 30_000))
            ),
            (10_000, now)
        );
    }

    #[test]
    fn should_emit_smtc_update_ignores_sub_threshold_jitter_but_emits_seeks_and_changes() {
        let t0 = 1_700_000_000_000_i64;
        let a = sample_snap("Song A", true, 10_000, t0);
        // 5s later, position advanced naturally by 5.2s (200ms drift < 1200ms threshold) -> skip
        let b_minor_drift = sample_snap("Song A", true, 15_200, t0 + 5_000);
        assert!(!should_emit_smtc_update(Some(&a), Some(&b_minor_drift), t0 + 5_000));

        // User seeked forward by 20s -> emit
        let b_seek = sample_snap("Song A", true, 35_000, t0 + 5_000);
        assert!(should_emit_smtc_update(Some(&a), Some(&b_seek), t0 + 5_000));

        // Paused -> emit
        let b_paused = sample_snap("Song A", false, 15_000, t0 + 5_000);
        assert!(should_emit_smtc_update(Some(&a), Some(&b_paused), t0 + 5_000));

        // Track changed -> emit
        let b_track = sample_snap("Song B", true, 0, t0 + 5_000);
        assert!(should_emit_smtc_update(Some(&a), Some(&b_track), t0 + 5_000));
    }

    #[test]
    fn detect_image_mime_identifies_png_webp_gif_and_defaults_to_jpeg() {
        assert_eq!(detect_image_mime(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]), "image/png");
        assert_eq!(detect_image_mime(b"RIFF\x00\x00\x00\x00WEBP"), "image/webp");
        assert_eq!(detect_image_mime(b"GIF89a"), "image/gif");
        assert_eq!(detect_image_mime(&[0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg");
    }
}
