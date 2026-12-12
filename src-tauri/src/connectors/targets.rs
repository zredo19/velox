//! Agent configs a connector can be registered in, and how each format holds an HTTP MCP entry.
//!
//! | Target                | File                                              | Entry |
//! |-----------------------|---------------------------------------------------|-------|
//! | Claude Code (default) | `~/.claude.json`                                  | `mcpServers.<id> = {"type":"http","url":…}` |
//! | Claude Code profile   | `~/.claude-<p>/.claude.json`                      | same |
//! | Antigravity           | `~/.gemini/config/mcp_config.json`, `~/.gemini/antigravity-cli/[profiles/*/]mcp_config.json` | `mcpServers.<id> = {"serverUrl":…}` |
//! | Codex                 | `~/.codex/config.toml`                            | `[mcp_servers.<id>] url = …` |
//! | OpenCode              | `~/.config/opencode/opencode.json`                | `mcp.servers.<id> = {"type":"remote","url":…,"oauth":false}` (v1 files: `mcp.<id>`) |
//!
//! Velox never overwrites an entry it did not write: if the key is taken by something else,
//! that target fails with a clear message and the others go ahead.

use crate::domain::agent::claude_profile_names;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::mcp::share::{backup_file, read_json_with_newline, write_json_atomic};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TargetKind {
    Claude,
    Antigravity,
    Codex,
    OpenCode,
}

/// A place connectors can be registered in, as the UI lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorTarget {
    /// `claude`, `claude:<profile>`, `antigravity`, `codex`, `opencode`.
    pub id: String,
    pub kind: TargetKind,
    /// Claude profile name, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    pub paths: Vec<String>,
}

/// File format of one written entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryFormat {
    /// `mcpServers.<key>` in a JSON file (Claude, Antigravity).
    McpServersJson,
    /// `mcp.servers.<key>` (OpenCode config v2).
    OpenCodeV2,
    /// `mcp.<key>` (OpenCode config v1).
    OpenCodeV1,
    /// `[mcp_servers.<key>]` in TOML (Codex).
    CodexToml,
}

/// Agent configs found under `home`, in display order.
pub fn detect_targets(home: &Path) -> Vec<ConnectorTarget> {
    let mut targets = Vec::new();
    let path_str = |p: PathBuf| p.to_string_lossy().into_owned();

    if home.join(".claude.json").is_file() || home.join(".claude").is_dir() {
        targets.push(ConnectorTarget {
            id: "claude".to_string(),
            kind: TargetKind::Claude,
            profile: None,
            paths: vec![path_str(home.join(".claude.json"))],
        });
    }
    for profile in claude_profile_names(home) {
        targets.push(ConnectorTarget {
            id: format!("claude:{profile}"),
            kind: TargetKind::Claude,
            paths: vec![path_str(
                home.join(format!(".claude-{profile}")).join(".claude.json"),
            )],
            profile: Some(profile),
        });
    }

    let agy = antigravity_files(home);
    if !agy.is_empty() {
        targets.push(ConnectorTarget {
            id: "antigravity".to_string(),
            kind: TargetKind::Antigravity,
            profile: None,
            paths: agy.into_iter().map(path_str).collect(),
        });
    }

    if home.join(".codex").is_dir() {
        targets.push(ConnectorTarget {
            id: "codex".to_string(),
            kind: TargetKind::Codex,
            profile: None,
            paths: vec![path_str(home.join(".codex").join("config.toml"))],
        });
    }

    let opencode_dir = home.join(".config").join("opencode");
    if opencode_dir.is_dir() {
        let json = opencode_dir.join("opencode.json");
        let jsonc = opencode_dir.join("opencode.jsonc");
        let file = if !json.is_file() && jsonc.is_file() {
            jsonc
        } else {
            json
        };
        targets.push(ConnectorTarget {
            id: "opencode".to_string(),
            kind: TargetKind::OpenCode,
            profile: None,
            paths: vec![path_str(file)],
        });
    }
    targets
}

