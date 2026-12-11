//! Enable/disable connectors: secrets → Credential Manager, backend → `backends.json`, entry →
//! every chosen agent config, and a record of every write in `connectors.json` so disabling
//! undoes exactly that. Every path is a parameter (`ConnectorPaths`) so tests use a temp HOME.

use crate::connectors::catalog::{
    backend_config, builtin_catalog, display_command, is_valid_id, validate_fields, CatalogEntry,
    FieldValues,
};
use crate::connectors::secrets::{secret_name, SecretStore};
use crate::connectors::targets::{
    desired_entry, detect_targets, ensure_entry, entry_format, has_entry, remove_entry,
    ConnectorTarget, EnsureOutcome, EntryFormat, TargetKind,
};
use crate::domain::error::{VeloxError, VeloxResult};
use crate::mcp::config::McpBackendConfig;
use crate::mcp::share::{backends_object, gateway_url, read_json_or_empty, write_json_atomic};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// One enable/disable at a time: each is a read-modify-write of several files.
static CONNECTORS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone)]
pub struct ConnectorPaths {
    pub home: PathBuf,
    /// The gateway's `backends.json`.
    pub backends_path: PathBuf,
    /// `%APPDATA%\velox\connectors.json`.
    pub registry_path: PathBuf,
    pub gateway_port: u16,
}

/* ---- Registry ---------------------------------------------------------------------------- */

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteRecord {
    pub target: String,
    pub path: String,
    pub format: EntryFormat,
    pub key: String,
    /// The entry exactly as written (removed only while it still matches).
    pub entry: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnabledConnector {
    pub enabled_at: String,
    pub backend: String,
    /// The backend as written to `backends.json` (secrets as references).
    pub backend_config: McpBackendConfig,
    /// Non-secret field values, to prefill the dialog.
    #[serde(default)]
    pub fields: BTreeMap<String, String>,
    /// Credential Manager names Velox stored for this connector.
    #[serde(default)]
    pub secrets: Vec<String>,
    #[serde(default)]
    pub writes: Vec<WriteRecord>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorRegistry {
    #[serde(default)]
    pub connectors: BTreeMap<String, EnabledConnector>,
    /// User-defined connectors (phase 2), same shape as the built-in catalog.
    #[serde(default)]
    pub custom: Vec<CatalogEntry>,
}

pub fn load_registry(path: &Path) -> VeloxResult<ConnectorRegistry> {
    if !path.is_file() {
        return Ok(ConnectorRegistry::default());
    }
    let raw = std::fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok(ConnectorRegistry::default());
    }
    Ok(serde_json::from_str(&raw)?)
}

fn save_registry(path: &Path, registry: &ConnectorRegistry) -> VeloxResult<()> {
    write_json_atomic(path, &serde_json::to_value(registry)?, true)
}

/// Built-in catalog followed by the user's custom connectors.
pub fn full_catalog(registry: &ConnectorRegistry) -> Vec<CatalogEntry> {
    let mut all = builtin_catalog();
    all.extend(registry.custom.iter().cloned());
    all
}

fn find_entry(registry: &ConnectorRegistry, id: &str) -> VeloxResult<CatalogEntry> {
    full_catalog(registry)
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| VeloxError::InvalidInput(format!("Unknown connector: {id}")))
}

/* ---- Status ------------------------------------------------------------------------------ */

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectorState {
    Off,
    On,
    Error,
}

