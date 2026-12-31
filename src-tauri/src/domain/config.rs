use crate::domain::error::VeloxResult;
use serde::{Deserialize, Serialize};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

static CONFIG_SAVE_LOCK: Mutex<()> = Mutex::new(());
static NEXT_CONFIG_TMP_ID: AtomicU64 = AtomicU64::new(1);

/// Persistent user configuration loaded from `%APPDATA%/velox/config.toml`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VeloxConfig {
    /// Bounded per-pane scrollback ring buffer size in bytes (default: 2 MB).
    #[serde(default = "default_scrollback_bytes")]
    pub scrollback_bytes: usize,

    /// Automatically hibernate idle sessions after N minutes (0 = disabled).
    #[serde(default = "default_auto_hibernate_minutes")]
    pub auto_hibernate_minutes: u64,

    /// Show persisted sessions as Sleeping (0 MB RAM) on startup until clicked.
    #[serde(default = "default_true")]
    pub lazy_restore_on_startup: bool,

    /// Enable the embedded Rust Lazy MCP Gateway (scale-to-zero).
    #[serde(default = "default_true")]
    pub mcp_gateway_enabled: bool,

    /// Port for the Streamable HTTP Lazy MCP Gateway.
    #[serde(default = "default_mcp_port")]
    pub mcp_gateway_port: u16,

    /// Path to backends.json compatible with lazy-mcp-gateway.
    #[serde(default = "default_mcp_backends_path")]
    pub mcp_backends_path: String,

    /// Default working directory for new agent sessions.
    #[serde(default = "default_cwd")]
    pub default_cwd: String,

    /// Terminal font family.
    #[serde(default = "default_font_family")]
    pub font_family: String,

    /// Terminal font size in px.
    #[serde(default = "default_font_size")]
    pub font_size: u16,

    /// Animated per-agent terminal backgrounds.
    #[serde(default = "default_true")]
    pub animated_backgrounds: bool,

    /// Play a subtle chime when an agent session finishes working.
    #[serde(default = "default_true")]
    pub completion_sound: bool,

    /// Built-in completion sound id (or `"custom"` to play the user's uploaded audio file).
    #[serde(default = "default_completion_sound_id")]
    pub completion_sound_id: String,

    /// Completion sound volume from 0 to 100.
    #[serde(default = "default_completion_sound_volume")]
    pub completion_sound_volume: u8,

    /// Original display filename of the user's custom completion audio (never a filesystem path).
    #[serde(default)]
    pub custom_completion_sound_name: Option<String>,

    /// Native Windows notification + taskbar flash when an agent needs input or finishes a turn
    /// while Velox is unfocused or the session is not on screen.
    #[serde(default = "default_true")]
    pub notifications: bool,

    /// Recently used project directories for quick selection in the "+" launcher.
    #[serde(default)]
    pub recent_dirs: Vec<String>,

    /// Saved project workspaces shown in the sidebar for grouping & quick session launch.
    /// Kept after plain values because TOML emits arrays of tables after scalars.
    #[serde(default)]
    pub workspaces: Vec<WorkspaceConfig>,

    /// Plan usage meters shown in the title bar (one per agent account) and their customization.
    /// Must stay after plain values: TOML emits tables after scalars.
    #[serde(default)]
    pub usage: UsageConfig,

    /// Velox Online: share sessions with teammates over native iroh P2P (see docs/online/PLAN.md).
    /// Must stay after plain values: TOML emits tables after scalars.
    #[serde(default)]
    pub team: TeamConfig,

    // == Lane L ==
    /// Use Velox from the phone (`[mobile]` table). Must stay after plain values.
    #[serde(default)]
    pub mobile: MobileConfig,
    // == Lane I ==
    /// Git worktree settings (`[git]` table in config.toml).
    #[serde(default)]
    pub git: GitConfig,

    /// Agent orchestration settings (`[orchestration]` table in config.toml).
    #[serde(default)]
    pub orchestration: OrchestrationConfig,

    /// Background pull request watcher settings (`[prWatch]` table in config.toml).
    #[serde(default)]
    pub pr_watch: PrWatchConfig,
}

