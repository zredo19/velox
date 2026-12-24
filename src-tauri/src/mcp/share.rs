//! Moves stdio MCP servers from Claude Code configs behind the Velox gateway and back.
//!
//! - **Detect:** user-scope `mcpServers` in `~/.claude.json` and every
//!   `~/.claude-<profile>/.claude.json`.
//! - **Share** (explicit user action only): dated backup of the agent config, a record of the
//!   original entry in `mcp-shared.json`, the backend added to `backends.json`, and the entry
//!   rewritten to `{"type":"http","url":"http://127.0.0.1:<port>/mcp/<backend>"}`. Every write
//!   is atomic (temp file + rename) and keeps key order (`serde_json/preserve_order`).
//! - **Restore:** puts the recorded original entry back exactly as it was, at the same position.
//!
//! Every location is a parameter (`SharePaths`) so tests run against a temporary HOME.

use crate::domain::agent::claude_profile_names;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::mcp::config::McpBackendConfig;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// One share/restore at a time: each is a read-modify-write of up to three files.
static SHARE_LOCK: Mutex<()> = Mutex::new(());

/// Where share/restore read and write.
#[derive(Debug, Clone)]
pub struct SharePaths {
    /// The user's home: Claude configs are `home/.claude.json` and `home/.claude-<p>/.claude.json`.
    pub home: PathBuf,
    /// The gateway's `backends.json`.
    pub backends_path: PathBuf,
    /// Velox's record of shared entries (`%APPDATA%\velox\mcp-shared.json`).
    pub registry_path: PathBuf,
    pub gateway_port: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum McpShareState {
    /// Each agent session starts its own copy of the server.
    Local,
    /// The agent config points at the Velox gateway, which runs one shared copy.
    Shared,
}

/// A stdio MCP server found in an agent config (as the UI shows it).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedMcpServer {
    /// Key in `mcpServers`.
    pub name: String,
    pub config_path: String,
    /// Claude profile (`None`: the default `~/.claude.json`).
    pub profile: Option<String>,
    pub command: String,
    pub args: Vec<String>,
    pub state: McpShareState,
    /// Gateway backend serving it, when shared.
    pub backend: Option<String>,
    /// Estimated copies running right now (local only; a shared server runs once).
    pub running_instances: usize,
    /// Estimated RAM of those copies, or of the gateway's shared copy.
    pub memory_mb: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct ShareRecord {
    config_path: String,
    name: String,
    backend: String,
    /// The entry exactly as it was before sharing.
    original: Value,
    /// Whether Velox created the backend (and may remove it once nothing uses it).
    created_backend: bool,
    shared_at: String,
    backup_path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ShareRegistry {
    #[serde(default)]
    entries: Vec<ShareRecord>,
}

/// Result of a share: the gateway backend and the backup taken first.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareOutcome {
    pub backend: String,
    pub backup_path: String,
}

/// Claude Code config files with user-scope MCP servers: `(profile, path)`.
pub fn claude_config_files(home: &Path) -> Vec<(Option<String>, PathBuf)> {
    let mut files = Vec::new();
    let default = home.join(".claude.json");
    if default.is_file() {
        files.push((None, default));
    }
    for profile in claude_profile_names(home) {
        let path = home.join(format!(".claude-{profile}")).join(".claude.json");
        if path.is_file() {
            files.push((Some(profile), path));
        }
    }
    files
}

/// Client-side limit of a shared entry: just above the gateway's default `timeoutMs`.
const SHARED_CLIENT_TIMEOUT_MS: u64 = 130_000;

pub fn gateway_url(port: u16, backend: &str) -> String {
    format!("http://127.0.0.1:{port}/mcp/{backend}")
}

/// Lists stdio servers (local or shared through Velox). RAM fields are left at zero: see
/// `estimate_memory`.
pub fn detect_servers(paths: &SharePaths) -> VeloxResult<Vec<DetectedMcpServer>> {
    let registry = load_registry(&paths.registry_path)?;
    let mut found = Vec::new();
    for (profile, path) in claude_config_files(&paths.home) {
        let root = match read_json(&path) {
            Ok(root) => root,
            Err(err) => {
                tracing::warn!(%err, path = %path.display(), "Skipping unreadable Claude config");
                continue;
            }
        };
        let Some(servers) = root.get("mcpServers").and_then(Value::as_object) else {
            continue;
        };
        let config_path = path.to_string_lossy().into_owned();
        for (name, entry) in servers {
            if let Some((command, args)) = stdio_command(entry) {
                found.push(DetectedMcpServer {
                    name: name.clone(),
                    config_path: config_path.clone(),
                    profile: profile.clone(),
                    command,
                    args,
                    state: McpShareState::Local,
                    backend: None,
                    running_instances: 0,
                    memory_mb: 0.0,
                });
                continue;
            }
            let Some(record) = find_record(&registry, &path, name) else {
                continue;
            };
            if !points_at_backend(entry, paths.gateway_port, &record.backend) {
                continue;
            }
            let (command, args) = stdio_command(&record.original).unwrap_or_default();
            found.push(DetectedMcpServer {
                name: name.clone(),
                config_path: config_path.clone(),
                profile: profile.clone(),
                command,
                args,
                state: McpShareState::Shared,
                backend: Some(record.backend.clone()),
                running_instances: 0,
                memory_mb: 0.0,
            });
        }
    }
    Ok(found)
}

/// Moves `mcpServers[name]` of `config_path` behind the gateway. The caller reloads the
/// gateway's backends afterwards.
pub fn share_server(
    paths: &SharePaths,
    config_path: &Path,
    name: &str,
) -> VeloxResult<ShareOutcome> {
    let _lock = SHARE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let config_path = known_config_file(&paths.home, config_path)?;

    let (mut root, trailing_newline) = read_json_with_newline(&config_path)?;
    let original = mcp_entry(&root, name)?.clone();
    let Some((command, args)) = stdio_command(&original) else {
        return Err(VeloxError::InvalidInput(format!(
            "MCP server '{name}' is not a stdio server"
        )));
    };
    let env = string_map(original.get("env"));

    // Choose the backend: reuse an identical one (the same server in two profiles runs once).
    let mut registry = load_registry(&paths.registry_path)?;
    let mut backends_root = read_json_or_empty(&paths.backends_path)?;
    let wanted = McpBackendConfig {
        command,
        args,
        cwd: None,
        env,
        idle_ms: default_backend_config().idle_ms,
        timeout_ms: default_backend_config().timeout_ms,
    };
    let backends = backends_object(&mut backends_root)?;
    let (backend, existing) = pick_backend_name(backends, &sanitize_backend_name(name), &wanted);
    let created_backend = match existing {
        // Created by Velox for another entry: still Velox's to clean up.
        Some(_) => registry
            .entries
            .iter()
            .any(|r| r.backend == backend && r.created_backend),
        None => true,
    };

    // 1. Backup before touching anything.
    let backup_path = backup_file(&config_path)?;

    // 2. Record the original entry (a stale record for the same entry is replaced).
    let config_key = config_path.to_string_lossy().into_owned();
    registry
        .entries
        .retain(|r| !(same_path(Path::new(&r.config_path), &config_path) && r.name == name));
    registry.entries.push(ShareRecord {
        config_path: config_key,
        name: name.to_string(),
        backend: backend.clone(),
        original: original.clone(),
        created_backend,
        shared_at: Utc::now().to_rfc3339(),
        backup_path: backup_path.to_string_lossy().into_owned(),
    });
    save_registry(&paths.registry_path, &registry)?;

    // 3. Add the backend to backends.json.
    if existing.is_none() {
        backends.insert(backend.clone(), serde_json::to_value(&wanted)?);
        write_json_atomic(&paths.backends_path, &backends_root, true)?;
    }

    // 4. Point the agent at the gateway (re-read right before writing: Claude Code rewrites
    //    this file often, and the window must stay as short as possible).
    let rewrite = (|| -> VeloxResult<()> {
        let (fresh, fresh_newline) = read_json_with_newline(&config_path)?;
        if mcp_entry(&fresh, name)? != &original {
            return Err(VeloxError::Config(format!(
                "MCP server '{name}' changed while sharing; nothing was rewritten"
            )));
        }
        root = fresh;
        let url = gateway_url(paths.gateway_port, &backend);
        // Without `timeout` Claude Code drops an HTTP call after one minute; let the gateway,
        // which knows the server's own limit, decide.
        let entry = json!({ "type": "http", "url": url, "timeout": SHARED_CLIENT_TIMEOUT_MS });
        set_mcp_entry(&mut root, name, entry)?;
        write_json_atomic(&config_path, &root, fresh_newline || trailing_newline)
    })();
    if let Err(err) = rewrite {
        // Undo the record (and the backend if it was new) so the state stays consistent.
        registry
            .entries
            .retain(|r| !(same_path(Path::new(&r.config_path), &config_path) && r.name == name));
        let _ = save_registry(&paths.registry_path, &registry);
        if existing.is_none() {
            if let Ok(mut b) = read_json_or_empty(&paths.backends_path) {
                if let Ok(obj) = backends_object(&mut b) {
                    obj.shift_remove(&backend);
                    let _ = write_json_atomic(&paths.backends_path, &b, true);
                }
            }
        }
        return Err(err);
    }

    Ok(ShareOutcome {
        backend,
        backup_path: backup_path.to_string_lossy().into_owned(),
    })
}

/// Puts the original entry back, exactly as recorded. The caller reloads the gateway.
pub fn restore_server(paths: &SharePaths, config_path: &Path, name: &str) -> VeloxResult<()> {
    let _lock = SHARE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let config_path = known_config_file(&paths.home, config_path)?;
    let mut registry = load_registry(&paths.registry_path)?;
    let record = find_record(&registry, &config_path, name)
        .cloned()
        .ok_or_else(|| {
            VeloxError::InvalidInput(format!("MCP server '{name}' was not shared by Velox"))
        })?;

    let (mut root, trailing_newline) = read_json_with_newline(&config_path)?;
    let current = root.get("mcpServers").and_then(|s| s.get(name)).cloned();
    match current {
        Some(entry) if entry == record.original => {} // already restored (e.g. by hand)
        Some(entry) if points_at_backend(&entry, paths.gateway_port, &record.backend) => {
            backup_file(&config_path)?;
            set_mcp_entry(&mut root, name, record.original.clone())?;
            write_json_atomic(&config_path, &root, trailing_newline)?;
        }
        _ => {
            return Err(VeloxError::Config(format!(
                "MCP server '{name}' was edited after sharing; restore it by hand from {}",
                record.backup_path
            )));
        }
    }

    registry
        .entries
        .retain(|r| !(same_path(Path::new(&r.config_path), &config_path) && r.name == name));
    save_registry(&paths.registry_path, &registry)?;

    let still_used = registry.entries.iter().any(|r| r.backend == record.backend);
    if record.created_backend && !still_used {
        let mut backends_root = read_json_or_empty(&paths.backends_path)?;
        let backends = backends_object(&mut backends_root)?;
        if backends.shift_remove(&record.backend).is_some() {
            write_json_atomic(&paths.backends_path, &backends_root, true)?;
        }
    }
    Ok(())
}

/* ---- RAM estimate ------------------------------------------------------------------------ */

/// A process as seen by the RAM estimate.
#[derive(Debug, Clone)]
pub struct ProcessInfo {
    pub pid: u32,
    pub parent: Option<u32>,
    pub exe_stem: String,
    pub cmd: Vec<String>,
    pub memory_mb: f64,
}

/// Fills `running_instances`/`memory_mb` for local servers: processes whose command line runs
/// the server (same program and arguments, or its most specific argument for launchers such
/// as `npx`/`uvx`), plus all their descendants. `exclude` holds the gateway's own processes.
pub fn estimate_memory(
    servers: &mut [DetectedMcpServer],
    processes: &[ProcessInfo],
    exclude: &[u32],
) {
    let mut children: HashMap<u32, Vec<usize>> = HashMap::new();
    for (idx, p) in processes.iter().enumerate() {
        if let Some(parent) = p.parent {
            children.entry(parent).or_default().push(idx);
        }
    }
    let parent_of: HashMap<u32, Option<u32>> =
        processes.iter().map(|p| (p.pid, p.parent)).collect();
    // The gateway's processes and everything they started.
    let excluded = subtree_pids(processes, &children, exclude);

    for server in servers
        .iter_mut()
        .filter(|s| s.state == McpShareState::Local)
    {
        let matched: Vec<usize> = processes
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                !excluded.contains(&p.pid) && process_runs(p, &server.command, &server.args)
            })
            .map(|(i, _)| i)
            .collect();
        let matched_pids: Vec<u32> = matched.iter().map(|&i| processes[i].pid).collect();
        // A launcher and the server it starts both match: count each tree once, from its root.
        let roots: Vec<u32> = matched_pids
            .iter()
            .copied()
            .filter(|&pid| !has_ancestor_in(&parent_of, pid, &matched_pids))
            .collect();
        let tree = subtree_pids(processes, &children, &roots);
        let total: f64 = processes
            .iter()
            .filter(|p| tree.contains(&p.pid) && !excluded.contains(&p.pid))
            .map(|p| p.memory_mb)
            .sum();
        server.running_instances = roots.len();
        server.memory_mb = (total * 10.0).round() / 10.0;
    }
}

