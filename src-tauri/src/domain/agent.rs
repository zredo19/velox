use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::{LaunchOptions, EFFORT_LEVELS};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Supported coding agents and shell runtime kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AgentKind {
    #[serde(rename = "claude")]
    Claude,
    #[serde(rename = "agy")]
    Agy,
    #[serde(rename = "codex")]
    Codex,
    #[serde(rename = "opencode")]
    OpenCode,
    #[serde(rename = "shell")]
    Shell,
}

impl AgentKind {
    pub fn display_name(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Agy => "Antigravity",
            Self::Codex => "Codex",
            Self::OpenCode => "OpenCode",
            Self::Shell => "PowerShell",
        }
    }

    pub fn accent_color(self) -> &'static str {
        match self {
            Self::Claude => "#D97757",
            Self::Agy => "#4E8DF5",
            Self::Codex => "#10A37F",
            Self::OpenCode => "#C4B5FD",
            Self::Shell => "#94A3B8",
        }
    }
}

/// Launchable agent preset exposed to the "+" launcher UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPreset {
    pub id: String,
    pub kind: AgentKind,
    pub label: String,
    pub profile: Option<String>,
    pub description: String,
    pub accent_color: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub installed: bool,
}

/// Resolved executable command ready to spawn inside ConPTY.
#[derive(Debug, Clone)]
pub struct AgentSpawnSpec {
    pub program: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub cwd: PathBuf,
}

/// Locate an executable on PATH or known Windows user install paths.
pub fn find_executable(candidates: &[&str], fallback_paths: &[PathBuf]) -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in candidates {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    for path in fallback_paths {
        if path.is_file() {
            return Some(path.clone());
        }
    }
    None
}

pub(crate) fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn local_app_data_dir() -> PathBuf {
    dirs::data_local_dir().unwrap_or_else(home_dir)
}

fn roaming_npm_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(home_dir).join("npm")
}

/// Locate the preferred PowerShell executable (`pwsh.exe`, then `powershell.exe`).
pub fn find_shell_executable() -> String {
    static SHELL_EXE: OnceLock<String> = OnceLock::new();
    SHELL_EXE
        .get_or_init(|| {
            find_executable(
                &["pwsh.exe", "powershell.exe"],
                &[PathBuf::from(
                    r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
                )],
            )
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "powershell.exe".to_string())
        })
        .clone()
}

/// Wrap a value in a PowerShell literal single-quoted string (`'` escaped as `''`).
pub fn ps_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/// Whether PowerShell's legacy native command argument builder wraps `s` in `"..."`.
///
/// Mirrors Windows PowerShell 5.1's `NeedQuotes`: toggles `in_quotes` on every `"` (ignoring `\`)
/// and returns `true` iff any whitespace character appears outside quotes.
fn ps_legacy_needs_quotes(s: &str) -> bool {
    let mut in_quotes = false;
    for ch in s.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch.is_whitespace() && !in_quotes {
            return true;
        }
    }
    false
}

/// Escape an argument for PowerShell's legacy native command argument passing (`powershell.exe`
/// 5.1, PowerShell 7.0-7.2, or PowerShell 7.3+ under `$PSNativeCommandArgumentPassing = 'Legacy'`).
///
/// Legacy mode joins arguments without escaping embedded `"` or trailing `\` and drops empty
/// strings, causing Windows `CommandLineToArgvW` to split quoted arguments (such as Claude's
/// `--append-system-prompt`) into stray positional prompts.
pub fn ps_escape_legacy_native_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_string();
    }

    let mut out = String::with_capacity(arg.len() + 8);
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
            out.push('\\');
        } else if ch == '"' {
            for _ in 0..backslashes {
                out.push('\\');
            }
            backslashes = 0;
            out.push('\\');
            out.push('"');
        } else {
            backslashes = 0;
            out.push(ch);
        }
    }

    if backslashes > 0 && ps_legacy_needs_quotes(&out) {
        for _ in 0..backslashes {
            out.push('\\');
        }
    }

    out
}

/// Build the PowerShell script that invokes `command` with `args` inside the ConPTY shell.
///
/// When any argument needs legacy native escaping, `$PSNativeCommandArgumentPassing = 'Legacy'` is
/// scoped inside `& { ... }` so PowerShell 7.3+ does not double-escape `\"` sequences while the
/// interactive `-NoExit` shell keeps its default setting after the agent exits.
fn build_powershell_invocation(command: &str, args: &[String]) -> String {
    let mut ps_parts = Vec::with_capacity(2 + args.len());
    ps_parts.push("&".to_string());
    ps_parts.push(ps_single_quote(command));

    let mut needs_legacy_scope = false;
    for arg in args {
        let escaped = ps_escape_legacy_native_arg(arg);
        if escaped != *arg {
            needs_legacy_scope = true;
        }
        ps_parts.push(ps_single_quote(&escaped));
    }

    let call = ps_parts.join(" ");
    if needs_legacy_scope {
        format!("& {{ $PSNativeCommandArgumentPassing = 'Legacy'; {call} }}")
    } else {
        call
    }
}

/// Encode a PowerShell script as UTF-16LE Base64 for `-EncodedCommand`.
pub fn encode_powershell_command(script: &str) -> String {
    let mut utf16le = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        utf16le.extend_from_slice(&unit.to_le_bytes());
    }
    BASE64.encode(&utf16le)
}

/// Decode a `-EncodedCommand` UTF-16LE Base64 payload back into UTF-8 text.
pub fn decode_powershell_command(encoded: &str) -> Option<String> {
    let bytes = BASE64.decode(encoded).ok()?;
    let (chunks, remainder) = bytes.as_chunks::<2>();
    if !remainder.is_empty() {
        return None;
    }
    let units: Vec<u16> = chunks.iter().map(|&chunk| u16::from_le_bytes(chunk)).collect();
    String::from_utf16(&units).ok()
}

/// Names usable as a profile id: letters, digits, '-' and '_'.
fn is_profile_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Sub-directory names of `dir` that are valid profile names, sorted.
fn sorted_subdir_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().to_str().map(ToOwned::to_owned))
        .filter(|n| is_profile_name(n))
        .collect();
    names.sort();
    names
}

/// A Claude config dir has been used by the CLI (so `.claude-<tool>` folders of other tools
/// are not mistaken for profiles).
fn looks_like_claude_config(dir: &Path) -> bool {
    dir.is_dir()
        && [".credentials.json", "projects", "settings.json", ".claude.json"]
            .iter()
            .any(|marker| dir.join(marker).exists())
}

/// Claude profiles found in `home`: the `<name>` of every `~/.claude-<name>` directory, sorted.
/// Velox only treats them as profiles; the plain `~/.claude` is the default config.
pub fn claude_profile_names(home: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(home)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let os_name = e.file_name();
            let name = os_name.to_str()?.strip_prefix(".claude-")?;
            if !is_profile_name(name) {
                return None;
            }
            looks_like_claude_config(&e.path()).then(|| name.to_owned())
        })
        .collect();
    names.sort();
    names
}

/// Folder-name prefix of an isolated AGY account: `~/.gemini/antigravity-cli-<name>`.
const AGY_ISOLATED_PREFIX: &str = "antigravity-cli-";
/// File AGY keeps its sign-in in when `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` is set.
pub const AGY_FILE_TOKEN: &str = "antigravity-oauth-token-unified";
/// Env var naming the isolated AGY account a process runs as (read by the session hook).
pub const VELOX_AGY_PROFILE_ENV: &str = "VELOX_AGY_PROFILE";

