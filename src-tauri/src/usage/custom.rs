//! Custom meters: any PowerShell command whose stdout is JSON. Accepted shapes:
//!
//! - a bare number: `42`
//! - `{"percent": 42, "label": "Hoy", "resetsAt": "2026-12-05T00:00:00Z", "account": "pro"}`
//! - `{"used": 30, "limit": 120}` (percentage computed)
//! - `{"windows": [{"label": "5h", "percent": 12, "scope": "short"}, ...], "account": "..."}`

use super::{icon_from_name, UsageAccount, UsageStatus, UsageWindow, WindowScope};
use crate::domain::agent::find_shell_executable;
use crate::domain::config::CustomUsageSource;
use serde_json::Value;
use std::time::Duration;

const COMMAND_TIMEOUT: Duration = Duration::from_secs(20);

fn number(v: &Value, keys: &[&str]) -> Option<f64> {
    keys.iter().find_map(|k| match v.get(*k)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().trim_end_matches('%').parse().ok(),
        _ => None,
    })
}

fn text(v: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| {
        v.get(*k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    })
}

fn parse_window(v: &Value, default_label: &str) -> Option<UsageWindow> {
    let used = match v {
        Value::Number(n) => n.as_f64()?,
        _ => number(v, &["percent", "usedPercent", "used_percent", "utilization"]).or_else(|| {
            let used = number(v, &["used"])?;
            let limit = number(v, &["limit", "total"]).filter(|l| *l > 0.0)?;
            Some(used / limit * 100.0)
        })?,
    };
    if !used.is_finite() {
        return None;
    }
    let scope = match text(v, &["scope"]).as_deref() {
        Some("short") => WindowScope::Short,
        Some("long") => WindowScope::Long,
        _ => WindowScope::Other,
    };
    Some(UsageWindow {
        label: text(v, &["label", "name"]).unwrap_or_else(|| default_label.to_string()),
        scope,
        used_percent: used.clamp(0.0, 999.0),
        resets_at: text(v, &["resetsAt", "resets_at"]),
    })
}

/// Windows (and optional account name) in a custom command's output.
pub fn parse_custom_output(stdout: &str) -> Result<(Vec<UsageWindow>, Option<String>), String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return Err("El comando no imprimió nada".to_string());
    }
    // Whole output first, then the last line (commands often print noise before the JSON).
    let json: Value = serde_json::from_str(trimmed)
        .ok()
        .or_else(|| serde_json::from_str(trimmed.lines().last()?.trim()).ok())
        .ok_or_else(|| "La salida no es JSON (ej.: {\"percent\": 42})".to_string())?;

    let account = text(&json, &["account"]);
    let windows: Vec<UsageWindow> = match json.get("windows").and_then(Value::as_array) {
        Some(list) => list
            .iter()
            .enumerate()
            .filter_map(|(i, w)| parse_window(w, &format!("#{}", i + 1)))
            .collect(),
        None => parse_window(&json, "uso").into_iter().collect(),
    };
    if windows.is_empty() {
        return Err("El JSON no trae un porcentaje (campo \"percent\")".to_string());
    }
    Ok((windows, account))
}

/// Run `command` in PowerShell (no window) and return its stdout.
pub async fn run_command(command: &str) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new(find_shell_executable());
    cmd.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    let output = tokio::time::timeout(COMMAND_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "El comando tardó más de 20 s".to_string())?
        .map_err(|e| format!("No se pudo ejecutar el comando: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let first = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
        return Err(if first.is_empty() {
            format!("El comando terminó con código {:?}", output.status.code())
        } else {
            first.chars().take(200).collect()
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Run a command and parse its output (used by refreshes and the "Probar" button).
pub async fn evaluate(command: &str) -> Result<(Vec<UsageWindow>, Option<String>), String> {
    if command.trim().is_empty() {
        return Err("El comando está vacío".to_string());
    }
    parse_custom_output(&run_command(command).await?)
}

pub(super) async fn collect(sources: &[CustomUsageSource]) -> Vec<UsageAccount> {
    let enabled: Vec<&CustomUsageSource> = sources.iter().filter(|s| s.enabled).collect();
    let results =
        futures_util::future::join_all(enabled.iter().map(|s| evaluate(&s.command))).await;
    let now = chrono::Utc::now().to_rfc3339();

    enabled
        .into_iter()
        .zip(results)
        .map(|(source, result)| {
            let label = if source.label.trim().is_empty() { "Personalizado" } else { source.label.trim() };
            let mut account = UsageAccount::new(
                format!("custom:{}", source.id),
                "custom",
                icon_from_name(&source.icon),
                label,
            );
            match result {
                Ok((windows, name)) => {
                    account.windows = windows;
                    account.account = name;
                    account.status = UsageStatus::Ok;
                    account.updated_at = Some(now.clone());
                }
                Err(message) => {
                    account.status = UsageStatus::Error;
                    account.message = Some(message);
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
    fn parses_supported_shapes() {
        let (w, _) = parse_custom_output("42").unwrap();
        assert_eq!(w[0].used_percent, 42.0);

        let (w, acc) =
            parse_custom_output(r#"{"percent": "55%", "label": "Hoy", "account": "pro"}"#).unwrap();
        assert_eq!((w[0].used_percent, w[0].label.as_str()), (55.0, "Hoy"));
        assert_eq!(acc.as_deref(), Some("pro"));

        let (w, _) = parse_custom_output("cargando...\n{\"used\": 30, \"limit\": 120}").unwrap();
        assert_eq!(w[0].used_percent, 25.0);

        let (w, _) = parse_custom_output(
            r#"{"windows":[{"label":"5h","percent":12,"scope":"short"},{"percent":80,"scope":"long"}]}"#,
        )
        .unwrap();
        assert_eq!(w.len(), 2);
        assert_eq!(w[0].scope, WindowScope::Short);
        assert_eq!(w[1].label, "#2");

        assert!(parse_custom_output("").is_err());
        assert!(parse_custom_output("hola").is_err());
        assert!(parse_custom_output(r#"{"foo": 1}"#).is_err());
    }
}