/// Same files `register_agy_mcps` keeps `velox-team` in.
fn antigravity_files(home: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let v2 = home.join(".gemini").join("config");
    if v2.is_dir() {
        files.push(v2.join("mcp_config.json"));
    }
    let base = home.join(".gemini").join("antigravity-cli");
    if base.is_dir() {
        files.push(base.join("mcp_config.json"));
    }
    if let Ok(entries) = std::fs::read_dir(base.join("profiles")) {
        let mut profiles: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path().join("mcp_config.json"))
            .filter(|p| p.is_file())
            .collect();
        profiles.sort();
        files.extend(profiles);
    }
    files
}

/// What Velox writes for `url` in a file of `kind` (`format` decided by `entry_format`).
pub fn desired_entry(kind: TargetKind, format: EntryFormat, url: &str) -> Value {
    match (kind, format) {
        (TargetKind::Antigravity, _) => json!({ "serverUrl": url }),
        (_, EntryFormat::OpenCodeV2) => json!({ "type": "remote", "url": url, "oauth": false }),
        (_, EntryFormat::OpenCodeV1) => json!({ "type": "remote", "url": url, "enabled": true }),
        (_, EntryFormat::CodexToml) => json!({ "url": url }),
        _ => json!({ "type": "http", "url": url }),
    }
}

/// Which shape to write in `path` for a target of `kind`.
pub fn entry_format(kind: TargetKind, path: &Path) -> VeloxResult<EntryFormat> {
    Ok(match kind {
        TargetKind::Claude | TargetKind::Antigravity => EntryFormat::McpServersJson,
        TargetKind::Codex => EntryFormat::CodexToml,
        TargetKind::OpenCode => {
            // v1 put servers right under `mcp`; v2 nests them in `mcp.servers`. Follow the file.
            let root = if path.is_file() {
                read_json_with_newline(path)
                    .map_err(|e| jsonc_hint(path, e))?
                    .0
            } else {
                Value::Null
            };
            match root.get("mcp").and_then(Value::as_object) {
                Some(mcp) if !mcp.is_empty() && !mcp.contains_key("servers") => {
                    EntryFormat::OpenCodeV1
                }
                _ => EntryFormat::OpenCodeV2,
            }
        }
    })
}

fn jsonc_hint(path: &Path, err: VeloxError) -> VeloxError {
    VeloxError::Config(format!(
        "{} could not be read as JSON (comments are not supported here; add the server by hand): {err}",
        path.display()
    ))
}

/// Outcome of one `ensure_entry`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnsureOutcome {
    /// Written now; holds the backup path taken first (None: the file did not exist).
    Written(Option<String>),
    /// Already exactly as wanted.
    AlreadyPresent,
}

/// Adds `key` = `entry` to `path`, unless another entry already uses `key`.
pub fn ensure_entry(
    path: &Path,
    format: EntryFormat,
    key: &str,
    entry: &Value,
) -> VeloxResult<EnsureOutcome> {
    match format {
        EntryFormat::CodexToml => ensure_toml(path, key, entry),
        _ => ensure_json(path, format, key, entry),
    }
}

/// Removes `key` from `path` if it is still exactly what Velox wrote. Returns false when the
/// entry is gone or was edited by someone else (then it is left alone).
pub fn remove_entry(
    path: &Path,
    format: EntryFormat,
    key: &str,
    written: &Value,
) -> VeloxResult<bool> {
    if !path.is_file() {
        return Ok(false);
    }
    match format {
        EntryFormat::CodexToml => remove_toml(path, key, written),
        _ => remove_json(path, format, key, written),
    }
}

/// Whether `path` holds `key` = `entry` right now.
pub fn has_entry(path: &Path, format: EntryFormat, key: &str, entry: &Value) -> bool {
    if !path.is_file() {
        return false;
    }
    match format {
        EntryFormat::CodexToml => read_toml(path)
            .ok()
            .and_then(|doc| toml_entry_url(&doc, key))
            .is_some_and(|url| Some(url.as_str()) == entry.get("url").and_then(Value::as_str)),
        _ => read_json_with_newline(path)
            .ok()
            .and_then(|(root, _)| servers_of(&root, format).and_then(|s| s.get(key)).cloned())
            .is_some_and(|v| &v == entry),
    }
}

