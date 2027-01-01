//! Claude: the same numbers `/usage` shows, read from Anthropic's OAuth usage endpoint with the
//! token Claude Code keeps in each config dir (`~/.claude`, `~/.claude-<profile>`).
//!
//! Velox only reads the token: it never refreshes it (that would rotate the refresh token behind
//! Claude Code's back). An expired token shows the last known numbers until Claude renews it.

use super::{decay_expired, ExpiredLogin, UsageAccount, UsageStatus, UsageWindow, WindowScope};
use crate::domain::agent::{claude_profile_names, AgentKind};
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
const OAUTH_BETA: &str = "oauth-2025-04-20";
/// Few: the network may still be coming up, but a rate limit must not be pushed further.
const RENEWED_TRIES: u8 = 3;

struct Credentials {
    access_token: String,
    expires_at: Option<DateTime<Utc>>,
    plan: Option<String>,
    account_uuid: Option<String>,
}

/// `(id, profile, config dir)` of every Claude config dir with a login, default first.
fn config_dirs(home: &Path) -> Vec<(String, Option<String>, PathBuf)> {
    let mut dirs = Vec::new();
    let default_dir = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| home.join(".claude"));
    if default_dir.join(".credentials.json").is_file() {
        dirs.push(("claude:default".to_string(), None, default_dir.clone()));
    }
    for profile in claude_profile_names(home) {
        let dir = home.join(format!(".claude-{profile}"));
        if dir == default_dir || !dir.join(".credentials.json").is_file() {
            continue;
        }
        dirs.push((format!("claude:{profile}"), Some(profile), dir));
    }
    dirs
}

/// `CLAUDE_CONFIG_DIR` can make a profile's folder the default one: that profile is listed as
/// "claude:default", and this is its usual id.
fn default_dir_alias(account: &UsageAccount, home: &Path, dir: &Path) -> Option<String> {
    let name = dir.strip_prefix(home).ok()?.to_str()?.strip_prefix(".claude-")?;
    account.profile.is_none().then(|| format!("claude:{name}"))
}

fn read_credentials(dir: &Path) -> Result<Credentials, String> {
    let raw = std::fs::read_to_string(dir.join(".credentials.json"))
        .map_err(|e| format!("No se pudo leer .credentials.json: {e}"))?;
    let json: Value =
        serde_json::from_str(&raw).map_err(|_| ".credentials.json no es JSON válido".to_string())?;
    let oauth = json
        .get("claudeAiOauth")
        .ok_or_else(|| "Este perfil no tiene sesión de Claude.ai (¿usa API key?)".to_string())?;
    let access_token = oauth
        .get("accessToken")
        .and_then(Value::as_str)
        .filter(|t| !t.is_empty())
        .ok_or_else(|| "Falta el token de acceso".to_string())?
        .to_string();
    let expires_at = oauth
        .get("expiresAt")
        .and_then(Value::as_i64)
        .and_then(DateTime::from_timestamp_millis);
    let str_field = |key: &str| {
        oauth
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    };
    Ok(Credentials {
        access_token,
        expires_at,
        plan: str_field("subscriptionType"),
        account_uuid: str_field("accountUuid"),
    })
}

/// Whether this config dir has a Claude.ai login. An expired token counts: Claude renews it.
pub(crate) fn is_signed_in(dir: &Path) -> bool {
    read_credentials(dir).is_ok()
}

/// Windows in the usage response: every object with a numeric `utilization`, 5 h first.
pub(crate) fn parse_usage(json: &Value) -> Vec<UsageWindow> {
    let Some(obj) = json.as_object() else {
        return Vec::new();
    };
    let mut windows: Vec<(u8, UsageWindow)> = obj
        .iter()
        .filter_map(|(key, val)| {
            let used = val.get("utilization")?.as_f64()?;
            let resets_at = val
                .get("resets_at")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let (rank, label, scope) = match key.as_str() {
                "five_hour" => (0, "5h".to_string(), WindowScope::Short),
                "seven_day" => (1, "7d".to_string(), WindowScope::Long),
                "seven_day_opus" => (2, "7d Opus".to_string(), WindowScope::Long),
                "seven_day_sonnet" => (3, "7d Sonnet".to_string(), WindowScope::Long),
                other if other.starts_with("seven_day") => (
                    4,
                    format!("7d {}", other.trim_start_matches("seven_day_").replace('_', " ")),
                    WindowScope::Long,
                ),
                other => (5, other.replace('_', " "), WindowScope::Other),
            };
            Some((
                rank,
                UsageWindow {
                    label,
                    scope,
                    used_percent: used,
                    resets_at,
                },
            ))
        })
        .collect();
    windows.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.label.cmp(&b.1.label)));
    windows.into_iter().map(|(_, w)| w).collect()
}

