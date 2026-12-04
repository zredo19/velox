//! Plan usage meters: how much of each agent account's rate-limit windows is used.
//!
//! Every account found on this machine becomes one meter (`UsageAccount`): each Claude config
//! dir, each Codex home, each Antigravity profile, plus the user's custom command sources.
//! Accounts of the same agent are numbered (1, 2, ...) so the title bar can tell them apart.

mod claude;
mod codex;
mod custom;

use crate::domain::agent::AgentKind;
use crate::domain::config::UsageConfig;
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};

pub use custom::evaluate as evaluate_custom;
pub use custom::parse_custom_output;

/// Which part of the plan a window measures, so the UI can pick "5 h" or "weekly".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowScope {
    Short,
    Long,
    Other,
}

/// One rate-limit window of an account (e.g. Claude's 5-hour or weekly limit).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    /// Short label such as "5h", "7d" or "7d Opus".
    pub label: String,
    pub scope: WindowScope,
    /// Percentage of the window already used (0-100, may exceed 100 on overage).
    pub used_percent: f64,
    /// When the window resets (RFC 3339), if known.
    pub resets_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UsageStatus {
    /// Fresh numbers.
    Ok,
    /// Last known numbers; the latest refresh failed (see `message`).
    Stale,
    /// The account exists but its usage cannot be read (see `message`).
    Unavailable,
    /// The refresh failed and there is nothing to show.
    Error,
}

/// One meter in the title bar.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageAccount {
    /// Stable id, e.g. "claude:default", "claude:trabajo", "codex:default", "custom:openrouter".
    pub id: String,
    /// "claude", "codex", "agy" or "custom".
    pub provider: String,
    /// Agent icon to draw.
    pub icon: AgentKind,
    /// Default name ("Claude", "Codex", ...) or the custom source's label.
    pub label: String,
    /// Velox profile name (`~/.claude-<profile>`, `~/.codex-<profile>`, AGY profile).
    pub profile: Option<String>,
    /// Plan or e-mail of the account when known (e.g. "pro", "max").
    pub account: Option<String>,
    /// 1-based position among the accounts sharing this icon.
    pub index: u32,
    /// How many accounts share this icon (the UI numbers them when > 1).
    pub group_size: u32,
    pub windows: Vec<UsageWindow>,
    pub status: UsageStatus,
    pub message: Option<String>,
    /// When `windows` were measured (RFC 3339).
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    pub accounts: Vec<UsageAccount>,
    pub refreshed_at: String,
}

impl UsageAccount {
    fn new(id: String, provider: &str, icon: AgentKind, label: &str) -> Self {
        Self {
            id,
            provider: provider.to_string(),
            icon,
            label: label.to_string(),
            profile: None,
            account: None,
            index: 1,
            group_size: 1,
            windows: Vec::new(),
            status: UsageStatus::Unavailable,
            message: None,
            updated_at: None,
        }
    }
}

/// Parse an agent icon name; unknown names fall back to the shell icon.
pub fn icon_from_name(name: &str) -> AgentKind {
    match name.trim().to_ascii_lowercase().as_str() {
        "claude" => AgentKind::Claude,
        "agy" | "antigravity" => AgentKind::Agy,
        "codex" => AgentKind::Codex,
        "opencode" => AgentKind::OpenCode,
        _ => AgentKind::Shell,
    }
}

/// Label for a window length in minutes: 300 -> "5h", 10080 -> "7d".
pub(crate) fn window_label(minutes: u64) -> String {
    if minutes >= 1440 && minutes % 1440 == 0 {
        format!("{}d", minutes / 1440)
    } else if minutes >= 60 && minutes % 60 == 0 {
        format!("{}h", minutes / 60)
    } else {
        format!("{minutes}m")
    }
}

/// A window whose reset time has passed is empty again, whatever was measured before it.
fn decay_expired(windows: &mut [UsageWindow], now: DateTime<Utc>) {
    for w in windows.iter_mut() {
        let reset = w
            .resets_at
            .as_deref()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok());
        if reset.is_some_and(|r| r.with_timezone(&Utc) <= now) {
            w.used_percent = 0.0;
            w.resets_at = None;
        }
    }
}

/// Names usable as a profile id: letters, digits, '-' and '_'.
pub(crate) fn is_profile_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// `<name>` of every `<home>/<prefix><name>` directory accepted by `keep`, sorted.
pub(crate) fn prefixed_dirs(
    home: &Path,
    prefix: &str,
    keep: impl Fn(&Path) -> bool,
) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(home)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let os_name = e.file_name();
            let name = os_name.to_str()?.strip_prefix(prefix)?;
            (is_profile_name(name) && e.path().is_dir() && keep(&e.path()))
                .then(|| name.to_owned())
        })
        .collect();
    names.sort();
    names
}

/// Number accounts that share an icon: 1, 2, ... in list order.
fn assign_indexes(accounts: &mut [UsageAccount]) {
    let mut totals: HashMap<AgentKind, u32> = HashMap::new();
    for a in accounts.iter() {
        *totals.entry(a.icon).or_default() += 1;
    }
    let mut seen: HashMap<AgentKind, u32> = HashMap::new();
    for a in accounts.iter_mut() {
        let n = seen.entry(a.icon).or_default();
        *n += 1;
        a.index = *n;
        a.group_size = totals[&a.icon];
    }
}

/// Fingerprint of the settings that change which meters exist, to refresh when they change.
fn sources_signature(cfg: &UsageConfig) -> String {
    cfg.sources
        .iter()
        .map(|s| format!("{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}", s.id, s.label, s.icon, s.command, s.enabled))
        .collect::<Vec<_>>()
        .join("\u{2}")
}