/* ---- JSON -------------------------------------------------------------------------------- */

fn servers_of(root: &Value, format: EntryFormat) -> Option<&Map<String, Value>> {
    match format {
        EntryFormat::McpServersJson => root.get("mcpServers")?.as_object(),
        EntryFormat::OpenCodeV2 => root.get("mcp")?.get("servers")?.as_object(),
        EntryFormat::OpenCodeV1 => root.get("mcp")?.as_object(),
        EntryFormat::CodexToml => None,
    }
}

fn servers_of_mut(root: &mut Value, format: EntryFormat) -> VeloxResult<&mut Map<String, Value>> {
    let not_object = |what: &str| VeloxError::Config(format!("{what} is not a JSON object"));
    let root = root.as_object_mut().ok_or_else(|| not_object("config root"))?;
    let container = match format {
        EntryFormat::McpServersJson => root
            .entry("mcpServers")
            .or_insert_with(|| Value::Object(Map::new())),
        EntryFormat::OpenCodeV1 => root.entry("mcp").or_insert_with(|| Value::Object(Map::new())),
        EntryFormat::OpenCodeV2 => root
            .entry("mcp")
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .ok_or_else(|| not_object("mcp"))?
            .entry("servers")
            .or_insert_with(|| Value::Object(Map::new())),
        EntryFormat::CodexToml => unreachable!("TOML handled separately"),
    };
    container
        .as_object_mut()
        .ok_or_else(|| not_object("MCP server list"))
}

fn ensure_json(
    path: &Path,
    format: EntryFormat,
    key: &str,
    entry: &Value,
) -> VeloxResult<EnsureOutcome> {
    let existed = path.is_file();
    let (mut root, newline) = if existed {
        let raw = std::fs::read_to_string(path)?;
        if raw.trim().is_empty() {
            (json!({}), true)
        } else {
            read_json_with_newline(path).map_err(|e| jsonc_hint(path, e))?
        }
    } else {
        (json!({}), true)
    };
    let servers = servers_of_mut(&mut root, format)?;
    match servers.get(key) {
        Some(current) if current == entry => return Ok(EnsureOutcome::AlreadyPresent),
        Some(_) => {
            return Err(VeloxError::Config(format!(
                "{} already has an MCP server named '{key}'; Velox leaves it as it is",
                path.display()
            )))
        }
        None => {}
    }
    servers.insert(key.to_string(), entry.clone());
    let backup = if existed {
        Some(backup_file(path)?.to_string_lossy().into_owned())
    } else {
        None
    };
    write_json_atomic(path, &root, newline)?;
    Ok(EnsureOutcome::Written(backup))
}

fn remove_json(path: &Path, format: EntryFormat, key: &str, written: &Value) -> VeloxResult<bool> {
    let (mut root, newline) = read_json_with_newline(path).map_err(|e| jsonc_hint(path, e))?;
    if servers_of(&root, format).and_then(|s| s.get(key)) != Some(written) {
        return Ok(false);
    }
    backup_file(path)?;
    servers_of_mut(&mut root, format)?.shift_remove(key);
    write_json_atomic(path, &root, newline)?;
    Ok(true)
}

/* ---- TOML (Codex) ------------------------------------------------------------------------ */

fn read_toml(path: &Path) -> VeloxResult<toml_edit::DocumentMut> {
    let raw = if path.is_file() {
        std::fs::read_to_string(path)?
    } else {
        String::new()
    };
    raw.parse::<toml_edit::DocumentMut>().map_err(|e| {
        VeloxError::Config(format!("{} is not valid TOML: {e}", path.display()))
    })
}

fn toml_entry_url(doc: &toml_edit::DocumentMut, key: &str) -> Option<String> {
    doc.get("mcp_servers")?
        .get(key)?
        .get("url")?
        .as_str()
        .map(str::to_string)
}