/// `roots` plus all their descendants.
fn subtree_pids(
    processes: &[ProcessInfo],
    children: &HashMap<u32, Vec<usize>>,
    roots: &[u32],
) -> std::collections::HashSet<u32> {
    let mut seen = std::collections::HashSet::new();
    let mut stack: Vec<u32> = roots.to_vec();
    while let Some(pid) = stack.pop() {
        if !seen.insert(pid) {
            continue;
        }
        if let Some(kids) = children.get(&pid) {
            stack.extend(kids.iter().map(|&i| processes[i].pid));
        }
    }
    seen
}

fn has_ancestor_in(parent_of: &HashMap<u32, Option<u32>>, pid: u32, set: &[u32]) -> bool {
    let mut parent = parent_of.get(&pid).copied().flatten();
    // Bounded: PIDs get reused, so a parent chain can loop.
    for _ in 0..64 {
        let Some(p) = parent else {
            return false;
        };
        if set.contains(&p) {
            return true;
        }
        parent = parent_of.get(&p).copied().flatten();
    }
    false
}

/// Every process with its command line and RAM (working set), for `estimate_memory`.
pub fn snapshot_processes() -> Vec<ProcessInfo> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_memory()
            .with_cmd(UpdateKind::Always),
    );
    sys.processes()
        .values()
        .map(|p| ProcessInfo {
            pid: p.pid().as_u32(),
            parent: p.parent().map(|pp| pp.as_u32()),
            exe_stem: Path::new(p.name())
                .file_stem()
                .map(|s| s.to_string_lossy().to_lowercase())
                .unwrap_or_default(),
            cmd: p
                .cmd()
                .iter()
                .map(|s| s.to_string_lossy().into_owned())
                .collect(),
            memory_mb: p.memory() as f64 / 1_048_576.0,
        })
        .collect()
}