#[derive(Default)]
struct ServiceState {
    snapshot: Option<UsageSnapshot>,
    fetched_at: Option<Instant>,
    signature: String,
    /// Last good Claude windows per account id, shown as stale when a refresh fails.
    last_good: HashMap<String, (Vec<UsageWindow>, String)>,
}

/// Caches the meters and refreshes them at most every `refresh_minutes` (30 s when forced).
pub struct UsageService {
    http: reqwest::Client,
    state: tokio::sync::Mutex<ServiceState>,
}

const MIN_FORCED_REFRESH: Duration = Duration::from_secs(30);

impl Default for UsageService {
    fn default() -> Self {
        Self::new()
    }
}

impl UsageService {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .user_agent(concat!("velox/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_default();
        Self {
            http,
            state: tokio::sync::Mutex::new(ServiceState::default()),
        }
    }

    /// Current meters, refreshed when older than the configured interval (or when `force`).
    pub async fn snapshot(&self, cfg: &UsageConfig, force: bool) -> UsageSnapshot {
        // Held across the refresh so concurrent callers share one round of requests.
        let mut st = self.state.lock().await;
        let ttl = Duration::from_secs(cfg.refresh_minutes.max(1) * 60);
        let signature = sources_signature(cfg);
        if let (Some(snap), Some(at)) = (&st.snapshot, st.fetched_at) {
            let age = at.elapsed();
            let fresh = if force { age < MIN_FORCED_REFRESH } else { age < ttl };
            if fresh && st.signature == signature {
                return snap.clone();
            }
        }

        let snap = self.collect(cfg, &mut st.last_good).await;
        st.snapshot = Some(snap.clone());
        st.fetched_at = Some(Instant::now());
        st.signature = signature;
        snap
    }

    async fn collect(
        &self,
        cfg: &UsageConfig,
        last_good: &mut HashMap<String, (Vec<UsageWindow>, String)>,
    ) -> UsageSnapshot {
        let now = Utc::now();
        let home = dirs::home_dir().unwrap_or_else(|| ".".into());

        let (claude_accounts, codex_accounts, custom_accounts) = tokio::join!(
            claude::collect(&self.http, &home, last_good, now),
            async {
                let home = home.clone();
                tauri::async_runtime::spawn_blocking(move || codex::collect(&home, Utc::now()))
                    .await
                    .unwrap_or_default()
            },
            custom::collect(&cfg.sources),
        );

        let mut accounts = Vec::new();
        accounts.extend(claude_accounts);
        accounts.extend(codex_accounts);
        accounts.extend(agy_accounts(&home));
        accounts.extend(custom_accounts);
        assign_indexes(&mut accounts);

        UsageSnapshot {
            accounts,
            refreshed_at: now.to_rfc3339(),
        }
    }
}

/// Antigravity accounts: listed so a custom source can be attached, but AGY keeps its quota
/// server-side behind the OS keyring credential, so there is nothing local to read.
fn agy_accounts(home: &Path) -> Vec<UsageAccount> {
    let root = home.join(".gemini").join("antigravity-cli");
    if !root.is_dir() {
        return Vec::new();
    }
    let profiles_dir = root.join("profiles");
    let mut profiles: Vec<String> = std::fs::read_dir(&profiles_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().to_str().map(ToOwned::to_owned))
        .filter(|n| is_profile_name(n))
        .collect();
    profiles.sort();

    let message = "Antigravity no expone su cuota localmente. Añade una fuente personalizada \
                   con icono Antigravity para mostrarla."
        .to_string();
    let make = |id: String, profile: Option<String>| {
        let mut a = UsageAccount::new(id, "agy", AgentKind::Agy, "Antigravity");
        a.profile = profile;
        a.message = Some(message.clone());
        a
    };

    if profiles.is_empty() {
        vec![make("agy:default".to_string(), None)]
    } else {
        profiles
            .into_iter()
            .map(|p| make(format!("agy:{p}"), Some(p)))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_labels() {
        assert_eq!(window_label(300), "5h");
        assert_eq!(window_label(10080), "7d");
        assert_eq!(window_label(90), "90m");
        assert_eq!(window_label(1440), "1d");
    }

    #[test]
    fn indexes_number_accounts_per_icon() {
        let mut accounts = vec![
            UsageAccount::new("claude:default".into(), "claude", AgentKind::Claude, "Claude"),
            UsageAccount::new("codex:default".into(), "codex", AgentKind::Codex, "Codex"),
            UsageAccount::new("claude:trabajo".into(), "claude", AgentKind::Claude, "Claude"),
        ];
        assign_indexes(&mut accounts);
        assert_eq!((accounts[0].index, accounts[0].group_size), (1, 2));
        assert_eq!((accounts[1].index, accounts[1].group_size), (1, 1));
        assert_eq!((accounts[2].index, accounts[2].group_size), (2, 2));
    }

    #[test]
    fn expired_windows_reset_to_zero() {
        let now = Utc::now();
        let mut windows = vec![
            UsageWindow {
                label: "5h".into(),
                scope: WindowScope::Short,
                used_percent: 80.0,
                resets_at: Some((now - chrono::Duration::minutes(1)).to_rfc3339()),
            },
            UsageWindow {
                label: "7d".into(),
                scope: WindowScope::Long,
                used_percent: 40.0,
                resets_at: Some((now + chrono::Duration::days(1)).to_rfc3339()),
            },
        ];
        decay_expired(&mut windows, now);
        assert_eq!(windows[0].used_percent, 0.0);
        assert_eq!(windows[1].used_percent, 40.0);
    }
}
