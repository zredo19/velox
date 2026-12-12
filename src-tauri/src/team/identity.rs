//! Persistent Ed25519 identity (`team.key`) and `velox://` invite URI helpers.
//!
//! The private `SecretKey` is stored exclusively on disk under `velox_config_dir()/team.key`
//! and never crosses IPC into the WebView or gets written to `config.toml`.

use crate::domain::config::velox_config_dir;
use crate::domain::error::{VeloxError, VeloxResult};
use iroh::{EndpointId, SecretKey};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

static KEY_IO_LOCK: Mutex<()> = Mutex::new(());
static NEXT_KEY_TMP_ID: AtomicU64 = AtomicU64::new(1);

const INVITE_SCHEME: &str = "velox://";

/// Path to this Velox instance's persistent Ed25519 team identity key (`%APPDATA%/velox/team.key`,
/// honoring `VELOX_CONFIG_DIR`).
pub fn team_key_path() -> PathBuf {
    velox_config_dir().join("team.key")
}

/// Loads the persistent [`SecretKey`] from `path`, or generates and atomically saves a new one
/// if the file does not exist.
///
/// If `path` exists but cannot be parsed, returns an error rather than silently overwriting the
/// user's identity.
pub fn load_or_create_secret_key(path: &Path) -> VeloxResult<SecretKey> {
    let _guard = KEY_IO_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    match std::fs::read_to_string(path) {
        Ok(raw) => {
            let trimmed = raw.trim();
            SecretKey::from_str(trimmed).map_err(|err| {
                VeloxError::Config(format!(
                    "Corrupt team identity key at {}: {err}. Fix or remove the file to regenerate.",
                    path.display()
                ))
            })
        }
        Err(err) if err.kind() == ErrorKind::NotFound => {
            let key = SecretKey::generate();
            write_secret_key_atomic(path, &key)?;
            Ok(key)
        }
        Err(err) => Err(err.into()),
    }
}

fn write_secret_key_atomic(path: &Path, key: &SecretKey) -> VeloxResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let hex = encode_hex_lower(&key.to_bytes());
    let content = format!("{hex}\n");
    let seq = NEXT_KEY_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = PathBuf::from(format!(
        "{}.{}.{seq}.tmp",
        path.display(),
        std::process::id()
    ));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
        }
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

fn encode_hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// Formats a shareable 1-click invite URI: `velox://<endpointId>?name=<displayName>`
/// (or `velox://<endpointId>` when `display_name` is empty).
pub fn format_invite_code(id: EndpointId, display_name: &str) -> String {
    let trimmed = display_name.trim();
    if trimmed.is_empty() {
        format!("{INVITE_SCHEME}{id}")
    } else {
        format!(
            "{INVITE_SCHEME}{id}?name={}",
            percent_encode_query_value(trimmed)
        )
    }
}

/// Parses either a raw `EndpointId` string (hex or z-base-32) or a
/// `velox://<endpointId>?name=<displayName>` invite URI.
pub fn parse_peer_input(raw: &str) -> Result<(EndpointId, Option<String>), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Missing Velox Peer ID".to_string());
    }

    let (id_part, suggested_name) = if let Some(rest) = strip_ascii_prefix(trimmed, INVITE_SCHEME) {
        let without_fragment = rest.split('#').next().unwrap_or(rest);
        let (host_part, query_part) = match without_fragment.split_once('?') {
            Some((h, q)) => (h, Some(q)),
            None => (without_fragment, None),
        };
        let host = host_part.trim().trim_end_matches('/');
        let name = query_part.and_then(|q| {
            q.split('&').find_map(|pair| {
                let (k, v) = pair.split_once('=')?;
                if k.eq_ignore_ascii_case("name") {
                    let decoded = percent_decode_query_value(v);
                    let clean = decoded.trim();
                    (!clean.is_empty()).then(|| clean.to_string())
                } else {
                    None
                }
            })
        });
        (host, name)
    } else {
        (trimmed, None)
    };

    let endpoint_id = EndpointId::from_str(id_part)
        .map_err(|err| format!("Invalid Velox Peer ID '{id_part}': {err}"))?;
    Ok((endpoint_id, suggested_name))
}

/// Returns a compact display form for an `EndpointId`, e.g. `abcd1234…ef56`.
pub fn short_endpoint_id(id: &str) -> String {
    let trimmed = id.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 14 {
        return trimmed.to_string();
    }
    let head: String = chars[..8].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}…{tail}")
}