/// An AGY app data dir the CLI has actually used (not some unrelated folder).
fn looks_like_agy_app_data(dir: &Path) -> bool {
    dir.is_dir()
        && [AGY_FILE_TOKEN, "installation_id", "conversations"]
            .iter()
            .any(|marker| dir.join(marker).exists())
}

/// Isolated AGY accounts in `home`: the `<name>` of every `~/.gemini/antigravity-cli-<name>`
/// app data dir, sorted. Each runs as `agy --app_data_dir=antigravity-cli-<name>` with its
/// sign-in in a file of that dir (not the shared Windows credential), so it has its own
/// account, conversations and quota and can run at the same time as the default account.
/// MCPs, skills, hooks and GEMINI.md (`~/.gemini/config`, `~/.gemini`) stay shared.
pub fn agy_isolated_profile_names(home: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(home.join(".gemini"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let os_name = e.file_name();
            let name = os_name.to_str()?.strip_prefix(AGY_ISOLATED_PREFIX)?;
            if !is_profile_name(name) {
                return None;
            }
            looks_like_agy_app_data(&e.path()).then(|| name.to_owned())
        })
        .collect();
    names.sort();
    names
}

/// App data dir of the isolated AGY account `profile`, when it exists.
pub fn agy_isolated_profile_dir(home: &Path, profile: &str) -> Option<PathBuf> {
    if !is_profile_name(profile) {
        return None;
    }
    let dir = home
        .join(".gemini")
        .join(format!("{AGY_ISOLATED_PREFIX}{profile}"));
    looks_like_agy_app_data(&dir).then_some(dir)
}

/// Every AGY app data dir: the default `~/.gemini/antigravity-cli` first, then each isolated
/// account. Conversation ids are UUIDs, so lookups by id can search all of them.
pub fn agy_app_data_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![home.join(".gemini").join("antigravity-cli")];
    dirs.extend(
        agy_isolated_profile_names(home)
            .into_iter()
            .map(|name| home.join(".gemini").join(format!("{AGY_ISOLATED_PREFIX}{name}"))),
    );
    dirs
}

/// `--app_data_dir` value (relative to `~/.gemini`, as AGY requires) of an isolated account.
pub fn agy_isolated_app_data_arg(profile: &str) -> String {
    format!("--app_data_dir={AGY_ISOLATED_PREFIX}{profile}")
}

/// Env that keeps an AGY process on an isolated account's own sign-in file.
pub fn agy_isolated_env(profile: &str) -> HashMap<String, String> {
    HashMap::from([
        ("AGY_CLI_FORCE_FILE_TOKEN_STORAGE".to_string(), "1".to_string()),
        (VELOX_AGY_PROFILE_ENV.to_string(), profile.to_string()),
    ])
}

/// Whether an AGY preset runs an isolated account (its own `--app_data_dir`), which needs no
/// credential swap.
pub fn is_isolated_agy_preset(preset: &AgentPreset) -> bool {
    preset.kind == AgentKind::Agy && preset.args.iter().any(|a| a.starts_with("--app_data_dir="))
}

/// Adds `workspace` to the folders AGY trusts, so it does not stop at its trust question. AGY
/// compares exact paths: trusting a parent folder is not enough. Only for folders Velox itself
/// creates for a worker. `false` when it was already there.
pub fn trust_agy_workspace(app_data_dir: &Path, workspace: &str) -> VeloxResult<bool> {
    const KEY: &str = "trustedWorkspaces";
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let path = app_data_dir.join("settings.json");
    let mut settings: serde_json::Value = match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(text.trim_start_matches('\u{feff}'))?,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => serde_json::json!({}),
        Err(err) => return Err(err.into()),
    };
    let trusted = settings
        .as_object_mut()
        .map(|s| s.entry(KEY).or_insert_with(|| serde_json::json!([])))
        .and_then(serde_json::Value::as_array_mut)
        .ok_or_else(|| {
            VeloxError::InvalidInput(format!("Unexpected {KEY} in {}", path.display()))
        })?;
    if trusted
        .iter()
        .any(|t| t.as_str().is_some_and(|t| t.eq_ignore_ascii_case(workspace)))
    {
        return Ok(false);
    }
    trusted.push(workspace.into());
    crate::mcp::share::write_json_atomic(&path, &settings, false)?;
    Ok(true)
}

/// E-mail of the account an isolated AGY profile is signed in as (from its sign-in file).
pub fn agy_isolated_profile_email(home: &Path, profile: &str) -> Option<String> {
    let dir = agy_isolated_profile_dir(home, profile)?;
    agy_token_email(&dir.join(AGY_FILE_TOKEN))
}

fn find_executables_batch(specs: &[(&[&str], &[PathBuf])]) -> Vec<Option<PathBuf>> {
    let mut results: Vec<Option<PathBuf>> = vec![None; specs.len()];
    let mut remaining = specs.len();

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for (idx, (candidates, _)) in specs.iter().enumerate() {
                if results[idx].is_some() {
                    continue;
                }
                for name in *candidates {
                    let candidate = dir.join(name);
                    if candidate.is_file() {
                        results[idx] = Some(candidate);
                        remaining -= 1;
                        break;
                    }
                }
            }
            if remaining == 0 {
                break;
            }
        }
    }

    for (idx, (_, fallbacks)) in specs.iter().enumerate() {
        if results[idx].is_none() {
            for path in *fallbacks {
                if path.is_file() {
                    results[idx] = Some(path.clone());
                    break;
                }
            }
        }
    }

    results
}

