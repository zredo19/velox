//! Plan usage meters: how much of each agent account's rate-limit windows is used.
//!
//! Every account found on this machine becomes one meter (`UsageAccount`): each Claude config
//! dir, each Codex home, each Antigravity profile, plus the user's custom command sources.
//! Accounts of the same agent are numbered (1, 2, ...) so the title bar can tell them apart.

mod agy;
mod claude;
mod codex;
mod custom;

use crate::domain::agent::AgentKind;
use crate::domain::config::UsageConfig;
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::RwLock;
use std::time::{Duration, Instant};

pub(crate) use claude::is_signed_in as is_claude_signed_in;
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
    /// Ids of other profiles on this machine signed in to this same account.
    pub aliases: Vec<String>,
    /// Set by [`UsageService::recent`]: the numbers are too old to compare accounts with.
    #[serde(skip)]
    pub outdated: bool,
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
            aliases: Vec::new(),
            outdated: false,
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
    if minutes >= 1440 && minutes.is_multiple_of(1440) {
        format!("{}d", minutes / 1440)
    } else if minutes >= 60 && minutes.is_multiple_of(60) {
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
    retry: MissingRetry,
    /// Last good Claude windows per account id, shown as stale when a refresh fails.
    last_good: HashMap<String, (Vec<UsageWindow>, String)>,
}

/// Asks again soon while some account has no fresh numbers: right after Velox starts, Claude has
/// not renewed its token yet, and a whole interval would leave that account out for minutes.
#[derive(Default)]
struct MissingRetry {
    missing: Vec<String>,
    /// Rounds in a row with the same accounts missing.
    rounds: u32,
}

impl MissingRetry {
    const FIRST: Duration = Duration::from_secs(30);

    fn record(&mut self, accounts: &[UsageAccount]) {
        let missing: Vec<String> = accounts
            .iter()
            .filter(|a| a.status != UsageStatus::Ok)
            .map(|a| a.id.clone())
            .collect();
        self.rounds = if missing == self.missing {
            self.rounds.saturating_add(1)
        } else {
            0
        };
        self.missing = missing;
    }

    /// How long the last round is good for. Doubles while nothing changes, so an account that is
    /// signed out for good ends up at the normal `interval`.
    fn wait(&self, interval: Duration) -> Duration {
        if self.missing.is_empty() {
            return interval;
        }
        (Self::FIRST * 2u32.pow(self.rounds.min(10))).min(interval)
    }
}

/// Caches the meters and refreshes them at most every `refresh_minutes` (30 s when forced),
/// sooner while an account has no fresh numbers.
pub struct UsageService {
    http: reqwest::Client,
    state: tokio::sync::Mutex<ServiceState>,
    /// Copy of the last snapshot that can be read while a refresh holds `state`.
    latest: RwLock<Option<Latest>>,
}

struct Latest {
    accounts: Vec<UsageAccount>,
    fetched_at: Instant,
    /// Measurements older than this say little about the account now.
    max_age: Duration,
}

const MIN_MAX_AGE: Duration = Duration::from_secs(60 * 60);