/// One pinned project folder ("Workspace") in the sidebar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceConfig {
    /// Stable identifier for UI collapse/rename/delete operations.
    pub id: String,
    /// Display name shown in the sidebar (defaults to folder basename, e.g. "CIG", "ficha0qa").
    pub name: String,
    /// Absolute directory path used as the working directory for sessions launched in it.
    pub path: String,
}

/// Velox Online settings (`[team]` table in config.toml).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamConfig {
    /// Master switch. When false no iroh endpoint is started and no peer is dialed.
    #[serde(default)]
    pub enabled: bool,

    /// Name teammates see on this machine's sessions (e.g. "Rodolfo").
    #[serde(default = "default_team_display_name")]
    pub display_name: String,

    /// Deliver task requests that come from this same machine without asking (agent -> local agent).
    #[serde(default)]
    pub auto_approve_local: bool,

    /// Optional custom iroh relay URL. Empty = n0 default public relays.
    #[serde(default)]
    pub relay_url: String,

    /// Teammates this machine allows and connects to. Keep LAST (array of tables).
    #[serde(default)]
    pub peers: Vec<PeerConfig>,
}

/// One teammate machine to allow and connect to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerConfig {
    /// Label used in the UI and in MCP tools (e.g. "Benjamin"). Unique per config.
    pub name: String,
    /// Teammate's iroh EndpointId (Ed25519 public key). Accepts raw ID or velox:// invite on save.
    #[serde(default)]
    pub endpoint_id: String,
    /// Opt-in mutual full control for this teammate (off by default).
    /// Only activates when BOTH teammates enable it for each other.
    #[serde(default)]
    pub full_control: bool,
}

/// Usage meters (`[usage]` table in config.toml).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageConfig {
    /// Show the usage meters in the title bar.
    #[serde(default = "default_true")]
    pub enabled: bool,

    /// Minutes between automatic refreshes (Claude's usage API is rate limited: keep >= 1).
    #[serde(default = "default_usage_refresh_minutes")]
    pub refresh_minutes: u64,

    /// Which window each meter shows: "max" (the fullest), "short" (5 h) or "long" (weekly).
    #[serde(default = "default_usage_display")]
    pub display: String,

    /// Meter turns amber at this percentage.
    #[serde(default = "default_usage_warn")]
    pub warn_percent: u8,

    /// Meter turns red at this percentage.
    #[serde(default = "default_usage_critical")]
    pub critical_percent: u8,

    /// Show the percentage text next to each icon (icons only when false).
    #[serde(default = "default_true")]
    pub show_percent: bool,

    /// Account ids hidden from the title bar (they stay listed in the usage menu).
    #[serde(default)]
    pub hidden: Vec<String>,

    /// Order of account ids in the title bar; accounts not listed follow in detection order.
    #[serde(default)]
    pub order: Vec<String>,

    /// Custom display names per account id (e.g. "claude:trabajo" -> "Trabajo").
    #[serde(default)]
    pub labels: std::collections::BTreeMap<String, String>,

    /// User-defined meters fed by a command. Keep LAST (array of tables).
    #[serde(default)]
    pub sources: Vec<CustomUsageSource>,
}

/// A meter fed by any command that prints JSON (see `usage::parse_custom_output`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomUsageSource {
    /// Stable identifier (the meter id becomes `custom:<id>`).
    pub id: String,
    /// Name shown in the tooltip and the usage menu.
    pub label: String,
    /// Icon: "claude", "agy", "codex", "opencode" or "shell".
    #[serde(default = "default_custom_icon")]
    pub icon: String,
    /// PowerShell command run on each refresh; its stdout must be JSON.
    pub command: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_usage_refresh_minutes() -> u64 {
    5
}

fn default_usage_display() -> String {
    "max".to_string()
}

fn default_usage_warn() -> u8 {
    70
}

fn default_usage_critical() -> u8 {
    90
}

fn default_custom_icon() -> String {
    "shell".to_string()
}