fn program_stem(command: &str) -> String {
    Path::new(command)
        .file_stem()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

/// The most specific argument: the last one that is not a flag (`-m winhands` → `winhands`).
fn distinctive_arg(args: &[String]) -> Option<&str> {
    args.iter()
        .rev()
        .map(String::as_str)
        .find(|a| !a.starts_with('-') && a.len() >= 3)
}

fn process_runs(p: &ProcessInfo, command: &str, args: &[String]) -> bool {
    let cmd_args: Vec<String> = p.cmd.iter().skip(1).map(|a| a.to_lowercase()).collect();
    let wanted: Vec<String> = args.iter().map(|a| a.to_lowercase()).collect();
    if p.exe_stem == program_stem(command) {
        if wanted.is_empty() {
            return true;
        }
        if cmd_args
            .windows(wanted.len())
            .any(|w| w == wanted.as_slice())
        {
            return true;
        }
    }
    // Launchers (npx, uvx, cmd /c) start a different program: look for the package/module.
    match distinctive_arg(args) {
        Some(token) => {
            let token = token.to_lowercase();
            cmd_args
                .iter()
                .any(|a| a == &token || a.ends_with(&format!("/{token}")))
        }
        None => false,
    }
}

/* ---- Helpers ----------------------------------------------------------------------------- */

fn default_backend_config() -> McpBackendConfig {
    serde_json::from_value(json!({ "command": "" })).expect("defaults deserialize")
}

/// `(command, args)` when `entry` is a stdio server (`type` absent or `"stdio"`).
fn stdio_command(entry: &Value) -> Option<(String, Vec<String>)> {
    let obj = entry.as_object()?;
    match obj.get("type").and_then(Value::as_str) {
        None | Some("stdio") => {}
        Some(_) => return None,
    }
    let command = obj.get("command")?.as_str()?.to_string();
    let args = obj
        .get("args")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| v.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    Some((command, args))
}

fn string_map(value: Option<&Value>) -> HashMap<String, String> {
    value
        .and_then(Value::as_object)
        .map(|o| {
            o.iter()
                .map(|(k, v)| {
                    let s = v
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| v.to_string());
                    (k.clone(), s)
                })
                .collect()
        })
        .unwrap_or_default()
}