async fn fetch(http: &reqwest::Client, token: &str) -> Result<Vec<UsageWindow>, String> {
    let resp = http
        .get(USAGE_URL)
        .bearer_auth(token)
        .header("anthropic-beta", OAUTH_BETA)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Sin conexión con Anthropic: {e}"))?;
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("Sesión caducada: abre Claude con este perfil para renovarla".to_string());
    }
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("Anthropic limitó las consultas; se reintentará más tarde".to_string());
    }
    if !status.is_success() {
        return Err(format!("La API de uso respondió HTTP {}", status.as_u16()));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|_| "Respuesta de uso inesperada".to_string())?;
    let windows = parse_usage(&json);
    if windows.is_empty() {
        return Err("La respuesta no trae ventanas de uso".to_string());
    }
    Ok(windows)
}

pub(super) async fn collect(
    http: &reqwest::Client,
    home: &Path,
    last_good: &mut HashMap<String, (Vec<UsageWindow>, String)>,
    now: DateTime<Utc>,
) -> Vec<UsageAccount> {
    let mut seen_accounts: HashMap<String, usize> = HashMap::new();
    let mut pending: Vec<(UsageAccount, Option<String>)> = Vec::new();

    for (id, profile, dir) in config_dirs(home) {
        let mut account = UsageAccount::new(id, "claude", AgentKind::Claude, "Claude");
        account.profile = profile;
        account.aliases.extend(default_dir_alias(&account, home, &dir));
        match read_credentials(&dir) {
            Ok(creds) => {
                // Two dirs logged into the same account would show the same numbers twice.
                if let Some(uuid) = &creds.account_uuid {
                    if let Some(&first) = seen_accounts.get(uuid) {
                        pending[first].0.aliases.push(account.id);
                        continue;
                    }
                    seen_accounts.insert(uuid.clone(), pending.len());
                }
                account.account = creds.plan.clone();
                let expired = is_expired(&creds, now);
                account.expired_login = expired.then_some(ExpiredLogin {
                    dir,
                    account_uuid: creds.account_uuid,
                    tries_left: RENEWED_TRIES,
                });
                pending.push((account, (!expired).then_some(creds.access_token)));
            }
            Err(message) => {
                account.status = UsageStatus::Unavailable;
                account.message = Some(message);
                pending.push((account, None));
            }
        }
    }

    let results = futures_util::future::join_all(pending.iter().map(|(_, token)| async move {
        match token {
            Some(token) => Some(fetch(http, token).await),
            None => None,
        }
    }))
    .await;

    let mut out = Vec::with_capacity(pending.len());
    for ((mut account, _), result) in pending.into_iter().zip(results) {
        let result = result.unwrap_or_else(|| {
            Err(account.message.take().unwrap_or_else(|| {
                "Token caducado: abre Claude con este perfil para renovarlo".to_string()
            }))
        });
        settle(&mut account, result, last_good, now);
        out.push(account);
    }
    out
}

/// Writes the outcome of a measurement: a failure keeps the last good numbers, as stale.
fn settle(
    account: &mut UsageAccount,
    result: Result<Vec<UsageWindow>, String>,
    last_good: &mut HashMap<String, (Vec<UsageWindow>, String)>,
    now: DateTime<Utc>,
) {
    match result {
        Ok(windows) => {
            let stamp = now.to_rfc3339();
            last_good.insert(account.id.clone(), (windows.clone(), stamp.clone()));
            account.windows = windows;
            account.status = UsageStatus::Ok;
            account.message = None;
            account.updated_at = Some(stamp);
        }
        Err(message) => {
            if let Some((windows, stamp)) = last_good.get(&account.id) {
                let mut windows = windows.clone();
                decay_expired(&mut windows, now);
                account.windows = windows;
                account.updated_at = Some(stamp.clone());
                account.status = UsageStatus::Stale;
            } else if account.status != UsageStatus::Unavailable {
                account.status = UsageStatus::Error;
            }
            account.message = Some(message);
        }
    }
}

