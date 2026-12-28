//! In-process API of the team hub, used by the built-in MCP server (`team::mcp`) and by the
//! Tauri IPC commands. CONTRACT FILE (coordinator-owned).

use crate::domain::error::VeloxResult;
use crate::team::protocol::{RemoteSessionInfo, TaskState};
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::pin::Pin;

/// Boxed `Send` future, so `TeamApi` stays object safe (`Arc<dyn TeamApi>`).
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Transport path currently used to reach an online teammate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PeerConnectionKind {
    Direct,
    Relay,
}

/// Connection state of one configured teammate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerStatus {
    /// `PeerConfig.name` (the label used everywhere in the UI and MCP tools).
    pub name: String,
    /// Configured iroh `EndpointId` (Ed25519 public key).
    pub endpoint_id: String,
    pub online: bool,
    /// `displayName` the peer announced in its `Hello`.
    pub display_name: Option<String>,
    pub last_error: Option<String>,
    /// Active connection path (`direct` UDP P2P or `relay` fallback; `None` while offline).
    #[serde(default)]
    pub connection_kind: Option<PeerConnectionKind>,
    /// Smoothed/bucketed RTT in milliseconds (`None` while offline).
    #[serde(default)]
    pub rtt_ms: Option<u32>,
    /// That peer's shared sessions (empty while offline).
    pub sessions: Vec<RemoteSessionInfo>,
    /// Whether THIS machine enabled "Control total" for this peer.
    #[serde(default)]
    pub local_full_control: bool,
    /// Whether THAT peer announced "Control total" enabled for us.
    #[serde(default)]
    pub remote_full_control: bool,
    /// Active ONLY when both sides have enabled "Control total" for each other while connected.
    #[serde(default)]
    pub full_control_active: bool,
}

/// One session on THIS machine, as listed to local agents and the UI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSessionInfo {
    #[serde(flatten)]
    pub info: RemoteSessionInfo,
    pub shared: bool,
    // == Lane I ==
    /// Git branch when this session runs in a Velox-managed worktree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

/// Everything the UI and the MCP tools need to know about Velox Online, in one value.
/// Emitted as the `team-updated` Tauri event and returned by `get_team_status`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSnapshot {
    pub enabled: bool,
    pub display_name: String,
    /// This machine's persistent iroh EndpointId (always shown so user can copy before enabling).
    pub endpoint_id: Option<String>,
    /// Shareable invite URI (`velox://<endpointId>?name=<displayName>`).
    pub invite_code: Option<String>,
    /// True once the iroh endpoint is bound and ready to accept connections.
    pub endpoint_ready: bool,
    /// Active home relay URL (if connected to a relay for NAT traversal / fallback).
    pub home_relay_url: Option<String>,
    pub server_error: Option<String>,
    pub peers: Vec<PeerStatus>,
    /// Live (non-sleeping) sessions of this machine.
    pub local_sessions: Vec<LocalSessionInfo>,
    /// Display names of teammates currently connected to this machine's endpoint.
    pub watchers: Vec<String>,
    /// Display/config names of teammates with mutual "Control total" currently active.
    #[serde(default)]
    pub full_control_peers: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskDirection {
    /// Sent from this machine (to a peer, or to a local session).
    Outgoing,
    /// Received by this machine; needs a human decision while `Pending`.
    Incoming,
}

/// A task request as tracked by either side. Emitted (as a list) via `team-tasks-updated`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskTicket {
    pub request_id: String,
    pub direction: TaskDirection,
    /// Outgoing: target peer name (`None` = this machine). Incoming: requester peer display name
    /// (`None` = requested by a local agent).
    pub peer: Option<String>,
    pub session_id: String,
    pub session_title: Option<String>,
    /// Display name of the requesting machine.
    pub from_name: String,
    /// Title of the requesting session, when an agent sent it.
    pub from_session: Option<String>,
    pub text: String,
    pub state: TaskState,
    pub message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Request to type a task into a session (remote or local).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendTaskRequest {
    /// Peer name from `PeerConfig.name`; `None` targets a session on this machine.
    pub peer: Option<String>,
    pub session_id: String,
    pub text: String,
    /// Title of the requesting session, when known.
    pub from_session: Option<String>,
}

/// A session somewhere in the team.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTarget {
    /// `None` = this machine.
    pub peer: Option<String>,
    pub session_id: String,
}