fn points_at_backend(entry: &Value, port: u16, backend: &str) -> bool {
    entry.get("url").and_then(Value::as_str) == Some(gateway_url(port, backend).as_str())
}

/// Backend names become URL path segments: keep `[A-Za-z0-9._-]`.
fn sanitize_backend_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.trim_matches('-').is_empty() {
        "mcp".to_string()
    } else {
        cleaned
    }
}

/// Reuses `base` when it already runs the same command, otherwise the first free `base-N`.
fn pick_backend_name(
    backends: &Map<String, Value>,
    base: &str,
    wanted: &McpBackendConfig,
) -> (String, Option<McpBackendConfig>) {
    for n in 1.. {
        let candidate = if n == 1 {
            base.to_string()
        } else {
            format!("{base}-{n}")
        };
        match backends.get(&candidate) {
            None => return (candidate, None),
            Some(raw) => {
                if let Ok(existing) = serde_json::from_value::<McpBackendConfig>(raw.clone()) {
                    if existing.command == wanted.command
                        && existing.args == wanted.args
                        && existing.env == wanted.env
                        && existing.cwd == wanted.cwd
                    {
                        return (candidate, Some(existing));
                    }
                }
            }
        }
    }
    unreachable!("an unbounded range always yields a free name")
}

fn find_record<'a>(
    registry: &'a ShareRegistry,
    path: &Path,
    name: &str,
) -> Option<&'a ShareRecord> {
    registry
        .entries
        .iter()
        .find(|r| r.name == name && same_path(Path::new(&r.config_path), path))
}

pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        let s = p.to_string_lossy().replace('/', "\\");
        if cfg!(windows) {
            s.to_lowercase()
        } else {
            s
        }
    };
    norm(a) == norm(b)
}

/// Only the detected Claude config files may be rewritten: the path comes from the UI.
fn known_config_file(home: &Path, requested: &Path) -> VeloxResult<PathBuf> {
    claude_config_files(home)
        .into_iter()
        .map(|(_, p)| p)
        .find(|p| same_path(p, requested))
        .ok_or_else(|| {
            VeloxError::InvalidInput(format!(
                "{} is not a Claude Code config file",
                requested.display()
            ))
        })
}

fn mcp_entry<'a>(root: &'a Value, name: &str) -> VeloxResult<&'a Value> {
    root.get("mcpServers")
        .and_then(|s| s.get(name))
        .ok_or_else(|| VeloxError::InvalidInput(format!("MCP server '{name}' not found")))
}

/// Replaces the value in place, so the entry keeps its position among the other servers.
fn set_mcp_entry(root: &mut Value, name: &str, entry: Value) -> VeloxResult<()> {
    let servers = root
        .get_mut("mcpServers")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| VeloxError::Config("mcpServers is not an object".to_string()))?;
    servers.insert(name.to_string(), entry);
    Ok(())
}

pub(crate) fn backends_object(root: &mut Value) -> VeloxResult<&mut Map<String, Value>> {
    let obj = root
        .as_object_mut()
        .ok_or_else(|| VeloxError::Config("backends.json is not an object".to_string()))?;
    obj.entry("backends")
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(|| VeloxError::Config("backends.json: backends is not an object".to_string()))
}

fn read_json(path: &Path) -> VeloxResult<Value> {
    Ok(read_json_with_newline(path)?.0)
}

pub(crate) fn read_json_with_newline(path: &Path) -> VeloxResult<(Value, bool)> {
    let raw = std::fs::read_to_string(path)?;
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let value = serde_json::from_str(raw)?;
    Ok((value, raw.ends_with('\n')))
}

pub(crate) fn read_json_or_empty(path: &Path) -> VeloxResult<Value> {
    if !path.is_file() {
        return Ok(json!({}));
    }
    let raw = std::fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok(json!({}));
    }
    read_json(path)
}

fn load_registry(path: &Path) -> VeloxResult<ShareRegistry> {
    if !path.is_file() {
        return Ok(ShareRegistry::default());
    }
    Ok(serde_json::from_str(&std::fs::read_to_string(path)?)?)
}

fn save_registry(path: &Path, registry: &ShareRegistry) -> VeloxResult<()> {
    write_json_atomic(path, &serde_json::to_value(registry)?, true)
}

/// Copies `path` to `path.velox-backup-YYYYMMDD-HHMMSS` (with a suffix if that exists).
pub(crate) fn backup_file(path: &Path) -> VeloxResult<PathBuf> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "config.json".to_string());
    let mut backup = path.with_file_name(format!("{file_name}.velox-backup-{stamp}"));
    let mut n = 2;
    while backup.exists() {
        backup = path.with_file_name(format!("{file_name}.velox-backup-{stamp}-{n}"));
        n += 1;
    }
    std::fs::copy(path, &backup)?;
    Ok(backup)
}

