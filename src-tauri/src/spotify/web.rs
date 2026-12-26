//! "App mode": Spotify through the user's own Spotify developer app (its client id).
//!
//! librespot's shared client id is throttled on the Web API (every call answers 429) and some
//! accounts get no audio keys for librespot at all. With their own client id the Web API works,
//! and the audio plays inside the WebView with Spotify's official Web Playback SDK (Widevine),
//! which registers Velox as the Connect device "Velox". The backend keeps the tokens; the
//! WebView only receives short-lived access tokens for the SDK.

use super::problem::{self, RefreshFailure};
use super::{cache_dir, SpotifyService, LOGIN_DONE_HTML, REDIRECT_URI};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Scopes the Web Playback SDK and the panel need.
const APP_SCOPES: &[&str] = &[
    "streaming",
    "user-read-email",
    "user-read-private",
    "user-library-read",
    "playlist-read-private",
    "playlist-read-collaborative",
    "user-read-playback-state",
    "user-modify-playback-state",
    "user-read-currently-playing",
];

/// A device that just registered can answer 404 for a moment.
const DEVICE_RETRIES: u32 = 3;
const DEVICE_RETRY_WAIT: Duration = Duration::from_millis(700);

/// What to play: a context (playlist, album, "liked") from a track, or a single track.
#[derive(Debug, Clone, Default)]
pub(super) struct PlayRequest {
    pub context_uri: Option<String>,
    pub track_uri: Option<String>,
    pub shuffle: bool,
}

fn client_id_path() -> PathBuf {
    cache_dir().join("app_client_id")
}

fn app_refresh_path() -> PathBuf {
    cache_dir().join("app_refresh_token")
}

fn read_trimmed(path: PathBuf) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// The saved client id, when the user set one up.
pub fn app_client_id() -> Option<String> {
    read_trimmed(client_id_path()).filter(|id| is_client_id(id))
}

/// App mode is on: a client id and a login for it are saved.
pub(super) fn app_mode_ready() -> bool {
    app_client_id().is_some() && read_trimmed(app_refresh_path()).is_some()
}

/// Spotify client ids are 32 hex characters.
fn is_client_id(id: &str) -> bool {
    id.len() == 32 && id.chars().all(|c| c.is_ascii_hexdigit())
}

fn app_oauth_client(client_id: &str) -> Result<librespot_oauth::OAuthClient, String> {
    librespot_oauth::OAuthClientBuilder::new(client_id, REDIRECT_URI, APP_SCOPES.to_vec())
        .open_in_browser()
        .with_custom_message(LOGIN_DONE_HTML)
        .build()
        .map_err(|_| problem::LOGIN_FAILED.to_string())
}

/// Replace the saved token in one step: a half-written file would log the user out.
fn save_refresh_token(token: &str) -> std::io::Result<()> {
    let path = app_refresh_path();
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, token)?;
    std::fs::rename(&tmp, &path)
}

async fn refresh(client_id: &str, token: &str) -> Result<librespot_oauth::OAuthToken, RefreshFailure> {
    let client = app_oauth_client(client_id).map_err(|_| RefreshFailure::AppRejected)?;
    client.refresh_token_async(token).await.map_err(|e| {
        let failure = RefreshFailure::from_text(&e.to_string());
        tracing::info!(?failure, "Spotify did not renew the saved login");
        failure
    })
}

/// Volume from the state (0..1) as the Web API's 0..100.
fn percent(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 100.0).round() as u8
}

impl SpotifyService {
    /// Log in with the user's own Spotify app (opens the browser).
    pub async fn app_login(self: &Arc<Self>, client_id: String) -> Result<(), String> {
        let client_id = client_id.trim().to_ascii_lowercase();
        if !is_client_id(&client_id) {
            return Err(problem::BAD_CLIENT_ID.into());
        }
        let client = app_oauth_client(&client_id)?;
        let Some(token) = self.browser_login(client).await? else {
            return Ok(()); // cancelled
        };
        if token.refresh_token.is_empty() {
            return Err(problem::LOGIN_FAILED.into());
        }
        let _ = std::fs::create_dir_all(cache_dir());
        std::fs::write(client_id_path(), &client_id)
            .and_then(|_| save_refresh_token(&token.refresh_token))
            .map_err(|e| {
                tracing::warn!(error = %e, "could not save the Spotify login");
                problem::LOGIN_FAILED.to_string()
            })?;
        {
            let mut tokens = self.tokens.lock().await;
            tokens.app = Some((token.access_token, token.expires_at));
            tokens.app_user = None;
        }
        // The librespot device is not used in app mode.
        self.disconnect().await;
        self.update(|s| {
            s.logged_in = true;
            s.web_mode = true;
            s.reconnect = false;
            s.error = None;
        });
        self.reapply_cached_smtc();
        tauri::async_runtime::spawn(Arc::clone(self).fetch_profile());
        Ok(())
    }