fn is_expired(creds: &Credentials, now: DateTime<Utc>) -> bool {
    creds.expires_at.is_some_and(|t| t <= now)
}

/// The new token of an account whose login had expired, once Claude has renewed it. Signing in to
/// another account is not a renewal: its name and duplicates are worked out in the next round.
fn renewed_token(account: &UsageAccount, now: DateTime<Utc>) -> Option<String> {
    let login = account.expired_login.as_ref()?;
    let creds = read_credentials(&login.dir).ok()?;
    let same_account = creds.account_uuid == login.account_uuid && creds.plan == account.account;
    (same_account && !is_expired(&creds, now)).then_some(creds.access_token)
}

/// Whether [`measure_renewed`] has something to measure.
pub(super) fn any_renewed(accounts: &[UsageAccount], now: DateTime<Utc>) -> bool {
    accounts.iter().any(|account| renewed_token(account, now).is_some())
}

/// Measures the accounts that had an expired token and now have a good one, and no other: the
/// rest wait for the next round. Returns whether any account changed.
pub(super) async fn measure_renewed(
    http: &reqwest::Client,
    accounts: &mut [UsageAccount],
    last_good: &mut HashMap<String, (Vec<UsageWindow>, String)>,
    now: DateTime<Utc>,
) -> bool {
    let renewed: Vec<(usize, String)> = accounts
        .iter()
        .enumerate()
        .filter_map(|(i, account)| Some((i, renewed_token(account, now)?)))
        .collect();
    let results = futures_util::future::join_all(
        renewed.iter().map(|(_, token)| fetch(http, token)),
    )
    .await;
    for ((i, _), result) in renewed.iter().zip(results) {
        settle_renewed(&mut accounts[*i], result, last_good, now);
    }
    !renewed.is_empty()
}