/// Pretty JSON (2 spaces, like Claude Code writes it) via a temp file and a rename.
pub(crate) fn write_json_atomic(path: &Path, value: &Value, trailing_newline: bool) -> VeloxResult<()> {
    let mut text = serde_json::to_string_pretty(value)?;
    if trailing_newline {
        text.push('\n');
    }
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
    // Another process may hold the file open for a moment (Claude Code reads it often).
    let mut last_err = None;
    for attempt in 0..5 {
        match std::fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                std::thread::sleep(std::time::Duration::from_millis(40 * (attempt + 1)));
            }
        }
    }
    let _ = std::fs::remove_file(&tmp);
    Err(last_err
        .map(VeloxError::Io)
        .unwrap_or_else(|| VeloxError::Config(format!("could not replace {}", path.display()))))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A temp HOME with a default config and a `trabajo` profile, shaped like real ones.
    struct TempHome {
        dir: PathBuf,
        paths: SharePaths,
    }

    impl TempHome {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("velox-share-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(dir.join(".claude")).unwrap();
            std::fs::create_dir_all(dir.join(".claude-trabajo")).unwrap();
            // claude_profile_names wants something that looks like a Claude config dir.
            std::fs::write(dir.join(".claude-trabajo").join("settings.json"), "{}").unwrap();
            let paths = SharePaths {
                home: dir.clone(),
                backends_path: dir.join("velox").join("mcp-backends.json"),
                registry_path: dir.join("velox").join("mcp-shared.json"),
                gateway_port: 43111,
            };
            Self { dir, paths }
        }

        fn default_config(&self) -> PathBuf {
            self.dir.join(".claude.json")
        }

        fn profile_config(&self) -> PathBuf {
            self.dir.join(".claude-trabajo").join(".claude.json")
        }
    }

    impl Drop for TempHome {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    const DEFAULT_CONFIG: &str = r#"{
  "numStartups": 42,
  "theme": "dark",
  "mcpServers": {
    "velox-team": {
      "type": "http",
      "url": "http://127.0.0.1:43111/mcp/velox-team"
    },
    "winhands": {
      "type": "stdio",
      "command": "C:\\Users\\dev\\python.exe",
      "args": [
        "-m",
        "winhands"
      ],
      "env": {}
    },
    "github": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-github"
      ],
      "env": {
        "GITHUB_TOKEN": "${GITHUB_TOKEN}"
      }
    }
  },
  "autoUpdates": false,
  "projects": {
    "C:\\work": {
      "mcpServers": {}
    }
  }
}"#;

    const PROFILE_CONFIG: &str = r#"{
  "zeta": 1,
  "mcpServers": {
    "winhands": {
      "type": "stdio",
      "command": "C:\\Users\\dev\\python.exe",
      "args": [
        "-m",
        "winhands"
      ],
      "env": {}
    }
  },
  "alpha": 2
}
"#;

    fn setup() -> TempHome {
        let home = TempHome::new();
        std::fs::write(home.default_config(), DEFAULT_CONFIG).unwrap();
        std::fs::write(home.profile_config(), PROFILE_CONFIG).unwrap();
        home
    }

    fn backups_of(path: &Path) -> Vec<PathBuf> {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(&format!("{name}.velox-backup-"))
            })
            .collect()
    }

    #[test]
    fn detects_stdio_servers_in_default_and_profile_configs() {
        let home = setup();
        let found = detect_servers(&home.paths).unwrap();
        let names: Vec<(Option<String>, String)> = found
            .iter()
            .map(|s| (s.profile.clone(), s.name.clone()))
            .collect();
        assert_eq!(
            names,
            vec![
                (None, "winhands".to_string()),
                (None, "github".to_string()),
                (Some("trabajo".to_string()), "winhands".to_string()),
            ]
        );
        assert!(found.iter().all(|s| s.state == McpShareState::Local));
        assert_eq!(found[0].args, vec!["-m", "winhands"]);
    }

    #[test]
    fn untouched_config_round_trips_byte_for_byte() {
        // preserve_order + 2-space pretty printing reproduce what Claude Code writes.
        let home = setup();
        let (value, newline) = read_json_with_newline(&home.default_config()).unwrap();
        let mut text = serde_json::to_string_pretty(&value).unwrap();
        if newline {
            text.push('\n');
        }
        assert_eq!(text, DEFAULT_CONFIG);
    }

    #[test]
    fn share_then_restore_leaves_the_config_exactly_as_it_was() {
        let home = setup();
        let config = home.default_config();

        let outcome = share_server(&home.paths, &config, "winhands").unwrap();
        assert_eq!(outcome.backend, "winhands");
        assert_eq!(backups_of(&config).len(), 1);
        assert_eq!(
            std::fs::read_to_string(&outcome.backup_path).unwrap(),
            DEFAULT_CONFIG
        );

        // The entry now points at the gateway, at the same position; nothing else moved.
        let shared: Value =
            serde_json::from_str(&std::fs::read_to_string(&config).unwrap()).unwrap();
        let servers: Vec<&String> = shared["mcpServers"].as_object().unwrap().keys().collect();
        assert_eq!(servers, vec!["velox-team", "winhands", "github"]);
        assert_eq!(
            shared["mcpServers"]["winhands"],
            json!({"type":"http","url":"http://127.0.0.1:43111/mcp/winhands",
                "timeout": SHARED_CLIENT_TIMEOUT_MS})
        );
        let top: Vec<&String> = shared.as_object().unwrap().keys().collect();
        assert_eq!(
            top,
            vec![
                "numStartups",
                "theme",
                "mcpServers",
                "autoUpdates",
                "projects"
            ]
        );

        // backends.json has the stdio command.
        let backends = crate::mcp::config::load_backends_config(&home.paths.backends_path).unwrap();
        let b = &backends.backends["winhands"];
        assert_eq!(b.command, "C:\\Users\\dev\\python.exe");
        assert_eq!(b.args, vec!["-m", "winhands"]);

        let detected = detect_servers(&home.paths).unwrap();
        let w = detected
            .iter()
            .find(|s| s.name == "winhands" && s.profile.is_none())
            .unwrap();
        assert_eq!(w.state, McpShareState::Shared);
        assert_eq!(w.backend.as_deref(), Some("winhands"));
        assert_eq!(w.command, "C:\\Users\\dev\\python.exe");

        restore_server(&home.paths, &config, "winhands").unwrap();
        assert_eq!(std::fs::read_to_string(&config).unwrap(), DEFAULT_CONFIG);
        let backends = crate::mcp::config::load_backends_config(&home.paths.backends_path).unwrap();
        assert!(
            backends.backends.is_empty(),
            "unused Velox backend is removed"
        );
        assert!(detect_servers(&home.paths)
            .unwrap()
            .iter()
            .all(|s| s.state == McpShareState::Local));
    }

    #[test]
    fn same_server_in_two_profiles_shares_one_backend() {
        let home = setup();
        let a = share_server(&home.paths, &home.default_config(), "winhands").unwrap();
        let b = share_server(&home.paths, &home.profile_config(), "winhands").unwrap();
        assert_eq!(a.backend, b.backend);
        let backends = crate::mcp::config::load_backends_config(&home.paths.backends_path).unwrap();
        assert_eq!(backends.backends.len(), 1);

        // Restoring one profile keeps the backend for the other.
        restore_server(&home.paths, &home.default_config(), "winhands").unwrap();
        let backends = crate::mcp::config::load_backends_config(&home.paths.backends_path).unwrap();
        assert_eq!(backends.backends.len(), 1);

        restore_server(&home.paths, &home.profile_config(), "winhands").unwrap();
        assert_eq!(
            std::fs::read_to_string(home.profile_config()).unwrap(),
            PROFILE_CONFIG
        );
        let backends = crate::mcp::config::load_backends_config(&home.paths.backends_path).unwrap();
        assert!(backends.backends.is_empty());
    }

    #[test]
    fn different_command_with_the_same_name_gets_its_own_backend() {
        let home = setup();
        std::fs::create_dir_all(home.paths.backends_path.parent().unwrap()).unwrap();
        std::fs::write(
            &home.paths.backends_path,
            r#"{"backends":{"winhands":{"command":"other.exe","idleMs":5000}},"extra":true}"#,
        )
        .unwrap();
        let outcome = share_server(&home.paths, &home.default_config(), "winhands").unwrap();
        assert_eq!(outcome.backend, "winhands-2");

        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(&home.paths.backends_path).unwrap())
                .unwrap();
        assert_eq!(
            raw["extra"],
            json!(true),
            "unknown keys in backends.json survive"
        );
        assert_eq!(raw["backends"]["winhands"]["command"], json!("other.exe"));

        restore_server(&home.paths, &home.default_config(), "winhands").unwrap();
        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(&home.paths.backends_path).unwrap())
                .unwrap();
        assert!(raw["backends"].get("winhands-2").is_none());
        assert_eq!(raw["backends"]["winhands"]["command"], json!("other.exe"));
    }

    #[test]
    fn preexisting_identical_backend_is_reused_and_never_removed() {
        let home = setup();
        std::fs::create_dir_all(home.paths.backends_path.parent().unwrap()).unwrap();
        std::fs::write(
            &home.paths.backends_path,
            r#"{"backends":{"winhands":{"command":"C:\\Users\\dev\\python.exe","args":["-m","winhands"]}}}"#,
        )
        .unwrap();
        let outcome = share_server(&home.paths, &home.default_config(), "winhands").unwrap();
        assert_eq!(outcome.backend, "winhands");
        restore_server(&home.paths, &home.default_config(), "winhands").unwrap();
        let backends = crate::mcp::config::load_backends_config(&home.paths.backends_path).unwrap();
        assert!(
            backends.backends.contains_key("winhands"),
            "user's backend stays"
        );
    }

    #[test]
    fn refuses_unknown_files_non_stdio_entries_and_edited_entries() {
        let home = setup();
        let outside = home.dir.join("other.json");
        std::fs::write(&outside, DEFAULT_CONFIG).unwrap();
        assert!(share_server(&home.paths, &outside, "winhands").is_err());
        assert!(share_server(&home.paths, &home.default_config(), "velox-team").is_err());
        assert!(share_server(&home.paths, &home.default_config(), "missing").is_err());
        assert!(restore_server(&home.paths, &home.default_config(), "winhands").is_err());

        // If the user edits the shared entry, restore refuses instead of clobbering it.
        share_server(&home.paths, &home.default_config(), "winhands").unwrap();
        let mut root = read_json(&home.default_config()).unwrap();
        set_mcp_entry(
            &mut root,
            "winhands",
            json!({"type":"http","url":"http://elsewhere"}),
        )
        .unwrap();
        write_json_atomic(&home.default_config(), &root, false).unwrap();
        let err = restore_server(&home.paths, &home.default_config(), "winhands").unwrap_err();
        assert!(err.to_string().contains("edited after sharing"), "{err}");
    }

    #[test]
    fn reverted_entry_shows_as_local_and_can_be_shared_again() {
        // Claude Code may write back its in-memory config and undo the share.
        let home = setup();
        share_server(&home.paths, &home.default_config(), "winhands").unwrap();
        std::fs::write(home.default_config(), DEFAULT_CONFIG).unwrap();

        let detected = detect_servers(&home.paths).unwrap();
        let w = detected
            .iter()
            .find(|s| s.name == "winhands" && s.profile.is_none())
            .unwrap();
        assert_eq!(w.state, McpShareState::Local);

        share_server(&home.paths, &home.default_config(), "winhands").unwrap();
        let registry = load_registry(&home.paths.registry_path).unwrap();
        assert_eq!(registry.entries.len(), 1);
    }

    #[test]
    fn sanitizes_backend_names_for_urls() {
        assert_eq!(sanitize_backend_name("my server/1"), "my-server-1");
        assert_eq!(sanitize_backend_name("a.b_c-d"), "a.b_c-d");
        assert_eq!(sanitize_backend_name("///"), "mcp");
    }

    fn proc(pid: u32, parent: Option<u32>, exe: &str, cmd: &[&str], mb: f64) -> ProcessInfo {
        ProcessInfo {
            pid,
            parent,
            exe_stem: exe.to_string(),
            cmd: cmd.iter().map(|s| s.to_string()).collect(),
            memory_mb: mb,
        }
    }

    fn local(name: &str, command: &str, args: &[&str]) -> DetectedMcpServer {
        DetectedMcpServer {
            name: name.to_string(),
            config_path: String::new(),
            profile: None,
            command: command.to_string(),
            args: args.iter().map(|s| s.to_string()).collect(),
            state: McpShareState::Local,
            backend: None,
            running_instances: 0,
            memory_mb: 0.0,
        }
    }

    #[test]
    fn estimates_ram_per_server_including_child_processes() {
        let processes = vec![
            // Three Claude tabs, each with its own winhands (venv launcher + real python).
            proc(
                10,
                Some(1),
                "python",
                &["C:\\v\\python.exe", "-m", "winhands"],
                4.0,
            ),
            proc(
                11,
                Some(10),
                "python",
                &["C:\\base\\python.exe", "-m", "winhands"],
                400.0,
            ),
            proc(
                20,
                Some(2),
                "python",
                &["python.exe", "-m", "winhands"],
                4.0,
            ),
            proc(
                21,
                Some(20),
                "python",
                &["python.exe", "-m", "winhands"],
                410.0,
            ),
            proc(
                30,
                Some(3),
                "python",
                &["python.exe", "-m", "winhands"],
                420.0,
            ),
            // npx launcher → node server.
            proc(
                40,
                Some(1),
                "node",
                &[
                    "node",
                    "npx-cli.js",
                    "-y",
                    "@modelcontextprotocol/server-github",
                ],
                50.0,
            ),
            proc(
                41,
                Some(40),
                "node",
                &["node", "C:\\cache\\server-github\\dist\\index.js"],
                60.0,
            ),
            // The gateway's shared copy is not counted as a local instance.
            proc(
                50,
                Some(99),
                "python",
                &["python.exe", "-m", "winhands"],
                400.0,
            ),
            proc(
                51,
                Some(50),
                "python",
                &["python.exe", "-m", "winhands"],
                300.0,
            ),
            // Unrelated python.
            proc(60, Some(1), "python", &["python.exe", "script.py"], 30.0),
        ];
        let mut servers = vec![
            local(
                "winhands",
                "C:\\Users\\dev\\python.exe",
                &["-m", "winhands"],
            ),
            local(
                "github",
                "npx",
                &["-y", "@modelcontextprotocol/server-github"],
            ),
        ];
        estimate_memory(&mut servers, &processes, &[50]);
        assert_eq!(servers[0].running_instances, 3);
        assert_eq!(servers[0].memory_mb, 1238.0);
        assert_eq!(servers[1].running_instances, 1);
        assert_eq!(servers[1].memory_mb, 110.0);
    }
}