fn ensure_toml(path: &Path, key: &str, entry: &Value) -> VeloxResult<EnsureOutcome> {
    let url = entry
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| VeloxError::Config("Codex entry without url".to_string()))?;
    let mut doc = read_toml(path)?;
    if let Some(existing) = doc.get("mcp_servers").and_then(|s| s.get(key)) {
        let only_our_url = existing
            .as_table_like()
            .is_some_and(|t| t.len() == 1 && toml_entry_url(&doc, key).as_deref() == Some(url));
        if only_our_url {
            return Ok(EnsureOutcome::AlreadyPresent);
        }
        return Err(VeloxError::Config(format!(
            "{} already has an MCP server named '{key}'; Velox leaves it as it is",
            path.display()
        )));
    }
    let servers = doc
        .entry("mcp_servers")
        .or_insert_with(|| {
            let mut t = toml_edit::Table::new();
            t.set_implicit(true);
            toml_edit::Item::Table(t)
        })
        .as_table_mut()
        .ok_or_else(|| VeloxError::Config("mcp_servers is not a table".to_string()))?;
    let mut table = toml_edit::Table::new();
    table.insert("url", toml_edit::value(url));
    servers.insert(key, toml_edit::Item::Table(table));

    let backup = if path.is_file() {
        Some(backup_file(path)?.to_string_lossy().into_owned())
    } else {
        None
    };
    write_text_atomic(path, &doc.to_string())?;
    Ok(EnsureOutcome::Written(backup))
}

fn remove_toml(path: &Path, key: &str, written: &Value) -> VeloxResult<bool> {
    let mut doc = read_toml(path)?;
    let wanted = written.get("url").and_then(Value::as_str);
    let ours = doc
        .get("mcp_servers")
        .and_then(|s| s.get(key))
        .and_then(|t| t.as_table_like())
        .is_some_and(|t| t.len() == 1)
        && toml_entry_url(&doc, key).as_deref() == wanted;
    if !ours {
        return Ok(false);
    }
    backup_file(path)?;
    if let Some(servers) = doc.get_mut("mcp_servers").and_then(|s| s.as_table_like_mut()) {
        servers.remove(key);
    }
    write_text_atomic(path, &doc.to_string())?;
    Ok(true)
}