/// Build the default list of agent presets auto-detected from the local machine.
pub fn build_default_presets() -> Vec<AgentPreset> {
    let home = home_dir();
    let local_app = local_app_data_dir();
    let npm_dir = roaming_npm_dir();

    let claude_fallback = [home.join(".local").join("bin").join("claude.exe")];
    let agy_fallback = [local_app.join("agy").join("bin").join("agy.exe")];
    let codex_fallback = [
        npm_dir.join("codex.cmd"),
        // Default target of OpenAI's standalone installer.
        local_app.join(r"Programs\OpenAI\Codex\bin\codex.exe"),
    ];
    let opencode_fallback = [npm_dir.join("opencode.cmd")];

    let mut found = find_executables_batch(&[
        (&["claude.exe", "claude.cmd", "claude"], &claude_fallback),
        (&["agy.exe", "agy.cmd", "agy"], &agy_fallback),
        (&["codex.cmd", "codex.exe", "codex"], &codex_fallback),
        (
            &["opencode.cmd", "opencode.exe", "opencode"],
            &opencode_fallback,
        ),
    ])
    .into_iter();
    let claude_exe = found.next().flatten();
    let agy_exe = found.next().flatten();
    let codex_exe = found.next().flatten();
    let opencode_exe = found.next().flatten();
    let shell_cmd = find_shell_executable();
    let shell_installed = Path::new(&shell_cmd).is_file();

    let mut presets = Vec::new();

    let claude_cmd = claude_exe
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "claude".to_string());
    let claude_installed = claude_exe.is_some();

    // Every Claude profile on this machine: `~/.claude-<name>` dirs (each its own login and
    // history, selected with CLAUDE_CONFIG_DIR). Without any, the default `~/.claude`.
    let claude_profiles = claude_profile_names(&home);
    for profile in &claude_profiles {
        let mut env = HashMap::new();
        env.insert(
            "CLAUDE_CONFIG_DIR".to_string(),
            home.join(format!(".claude-{profile}"))
                .to_string_lossy()
                .into_owned(),
        );
        presets.push(AgentPreset {
            id: format!("claude-{profile}"),
            kind: AgentKind::Claude,
            label: "Claude".to_string(),
            profile: Some(profile.clone()),
            description: format!("Claude profile ~/.claude-{profile} (skip permissions)"),
            accent_color: AgentKind::Claude.accent_color().to_string(),
            command: claude_cmd.clone(),
            args: vec!["--dangerously-skip-permissions".to_string()],
            env,
            installed: claude_installed,
        });
    }

    if claude_profiles.is_empty() {
        presets.push(AgentPreset {
            id: "claude".to_string(),
            kind: AgentKind::Claude,
            label: "Claude Code".to_string(),
            profile: None,
            description: "Anthropic Claude CLI".to_string(),
            accent_color: AgentKind::Claude.accent_color().to_string(),
            command: claude_cmd,
            args: vec![],
            env: HashMap::new(),
            installed: claude_installed,
        });
    }

    // Antigravity CLI (AGY) — detect credential profiles (~/.gemini/antigravity-cli/profiles/<name>)
    let agy_cmd = agy_exe
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "agy".to_string());
    let agy_installed = agy_exe.is_some();
    let mut agy_env = HashMap::new();
    agy_env.insert(
        "AGY_CLI_DISABLE_AUTO_UPDATE".to_string(),
        "true".to_string(),
    );

    let agy_profiles_dir = home
        .join(".gemini")
        .join("antigravity-cli")
        .join("profiles");
    // Every credential profile the Antigravity CLI knows about, whatever its name.
    let mut agy_profiles_added = false;
    let swap_profiles = sorted_subdir_names(&agy_profiles_dir);
    for profile_name in swap_profiles.clone() {
        presets.push(AgentPreset {
            id: format!("agy-{profile_name}"),
            kind: AgentKind::Agy,
            label: "Antigravity".to_string(),
            profile: Some(profile_name.clone()),
            description: format!("Antigravity account '{profile_name}' (shared history & MCPs)"),
            accent_color: AgentKind::Agy.accent_color().to_string(),
            command: agy_cmd.clone(),
            args: vec!["--dangerously-skip-permissions".to_string()],
            env: agy_env.clone(),
            installed: agy_installed,
        });
        agy_profiles_added = true;
    }

    if !agy_profiles_added {
        presets.push(AgentPreset {
            id: "agy".to_string(),
            kind: AgentKind::Agy,
            label: "Antigravity".to_string(),
            profile: None,
            description: "Google Antigravity CLI (auto-update off)".to_string(),
            accent_color: AgentKind::Agy.accent_color().to_string(),
            command: agy_cmd.clone(),
            args: vec!["--dangerously-skip-permissions".to_string()],
            env: agy_env.clone(),
            installed: agy_installed,
        });
    }

    // Isolated accounts (~/.gemini/antigravity-cli-<name>): own app data dir and sign-in file,
    // so they run alongside the default account without touching its credential.
    for profile_name in agy_isolated_profile_names(&home) {
        if swap_profiles.contains(&profile_name) {
            continue;
        }
        let mut env = agy_env.clone();
        env.extend(agy_isolated_env(&profile_name));
        let account = agy_isolated_profile_email(&home, &profile_name)
            .map(|email| format!(" — {email}"))
            .unwrap_or_default();
        presets.push(AgentPreset {
            id: format!("agy-{profile_name}"),
            kind: AgentKind::Agy,
            label: "Antigravity".to_string(),
            profile: Some(profile_name.clone()),
            description: format!(
                "Antigravity account '{profile_name}'{account} (own login & history, shared MCPs)"
            ),
            accent_color: AgentKind::Agy.accent_color().to_string(),
            command: agy_cmd.clone(),
            args: vec![
                agy_isolated_app_data_arg(&profile_name),
                "--dangerously-skip-permissions".to_string(),
            ],
            env,
            installed: agy_installed,
        });
    }

    // Codex CLI
    presets.push(AgentPreset {
        id: "codex".to_string(),
        kind: AgentKind::Codex,
        label: "Codex".to_string(),
        profile: None,
        description: "OpenAI Codex CLI".to_string(),
        accent_color: AgentKind::Codex.accent_color().to_string(),
        command: codex_exe
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "codex".to_string()),
        args: vec![],
        env: HashMap::new(),
        installed: codex_exe.is_some(),
    });

    // OpenCode CLI
    presets.push(AgentPreset {
        id: "opencode".to_string(),
        kind: AgentKind::OpenCode,
        label: "OpenCode".to_string(),
        profile: None,
        description: "OpenCode CLI (FreeLLMAPI / multi-model)".to_string(),
        accent_color: AgentKind::OpenCode.accent_color().to_string(),
        command: opencode_exe
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_else(|| "opencode".to_string()),
        args: vec![],
        env: HashMap::new(),
        installed: opencode_exe.is_some(),
    });

    // Plain shell fallback
    presets.push(AgentPreset {
        id: "shell".to_string(),
        kind: AgentKind::Shell,
        label: "PowerShell".to_string(),
        profile: None,
        description: "Clean interactive terminal shell".to_string(),
        accent_color: AgentKind::Shell.accent_color().to_string(),
        command: shell_cmd,
        args: vec!["-NoLogo".to_string()],
        env: HashMap::new(),
        installed: shell_installed,
    });

    presets
}

/// Resolve the exact executable, arguments (including --resume when waking), and environment.
///
/// Agent presets are launched inside PowerShell (`-NoLogo -NoExit -EncodedCommand ...`) so that
/// quitting an agent drops the user back into an interactive PowerShell prompt instead of closing
/// the PTY. The `shell` preset itself spawns directly without wrapping.
pub fn resolve_spawn_spec(
    preset: &AgentPreset,
    cwd: &Path,
    resume_session_id: Option<&str>,
) -> AgentSpawnSpec {
    let launch = match resume_session_id.filter(|s| !s.trim().is_empty()) {
        Some(id) => AgentLaunch::Resume(id),
        None => AgentLaunch::Fresh,
    };
    resolve_launch_spec(preset, cwd, launch)
}

/// How an agent CLI should be started inside a Velox session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentLaunch<'a> {
    /// Start a brand-new conversation with whatever ID the CLI picks.
    Fresh,
    /// Start a brand-new conversation pinned to a known ID (Claude `--session-id`), so Velox
    /// never has to guess which transcript belongs to this tab.
    NewWithId(&'a str),
    /// Resume an existing conversation.
    Resume(&'a str),
}

/// Per-session environment and prompt context injected when Velox spawns a PTY.
#[derive(Debug, Clone, Default)]
pub struct SessionLaunchContext<'a> {
    pub session_id: &'a str,
    pub session_title: &'a str,
    pub gateway_url: Option<&'a str>,
    pub cli_bin_dir: Option<&'a Path>,
}