    /// Access token for the Web Playback SDK (only in app mode).
    pub async fn web_token(self: &Arc<Self>) -> Result<String, String> {
        if !self.state().web_mode {
            return Err(problem::SESSION_EXPIRED.into());
        }
        self.app_token(false).await
    }

    /// Forget the app login (the client id stays, so connecting again is one click).
    pub(super) fn app_forget(&self) {
        let _ = std::fs::remove_file(app_refresh_path());
    }

    /// Access token of the user's app, refreshed with the saved refresh token when needed.
    pub(super) async fn app_token(self: &Arc<Self>, force_refresh: bool) -> Result<String, String> {
        let mut tokens = self.tokens.lock().await;
        if !force_refresh {
            if let Some((token, expires)) = &tokens.app {
                if Instant::now() + Duration::from_secs(60) < *expires {
                    return Ok(token.clone());
                }
            }
        }
        let (Some(client_id), Some(saved)) = (app_client_id(), read_trimmed(app_refresh_path()))
        else {
            self.note_refresh_failure(RefreshFailure::Expired);
            return Err(problem::SESSION_EXPIRED.into());
        };
        let mut used = saved;
        let mut result = refresh(&client_id, &used).await;
        if matches!(result, Err(RefreshFailure::Expired)) {
            // Another Velox window may have renewed it: the old token stops working then.
            if let Some(newer) = read_trimmed(app_refresh_path()).filter(|t| *t != used) {
                used = newer;
                result = refresh(&client_id, &used).await;
            }
        }
        let new = result.map_err(|failure| {
            self.note_refresh_failure(failure);
            failure.code().to_string()
        })?;
        if !new.refresh_token.is_empty() && new.refresh_token != used {
            if let Err(e) = save_refresh_token(&new.refresh_token) {
                tracing::warn!(error = %e, "could not save the renewed Spotify login");
            }
        }
        tokens.app = Some((new.access_token.clone(), new.expires_at));
        if self.state().reconnect {
            self.update(|s| s.reconnect = false);
        }
        Ok(new.access_token)
    }

    /// A refused login switches to desktop mode; the saved files stay as they are.
    pub(super) fn note_refresh_failure(&self, failure: RefreshFailure) {
        let st = self.state();
        if failure.needs_login() && st.web_mode && !st.reconnect {
            self.update(|s| s.reconnect = true);
        }
    }

    /// Spotify user id of the app login (for the "liked songs" context).
    async fn app_user_id(self: &Arc<Self>) -> Result<String, String> {
        if let Some(id) = self.tokens.lock().await.app_user.clone() {
            return Ok(id);
        }
        let me = self.api_get("/me").await?;
        let id = me
            .get("id")
            .and_then(Value::as_str)
            .ok_or(problem::UNKNOWN)?
            .to_string();
        self.tokens.lock().await.app_user = Some(id.clone());
        Ok(id)
    }

    /// The Web Playback SDK in the WebView registered (or lost) its device.
    pub fn set_web_device(&self, device_id: Option<String>) {
        *self.web_device.lock().unwrap_or_else(|e| e.into_inner()) =
            device_id.filter(|d| !d.is_empty());
    }

