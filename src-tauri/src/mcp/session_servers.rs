//! Per-session lazy MCP servers.
//!
//! Claude Code starts every stdio server of its user config with each session and keeps it
//! running until the session ends, used or not. For the tabs it launches, Velox passes
//! `--mcp-config` with the same servers under the same names, pointing at the gateway. Each tab
//! gets its own instances (same folder and environment as before), started by the first call
//! that needs them and stopped when idle or when the tab sleeps or closes.
//!
//! The user's own config files are only read. Without a running gateway nothing is overridden
//! and Claude starts its servers itself, as usual.

use crate::mcp::backend::expand_env_refs;
use crate::mcp::config::McpBackendConfig;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

/// Longer than for shared backends: these may keep state between calls (a REPL, a browser).
pub(crate) const SESSION_IDLE_MS: u64 = 5 * 60_000;
/// For servers `backends.json` never puts to sleep (`idleMs: 0`): they hold state on purpose.
pub(crate) const STATEFUL_IDLE_MS: u64 = 30 * 60_000;
/// As good as none, like stdio servers have: a call ends when it answers or is cancelled.
const SESSION_TIMEOUT_MS: u64 = 6 * 60 * 60_000;

/// A stdio server of the user config that can run behind the gateway for one session.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SessionServer {
    pub name: String,
    pub config: McpBackendConfig,
    /// Entry fields that are about Claude, not the process (e.g. `alwaysLoad`).
    pub client_fields: Map<String, Value>,
}

fn normalized(path: &str) -> String {
    let path = path.replace('\\', "/").trim_end_matches('/').to_string();
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path
    }
}

fn contains_path(ancestor: &str, path: &str) -> bool {
    path == ancestor
        || path
            .strip_prefix(ancestor)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// Names the session must keep resolving by itself: `--mcp-config` outranks the project and
/// local scopes, and must not bring back a server the user disabled for this folder.
fn is_reserved(root: &Value, cwd: &Path, name: &str) -> bool {
    let here = normalized(&cwd.to_string_lossy());
    let in_projects = root
        .get("projects")
        .and_then(Value::as_object)
        .is_some_and(|projects| {
            projects.iter().any(|(folder, project)| {
                let local = project
                    .get("mcpServers")
                    .is_some_and(|servers| servers.get(name).is_some());
                let disabled = project
                    .get("disabledMcpServers")
                    .and_then(Value::as_array)
                    .is_some_and(|names| names.iter().any(|n| n.as_str() == Some(name)));
                local || (disabled && contains_path(&normalized(folder), &here))
            })
        });
    in_projects
        || cwd.ancestors().any(|dir| {
            std::fs::read_to_string(dir.join(".mcp.json"))
                .ok()
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .is_some_and(|file| {
                    file.get("mcpServers")
                        .is_some_and(|servers| servers.get(name).is_some())
                })
        })
}

/// The user-scope stdio servers of a Claude config (`.claude.json`) for a session in `cwd`.
/// `env` is what Velox adds to the session's environment: Claude's children inherit it.
pub(crate) fn session_servers(
    root: &Value,
    cwd: &Path,
    env: &HashMap<String, String>,
) -> Vec<SessionServer> {
    let Some(servers) = root.get("mcpServers").and_then(Value::as_object) else {
        return Vec::new();
    };
    servers
        .iter()
        .filter(|(name, _)| {
            !name.is_empty()
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        })
        .filter_map(|(name, entry)| session_server(name, entry, cwd, env))
        .filter(|server| !is_reserved(root, cwd, &server.name))
        .collect()
}

/// `None` for remote servers and for entries Velox cannot reproduce exactly.
fn session_server(
    name: &str,
    entry: &Value,
    cwd: &Path,
    env: &HashMap<String, String>,
) -> Option<SessionServer> {
    let lookup = |var: &str| env.get(var).cloned().or_else(|| std::env::var(var).ok());
    let mut fields = entry.as_object()?.clone();
    if fields.remove("type").is_some_and(|kind| kind != "stdio") {
        return None;
    }
    let command = expand_env_refs(fields.remove("command")?.as_str()?, &lookup);
    let args = match fields.remove("args") {
        None => Vec::new(),
        Some(args) => args
            .as_array()?
            .iter()
            .map(|arg| arg.as_str().map(|arg| expand_env_refs(arg, &lookup)))
            .collect::<Option<_>>()?,
    };
    let mut process_env = env.clone();
    if let Some(own) = fields.remove("env") {
        for (key, value) in own.as_object()? {
            process_env.insert(key.clone(), expand_env_refs(value.as_str()?, &lookup));
        }
    }
    Some(SessionServer {
        name: name.to_string(),
        config: McpBackendConfig {
            command,
            args,
            cwd: Some(cwd.to_string_lossy().into_owned()),
            env: process_env,
            idle_ms: SESSION_IDLE_MS,
            timeout_ms: SESSION_TIMEOUT_MS,
        },
        client_fields: fields,
    })
}

/// Whether `backends.json` keeps this same server awake on purpose.
pub(crate) fn is_stateful<'a>(
    server: &SessionServer,
    mut shared: impl Iterator<Item = (&'a str, &'a McpBackendConfig)>,
) -> bool {
    shared.any(|(name, cfg)| {
        cfg.idle_ms == 0
            && (name == server.name
                || (cfg.command == server.config.command && cfg.args == server.config.args))
    })
}

