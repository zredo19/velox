//! Paired phones (`%APPDATA%\velox\mobile-devices.json`), device tokens and one-time pairing codes.
//!
//! Tokens are 256-bit random values shown to the phone exactly once; only their SHA-256 is stored
//! and every comparison is constant-time.

use crate::domain::config::velox_config_dir;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const DEVICES_FILE_NAME: &str = "mobile-devices.json";
/// Pairing code alphabet: no 0/O, 1/I/L or other look-alikes.
const CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";
pub const PAIRING_CODE_LEN: usize = 8;
pub const PAIRING_CODE_TTL: Duration = Duration::from_secs(5 * 60);
pub const PAIR_RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);
pub const PAIR_RATE_LIMIT_MAX: usize = 5;
/// Wrong codes tolerated per pairing code (from any source) before the code is invalidated.
pub const PAIR_MAX_FAILURES_PER_CODE: usize = 10;
const MAX_DEVICE_NAME_CHARS: usize = 64;
const MAX_DEVICES: usize = 32;

static NEXT_TMP_ID: AtomicU64 = AtomicU64::new(1);

/// One paired phone as persisted on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRecord {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub last_seen_at: String,
    /// Lowercase hex SHA-256 of the device token.
    pub token_hash: String,
    /// iroh EndpointId of the phone when it paired remotely (None for LAN pairings).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoint_id: Option<String>,
}

/// Why a pairing attempt failed (finer than [PairError]; sent to iroh phones).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairFailure {
    BadCode,
    Expired,
    NoPairing,
    RateLimited,
}

impl PairFailure {
    /// Wire code of pairError.
    pub fn code(self) -> &'static str {
        match self {
            Self::BadCode => "badCode",
            Self::Expired => "expired",
            Self::NoPairing => "noPairing",
            Self::RateLimited => "rateLimited",
        }
    }
}

/// Who is knocking: the rate limiter keys on the source IP (WebSocket) or the remote EndpointId.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum PairKey {
    Ip(IpAddr),
    Endpoint(String),
}

impl From<IpAddr> for PairKey {
    fn from(ip: IpAddr) -> Self {
        Self::Ip(ip)
    }
}

/// A paired phone as the desktop settings see it (never the hash).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub last_seen_at: String,
}

impl From<&DeviceRecord> for DeviceInfo {
    fn from(d: &DeviceRecord) -> Self {
        Self {
            id: d.id.clone(),
            name: d.name.clone(),
            created_at: d.created_at.clone(),
            last_seen_at: d.last_seen_at.clone(),
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct DevicesFile {
    #[serde(default)]
    devices: Vec<DeviceRecord>,
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).expect("OS random number generator unavailable");
    buf
}

fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// A fresh 256-bit device token as 64 lowercase hex chars.
pub fn generate_token() -> String {
    to_hex(&random_bytes::<32>())
}

/// Lowercase hex SHA-256 of `token`.
pub fn hash_token(token: &str) -> String {
    to_hex(&Sha256::digest(token.as_bytes()))
}

/// Constant-time equality for equal-length inputs (length itself is not secret here).
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// A fresh one-time pairing code (8 chars from an unambiguous alphabet, rejection-sampled).
pub fn generate_pairing_code() -> String {
    let mut code = String::with_capacity(PAIRING_CODE_LEN);
    // 31 symbols: accept bytes below 248 (= 8 * 31) so every symbol is equally likely.
    let limit = (256 / CODE_ALPHABET.len() * CODE_ALPHABET.len()) as u8;
    while code.len() < PAIRING_CODE_LEN {
        for b in random_bytes::<16>() {
            if b < limit && code.len() < PAIRING_CODE_LEN {
                code.push(CODE_ALPHABET[(b as usize) % CODE_ALPHABET.len()] as char);
            }
        }
    }
    code
}

fn normalize_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .flat_map(char::to_uppercase)
        .collect()
}

/// Trims, strips control characters and caps the phone-provided device name.
pub fn sanitize_device_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_DEVICE_NAME_CHARS)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "Phone".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Paired devices, persisted atomically to a JSON file (or kept in memory for tests).
pub struct DeviceStore {
    path: Option<PathBuf>,
    devices: Mutex<Vec<DeviceRecord>>,
}

impl DeviceStore {
    pub fn default_path() -> PathBuf {
        velox_config_dir().join(DEVICES_FILE_NAME)
    }

    pub fn open_default() -> Self {
        Self::open(Self::default_path())
    }