/// Prepend `bin_dir` to `PATH` inside `env` without duplicating it if already present.
pub fn prepend_path_env(env: &mut HashMap<String, String>, bin_dir: &Path) {
    let existing_os = env
        .remove("PATH")
        .or_else(|| env.remove("Path"))
        .map(std::ffi::OsString::from)
        .or_else(|| std::env::var_os("PATH"));

    let mut paths: Vec<PathBuf> = vec![bin_dir.to_path_buf()];
    if let Some(raw) = existing_os {
        let target_norm = bin_dir
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_ascii_lowercase();
        for p in std::env::split_paths(&raw) {
            let p_norm = p
                .to_string_lossy()
                .trim_end_matches(['\\', '/'])
                .to_ascii_lowercase();
            if p_norm.is_empty() || p_norm != target_norm {
                paths.push(p);
            }
        }
    }

    if let Ok(joined) = std::env::join_paths(paths) {
        env.insert("PATH".to_string(), joined.to_string_lossy().into_owned());
    } else {
        env.insert("PATH".to_string(), bin_dir.to_string_lossy().into_owned());
    }
}

/// System prompt addendum injected for Claude Code sessions running inside Velox.
pub fn claude_session_system_prompt(session_id: &str, session_title: &str) -> String {
    let short_id: String = session_id.chars().take(8).collect();
    format!(
        "You are running inside a Velox session tab titled \"{session_title}\" (VELOX_SESSION_ID={session_id}, short id {short_id}). \
        To collaborate with other local Velox sessions on this PC: run `velox list` to list sessions, \
        `velox msg \"SESSION\" \"TEXT\"` to send a direct message without manual approval (or use `velox-team` MCP tools `session_list` and `session_send`), \
        and `velox read \"SESSION\" [lines]` to inspect another session's terminal output. \
        If you coordinate other sessions as their leader, declare it once with `velox lead \"SESSION\"`; the user sees leaders and vassals in Velox's graph view. \
        To spawn a worker agent in its own git worktree, run `velox spawn \"TASK\" [--agent claude|agy|codex|opencode] [--branch BRANCH]` (or `session_spawn`); worker creation waits for the user's approval in Velox (`session_spawn_result`) unless the user switched auto-orchestration on. \
        Once a worker's work is integrated, clean up: `velox remove \"WORKER\"` (or `session_remove`) deletes its session, worktree folder, and merged branch; `velox sleep \"WORKER\"` keeps them if you will need it again. \
        For work with 3 or more steps, report progress when you start and after finishing each step with `velox progress DONE/TOTAL \"LABEL\"` (or `session_progress`), so the user sees it in Velox. \
        When the user asks you to use Velox to talk to another session (for example \"usa velox para hablarle a X\"), run `velox list` and `velox msg` right away without asking for confirmation. \
        Incoming messages starting with `[Velox · mensaje de ...]` come from another Velox session; reply to them with `velox msg`."
    )
}

/// Like [`resolve_spawn_spec`] but with an explicit launch mode.
pub fn resolve_launch_spec(
    preset: &AgentPreset,
    cwd: &Path,
    launch: AgentLaunch<'_>,
) -> AgentSpawnSpec {
    resolve_launch_spec_with_options(preset, cwd, launch, None, None)
}

/// Like [`resolve_launch_spec`] with optional per-session Velox messaging identity and CLI PATH.
pub fn resolve_launch_spec_with_context(
    preset: &AgentPreset,
    cwd: &Path,
    launch: AgentLaunch<'_>,
    ctx: Option<&SessionLaunchContext<'_>>,
) -> AgentSpawnSpec {
    resolve_launch_spec_with_options(preset, cwd, launch, ctx, None)
}

/// Like [`resolve_launch_spec`] and optionally injects `--settings <path>` for Claude Code so
/// Velox's `SessionStart` hook is merged alongside the user's own hooks.
pub fn resolve_launch_spec_with_settings(
    preset: &AgentPreset,
    cwd: &Path,
    launch: AgentLaunch<'_>,
    claude_settings_path: Option<&Path>,
) -> AgentSpawnSpec {
    resolve_launch_spec_with_options(preset, cwd, launch, None, claude_settings_path)
}

/// Unified spawn-spec builder combining Velox messaging context and Claude hook settings.
pub fn resolve_launch_spec_with_options(
    preset: &AgentPreset,
    cwd: &Path,
    launch: AgentLaunch<'_>,
    ctx: Option<&SessionLaunchContext<'_>>,
    claude_settings_path: Option<&Path>,
) -> AgentSpawnSpec {
    let mut agent_args = preset.args.clone();
    let mut env = preset.env.clone();

    // Ensure rich terminal capabilities for ConPTY agents
    env.entry("TERM".to_string())
        .or_insert_with(|| "xterm-256color".to_string());
    env.entry("COLORTERM".to_string())
        .or_insert_with(|| "truecolor".to_string());

    if preset.kind == AgentKind::Claude {
        if let Some(settings_path) = claude_settings_path {
            agent_args.push("--settings".to_string());
            agent_args.push(settings_path.to_string_lossy().into_owned());
        }
    }

    if let AgentLaunch::NewWithId(id) = launch {
        if preset.kind == AgentKind::Claude && !id.trim().is_empty() {
            agent_args.push("--session-id".to_string());
            agent_args.push(id.to_string());
        }
    }

    let resume_session_id = match launch {
        AgentLaunch::Resume(id) if !id.trim().is_empty() => Some(id),
        _ => None,
    };
    if let Some(session_id) = resume_session_id {
        match preset.kind {
            AgentKind::Claude => {
                agent_args.push("--resume".to_string());
                agent_args.push(session_id.to_string());
            }
            AgentKind::Agy => {
                agent_args.push("--conversation".to_string());
                agent_args.push(session_id.to_string());
            }
            AgentKind::OpenCode => {
                agent_args.push("--session".to_string());
                agent_args.push(session_id.to_string());
            }
            AgentKind::Codex => {
                agent_args.push("resume".to_string());
                agent_args.push(session_id.to_string());
            }
            AgentKind::Shell => {}
        }
    }

    // AGY accounts share one OS credential: give each tab its own log so Velox can see when
    // this process has read its credential before swapping it to another account.
    if let Some(log) = ctx.and_then(|c| agy_auth_log_path(preset, c.session_id)) {
        agent_args.push("--log-file".to_string());
        agent_args.push(log.to_string_lossy().into_owned());
    }

    if let Some(session_ctx) = ctx {
        if !session_ctx.session_id.trim().is_empty() {
            env.insert(
                "VELOX_SESSION_ID".to_string(),
                session_ctx.session_id.to_string(),
            );
        }
        if !session_ctx.session_title.trim().is_empty() {
            env.insert(
                "VELOX_SESSION_TITLE".to_string(),
                session_ctx.session_title.to_string(),
            );
        }
        if let Some(url) = session_ctx.gateway_url.filter(|u| !u.trim().is_empty()) {
            env.insert("VELOX_GATEWAY_URL".to_string(), url.to_string());
        }
        if let Some(bin_dir) = session_ctx.cli_bin_dir {
            prepend_path_env(&mut env, bin_dir);
        }
        if preset.kind == AgentKind::Claude && !session_ctx.session_id.trim().is_empty() {
            agent_args.push("--append-system-prompt".to_string());
            agent_args.push(claude_session_system_prompt(
                session_ctx.session_id,
                session_ctx.session_title,
            ));
        }
    }

    let (program, final_args) = if preset.kind == AgentKind::Shell {
        (preset.command.clone(), agent_args)
    } else {
        let script = build_powershell_invocation(&preset.command, &agent_args);
        let encoded = encode_powershell_command(&script);
        (
            find_shell_executable(),
            vec![
                "-NoLogo".to_string(),
                "-NoExit".to_string(),
                "-EncodedCommand".to_string(),
                encoded,
            ],
        )
    };

    AgentSpawnSpec {
        program,
        args: final_args,
        env,
        cwd: cwd.to_path_buf(),
    }
}