/// The `--mcp-config` document. It holds only gateway URLs, never commands or credentials.
pub(crate) fn launch_config(servers: &[SessionServer], port: u16, session_id: &str) -> Value {
    let entries: BTreeMap<&str, Value> = servers
        .iter()
        .map(|server| {
            let mut entry = server.client_fields.clone();
            entry.insert("type".to_string(), json!("http"));
            // Over HTTP Claude Code gives up after one minute unless the entry says otherwise;
            // over stdio, which this replaces, it waits for as long as the tool needs.
            entry
                .entry("timeout")
                .or_insert_with(|| json!(SESSION_TIMEOUT_MS));
            entry.insert(
                "url".to_string(),
                json!(format!(
                    "http://127.0.0.1:{port}/session/{session_id}/mcp/{}",
                    server.name
                )),
            );
            (server.name.as_str(), Value::Object(entry))
        })
        .collect();
    json!({ "mcpServers": entries })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env() -> HashMap<String, String> {
        HashMap::from([("VELOX_TEST_HOME".to_string(), "C:/me".to_string())])
    }

    #[test]
    fn stdio_servers_keep_their_command_env_and_run_in_the_session_folder() {
        let root = json!({ "mcpServers": {
            "engram": { "command": "engram.exe", "args": ["mcp", "${VELOX_TEST_HOME}/db"],
                "env": { "TOKEN": "s3cret" }, "alwaysLoad": true },
            "remote": { "type": "http", "url": "http://example.test" }
        }});
        let servers = session_servers(&root, Path::new("C:/work/app"), &env());
        assert_eq!(servers.len(), 1);
        let config = &servers[0].config;
        assert_eq!(config.command, "engram.exe");
        assert_eq!(config.args, ["mcp", "C:/me/db"]);
        assert_eq!(config.cwd.as_deref(), Some("C:/work/app"));
        assert_eq!(config.env["TOKEN"], "s3cret");
        assert_eq!(config.env["VELOX_TEST_HOME"], "C:/me");

        let doc = launch_config(&servers, 43111, "sid-1");
        assert_eq!(
            doc.pointer("/mcpServers/engram").expect("entry"),
            &json!({ "alwaysLoad": true, "type": "http", "timeout": SESSION_TIMEOUT_MS,
                "url": "http://127.0.0.1:43111/session/sid-1/mcp/engram" })
        );
        assert!(!doc.to_string().contains("s3cret"));
    }

    #[test]
    fn project_local_and_disabled_servers_are_left_to_claude() {
        let dir = std::env::temp_dir().join(format!("velox-mcp-scope-{}", uuid::Uuid::new_v4()));
        let cwd = dir.join("nested");
        std::fs::create_dir_all(&cwd).expect("temp dir");
        std::fs::write(
            dir.join(".mcp.json"),
            json!({ "mcpServers": { "from-project": { "command": "x" } } }).to_string(),
        )
        .expect("write");
        let mut projects = Map::new();
        projects.insert(
            dir.to_string_lossy().replace('\\', "/"),
            json!({ "mcpServers": { "from-local": { "command": "x" } },
                "disabledMcpServers": ["off-here"] }),
        );
        projects.insert(
            "C:/other".to_string(),
            json!({ "disabledMcpServers": ["off-there"] }),
        );
        let server = json!({ "command": "a" });
        let root = json!({ "projects": projects, "mcpServers": {
            "from-project": server, "from-local": server, "off-here": server,
            "off-there": server, "plain": server
        }});
        let mut found: Vec<String> = session_servers(&root, &cwd, &env())
            .into_iter()
            .map(|s| s.name)
            .collect();
        found.sort();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(found, ["off-there", "plain"]);
    }

    #[test]
    fn servers_kept_awake_in_backends_json_count_as_stateful() {
        let root = json!({ "mcpServers": { "hands": { "command": "py", "args": ["-m", "h"] } } });
        let server = session_servers(&root, Path::new("C:/w"), &env()).remove(0);
        let mut shared = server.config.clone();
        shared.idle_ms = 0;
        assert!(is_stateful(&server, [("other-name", &shared)].into_iter()));
        shared.idle_ms = 120_000;
        assert!(!is_stateful(&server, [("hands", &shared)].into_iter()));
    }
}