impl Default for UsageConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            refresh_minutes: default_usage_refresh_minutes(),
            display: default_usage_display(),
            warn_percent: default_usage_warn(),
            critical_percent: default_usage_critical(),
            show_percent: true,
            hidden: Vec::new(),
            order: Vec::new(),
            labels: Default::default(),
            sources: Vec::new(),
        }
    }
}

fn default_team_display_name() -> String {
    std::env::var("USERNAME").unwrap_or_else(|_| "Velox".to_string())
}

impl Default for TeamConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            display_name: default_team_display_name(),
            auto_approve_local: false,
            relay_url: String::new(),
            peers: Vec::new(),
        }
    }
}

fn default_scrollback_bytes() -> usize {
    2 * 1024 * 1024
}

fn default_auto_hibernate_minutes() -> u64 {
    20
}

fn default_true() -> bool {
    true
}

fn default_completion_sound_id() -> String {
    "soft-chime".to_string()
}

fn default_completion_sound_volume() -> u8 {
    70
}

fn default_mcp_port() -> u16 {
    43111
}

fn default_mcp_backends_path() -> String {
    let workspace_backends =
        std::path::PathBuf::from(r"D:\Workspace\lazy-mcp-gateway\backends.json");
    if workspace_backends.is_file() {
        return workspace_backends.to_string_lossy().into_owned();
    }
    velox_config_dir()
        .join("mcp-backends.json")
        .to_string_lossy()
        .into_owned()
}

fn default_cwd() -> String {
    let workspace = std::path::PathBuf::from(r"D:\Workspace");
    if workspace.is_dir() {
        return workspace.to_string_lossy().into_owned();
    }
    if let Some(home) = dirs::home_dir() {
        return home.to_string_lossy().into_owned();
    }
    ".".to_string()
}

fn default_font_family() -> String {
    "'JetBrains Mono', 'Cascadia Code', 'Cascadia Mono', Consolas, monospace".to_string()
}

fn default_font_size() -> u16 {
    13
}

impl Default for VeloxConfig {
    fn default() -> Self {
        Self {
            scrollback_bytes: default_scrollback_bytes(),
            auto_hibernate_minutes: default_auto_hibernate_minutes(),
            lazy_restore_on_startup: true,
            mcp_gateway_enabled: true,
            mcp_gateway_port: default_mcp_port(),
            mcp_backends_path: default_mcp_backends_path(),
            default_cwd: default_cwd(),
            font_family: default_font_family(),
            font_size: default_font_size(),
            animated_backgrounds: true,
            completion_sound: true,
            completion_sound_id: default_completion_sound_id(),
            completion_sound_volume: default_completion_sound_volume(),
            custom_completion_sound_name: None,
            notifications: true,
            recent_dirs: vec![default_cwd()],
            workspaces: Vec::new(),
            usage: UsageConfig::default(),
            team: TeamConfig::default(),
            mobile: MobileConfig::default(),
            // == Lane I ==
            git: GitConfig::default(),
            orchestration: OrchestrationConfig::default(),
            pr_watch: PrWatchConfig::default(),
        }
    }
}

// == Lane L ==
/// Mobile server settings (`[mobile]` table in config.toml).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileConfig {
    /// Master switch. When false the mobile server is not started.
    #[serde(default)]
    pub enabled: bool,

    /// TCP port of the mobile server.
    #[serde(default = "default_mobile_port")]
    pub port: u16,

    /// Address to bind. Empty = the PC's LAN IPv4. "127.0.0.1" for local testing.
    /// Never 0.0.0.0.
    #[serde(default)]
    pub bind_host: String,

    /// Name shown on the phone. Empty = this PC's name.
    #[serde(default)]
    pub machine_name: String,

    /// Accept remote (outside the LAN) phone connections over iroh.
    #[serde(default = "default_true")]
    pub remote: bool,

    /// HTTPS URL of the published PWA. Empty = the LAN URL served by this PC.
    #[serde(default)]
    pub web_app_url: String,

    /// Custom iroh relay URL. Empty = the public n0 relays.
    #[serde(default)]
    pub relay_url: String,
}

fn default_mobile_port() -> u16 {
    43140
}