/// Tauri event names emitted by the hub (payload types below / in this file).
pub const EVT_TEAM_UPDATED: &str = "team-updated"; // TeamSnapshot
pub const EVT_TEAM_TASKS_UPDATED: &str = "team-tasks-updated"; // Vec<TaskTicket>, newest first, max 50
pub const EVT_TEAM_PTY_OUTPUT: &str = "team-pty-output"; // TeamPtyOutputEvent
pub const EVT_TEAM_PTY_SNAPSHOT: &str = "team-pty-snapshot"; // TeamPtySnapshotEvent
pub const EVT_TEAM_PTY_RESIZE: &str = "team-pty-resize"; // TeamPtyResizeEvent
pub const EVT_TEAM_SESSION_GONE: &str = "team-session-gone"; // TeamSessionGoneEvent
pub const EVT_TEAM_LOCAL_MESSAGE: &str = "team-local-message"; // LocalMessageEvent
pub const EVT_SESSION_GRAPH_UPDATED: &str = "session-graph-updated"; // SessionGraphSnapshot
// == Lane I ==
pub const EVT_SPAWN_REQUESTS_UPDATED: &str = "orchestration-spawns-updated"; // Vec<SpawnRequestTicket>

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalMessageStatus {
    Delivered,
    Queued,
    Failed,
}

/// Emitted whenever a direct local session-to-session message is queued, delivered, or fails.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMessageEvent {
    pub id: String,
    pub from_session_id: Option<String>,
    pub from_title: String,
    pub to_session_id: String,
    pub to_title: String,
    pub status: LocalMessageStatus,
    pub woke_up: bool,
    pub preview: String,
    pub timestamp: String,
    /// True when this delivery came from a remote teammate under mutual "Control total".
    #[serde(default)]
    pub is_remote: bool,
}

/// Request parameters for direct local inter-session messaging (no human inbox approval).
#[derive(Debug, Clone)]
pub struct SendLocalMessageRequest {
    pub to: String,
    pub text: String,
    pub from_session_id: Option<String>,
    pub from_session_query: Option<String>,
}

/// Result returned to CLI/MCP callers after sending or queueing a direct local message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMessageReceipt {
    pub message_id: String,
    pub from_session_id: Option<String>,
    pub from_title: String,
    pub to_session_id: String,
    pub to_title: String,
    pub status: LocalMessageStatus,
    pub woke_up: bool,
    pub detail: Option<String>,
}

// == Lane I ==
/// Request to spawn a new worker session in an isolated git worktree with an initial task.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnSessionRequest {
    pub task: String,
    pub preset: Option<String>,
    pub branch: Option<String>,
    pub base_branch: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub title: Option<String>,
    pub from_session_id: Option<String>,
    pub from_session_query: Option<String>,
}

/// Why Velox put a worker on an account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountReason {
    /// The caller named it.
    Requested,
    OnlyAccount,
    OthersExhausted,
    /// Most usage left, its live workers counted in.
    MostLeft,
    FewestWorkers,
    LowerWeekly,
    LowerShort,
    ResetsSooner,
    Tie,
    /// Every account is used up; this one is usable again first.
    AllExhausted,
}

/// The account chosen for a worker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountChoice {
    /// Profile name, or "default".
    pub name: String,
    pub reason: AccountReason,
    /// When the account is usable again (RFC 3339). Only with `AllExhausted`, if known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<String>,
}

impl AccountChoice {
    /// One line for the agent that asked, e.g. `Account: personal (fewest live workers).`
    pub fn summary(&self) -> String {
        let why = match self.reason {
            AccountReason::Requested => "as requested",
            AccountReason::OnlyAccount => "only account",
            AccountReason::OthersExhausted => "the others are at their limit",
            AccountReason::MostLeft => "most usage left",
            AccountReason::FewestWorkers => "fewest live workers",
            AccountReason::LowerWeekly => "lower weekly usage",
            AccountReason::LowerShort => "lower 5h usage",
            AccountReason::ResetsSooner => "weekly limit resets sooner",
            AccountReason::Tie => "accounts are even",
            AccountReason::AllExhausted => {
                let when = self
                    .resets_at
                    .as_deref()
                    .map(|at| format!(" at {at}"))
                    .unwrap_or_default();
                return format!(
                    "Account: {}. WARNING: every account of this agent is at its usage limit; this one resets first{when}, so the worker may stop until then.",
                    self.name
                );
            }
        };
        format!("Account: {} ({why}).", self.name)
    }
}

/// Result returned by `session_spawn`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnSessionResult {
    pub request_id: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub title: String,
    pub branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub preset_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<AccountChoice>,
}

/// Lifecycle state of an agent-initiated worker spawn request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SpawnRequestState {
    Pending,
    Approved,
    Rejected,
    Expired,
}

