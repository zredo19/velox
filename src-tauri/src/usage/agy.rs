//! Antigravity: `agy usage --json` reports the quota of the account the CLI is logged into
//! (per model group: a 5-hour and a weekly bucket with `remaining_fraction`).
//!
//! AGY profiles share one OS credential that Velox swaps before each launch, so the command
//! always measures the account active right now; with several profiles there is one meter
//! for "the active account" instead of one per profile.

use super::{UsageAccount, UsageStatus, UsageWindow, WindowScope};
use crate::domain::agent::{find_executable, AgentKind};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;

const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);

/// "Gemini Models" -> "Gemini", "Claude and GPT models" -> "Claude/GPT".
fn group_label(name: &str) -> String {
    let trimmed = name.trim();
    let base = trimmed
        .strip_suffix(" Models")
        .or_else(|| trimmed.strip_suffix(" models"))
        .unwrap_or(trimmed);
    base.replace(" and ", "/")
}

/// Windows in `agy usage --json` output (used = 1 - remaining_fraction).
pub(crate) fn parse_usage(json: &Value) -> Vec<UsageWindow> {
    let groups = json
        .pointer("/command/data/groups")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut windows = Vec::new();
    for group in &groups {
        let group_name = group_label(group.get("name").and_then(Value::as_str).unwrap_or(""));
        let buckets = group.get("buckets").and_then(Value::as_array);
        for bucket in buckets.into_iter().flatten() {
            let Some(remaining) = bucket.get("remaining_fraction").and_then(Value::as_f64) else {
                continue;
            };
            let window = bucket.get("window").and_then(Value::as_str).unwrap_or("");
            let (short, scope) = match window {
                "5h" => ("5h", WindowScope::Short),
                "weekly" => ("7d", WindowScope::Long),
                other => (other, WindowScope::Other),
            };
            // An untouched bucket reports the Unix epoch as its reset time.
            let resets_at = bucket
                .get("reset_time")
                .and_then(Value::as_str)
                .filter(|s| !s.starts_with("1970-"))
                .map(ToOwned::to_owned);
            windows.push(UsageWindow {
                label: if group_name.is_empty() {
                    short.to_string()
                } else {
                    format!("{short} {group_name}")
                },
                scope,
                used_percent: ((1.0 - remaining) * 100.0).clamp(0.0, 100.0),
                resets_at,
            });
        }
    }
    // Short windows first, then weekly, keeping group order inside each.
    windows.sort_by_key(|w| match w.scope {
        WindowScope::Short => 0,
        WindowScope::Long => 1,
        WindowScope::Other => 2,
    });
    windows
}

fn agy_executable() -> Option<PathBuf> {
    let fallback = dirs::data_local_dir()
        .map(|d| d.join("agy").join("bin").join("agy.exe"))
        .into_iter()
        .collect::<Vec<_>>();
    find_executable(&["agy.exe", "agy.cmd", "agy"], &fallback)
}

async fn run_usage(exe: &Path) -> Result<Vec<UsageWindow>, String> {
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(["usage", "--json"])
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    let output = tokio::time::timeout(COMMAND_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "`agy usage` tardó demasiado".to_string())?
        .map_err(|e| format!("No se pudo ejecutar agy: {e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let json: Value = stdout
        .lines()
        .rev()
        .find_map(|l| serde_json::from_str(l.trim()).ok())
        .ok_or_else(|| "`agy usage` no devolvió JSON (¿sesión iniciada en agy?)".to_string())?;
    if json.get("status").and_then(Value::as_str).is_some_and(|s| s != "SUCCESS") {
        return Err("`agy usage` falló: inicia sesión en Antigravity".to_string());
    }
    let windows = parse_usage(&json);
    if windows.is_empty() {
        return Err("`agy usage` no trae límites".to_string());
    }
    Ok(windows)
}

fn has_profiles(root: &Path) -> bool {
    std::fs::read_dir(root.join("profiles"))
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| e.path().is_dir())
}

pub(super) async fn collect(home: &Path) -> Vec<UsageAccount> {
    let root = home.join(".gemini").join("antigravity-cli");
    if !root.is_dir() {
        return Vec::new();
    }
    let mut account = UsageAccount::new("agy:default".to_string(), "agy", AgentKind::Agy, "Antigravity");
    if has_profiles(&root) {
        account.profile = Some("cuenta activa".to_string());
    }

    let Some(exe) = agy_executable() else {
        account.message = Some("No se encontró agy.exe".to_string());
        return vec![account];
    };
    match run_usage(&exe).await {
        Ok(windows) => {
            account.windows = windows;
            account.status = UsageStatus::Ok;
            account.updated_at = Some(chrono::Utc::now().to_rfc3339());
        }
        Err(message) => {
            account.status = UsageStatus::Error;
            account.message = Some(message);
        }
    }
    vec![account]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_agy_usage_json() {
        let json: Value = serde_json::from_str(
            r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[
                {"name":"Gemini Models","buckets":[
                    {"id":"gemini-weekly","window":"weekly","remaining_fraction":0.68,"reset_time":"2026-12-08T14:58:35Z"},
                    {"id":"gemini-5h","window":"5h","remaining_fraction":0.9,"reset_time":"2026-12-04T17:24:18Z"}]},
                {"name":"Claude and GPT models","buckets":[
                    {"id":"3p-weekly","window":"weekly","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"},
                    {"id":"3p-5h","window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}"#,
        )
        .unwrap();
        let windows = parse_usage(&json);
        let labels: Vec<_> = windows.iter().map(|w| w.label.as_str()).collect();
        assert_eq!(labels, ["5h Gemini", "5h Claude/GPT", "7d Gemini", "7d Claude/GPT"]);
        assert!((windows[0].used_percent - 10.0).abs() < 1e-9);
        assert!((windows[2].used_percent - 32.0).abs() < 1e-9);
        assert_eq!(windows[2].scope, WindowScope::Long);
        assert!(windows[1].resets_at.is_none());
        assert_eq!(windows[0].resets_at.as_deref(), Some("2026-12-04T17:24:18Z"));
    }
}
