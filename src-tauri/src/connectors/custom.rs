//! Phase 2: user-defined connectors and importing the MCP servers already in Claude Code
//! configs. Both become `CatalogEntry`s in `connectors.json` (`custom`), then connect through
//! the same dialog and code path as the built-in ones.

use crate::connectors::catalog::{
    is_valid_id, builtin_catalog, CatalogEntry, ConnectorAuth, ConnectorField, ConnectorIcon,
    FieldKind, Localized,
};
use crate::connectors::manager::{
    load_registry, save_registry, ConnectorPaths, CONNECTORS_LOCK,
};
use crate::connectors::secrets::{secret_name, SecretStore};
use crate::domain::error::{VeloxError, VeloxResult};
use crate::mcp::share::{claude_config_files, read_json_with_newline, same_path};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomEnvVar {
    pub name: String,
    /// Secret: asked in the dialog and kept in the Credential Manager. Otherwise a plain field.
    pub secret: bool,
}

/// What the "custom connector" form sends: a local command, or a remote URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomConnectorDef {
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// Remote MCP server (bridged with `mcp-remote`, browser sign-in if it asks for one).
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: Vec<CustomEnvVar>,
}

const PALETTE: [&str; 6] = ["#6366f1", "#0ea5e9", "#14b8a6", "#f59e0b", "#ec4899", "#64748b"];

/// "My DB (prod)" → "my-db-prod".
pub fn slugify(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let trimmed: String = out.trim_matches('-').chars().take(36).collect();
    let trimmed = trimmed.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "custom".to_string()
    } else {
        trimmed
    }
}

fn unique_id(base: &str, taken: &[String]) -> String {
    (1..)
        .map(|n| if n == 1 { base.to_string() } else { format!("{base}-{n}") })
        .find(|id| !taken.contains(id))
        .expect("an unbounded range always yields a free id")
}

fn initials(name: &str) -> String {
    let letters: String = name
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .filter_map(|w| w.chars().next())
        .take(2)
        .collect();
    if letters.is_empty() {
        "?".to_string()
    } else {
        letters.to_uppercase()
    }
}

fn valid_env_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !name.starts_with(|c: char| c.is_ascii_digit())
}

