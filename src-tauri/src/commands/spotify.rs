use crate::domain::error::{VeloxError, VeloxResult};
use crate::spotify::{DesktopPlay, Page, PlaylistItem, SearchResults, SpotifyLyrics, SpotifyState, TrackItem};
use crate::AppState;
use tauri::State;

fn err(e: String) -> VeloxError {
    VeloxError::InvalidInput(e)
}

#[tauri::command]
pub fn spotify_state(state: State<'_, AppState>) -> SpotifyState {
    state.spotify.state()
}

/// Opens the browser for the Spotify login and connects when it finishes.
#[tauri::command]
pub async fn spotify_login(state: State<'_, AppState>) -> VeloxResult<()> {
    state.spotify.login().await.map_err(err)
}

#[tauri::command]
pub fn spotify_cancel_login(state: State<'_, AppState>) {
    state.spotify.cancel_login();
}

#[tauri::command]
pub async fn spotify_connect(state: State<'_, AppState>) -> VeloxResult<()> {
    state.spotify.ensure_connected().await.map_err(err)
}

#[tauri::command]
pub async fn spotify_logout(state: State<'_, AppState>) -> VeloxResult<()> {
    state.spotify.logout().await;
    Ok(())
}

#[tauri::command]
pub async fn spotify_play(
    state: State<'_, AppState>,
    context_uri: Option<String>,
    track_uri: Option<String>,
    shuffle: Option<bool>,
) -> VeloxResult<()> {
    state
        .spotify
        .play(context_uri, track_uri, shuffle.unwrap_or(false))
        .await
        .map_err(err)
}

/// Play on the Spotify desktop app of this PC (works without an account).
#[tauri::command]
pub async fn spotify_play_desktop(
    state: State<'_, AppState>,
    context_uri: Option<String>,
    track_uri: Option<String>,
    shuffle: Option<bool>,
) -> VeloxResult<DesktopPlay> {
    state
        .spotify
        .play_desktop(context_uri, track_uri, shuffle.unwrap_or(false))
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn spotify_control(
    state: State<'_, AppState>,
    action: String,
    target_smtc: Option<bool>,
) -> VeloxResult<()> {
    state.spotify.control(&action, target_smtc).await.map_err(err)
}

#[tauri::command]
pub async fn spotify_set_volume(state: State<'_, AppState>, volume: f32) -> VeloxResult<()> {
    state.spotify.set_volume(volume).await.map_err(err)
}

#[tauri::command]
pub async fn spotify_seek(
    state: State<'_, AppState>,
    position_ms: u32,
    target_smtc: Option<bool>,
) -> VeloxResult<()> {
    state
        .spotify
        .seek(position_ms, target_smtc)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn spotify_playlists(
    state: State<'_, AppState>,
    offset: Option<u64>,
) -> VeloxResult<Page<PlaylistItem>> {
    state
        .spotify
        .playlists(offset.unwrap_or(0))
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn spotify_tracks(
    state: State<'_, AppState>,
    kind: String,
    id: Option<String>,
    offset: Option<u64>,
) -> VeloxResult<Page<TrackItem>> {
    state
        .spotify
        .tracks(&kind, id.as_deref().unwrap_or(""), offset.unwrap_or(0))
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn spotify_search(
    state: State<'_, AppState>,
    query: String,
) -> VeloxResult<SearchResults> {
    state.spotify.search(&query).await.map_err(err)
}

/// App mode: log in with the user's own Spotify app (opens the browser).
#[tauri::command]
pub async fn spotify_app_login(state: State<'_, AppState>, client_id: String) -> VeloxResult<()> {
    state.spotify.app_login(client_id).await.map_err(err)
}

/// App mode: the saved client id, to prefill the setup form.
#[tauri::command]
pub fn spotify_app_client_id() -> Option<String> {
    crate::spotify::saved_app_client_id()
}

/// App mode: short-lived access token for the Web Playback SDK in the WebView.
#[tauri::command]
pub async fn spotify_web_token(state: State<'_, AppState>) -> VeloxResult<String> {
    state.spotify.web_token().await.map_err(err)
}

/// App mode: the Web Playback SDK registered (or lost) its device.
#[tauri::command]
pub fn spotify_web_device(state: State<'_, AppState>, device_id: Option<String>) {
    state.spotify.set_web_device(device_id);
}

/// App mode setup: open the Spotify developer dashboard in the default browser.
#[tauri::command]
pub fn spotify_open_dashboard() -> VeloxResult<()> {
    const URL: &str = "https://developer.spotify.com/dashboard";
    #[cfg(windows)]
    let result = std::process::Command::new("explorer.exe").arg(URL).spawn();
    #[cfg(not(windows))]
    let result = std::process::Command::new("xdg-open").arg(URL).spawn();
    result
        .map(|_| ())
        .map_err(|e| VeloxError::InvalidInput(format!("No se pudo abrir el navegador: {e}")))
}

/// Launch the local Spotify desktop application via its URI scheme.
#[tauri::command]
pub fn spotify_open_app() -> VeloxResult<()> {
    crate::spotify::open_uri("spotify:").map_err(err)
}

/// Fetch synchronized or plain lyrics from LRCLIB (cached in memory).
#[tauri::command]
pub async fn spotify_lyrics(
    state: State<'_, AppState>,
    artist: String,
    track: String,
    album: String,
    duration_ms: u64,
) -> VeloxResult<SpotifyLyrics> {
    state
        .spotify
        .lyrics(&artist, &track, &album, duration_ms)
        .await
        .map_err(err)
}

/// Download a Spotify CDN album cover as a data URL (fallback when a WebView canvas is CORS-tainted).
#[tauri::command]
pub async fn spotify_cover_data_url(
    state: State<'_, AppState>,
    url: String,
) -> VeloxResult<String> {
    state.spotify.cover_data_url(&url).await.map_err(err)
}
