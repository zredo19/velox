//! Codex: the CLI writes its rate-limit snapshot (`rate_limits.primary/secondary.used_percent`)
//! into every `token_count` event of its session logs (`<CODEX_HOME>/sessions/**/rollout-*.jsonl`).
//! Velox reads the newest one, so nothing leaves the machine.

use super::{decay_expired, prefixed_dirs, window_label, UsageAccount, UsageStatus, UsageWindow, WindowScope};
use crate::domain::agent::AgentKind;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// How many recent session logs to search for a rate-limit snapshot.
const RECENT_LOGS: usize = 12;

fn is_codex_home(dir: &Path) -> bool {
    dir.join("sessions").is_dir() || dir.join("auth.json").is_file()
}

/// `(id, profile, CODEX_HOME)` of every Codex home: `$CODEX_HOME` or `~/.codex`, then `~/.codex-<name>`.
fn codex_homes(home: &Path) -> Vec<(String, Option<String>, PathBuf)> {
    let mut homes = Vec::new();
    let default_home = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| home.join(".codex"));
    if is_codex_home(&default_home) {
        homes.push(("codex:default".to_string(), None, default_home.clone()));
    }
    for profile in prefixed_dirs(home, ".codex-", is_codex_home) {
        let dir = home.join(format!(".codex-{profile}"));
        if dir != default_home {
            homes.push((format!("codex:{profile}"), Some(profile), dir));
        }
    }
    homes
}

/// Newest `*.jsonl` files under `sessions/` (date folders walked newest first).
fn recent_logs(sessions: &Path, limit: usize) -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: usize, limit: usize, out: &mut Vec<PathBuf>) {
        let mut files = Vec::new();
        let mut subdirs = Vec::new();
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                subdirs.push(path);
            } else if path.extension().is_some_and(|e| e == "jsonl") {
                files.push(path);
            }
        }
        files.sort_by(|a, b| b.cmp(a));
        out.extend(files);
        if depth == 0 {
            return;
        }
        subdirs.sort_by(|a, b| b.cmp(a));
        for sub in subdirs {
            if out.len() >= limit {
                return;
            }
            walk(&sub, depth - 1, limit, out);
        }
    }

    let mut out = Vec::new();
    walk(sessions, 4, limit, &mut out);
    let mtime = |p: &PathBuf| std::fs::metadata(p).and_then(|m| m.modified()).ok();
    out.sort_by_key(|p| std::cmp::Reverse(mtime(p)));
    out.truncate(limit);
    out
}

fn find_key<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Object(map) => map
            .get(key)
            .filter(|v| !v.is_null())
            .or_else(|| map.values().find_map(|v| find_key(v, key))),
        _ => None,
    }
}

fn parse_window(
    value: &Value,
    fallback_scope: WindowScope,
    measured_at: Option<DateTime<Utc>>,
) -> Option<UsageWindow> {
    let used = value.get("used_percent")?.as_f64()?;
    let minutes = value.get("window_minutes").and_then(Value::as_u64);
    let resets_at = match value.get("resets_at") {
        Some(Value::Number(n)) => n.as_i64().and_then(|s| DateTime::from_timestamp(s, 0)),
        Some(Value::String(s)) => DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc)),
        _ => None,
    }
    .or_else(|| {
        let secs = value.get("resets_in_seconds").and_then(Value::as_i64)?;
        Some(measured_at? + chrono::Duration::seconds(secs))
    });
    let scope = match minutes {
        Some(m) if m <= 24 * 60 => WindowScope::Short,
        Some(_) => WindowScope::Long,
        None => fallback_scope,
    };
    let label = minutes.map(window_label).unwrap_or_else(|| match fallback_scope {
        WindowScope::Short => "5h".to_string(),
        _ => "7d".to_string(),
    });
    Some(UsageWindow {
        label,
        scope,
        used_percent: used,
        resets_at: resets_at.map(|d| d.to_rfc3339()),
    })
}

