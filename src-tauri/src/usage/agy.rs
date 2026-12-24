//! Antigravity: `agy usage --json` reports the quota of the account the CLI is logged into
//! (per model group: a 5-hour and a weekly bucket with `remaining_fraction`).
//!
//! AGY profiles share one OS credential that Velox swaps before each launch: with several
//! profiles each one is measured in turn under the same lock tabs use to swap it. Isolated
//! accounts (`~/.gemini/antigravity-cli-<name>`) keep their own sign-in and are measured directly.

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

/// Windows from the stdout of `agy usage --json`.
fn windows_from_output(stdout: &str) -> Result<Vec<UsageWindow>, String> {
    let json: Value = stdout
        .lines()
        .rev()
        .find_map(|l| serde_json::from_str(l.trim()).ok())
        .ok_or_else(|| {
            "`agy usage` no devolvió JSON (¿agy desactualizado? corre `agy update`)".to_string()
        })?;
    if json.get("status").and_then(Value::as_str).is_some_and(|s| s != "SUCCESS") {
        return Err("`agy usage` falló: inicia sesión en Antigravity".to_string());
    }
    let windows = parse_usage(&json);
    if windows.is_empty() {
        return Err("`agy usage` no trae límites".to_string());
    }
    Ok(windows)
}

/// Run `agy usage --json` and wait for it (blocking), killing it after [`COMMAND_TIMEOUT`].
/// With `isolated`, measures that isolated account (its own app data dir and sign-in file).
fn run_usage_blocking(exe: &Path, isolated: Option<&str>) -> Result<Vec<UsageWindow>, String> {
    use std::io::Read;
    let mut cmd = std::process::Command::new(exe);
    if let Some(profile) = isolated {
        cmd.arg(crate::domain::agent::agy_isolated_app_data_arg(profile))
            .envs(crate::domain::agent::agy_isolated_env(profile));
    }
    cmd.args(["usage", "--json"])
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("No se pudo ejecutar agy: {e}"))?;
    let mut stdout = child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut out = String::new();
        if let Some(pipe) = stdout.as_mut() {
            let _ = pipe.read_to_string(&mut out);
        }
        out
    });
    let deadline = std::time::Instant::now() + COMMAND_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("`agy usage` tardó demasiado".to_string());
            }
        }
    }
    windows_from_output(&reader.join().unwrap_or_default())
}

fn profile_names(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(root.join("profiles"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("token.json").is_file())
        .filter_map(|e| e.file_name().to_str().map(ToOwned::to_owned))
        .filter(|n| super::is_profile_name(n))
        .collect();
    names.sort();
    names
}

/// E-mail stored in a profile's token, shown next to the meter.
fn profile_email(root: &Path, profile: &str) -> Option<String> {
    let raw = std::fs::read_to_string(root.join("profiles").join(profile).join("token.json")).ok()?;
    let json: Value = serde_json::from_str(&raw).ok()?;
    json.get("id_token_email")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn finish(account: &mut UsageAccount, result: Result<Vec<UsageWindow>, String>) {
    match result {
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
}

/// One meter per AGY profile. Profiles share one OS credential, so each is measured while
/// holding the same lease Velox uses to open tabs on it (the active profile goes first, and
/// it is active again at the end).
fn collect_profiles(root: &Path, exe: &Path, profiles: &[String]) -> Vec<UsageAccount> {
    let original = crate::session::detector::read_active_agy_profile();
    let mut order: Vec<&String> = profiles.iter().collect();
    order.sort_by_key(|p| Some(p.as_str()) != original.as_deref());

    let mut accounts = Vec::new();
    let mut last = original.clone();
    for profile in order {
        let mut account =
            UsageAccount::new(format!("agy:{profile}"), "agy", AgentKind::Agy, "Antigravity");
        account.profile = Some(profile.clone());
        account.account = profile_email(root, profile);
        let result = match crate::domain::agent::lease_agy_profile(profile) {
            Some(_lease) => {
                last = Some(profile.clone());
                run_usage_blocking(exe, None)
            }
            None => Err("No se pudo activar este perfil de agy".to_string()),
        };
        finish(&mut account, result);
        accounts.push(account);
    }
    if let Some(original) = original.filter(|o| last.as_ref() != Some(o)) {
        drop(crate::domain::agent::lease_agy_profile(&original));
    }
    // Keep the profiles in name order in the title bar.
    accounts.sort_by(|a, b| a.profile.cmp(&b.profile));
    accounts
}

pub(super) async fn collect(home: &Path) -> Vec<UsageAccount> {
    let root = home.join(".gemini").join("antigravity-cli");
    if !root.is_dir() {
        return Vec::new();
    }
    let Some(exe) = agy_executable() else {
        let mut account =
            UsageAccount::new("agy:default".to_string(), "agy", AgentKind::Agy, "Antigravity");
        account.message = Some("No se encontró agy.exe".to_string());
        return vec![account];
    };

    let profiles = profile_names(&root);
    // Isolated accounts (~/.gemini/antigravity-cli-<name>) need no swap: measure each directly.
    let isolated: Vec<(String, Option<String>)> =
        crate::domain::agent::agy_isolated_profile_names(home)
            .into_iter()
            .filter(|name| !profiles.contains(name))
            .map(|name| {
                let email = crate::domain::agent::agy_isolated_profile_email(home, &name);
                (name, email)
            })
            .collect();
    tauri::async_runtime::spawn_blocking(move || {
        let mut accounts = if profiles.is_empty() {
            let mut account =
                UsageAccount::new("agy:default".to_string(), "agy", AgentKind::Agy, "Antigravity");
            finish(&mut account, run_usage_blocking(&exe, None));
            vec![account]
        } else {
            collect_profiles(&root, &exe, &profiles)
        };
        for (name, email) in isolated {
            let mut account =
                UsageAccount::new(format!("agy:{name}"), "agy", AgentKind::Agy, "Antigravity");
            account.profile = Some(name.clone());
            account.account = email;
            finish(&mut account, run_usage_blocking(&exe, Some(&name)));
            accounts.push(account);
        }
        accounts
    })
    .await
    .unwrap_or_default()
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