/// Builds the catalog entry for `def` with id `id`. Pure (no I/O) so it is easy to test.
pub fn entry_from_def(id: &str, def: &CustomConnectorDef) -> VeloxResult<CatalogEntry> {
    let name = def.name.trim();
    if name.is_empty() || name.len() > 60 {
        return Err(VeloxError::InvalidInput("Give the connector a name (up to 60 characters)".to_string()));
    }
    let bad = |s: &str| s.contains(['\r', '\n', '\0']);
    if def.args.iter().any(|a| bad(a) || a.len() > 4096) || bad(&def.description) {
        return Err(VeloxError::InvalidInput("Arguments must be single lines".to_string()));
    }
    let mut seen = Vec::new();
    for var in &def.env {
        if !valid_env_name(&var.name) {
            return Err(VeloxError::InvalidInput(format!("Invalid environment variable name: {}", var.name)));
        }
        if seen.contains(&var.name) {
            return Err(VeloxError::InvalidInput(format!("Variable {} is listed twice", var.name)));
        }
        seen.push(var.name.clone());
    }

    let (command, args, auth) = match (def.url.as_deref().map(str::trim), def.command.as_deref().map(str::trim)) {
        (Some(url), _) if !url.is_empty() => {
            let ok = (url.starts_with("https://") || url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost"))
                && !url.contains(char::is_whitespace);
            if !ok {
                return Err(VeloxError::InvalidInput(
                    "The URL must start with https:// (or http://localhost)".to_string(),
                ));
            }
            ("npx".to_string(), vec!["-y".to_string(), "mcp-remote".to_string(), url.to_string()], ConnectorAuth::Oauth)
        }
        (_, Some(command)) if !command.is_empty() && !bad(command) => {
            let auth = if def.env.iter().any(|v| v.secret) { ConnectorAuth::Token } else { ConnectorAuth::None };
            (command.to_string(), def.args.clone(), auth)
        }
        _ => {
            return Err(VeloxError::InvalidInput("Give a command to run or a server URL".to_string()))
        }
    };

    let fields = def
        .env
        .iter()
        .map(|v| ConnectorField {
            key: v.name.clone(),
            label: Localized { en: v.name.clone(), es: v.name.clone() },
            kind: if v.secret { FieldKind::Secret } else { FieldKind::Text },
            required: v.secret,
            placeholder: None,
            help_url: None,
        })
        .collect();
    let env: BTreeMap<String, String> = def
        .env
        .iter()
        .map(|v| (v.name.clone(), format!("{{{}}}", v.name)))
        .collect();
    let description = if def.description.trim().is_empty() {
        def.url.clone().filter(|u| !u.trim().is_empty()).unwrap_or_else(|| command.clone())
    } else {
        def.description.trim().to_string()
    };
    let color = PALETTE[id.bytes().map(usize::from).sum::<usize>() % PALETTE.len()];
    Ok(CatalogEntry {
        id: id.to_string(),
        name: name.to_string(),
        category: "custom".to_string(),
        description: Localized { en: description.clone(), es: description },
        icon: ConnectorIcon { letter: initials(name), color: color.to_string() },
        docs_url: None,
        auth,
        command,
        args,
        env,
        fields,
    })
}

fn taken_ids(custom: &[CatalogEntry]) -> Vec<String> {
    builtin_catalog()
        .into_iter()
        .map(|e| e.id)
        .chain(custom.iter().map(|e| e.id.clone()))
        .collect()
}

/// Adds a custom connector; returns its id. It starts disconnected.
pub fn add_custom(paths: &ConnectorPaths, def: &CustomConnectorDef) -> VeloxResult<String> {
    let _lock = CONNECTORS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut registry = load_registry(&paths.registry_path)?;
    let id = unique_id(&slugify(&def.name), &taken_ids(&registry.custom));
    let entry = entry_from_def(&id, def)?;
    registry.custom.push(entry);
    save_registry(&paths.registry_path, &registry)?;
    Ok(id)
}

/// Removes a custom connector that is not connected.
pub fn remove_custom(paths: &ConnectorPaths, store: &dyn SecretStore, id: &str) -> VeloxResult<()> {
    let _lock = CONNECTORS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut registry = load_registry(&paths.registry_path)?;
    if registry.connectors.contains_key(id) {
        return Err(VeloxError::InvalidInput("Disconnect it before removing it".to_string()));
    }
    let Some(pos) = registry.custom.iter().position(|e| e.id == id) else {
        return Err(VeloxError::InvalidInput(format!("'{id}' is not a custom connector")));
    };
    let entry = registry.custom.remove(pos);
    for f in entry.fields.iter().filter(|f| f.is_secret()) {
        store.delete(&secret_name(&entry.id, &f.key))?;
    }
    save_registry(&paths.registry_path, &registry)
}

/* ---- Import from Claude Code -------------------------------------------------------------- */

/// An MCP server in a Claude Code config that can become a connector.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub name: String,
    pub config_path: String,
    pub profile: Option<String>,
    /// `npx -y …` or the URL; env values never included.
    pub summary: String,
    pub env_names: Vec<String>,
    /// A connector with this name (slug) already exists.
    pub already_imported: bool,
}

/// What an existing entry runs: stdio command, or an http/sse URL (gateway URLs are skipped).
enum Source {
    Stdio { command: String, args: Vec<String>, env: BTreeMap<String, String> },
    Remote { url: String },
}

fn source_of(entry: &Value, gateway_port: u16) -> Option<Source> {
    let obj = entry.as_object()?;
    let kind = obj.get("type").and_then(Value::as_str);
    if let Some(url) = obj.get("url").and_then(Value::as_str) {
        let ours = url.starts_with(&format!("http://127.0.0.1:{gateway_port}/mcp/"));
        if ours || !matches!(kind, Some("http") | Some("sse") | None) {
            return None;
        }
        return Some(Source::Remote { url: url.to_string() });
    }
    if !matches!(kind, None | Some("stdio")) {
        return None;
    }
    let command = obj.get("command")?.as_str()?.to_string();
    let args = obj
        .get("args")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).collect())
        .unwrap_or_default();
    let env = obj
        .get("env")
        .and_then(Value::as_object)
        .map(|o| {
            o.iter()
                .map(|(k, v)| (k.clone(), v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())))
                .collect()
        })
        .unwrap_or_default();
    Some(Source::Stdio { command, args, env })
}

