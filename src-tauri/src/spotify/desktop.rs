//! The Spotify desktop app of this PC as a player: no login needed.
//!
//! Track, art and transport controls come from Windows (`smtc.rs`). To choose music, Velox hands
//! the app a `spotify:` link. Spotify does not document whether a link starts to play or only
//! opens its page, so the result is read back from Windows and reported as it is. When an
//! account is connected the Web API starts the music on the desktop app instead.

use super::{problem, web, SpotifyService};
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;

/// How long to wait for the desktop app to start a link (it may have to launch first).
const START_WAIT: Duration = Duration::from_secs(6);
const START_CHECK: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DesktopPlay {
    Playing,
    /// The app shows the music, but the user has to press play there.
    Opened,
}

/// Spotify registers the `spotify:` link type when it is installed (installer or Store).
#[cfg(windows)]
pub(super) fn installed() -> bool {
    windows_registry::CLASSES_ROOT
        .open("spotify")
        .is_ok_and(|key| key.get_string("URL Protocol").is_ok())
}

#[cfg(not(windows))]
pub(super) fn installed() -> bool {
    false
}

/// Only these links reach the shell: a known kind with a plain id, a search, or the library.
fn is_safe_uri(uri: &str) -> bool {
    const KINDS: &[&str] = &["track", "album", "playlist", "artist", "episode", "show"];
    if uri == "spotify:" || uri == LIKED_URI {
        return true;
    }
    let Some((kind, value)) = uri.strip_prefix("spotify:").and_then(|r| r.split_once(':')) else {
        return false;
    };
    if value.is_empty() || value.len() > 1900 {
        return false;
    }
    if kind == "search" {
        return value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.~%".contains(&b));
    }
    KINDS.contains(&kind) && value.bytes().all(|b| b.is_ascii_alphanumeric())
}

const LIKED_URI: &str = "spotify:collection:tracks";

/// The link for "play this": the song when one was picked, else its list.
fn target_uri(context: Option<&str>, track: Option<&str>) -> Option<String> {
    match (track, context) {
        (Some(track), _) => Some(track.to_string()),
        (None, Some("liked")) => Some(LIKED_URI.to_string()),
        (None, Some(context)) => Some(context.to_string()),
        (None, None) => None,
    }
}

/// Hand a link to the Spotify app (launches it when closed).
pub(crate) fn open_uri(uri: &str) -> Result<(), String> {
    if !is_safe_uri(uri) {
        return Err(problem::NOT_FOUND.into());
    }
    #[cfg(windows)]
    {
        if !installed() {
            return Err(problem::DESKTOP_MISSING.into());
        }
        // explorer.exe hands the link to its registered app without going through a shell.
        std::process::Command::new("explorer.exe")
            .arg(uri)
            .spawn()
            .map(|_| ())
            .map_err(|_| problem::DESKTOP_FAILED.to_string())
    }
    #[cfg(not(windows))]
    {
        Err(problem::DESKTOP_MISSING.into())
    }
}

/// The desktop app of THIS computer among the account's devices. Never another one: starting
/// music on a PC in another room would be worse than opening the page here.
fn this_pc_device(devices: &Value, computer: &str) -> Option<String> {
    devices
        .get("devices")?
        .as_array()?
        .iter()
        .find(|d| {
            let text = |key: &str| d.get(key).and_then(Value::as_str).unwrap_or_default();
            !computer.is_empty()
                && text("type").eq_ignore_ascii_case("computer")
                && text("name").eq_ignore_ascii_case(computer)
                && d.get("is_restricted").and_then(Value::as_bool) != Some(true)
        })?
        .get("id")?
        .as_str()
        .map(ToOwned::to_owned)
}

impl SpotifyService {
    /// What Windows says is sounding: enough to notice that a new song started.
    fn desktop_playing(&self) -> Option<String> {
        self.smtc_snapshot
            .lock()
            .ok()?
            .as_ref()
            .filter(|s| s.playing)
            .map(|s| s.track.uri.clone())
    }

    /// Play on the desktop app: through the account when there is one, else with a link.
    pub async fn play_desktop(
        self: &Arc<Self>,
        context_uri: Option<String>,
        track_uri: Option<String>,
        shuffle: bool,
    ) -> Result<DesktopPlay, String> {
        let uri = target_uri(context_uri.as_deref(), track_uri.as_deref())
            .filter(|u| is_safe_uri(u))
            .ok_or(problem::NOT_FOUND)?;

        let by_account = self.account_usable()
            && !uri.starts_with("spotify:search:")
            && !uri.starts_with("spotify:artist:");
        if by_account {
            let computer = std::env::var("COMPUTERNAME").unwrap_or_default();
            if let Ok(devices) = self.api_get("/me/player/devices").await {
                if let Some(device) = this_pc_device(&devices, &computer) {
                    let request = web::PlayRequest {
                        context_uri,
                        track_uri,
                        shuffle,
                    };
                    match self.play_on_device(&device, request).await {
                        Ok(()) => return Ok(DesktopPlay::Playing),
                        Err(e) => tracing::debug!(error = %e, "desktop play through the account failed"),
                    }
                }
            }
        }

        let before = self.desktop_playing();
        open_uri(&uri)?;
        if uri.starts_with("spotify:search:") {
            return Ok(DesktopPlay::Opened);
        }
        let deadline = tokio::time::Instant::now() + START_WAIT;
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(START_CHECK).await;
            let now = self.desktop_playing();
            if now.is_some() && now != before {
                return Ok(DesktopPlay::Playing);
            }
        }
        Ok(DesktopPlay::Opened)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_plain_spotify_links_reach_the_shell() {
        for ok in [
            "spotify:",
            "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
            "spotify:playlist:37i9dQZF1DXcBWIGoYBM5M",
            "spotify:search:bad%20bunny%20%C3%B1",
            LIKED_URI,
        ] {
            assert!(is_safe_uri(ok), "{ok}");
        }
        for bad in [
            "",
            "https://example.com",
            "C:\\Windows\\System32\\calc.exe",
            "spotify:track:",
            "spotify:track:a b",
            "spotify:track:a\" /select",
            "spotify:search:a b",
            "spotify:local:x",
            "smtc:Artist:Song",
        ] {
            assert!(!is_safe_uri(bad), "{bad}");
        }
    }

    #[test]
    fn a_picked_song_wins_over_its_list() {
        assert_eq!(
            target_uri(Some("spotify:playlist:p"), Some("spotify:track:t")).as_deref(),
            Some("spotify:track:t")
        );
        assert_eq!(target_uri(Some("liked"), None).as_deref(), Some(LIKED_URI));
        assert_eq!(target_uri(None, None), None);
    }

    #[test]
    fn finds_only_the_spotify_app_of_this_pc() {
        let devices = json!({ "devices": [
            { "id": "phone", "name": "MYPC", "type": "Smartphone" },
            { "id": "other", "name": "OFFICE", "type": "Computer", "is_active": true },
            { "id": "velox", "name": "Velox", "type": "Computer" },
            { "id": "mine", "name": "MyPC", "type": "Computer", "is_restricted": false },
        ]});
        assert_eq!(this_pc_device(&devices, "MYPC").as_deref(), Some("mine"));
        assert_eq!(this_pc_device(&devices, "HOME"), None);
        assert_eq!(this_pc_device(&devices, ""), None);
    }
}