impl Default for MobileConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            port: default_mobile_port(),
            bind_host: String::new(),
            machine_name: String::new(),
            remote: true,
            web_app_url: String::new(),
            relay_url: String::new(),
        }
    }
}

/// Directory storing Velox configuration and persisted state (`%APPDATA%/velox`).
/// `VELOX_CONFIG_DIR` overrides it so a second, isolated instance can run for testing.
pub fn velox_config_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("VELOX_CONFIG_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("velox")
}

impl VeloxConfig {
    pub fn config_path() -> PathBuf {
        velox_config_dir().join("config.toml")
    }

    pub fn load_or_default() -> Self {
        Self::load_or_default_from(&Self::config_path())
    }

    pub fn load_or_default_from(path: &Path) -> Self {
        match std::fs::read_to_string(path) {
            Ok(raw) => match toml::from_str::<Self>(&raw) {
                Ok(cfg) => cfg,
                Err(err) => {
                    tracing::error!(
                        path = %path.display(),
                        %err,
                        "Failed to parse config.toml; returning defaults in memory without overwriting existing file"
                    );
                    Self::default()
                }
            },
            Err(err) if err.kind() == ErrorKind::NotFound => {
                let cfg = Self::default();
                let _ = cfg.save_to(path);
                cfg
            }
            Err(err) => {
                tracing::warn!(
                    path = %path.display(),
                    %err,
                    "Failed to read config.toml; returning defaults in memory without overwriting existing file"
                );
                Self::default()
            }
        }
    }

    pub fn save(&self) -> VeloxResult<()> {
        self.save_to(&Self::config_path())
    }

    pub fn save_to(&self, path: &Path) -> VeloxResult<()> {
        let _guard = CONFIG_SAVE_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let content = toml::to_string_pretty(self)
            .map_err(|e| crate::domain::error::VeloxError::Config(e.to_string()))?;
        let seq = NEXT_CONFIG_TMP_ID.fetch_add(1, Ordering::Relaxed);
        let tmp = PathBuf::from(format!(
            "{}.{}.{seq}.tmp",
            path.display(),
            std::process::id()
        ));
        let write_res = (|| -> std::io::Result<()> {
            let mut file = std::fs::File::create(&tmp)?;
            file.write_all(content.as_bytes())?;
            file.sync_all()?;
            drop(file);
            std::fs::rename(&tmp, path)?;
            Ok(())
        })();
        if let Err(err) = write_res {
            let _ = std::fs::remove_file(&tmp);
            return Err(err.into());
        }
        Ok(())
    }

