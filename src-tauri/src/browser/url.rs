//! Which addresses the in-app browser may open.

use crate::domain::error::{VeloxError, VeloxResult};
use tauri::Url;

const MAX_URL_LEN: usize = 8192;

/// Hosts that Tauri serves its app and IPC on. This webview has no such protocol, so they would
/// only reach loopback; refused anyway, as nothing legitimate lives there.
const RESERVED_HOSTS: [&str; 3] = ["tauri.localhost", "ipc.localhost", "asset.localhost"];

fn is_web_page(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url
            .host_str()
            .is_some_and(|host| !host.is_empty() && !RESERVED_HOSTS.contains(&host))
}

/// Parses an address coming from the UI. Only http(s), without embedded credentials.
pub fn parse_page_url(raw: &str) -> VeloxResult<Url> {
    let refuse = |why: &str| VeloxError::InvalidInput(format!("Cannot open this address: {why}"));
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_URL_LEN || raw.chars().any(char::is_control) {
        return Err(refuse("not a valid URL"));
    }
    let url = Url::parse(raw).map_err(|_| refuse("not a valid URL"))?;
    if !is_web_page(&url) {
        return Err(refuse("only http and https pages are allowed"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(refuse("it contains a user name or password"));
    }
    Ok(url)
}

/// Whether the page may navigate the webview to `uri` (links, redirects, scripts).
pub fn is_navigation_allowed(uri: &str) -> bool {
    Url::parse(uri).is_ok_and(|url| is_web_page(&url))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_dev_servers_and_sites() {
        for (raw, expected) in [
            ("http://localhost:5173", "http://localhost:5173/"),
            (" https://example.com/a?b=1#c ", "https://example.com/a?b=1#c"),
            ("http://127.0.0.1:8080/x", "http://127.0.0.1:8080/x"),
            ("http://[::1]:3000/", "http://[::1]:3000/"),
        ] {
            assert_eq!(parse_page_url(raw).unwrap().as_str(), expected);
        }
    }

    #[test]
    fn refuses_other_schemes_and_malformed_input() {
        for raw in [
            "",
            "localhost:5173",
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "data:text/html,<script>1</script>",
            "about:blank",
            "ms-settings:privacy",
            "tauri://localhost/",
            "http://",
            "http://a\u{1b}[31m.com",
            "https://user:secret@example.com/",
        ] {
            assert!(parse_page_url(raw).is_err(), "{raw:?}");
        }
        assert!(parse_page_url(&format!("http://a.com/{}", "x".repeat(MAX_URL_LEN))).is_err());
    }

    #[test]
    fn refuses_tauri_protocol_hosts() {
        for host in RESERVED_HOSTS {
            for uri in [
                format!("http://{host}/"),
                format!("https://{host}/x"),
                format!("http://{}:80/", host.to_uppercase()),
            ] {
                assert!(parse_page_url(&uri).is_err(), "{uri}");
                assert!(!is_navigation_allowed(&uri), "{uri}");
            }
        }
    }

    #[test]
    fn navigation_stays_on_the_web() {
        assert!(is_navigation_allowed("https://example.com/"));
        assert!(is_navigation_allowed("http://localhost:3000/login?next=/"));
        for uri in ["file:///C:/", "about:blank", "blob:http://a/1", "edge://settings", "vscode://x", "nope"] {
            assert!(!is_navigation_allowed(uri), "{uri}");
        }
    }
}