    fn web_device(&self) -> Result<String, String> {
        self.web_device
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| problem::PLAYER_LOST.to_string())
    }

    /// Play a context or a track on the Velox web device.
    pub(super) async fn web_play(
        self: &Arc<Self>,
        context_uri: Option<String>,
        track_uri: Option<String>,
        shuffle: bool,
    ) -> Result<(), String> {
        let device = self.web_device()?;
        let request = PlayRequest {
            context_uri,
            track_uri,
            shuffle,
        };
        self.play_on_device(&device, request).await?;
        self.update(|s| s.shuffle = shuffle);
        Ok(())
    }

    async fn put_play(self: &Arc<Self>, device: &str, body: Value) -> Result<(), String> {
        let path = format!("/me/player/play?device_id={device}");
        let mut tries = 0;
        loop {
            match self.api_send("PUT", &path, Some(body.clone())).await {
                Err(e) if e == problem::PLAYER_LOST && tries < DEVICE_RETRIES => {
                    tries += 1;
                    tokio::time::sleep(DEVICE_RETRY_WAIT).await;
                }
                other => return other.map(|_| ()),
            }
        }
    }

    /// Play on any Connect device of the account (the player in Velox or the desktop app).
    pub(super) async fn play_on_device(
        self: &Arc<Self>,
        device: &str,
        request: PlayRequest,
    ) -> Result<(), String> {
        let PlayRequest {
            context_uri,
            track_uri,
            shuffle,
        } = request;
        let liked = context_uri.as_deref() == Some("liked");
        let context_uri = match context_uri {
            Some(c) if c == "liked" => {
                Some(format!("spotify:user:{}:collection", self.app_user_id().await?))
            }
            other => other,
        };
        let offset_track = if shuffle { None } else { track_uri.clone() };
        let body = match (&context_uri, &track_uri) {
            (Some(context), _) => match &offset_track {
                Some(track) => json!({ "context_uri": context, "offset": { "uri": track } }),
                None => json!({ "context_uri": context }),
            },
            (None, Some(track)) => json!({ "uris": [track] }),
            (None, None) => return Err(problem::NOT_FOUND.into()),
        };
        // Shuffle first so the context starts on a random track.
        let shuffle_path = format!("/me/player/shuffle?state={shuffle}&device_id={device}");
        let _ = self.api_send("PUT", &shuffle_path, None).await;
        match self.put_play(device, body).await {
            Ok(()) => {}
            // Older accounts reject the collection context: play the liked songs as a list.
            Err(e) if liked && e != problem::PLAYER_LOST => {
                let json = self.api_get("/me/tracks?limit=50").await?;
                let uris: Vec<Value> = json
                    .get("items")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|i| i.pointer("/track/uri").cloned())
                    .collect();
                if uris.is_empty() {
                    return Err(problem::EMPTY_LIKED.into());
                }
                let body = match &offset_track {
                    Some(track) if uris.iter().any(|u| u.as_str() == Some(track)) => {
                        json!({ "uris": uris, "offset": { "uri": track } })
                    }
                    _ => json!({ "uris": uris }),
                };
                self.put_play(device, body).await?;
            }
            Err(e) => return Err(e),
        }
        if shuffle {
            let _ = self.api_send("PUT", &shuffle_path, None).await;
        }
        Ok(())
    }

    /// Player commands on the Velox web device (the UI sends most of them to the SDK directly).
    pub(super) async fn web_control(self: &Arc<Self>, action: &str) -> Result<(), String> {
        let device = self.web_device()?;
        let q = format!("device_id={device}");
        let result = match action {
            // Take over what plays on the phone/PC.
            "here" | "toggle" => {
                self.api_send(
                    "PUT",
                    "/me/player",
                    Some(json!({ "device_ids": [device], "play": true })),
                )
                .await
            }
            "play" => self.api_send("PUT", &format!("/me/player/play?{q}"), None).await,
            "pause" => self.api_send("PUT", &format!("/me/player/pause?{q}"), None).await,
            "next" => self.api_send("POST", &format!("/me/player/next?{q}"), None).await,
            "prev" => self.api_send("POST", &format!("/me/player/previous?{q}"), None).await,
            "shuffle_on" | "shuffle_off" => {
                let on = action == "shuffle_on";
                let r = self
                    .api_send("PUT", &format!("/me/player/shuffle?state={on}&{q}"), None)
                    .await;
                if r.is_ok() {
                    self.update(|s| s.shuffle = on);
                }
                r
            }
            _ => return Err(problem::UNKNOWN.into()),
        };
        result.map(|_| ())
    }

    pub(super) async fn web_set_volume(self: &Arc<Self>, volume: f32) -> Result<(), String> {
        self.update(|s| s.volume = volume.clamp(0.0, 1.0));
        let device = self.web_device()?;
        self.api_send(
            "PUT",
            &format!("/me/player/volume?volume_percent={}&device_id={device}", percent(volume)),
            None,
        )
        .await
        .map(|_| ())
    }

    pub(super) async fn web_seek(self: &Arc<Self>, position_ms: u32) -> Result<(), String> {
        let device = self.web_device()?;
        self.api_send(
            "PUT",
            &format!("/me/player/seek?position_ms={position_ms}&device_id={device}"),
            None,
        )
        .await
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_id_shape() {
        assert!(is_client_id("0123456789abcdef0123456789ABCDEF"));
        assert!(!is_client_id("0123456789abcdef"));
        assert!(!is_client_id("0123456789abcdef0123456789abcdeg"));
    }

    #[test]
    fn volume_percent() {
        assert_eq!(percent(0.5), 50);
        assert_eq!(percent(2.0), 100);
        assert_eq!(percent(-1.0), 0);
    }
}