/// Tracked worker spawn request (shown in Velox approval UI and queried via `session_spawn_result`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnRequestTicket {
    pub request_id: String,
    pub state: SpawnRequestState,
    pub from_session_id: String,
    pub from_session_title: String,
    /// Present when the requesting session is itself a worker spawned by another session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requester_leader_title: Option<String>,
    pub preset_id: String,
    pub preset_label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<AccountChoice>,
    pub repo_root: String,
    pub branch: String,
    pub base_branch: String,
    pub title: String,
    pub task: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch_options: Option<crate::domain::session::LaunchOptions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Resolves a session by query: exact ID -> exact title -> unique ID/title prefix (case-insensitive).
pub fn resolve_session_by_query<'a, T, FId, FTitle>(
    candidates: &'a [T],
    query: &str,
    scope_label: &str,
    id_of: FId,
    title_of: FTitle,
) -> Result<&'a T, String>
where
    FId: Fn(&T) -> &str + Copy,
    FTitle: Fn(&T) -> &str + Copy,
{
    let q = query.trim();
    if q.is_empty() {
        return Err("Session query must not be empty".to_string());
    }

    let format_list = |items: &[&T]| -> String {
        items
            .iter()
            .map(|s| format!("\"{}\" (id: {})", title_of(s), id_of(s)))
            .collect::<Vec<_>>()
            .join(", ")
    };

    let exact_ids: Vec<&T> = candidates
        .iter()
        .filter(|s| id_of(s).eq_ignore_ascii_case(q))
        .collect();
    if exact_ids.len() == 1 {
        return Ok(exact_ids[0]);
    }
    if exact_ids.len() > 1 {
        return Err(format!(
            "Ambiguous session ID '{q}' on {scope_label}. Candidates: {}",
            format_list(&exact_ids)
        ));
    }

    let exact_titles: Vec<&T> = candidates
        .iter()
        .filter(|s| title_of(s).eq_ignore_ascii_case(q))
        .collect();
    if exact_titles.len() == 1 {
        return Ok(exact_titles[0]);
    }
    if exact_titles.len() > 1 {
        return Err(format!(
            "Ambiguous session title '{q}' on {scope_label}. Candidates: {}",
            format_list(&exact_titles)
        ));
    }

    let q_lower = q.to_ascii_lowercase();
    let prefix_matches: Vec<&T> = candidates
        .iter()
        .filter(|s| {
            id_of(s).to_ascii_lowercase().starts_with(&q_lower)
                || title_of(s).to_ascii_lowercase().starts_with(&q_lower)
        })
        .collect();
    if prefix_matches.len() == 1 {
        return Ok(prefix_matches[0]);
    }
    if prefix_matches.len() > 1 {
        return Err(format!(
            "Ambiguous session prefix '{q}' on {scope_label}. Matching candidates: {}",
            format_list(&prefix_matches)
        ));
    }

    if candidates.is_empty() {
        Err(format!(
            "Unknown session '{q}': no sessions available on {scope_label}"
        ))
    } else {
        let all_refs: Vec<&T> = candidates.iter().collect();
        Err(format!(
            "Unknown session '{q}' on {scope_label}. Available sessions: {}",
            format_list(&all_refs)
        ))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamPtyOutputEvent {
    pub peer: String,
    pub session_id: String,
    pub generation: u64,
    pub end_offset: u64,
    pub data_b64: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamPtySnapshotEvent {
    pub peer: String,
    pub session_id: String,
    pub generation: u64,
    pub end_offset: u64,
    pub data_b64: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamPtyResizeEvent {
    pub peer: String,
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSessionGoneEvent {
    pub peer: String,
    pub session_id: String,
}

/// Implemented by `team::hub::TeamHub` (Lane A). Consumed by `team::mcp` (Lane B) and IPC.
pub trait TeamApi: Send + Sync {
    fn snapshot(&self) -> TeamSnapshot;

    /// Remote: forwards a `TaskRequest` and returns the ticket in `Pending`.
    /// Local: queues an incoming ticket for this machine's human (or delivers it right away when
    /// `team.autoApproveLocal` is on).
    fn send_task(&self, req: SendTaskRequest) -> BoxFuture<'_, VeloxResult<TaskTicket>>;

    fn task_status(&self, request_id: &str) -> Option<TaskTicket>;

    /// ANSI-stripped last `max_lines` lines of a session (remote: shared sessions only).
    fn read_session(
        &self,
        target: SessionTarget,
        max_lines: u32,
    ) -> BoxFuture<'_, VeloxResult<String>>;

    /// All non-exited local sessions (live + sleeping) for `session_list`.
    fn all_local_sessions(&self) -> Vec<LocalSessionInfo>;

    /// Sends a direct message to a local session without human inbox approval.
    fn send_local_message(
        &self,
        req: SendLocalMessageRequest,
    ) -> BoxFuture<'_, VeloxResult<LocalMessageReceipt>>;

    /// Current session leader/vassal hierarchy and direct-message traffic snapshot.
    fn session_graph(&self) -> crate::team::graph::SessionGraphSnapshot {
        crate::team::graph::SessionGraphSnapshot::empty()
    }

    /// Pins `leader_id` as the leader of `session_id` (`None` pins independent / no leader).
    fn set_session_leader(
        &self,
        _session_id: &str,
        _leader_id: Option<&str>,
    ) -> VeloxResult<crate::team::graph::SessionGraphSnapshot> {
        Err(crate::domain::error::VeloxError::InvalidInput(
            "Session graph is not supported by this backend".to_string(),
        ))
    }

    /// Clears a pinned leader choice so the session's leader is inferred from traffic again.
    fn reset_session_leader(
        &self,
        _session_id: &str,
    ) -> VeloxResult<crate::team::graph::SessionGraphSnapshot> {
        Err(crate::domain::error::VeloxError::InvalidInput(
            "Session graph is not supported by this backend".to_string(),
        ))
    }

    /// Map of known local session IDs to their titles (includes exited sessions when backed by `TeamHub`).
    fn local_session_titles(&self) -> std::collections::HashMap<String, String> {
        self.all_local_sessions()
            .into_iter()
            .map(|s| (s.info.id, s.info.title))
            .collect()
    }

    /// JSON an agent hook should print for `payload`, or `None` to leave the agent alone.
    fn agent_hook_event(
        &self,
        _session_id: &str,
        _agent: &str,
        _payload: &serde_json::Value,
    ) -> Option<serde_json::Value> {
        None
    }

    /// Starts handing `session_id` over to a fresh session. Returns the title it keeps.
    fn relay_session(&self, _session_id: &str, _handoff: &str) -> VeloxResult<String> {
        Err(crate::domain::error::VeloxError::InvalidInput(
            "Relaying sessions is not supported by this backend".to_string(),
        ))
    }

    /// Shows the steps `session_id` reports as done (`None` clears them).
    fn set_session_progress(
        &self,
        _session_id: &str,
        _update: Option<crate::progress::tasks::TaskUpdate>,
    ) -> VeloxResult<()> {
        Err(crate::domain::error::VeloxError::InvalidInput(
            "Session progress is not supported by this backend".to_string(),
        ))
    }

    /// Puts a worker spawned by `caller_id` to sleep. Returns its title.
    fn sleep_worker_session(
        &self,
        _caller_id: &str,
        _worker: &str,
    ) -> BoxFuture<'_, VeloxResult<String>> {
        Box::pin(async {
            Err(crate::domain::error::VeloxError::InvalidInput(
                "Putting sessions to sleep is not supported by this backend".to_string(),
            ))
        })
    }

    /// Deletes a worker spawned by `caller_id`: its session, worktree folder, and branch when its
    /// commits are saved in another one. Returns what was done, for the agent to read.
    fn remove_worker_session(
        &self,
        _caller_id: &str,
        _worker: &str,
        _discard_uncommitted: bool,
    ) -> BoxFuture<'_, VeloxResult<String>> {
        Box::pin(async {
            Err(crate::domain::error::VeloxError::InvalidInput(
                "Removing workers is not supported by this backend".to_string(),
            ))
        })
    }

    // == Lane I ==
    /// Queues a worker spawn request for human approval (default) or spawns immediately when
    /// `[orchestration] autoApproveSpawn` is enabled.
    fn spawn_session(
        &self,
        _req: SpawnSessionRequest,
    ) -> BoxFuture<'_, VeloxResult<SpawnSessionResult>> {
        Box::pin(async {
            Err(crate::domain::error::VeloxError::InvalidInput(
                "Session spawning is not supported by this backend".to_string(),
            ))
        })
    }

    /// Returns the current status of a spawn request by `requestId`.
    fn spawn_request_status(&self, _request_id: &str) -> Option<SpawnRequestTicket> {
        None
    }

    /// Lists recent spawn requests (newest first).
    fn list_spawn_requests(&self) -> Vec<SpawnRequestTicket> {
        Vec::new()
    }

    /// Approves (creating the worktree + worker session now) or rejects a pending spawn request.
    fn respond_spawn_request(
        &self,
        _request_id: &str,
        _accept: bool,
    ) -> BoxFuture<'_, VeloxResult<SpawnRequestTicket>> {
        Box::pin(async {
            Err(crate::domain::error::VeloxError::InvalidInput(
                "Session spawning is not supported by this backend".to_string(),
            ))
        })
    }
}