/// Rate-limit windows in one session-log line, with the time they were measured.
pub(crate) fn parse_log_line(line: &str) -> Option<(Vec<UsageWindow>, Option<DateTime<Utc>>)> {
    if !line.contains("\"rate_limits\"") {
        return None;
    }
    let json: Value = serde_json::from_str(line).ok()?;
    let measured_at = json
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.with_timezone(&Utc));
    let limits = find_key(&json, "rate_limits")?;
    let windows: Vec<UsageWindow> = [("primary", WindowScope::Short), ("secondary", WindowScope::Long)]
        .into_iter()
        .filter_map(|(key, scope)| {
            limits
                .get(key)
                .filter(|v| !v.is_null())
                .and_then(|v| parse_window(v, scope, measured_at))
        })
        .collect();
    (!windows.is_empty()).then_some((windows, measured_at))
}

/// Latest rate-limit snapshot across the newest session logs.
fn latest_snapshot(codex_home: &Path) -> Option<(Vec<UsageWindow>, Option<DateTime<Utc>>)> {
    recent_logs(&codex_home.join("sessions"), RECENT_LOGS)
        .into_iter()
        .find_map(|log| {
            let text = std::fs::read_to_string(&log).ok()?;
            text.lines().rev().find_map(parse_log_line)
        })
}

/// E-mail in the ChatGPT login's id token, if any (decoded locally, never verified or sent).
fn account_email(codex_home: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(codex_home.join("auth.json")).ok()?;
    let json: Value = serde_json::from_str(&raw).ok()?;
    let id_token = json.get("tokens")?.get("id_token")?.as_str()?;
    let payload = id_token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let claims: Value = serde_json::from_slice(&bytes).ok()?;
    claims.get("email")?.as_str().map(ToOwned::to_owned)
}

pub(super) fn collect(home: &Path, now: DateTime<Utc>) -> Vec<UsageAccount> {
    codex_homes(home)
        .into_iter()
        .map(|(id, profile, dir)| {
            let mut account = UsageAccount::new(id, "codex", AgentKind::Codex, "Codex");
            account.profile = profile;
            account.account = account_email(&dir);
            match latest_snapshot(&dir) {
                Some((mut windows, measured_at)) => {
                    decay_expired(&mut windows, now);
                    account.windows = windows;
                    account.status = UsageStatus::Ok;
                    account.updated_at = measured_at.map(|d| d.to_rfc3339());
                    account.message = Some(
                        "Medido en tu último uso de Codex (se actualiza al usarlo)".to_string(),
                    );
                }
                None => {
                    account.message =
                        Some("Sin datos todavía: usa Codex una vez para registrar su uso".to_string());
                }
            }
            account
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_token_count_event() {
        let line = r#"{"timestamp":"2026-12-04T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":23.0,"window_minutes":300,"resets_in_seconds":3600},"secondary":{"used_percent":61.5,"window_minutes":10080,"resets_at":4102444800}}}}"#;
        let (windows, measured) = parse_log_line(line).unwrap();
        assert_eq!(measured.unwrap().to_rfc3339(), "2026-12-04T10:00:00+00:00");
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].label, "5h");
        assert_eq!(windows[0].scope, WindowScope::Short);
        assert_eq!(windows[0].resets_at.as_deref(), Some("2026-12-04T11:00:00+00:00"));
        assert_eq!(windows[1].label, "7d");
        assert_eq!(windows[1].used_percent, 61.5);
        assert!(parse_log_line(r#"{"type":"event_msg"}"#).is_none());
    }

    #[test]
    fn finds_latest_snapshot_in_session_logs() {
        let home = std::env::temp_dir().join(format!("velox-codex-{}", uuid::Uuid::new_v4()));
        let day = home.join("sessions").join("2026").join("12").join("04");
        std::fs::create_dir_all(&day).unwrap();
        std::fs::write(
            day.join("rollout-2026-12-04T09-00-00-a.jsonl"),
            concat!(
                r#"{"timestamp":"2026-12-04T09:00:00Z","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":10.0,"window_minutes":300}}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-04T09:05:00Z","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":14.0,"window_minutes":300}}}}"#,
                "\n",
                r#"{"timestamp":"2026-12-04T09:06:00Z","payload":{"type":"agent_message"}}"#,
                "\n"
            ),
        )
        .unwrap();
        let (windows, _) = latest_snapshot(&home).unwrap();
        assert_eq!(windows[0].used_percent, 14.0);
        let _ = std::fs::remove_dir_all(&home);
    }
}