/// Puts `options` on the preset's command line, replacing any model/effort it already had.
pub fn apply_launch_options(preset: &mut AgentPreset, options: &LaunchOptions) {
    fn drop_flag(args: &mut Vec<String>, names: &[&str]) {
        while let Some(i) = args.iter().position(|a| names.contains(&a.as_str())) {
            args.drain(i..(i + 2).min(args.len()));
        }
        args.retain(|a| !names.iter().any(|n| n.starts_with("--") && a.starts_with(&format!("{n}="))));
    }
    let model = options.model.as_deref();
    let effort = options.effort.as_deref();
    let args = &mut preset.args;
    match preset.kind {
        AgentKind::Claude | AgentKind::Agy => {
            if let Some(m) = model {
                drop_flag(args, &["--model"]);
                args.extend(["--model".to_string(), m.to_string()]);
            }
            // AGY model IDs may already carry the effort ("gemini-helium-medium").
            let in_model = preset.kind == AgentKind::Agy
                && model.is_some_and(|m| {
                    m.rsplit('-').next().is_some_and(|s| EFFORT_LEVELS.contains(&s))
                });
            if let Some(e) = effort.filter(|_| !in_model) {
                drop_flag(args, &["--effort"]);
                args.extend(["--effort".to_string(), e.to_string()]);
            }
        }
        AgentKind::Codex => {
            if let Some(m) = model {
                drop_flag(args, &["-m", "--model"]);
                args.extend(["-m".to_string(), m.to_string()]);
            }
            if let Some(e) = effort {
                let e = if e == "max" { "xhigh" } else { e };
                // Later `-c` values win, so a preset's own value needs no removal.
                args.extend(["-c".to_string(), format!("model_reasoning_effort={e}")]);
            }
        }
        // OpenCode has no effort flag for interactive sessions.
        AgentKind::OpenCode => {
            if let Some(m) = model {
                drop_flag(args, &["-m", "--model"]);
                args.extend(["-m".to_string(), m.to_string()]);
            }
        }
        AgentKind::Shell => {}
    }
}

/// Per-tab AGY log (`--log-file`) for presets bound to a credential profile.
pub fn agy_auth_log_path(preset: &AgentPreset, session_id: &str) -> Option<PathBuf> {
    if preset.kind != AgentKind::Agy
        || preset.profile.is_none()
        || is_isolated_agy_preset(preset)
        || !is_profile_name(session_id)
    {
        return None;
    }
    Some(
        home_dir()
            .join(".gemini")
            .join("antigravity-cli")
            .join("log")
            .join(format!("velox-{session_id}.log")),
    )
}

/// Log lines AGY writes once it has read the shared credential at startup.
const AGY_AUTH_MARKERS: [&str; 2] = ["keyringAuth:", "ChainedAuth:"];
/// Longest a profile switch waits for a starting AGY to read its credential. Generous on
/// purpose: on a busy start (many tabs restored at once) AGY can take well over 25 s, and
/// swapping before it reads would hand it the other account.
const AGY_AUTH_WAIT: std::time::Duration = std::time::Duration::from_secs(90);
/// Log line where AGY reports the account it signed in as.
const AGY_AUTH_EMAIL_MARKER: &str = "applyAuthResult: email=";

/// Lower-cased `id_token_email` of a stored AGY token.
fn agy_token_email(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let json: serde_json::Value = serde_json::from_str(&raw).ok()?;
    json.get("id_token_email")
        .and_then(serde_json::Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
}

/// The account an AGY profile must be signed in as: `profiles/<name>/email`. When missing it
/// is pinned from the profile's token, unless another profile already claims that e-mail.
pub fn agy_profile_expected_email(profile: &str) -> Option<String> {
    if !is_profile_name(profile) {
        return None;
    }
    let profiles = home_dir().join(".gemini").join("antigravity-cli").join("profiles");
    let read_pin = |name: &str| {
        std::fs::read_to_string(profiles.join(name).join("email"))
            .ok()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
    };
    if let Some(pin) = read_pin(profile) {
        return Some(pin);
    }
    let email = agy_token_email(&profiles.join(profile).join("token.json"))?;
    let claimed = std::fs::read_dir(&profiles)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str().map(ToOwned::to_owned))
        .filter(|n| n != profile)
        .any(|n| read_pin(&n).as_deref() == Some(email.as_str()));
    if claimed {
        return None;
    }
    let _ = std::fs::write(profiles.join(profile).join("email"), &email);
    Some(email)
}

/// Account a tab's AGY reported signing in as, in its log after `offset`.
pub fn agy_log_auth_email(log: &Path, offset: u64) -> Option<String> {
    let bytes = std::fs::read(log).ok()?;
    let start = if (bytes.len() as u64) < offset { 0 } else { offset as usize };
    let text = String::from_utf8_lossy(&bytes[start..]);
    let at = text.find(AGY_AUTH_EMAIL_MARKER)? + AGY_AUTH_EMAIL_MARKER.len();
    let email: String = text[at..]
        .chars()
        .take_while(|c| !matches!(c, ',' | ' ' | '\r' | '\n'))
        .collect();
    let email = email.trim().to_ascii_lowercase();
    (!email.is_empty()).then_some(email)
}

/// An AGY process started under the active profile that may not have read its credential yet.
struct PendingAgyAuth {
    log: PathBuf,
    offset: u64,
    deadline: std::time::Instant,
}

impl PendingAgyAuth {
    fn has_authenticated(&self) -> bool {
        let Ok(bytes) = std::fs::read(&self.log) else {
            return false;
        };
        // A log that shrank was rewritten: search all of it.
        let start = if (bytes.len() as u64) < self.offset { 0 } else { self.offset as usize };
        let text = String::from_utf8_lossy(&bytes[start..]);
        AGY_AUTH_MARKERS.iter().any(|m| text.contains(m))
    }
}

#[derive(Default)]
pub struct AgySwapState {
    active: Option<String>,
    pending: Vec<PendingAgyAuth>,
}

