//! The built-in connector catalog (`catalog.json`, embedded) and how an entry plus the user's
//! field values become a gateway backend.
//!
//! Templates: `{field}` in `args` and `env` values is replaced by the field's value. A secret
//! field is never written as its value: it becomes `${secret:velox/connector/<id>/<field>}`,
//! which the gateway resolves from the Windows Credential Manager when it starts the process.
//! An optional field left empty drops every arg/env entry that mentions it.

use crate::connectors::secrets::{secret_name, secret_ref};
use crate::domain::error::{VeloxError, VeloxResult};
use crate::mcp::config::McpBackendConfig;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

const CATALOG_JSON: &str = include_str!("catalog.json");

/// Remote servers with OAuth may wait for a browser login on first start.
const OAUTH_TIMEOUT_MS: u64 = 300_000;
const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const DEFAULT_IDLE_MS: u64 = 120_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Localized {
    pub en: String,
    pub es: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConnectorIcon {
    /// One or two letters shown on a colored tile.
    pub letter: String,
    pub color: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectorAuth {
    /// Nothing to configure.
    None,
    /// A token or key the user pastes (stored in the Credential Manager).
    Token,
    /// Browser sign-in on first start (remote server through `mcp-remote`).
    Oauth,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FieldKind {
    Text,
    Secret,
    Folder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorField {
    pub key: String,
    pub label: Localized,
    pub kind: FieldKind,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    /// "Where do I get it?"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help_url: Option<String>,
}

impl ConnectorField {
    pub fn is_secret(&self) -> bool {
        self.kind == FieldKind::Secret
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub id: String,
    pub name: String,
    /// code | projects | docs | data | web | design | custom
    pub category: String,
    pub description: Localized,
    pub icon: ConnectorIcon,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docs_url: Option<String>,
    pub auth: ConnectorAuth,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub fields: Vec<ConnectorField>,
}

#[derive(Debug, Deserialize)]
struct CatalogFile {
    connectors: Vec<CatalogEntry>,
}

/// The built-in catalog, in display order.
pub fn builtin_catalog() -> Vec<CatalogEntry> {
    serde_json::from_str::<CatalogFile>(CATALOG_JSON)
        .expect("embedded connector catalog is valid JSON")
        .connectors
}

/// Ids become gateway URL segments and config keys: `[a-z0-9-]`, 1-40 chars.
pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !id.starts_with('-')
}

/// Looks up a secret field's real value (test runs only).
type Reveal<'a> = &'a dyn Fn(&str) -> Option<String>;

/// Field values the user typed. Secret values only live in memory until stored.
pub type FieldValues = HashMap<String, String>;

/// Checks required fields and value shapes. `stored_secrets` lists secret fields already in
/// the Credential Manager (they may be left empty to keep the stored value).
pub fn validate_fields(
    entry: &CatalogEntry,
    values: &FieldValues,
    stored_secrets: &[String],
) -> VeloxResult<()> {
    for (key, value) in values {
        let Some(field) = entry.fields.iter().find(|f| &f.key == key) else {
            return Err(VeloxError::InvalidInput(format!(
                "Unknown field '{key}' for connector '{}'",
                entry.id
            )));
        };
        if value.len() > 8192 {
            return Err(VeloxError::InvalidInput(format!(
                "Field '{}' is too long",
                field.key
            )));
        }
        if value.contains(['\r', '\n', '\0']) {
            return Err(VeloxError::InvalidInput(format!(
                "Field '{}' must be a single line",
                field.key
            )));
        }
    }
    for field in &entry.fields {
        let value = values.get(&field.key).map(|v| v.trim()).unwrap_or("");
        let have_stored = field.is_secret() && stored_secrets.contains(&field.key);
        if field.required && value.is_empty() && !have_stored {
            return Err(VeloxError::InvalidInput(format!(
                "Field '{}' is required",
                field.key
            )));
        }
        if field.kind == FieldKind::Folder && !value.is_empty() && !std::path::Path::new(value).is_dir()
        {
            return Err(VeloxError::InvalidInput(format!(
                "Folder does not exist: {value}"
            )));
        }
    }
    Ok(())
}

/// How a field shows up in the backend config.
enum Slot<'a> {
    /// Literal value (non-secret fields).
    Value(&'a str),
    /// `${secret:…}` reference (secret fields with a value or a stored secret).
    SecretRef(String),
    /// Optional field left empty.
    Empty,
}

fn slot<'a>(
    entry: &CatalogEntry,
    field: &ConnectorField,
    values: &'a FieldValues,
    stored_secrets: &[String],
) -> Slot<'a> {
    let value = values.get(&field.key).map(|v| v.trim()).unwrap_or("");
    if field.is_secret() {
        if !value.is_empty() || stored_secrets.contains(&field.key) {
            Slot::SecretRef(secret_ref(&secret_name(&entry.id, &field.key)))
        } else {
            Slot::Empty
        }
    } else if value.is_empty() {
        Slot::Empty
    } else {
        Slot::Value(value)
    }
}

/// Fills `{field}` placeholders; `None` when the template mentions an empty optional field.
fn fill(
    template: &str,
    entry: &CatalogEntry,
    values: &FieldValues,
    stored_secrets: &[String],
    reveal: Option<Reveal<'_>>,
) -> Option<String> {
    let mut out = template.to_string();
    for field in &entry.fields {
        let placeholder = format!("{{{}}}", field.key);
        if !out.contains(&placeholder) {
            continue;
        }
        let replacement = match slot(entry, field, values, stored_secrets) {
            Slot::Empty => return None,
            Slot::Value(v) => v.to_string(),
            Slot::SecretRef(reference) => match reveal {
                // Test runs: the real value, in memory only.
                Some(reveal) => reveal(&field.key)?,
                None => reference,
            },
        };
        out = out.replace(&placeholder, &replacement);
    }
    Some(out)
}

/// The backend Velox writes to `backends.json` (secrets as `${secret:…}` references).
pub fn backend_config(
    entry: &CatalogEntry,
    values: &FieldValues,
    stored_secrets: &[String],
) -> McpBackendConfig {
    build(entry, values, stored_secrets, None)
}

/// The same backend with secret values inlined, for a one-off test that never touches disk.
pub fn backend_config_revealed(
    entry: &CatalogEntry,
    values: &FieldValues,
    stored_secrets: &[String],
    reveal: &dyn Fn(&str) -> Option<String>,
) -> McpBackendConfig {
    build(entry, values, stored_secrets, Some(reveal))
}

fn build(
    entry: &CatalogEntry,
    values: &FieldValues,
    stored_secrets: &[String],
    reveal: Option<Reveal<'_>>,
) -> McpBackendConfig {
    let args = entry
        .args
        .iter()
        .filter_map(|a| fill(a, entry, values, stored_secrets, reveal))
        .collect();
    let env = entry
        .env
        .iter()
        .filter_map(|(k, v)| Some((k.clone(), fill(v, entry, values, stored_secrets, reveal)?)))
        .collect();
    McpBackendConfig {
        command: entry.command.clone(),
        args,
        cwd: None,
        env,
        idle_ms: DEFAULT_IDLE_MS,
        timeout_ms: if entry.auth == ConnectorAuth::Oauth {
            OAUTH_TIMEOUT_MS
        } else {
            DEFAULT_TIMEOUT_MS
        },
    }
}

/// The command line shown before "Connect" (installs from the internet). Non-secret fields stay
/// as `{field}` placeholders the dialog fills as the user types; secrets never appear.
pub fn display_command(entry: &CatalogEntry) -> String {
    let placeholders: FieldValues = entry
        .fields
        .iter()
        .filter(|f| !f.is_secret())
        .map(|f| (f.key.clone(), format!("{{{}}}", f.key)))
        .collect();
    let values = &placeholders;
    let all_stored: Vec<String> = entry
        .fields
        .iter()
        .filter(|f| f.is_secret())
        .map(|f| f.key.clone())
        .collect();
    let cfg = backend_config(entry, values, &all_stored);
    let quote = |s: &str| {
        if s.contains(' ') {
            format!("\"{s}\"")
        } else {
            s.to_string()
        }
    };
    std::iter::once(cfg.command.as_str())
        .chain(cfg.args.iter().map(String::as_str))
        .map(quote)
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str) -> CatalogEntry {
        builtin_catalog()
            .into_iter()
            .find(|e| e.id == id)
            .unwrap()
    }

    #[test]
    fn builtin_catalog_is_well_formed() {
        let catalog = builtin_catalog();
        assert!(catalog.len() >= 8);
        let mut ids = std::collections::HashSet::new();
        for e in &catalog {
            assert!(is_valid_id(&e.id), "{}", e.id);
            assert!(ids.insert(e.id.clone()), "duplicate id {}", e.id);
            assert!(!e.description.en.is_empty() && !e.description.es.is_empty());
            assert!(matches!(
                e.category.as_str(),
                "code" | "projects" | "docs" | "data" | "web" | "design"
            ));
            // Every placeholder names a declared field.
            for t in e.args.iter().chain(e.env.values()) {
                let mut rest = t.as_str();
                while let Some(start) = rest.find('{') {
                    let end = rest[start..].find('}').unwrap() + start;
                    let key = &rest[start + 1..end];
                    // `${VAR}` is an environment reference for the server, not a field.
                    if start > 0 && rest.as_bytes()[start - 1] == b'$' {
                        rest = &rest[end + 1..];
                        continue;
                    }
                    assert!(
                        e.fields.iter().any(|f| f.key == key),
                        "{}: unknown placeholder {key}",
                        e.id
                    );
                    rest = &rest[end + 1..];
                }
            }
            // No secret value can end up in a command line.
            for f in e.fields.iter().filter(|f| f.is_secret()) {
                let ph = format!("{{{}}}", f.key);
                assert!(!e.args.iter().any(|a| a.contains(&ph)), "{}", e.id);
            }
        }
    }

    #[test]
    fn secret_fields_become_references_never_values() {
        let gh = entry("github");
        let values = FieldValues::from([("token".to_string(), "ghp_SECRET".to_string())]);
        let cfg = backend_config(&gh, &values, &[]);
        let text = serde_json::to_string(&cfg).unwrap();
        assert!(!text.contains("ghp_SECRET"));
        assert_eq!(
            cfg.env["VELOX_GITHUB_AUTH_HEADER"],
            "Bearer ${secret:velox/connector/github/token}"
        );
        assert_eq!(cfg.command, "npx");
        assert!(cfg.args.contains(&"https://api.githubcopilot.com/mcp/".to_string()));

        let revealed =
            backend_config_revealed(&gh, &values, &[], &|k| values.get(k).cloned());
        assert_eq!(revealed.env["VELOX_GITHUB_AUTH_HEADER"], "Bearer ghp_SECRET");
    }

    /// The PAT reaches mcp-remote through its environment; argv (visible in every process
    /// listing) keeps `${VELOX_GITHUB_AUTH_HEADER}` literal even though the backend env has it.
    #[test]
    fn env_reference_to_a_secret_stays_literal_in_argv() {
        let gh = entry("github");
        let values = FieldValues::from([("token".to_string(), "ghp_SECRET".to_string())]);
        let cfg = backend_config_revealed(&gh, &values, &[], &|k| values.get(k).cloned());
        assert_eq!(cfg.env["VELOX_GITHUB_AUTH_HEADER"], "Bearer ghp_SECRET");

        // Same lookup the gateway uses when spawning (Velox's own environment).
        let argv = crate::mcp::backend::spawn_args(&cfg, &|var| std::env::var(var).ok());
        assert!(argv.contains(&"Authorization:${VELOX_GITHUB_AUTH_HEADER}".to_string()));
        assert!(argv.iter().all(|a| !a.contains("ghp_SECRET") && !a.contains("Bearer")));

        // Holds for every catalog entry: no secret value ever lands in argv.
        for e in builtin_catalog() {
            let secret_values: FieldValues = e
                .fields
                .iter()
                .map(|f| (f.key.clone(), format!("SECRET-{}", f.key)))
                .collect();
            let cfg = backend_config_revealed(&e, &secret_values, &[], &|k| secret_values.get(k).cloned());
            let argv = crate::mcp::backend::spawn_args(&cfg, &|var| std::env::var(var).ok());
            for f in e.fields.iter().filter(|f| f.is_secret()) {
                let v = format!("SECRET-{}", f.key);
                assert!(argv.iter().all(|a| !a.contains(&v)), "{}: {} in argv", e.id, f.key);
            }
        }
    }

    #[test]
    fn optional_empty_field_drops_its_env_entry() {
        let c7 = entry("context7");
        let cfg = backend_config(&c7, &FieldValues::new(), &[]);
        assert!(cfg.env.is_empty());
        // A stored secret keeps the reference even with an empty input.
        let cfg = backend_config(&c7, &FieldValues::new(), &["apiKey".to_string()]);
        assert_eq!(
            cfg.env["CONTEXT7_API_KEY"],
            "${secret:velox/connector/context7/apiKey}"
        );
    }

    #[test]
    fn folder_field_is_an_argument_and_must_exist() {
        let fs = entry("filesystem");
        let dir = std::env::temp_dir();
        let values = FieldValues::from([(
            "folder".to_string(),
            dir.to_string_lossy().into_owned(),
        )]);
        validate_fields(&fs, &values, &[]).unwrap();
        let cfg = backend_config(&fs, &values, &[]);
        assert_eq!(cfg.args.last().unwrap(), &dir.to_string_lossy().into_owned());

        let missing = FieldValues::from([(
            "folder".to_string(),
            "C:\\definitely\\not\\here-velox".to_string(),
        )]);
        assert!(validate_fields(&fs, &missing, &[]).is_err());
        assert!(validate_fields(&fs, &FieldValues::new(), &[]).is_err());
    }

    #[test]
    fn validation_rejects_unknown_fields_and_multiline_values() {
        let pg = entry("postgres");
        let bad = FieldValues::from([("nope".to_string(), "x".to_string())]);
        assert!(validate_fields(&pg, &bad, &[]).is_err());
        let multi = FieldValues::from([("databaseUri".to_string(), "a\nb".to_string())]);
        assert!(validate_fields(&pg, &multi, &[]).is_err());
        // Required secret already stored: may stay empty.
        validate_fields(&pg, &FieldValues::new(), &["databaseUri".to_string()]).unwrap();
        assert!(validate_fields(&pg, &FieldValues::new(), &[]).is_err());
    }

    #[test]
    fn display_command_masks_nothing_secret_and_shows_the_package() {
        let pg = entry("postgres");
        let values = FieldValues::from([(
            "databaseUri".to_string(),
            "postgresql://u:pw@h/db".to_string(),
        )]);
        let shown = display_command(&pg);
        assert!(!values.is_empty());
        assert_eq!(
            display_command(&entry("filesystem")),
            "npx -y @modelcontextprotocol/server-filesystem {folder}"
        );
        assert_eq!(shown, "uvx postgres-mcp --access-mode=restricted");
        assert!(!shown.contains("pw"));
    }

    #[test]
    fn ids_are_url_and_config_safe() {
        assert!(is_valid_id("github"));
        assert!(is_valid_id("my-db-2"));
        assert!(!is_valid_id("My DB"));
        assert!(!is_valid_id("../x"));
        assert!(!is_valid_id(""));
        assert!(!is_valid_id("-x"));
    }
}