/// User-scope MCP servers in every Claude Code config (default and profiles).
pub fn import_candidates(paths: &ConnectorPaths) -> VeloxResult<Vec<ImportCandidate>> {
    let registry = load_registry(&paths.registry_path)?;
    let custom_ids: Vec<&str> = registry.custom.iter().map(|e| e.id.as_str()).collect();
    let mut out = Vec::new();
    for (profile, path) in claude_config_files(&paths.home) {
        let Ok((root, _)) = read_json_with_newline(&path) else { continue };
        let Some(servers) = root.get("mcpServers").and_then(Value::as_object) else { continue };
        for (name, entry) in servers {
            if name == "velox-team" {
                continue;
            }
            let Some(source) = source_of(entry, paths.gateway_port) else { continue };
            let (summary, env_names) = match &source {
                Source::Remote { url } => (url.clone(), Vec::new()),
                Source::Stdio { command, args, env } => {
                    let program = command.rsplit(['\\', '/']).next().unwrap_or(command);
                    (
                        std::iter::once(program).chain(args.iter().map(String::as_str)).collect::<Vec<_>>().join(" "),
                        env.keys().cloned().collect(),
                    )
                }
            };
            out.push(ImportCandidate {
                name: name.clone(),
                config_path: path.to_string_lossy().into_owned(),
                profile: profile.clone(),
                summary,
                env_names,
                already_imported: custom_ids.contains(&slugify(name).as_str()),
            });
        }
    }
    Ok(out)
}