/// A failed request is tried again on the next call, up to [`RENEWED_TRIES`] in all.
fn settle_renewed(
    account: &mut UsageAccount,
    result: Result<Vec<UsageWindow>, String>,
    last_good: &mut HashMap<String, (Vec<UsageWindow>, String)>,
    now: DateTime<Utc>,
) {
    let failed = result.is_err();
    account.expired_login = account
        .expired_login
        .take()
        .filter(|login| failed && login.tries_left > 1)
        .map(|login| ExpiredLogin {
            tries_left: login.tries_left - 1,
            ..login
        });
    settle(account, result, last_good, now);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usage_windows_in_order() {
        let json: Value = serde_json::from_str(
            r#"{
                "seven_day": {"utilization": 41.0, "resets_at": "2026-12-10T00:00:00+00:00"},
                "five_hour": {"utilization": 12.5, "resets_at": "2026-12-04T18:00:00+00:00"},
                "seven_day_opus": {"utilization": 3.0, "resets_at": null},
                "seven_day_oauth_apps": null,
                "extra_usage": {"is_enabled": false}
            }"#,
        )
        .unwrap();
        let windows = parse_usage(&json);
        let labels: Vec<_> = windows.iter().map(|w| w.label.as_str()).collect();
        assert_eq!(labels, ["5h", "7d", "7d Opus"]);
        assert_eq!(windows[0].used_percent, 12.5);
        assert_eq!(windows[0].scope, WindowScope::Short);
        assert_eq!(windows[1].scope, WindowScope::Long);
        assert!(windows[2].resets_at.is_none());
    }

    #[test]
    fn reads_plan_and_token_from_credentials() {
        let dir = std::env::temp_dir().join(format!("velox-claude-cred-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(".credentials.json"),
            r#"{"claudeAiOauth":{"accessToken":"tok","expiresAt":4102444800000,"subscriptionType":"max","accountUuid":"u-1"}}"#,
        )
        .unwrap();
        let creds = read_credentials(&dir).unwrap();
        assert_eq!(creds.access_token, "tok");
        assert_eq!(creds.plan.as_deref(), Some("max"));
        assert_eq!(creds.account_uuid.as_deref(), Some("u-1"));
        assert!(creds.expires_at.unwrap() > Utc::now());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn an_expired_login_is_measured_once_claude_renews_it() {
        let home = std::env::temp_dir().join(format!("velox-claude-renew-{}", uuid::Uuid::new_v4()));
        let dir = home.join(".claude-a");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("settings.json"), "{}").unwrap();
        let sign_in = |uuid: &str, expires_at: i64| {
            let creds = serde_json::json!({ "claudeAiOauth": {
                "accessToken": "tok", "expiresAt": expires_at, "accountUuid": uuid } });
            std::fs::write(dir.join(".credentials.json"), creds.to_string()).unwrap();
        };
        let (http, now, mut last_good) = (reqwest::Client::new(), Utc::now(), HashMap::new());

        sign_in("u1", 1);
        let mut accounts = collect(&http, &home, &mut last_good, now).await;
        accounts.retain(|a| a.id == "claude:a");
        assert_eq!(accounts[0].status, UsageStatus::Unavailable);
        assert!(!measure_renewed(&http, &mut accounts, &mut last_good, now).await);
        assert!(accounts[0].expired_login.is_some(), "still waiting for Claude");

        sign_in("u2", 4102444800000);
        assert!(!any_renewed(&accounts, now), "another account signed in");

        sign_in("u1", 4102444800000);
        assert!(any_renewed(&accounts, now));
        assert_eq!(renewed_token(&accounts[0], now).as_deref(), Some("tok"));

        // A failure leaves it for the next call, a few times at most.
        for waiting in [true, true, false] {
            settle_renewed(&mut accounts[0], Err("offline".into()), &mut last_good, now);
            assert_eq!(renewed_token(&accounts[0], now).is_some(), waiting);
        }

        // Once measured, it waits for the next round like any other.
        accounts[0].expired_login = Some(ExpiredLogin {
            dir: dir.clone(),
            account_uuid: Some("u1".into()),
            tries_left: RENEWED_TRIES,
        });
        settle_renewed(&mut accounts[0], Ok(Vec::new()), &mut last_good, now);
        assert_eq!(accounts[0].status, UsageStatus::Ok);
        assert_eq!(renewed_token(&accounts[0], now), None);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn a_failed_measurement_keeps_the_last_numbers() {
        let now = Utc::now();
        let mut last_good = HashMap::new();
        let mut account = UsageAccount::new("claude:a".into(), "claude", AgentKind::Claude, "Claude");
        settle(&mut account, Err("expired".into()), &mut last_good, now);
        assert_eq!(account.status, UsageStatus::Unavailable);

        let window = UsageWindow {
            label: "5h".into(),
            scope: WindowScope::Short,
            used_percent: 42.0,
            resets_at: None,
        };
        settle(&mut account, Ok(vec![window]), &mut last_good, now);
        assert_eq!(account.status, UsageStatus::Ok);
        assert_eq!(account.message, None);

        settle(&mut account, Err("429".into()), &mut last_good, now);
        assert_eq!(account.status, UsageStatus::Stale);
        assert_eq!(account.windows[0].used_percent, 42.0);
    }

    #[tokio::test]
    async fn profiles_signed_in_to_one_account_share_a_meter() {
        let home = std::env::temp_dir().join(format!("velox-claude-usage-{}", uuid::Uuid::new_v4()));
        for (name, uuid) in [("a", "u1"), ("b", "u1"), ("c", "u2")] {
            let dir = home.join(format!(".claude-{name}"));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("settings.json"), "{}").unwrap();
            // Expired, so nothing is requested.
            let creds = serde_json::json!({ "claudeAiOauth": {
                "accessToken": "x", "expiresAt": 1, "accountUuid": uuid } });
            std::fs::write(dir.join(".credentials.json"), creds.to_string()).unwrap();
        }
        let http = reqwest::Client::new();
        let accounts = collect(&http, &home, &mut HashMap::new(), Utc::now()).await;
        let find = |id: &str| accounts.iter().find(|a| a.id == id);
        assert_eq!(find("claude:a").unwrap().aliases, ["claude:b"]);
        assert!(find("claude:b").is_none());
        assert!(find("claude:c").unwrap().aliases.is_empty());

        let default = UsageAccount::new("claude:default".into(), "claude", AgentKind::Claude, "Claude");
        let alias = |dir: &str| default_dir_alias(&default, &home, &home.join(dir));
        assert_eq!(alias(".claude-a").as_deref(), Some("claude:a"));
        assert_eq!(alias(".claude"), None);
        let _ = std::fs::remove_dir_all(&home);
    }
}