/// Compares bytes, not a `str` slice: slicing at `prefix.len()` would panic (and abort the
/// app) when a multibyte character straddles that byte index, e.g. `"1234567ñ"`.
fn strip_ascii_prefix<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.as_bytes().get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix.as_bytes()) {
        // `prefix` is ASCII and matched byte for byte, so `prefix.len()` is a char boundary.
        s.get(prefix.len()..)
    } else {
        None
    }
}

fn percent_encode_query_value(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if unreserved {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0f) as usize] as char);
        }
    }
    out
}

fn percent_decode_query_value(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(hi), Some(lo)) = (from_hex(bytes[i + 1]), from_hex(bytes[i + 2])) {
                    out.push((hi << 4) | lo);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn from_hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_ascii_prefix_never_panics_on_multibyte_input() {
        assert_eq!(strip_ascii_prefix("1234567ñ", "velox://"), None);
        assert_eq!(strip_ascii_prefix("a🎉🚀", "velox://"), None);
        assert_eq!(strip_ascii_prefix("ñ", "velox://"), None);
        assert_eq!(strip_ascii_prefix("VELOX://abc", "velox://"), Some("abc"));
        assert_eq!(strip_ascii_prefix("velox://ñ", "velox://"), Some("ñ"));
        assert!(parse_peer_input("1234567ñ").is_err());
        assert!(parse_peer_input("a🎉🚀").is_err());
    }

    #[test]
    fn secret_key_persists_atomically_and_refuses_corrupt_overwrite() {
        let dir = std::env::temp_dir().join(format!("velox-key-test-{}", uuid::Uuid::new_v4()));
        let key_path = dir.join("team.key");

        let created = load_or_create_secret_key(&key_path).expect("create key");
        assert!(key_path.is_file());

        let reloaded = load_or_create_secret_key(&key_path).expect("reload key");
        assert_eq!(created.to_bytes(), reloaded.to_bytes());
        assert_eq!(created.public(), reloaded.public());

        // Corrupt key must error without overwriting the existing file.
        std::fs::write(&key_path, "not-a-valid-key\n").unwrap();
        let err = load_or_create_secret_key(&key_path).expect_err("must reject corrupt key");
        assert!(err.to_string().contains("Corrupt team identity key"));
        assert_eq!(
            std::fs::read_to_string(&key_path).unwrap(),
            "not-a-valid-key\n"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invite_uri_and_raw_endpoint_id_roundtrip() {
        let id = SecretKey::generate().public();
        let raw_str = id.to_string();

        // Raw hex EndpointId
        let (parsed, name) = parse_peer_input(&raw_str).expect("parse raw id");
        assert_eq!(parsed, id);
        assert_eq!(name, None);

        // Full invite URI with accents and spaces
        let uri = format_invite_code(id, "Benjamín Dev & Ops");
        assert!(uri.starts_with("velox://"));
        assert!(uri.contains("?name=Benjam%C3%ADn%20Dev%20%26%20Ops"));
        let (parsed_uri, parsed_name) = parse_peer_input(&uri).expect("parse invite uri");
        assert_eq!(parsed_uri, id);
        assert_eq!(parsed_name.as_deref(), Some("Benjamín Dev & Ops"));

        // Empty display name omits query string
        let bare_uri = format_invite_code(id, "   ");
        assert_eq!(bare_uri, format!("velox://{id}"));
        let (parsed_bare, name_bare) = parse_peer_input(&bare_uri).expect("parse bare uri");
        assert_eq!(parsed_bare, id);
        assert_eq!(name_bare, None);

        // Uppercase scheme + trailing slash + fragment + extra query params
        let messy = format!("  VELOX://{id}/?foo=bar&name=Rodolfo+M#top  ");
        let (parsed_messy, name_messy) = parse_peer_input(&messy).expect("parse messy uri");
        assert_eq!(parsed_messy, id);
        assert_eq!(name_messy.as_deref(), Some("Rodolfo M"));

        // Invalid inputs
        assert!(parse_peer_input("").is_err());
        assert!(parse_peer_input("velox://not-a-key?name=Bob").is_err());
        assert!(parse_peer_input("100.64.0.10:43120").is_err());
    }

    #[test]
    fn short_endpoint_id_compacts_long_ids() {
        let id = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        assert_eq!(short_endpoint_id(id), "01234567…cdef");
        assert_eq!(short_endpoint_id("short-id"), "short-id");
    }
}