    pub fn record_recent_dir(&mut self, dir: &str) {
        let trimmed = dir.trim();
        if trimmed.is_empty() {
            return;
        }
        self.recent_dirs
            .retain(|d| !d.eq_ignore_ascii_case(trimmed));
        self.recent_dirs.insert(0, trimmed.to_string());
        self.recent_dirs.truncate(12);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_or_default_does_not_overwrite_invalid_toml() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");
        let broken = "scrollbackBytes = [not valid toml";
        std::fs::write(&path, broken).unwrap();

        let cfg = VeloxConfig::load_or_default_from(&path);
        assert_eq!(cfg.scrollback_bytes, default_scrollback_bytes());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            broken,
            "corrupt config.toml must not be overwritten with defaults"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_or_default_creates_file_only_when_missing() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-missing-{}", uuid::Uuid::new_v4()));
        let path = dir.join("config.toml");
        assert!(!path.exists());

        let _cfg = VeloxConfig::load_or_default_from(&path);
        assert!(path.is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn workspaces_round_trip_with_team_peers_and_legacy_configs() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-ws-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");

        // Legacy config without workspaces must deserialize cleanly with empty workspaces.
        std::fs::write(
            &path,
            "defaultCwd = 'D:\\\\Workspace'\nfontSize = 14\n[team]\nenabled = false\n",
        )
        .unwrap();
        let legacy = VeloxConfig::load_or_default_from(&path);
        assert!(legacy.workspaces.is_empty());
        assert_eq!(legacy.font_size, 14);

        // Saving with both workspaces and team peers must produce valid TOML and round-trip.
        let mut cfg = VeloxConfig {
            workspaces: vec![
                WorkspaceConfig {
                    id: "ws-1".into(),
                    name: "CIG".into(),
                    path: r"D:\Workspace\CIG".into(),
                },
                WorkspaceConfig {
                    id: "ws-2".into(),
                    name: "ficha0qa".into(),
                    path: r"D:\Workspace\ficha0qa".into(),
                },
            ],
            ..Default::default()
        };
        cfg.team.peers.push(PeerConfig {
            name: "Benja".into(),
            endpoint_id: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".into(),
            full_control: false,
        });
        cfg.save_to(&path).unwrap();

        let reloaded = VeloxConfig::load_or_default_from(&path);
        assert_eq!(reloaded.workspaces, cfg.workspaces);
        assert_eq!(reloaded.team.peers, cfg.team.peers);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_tailscale_config_deserializes_without_losing_settings() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-legacy-ts-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");

        let legacy_toml = r#"
fontSize = 15
defaultCwd = 'D:\Workspace'

[[workspaces]]
id = "ws-1"
name = "Velox"
path = 'D:\Workspace\velox'

[usage]
enabled = true
refreshMinutes = 10

[team]
enabled = true
displayName = "Rodolfo"
listenPort = 43120
bindHost = "100.64.0.10"
token = "old-shared-token"
autoApproveLocal = true

[[team.peers]]
name = "Benjamin"
host = "benjamin"
port = 43120
fullControl = true
"#;
        std::fs::write(&path, legacy_toml).unwrap();

        let loaded = VeloxConfig::load_or_default_from(&path);
        assert_eq!(loaded.font_size, 15);
        assert_eq!(loaded.workspaces.len(), 1);
        assert_eq!(loaded.workspaces[0].name, "Velox");
        assert_eq!(loaded.usage.refresh_minutes, 10);
        assert!(loaded.team.enabled);
        assert_eq!(loaded.team.display_name, "Rodolfo");
        assert!(loaded.team.auto_approve_local);
        assert!(loaded.team.relay_url.is_empty());
        assert_eq!(loaded.team.peers.len(), 1);
        assert_eq!(loaded.team.peers[0].name, "Benjamin");
        assert!(loaded.team.peers[0].endpoint_id.is_empty());
        assert!(loaded.team.peers[0].full_control);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn usage_config_round_trips_and_defaults_for_legacy_configs() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-usage-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");

        std::fs::write(&path, "fontSize = 14\n").unwrap();
        let legacy = VeloxConfig::load_or_default_from(&path);
        assert_eq!(legacy.usage, UsageConfig::default());

        let mut cfg = VeloxConfig::default();
        cfg.workspaces.push(WorkspaceConfig {
            id: "ws-1".into(),
            name: "CIG".into(),
            path: r"D:\Workspace\CIG".into(),
        });
        cfg.usage.hidden = vec!["agy:default".into()];
        cfg.usage.order = vec!["claude:trabajo".into(), "claude:default".into()];
        cfg.usage.labels.insert("claude:trabajo".into(), "Trabajo".into());
        cfg.usage.sources.push(CustomUsageSource {
            id: "openrouter".into(),
            label: "OpenRouter".into(),
            icon: "opencode".into(),
            command: "Write-Output '{\"percent\": 12}'".into(),
            enabled: true,
        });
        cfg.team.peers.push(PeerConfig {
            name: "Benja".into(),
            endpoint_id: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".into(),
            full_control: false,
        });
        cfg.save_to(&path).unwrap();

        let reloaded = VeloxConfig::load_or_default_from(&path);
        assert_eq!(reloaded.usage, cfg.usage);
        assert_eq!(reloaded.workspaces, cfg.workspaces);
        assert_eq!(reloaded.team.peers, cfg.team.peers);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn notifications_default_on_for_legacy_configs_and_round_trip_off() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-notify-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");

        std::fs::write(&path, "fontSize = 14\ncompletionSound = false\n").unwrap();
        let legacy = VeloxConfig::load_or_default_from(&path);
        assert!(legacy.notifications);
        assert!(!legacy.completion_sound);
        assert_eq!(legacy.completion_sound_id, "soft-chime");
        assert_eq!(legacy.completion_sound_volume, 70);
        assert_eq!(legacy.custom_completion_sound_name, None);

        let cfg = VeloxConfig {
            notifications: false,
            completion_sound_id: "kalimba".to_string(),
            completion_sound_volume: 42,
            custom_completion_sound_name: Some("ping.wav".to_string()),
            ..VeloxConfig::default()
        };
        cfg.save_to(&path).unwrap();
        let reloaded = VeloxConfig::load_or_default_from(&path);
        assert!(!reloaded.notifications);
        assert_eq!(reloaded.completion_sound_id, "kalimba");
        assert_eq!(reloaded.completion_sound_volume, 42);
        assert_eq!(
            reloaded.custom_completion_sound_name.as_deref(),
            Some("ping.wav")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    // == Lane L ==
    #[test]
    fn mobile_config_defaults_off_and_round_trips() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-mobile-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");

        std::fs::write(&path, "fontSize = 14\n[team]\nenabled = false\n").unwrap();
        let legacy = VeloxConfig::load_or_default_from(&path);
        assert_eq!(legacy.mobile, MobileConfig::default());
        assert!(!legacy.mobile.enabled);
        assert_eq!(legacy.mobile.port, 43140);
        assert!(legacy.mobile.remote);
        assert!(legacy.mobile.web_app_url.is_empty());
        assert!(legacy.mobile.relay_url.is_empty());

        // Configs written while Tailscale Serve existed still load; the old keys are ignored.
        std::fs::write(
            &path,
            "[mobile]\nenabled = true\nport = 43150\ntailscaleServe = true\nserveHttpsPort = 9443\n",
        )
        .unwrap();
        let old = VeloxConfig::load_or_default_from(&path);
        assert!(old.mobile.enabled);
        assert_eq!(old.mobile.port, 43150);
        assert!(old.mobile.remote);

        let mut cfg = VeloxConfig::default();
        cfg.team.peers.push(PeerConfig {
            name: "Benja".into(),
            endpoint_id: "ae58ff8833241ac82d6ff7611046ed67b5072d142c588d0063e942d9a75502b6".into(),
            full_control: false,
        });
        cfg.mobile = MobileConfig {
            enabled: true,
            port: 43141,
            bind_host: "127.0.0.1".into(),
            machine_name: "PC-DIP".into(),
            ..MobileConfig::default()
        };
        cfg.save_to(&path).unwrap();
        let reloaded = VeloxConfig::load_or_default_from(&path);
        assert_eq!(reloaded.mobile, cfg.mobile);
        assert_eq!(reloaded.team.peers, cfg.team.peers);
        let _ = std::fs::remove_dir_all(&dir);
    }
    // == Lane I ==
    #[test]
    fn git_config_defaults_and_round_trips() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-git-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");

        std::fs::write(&path, "fontSize = 14\n").unwrap();
        let legacy = VeloxConfig::load_or_default_from(&path);
        assert_eq!(legacy.git, GitConfig::default());

        let mut cfg = VeloxConfig::default();
        cfg.git.worktree_root = r"C:\worktrees".into();
        cfg.orchestration.max_spawned = 4;
        cfg.orchestration.auto_approve_spawn = true;
        cfg.orchestration.balance_accounts = false;
        cfg.save_to(&path).unwrap();
        let reloaded = VeloxConfig::load_or_default_from(&path);
        assert_eq!(reloaded.git.worktree_root, r"C:\worktrees");
        assert_eq!(reloaded.orchestration.max_spawned, 4);
        assert!(reloaded.orchestration.auto_approve_spawn);
        assert_eq!(legacy.orchestration.max_spawned, default_max_spawned());
        assert!(!legacy.orchestration.auto_approve_spawn);
        assert!(!legacy.orchestration.auto_orchestrate);
        assert_eq!(legacy.orchestration.max_workers_per_task, 3);
        assert_eq!(legacy.orchestration.relay_tokens, 200_000);
        assert_eq!(legacy.orchestration.relay_usage_percent, 90);
        assert!(legacy.orchestration.relay_excluded_presets.is_empty());
        assert!(!reloaded.orchestration.balance_accounts);
        assert!(legacy.orchestration.balance_accounts);
        std::fs::write(&path, "[orchestration]\nmaxSpawned = 4\nautoApproveSpawn = true\n").unwrap();
        let older = VeloxConfig::load_or_default_from(&path);
        assert_eq!(older.orchestration.max_spawned, 4);
        assert!(older.orchestration.balance_accounts);
        assert!(older.pr_watch.enabled);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pr_watch_config_defaults_on_and_round_trips_off() {
        let dir = std::env::temp_dir().join(format!("velox-cfg-prwatch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.toml");

        std::fs::write(&path, "fontSize = 14\n").unwrap();
        let legacy = VeloxConfig::load_or_default_from(&path);
        assert!(legacy.pr_watch.enabled);

        let mut cfg = VeloxConfig::default();
        cfg.pr_watch.enabled = false;
        cfg.save_to(&path).unwrap();
        let reloaded = VeloxConfig::load_or_default_from(&path);
        assert!(!reloaded.pr_watch.enabled);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

// == Lane I ==
/// Git worktree settings (`[git]` table in config.toml).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitConfig {
    /// Root folder for Velox-created git worktrees. Empty = `%USERPROFILE%\.velox\worktrees`.
    #[serde(default)]
    pub worktree_root: String,
}

/// Background pull request watcher settings (`[prWatch]` table in config.toml).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrWatchConfig {
    /// Automatically send failed CI logs to the owning agent session (default: true).
    #[serde(default = "default_true")]
    pub enabled: bool,
}

impl Default for PrWatchConfig {
    fn default() -> Self {
        Self { enabled: true }
    }
}

pub fn default_max_spawned() -> usize {
    6
}

pub fn default_max_workers_per_task() -> usize {
    3
}

pub fn default_relay_tokens() -> u64 {
    200_000
}

pub fn default_relay_usage_percent() -> u64 {
    90
}

/// Agent orchestration settings (`[orchestration]` table in config.toml).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestrationConfig {
    /// Maximum number of live agent-spawned worker sessions allowed at the same time.
    #[serde(default = "default_max_spawned")]
    pub max_spawned: usize,

    /// Allow agents to spawn worker sessions without asking the user first (off by default).
    #[serde(default)]
    pub auto_approve_spawn: bool,

    /// Master switch: sessions size each prompt, split work into workers without asking, and hand
    /// over to a fresh session when their context fills up.
    #[serde(default)]
    pub auto_orchestrate: bool,

    /// Live workers one leader may have at once while `auto_orchestrate` is on.
    #[serde(default = "default_max_workers_per_task")]
    pub max_workers_per_task: usize,

    /// Context size (tokens) at which a session hands over to a fresh one. `0` disables it.
    #[serde(default = "default_relay_tokens")]
    pub relay_tokens: u64,

    /// Used percentage of the account at which a session moves to another account. `0` disables it.
    /// Works on its own, also with `auto_orchestrate` off.
    #[serde(default = "default_relay_usage_percent")]
    pub relay_usage_percent: u64,

    /// Preset IDs of the accounts that never receive a session from another account.
    #[serde(default)]
    pub relay_excluded_presets: Vec<String>,

    /// Spread workers across agents and across every account of each. When off, a
    /// worker uses the caller's
    /// account, or the first one of the kind asked for.
    #[serde(default = "default_true")]
    pub balance_accounts: bool,
}

impl Default for OrchestrationConfig {
    fn default() -> Self {
        Self {
            max_spawned: default_max_spawned(),
            auto_approve_spawn: false,
            auto_orchestrate: false,
            max_workers_per_task: default_max_workers_per_task(),
            relay_tokens: default_relay_tokens(),
            relay_usage_percent: default_relay_usage_percent(),
            relay_excluded_presets: Vec::new(),
            balance_accounts: true,
        }
    }
}
