//! Errors for the UI are stable codes (`spotify:<code>`); the frontend turns them into plain
//! text in the user's language (`PROBLEM_CODES` in `src/lib/spotifyMode.ts`).

pub(super) const SESSION_EXPIRED: &str = "spotify:session_expired";
pub(super) const LOGIN_FAILED: &str = "spotify:login_failed";
pub(super) const LOGIN_BUSY: &str = "spotify:login_busy";
pub(super) const BAD_CLIENT_ID: &str = "spotify:bad_client_id";
pub(super) const APP_REJECTED: &str = "spotify:app_rejected";
pub(super) const APP_ACCESS: &str = "spotify:app_access";
pub(super) const OFFLINE: &str = "spotify:offline";
pub(super) const PREMIUM: &str = "spotify:premium";
pub(super) const PLAYBACK: &str = "spotify:playback";
pub(super) const PLAYER_FAILED: &str = "spotify:player_failed";
pub(super) const PLAYER_LOST: &str = "spotify:player_lost";
pub(super) const NOT_FOUND: &str = "spotify:not_found";
pub(super) const PRIVATE_LIST: &str = "spotify:private_list";
pub(super) const TRACK_UNAVAILABLE: &str = "spotify:track_unavailable";
pub(super) const EMPTY_LIKED: &str = "spotify:empty_liked";
pub(super) const DESKTOP_MISSING: &str = "spotify:desktop_missing";
pub(super) const DESKTOP_CLOSED: &str = "spotify:desktop_closed";
pub(super) const DESKTOP_FAILED: &str = "spotify:desktop_failed";
pub(super) const UNKNOWN: &str = "spotify:unknown";

pub(super) fn rate_limited(secs: u64) -> String {
    format!("spotify:rate_limited:{secs}")
}

/// Why Spotify did not renew a saved login.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RefreshFailure {
    /// `invalid_grant`: expired, revoked or already replaced. Only a new login helps.
    Expired,
    /// `invalid_client`: the client id is wrong or its app was deleted. The login may be fine.
    AppRejected,
    /// Network, 429 or 5xx: the saved login is still good, try later.
    Temporary,
}

impl RefreshFailure {
    /// Classify the text of a failed token request (`<oauth error>: <description>`).
    pub(super) fn from_text(text: &str) -> Self {
        let text = text.to_ascii_lowercase();
        if text.contains("invalid_grant") {
            Self::Expired
        } else if text.contains("invalid_client") {
            Self::AppRejected
        } else {
            Self::Temporary
        }
    }

    pub(super) fn code(self) -> &'static str {
        match self {
            Self::Expired => SESSION_EXPIRED,
            Self::AppRejected => APP_REJECTED,
            Self::Temporary => OFFLINE,
        }
    }

    /// Whether the user has to log in again before the account is useful.
    pub(super) fn needs_login(self) -> bool {
        self != Self::Temporary
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_refused_login_asks_for_a_new_one() {
        let expired = RefreshFailure::from_text(
            "Failed to exchange code for access token (Server returned error response: invalid_grant: Refresh token revoked)",
        );
        assert_eq!(expired, RefreshFailure::Expired);
        assert!(expired.needs_login());
        assert_eq!(
            RefreshFailure::from_text("Server returned error response: invalid_client"),
            RefreshFailure::AppRejected
        );
        for temporary in ["Request failed", "Failed to parse server response"] {
            let f = RefreshFailure::from_text(temporary);
            assert_eq!(f, RefreshFailure::Temporary);
            assert!(!f.needs_login());
        }
    }
}