    /// Loads `path`; a missing or unreadable file starts empty (and is only written on change).
    pub fn open(path: PathBuf) -> Self {
        let devices = match std::fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<DevicesFile>(&raw) {
                Ok(file) => file.devices,
                Err(err) => {
                    tracing::warn!(%err, path = %path.display(), "Invalid mobile-devices.json; starting with no paired phones");
                    Vec::new()
                }
            },
            Err(_) => Vec::new(),
        };
        Self {
            path: Some(path),
            devices: Mutex::new(devices),
        }
    }

    pub fn in_memory() -> Self {
        Self {
            path: None,
            devices: Mutex::new(Vec::new()),
        }
    }

    pub fn list(&self) -> Vec<DeviceInfo> {
        self.lock().iter().map(DeviceInfo::from).collect()
    }

    /// Registers a new phone and returns `(device_id, token)`. The token is not stored.
    pub fn add(&self, name: &str) -> std::io::Result<(String, String)> {
        self.add_with_endpoint(name, None)
    }

    /// Like [Self::add], remembering the phone's iroh EndpointId.
    pub fn add_with_endpoint(
        &self,
        name: &str,
        endpoint_id: Option<String>,
    ) -> std::io::Result<(String, String)> {
        let token = generate_token();
        let now = Utc::now().to_rfc3339();
        let record = DeviceRecord {
            id: uuid::Uuid::new_v4().to_string(),
            name: sanitize_device_name(name),
            created_at: now.clone(),
            last_seen_at: now,
            token_hash: hash_token(&token),
            endpoint_id,
        };
        let id = record.id.clone();
        let snapshot = {
            let mut devices = self.lock();
            devices.push(record);
            // Bound the file: drop the least recently seen phones beyond the cap.
            if devices.len() > MAX_DEVICES {
                devices.sort_by(|a, b| b.last_seen_at.cmp(&a.last_seen_at));
                devices.truncate(MAX_DEVICES);
            }
            devices.clone()
        };
        self.persist(&snapshot)?;
        Ok((id, token))
    }

    /// Returns the id of the device owning `token` (constant-time against every stored hash).
    pub fn verify(&self, token: &str) -> Option<String> {
        let presented = hash_token(token.trim());
        let devices = self.lock();
        let mut found: Option<String> = None;
        for d in devices.iter() {
            if constant_time_eq(presented.as_bytes(), d.token_hash.as_bytes()) && found.is_none() {
                found = Some(d.id.clone());
            }
        }
        found
    }

    /// The iroh EndpointId stored for device_id, if it paired remotely.
    pub fn endpoint_id_of(&self, device_id: &str) -> Option<String> {
        self.lock()
            .iter()
            .find(|d| d.id == device_id)
            .and_then(|d| d.endpoint_id.clone())
    }

    pub fn exists(&self, device_id: &str) -> bool {
        self.lock().iter().any(|d| d.id == device_id)
    }

    /// Updates `lastSeenAt` and persists.
    pub fn touch(&self, device_id: &str) {
        let snapshot = {
            let mut devices = self.lock();
            let Some(d) = devices.iter_mut().find(|d| d.id == device_id) else {
                return;
            };
            d.last_seen_at = Utc::now().to_rfc3339();
            devices.clone()
        };
        if let Err(err) = self.persist(&snapshot) {
            tracing::warn!(%err, "Failed to persist mobile device lastSeenAt");
        }
    }

    /// Removes a device. Returns whether it existed.
    pub fn revoke(&self, device_id: &str) -> std::io::Result<bool> {
        let snapshot = {
            let mut devices = self.lock();
            let before = devices.len();
            devices.retain(|d| d.id != device_id);
            if devices.len() == before {
                return Ok(false);
            }
            devices.clone()
        };
        self.persist(&snapshot)?;
        Ok(true)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<DeviceRecord>> {
        self.devices.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn persist(&self, devices: &[DeviceRecord]) -> std::io::Result<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let body = serde_json::to_string_pretty(&DevicesFile {
            devices: devices.to_vec(),
        })
        .map_err(std::io::Error::other)?;
        write_atomic(path, body.as_bytes())
    }
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let seq = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = PathBuf::from(format!(
        "{}.{}.{seq}.tmp",
        path.display(),
        std::process::id()
    ));
    let res = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairError {
    /// Wrong, used or expired code.
    Invalid,
    /// More than `PAIR_RATE_LIMIT_MAX` attempts in the last minute from this IP.
    RateLimited,
}

struct ActiveCode {
    code: String,
    expires_at: Instant,
    failures: usize,
}

/// The single active one-time pairing code and the per-IP attempt limiter.
#[derive(Default)]
pub struct Pairing {
    active: Mutex<Option<ActiveCode>>,
    /// The last code was burned by too many wrong attempts (until a new one starts).
    exhausted: std::sync::atomic::AtomicBool,
    attempts: Mutex<HashMap<PairKey, VecDeque<Instant>>>,
}

impl Pairing {
    /// Starts a new pairing window, replacing any previous code. Returns the code.
    pub fn start(&self, now: Instant) -> String {
        let code = generate_pairing_code();
        self.start_with_code(code.clone(), now);
        code
    }

    pub fn start_with_code(&self, code: String, now: Instant) {
        *self.active.lock().unwrap_or_else(|e| e.into_inner()) = Some(ActiveCode {
            code,
            expires_at: now + PAIRING_CODE_TTL,
            failures: 0,
        });
        self.exhausted.store(false, Ordering::SeqCst);
    }

    /// True when the active code was invalidated by too many wrong attempts.
    pub fn is_exhausted(&self) -> bool {
        self.exhausted.load(Ordering::SeqCst)
    }

    /// When the active code expires, if one is pending.
    pub fn active_expiry(&self, now: Instant) -> Option<Instant> {
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .filter(|a| a.expires_at > now)
            .map(|a| a.expires_at)
    }

    pub fn cancel(&self) {
        self.exhausted.store(false, Ordering::SeqCst);
        *self.active.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// Consumes the active code if `presented` matches. Every call counts toward the IP limit.
    pub fn redeem(&self, presented: &str, ip: IpAddr, now: Instant) -> Result<(), PairError> {
        self.redeem_detailed(presented, ip, now).map_err(|f| match f {
            PairFailure::RateLimited => PairError::RateLimited,
            _ => PairError::Invalid,
        })
    }

    /// Like [Self::redeem] but says why it failed.
    pub fn redeem_detailed(
        &self,
        presented: &str,
        key: impl Into<PairKey>,
        now: Instant,
    ) -> Result<(), PairFailure> {
        let key = key.into();
        {
            let mut attempts = self.attempts.lock().unwrap_or_else(|e| e.into_inner());
            attempts.retain(|_, q| {
                while q
                    .front()
                    .is_some_and(|t| now.duration_since(*t) >= PAIR_RATE_LIMIT_WINDOW)
                {
                    q.pop_front();
                }
                !q.is_empty()
            });
            let q = attempts.entry(key).or_default();
            if q.len() >= PAIR_RATE_LIMIT_MAX {
                return Err(PairFailure::RateLimited);
            }
            q.push_back(now);
        }

        let presented = normalize_code(presented);
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        let Some(current) = active.as_mut() else {
            return Err(if self.is_exhausted() {
                PairFailure::Expired
            } else {
                PairFailure::NoPairing
            });
        };
        if now >= current.expires_at {
            *active = None;
            return Err(PairFailure::Expired);
        }
        if !constant_time_eq(presented.as_bytes(), current.code.as_bytes()) {
            // Fresh keys are free over iroh, so the per-source limit is not enough: cap the total.
            current.failures += 1;
            if current.failures >= PAIR_MAX_FAILURES_PER_CODE {
                *active = None;
                self.exhausted.store(true, Ordering::SeqCst);
            }
            return Err(PairFailure::BadCode);
        }
        *active = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    fn ip(n: u8) -> IpAddr {
        IpAddr::V4(Ipv4Addr::new(100, 64, 0, n))
    }

    #[test]
    fn pairing_codes_are_8_unambiguous_chars() {
        for _ in 0..200 {
            let code = generate_pairing_code();
            assert_eq!(code.len(), PAIRING_CODE_LEN);
            assert!(code.bytes().all(|b| CODE_ALPHABET.contains(&b)), "{code}");
            assert!(!code.contains(['0', 'O', '1', 'I', 'L']));
        }
    }

    #[test]
    fn tokens_are_256_bit_hex_and_unique() {
        let a = generate_token();
        let b = generate_token();
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
        assert_eq!(hash_token(&a).len(), 64);
    }

    #[test]
    fn code_is_single_use() {
        let p = Pairing::default();
        let now = Instant::now();
        p.start_with_code("K7Q2M9XR".into(), now);
        assert_eq!(p.redeem("K7Q2M9XR", ip(1), now), Ok(()));
        assert_eq!(p.redeem("K7Q2M9XR", ip(1), now), Err(PairError::Invalid));
    }

    #[test]
    fn code_is_case_and_space_insensitive() {
        let p = Pairing::default();
        let now = Instant::now();
        p.start_with_code("K7Q2M9XR".into(), now);
        assert_eq!(p.redeem(" k7q2-m9xr ", ip(1), now), Ok(()));
    }

    #[test]
    fn code_expires_after_five_minutes() {
        let p = Pairing::default();
        let now = Instant::now();
        p.start_with_code("K7Q2M9XR".into(), now);
        let later = now + PAIRING_CODE_TTL + Duration::from_millis(1);
        assert_eq!(p.redeem("K7Q2M9XR", ip(1), later), Err(PairError::Invalid));
        assert!(p.active_expiry(later).is_none());
    }

    #[test]
    fn wrong_code_does_not_consume_the_right_one() {
        let p = Pairing::default();
        let now = Instant::now();
        p.start_with_code("K7Q2M9XR".into(), now);
        assert_eq!(p.redeem("AAAAAAAA", ip(1), now), Err(PairError::Invalid));
        assert_eq!(p.redeem("K7Q2M9XR", ip(1), now), Ok(()));
    }

    #[test]
    fn new_pairing_replaces_old_code() {
        let p = Pairing::default();
        let now = Instant::now();
        p.start_with_code("AAAAAAAA".into(), now);
        p.start_with_code("BBBBBBBB".into(), now);
        assert_eq!(p.redeem("AAAAAAAA", ip(1), now), Err(PairError::Invalid));
        assert_eq!(p.redeem("BBBBBBBB", ip(1), now), Ok(()));
    }

    #[test]
    fn rate_limit_is_five_attempts_per_minute_per_ip() {
        let p = Pairing::default();
        let now = Instant::now();
        p.start_with_code("K7Q2M9XR".into(), now);
        for _ in 0..PAIR_RATE_LIMIT_MAX {
            assert_eq!(p.redeem("WRONGWRO", ip(1), now), Err(PairError::Invalid));
        }
        // Even the right code is refused while limited...
        assert_eq!(p.redeem("K7Q2M9XR", ip(1), now), Err(PairError::RateLimited));
        // ...another IP is not affected...
        assert_eq!(p.redeem("WRONGWRO", ip(2), now), Err(PairError::Invalid));
        // ...and the window slides.
        let later = now + PAIR_RATE_LIMIT_WINDOW;
        assert_eq!(p.redeem("K7Q2M9XR", ip(1), later), Ok(()));
    }

    #[test]
    fn device_store_hashes_tokens_verifies_and_revokes() {
        let dir = std::env::temp_dir().join(format!("velox-mobile-devs-{}", uuid::Uuid::new_v4()));
        let path = dir.join(DEVICES_FILE_NAME);
        let store = DeviceStore::open(path.clone());
        let (id, token) = store.add("  iPhone de Dip\u{7}  ").unwrap();
        assert_eq!(store.verify(&token), Some(id.clone()));
        assert_eq!(store.verify(&generate_token()), None);
        assert_eq!(store.list()[0].name, "iPhone de Dip");

        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains(&token), "plain token must never hit the disk");
        assert!(raw.contains(&hash_token(&token)));

        // Reload from disk.
        let reloaded = DeviceStore::open(path.clone());
        assert_eq!(reloaded.verify(&token), Some(id.clone()));

        assert!(reloaded.revoke(&id).unwrap());
        assert!(!reloaded.revoke(&id).unwrap());
        assert_eq!(reloaded.verify(&token), None);
        assert_eq!(DeviceStore::open(path).verify(&token), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn constant_time_eq_basics() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
    }

    #[test]
    fn too_many_wrong_codes_invalidate_the_code_across_sources() {
        let p = Pairing::default();
        let now = Instant::now();
        p.start_with_code("K7Q2M9XR".into(), now);
        for i in 0..PAIR_MAX_FAILURES_PER_CODE {
            // Distinct sources: the per-source limiter never triggers.
            let key = PairKey::Endpoint(format!("ep{i}"));
            assert_eq!(p.redeem_detailed("WRONGWRO", key, now), Err(PairFailure::BadCode));
        }
        assert!(p.is_exhausted());
        // Even the right code is refused now, as "expired".
        assert_eq!(p.redeem("K7Q2M9XR", ip(9), now), Err(PairError::Invalid));
        assert_eq!(
            p.redeem_detailed("K7Q2M9XR", ip(10), now),
            Err(PairFailure::Expired)
        );
        p.start_with_code("K7Q2M9XR".into(), now);
        assert!(!p.is_exhausted());
        assert_eq!(p.redeem("K7Q2M9XR", ip(11), now), Ok(()));
    }}