/// Turns `mcpServers[name]` of a Claude config into a custom connector. Env values that look
/// like references (`${VAR}`) stay as written; every other value is treated as a secret and
/// moved to the Credential Manager (the original entry is left untouched). Returns the id.
pub fn import_from_claude(
    paths: &ConnectorPaths,
    store: &dyn SecretStore,
    config_path: &Path,
    name: &str,
) -> VeloxResult<String> {
    let path = claude_config_files(&paths.home)
        .into_iter()
        .map(|(_, p)| p)
        .find(|p| same_path(p, config_path))
        .ok_or_else(|| VeloxError::InvalidInput(format!("{} is not a Claude Code config file", config_path.display())))?;
    let (root, _) = read_json_with_newline(&path)?;
    let entry = root
        .get("mcpServers")
        .and_then(|s| s.get(name))
        .ok_or_else(|| VeloxError::InvalidInput(format!("MCP server '{name}' not found")))?;
    let source = source_of(entry, paths.gateway_port)
        .ok_or_else(|| VeloxError::InvalidInput(format!("MCP server '{name}' cannot be imported")))?;

    let _lock = CONNECTORS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut registry = load_registry(&paths.registry_path)?;
    let id = unique_id(&slugify(name), &taken_ids(&registry.custom));
    let (mut catalog_entry, secrets) = match source {
        Source::Remote { url } => {
            let def = CustomConnectorDef {
                name: name.to_string(),
                description: String::new(),
                url: Some(url),
                command: None,
                args: Vec::new(),
                env: Vec::new(),
            };
            (entry_from_def(&id, &def)?, Vec::new())
        }
        Source::Stdio { command, args, env } => {
            let (literal, secret): (Vec<_>, Vec<_>) =
                env.into_iter().partition(|(_, v)| v.trim_start().starts_with("${"));
            let def = CustomConnectorDef {
                name: name.to_string(),
                description: String::new(),
                url: None,
                command: Some(command),
                args,
                env: secret
                    .iter()
                    .map(|(k, _)| CustomEnvVar { name: k.clone(), secret: true })
                    .collect(),
            };
            let mut e = entry_from_def(&id, &def)?;
            e.env.extend(literal);
            (e, secret)
        }
    };
    catalog_entry.description = Localized {
        en: format!("Imported from Claude Code · {}", catalog_entry.description.en),
        es: format!("Importado de Claude Code · {}", catalog_entry.description.es),
    };
    if !is_valid_id(&id) {
        return Err(VeloxError::InvalidInput(format!("Invalid connector id: {id}")));
    }
    for (key, value) in &secrets {
        store.set(&secret_name(&id, key), value)?;
    }
    registry.custom.push(catalog_entry);
    save_registry(&paths.registry_path, &registry)?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connectors::catalog::{backend_config, FieldValues};
    use crate::connectors::manager::{disable, enable, list, ConnectorRuntime};
    use crate::connectors::secrets::MemorySecretStore;
    use std::path::PathBuf;

    struct TempHome {
        dir: PathBuf,
        paths: ConnectorPaths,
    }

    impl Drop for TempHome {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn home(claude_json: &str) -> TempHome {
        let dir = std::env::temp_dir().join(format!("velox-custom-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join(".codex")).unwrap();
        std::fs::write(dir.join(".claude.json"), claude_json).unwrap();
        let paths = ConnectorPaths {
            home: dir.clone(),
            backends_path: dir.join("velox").join("mcp-backends.json"),
            registry_path: dir.join("velox").join("connectors.json"),
            gateway_port: 43111,
        };
        TempHome { dir, paths }
    }

    fn no_runtime(_: &str) -> Option<ConnectorRuntime> {
        None
    }

    #[test]
    fn slugs_and_initials() {
        assert_eq!(slugify("My DB (prod)"), "my-db-prod");
        assert_eq!(slugify("  ---  "), "custom");
        assert_eq!(slugify("GitHub"), "github");
        assert_eq!(initials("my db"), "MD");
        assert_eq!(unique_id("github", &["github".to_string()]), "github-2");
    }

    #[test]
    fn custom_command_connector_round_trip() {
        let h = home("{}");
        let store = MemorySecretStore::default();
        let def = CustomConnectorDef {
            name: "Mi API".to_string(),
            description: String::new(),
            url: None,
            command: Some("node".to_string()),
            args: vec!["server.js".to_string(), "--port".to_string(), "0".to_string()],
            env: vec![
                CustomEnvVar { name: "API_KEY".to_string(), secret: true },
                CustomEnvVar { name: "REGION".to_string(), secret: false },
            ],
        };
        let id = add_custom(&h.paths, &def).unwrap();
        assert_eq!(id, "mi-api");
        let values = FieldValues::from([
            ("API_KEY".to_string(), "k-123".to_string()),
            ("REGION".to_string(), "eu".to_string()),
        ]);
        enable(&h.paths, &store, &id, &values, &["codex".to_string(), "claude".to_string()]).unwrap();
        let backends = std::fs::read_to_string(&h.paths.backends_path).unwrap();
        assert!(backends.contains("${secret:velox/connector/mi-api/API_KEY}"));
        assert!(backends.contains("\"eu\""));
        assert!(!backends.contains("k-123"));

        let overview = list(&h.paths, &store, &no_runtime).unwrap();
        let c = overview.connectors.iter().find(|c| c.entry.id == id).unwrap();
        assert!(c.custom);
        assert_eq!(c.entry.category, "custom");

        assert!(remove_custom(&h.paths, &store, &id).is_err(), "connected: must disconnect first");
        disable(&h.paths, &store, &id, false).unwrap();
        remove_custom(&h.paths, &store, &id).unwrap();
        assert_eq!(store.get("velox/connector/mi-api/API_KEY").unwrap(), None);
        assert!(remove_custom(&h.paths, &store, "github").is_err(), "built-ins cannot be removed");
    }

    #[test]
    fn custom_remote_url_uses_mcp_remote_and_rejects_plain_http() {
        let def = |url: &str| CustomConnectorDef {
            name: "Remote".to_string(),
            description: String::new(),
            url: Some(url.to_string()),
            command: None,
            args: vec![],
            env: vec![],
        };
        let e = entry_from_def("remote", &def("https://mcp.example.com/mcp")).unwrap();
        assert_eq!(e.command, "npx");
        assert_eq!(e.args, vec!["-y", "mcp-remote", "https://mcp.example.com/mcp"]);
        assert_eq!(e.auth, ConnectorAuth::Oauth);
        assert!(entry_from_def("remote", &def("http://evil.example.com/mcp")).is_err());
        assert!(entry_from_def("remote", &def("https://a b")).is_err());
        let mut nothing = def("");
        nothing.url = None;
        assert!(entry_from_def("x", &nothing).is_err());
        let mut bad_env = def("https://x.dev/mcp");
        bad_env.env = vec![CustomEnvVar { name: "BAD NAME".to_string(), secret: true }];
        assert!(entry_from_def("x", &bad_env).is_err());
    }

    const CLAUDE: &str = r#"{
  "mcpServers": {
    "velox-team": {"type": "http", "url": "http://127.0.0.1:43111/mcp/velox-team"},
    "shared": {"type": "http", "url": "http://127.0.0.1:43111/mcp/shared"},
    "jira": {"command": "npx", "args": ["-y", "jira-mcp"], "env": {"JIRA_TOKEN": "tok-SECRET", "HOME_DIR": "${USERPROFILE}"}},
    "remote-docs": {"type": "http", "url": "https://docs.example.com/mcp"}
  }
}"#;

    #[test]
    fn lists_import_candidates_without_env_values() {
        let h = home(CLAUDE);
        let found = import_candidates(&h.paths).unwrap();
        let names: Vec<&str> = found.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["jira", "remote-docs"]);
        assert_eq!(found[0].summary, "npx -y jira-mcp");
        assert_eq!(found[0].env_names, vec!["HOME_DIR", "JIRA_TOKEN"]);
        let text = serde_json::to_string(&found).unwrap();
        assert!(!text.contains("tok-SECRET"));
    }

    #[test]
    fn import_moves_plain_env_values_to_the_store_and_keeps_references() {
        let h = home(CLAUDE);
        let store = MemorySecretStore::default();
        let config = h.dir.join(".claude.json");
        let id = import_from_claude(&h.paths, &store, &config, "jira").unwrap();
        assert_eq!(id, "jira");
        assert_eq!(store.get("velox/connector/jira/JIRA_TOKEN").unwrap().as_deref(), Some("tok-SECRET"));
        let registry = std::fs::read_to_string(&h.paths.registry_path).unwrap();
        assert!(!registry.contains("tok-SECRET"));
        assert!(registry.contains("${USERPROFILE}"));

        let entry = load_registry(&h.paths.registry_path).unwrap().custom.remove(0);
        let cfg = backend_config(&entry, &FieldValues::new(), &["JIRA_TOKEN".to_string()]);
        assert_eq!(cfg.env["JIRA_TOKEN"], "${secret:velox/connector/jira/JIRA_TOKEN}");
        assert_eq!(cfg.env["HOME_DIR"], "${USERPROFILE}");
        assert_eq!(cfg.args, vec!["-y", "jira-mcp"]);

        // The original Claude entry is untouched; candidates now show it as imported.
        assert_eq!(std::fs::read_to_string(&config).unwrap(), CLAUDE);
        assert!(import_candidates(&h.paths).unwrap()[0].already_imported);

        // Connect it to Codex only (Claude already has its own entry).
        enable(&h.paths, &store, &id, &FieldValues::new(), &["codex".to_string()]).unwrap();
        assert!(std::fs::read_to_string(h.dir.join(".codex").join("config.toml"))
            .unwrap()
            .contains("[mcp_servers.jira]"));

        let remote = import_from_claude(&h.paths, &store, &config, "remote-docs").unwrap();
        let entry = load_registry(&h.paths.registry_path)
            .unwrap()
            .custom
            .into_iter()
            .find(|e| e.id == remote)
            .unwrap();
        assert_eq!(entry.args, vec!["-y", "mcp-remote", "https://docs.example.com/mcp"]);

        assert!(import_from_claude(&h.paths, &store, &config, "velox-team").is_err());
        assert!(import_from_claude(&h.paths, &store, &h.dir.join("other.json"), "jira").is_err());
    }
}
