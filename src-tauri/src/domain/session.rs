use crate::domain::agent::AgentKind;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Lifecycle state of an agent terminal session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionStatus {
    Starting,
    Running,
    Idle,
    Blocked,
    Sleeping,
    Exited,
}

/// Complete session record shared across persistence, backend, and frontend UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub id: String,
    pub title: String,
    pub agent_kind: AgentKind,
    #[serde(default)]
    pub active_agent: Option<AgentKind>,
    pub preset_id: String,
    pub profile: Option<String>,
    pub cwd: String,
    pub status: SessionStatus,
    pub agent_session_id: Option<String>,
    /// Prior conversation IDs preserved whenever the active ID is replaced or skipped on wake,
    /// so no conversation is ever permanently orphaned by a transient resumability failure.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub previous_agent_session_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub wake_as_shell: bool,
    pub pid: Option<u32>,
    pub memory_mb: f64,
    pub created_at: String,
    pub last_active_at: String,
    pub exit_code: Option<i32>,
    /// Velox Online: teammates may see this session (read-only) and send it task requests.
    #[serde(default)]
    pub shared: bool,
    // == Lane S ==
    /// Pinned "always awake": never auto-hibernated, skipped by "sleep idle sessions", and woken
    /// again on startup even with lazy restore on.
    #[serde(default)]
    pub keep_awake: bool,
    // == Lane I ==
    /// Git worktree Velox created for this session (None: plain folder).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeInfo>,
    /// Session that spawned this one as a worker (None: opened by the user).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spawned_by: Option<String>,
    /// Fresh session that took over this one's work. This one closes when its turn ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relayed_to: Option<String>,
    /// Every session whose work ended up in this one, through one relay or several. Messages to
    /// their IDs come here, also once they are closed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub relayed_from: Vec<String>,
    /// Model/effort chosen at spawn time, reapplied on every wake.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch_options: Option<LaunchOptions>,
}

/// Model and reasoning effort for a session, on top of its preset.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

pub const EFFORT_LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

impl LaunchOptions {
    /// Trims, validates, and drops empty values. Values end up on a command line, so a model may
    /// not start with `-` and only uses characters found in real model IDs.
    pub fn parse(model: Option<&str>, effort: Option<&str>) -> Result<Option<Self>, String> {
        let clean = |v: Option<&str>| v.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let model = clean(model);
        let effort = clean(effort).map(|e| e.to_ascii_lowercase());
        if let Some(m) = &model {
            let ok = m.len() <= 100
                && !m.starts_with('-')
                && m.chars().all(|c| c.is_ascii_alphanumeric() || "._:/-[]".contains(c));
            if !ok {
                return Err(format!("Invalid model name: {m}"));
            }
        }
        if let Some(e) = &effort {
            if !EFFORT_LEVELS.contains(&e.as_str()) {
                return Err(format!(
                    "Invalid effort '{e}'. Use one of: {}",
                    EFFORT_LEVELS.join(", ")
                ));
            }
        }
        Ok((model.is_some() || effort.is_some()).then_some(Self { model, effort }))
    }
}

/// Optional attributes for a session created by orchestration instead of the launcher.
#[derive(Debug, Clone, Default)]
pub struct NewSessionExtras {
    pub spawned_by: Option<String>,
    pub launch_options: Option<LaunchOptions>,
    /// PowerShell script a `shell` tab runs once when it opens (never persisted).
    pub startup_script: Option<String>,
}

// == Lane I ==
/// Git worktree metadata attached to a session created in an isolated branch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub repo_root: String,
    pub path: String,
    pub branch: String,
    pub base_branch: String,
}

const MAX_PREVIOUS_AGENT_SESSION_IDS: usize = 20;

impl SessionRecord {
    /// Archive `old_id` into `previous_agent_session_ids` (deduplicated, bounded) before replacing
    /// `agent_session_id`.
    pub fn preserve_previous_agent_session_id(&mut self, old_id: &str) {
        let trimmed = old_id.trim();
        if trimmed.is_empty() {
            return;
        }
        if let Some(pos) = self
            .previous_agent_session_ids
            .iter()
            .position(|existing| existing == trimmed)
        {
            self.previous_agent_session_ids.remove(pos);
        }
        self.previous_agent_session_ids.push(trimmed.to_string());
        if self.previous_agent_session_ids.len() > MAX_PREVIOUS_AGENT_SESSION_IDS {
            let overflow = self.previous_agent_session_ids.len() - MAX_PREVIOUS_AGENT_SESSION_IDS;
            self.previous_agent_session_ids.drain(..overflow);
        }
    }

    /// Update `agent_session_id` to `next`, preserving any distinct prior ID in
    /// `previous_agent_session_ids`. Returns `true` if `agent_session_id` changed.
    pub fn set_agent_session_id_preserving(&mut self, next: Option<String>) -> bool {
        if self.agent_session_id == next {
            return false;
        }
        if let Some(old) = self.agent_session_id.take() {
            if next.as_deref() != Some(old.as_str()) {
                self.preserve_previous_agent_session_id(&old);
            }
        }
        self.agent_session_id = next;
        true
    }
}

/// Streamed PTY output chunk emitted via Tauri event `"pty-output"`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyOutputEvent {
    pub session_id: String,
    pub data_b64: String,
    /// PTY spawn generation (changes when a session is respawned).
    pub generation: u64,
    /// Stream offset just past this chunk.
    pub end_offset: u64,
}

/// Session state update emitted via Tauri event `"session-updated"`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUpdatedEvent {
    pub session: SessionRecord,
}

/// Mode of the Lazy MCP Gateway inside Velox.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum McpGatewayMode {
    Embedded,
    ExternalAttached,
    Disabled,
    Error,
}

/// Live status for a single scale-to-zero stdio MCP backend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpBackendStatus {
    pub name: String,
    pub running: bool,
    pub pid: Option<u32>,
    pub memory_mb: f64,
    pub idle_ms: u64,
    pub remaining_idle_ms: Option<u64>,
    pub in_flight: usize,
    pub cached_methods: usize,
    pub last_used_at: Option<String>,
}

/// Aggregated status snapshot for the Lazy MCP Gateway.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpGatewaySnapshot {
    pub mode: McpGatewayMode,
    pub listen_addr: String,
    pub total_backends: usize,
    pub active_backends: usize,
    pub total_memory_mb: f64,
    pub backends: Vec<McpBackendStatus>,
    pub error: Option<String>,
}

/// Periodic RAM and session count telemetry emitted via `"telemetry-updated"` and `get_telemetry`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemTelemetry {
    pub app_memory_mb: f64,
    pub sessions_memory_mb: f64,
    pub mcp_memory_mb: f64,
    pub total_memory_mb: f64,
    pub active_sessions: usize,
    pub sleeping_sessions: usize,
    pub session_ram: HashMap<String, f64>,
}