fn refresh_interval(cfg: &UsageConfig) -> Duration {
    Duration::from_secs(cfg.refresh_minutes.max(1) * 60)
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
            latest: RwLock::new(None),
        }
    }

    /// Whether the last snapshot is within the configured refresh interval.
    pub fn is_fresh(&self, cfg: &UsageConfig) -> bool {
        let latest = self.latest.read().unwrap_or_else(|e| e.into_inner());
        latest
            .as_ref()
            .is_some_and(|l| l.fetched_at.elapsed() < refresh_interval(cfg))
    }

    /// Time since the last refresh ended. `None` before the first one.
    pub fn age(&self) -> Option<Duration> {
        let latest = self.latest.read().unwrap_or_else(|e| e.into_inner());
        latest.as_ref().map(|l| l.fetched_at.elapsed())
    }

    /// Last known accounts, without waiting for anything. Accounts whose numbers are stale or
    /// too old are marked `outdated`: only a full window that has not reset still says something.
    pub fn recent(&self) -> Vec<UsageAccount> {
        let latest = self.latest.read().unwrap_or_else(|e| e.into_inner());
        let now = Utc::now();
        latest.as_ref().map_or_else(Vec::new, |l| {
            let mut accounts = l.accounts.clone();
            for a in accounts.iter_mut() {
                let measured = a
                    .updated_at
                    .as_deref()
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok());
                let is_recent = measured.is_some_and(|at| {
                    now.signed_duration_since(at).to_std().unwrap_or_default() <= l.max_age
                });
                decay_expired(&mut a.windows, now);
                a.outdated = a.status != UsageStatus::Ok || !is_recent;
            }
            accounts
        })
    }

    pub(crate) fn publish(&self, accounts: Vec<UsageAccount>, cfg: &UsageConfig) {
        *self.latest.write().unwrap_or_else(|e| e.into_inner()) = Some(Latest {
            accounts,
            fetched_at: Instant::now(),
            max_age: (refresh_interval(cfg) * 2).max(MIN_MAX_AGE),
        });
    }

    /// Current meters, refreshed when older than the configured interval (or when `force`).
    pub async fn snapshot(&self, cfg: &UsageConfig, force: bool) -> UsageSnapshot {
        // Held across the refresh so concurrent callers share one round of requests.
        let mut st = self.state.lock().await;
        let ttl = st.retry.wait(refresh_interval(cfg));
        let signature = sources_signature(cfg);
        if let (Some(snap), Some(at)) = (&st.snapshot, st.fetched_at) {
            let age = at.elapsed();
            let fresh = if force { age < MIN_FORCED_REFRESH } else { age < ttl };
            if fresh && st.signature == signature {
                return snap.clone();
            }
        }

        let snap = self.collect(cfg, &mut st.last_good).await;
        st.retry.record(&snap.accounts);
        self.publish(snap.accounts.clone(), cfg);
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

        let (claude_accounts, codex_accounts, agy_accounts, custom_accounts) = tokio::join!(
            claude::collect(&self.http, &home, last_good, now),
            async {
                let home = home.clone();
                tauri::async_runtime::spawn_blocking(move || codex::collect(&home, Utc::now()))
                    .await
                    .unwrap_or_default()
            },
            agy::collect(&home),
            custom::collect(&cfg.sources),
        );

        let mut accounts = Vec::new();
        accounts.extend(claude_accounts);
        accounts.extend(codex_accounts);
        accounts.extend(agy_accounts);
        accounts.extend(custom_accounts);
        assign_indexes(&mut accounts);

        UsageSnapshot {
            accounts,
            refreshed_at: now.to_rfc3339(),
        }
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

    fn accounts_with(statuses: [UsageStatus; 2]) -> Vec<UsageAccount> {
        ["claude:personal", "claude:trabajo"]
            .into_iter()
            .zip(statuses)
            .map(|(id, status)| {
                let mut a = UsageAccount::new(id.into(), "claude", AgentKind::Claude, "Claude");
                a.status = status;
                a
            })
            .collect()
    }

    #[test]
    fn accounts_without_numbers_are_asked_again_soon() {
        let interval = Duration::from_secs(300);
        let mut retry = MissingRetry::default();
        let mut waits = Vec::new();
        for _ in 0..6 {
            retry.record(&accounts_with([UsageStatus::Ok, UsageStatus::Unavailable]));
            waits.push(retry.wait(interval).as_secs());
        }
        assert_eq!(waits, [30, 60, 120, 240, 300, 300]);

        retry.record(&accounts_with([UsageStatus::Stale, UsageStatus::Unavailable]));
        assert_eq!(retry.wait(interval).as_secs(), 30, "another account went missing");

        retry.record(&accounts_with([UsageStatus::Ok, UsageStatus::Ok]));
        assert_eq!(retry.wait(interval), interval);
    }

    #[test]
    fn a_retry_never_waits_longer_than_the_interval() {
        let mut retry = MissingRetry::default();
        for _ in 0..50 {
            retry.record(&accounts_with([UsageStatus::Error, UsageStatus::Error]));
        }
        assert_eq!(retry.wait(Duration::from_secs(60)).as_secs(), 60);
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
    fn recent_usage_marks_stale_and_old_numbers() {
        let service = UsageService::new();
        assert!(service.recent().is_empty());
        let cfg = UsageConfig::default();
        assert!(!service.is_fresh(&cfg));

        let account = |id: &str, status, age_minutes: i64| {
            let mut a = UsageAccount::new(id.into(), "claude", AgentKind::Claude, "Claude");
            a.status = status;
            a.updated_at = Some((Utc::now() - chrono::Duration::minutes(age_minutes)).to_rfc3339());
            a.windows = vec![UsageWindow {
                label: "7d".into(),
                scope: WindowScope::Long,
                used_percent: 40.0,
                resets_at: None,
            }];
            a
        };
        service.publish(
            vec![
                account("fresh", UsageStatus::Ok, 5),
                account("stale", UsageStatus::Stale, 5),
                account("old", UsageStatus::Ok, 60 * 24),
            ],
            &cfg,
        );
        assert!(service.is_fresh(&cfg));
        let outdated: Vec<bool> = service.recent().iter().map(|a| a.outdated).collect();
        assert_eq!(outdated, [false, true, true]);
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
