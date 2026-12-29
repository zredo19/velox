#[cfg(not(test))]
use crate::domain::agent::claude_profile_names;
use crate::domain::config::velox_config_dir;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

const HOOK_SCRIPT_BODY: &str = include_str!("session_link_hook.ps1");

#[cfg(windows)]
const AGY_HOOK_CMD_BODY: &str = "@echo off\r\nif \"%VELOX_SESSION_ID%\"==\"\" (\r\n    echo {}\r\n    exit /b 0\r\n)\r\npowershell -NoProfile -ExecutionPolicy Bypass -File \"%~dp0velox-session-link.ps1\" agy\r\n";

#[cfg(not(windows))]
const AGY_HOOK_SH_BODY: &str = "#!/bin/sh\nif [ -z \"$VELOX_SESSION_ID\" ]; then\n    printf '{}\\n'\n    exit 0\nfi\nexec pwsh -NoProfile -File \"$(dirname \"$0\")/velox-session-link.ps1\" agy\n";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLinkRecord {
    pub velox_session_id: String,
    pub agent: String,
    pub agent_session_id: String,
    #[serde(default)]
    pub transcript_path: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub updated_at_ms: i64,
}

/// Restrict `velox_session_id` to safe filename characters so link files cannot escape `agent-links/`.
pub fn sanitize_session_id(id: &str) -> Option<String> {
    let clean: String = id
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

pub fn agent_links_dir() -> PathBuf {
    velox_config_dir().join("agent-links")
}

pub fn agent_link_path_in(links_dir: &Path, velox_session_id: &str) -> Option<PathBuf> {
    let safe = sanitize_session_id(velox_session_id)?;
    Some(links_dir.join(format!("{safe}.json")))
}

pub fn hooks_dir() -> PathBuf {
    velox_config_dir().join("hooks")
}

pub fn claude_settings_path() -> PathBuf {
    hooks_dir().join("claude-settings.json")
}

pub fn hook_script_path() -> PathBuf {
    hooks_dir().join("session-link.ps1")
}

fn write_if_changed(path: &Path, content: &str) -> std::io::Result<()> {
    if let Ok(existing) = std::fs::read_to_string(path) {
        if existing == content {
            return Ok(());
        }
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, content)
}

/// Command string used by Claude Code's `SessionStart` hook to invoke Velox's session-link script.
pub fn claude_hook_command(script_path: &Path) -> String {
    format!(
        "powershell -NoProfile -ExecutionPolicy Bypass -File \"{}\" claude",
        script_path.display()
    )
}

/// Build the Claude Code `--settings` JSON payload that registers Velox's hooks: `SessionStart`
/// (unless the profile already has it) and, when the gateway is up, the orchestration events as
/// HTTP hooks so no process starts on every prompt. Claude Code merges `--settings` hooks with the
/// user's own `settings.json` hooks.
pub fn build_claude_settings_json(
    script_path: &Path,
    with_session_start: bool,
    gateway_url: Option<&str>,
) -> String {
    let cmd = claude_hook_command(script_path);
    let mut events = Map::new();
    if with_session_start {
        events.insert(
            "SessionStart".to_string(),
            json!([{
                "matcher": "*",
                "hooks": [{ "type": "command", "command": cmd, "timeout": 15 }]
            }]),
        );
    }
    if let Some(url) = gateway_url {
        // `PostToolUse` lets a long turn hear that its account is running out; `StopFailure` is how a
        // turn ends when it did run out.
        for event in ["UserPromptSubmit", "PostToolUse", "Stop", "StopFailure"] {
            events.insert(
                event.to_string(),
                json!([{ "hooks": [{
                    "type": "http",
                    "url": format!("{}/hooks/claude", url.trim_end_matches('/')),
                    "headers": { "X-Velox-Session": "$VELOX_SESSION_ID" },
                    "allowedEnvVars": ["VELOX_SESSION_ID"],
                    "timeout": 5
                }] }]),
            );
        }
    }
    let doc = json!({ "hooks": events });
    serde_json::to_string_pretty(&doc).unwrap_or_default()
}

/// Writes the `--settings` file for a Claude tab launched by Velox, or returns `None` when there is
/// nothing to add.
pub fn write_claude_launch_settings(
    with_session_start: bool,
    gateway_url: Option<&str>,
) -> Option<PathBuf> {
    if !with_session_start && gateway_url.is_none() {
        return None;
    }
    let path = hooks_dir().join(if with_session_start {
        "claude-launch-full.json"
    } else {
        "claude-launch.json"
    });
    let json = build_claude_settings_json(&hook_script_path(), with_session_start, gateway_url);
    match write_if_changed(&path, &json) {
        Ok(()) => Some(path),
        Err(err) => {
            tracing::warn!(path = %path.display(), %err, "Failed to write Velox Claude launch settings");
            None
        }
    }
}

fn is_velox_claude_session_hook_cmd(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    lower.contains("session-link.ps1") && lower.contains("velox")
}

/// Idempotently register Velox's `SessionStart` hook in a Claude profile's `settings.json`
/// (`~/.claude/settings.json` or `~/.claude-<name>/settings.json`), preserving all user settings
/// and hooks (`herdr`, `caveman`, etc.). This ensures Claude sessions started manually inside a
/// Velox PowerShell tab also report their conversation ID, profile, and working directory.
pub fn upsert_claude_settings_hooks_json(
    settings_path: &Path,
    script_path: &Path,
) -> Result<(), String> {
    let mut root_map: Map<String, Value> = if settings_path.is_file() {
        let raw = std::fs::read_to_string(settings_path)
            .map_err(|e| format!("failed to read {}: {e}", settings_path.display()))?;
        if raw.trim().is_empty() {
            Map::new()
        } else {
            serde_json::from_str::<Map<String, Value>>(&raw).map_err(|e| {
                format!(
                    "refusing to overwrite malformed {}: {e}",
                    settings_path.display()
                )
            })?
        }
    } else {
        Map::new()
    };

    let desired_cmd = claude_hook_command(script_path);
    let hooks_val = root_map
        .entry("hooks".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    let hooks_obj = hooks_val
        .as_object_mut()
        .ok_or_else(|| format!("hooks is not an object in {}", settings_path.display()))?;
    let start_val = hooks_obj
        .entry("SessionStart".to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    let start_arr = start_val
        .as_array_mut()
        .ok_or_else(|| format!("hooks.SessionStart is not an array in {}", settings_path.display()))?;

    let mut found_velox = false;
    let mut changed = false;
    for entry in start_arr.iter_mut() {
        let Some(inner) = entry.get_mut("hooks").and_then(Value::as_array_mut) else {
            continue;
        };
        for h in inner.iter_mut() {
            let Some(cmd) = h.get("command").and_then(Value::as_str) else {
                continue;
            };
            if cmd == desired_cmd {
                found_velox = true;
            } else if is_velox_claude_session_hook_cmd(cmd) {
                found_velox = true;
                if let Some(obj) = h.as_object_mut() {
                    obj.insert("command".to_string(), Value::String(desired_cmd.clone()));
                    obj.insert("timeout".to_string(), json!(15));
                    changed = true;
                }
            }
        }
    }

    if !found_velox {
        start_arr.push(json!({
            "matcher": "*",
            "hooks": [
                {
                    "type": "command",
                    "command": desired_cmd,
                    "timeout": 15
                }
            ]
        }));
        changed = true;
    }

    if !changed {
        return Ok(());
    }

    let serialized = serde_json::to_string_pretty(&Value::Object(root_map))
        .map_err(|e| format!("failed to serialize {}: {e}", settings_path.display()))?;
    if let Some(parent) = settings_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create {}: {e}", parent.display()))?;
    }
    let tmp = PathBuf::from(format!("{}.tmp", settings_path.display()));
    std::fs::write(&tmp, serialized)
        .map_err(|e| format!("failed to write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, settings_path)
        .map_err(|e| format!("failed to replace {}: {e}", settings_path.display()))?;
    Ok(())
}

/// Whether `~/.claude/settings.json` (or `~/.claude-<profile>/settings.json`) already contains
/// Velox's `SessionStart` hook, avoiding redundant `--settings` injection on Velox-launched tabs.
pub fn claude_profile_has_velox_hook(profile: Option<&str>) -> bool {
    let Some(home) = dirs::home_dir() else {
        return false;
    };
    let dir = match profile {
        Some(p) => home.join(format!(".claude-{p}")),
        None => home.join(".claude"),
    };
    let settings_path = dir.join("settings.json");
    let Ok(raw) = std::fs::read_to_string(settings_path) else {
        return false;
    };
    let Ok(doc) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    let desired = claude_hook_command(&hook_script_path());
    doc.pointer("/hooks/SessionStart")
        .and_then(Value::as_array)
        .is_some_and(|entries| {
            entries.iter().any(|entry| {
                entry
                    .get("hooks")
                    .and_then(Value::as_array)
                    .is_some_and(|hooks| {
                        hooks
                            .iter()
                            .any(|h| h.get("command").and_then(Value::as_str) == Some(desired.as_str()))
                    })
            })
        })
}

/// Idempotently install Velox's `hooks/` wrapper beside `hooks.json` and add or update
/// the `"velox"` named `PreInvocation` hook inside `~/.gemini/config/hooks.json`,
/// preserving `"herdr"` and any other user hooks.
///
/// Using a quote-free relative wrapper path (`hooks\velox-session-link.cmd`) avoids
/// Go `os/exec` escaping embedded quotes into `-File '"..."'` on Windows and handles
/// spaces in `%USERPROFILE%`.
pub fn upsert_agy_hooks_json(hooks_path: &Path) -> Result<(), String> {
    let mut root_map: Map<String, Value> = if hooks_path.is_file() {
        let raw = std::fs::read_to_string(hooks_path)
            .map_err(|e| format!("failed to read {}: {e}", hooks_path.display()))?;
        if raw.trim().is_empty() {
            Map::new()
        } else {
            serde_json::from_str::<Map<String, Value>>(&raw).map_err(|e| {
                format!(
                    "refusing to overwrite malformed {}: {e}",
                    hooks_path.display()
                )
            })?
        }
    } else {
        Map::new()
    };

    let config_root = hooks_path
        .parent()
        .ok_or_else(|| format!("missing parent directory for {}", hooks_path.display()))?;
    let hooks_subdir = config_root.join("hooks");
    write_if_changed(&hooks_subdir.join("velox-session-link.ps1"), HOOK_SCRIPT_BODY)
        .map_err(|e| format!("failed to write AGY ps1 wrapper: {e}"))?;

    #[cfg(windows)]
    let cmd = {
        write_if_changed(&hooks_subdir.join("velox-session-link.cmd"), AGY_HOOK_CMD_BODY)
            .map_err(|e| format!("failed to write AGY cmd wrapper: {e}"))?;
        "hooks\\velox-session-link.cmd"
    };
    #[cfg(not(windows))]
    let cmd = {
        write_if_changed(&hooks_subdir.join("velox-session-link.sh"), AGY_HOOK_SH_BODY)
            .map_err(|e| format!("failed to write AGY sh wrapper: {e}"))?;
        "hooks/velox-session-link.sh"
    };

    let velox_entry = json!({
        "PreInvocation": [
            {
                "type": "command",
                "command": cmd,
                "timeout": 10
            }
        ],
        "Stop": [
            {
                "type": "command",
                "command": cmd,
                "timeout": 10
            }
        ]
    });

    if root_map.get("velox") == Some(&velox_entry) {
        return Ok(());
    }

    root_map.insert("velox".to_string(), velox_entry);
    let serialized = serde_json::to_string_pretty(&Value::Object(root_map))
        .map_err(|e| format!("failed to serialize {}: {e}", hooks_path.display()))?;
    std::fs::create_dir_all(config_root)
        .map_err(|e| format!("failed to create {}: {e}", config_root.display()))?;
    let tmp = PathBuf::from(format!("{}.tmp", hooks_path.display()));
    std::fs::write(&tmp, serialized)
        .map_err(|e| format!("failed to write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, hooks_path)
        .map_err(|e| format!("failed to replace {}: {e}", hooks_path.display()))?;
    Ok(())
}

/// Ensure the hook script, Claude `--settings` file, and (outside unit tests) AGY global hook
/// are written on disk. Returns the Claude settings path when available.
pub fn ensure_agent_hooks() -> Option<PathBuf> {
    let script = hook_script_path();
    if let Err(err) = write_if_changed(&script, HOOK_SCRIPT_BODY) {
        tracing::warn!(path = %script.display(), %err, "Failed to write Velox session link hook script");
    }

    let settings = claude_settings_path();
    let claude_json = build_claude_settings_json(&script, true, None);
    let claude_ready = match write_if_changed(&settings, &claude_json) {
        Ok(()) => true,
        Err(err) => {
            tracing::warn!(path = %settings.display(), %err, "Failed to write Velox Claude hook settings");
            settings.is_file()
        }
    };

    #[cfg(not(test))]
    {
        if let Some(home) = dirs::home_dir() {
            let agy_hooks = home.join(".gemini").join("config").join("hooks.json");
            if let Err(err) = upsert_agy_hooks_json(&agy_hooks) {
                tracing::warn!(path = %agy_hooks.display(), %err, "Failed to register AGY session hook");
            }

            let mut claude_dirs = Vec::new();
            let default_claude = home.join(".claude");
            if default_claude.is_dir() {
                claude_dirs.push(default_claude);
            }
            for profile in claude_profile_names(&home) {
                claude_dirs.push(home.join(format!(".claude-{profile}")));
            }
            for dir in claude_dirs {
                let path = dir.join("settings.json");
                if let Err(err) = upsert_claude_settings_hooks_json(&path, &script) {
                    tracing::warn!(path = %path.display(), %err, "Failed to register Claude session hook");
                }
            }
        }
    }

    claude_ready.then_some(settings)
}

pub fn read_agent_link_from(links_dir: &Path, velox_session_id: &str) -> Option<AgentLinkRecord> {
    let path = agent_link_path_in(links_dir, velox_session_id)?;
    let raw = std::fs::read_to_string(path).ok()?;
    let record: AgentLinkRecord = serde_json::from_str(&raw).ok()?;
    if record.agent_session_id.trim().is_empty() {
        return None;
    }
    Some(record)
}

pub fn remove_agent_link_from(links_dir: &Path, velox_session_id: &str) {
    if let Some(path) = agent_link_path_in(links_dir, velox_session_id) {
        let _ = std::fs::remove_file(path);
    }
}

pub fn remove_agent_link(velox_session_id: &str) {
    remove_agent_link_from(&agent_links_dir(), velox_session_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_session_id_prevents_path_traversal() {
        assert_eq!(
            sanitize_session_id("abc-123_XYZ"),
            Some("abc-123_XYZ".to_string())
        );
        assert_eq!(
            sanitize_session_id("../evil/path"),
            Some("evilpath".to_string())
        );
        assert_eq!(sanitize_session_id("..."), None);
    }

    #[test]
    fn claude_settings_add_http_events_only_with_a_gateway() {
        let script = Path::new("C:\\velox\\session-link.ps1");
        let events = |start: bool, url: Option<&str>| -> Value {
            serde_json::from_str::<Value>(&build_claude_settings_json(script, start, url)).unwrap()["hooks"]
                .clone()
        };
        let all = events(true, Some("http://127.0.0.1:43111/"));
        assert_eq!(all["SessionStart"][0]["hooks"][0]["type"], "command");
        for event in ["UserPromptSubmit", "PostToolUse", "Stop", "StopFailure"] {
            let hook = &all[event][0]["hooks"][0];
            assert_eq!(hook["url"], "http://127.0.0.1:43111/hooks/claude");
            assert_eq!(hook["allowedEnvVars"][0], "VELOX_SESSION_ID");
        }
        assert!(events(false, Some("http://x"))["SessionStart"].is_null());
        assert!(events(true, None)["Stop"].is_null());
    }

    #[test]
    fn upsert_agy_hooks_preserves_existing_named_hooks_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("velox-hooks-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let hooks_path = dir.join("hooks.json");

        let existing = json!({
            "herdr": {
                "PreInvocation": [
                    {
                        "type": "command",
                        "command": "powershell -File herdr.ps1",
                        "timeout": 10
                    }
                ]
            }
        });
        std::fs::write(
            &hooks_path,
            serde_json::to_string_pretty(&existing).unwrap(),
        )
        .expect("write existing hooks.json");

        upsert_agy_hooks_json(&hooks_path).expect("first upsert");
        let after_first = std::fs::read_to_string(&hooks_path).expect("read after first");
        let parsed: Value = serde_json::from_str(&after_first).expect("valid json");
        assert!(parsed.get("herdr").is_some(), "herdr hook must be preserved");
        let velox_cmd = parsed["velox"]["PreInvocation"][0]["command"]
            .as_str()
            .expect("velox command string");
        assert!(
            !velox_cmd.contains('"'),
            "AGY command must be quote-free for Go cmd /c: {velox_cmd}"
        );
        assert!(dir.join("hooks").join("velox-session-link.ps1").is_file());
        #[cfg(windows)]
        assert!(dir.join("hooks").join("velox-session-link.cmd").is_file());

        // Second upsert is a no-op
        upsert_agy_hooks_json(&hooks_path).expect("second upsert");
        let after_second = std::fs::read_to_string(&hooks_path).expect("read after second");
        assert_eq!(after_first, after_second);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upsert_agy_hooks_refuses_to_overwrite_malformed_json() {
        let dir = std::env::temp_dir().join(format!("velox-hooks-bad-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let hooks_path = dir.join("hooks.json");
        std::fs::write(&hooks_path, "{broken json").expect("write malformed");

        let res = upsert_agy_hooks_json(&hooks_path);
        assert!(res.is_err());
        assert_eq!(
            std::fs::read_to_string(&hooks_path).unwrap(),
            "{broken json"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_and_remove_agent_link_round_trip() {
        let dir = std::env::temp_dir().join(format!("velox-link-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let link = AgentLinkRecord {
            velox_session_id: "tab-1".to_string(),
            agent: "claude".to_string(),
            agent_session_id: "11111111-2222-3333-4444-555555555555".to_string(),
            transcript_path: Some("C:\\tmp\\t.jsonl".to_string()),
            cwd: Some("D:\\Workspace".to_string()),
            profile: Some("personal".to_string()),
            source: Some("clear".to_string()),
            updated_at_ms: 123456,
        };
        let path = agent_link_path_in(&dir, "tab-1").unwrap();
        std::fs::write(&path, serde_json::to_string(&link).unwrap()).unwrap();

        let read_back = read_agent_link_from(&dir, "tab-1").expect("link should load");
        assert_eq!(read_back, link);

        remove_agent_link_from(&dir, "tab-1");
        assert!(read_agent_link_from(&dir, "tab-1").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upsert_claude_settings_preserves_existing_hooks_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("velox-claude-hooks-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let settings_path = dir.join("settings.json");
        let script = PathBuf::from(r"C:\velox\hooks\session-link.ps1");

        let existing = json!({
            "model": "opus",
            "hooks": {
                "SessionStart": [
                    {
                        "matcher": "*",
                        "hooks": [
                            {
                                "type": "command",
                                "command": "powershell -File herdr.ps1 session",
                                "timeout": 10
                            }
                        ]
                    }
                ]
            }
        });
        std::fs::write(
            &settings_path,
            serde_json::to_string_pretty(&existing).unwrap(),
        )
        .unwrap();

        upsert_claude_settings_hooks_json(&settings_path, &script).expect("first upsert");
        let after_first = std::fs::read_to_string(&settings_path).unwrap();
        let parsed: Value = serde_json::from_str(&after_first).unwrap();
        assert_eq!(parsed["model"], "opus");
        let starts = parsed["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(starts.len(), 2, "must keep herdr and add velox");
        assert_eq!(
            starts[1]["hooks"][0]["command"].as_str(),
            Some(claude_hook_command(&script).as_str())
        );

        // Second upsert is a no-op
        upsert_claude_settings_hooks_json(&settings_path, &script).expect("second upsert");
        assert_eq!(after_first, std::fs::read_to_string(&settings_path).unwrap());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