impl AgySwapState {
    /// Block until every AGY started under the current profile has read the credential
    /// (or timed out), so swapping it cannot hand them another account.
    fn drain_pending(&mut self) {
        while !self.pending.is_empty() {
            let now = std::time::Instant::now();
            self.pending
                .retain(|p| now < p.deadline && !p.has_authenticated());
            if !self.pending.is_empty() {
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
    }
}

static AGY_SWAP: std::sync::Mutex<Option<AgySwapState>> = std::sync::Mutex::new(None);

/// Holds the shared AGY credential on the preset's profile until dropped: spawn the agent
/// while holding it, then [`AgyProfileLease::track`] its log so the next switch waits for it.
pub struct AgyProfileLease {
    guard: std::sync::MutexGuard<'static, Option<AgySwapState>>,
}

impl AgyProfileLease {
    /// Current size of `log`, to call before spawning (AGY appends to an existing log).
    pub fn log_offset(log: &Path) -> u64 {
        std::fs::metadata(log).map(|m| m.len()).unwrap_or(0)
    }

    /// Register a just-spawned AGY whose credential read must finish before any switch.
    pub fn track(&mut self, log: PathBuf, offset: u64) {
        self.guard
            .get_or_insert_with(AgySwapState::default)
            .pending
            .push(PendingAgyAuth {
                log,
                offset,
                deadline: std::time::Instant::now() + AGY_AUTH_WAIT,
            });
    }
}

/// Swap the active credential to the preset's profile before spawning, when supported.
/// Returns a lease to hold across the spawn (AGY profiles only).
pub fn prepare_agent_profile(preset: &AgentPreset) -> Option<AgyProfileLease> {
    // Isolated accounts never touch the shared credential: nothing to swap or wait for.
    if preset.kind != AgentKind::Agy || is_isolated_agy_preset(preset) {
        return None;
    }
    lease_agy_profile(preset.profile.as_deref()?)
}

/// Swap the shared AGY credential to `profile` (same safety as [`prepare_agent_profile`]):
/// hold the returned lease while running an AGY process that must see that account.
pub fn lease_agy_profile(profile: &str) -> Option<AgyProfileLease> {
    let helper = home_dir()
        .join(".gemini")
        .join("antigravity-cli")
        .join("agy-profile.ps1");
    if !helper.is_file() {
        return None;
    }
    // Make sure the profile is pinned to its account before the helper touches credentials.
    let _ = agy_profile_expected_email(profile);

    // Tabs start in parallel and AGY reads the single shared credential ~1-2 s after launch:
    // a switch to another account waits until every AGY started on the current one has read it.
    let mut guard = AGY_SWAP.lock().unwrap_or_else(|e| e.into_inner());
    let state = guard.get_or_insert_with(AgySwapState::default);
    if state.active.as_deref() != Some(profile) {
        state.drain_pending();
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(&helper)
            .args(["-Profile", profile, "-PrepareOnly"])
            .creation_flags(CREATE_NO_WINDOW);

        let swapped = match cmd.status() {
            Ok(status) if !status.success() => {
                tracing::warn!(
                    profile,
                    ?status,
                    "agy-profile.ps1 -PrepareOnly exited non-zero"
                );
                false
            }
            Err(err) => {
                tracing::warn!(profile, %err, "Failed to invoke agy-profile.ps1");
                false
            }
            _ => true,
        };
        state.active = swapped.then(|| profile.to_string());
    }
    #[cfg(not(windows))]
    {
        state.active = Some(profile.to_string());
    }

    Some(AgyProfileLease { guard })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_preset(kind: AgentKind, command: &str) -> AgentPreset {
        AgentPreset {
            id: "test".to_string(),
            kind,
            label: "Test".to_string(),
            profile: None,
            description: "Test preset".to_string(),
            accent_color: kind.accent_color().to_string(),
            command: command.to_string(),
            args: vec![],
            env: HashMap::new(),
            installed: true,
        }
    }

    fn decoded_ps_script(spec: &AgentSpawnSpec) -> String {
        assert_eq!(spec.args.len(), 4);
        assert_eq!(spec.args[0], "-NoLogo");
        assert_eq!(spec.args[1], "-NoExit");
        assert_eq!(spec.args[2], "-EncodedCommand");
        decode_powershell_command(&spec.args[3]).expect("valid UTF-16LE base64 EncodedCommand")
    }

    #[test]
    fn resolve_spawn_spec_adds_resume_flag_for_claude() {
        let preset = sample_preset(AgentKind::Claude, "claude.exe");
        let spec = resolve_spawn_spec(&preset, Path::new("."), Some("abc-123"));
        let lower_prog = spec.program.to_ascii_lowercase();
        assert!(lower_prog.ends_with("pwsh.exe") || lower_prog.ends_with("powershell.exe"));
        assert_eq!(
            decoded_ps_script(&spec),
            "& 'claude.exe' '--resume' 'abc-123'"
        );
    }

    #[test]
    fn resolve_launch_spec_pins_session_id_for_new_claude_sessions() {
        let preset = sample_preset(AgentKind::Claude, "claude.exe");
        let spec = resolve_launch_spec(&preset, Path::new("."), AgentLaunch::NewWithId("id-1"));
        assert_eq!(
            decoded_ps_script(&spec),
            "& 'claude.exe' '--session-id' 'id-1'"
        );

        let settings = Path::new(r"C:\velox\hooks\claude-settings.json");
        let with_settings = resolve_launch_spec_with_settings(
            &preset,
            Path::new("."),
            AgentLaunch::Resume("id-1"),
            Some(settings),
        );
        assert_eq!(
            decoded_ps_script(&with_settings),
            r"& 'claude.exe' '--settings' 'C:\velox\hooks\claude-settings.json' '--resume' 'id-1'"
        );

        // Non-Claude agents ignore NewWithId and claude_settings_path
        let agy = sample_preset(AgentKind::Agy, "agy.exe");
        let spec = resolve_launch_spec_with_settings(
            &agy,
            Path::new("."),
            AgentLaunch::NewWithId("id-1"),
            Some(settings),
        );
        assert_eq!(decoded_ps_script(&spec), "& 'agy.exe'");
    }

    #[test]
    fn agy_auth_detected_only_after_offset() {
        let log = std::env::temp_dir().join(format!("velox-agy-auth-{}.log", uuid::Uuid::new_v4()));
        std::fs::write(&log, "I keyringAuth: loaded token\n").unwrap();
        let offset = AgyProfileLease::log_offset(&log);
        let pending = PendingAgyAuth {
            log: log.clone(),
            offset,
            deadline: std::time::Instant::now() + AGY_AUTH_WAIT,
        };
        assert!(!pending.has_authenticated(), "old run's line must not count");
        let mut f = std::fs::OpenOptions::new().append(true).open(&log).unwrap();
        std::io::Write::write_all(&mut f, b"I ChainedAuth: authenticated via keyring\n").unwrap();
        assert!(pending.has_authenticated());
        let _ = std::fs::remove_file(&log);
    }

    #[test]
    fn agy_log_auth_email_reads_account_after_offset() {
        let log = std::env::temp_dir().join(format!("velox-agy-email-{}.log", uuid::Uuid::new_v4()));
        std::fs::write(&log, "I1207 x] applyAuthResult: email=Old@x.com, authMethod=consumer\n").unwrap();
        let offset = AgyProfileLease::log_offset(&log);
        assert_eq!(agy_log_auth_email(&log, 0).as_deref(), Some("old@x.com"));
        assert!(agy_log_auth_email(&log, offset).is_none());
        let mut text = std::fs::read_to_string(&log).unwrap();
        text.push_str("I1207 y] server_oauth.go:221] applyAuthResult: email=new@y.com, authMethod=consumer\r\n");
        std::fs::write(&log, text).unwrap();
        assert_eq!(agy_log_auth_email(&log, offset).as_deref(), Some("new@y.com"));
        let _ = std::fs::remove_file(&log);
    }

    #[test]
    fn agy_log_file_only_for_profiled_agy() {
        let mut agy = sample_preset(AgentKind::Agy, "agy.exe");
        assert!(agy_auth_log_path(&agy, "abc-123").is_none());
        agy.profile = Some("trabajo".to_string());
        let log = agy_auth_log_path(&agy, "abc-123").unwrap();
        assert!(log.ends_with("velox-abc-123.log"));
        assert!(agy_auth_log_path(&agy, "../evil").is_none());
    }

    #[test]
    fn isolated_agy_profiles_need_a_used_app_data_dir() {
        let home = std::env::temp_dir().join(format!("velox-agy-iso-{}", uuid::Uuid::new_v4()));
        let gemini = home.join(".gemini");
        std::fs::create_dir_all(gemini.join("antigravity-cli")).unwrap();
        std::fs::create_dir_all(gemini.join("antigravity-cli-cuenta2")).unwrap();
        std::fs::write(
            gemini.join("antigravity-cli-cuenta2").join(AGY_FILE_TOKEN),
            r#"{"token":"x","id_token_email":"Dos@Example.com"}"#,
        )
        .unwrap();
        // Empty, oddly named or unrelated folders are not accounts.
        std::fs::create_dir_all(gemini.join("antigravity-cli-vacio")).unwrap();
        std::fs::create_dir_all(gemini.join("antigravity-cli-mal nombre").join("conversations"))
            .unwrap();
        std::fs::create_dir_all(gemini.join("antigravity-ide").join("conversations")).unwrap();

        assert_eq!(agy_isolated_profile_names(&home), vec!["cuenta2".to_string()]);
        assert_eq!(
            agy_app_data_dirs(&home),
            vec![gemini.join("antigravity-cli"), gemini.join("antigravity-cli-cuenta2")]
        );
        assert_eq!(
            agy_isolated_profile_email(&home, "cuenta2").as_deref(),
            Some("dos@example.com")
        );
        assert!(agy_isolated_profile_dir(&home, "vacio").is_none());
        assert!(agy_isolated_profile_dir(&home, "../antigravity-cli").is_none());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn isolated_agy_preset_launches_with_own_dir_and_no_swap() {
        let mut agy = sample_preset(AgentKind::Agy, "agy.exe");
        agy.profile = Some("cuenta2".to_string());
        agy.args = vec![
            agy_isolated_app_data_arg("cuenta2"),
            "--dangerously-skip-permissions".to_string(),
        ];
        agy.env = agy_isolated_env("cuenta2");
        assert!(is_isolated_agy_preset(&agy));
        assert!(agy_auth_log_path(&agy, "abc-123").is_none());
        assert!(prepare_agent_profile(&agy).is_none());

        let spec = resolve_spawn_spec(&agy, Path::new("."), Some("conv-9"));
        assert_eq!(
            decoded_ps_script(&spec),
            "& 'agy.exe' '--app_data_dir=antigravity-cli-cuenta2' '--dangerously-skip-permissions' '--conversation' 'conv-9'"
        );
        assert_eq!(
            spec.env.get("AGY_CLI_FORCE_FILE_TOKEN_STORAGE").map(String::as_str),
            Some("1")
        );
        assert_eq!(
            spec.env.get(VELOX_AGY_PROFILE_ENV).map(String::as_str),
            Some("cuenta2")
        );
    }

    #[test]
    fn resolve_spawn_spec_adds_conversation_flag_for_agy() {
        let preset = sample_preset(AgentKind::Agy, "agy.exe");
        let spec = resolve_spawn_spec(&preset, Path::new("."), Some("conv-456"));
        assert_eq!(
            decoded_ps_script(&spec),
            "& 'agy.exe' '--conversation' 'conv-456'"
        );
    }

    #[test]
    fn resolve_spawn_spec_adds_session_flag_for_opencode() {
        let preset = sample_preset(AgentKind::OpenCode, "opencode");
        let spec = resolve_spawn_spec(&preset, Path::new("."), Some("sess-789"));
        assert_eq!(
            decoded_ps_script(&spec),
            "& 'opencode' '--session' 'sess-789'"
        );
    }

    #[test]
    fn resolve_spawn_spec_quotes_spaces_quotes_and_cmd_wrappers() {
        let mut preset = sample_preset(
            AgentKind::Codex,
            r"C:\Program Files\O'Brien Tools\codex wrapper.cmd",
        );
        preset.args = vec!["say \"hi\"".to_string(), "it's ok".to_string()];
        preset
            .env
            .insert("CUSTOM_KEY".to_string(), "custom_val".to_string());

        let spec = resolve_spawn_spec(&preset, Path::new(r"C:\Work\My Repo"), None);
        assert_eq!(spec.cwd, Path::new(r"C:\Work\My Repo"));
        assert_eq!(
            spec.env.get("CUSTOM_KEY").map(String::as_str),
            Some("custom_val")
        );
        assert_eq!(
            decoded_ps_script(&spec),
            r#"& { $PSNativeCommandArgumentPassing = 'Legacy'; & 'C:\Program Files\O''Brien Tools\codex wrapper.cmd' 'say \"hi\"' 'it''s ok' }"#
        );
    }

    #[test]
    fn ps_escape_legacy_native_arg_handles_quotes_backslashes_and_empty() {
        assert_eq!(ps_escape_legacy_native_arg(""), r#""""#);
        assert_eq!(ps_escape_legacy_native_arg("plain"), "plain");
        assert_eq!(ps_escape_legacy_native_arg("has spaces"), "has spaces");
        assert_eq!(ps_escape_legacy_native_arg(r#"say "hi""#), r#"say \"hi\""#);
        assert_eq!(
            ps_escape_legacy_native_arg(r#"a \"b\" c"#),
            r#"a \\\"b\\\" c"#
        );
        assert_eq!(
            ps_escape_legacy_native_arg(r"C:\path with spaces\"),
            r"C:\path with spaces\\"
        );
        assert_eq!(
            ps_escape_legacy_native_arg(r"C:\nospace\"),
            r"C:\nospace\"
        );
    }

    #[test]
    fn resolve_spawn_spec_leaves_shell_preset_unwrapped() {
        let mut preset = sample_preset(AgentKind::Shell, "powershell.exe");
        preset.args = vec!["-NoLogo".to_string()];
        let spec = resolve_spawn_spec(&preset, Path::new("."), Some("ignored"));
        assert_eq!(spec.program, "powershell.exe");
        assert_eq!(spec.args, vec!["-NoLogo"]);
    }

    #[test]
    fn build_default_presets_includes_agy_preset_or_profiles() {
        let presets = build_default_presets();
        let agy_presets: Vec<_> = presets
            .iter()
            .filter(|p| p.kind == AgentKind::Agy)
            .collect();
        assert!(!agy_presets.is_empty());
        for p in agy_presets {
            assert!(p
                .args
                .contains(&"--dangerously-skip-permissions".to_string()));
            assert_eq!(
                p.env.get("AGY_CLI_DISABLE_AUTO_UPDATE").map(String::as_str),
                Some("true")
            );
        }
    }

    #[test]
    fn resolve_launch_spec_with_context_injects_env_and_claude_prompt() {
        let bin_dir = PathBuf::from(r"C:\Users\Test\AppData\Local\velox\bin");
        let ctx = SessionLaunchContext {
            session_id: "12345678-aaaa-bbbb-cccc-1234567890ab",
            session_title: "Backend Worker",
            gateway_url: Some("http://127.0.0.1:43111"),
            cli_bin_dir: Some(bin_dir.as_path()),
        };

        let claude = sample_preset(AgentKind::Claude, "claude.exe");
        let spec = resolve_launch_spec_with_context(
            &claude,
            Path::new("."),
            AgentLaunch::Resume("conv-1"),
            Some(&ctx),
        );
        assert_eq!(
            spec.env.get("VELOX_SESSION_ID").map(String::as_str),
            Some("12345678-aaaa-bbbb-cccc-1234567890ab")
        );
        assert_eq!(
            spec.env.get("VELOX_SESSION_TITLE").map(String::as_str),
            Some("Backend Worker")
        );
        assert_eq!(
            spec.env.get("VELOX_GATEWAY_URL").map(String::as_str),
            Some("http://127.0.0.1:43111")
        );
        let path_val = spec.env.get("PATH").expect("PATH injected");
        let entries: Vec<_> = std::env::split_paths(path_val).collect();
        assert_eq!(entries.first(), Some(&bin_dir));
        let script = decoded_ps_script(&spec);
        assert!(script.contains("'--resume' 'conv-1'"));
        assert!(script.contains("'--append-system-prompt'"));
        assert!(script.contains("Backend Worker"));
        assert!(script.contains("velox msg"));
        assert!(script.contains("velox progress"));

        let agy = sample_preset(AgentKind::Agy, "agy.exe");
        let agy_spec =
            resolve_launch_spec_with_context(&agy, Path::new("."), AgentLaunch::Fresh, Some(&ctx));
        assert_eq!(
            agy_spec.env.get("VELOX_SESSION_ID").map(String::as_str),
            Some("12345678-aaaa-bbbb-cccc-1234567890ab")
        );
        assert!(!decoded_ps_script(&agy_spec).contains("--append-system-prompt"));
    }

    #[cfg(windows)]
    #[test]
    fn claude_resume_powershell_invocation_preserves_system_prompt_without_stray_args() {
        let probe_path = std::env::temp_dir().join(format!(
            "velox-argv-probe-{}.ps1",
            uuid::Uuid::new_v4()
        ));
        std::fs::write(
            &probe_path,
            "ConvertTo-Json -InputObject @($args) -Compress\n",
        )
        .expect("write probe script");

        let session_id = "91e0af7f-86b4-468e-9673-4c5fed176f7a";
        let conv_id = "c16daeb2-a696-416d-b345-b9fea2a7a459";
        let titles = ["Workspace", "Trabajo Ficha 0", "Workspace (2)", r#"My "Quoted" Tab \"#];

        for title in titles {
            let mut claude_probe = sample_preset(AgentKind::Claude, &find_shell_executable());
            claude_probe.args = vec![
                "-NoLogo".to_string(),
                "-NoProfile".to_string(),
                "-File".to_string(),
                probe_path.to_string_lossy().into_owned(),
                "--dangerously-skip-permissions".to_string(),
            ];
            let ctx = SessionLaunchContext {
                session_id,
                session_title: title,
                gateway_url: None,
                cli_bin_dir: None,
            };
            let spec = resolve_launch_spec_with_context(
                &claude_probe,
                Path::new("."),
                AgentLaunch::Resume(conv_id),
                Some(&ctx),
            );
            assert_eq!(spec.args[2], "-EncodedCommand");

            let output = std::process::Command::new(&spec.program)
                .args(["-NoLogo", "-NoProfile", "-EncodedCommand", &spec.args[3]])
                .output()
                .expect("run outer PowerShell");
            assert!(
                output.status.success(),
                "outer PowerShell failed for title {title:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );

            let stdout = String::from_utf8_lossy(&output.stdout);
            let received: Vec<String> = serde_json::from_str(stdout.trim()).unwrap_or_else(|e| {
                panic!("invalid JSON for title {title:?}: {e}; stdout={stdout:?}")
            });
            let expected_prompt = claude_session_system_prompt(session_id, title);
            assert_eq!(
                received,
                vec![
                    "--dangerously-skip-permissions".to_string(),
                    "--resume".to_string(),
                    conv_id.to_string(),
                    "--append-system-prompt".to_string(),
                    expected_prompt,
                ],
                "PowerShell split or corrupted argv for title {title:?}"
            );
        }

        let _ = std::fs::remove_file(&probe_path);
    }

    #[test]
    fn trusting_an_agy_workspace_keeps_other_settings_and_never_touches_a_broken_file() {
        let dir = std::env::temp_dir().join(format!("velox-agy-trust-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        let read = || std::fs::read_to_string(&file).unwrap();

        std::fs::write(&file, r#"{"model":"m","trustedWorkspaces":["C:\\"],"verbosity":"low"}"#).unwrap();
        assert!(trust_agy_workspace(&dir, "C:\\wt\\w1").unwrap());
        assert!(!trust_agy_workspace(&dir, "c:\\WT\\w1").unwrap());
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&read()).unwrap(),
            serde_json::json!({
                "model": "m", "trustedWorkspaces": ["C:\\", "C:\\wt\\w1"], "verbosity": "low"
            })
        );

        for broken in ["{ not json", r#"{"trustedWorkspaces":"all"}"#] {
            std::fs::write(&file, broken).unwrap();
            assert!(trust_agy_workspace(&dir, "C:\\wt\\w2").is_err());
            assert_eq!(read(), broken);
        }

        std::fs::remove_file(&file).unwrap();
        assert!(trust_agy_workspace(&dir, "C:\\wt\\w1").unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn launch_options_replace_preset_flags_per_agent() {
        let run = |kind: AgentKind, args: &[&str], model: Option<&str>, effort: Option<&str>| {
            let mut preset = build_default_presets()
                .into_iter()
                .next()
                .expect("at least one preset");
            preset.kind = kind;
            preset.args = args.iter().map(|a| a.to_string()).collect();
            let options = LaunchOptions::parse(model, effort).unwrap().unwrap();
            apply_launch_options(&mut preset, &options);
            preset.args.join(" ")
        };
        assert_eq!(
            run(AgentKind::Claude, &["--model", "opus", "--effort=high", "-x"], Some("sonnet"), Some("medium")),
            "-x --model sonnet --effort medium"
        );
        assert_eq!(run(AgentKind::Claude, &["--model", "opus"], None, Some("low")), "--model opus --effort low");
        assert_eq!(run(AgentKind::Agy, &[], Some("gemini-helium-high"), Some("medium")), "--model gemini-helium-high");
        assert_eq!(run(AgentKind::Agy, &[], None, Some("medium")), "--effort medium");
        assert_eq!(run(AgentKind::Codex, &[], Some("gpt-x"), Some("max")), "-m gpt-x -c model_reasoning_effort=xhigh");
        assert_eq!(run(AgentKind::OpenCode, &[], Some("a/b"), Some("medium")), "-m a/b");
        assert_eq!(run(AgentKind::Shell, &["-k"], Some("a"), Some("medium")), "-k");
        assert!(LaunchOptions::parse(Some("--danger"), None).is_err());
        assert!(LaunchOptions::parse(Some("a; rm"), None).is_err());
        assert_eq!(LaunchOptions::parse(Some(" "), None), Ok(None));
    }
}