fn write_text_atomic(path: &Path, text: &str) -> VeloxResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_file_name(format!(
        "{}.velox-tmp-{}",
        path.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&tmp, text.as_bytes())?;
    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_home() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("velox-conn-targets-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn detects_every_agent_config_under_home() {
        let home = temp_home();
        std::fs::write(home.join(".claude.json"), "{}").unwrap();
        std::fs::create_dir_all(home.join(".claude-trabajo")).unwrap();
        std::fs::write(home.join(".claude-trabajo").join("settings.json"), "{}").unwrap();
        std::fs::create_dir_all(home.join(".gemini").join("config")).unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::create_dir_all(home.join(".config").join("opencode")).unwrap();

        let ids: Vec<String> = detect_targets(&home).into_iter().map(|t| t.id).collect();
        let _ = std::fs::remove_dir_all(&home);
        assert_eq!(ids, vec!["claude", "claude:trabajo", "antigravity", "codex", "opencode"]);
    }

    #[test]
    fn empty_home_has_no_targets() {
        let home = temp_home();
        assert!(detect_targets(&home).is_empty());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn json_entry_is_added_kept_in_place_and_removed_exactly() {
        let home = temp_home();
        let path = home.join(".claude.json");
        let original = "{\n  \"a\": 1,\n  \"mcpServers\": {\n    \"mine\": {\n      \"command\": \"x\"\n    }\n  },\n  \"z\": 2\n}\n";
        std::fs::write(&path, original).unwrap();
        let entry = desired_entry(TargetKind::Claude, EntryFormat::McpServersJson, "http://127.0.0.1:43111/mcp/github");

        let out = ensure_entry(&path, EntryFormat::McpServersJson, "github", &entry).unwrap();
        assert!(matches!(out, EnsureOutcome::Written(Some(_))));
        assert!(has_entry(&path, EntryFormat::McpServersJson, "github", &entry));
        assert_eq!(
            ensure_entry(&path, EntryFormat::McpServersJson, "github", &entry).unwrap(),
            EnsureOutcome::AlreadyPresent
        );
        // Someone else's entry with the same key is never overwritten.
        let other = json!({"type":"http","url":"http://elsewhere"});
        assert!(ensure_entry(&path, EntryFormat::McpServersJson, "mine", &other).is_err());

        assert!(remove_entry(&path, EntryFormat::McpServersJson, "github", &entry).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert!(!remove_entry(&path, EntryFormat::McpServersJson, "github", &entry).unwrap());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn edited_entry_is_not_removed() {
        let home = temp_home();
        let path = home.join("mcp_config.json");
        let entry = desired_entry(TargetKind::Antigravity, EntryFormat::McpServersJson, "http://u");
        assert_eq!(entry, json!({"serverUrl":"http://u"}));
        ensure_entry(&path, EntryFormat::McpServersJson, "notion", &entry).unwrap();
        std::fs::write(&path, r#"{"mcpServers":{"notion":{"serverUrl":"http://changed"}}}"#).unwrap();
        assert!(!remove_entry(&path, EntryFormat::McpServersJson, "notion", &entry).unwrap());
        assert!(std::fs::read_to_string(&path).unwrap().contains("changed"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn codex_toml_keeps_comments_and_other_servers() {
        let home = temp_home();
        let path = home.join("config.toml");
        let original = "# my codex config\nmodel = \"gpt-5\"\n\n[mcp_servers.docs]\ncommand = \"npx\"\nargs = [\"-y\", \"docs\"]\n";
        std::fs::write(&path, original).unwrap();
        let entry = desired_entry(TargetKind::Codex, EntryFormat::CodexToml, "http://127.0.0.1:43111/mcp/linear");

        ensure_entry(&path, EntryFormat::CodexToml, "linear", &entry).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("# my codex config\n"));
        assert!(text.contains("[mcp_servers.linear]\nurl = \"http://127.0.0.1:43111/mcp/linear\""));
        assert!(has_entry(&path, EntryFormat::CodexToml, "linear", &entry));
        assert!(ensure_entry(&path, EntryFormat::CodexToml, "docs", &entry).is_err());

        assert!(remove_entry(&path, EntryFormat::CodexToml, "linear", &entry).unwrap());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn codex_toml_is_created_when_missing() {
        let home = temp_home();
        let path = home.join(".codex").join("config.toml");
        let entry = json!({"url":"http://127.0.0.1:1/mcp/x"});
        assert_eq!(
            ensure_entry(&path, EntryFormat::CodexToml, "x", &entry).unwrap(),
            EnsureOutcome::Written(None)
        );
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "[mcp_servers.x]\nurl = \"http://127.0.0.1:1/mcp/x\"\n"
        );
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn opencode_follows_the_file_version() {
        let home = temp_home();
        let v1 = home.join("v1.json");
        std::fs::write(&v1, r#"{"mcp":{"old":{"type":"local","command":["x"]}}}"#).unwrap();
        let v2 = home.join("v2.json");
        std::fs::write(&v2, r#"{"$schema":"https://opencode.ai/config.json"}"#).unwrap();
        let missing = home.join("missing.json");
        let commented = home.join("c.json");
        std::fs::write(&commented, "{ // hi\n}").unwrap();

        assert_eq!(entry_format(TargetKind::OpenCode, &v1).unwrap(), EntryFormat::OpenCodeV1);
        assert_eq!(entry_format(TargetKind::OpenCode, &v2).unwrap(), EntryFormat::OpenCodeV2);
        assert_eq!(entry_format(TargetKind::OpenCode, &missing).unwrap(), EntryFormat::OpenCodeV2);
        assert!(entry_format(TargetKind::OpenCode, &commented).is_err());

        let entry = desired_entry(TargetKind::OpenCode, EntryFormat::OpenCodeV2, "http://u");
        ensure_entry(&v2, EntryFormat::OpenCodeV2, "sentry", &entry).unwrap();
        let root: Value = serde_json::from_str(&std::fs::read_to_string(&v2).unwrap()).unwrap();
        assert_eq!(root["mcp"]["servers"]["sentry"], json!({"type":"remote","url":"http://u","oauth":false}));
        assert!(remove_entry(&v2, EntryFormat::OpenCodeV2, "sentry", &entry).unwrap());
        let _ = std::fs::remove_dir_all(&home);
    }
}