/// Gateway backend status, as the card shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorRuntime {
    pub running: bool,
    pub memory_mb: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorInfo {
    #[serde(flatten)]
    pub entry: CatalogEntry,
    pub custom: bool,
    pub state: ConnectorState,
    /// Why it is in `error`, never containing a secret value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Target ids where the entry is in place right now.
    pub installed_in: Vec<String>,
    /// Non-secret values saved last time.
    pub field_values: BTreeMap<String, String>,
    /// Secret fields with a value in the Credential Manager.
    pub stored_secrets: Vec<String>,
    /// What runs (secrets masked), shown before "Connect".
    pub command_line: String,
    pub url: String,
    pub runtime: ConnectorRuntime,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorsOverview {
    pub connectors: Vec<ConnectorInfo>,
    pub targets: Vec<ConnectorTarget>,
    pub gateway_port: u16,
}

fn stored_secret_keys(entry: &CatalogEntry, store: &dyn SecretStore) -> Vec<String> {
    entry
        .fields
        .iter()
        .filter(|f| f.is_secret())
        .filter(|f| {
            store
                .get(&secret_name(&entry.id, &f.key))
                .ok()
                .flatten()
                .is_some()
        })
        .map(|f| f.key.clone())
        .collect()
}

/// Catalog + state of each connector. `runtime` comes from the gateway snapshot (by backend).
pub fn list(
    paths: &ConnectorPaths,
    store: &dyn SecretStore,
    runtime: &dyn Fn(&str) -> Option<ConnectorRuntime>,
) -> VeloxResult<ConnectorsOverview> {
    let registry = load_registry(&paths.registry_path)?;
    let backends_root = read_json_or_empty(&paths.backends_path)?;
    let targets = detect_targets(&paths.home);
    let custom_ids: Vec<&str> = registry.custom.iter().map(|c| c.id.as_str()).collect();

    let connectors = full_catalog(&registry)
        .into_iter()
        .map(|entry| {
            let stored = stored_secret_keys(&entry, store);
            let record = registry.connectors.get(&entry.id);
            let field_values = record.map(|r| r.fields.clone()).unwrap_or_default();
            let url = gateway_url(paths.gateway_port, record.map_or(entry.id.as_str(), |r| r.backend.as_str()));
            let mut state = ConnectorState::Off;
            let mut error = None;
            let mut installed_in = Vec::new();
            let mut rt = ConnectorRuntime::default();
            if let Some(record) = record {
                state = ConnectorState::On;
                installed_in = record
                    .writes
                    .iter()
                    .filter(|w| has_entry(Path::new(&w.path), w.format, &w.key, &w.entry))
                    .map(|w| w.target.clone())
                    .collect();
                installed_in.dedup();
                let in_gateway = backends_root
                    .get("backends")
                    .and_then(|b| b.get(&record.backend))
                    .and_then(|v| serde_json::from_value::<McpBackendConfig>(v.clone()).ok());
                let missing_secret = entry
                    .fields
                    .iter()
                    .filter(|f| f.is_secret() && f.required)
                    .find(|f| !stored.contains(&f.key));
                if in_gateway.as_ref() != Some(&record.backend_config) {
                    state = ConnectorState::Error;
                    error = Some("The gateway backend was removed or edited outside Velox".to_string());
                } else if let Some(f) = missing_secret {
                    state = ConnectorState::Error;
                    error = Some(format!("Secret '{}' is missing from the Credential Manager", f.key));
                } else if installed_in.is_empty() && !record.writes.is_empty() {
                    state = ConnectorState::Error;
                    error = Some("No agent config points at it anymore".to_string());
                }
                rt = runtime(&record.backend).unwrap_or_default();
            }
            let values: FieldValues = field_values.clone().into_iter().collect();
            ConnectorInfo {
                command_line: display_command(&entry, &values),
                custom: custom_ids.contains(&entry.id.as_str()),
                entry,
                state,
                error,
                installed_in,
                field_values,
                stored_secrets: stored,
                url,
                runtime: rt,
            }
        })
        .collect();
    Ok(ConnectorsOverview {
        connectors,
        targets,
        gateway_port: paths.gateway_port,
    })
}

/* ---- Enable / disable -------------------------------------------------------------------- */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TargetResult {
    pub target: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EnableOutcome {
    pub backend: String,
    pub url: String,
    pub targets: Vec<TargetResult>,
}

/// Saves secrets, writes the backend and registers the gateway URL in `targets` (target ids
/// from `detect_targets`). Enabling an enabled connector updates it: new targets are added and
/// targets no longer chosen are removed. The caller reloads the gateway.
pub fn enable(
    paths: &ConnectorPaths,
    store: &dyn SecretStore,
    id: &str,
    values: &FieldValues,
    targets: &[String],
) -> VeloxResult<EnableOutcome> {
    let _lock = CONNECTORS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut registry = load_registry(&paths.registry_path)?;
    let entry = find_entry(&registry, id)?;
    let detected = detect_targets(&paths.home);
    for t in targets {
        if !detected.iter().any(|d| &d.id == t) {
            return Err(VeloxError::InvalidInput(format!("Unknown agent target: {t}")));
        }
    }

    let already_stored = stored_secret_keys(&entry, store);
    validate_fields(&entry, values, &already_stored)?;

    // 1. Secrets: typed values replace stored ones; empty inputs keep them.
    let mut secrets = registry
        .connectors
        .get(id)
        .map(|r| r.secrets.clone())
        .unwrap_or_default();
    for field in entry.fields.iter().filter(|f| f.is_secret()) {
        let value = values.get(&field.key).map(|v| v.trim()).unwrap_or("");
        let name = secret_name(&entry.id, &field.key);
        if !value.is_empty() {
            store.set(&name, value)?;
        }
        if store.get(&name)?.is_some() && !secrets.contains(&name) {
            secrets.push(name);
        }
    }
    let stored = stored_secret_keys(&entry, store);

    // 2. Backend.
    let config = backend_config(&entry, values, &stored);
    let mut backends_root = read_json_or_empty(&paths.backends_path)?;
    let backends = backends_object(&mut backends_root)?;
    let previous = registry.connectors.get(id).cloned();
    let backend = match &previous {
        Some(p) => p.backend.clone(),
        None => free_backend_name(backends, &entry.id),
    };
    if let Some(existing) = backends.get(&backend) {
        let ours = previous.as_ref().is_some_and(|p| {
            serde_json::from_value::<McpBackendConfig>(existing.clone()).ok().as_ref()
                == Some(&p.backend_config)
        });
        if !ours && previous.is_some() {
            return Err(VeloxError::Config(format!(
                "The gateway backend '{backend}' was edited outside Velox; disconnect the connector first"
            )));
        }
    }
    backends.insert(backend.clone(), serde_json::to_value(&config)?);
    write_json_atomic(&paths.backends_path, &backends_root, true)?;

    let url = gateway_url(paths.gateway_port, &backend);
    let mut writes: Vec<WriteRecord> = previous.as_ref().map(|p| p.writes.clone()).unwrap_or_default();

    // 3. Targets no longer chosen.
    let mut results = Vec::new();
    writes.retain(|w| {
        if targets.contains(&w.target) {
            return true;
        }
        match remove_entry(Path::new(&w.path), w.format, &w.key, &w.entry) {
            Ok(_) => false,
            Err(err) => {
                results.push(TargetResult {
                    target: w.target.clone(),
                    ok: false,
                    error: Some(err.to_string()),
                });
                true
            }
        }
    });

    // 4. Chosen targets: every file of each target.
    for target in detected.iter().filter(|d| targets.contains(&d.id)) {
        let mut target_error = None;
        for file in &target.paths {
            let path = Path::new(file);
            let in_place = writes.iter().any(|w| {
                w.target == target.id
                    && Path::new(&w.path) == path
                    && has_entry(path, w.format, &w.key, &w.entry)
            });
            if in_place {
                continue;
            }
            match write_target_file(target.kind, path, &entry.id, &url) {
                Ok((format, written, backup)) => {
                    writes.retain(|w| !(w.target == target.id && Path::new(&w.path) == path));
                    writes.push(WriteRecord {
                        target: target.id.clone(),
                        path: file.clone(),
                        format,
                        key: entry.id.clone(),
                        entry: written,
                        backup_path: backup,
                    });
                }
                Err(err) => target_error = Some(err.to_string()),
            }
        }
        results.push(TargetResult {
            target: target.id.clone(),
            ok: target_error.is_none(),
            error: target_error,
        });
    }

    registry.connectors.insert(
        id.to_string(),
        EnabledConnector {
            enabled_at: previous
                .map(|p| p.enabled_at)
                .unwrap_or_else(|| Utc::now().to_rfc3339()),
            backend: backend.clone(),
            backend_config: config,
            fields: entry
                .fields
                .iter()
                .filter(|f| !f.is_secret())
                .filter_map(|f| {
                    let v = values.get(&f.key)?.trim();
                    (!v.is_empty()).then(|| (f.key.clone(), v.to_string()))
                })
                .collect(),
            secrets,
            writes,
        },
    );
    save_registry(&paths.registry_path, &registry)?;
    Ok(EnableOutcome {
        backend,
        url,
        targets: results,
    })
}

fn write_target_file(
    kind: TargetKind,
    path: &Path,
    key: &str,
    url: &str,
) -> VeloxResult<(EntryFormat, Value, Option<String>)> {
    let format = entry_format(kind, path)?;
    let entry = desired_entry(kind, format, url);
    let backup = match ensure_entry(path, format, key, &entry)? {
        EnsureOutcome::Written(backup) => backup,
        EnsureOutcome::AlreadyPresent => None,
    };
    Ok((format, entry, backup))
}

/// `id`, or `id-2`, `id-3`… when the gateway already has a backend with that name.
fn free_backend_name(backends: &serde_json::Map<String, Value>, id: &str) -> String {
    (1..)
        .map(|n| if n == 1 { id.to_string() } else { format!("{id}-{n}") })
        .find(|name| !backends.contains_key(name))
        .expect("an unbounded range always yields a free name")
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DisableOutcome {
    /// Entries that were edited after Velox wrote them and were left alone.
    pub skipped: Vec<String>,
}

/// Undoes `enable` from the registry. The caller reloads the gateway.
pub fn disable(
    paths: &ConnectorPaths,
    store: &dyn SecretStore,
    id: &str,
    remove_secrets: bool,
) -> VeloxResult<DisableOutcome> {
    let _lock = CONNECTORS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut registry = load_registry(&paths.registry_path)?;
    let Some(record) = registry.connectors.get(id).cloned() else {
        return Err(VeloxError::InvalidInput(format!("Connector '{id}' is not connected")));
    };

    let mut skipped = Vec::new();
    for w in &record.writes {
        match remove_entry(Path::new(&w.path), w.format, &w.key, &w.entry) {
            Ok(true) => {}
            Ok(false) => {
                if has_other_entry(w) {
                    skipped.push(w.path.clone());
                }
            }
            Err(err) => {
                tracing::warn!(%err, path = %w.path, "Could not remove connector entry");
                skipped.push(w.path.clone());
            }
        }
    }

    let mut backends_root = read_json_or_empty(&paths.backends_path)?;
    let backends = backends_object(&mut backends_root)?;
    let ours = backends
        .get(&record.backend)
        .and_then(|v| serde_json::from_value::<McpBackendConfig>(v.clone()).ok())
        .is_some_and(|cfg| cfg == record.backend_config);
    if ours {
        backends.shift_remove(&record.backend);
        write_json_atomic(&paths.backends_path, &backends_root, true)?;
    }

    if remove_secrets {
        for name in &record.secrets {
            store.delete(name)?;
        }
    }
    registry.connectors.remove(id);
    save_registry(&paths.registry_path, &registry)?;
    Ok(DisableOutcome { skipped })
}

/// Whether the key still exists with different content (edited by the user).
fn has_other_entry(w: &WriteRecord) -> bool {
    let path = Path::new(&w.path);
    if !path.is_file() {
        return false;
    }
    match w.format {
        EntryFormat::CodexToml => std::fs::read_to_string(path)
            .ok()
            .and_then(|t| t.parse::<toml_edit::DocumentMut>().ok())
            .is_some_and(|d| d.get("mcp_servers").and_then(|s| s.get(&w.key)).is_some()),
        _ => crate::mcp::share::read_json_with_newline(path)
            .ok()
            .is_some_and(|(root, _)| {
                let servers = match w.format {
                    EntryFormat::OpenCodeV2 => root.get("mcp").and_then(|m| m.get("servers")),
                    EntryFormat::OpenCodeV1 => root.get("mcp"),
                    _ => root.get("mcpServers"),
                };
                servers.and_then(|s| s.get(&w.key)).is_some()
            }),
    }
}

/// Values for a one-off test run: typed values, falling back to stored secrets.
pub fn reveal_for_test(
    entry: &CatalogEntry,
    values: &FieldValues,
    store: &dyn SecretStore,
) -> VeloxResult<McpBackendConfig> {
    validate_fields(entry, values, &stored_secret_keys(entry, store))?;
    let stored = stored_secret_keys(entry, store);
    let reveal = |key: &str| -> Option<String> {
        let typed = values.get(key).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        typed.or_else(|| store.get(&secret_name(&entry.id, key)).ok().flatten())
    };
    Ok(crate::connectors::catalog::backend_config_revealed(
        entry, values, &stored, &reveal,
    ))
}

/// Catalog entry by id (built-in or custom).
pub fn catalog_entry(paths: &ConnectorPaths, id: &str) -> VeloxResult<CatalogEntry> {
    if !is_valid_id(id) {
        return Err(VeloxError::InvalidInput(format!("Invalid connector id: {id}")));
    }
    find_entry(&load_registry(&paths.registry_path)?, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connectors::secrets::MemorySecretStore;

    struct TempHome {
        dir: PathBuf,
        paths: ConnectorPaths,
    }

    impl TempHome {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("velox-connectors-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(dir.join(".claude-trabajo")).unwrap();
            std::fs::write(dir.join(".claude-trabajo").join("settings.json"), "{}").unwrap();
            std::fs::write(dir.join(".claude-trabajo").join(".claude.json"), PROFILE).unwrap();
            std::fs::write(dir.join(".claude.json"), DEFAULT).unwrap();
            std::fs::create_dir_all(dir.join(".gemini").join("antigravity-cli")).unwrap();
            std::fs::create_dir_all(dir.join(".codex")).unwrap();
            std::fs::write(dir.join(".codex").join("config.toml"), CODEX).unwrap();
            let paths = ConnectorPaths {
                home: dir.clone(),
                backends_path: dir.join("velox").join("mcp-backends.json"),
                registry_path: dir.join("velox").join("connectors.json"),
                gateway_port: 43111,
            };
            Self { dir, paths }
        }
        fn read(&self, rel: &str) -> String {
            std::fs::read_to_string(self.dir.join(rel)).unwrap()
        }
    }

    impl Drop for TempHome {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    const DEFAULT: &str = "{\n  \"numStartups\": 3,\n  \"mcpServers\": {\n    \"velox-team\": {\n      \"type\": \"http\",\n      \"url\": \"http://127.0.0.1:43111/mcp/velox-team\"\n    }\n  },\n  \"theme\": \"dark\"\n}\n";
    const PROFILE: &str = "{\n  \"zeta\": 1\n}";
    const CODEX: &str = "model = \"gpt-5\"\n";

    fn all_targets() -> Vec<String> {
        ["claude", "claude:trabajo", "antigravity", "codex"]
            .iter()
            .map(|s| s.to_string())
            .collect()
    }

    fn no_runtime(_: &str) -> Option<ConnectorRuntime> {
        None
    }

    #[test]
    fn enable_then_disable_restores_every_file_and_secret() {
        let home = TempHome::new();
        let store = MemorySecretStore::default();
        let values = FieldValues::from([("token".to_string(), "ghp_TOPSECRET".to_string())]);

        let out = enable(&home.paths, &store, "github", &values, &all_targets()).unwrap();
        assert_eq!(out.backend, "github");
        assert_eq!(out.url, "http://127.0.0.1:43111/mcp/github");
        assert!(out.targets.iter().all(|t| t.ok), "{:?}", out.targets);

        // Secret only in the store, never on disk.
        assert_eq!(
            store.get("velox/connector/github/token").unwrap().as_deref(),
            Some("ghp_TOPSECRET")
        );
        for rel in [
            ".claude.json",
            ".claude-trabajo/.claude.json",
            ".gemini/antigravity-cli/mcp_config.json",
            ".codex/config.toml",
            "velox/mcp-backends.json",
            "velox/connectors.json",
        ] {
            assert!(!home.read(rel).contains("ghp_TOPSECRET"), "{rel} leaks the token");
        }
        let backends: Value = serde_json::from_str(&home.read("velox/mcp-backends.json")).unwrap();
        assert_eq!(
            backends["backends"]["github"]["env"]["VELOX_GITHUB_AUTH_HEADER"],
            "Bearer ${secret:velox/connector/github/token}"
        );
        let claude: Value = serde_json::from_str(&home.read(".claude.json")).unwrap();
        assert_eq!(
            claude["mcpServers"]["github"],
            serde_json::json!({"type":"http","url":"http://127.0.0.1:43111/mcp/github"})
        );
        let agy: Value =
            serde_json::from_str(&home.read(".gemini/antigravity-cli/mcp_config.json")).unwrap();
        assert_eq!(agy["mcpServers"]["github"]["serverUrl"], "http://127.0.0.1:43111/mcp/github");
        assert!(home.read(".codex/config.toml").contains("[mcp_servers.github]"));

        let overview = list(&home.paths, &store, &no_runtime).unwrap();
        let gh = overview.connectors.iter().find(|c| c.entry.id == "github").unwrap();
        assert_eq!(gh.state, ConnectorState::On, "{:?}", gh.error);
        assert_eq!(gh.installed_in, all_targets());
        assert_eq!(gh.stored_secrets, vec!["token"]);
        let linear = overview.connectors.iter().find(|c| c.entry.id == "linear").unwrap();
        assert_eq!(linear.state, ConnectorState::Off);

        let out = disable(&home.paths, &store, "github", true).unwrap();
        assert!(out.skipped.is_empty());
        assert_eq!(home.read(".claude.json"), DEFAULT);
        assert_eq!(home.read(".codex/config.toml"), CODEX);
        let profile: Value = serde_json::from_str(&home.read(".claude-trabajo/.claude.json")).unwrap();
        assert_eq!(profile["mcpServers"], serde_json::json!({}));
        let backends: Value = serde_json::from_str(&home.read("velox/mcp-backends.json")).unwrap();
        assert!(backends["backends"].as_object().unwrap().is_empty());
        assert_eq!(store.get("velox/connector/github/token").unwrap(), None);
        assert!(load_registry(&home.paths.registry_path).unwrap().connectors.is_empty());
    }

    #[test]
    fn re_enable_updates_targets_and_keeps_stored_secret() {
        let home = TempHome::new();
        let store = MemorySecretStore::default();
        let values = FieldValues::from([("databaseUri".to_string(), "postgresql://u:p@h/db".to_string())]);
        enable(&home.paths, &store, "postgres", &values, &all_targets()).unwrap();

        // Second time: no value typed (keeps the stored one), only the default Claude target.
        let out = enable(&home.paths, &store, "postgres", &FieldValues::new(), &["claude".to_string()]).unwrap();
        assert_eq!(out.backend, "postgres");
        assert!(!home.read(".codex/config.toml").contains("postgres"));
        assert!(home.read(".claude.json").contains("/mcp/postgres"));
        let overview = list(&home.paths, &store, &no_runtime).unwrap();
        let pg = overview.connectors.iter().find(|c| c.entry.id == "postgres").unwrap();
        assert_eq!(pg.installed_in, vec!["claude"]);
        assert_eq!(pg.state, ConnectorState::On);

        // Disable without removing secrets keeps them for next time.
        disable(&home.paths, &store, "postgres", false).unwrap();
        assert!(store.get("velox/connector/postgres/databaseUri").unwrap().is_some());
        assert_eq!(home.read(".claude.json"), DEFAULT);
    }

    #[test]
    fn user_entry_with_the_same_name_is_left_alone_and_reported() {
        let home = TempHome::new();
        std::fs::write(
            home.dir.join(".claude.json"),
            r#"{"mcpServers":{"linear":{"command":"my-linear"}}}"#,
        )
        .unwrap();
        let store = MemorySecretStore::default();
        let out = enable(&home.paths, &store, "linear", &FieldValues::new(), &all_targets()).unwrap();
        let claude = out.targets.iter().find(|t| t.target == "claude").unwrap();
        assert!(!claude.ok);
        assert!(claude.error.as_deref().unwrap().contains("already has an MCP server"));
        assert!(out.targets.iter().filter(|t| t.target != "claude").all(|t| t.ok));
        assert!(home.read(".claude.json").contains("my-linear"));

        disable(&home.paths, &store, "linear", true).unwrap();
        assert!(home.read(".claude.json").contains("my-linear"));
    }

    #[test]
    fn existing_gateway_backend_with_the_same_name_gets_a_suffix() {
        let home = TempHome::new();
        std::fs::create_dir_all(home.dir.join("velox")).unwrap();
        std::fs::write(
            &home.paths.backends_path,
            r#"{"backends":{"notion":{"command":"my-notion.exe"}}}"#,
        )
        .unwrap();
        let store = MemorySecretStore::default();
        let out = enable(&home.paths, &store, "notion", &FieldValues::new(), &["claude".to_string()]).unwrap();
        assert_eq!(out.backend, "notion-2");
        // The agent key is still the connector id; the URL points at the suffixed backend.
        assert!(home.read(".claude.json").contains("\"notion\""));
        assert!(home.read(".claude.json").contains("/mcp/notion-2"));
        disable(&home.paths, &store, "notion", true).unwrap();
        let backends: Value = serde_json::from_str(&home.read("velox/mcp-backends.json")).unwrap();
        assert_eq!(backends["backends"]["notion"]["command"], "my-notion.exe");
        assert!(backends["backends"].get("notion-2").is_none());
    }

    #[test]
    fn missing_secret_shows_as_error() {
        let home = TempHome::new();
        let store = MemorySecretStore::default();
        let values = FieldValues::from([("token".to_string(), "x".to_string())]);
        enable(&home.paths, &store, "github", &values, &["claude".to_string()]).unwrap();
        store.delete("velox/connector/github/token").unwrap();
        let overview = list(&home.paths, &store, &no_runtime).unwrap();
        let gh = overview.connectors.iter().find(|c| c.entry.id == "github").unwrap();
        assert_eq!(gh.state, ConnectorState::Error);
        assert!(gh.error.as_deref().unwrap().contains("token"));
    }

    #[test]
    fn rejects_unknown_targets_ids_and_missing_required_fields() {
        let home = TempHome::new();
        let store = MemorySecretStore::default();
        assert!(enable(&home.paths, &store, "github", &FieldValues::new(), &["claude".to_string()]).is_err());
        let values = FieldValues::from([("token".to_string(), "x".to_string())]);
        assert!(enable(&home.paths, &store, "github", &values, &["C:\\evil.json".to_string()]).is_err());
        assert!(enable(&home.paths, &store, "nope", &values, &[]).is_err());
        assert!(disable(&home.paths, &store, "github", true).is_err());
        assert!(catalog_entry(&home.paths, "../x").is_err());
        // Nothing was written by the failed attempts.
        assert_eq!(home.read(".claude.json"), DEFAULT);
        assert!(!home.paths.backends_path.exists());
    }

    #[test]
    fn reveal_for_test_inlines_values_without_storing_them() {
        let home = TempHome::new();
        let store = MemorySecretStore::default();
        let entry = catalog_entry(&home.paths, "github").unwrap();
        let values = FieldValues::from([("token".to_string(), "typed".to_string())]);
        let cfg = reveal_for_test(&entry, &values, &store).unwrap();
        assert_eq!(cfg.env["VELOX_GITHUB_AUTH_HEADER"], "Bearer typed");
        assert_eq!(store.get("velox/connector/github/token").unwrap(), None);
    }
}
