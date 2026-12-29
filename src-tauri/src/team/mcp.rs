//! Built-in MCP server `velox-team` (served at `http://127.0.0.1:<mcpGatewayPort>/mcp/velox-team`).
//! Lane B owns this file.

use crate::mcp::builtin::BuiltinMcp;
use crate::progress::tasks::parse_update;
use crate::team::api::{
    resolve_session_by_query, BoxFuture, LocalMessageStatus, PeerConnectionKind, PeerStatus,
    SendLocalMessageRequest, SendTaskRequest, SessionTarget, SpawnRequestState,
    SpawnSessionRequest, TeamApi, TeamSnapshot,
};
use crate::team::graph::{LeaderSource, SessionGraphNode, SessionGraphSnapshot};
use crate::team::identity::short_endpoint_id;
use crate::team::protocol::{RemoteSessionInfo, TaskState, MAX_READ_LINES, MAX_TASK_TEXT_BYTES};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::sync::Arc;

/// Name under which the gateway serves this MCP server.
pub const TEAM_MCP_NAME: &str = "velox-team";

const DEFAULT_PROTOCOL_VERSION: &str = "2025-06-18";
const DEFAULT_READ_LINES: u32 = 60;

const JSONRPC_INVALID_REQUEST: i64 = -32600;
const JSONRPC_METHOD_NOT_FOUND: i64 = -32601;
const JSONRPC_INVALID_PARAMS: i64 = -32602;

pub struct TeamMcp {
    api: Arc<dyn TeamApi>,
}

impl TeamMcp {
    pub fn new(api: Arc<dyn TeamApi>) -> Self {
        Self { api }
    }

    async fn dispatch(
        &self,
        method: &str,
        params: Option<&Value>,
        id: Value,
        caller_session_id: Option<&str>,
    ) -> Value {
        match method {
            "initialize" => {
                let protocol_version = params
                    .and_then(|p| p.get("protocolVersion"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .unwrap_or(DEFAULT_PROTOCOL_VERSION);
                jsonrpc_ok(
                    id,
                    json!({
                        "protocolVersion": protocol_version,
                        "capabilities": {
                            "tools": { "listChanged": false }
                        },
                        "serverInfo": {
                            "name": TEAM_MCP_NAME,
                            "version": env!("CARGO_PKG_VERSION"),
                        },
                        "instructions": "Collaborate with local Velox sessions and remote teammates. For direct local session-to-session messaging on this PC (no approval needed): call session_list, then session_send with target and text (and team_read_session for output). For teammates' shared sessions: call team_list first, then use team_send_task — a human on the receiving machine must accept every task; nothing runs automatically. Poll team_task_status with the returned request_id."
                    }),
                )
            }
            "ping" => jsonrpc_ok(id, json!({})),
            "tools/list" => jsonrpc_ok(id, json!({ "tools": tool_definitions() })),
            "tools/call" => self.handle_tools_call(params, id, caller_session_id).await,
            _ => jsonrpc_error(id, JSONRPC_METHOD_NOT_FOUND, format!("Method not found: {method}")),
        }
    }

    async fn handle_tools_call(
        &self,
        params: Option<&Value>,
        id: Value,
        caller_session_id: Option<&str>,
    ) -> Value {
        let Some(params_obj) = params.and_then(Value::as_object) else {
            return jsonrpc_error(id, JSONRPC_INVALID_PARAMS, "Invalid params: expected an object");
        };

        let Some(tool_name) = params_obj.get("name").and_then(Value::as_str) else {
            return jsonrpc_error(
                id,
                JSONRPC_INVALID_PARAMS,
                "Invalid params: missing string tool name",
            );
        };

        let args = match params_obj.get("arguments") {
            None | Some(Value::Null) => serde_json::Map::new(),
            Some(Value::Object(map)) => map.clone(),
            Some(_) => {
                return jsonrpc_error(
                    id,
                    JSONRPC_INVALID_PARAMS,
                    "Invalid params: arguments must be an object",
                );
            }
        };

        let result = match tool_name {
            "session_list" => self.tool_session_list(&args, caller_session_id),
            "session_send" => self.tool_session_send(&args, caller_session_id).await,
            "session_graph" => self.tool_session_graph(),
            "session_set_leader" => self.tool_session_set_leader(&args, caller_session_id),
            // == Lane I ==
            "session_spawn" => self.tool_session_spawn(&args, caller_session_id).await,
            "session_spawn_result" => self.tool_session_spawn_result(&args),
            "session_sleep" => self.tool_session_sleep(&args, caller_session_id).await,
            "session_remove" => self.tool_session_remove(&args, caller_session_id).await,
            "session_relay" => self.tool_session_relay(&args, caller_session_id),
            "session_progress" => self.tool_session_progress(&args, caller_session_id),
            "team_list" => self.tool_list(),
            "team_send_task" => self.tool_send_task(&args, caller_session_id).await,
            "team_task_status" => self.tool_task_status(&args),
            "team_read_session" => self.tool_read_session(&args).await,
            _ => {
                return jsonrpc_error(
                    id,
                    JSONRPC_INVALID_PARAMS,
                    format!("Unknown tool: {tool_name}"),
                );
            }
        };

        jsonrpc_ok(id, result)
    }

    fn tool_session_list(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let show_all = args.get("all").and_then(Value::as_bool).unwrap_or(false);
        let mut sessions = self.api.all_local_sessions();
        let graph = self.api.session_graph();
        let titles = self.api.local_session_titles();
        let node_by_id: HashMap<&str, &SessionGraphNode> = graph
            .nodes
            .iter()
            .map(|n| (n.session_id.as_str(), n))
            .collect();

        // Sleeping sessions fill the reader's context, so they are only counted. The caller's
        // own leader and workers always stay in the list.
        let leader_of = |id: &str| node_by_id.get(id).and_then(|n| n.leader_id.as_deref());
        let total = sessions.len();
        if !show_all {
            sessions.retain(|s| {
                s.info.status != crate::domain::session::SessionStatus::Sleeping
                    || caller_session_id.is_some_and(|cid| {
                        cid.eq_ignore_ascii_case(&s.info.id)
                            || leader_of(&s.info.id) == Some(cid)
                            || leader_of(cid) == Some(s.info.id.as_str())
                    })
            });
        }
        let sleeping_hidden = total - sessions.len();

        let mut out = String::new();
        let _ = writeln!(out, "Local Velox sessions ({}):", sessions.len());
        if sessions.is_empty() {
            let _ = writeln!(out, "  (none)");
        } else {
            for s in &sessions {
                let is_self = caller_session_id
                    .is_some_and(|cid| cid.eq_ignore_ascii_case(&s.info.id));
                let tag = if is_self { Some("current session") } else { None };
                let mut extras: Vec<String> = Vec::new();
                if let Some(ref branch) = s.branch {
                    extras.push(format!("branch={branch}"));
                }
                if let Some(lid) = node_by_id
                    .get(s.info.id.as_str())
                    .and_then(|n| n.leader_id.as_deref())
                {
                    let ltitle = session_display_title(&titles, lid);
                    let lshort = short_id(lid);
                    extras.push(format!("leader=\"{ltitle}\" ({lshort})"));
                }
                let extra_str = (!extras.is_empty()).then(|| extras.join(", "));
                write_session_line_with_extra(&mut out, tag, &s.info, extra_str.as_deref());
            }
        }
        if sleeping_hidden > 0 {
            let _ = writeln!(
                out,
                "  + {sleeping_hidden} sleeping, not shown: `velox list --all` or session_list with all=true. You can message them by title without listing them."
            );
        }

        let structured_sessions: Vec<Value> = sessions
            .iter()
            .map(|s| {
                let is_self = caller_session_id
                    .is_some_and(|cid| cid.eq_ignore_ascii_case(&s.info.id));
                let node = node_by_id.get(s.info.id.as_str()).copied();
                let leader_id = node.and_then(|n| n.leader_id.as_deref());
                let leader_source = node.and_then(|n| n.leader_source);
                json!({
                    "id": s.info.id,
                    "sessionId": s.info.id,
                    "shortId": short_id(&s.info.id),
                    "title": s.info.title,
                    "agentKind": s.info.agent_kind,
                    "activeAgent": s.info.active_agent,
                    "status": s.info.status,
                    "folder": s.info.folder,
                    "branch": s.branch,
                    "shared": s.shared,
                    "summary": s.info.summary,
                    "lastActiveAt": s.info.last_active_at,
                    "isSelf": is_self,
                    "leaderId": leader_id,
                    "leaderSource": leader_source,
                })
            })
            .collect();

        json!({
            "content": [{ "type": "text", "text": out.trim_end() }],
            "structuredContent": {
                "currentSessionId": caller_session_id,
                "sessions": structured_sessions,
                "sleepingHidden": sleeping_hidden,
            },
            "isError": false
        })
    }

    fn tool_session_graph(&self) -> Value {
        let snap = self.api.session_graph();
        let titles = self.api.local_session_titles();
        let text = format_session_graph(&snap, &titles);
        let structured = serde_json::to_value(&snap).unwrap_or(Value::Null);
        json!({
            "content": [{ "type": "text", "text": text }],
            "structuredContent": structured,
            "isError": false
        })
    }

    fn tool_session_set_leader(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let session_query = match required_non_empty_string(args, "session") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let leader_arg = match optional_string_arg(args, "leader") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let from_session = match optional_string_arg(args, "from_session") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };

        let candidates = self.local_graph_candidates();
        let target = match resolve_session_by_query(
            &candidates,
            &session_query,
            "this machine",
            |s| &s.id,
            |s| &s.title,
        ) {
            Ok(s) => s.clone(),
            Err(msg) => return tool_error(msg),
        };

        if let Some(ref mode) = leader_arg {
            if mode.eq_ignore_ascii_case("none") {
                return match self.api.set_session_leader(&target.id, None) {
                    Ok(snap) => {
                        let text = format!(
                            "Pinned \"{}\" ({}) as independent (no leader).",
                            target.title,
                            short_id(&target.id)
                        );
                        let structured = serde_json::to_value(&snap).unwrap_or(Value::Null);
                        json!({
                            "content": [{ "type": "text", "text": text }],
                            "structuredContent": structured,
                            "isError": false
                        })
                    }
                    Err(err) => tool_error(format!("Failed to set leader: {err}")),
                };
            }
            if mode.eq_ignore_ascii_case("auto") {
                return match self.api.reset_session_leader(&target.id) {
                    Ok(snap) => {
                        let text = format!(
                            "Reset leader for \"{}\" ({}) to automatic inference.",
                            target.title,
                            short_id(&target.id)
                        );
                        let structured = serde_json::to_value(&snap).unwrap_or(Value::Null);
                        json!({
                            "content": [{ "type": "text", "text": text }],
                            "structuredContent": structured,
                            "isError": false
                        })
                    }
                    Err(err) => tool_error(format!("Failed to reset leader: {err}")),
                };
            }
        }

        let leader_query = leader_arg
            .or_else(|| {
                caller_session_id
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            })
            .or(from_session);

        let Some(leader_query) = leader_query else {
            return tool_error(
                "Missing 'leader' argument and no caller session (X-Velox-Session or from_session) was provided. Pass 'leader' explicitly, or run inside a Velox session.",
            );
        };

        let leader = match resolve_session_by_query(
            &candidates,
            &leader_query,
            "this machine",
            |s| &s.id,
            |s| &s.title,
        ) {
            Ok(s) => s.clone(),
            Err(msg) => return tool_error(format!("Could not resolve leader: {msg}")),
        };

        match self.api.set_session_leader(&target.id, Some(&leader.id)) {
            Ok(snap) => {
                let text = format!(
                    "Pinned \"{}\" ({}) as leader of \"{}\" ({}).",
                    leader.title,
                    short_id(&leader.id),
                    target.title,
                    short_id(&target.id)
                );
                let structured = serde_json::to_value(&snap).unwrap_or(Value::Null);
                json!({
                    "content": [{ "type": "text", "text": text }],
                    "structuredContent": structured,
                    "isError": false
                })
            }
            Err(err) => tool_error(format!("Failed to set leader: {err}")),
        }
    }

    fn local_graph_candidates(&self) -> Vec<LocalSessionRef> {
        let mut seen: HashSet<String> = HashSet::new();
        let mut out = Vec::new();
        for s in self.api.all_local_sessions() {
            if seen.insert(s.info.id.clone()) {
                out.push(LocalSessionRef {
                    id: s.info.id,
                    title: s.info.title,
                });
            }
        }
        let titles = self.api.local_session_titles();
        for node in self.api.session_graph().nodes {
            if seen.insert(node.session_id.clone()) {
                let title = session_display_title(&titles, &node.session_id);
                out.push(LocalSessionRef {
                    id: node.session_id,
                    title,
                });
            }
        }
        out
    }

    async fn tool_session_send(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let to = match required_non_empty_string(args, "to") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let text = match args.get("text").and_then(Value::as_str) {
            Some(t) if !t.trim().is_empty() => t.to_string(),
            Some(_) => return tool_error("text must not be empty or whitespace-only"),
            None => return tool_error("Missing required string argument: text"),
        };
        if text.len() > MAX_TASK_TEXT_BYTES {
            return tool_error(format!(
                "text is {} bytes, which exceeds the maximum of {MAX_TASK_TEXT_BYTES} bytes",
                text.len()
            ));
        }
        let from_session = match optional_string_arg(args, "from_session") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };

        let req = SendLocalMessageRequest {
            to,
            text,
            from_session_id: caller_session_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            from_session_query: from_session,
        };

        match self.api.send_local_message(req).await {
            Ok(receipt) => {
                let text_summary = match receipt.status {
                    LocalMessageStatus::Delivered => {
                        let wake_note = if receipt.woke_up {
                            " (woke sleeping session)"
                        } else {
                            ""
                        };
                        format!(
                            "Message delivered directly from \"{}\" to \"{}\"{wake_note}.",
                            receipt.from_title, receipt.to_title
                        )
                    }
                    LocalMessageStatus::Queued => {
                        let detail = receipt
                            .detail
                            .as_deref()
                            .map(|d| format!(" {d}"))
                            .unwrap_or_default();
                        format!(
                            "Message queued for \"{}\" from \"{}\".{detail}",
                            receipt.to_title, receipt.from_title
                        )
                    }
                    LocalMessageStatus::Failed => {
                        let detail = receipt
                            .detail
                            .as_deref()
                            .unwrap_or("Failed to deliver message");
                        return tool_error(detail);
                    }
                };
                let structured = serde_json::to_value(&receipt).unwrap_or(Value::Null);
                json!({
                    "content": [{ "type": "text", "text": text_summary }],
                    "structuredContent": structured,
                    "isError": false
                })
            }
            Err(err) => tool_error(format!("Failed to send message: {err}")),
        }
    }

    // == Lane I ==
    async fn tool_session_spawn(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let task = match args.get("task").and_then(Value::as_str) {
            Some(t) if !t.trim().is_empty() => t.to_string(),
            Some(_) => return tool_error("task must not be empty or whitespace-only"),
            None => return tool_error("Missing required string argument: task"),
        };
        if task.len() > MAX_TASK_TEXT_BYTES {
            return tool_error(format!(
                "task is {} bytes, which exceeds the maximum of {MAX_TASK_TEXT_BYTES} bytes",
                task.len()
            ));
        }
        let preset = match optional_string_arg(args, "preset") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let branch = match optional_string_arg(args, "branch") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let base_branch = match optional_string_arg(args, "baseBranch") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let title = match optional_string_arg(args, "title") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let model = match optional_string_arg(args, "model") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let effort = match optional_string_arg(args, "effort") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let from_session = match optional_string_arg(args, "from_session") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };

        let req = SpawnSessionRequest {
            task,
            preset,
            branch,
            base_branch,
            model,
            effort,
            title,
            from_session_id: caller_session_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            from_session_query: from_session,
        };

        match self.api.spawn_session(req).await {
            Ok(res) => {
                let mut text = if res.status == "pending" {
                    format!(
                        "Spawn request queued (requestId={}, status=pending, branch={}). Waiting for the user to approve in Velox; poll session_spawn_result with this requestId.",
                        res.request_id, res.branch
                    )
                } else {
                    format!(
                        "Spawned worker \"{}\" (requestId={}, sessionId={}, branch={}, status={}) at {}.",
                        res.title,
                        res.request_id,
                        res.session_id.as_deref().unwrap_or(""),
                        res.branch,
                        res.status,
                        res.worktree_path.as_deref().unwrap_or("")
                    )
                };
                if let Some(account) = &res.account {
                    text = format!("{text} {}", account.summary());
                }
                let structured = serde_json::to_value(&res).unwrap_or(Value::Null);
                json!({
                    "content": [{ "type": "text", "text": text }],
                    "structuredContent": structured,
                    "isError": false
                })
            }
            Err(err) => tool_error(format!("Failed to spawn worker session: {err}")),
        }
    }

    async fn tool_session_sleep(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let Some(caller) = caller_session_id else {
            return tool_error("Could not identify calling session (missing X-Velox-Session header)");
        };
        let Some(worker) = args.get("session").and_then(Value::as_str) else {
            return tool_error("Missing required string argument: session");
        };
        match self.api.sleep_worker_session(caller, worker).await {
            Ok(title) => tool_text(format!(
                "Worker \"{title}\" is asleep; a message wakes it. Its branch and conversation are kept, until Velox deletes it once all its work is in the default branch."
            )),
            Err(err) => tool_error(format!("Failed to put worker to sleep: {err}")),
        }
    }

    async fn tool_session_remove(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let Some(caller) = caller_session_id else {
            return tool_error("Could not identify calling session (missing X-Velox-Session header)");
        };
        let Some(worker) = args.get("session").and_then(Value::as_str) else {
            return tool_error("Missing required string argument: session");
        };
        let discard = match args.get("discardUncommitted") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => return tool_error("discardUncommitted must be a boolean"),
        };
        match self.api.remove_worker_session(caller, worker, discard).await {
            Ok(done) => tool_text(done),
            Err(err) => tool_error(format!("Failed to remove worker \"{worker}\": {err}")),
        }
    }

    fn tool_session_relay(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let Some(caller) = caller_session_id else {
            return tool_error("Could not identify calling session (missing X-Velox-Session header)");
        };
        let Some(handoff) = args.get("handoff").and_then(Value::as_str) else {
            return tool_error("Missing required string argument: handoff");
        };
        match self.api.relay_session(caller, handoff) {
            Ok(title) => tool_text(format!(
                "Relay started: a fresh session is taking over \"{title}\". End your turn now and do no more work here: Velox then closes this session."
            )),
            Err(err) => tool_error(format!("Failed to relay session: {err}")),
        }
    }

    fn tool_session_progress(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let Some(caller) = caller_session_id else {
            return tool_error("Could not identify calling session (missing X-Velox-Session header)");
        };
        let update = match parse_update(args) {
            Ok(update) => update,
            Err(err) => return tool_error(err),
        };
        let done = match &update {
            Some(u) => format!("Progress shown in Velox: {}/{}.", u.done, u.total),
            None => "Progress cleared.".to_string(),
        };
        match self.api.set_session_progress(caller, update) {
            Ok(()) => tool_text(done),
            Err(err) => tool_error(format!("Failed to report progress: {err}")),
        }
    }

    fn tool_session_spawn_result(&self, args: &serde_json::Map<String, Value>) -> Value {
        let request_id = match args
            .get("requestId")
            .or_else(|| args.get("request_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(v) => v.to_string(),
            None => return tool_error("Missing required string argument: requestId"),
        };

        let Some(ticket) = self.api.spawn_request_status(&request_id) else {
            return tool_error(format!("Unknown spawn requestId: {request_id}"));
        };

        let status_label = match ticket.state {
            SpawnRequestState::Pending => "pending",
            SpawnRequestState::Approved => "approved",
            SpawnRequestState::Rejected => "rejected",
            SpawnRequestState::Expired => "expired",
        };

        let text = match ticket.state {
            SpawnRequestState::Pending => format!(
                "Spawn request {} (branch={}) is still pending human approval in Velox.",
                ticket.request_id, ticket.branch
            ),
            SpawnRequestState::Approved => format!(
                "Spawn request {} approved: sessionId={}, title=\"{}\", branch={}.",
                ticket.request_id,
                ticket.session_id.as_deref().unwrap_or(""),
                ticket.title,
                ticket.branch
            ),
            SpawnRequestState::Rejected => format!(
                "Spawn request {} was rejected by the user.",
                ticket.request_id
            ),
            SpawnRequestState::Expired => format!(
                "Spawn request {} expired after 30 minutes without approval.",
                ticket.request_id
            ),
        };

        let structured = json!({
            "requestId": ticket.request_id,
            "status": status_label,
            "state": ticket.state,
            "sessionId": ticket.session_id,
            "title": ticket.title,
            "branch": ticket.branch,
            "worktreePath": ticket.worktree_path,
            "message": ticket.message,
        });

        json!({
            "content": [{ "type": "text", "text": text }],
            "structuredContent": structured,
            "isError": false
        })
    }

    fn tool_list(&self) -> Value {
        let snap = self.api.snapshot();
        let text = format_team_snapshot(&snap);
        let structured = serde_json::to_value(&snap).unwrap_or(Value::Null);
        json!({
            "content": [{ "type": "text", "text": text }],
            "structuredContent": structured,
            "isError": false
        })
    }

    async fn tool_send_task(
        &self,
        args: &serde_json::Map<String, Value>,
        caller_session_id: Option<&str>,
    ) -> Value {
        let peer_arg = match optional_string_arg(args, "peer") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let session_query = match required_non_empty_string(args, "session") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let text = match args.get("text").and_then(Value::as_str) {
            Some(t) if !t.trim().is_empty() => t.to_string(),
            Some(_) => return tool_error("text must not be empty or whitespace-only"),
            None => return tool_error("Missing required string argument: text"),
        };
        if text.len() > MAX_TASK_TEXT_BYTES {
            return tool_error(format!(
                "text is {} bytes, which exceeds the maximum of {MAX_TASK_TEXT_BYTES} bytes",
                text.len()
            ));
        }
        let explicit_from = match optional_string_arg(args, "from_session") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let from_session = explicit_from.or_else(|| {
            caller_session_id.and_then(|cid| {
                self.api
                    .all_local_sessions()
                    .into_iter()
                    .find(|s| s.info.id.eq_ignore_ascii_case(cid))
                    .map(|s| s.info.title)
            })
        });

        let snap = self.api.snapshot();
        let resolved = match resolve_target(&snap, peer_arg.as_deref(), &session_query) {
            Ok(target) => target,
            Err(msg) => return tool_error(msg),
        };

        let req = SendTaskRequest {
            peer: resolved.peer_name.clone(),
            session_id: resolved.session.id.clone(),
            text,
            from_session,
        };

        let full_control_active = resolved.peer_name.as_deref().is_some_and(|pname| {
            snap.peers
                .iter()
                .any(|p| p.name == pname && p.full_control_active)
        });

        match self.api.send_task(req).await {
            Ok(ticket) => {
                let status_line = match ticket.state {
                    TaskState::Pending if full_control_active => format!(
                        "Task sent (request_id: {}, state: pending). Mutual Control total is active with {} so it delivers automatically without manual approval. Poll team_task_status with this request_id to confirm delivery.",
                        ticket.request_id, resolved.human_name
                    ),
                    TaskState::Pending => format!(
                        "Task queued (request_id: {}, state: pending). Waiting for {} to accept in Velox. Poll team_task_status with this request_id to check progress.",
                        ticket.request_id, resolved.human_name
                    ),
                    TaskState::Delivered => format!(
                        "Task delivered (request_id: {}, state: delivered) to \"{}\".",
                        ticket.request_id, resolved.session.title
                    ),
                    other => format!(
                        "Task created (request_id: {}, state: {}).{}",
                        ticket.request_id,
                        task_state_label(other),
                        ticket
                            .message
                            .as_deref()
                            .map(|m| format!(" {m}"))
                            .unwrap_or_default()
                    ),
                };
                let structured = serde_json::to_value(&ticket).unwrap_or(Value::Null);
                json!({
                    "content": [{ "type": "text", "text": status_line }],
                    "structuredContent": structured,
                    "isError": false
                })
            }
            Err(err) => tool_error(format!("Failed to send task: {err}")),
        }
    }

    fn tool_task_status(&self, args: &serde_json::Map<String, Value>) -> Value {
        let request_id = match required_non_empty_string(args, "request_id") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };

        let Some(ticket) = self.api.task_status(&request_id) else {
            return tool_error(format!("Unknown task request_id: {request_id}"));
        };

        let mut summary = format!(
            "Task {} for session \"{}\": state={}",
            ticket.request_id,
            ticket
                .session_title
                .as_deref()
                .unwrap_or(ticket.session_id.as_str()),
            task_state_label(ticket.state)
        );
        if let Some(msg) = ticket.message.as_deref().filter(|m| !m.trim().is_empty()) {
            let _ = write!(summary, " — {msg}");
        }
        if ticket.state == TaskState::Pending {
            summary.push_str(
                ". Still waiting for the human to accept or reject in Velox; poll team_task_status again shortly.",
            );
        }

        let structured = serde_json::to_value(&ticket).unwrap_or(Value::Null);
        json!({
            "content": [{ "type": "text", "text": summary }],
            "structuredContent": structured,
            "isError": false
        })
    }

    async fn tool_read_session(&self, args: &serde_json::Map<String, Value>) -> Value {
        let peer_arg = match optional_string_arg(args, "peer") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let session_query = match required_non_empty_string(args, "session") {
            Ok(v) => v,
            Err(msg) => return tool_error(msg),
        };
        let max_lines = match parse_lines_arg(args.get("lines")) {
            Ok(n) => n,
            Err(msg) => return tool_error(msg),
        };

        let snap = self.api.snapshot();
        let resolved = match resolve_target(&snap, peer_arg.as_deref(), &session_query) {
            Ok(target) => target,
            Err(msg) => return tool_error(msg),
        };

        let target = SessionTarget {
            peer: resolved.peer_name,
            session_id: resolved.session.id,
        };
        match self.api.read_session(target, max_lines).await {
            Ok(output) => json!({
                "content": [{ "type": "text", "text": output }],
                "isError": false
            }),
            Err(err) => tool_error(format!("Failed to read session: {err}")),
        }
    }
}

impl BuiltinMcp for TeamMcp {
    fn handle_agent_hook(
        &self,
        session_id: &str,
        agent: &str,
        payload: Value,
    ) -> BoxFuture<'_, Option<Value>> {
        let (api, session_id, agent) =
            (Arc::clone(&self.api), session_id.to_string(), agent.to_string());
        // Reads a transcript from disk, so keep it off the async workers.
        Box::pin(async move {
            tokio::task::spawn_blocking(move || api.agent_hook_event(&session_id, &agent, &payload))
                .await
                .ok()
                .flatten()
        })
    }

    fn handle_jsonrpc(&self, request: Value) -> BoxFuture<'_, Option<Value>> {
        self.handle_jsonrpc_with_session(request, None)
    }

    fn handle_jsonrpc_with_session(
        &self,
        request: Value,
        session_id: Option<String>,
    ) -> BoxFuture<'_, Option<Value>> {
        Box::pin(async move {
            if request.is_array() {
                return Some(jsonrpc_error(
                    Value::Null,
                    JSONRPC_INVALID_REQUEST,
                    "Invalid Request: batch requests are not supported",
                ));
            }

            let Some(obj) = request.as_object() else {
                return Some(jsonrpc_error(
                    Value::Null,
                    JSONRPC_INVALID_REQUEST,
                    "Invalid Request: expected a JSON object",
                ));
            };

            let raw_id = obj.get("id");
            let id_valid = raw_id
                .map(|v| v.is_string() || v.is_number() || v.is_null())
                .unwrap_or(true);
            if !id_valid {
                return Some(jsonrpc_error(
                    Value::Null,
                    JSONRPC_INVALID_REQUEST,
                    "Invalid Request: id must be string, number, or null",
                ));
            }
            let error_id = raw_id.cloned().unwrap_or(Value::Null);

            if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
                return Some(jsonrpc_error(
                    error_id,
                    JSONRPC_INVALID_REQUEST,
                    "Invalid Request: jsonrpc must be \"2.0\"",
                ));
            }

            let Some(method) = obj
                .get("method")
                .and_then(Value::as_str)
                .filter(|m| !m.is_empty())
            else {
                return Some(jsonrpc_error(
                    error_id,
                    JSONRPC_INVALID_REQUEST,
                    "Invalid Request: missing method string",
                ));
            };

            if method.starts_with("notifications/") || raw_id.is_none() {
                return None;
            }

            let id = raw_id.cloned().unwrap_or(Value::Null);
            let params = obj.get("params");
            Some(
                self.dispatch(method, params, id, session_id.as_deref())
                    .await,
            )
        })
    }
}

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

fn tool_text(message: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": message.into() }],
        "isError": false
    })
}

fn tool_error(message: impl Into<String>) -> Value {
    json!({
        "content": [{ "type": "text", "text": message.into() }],
        "isError": true
    })
}

fn optional_string_arg(
    args: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Option<String>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        Some(_) => Err(format!("Argument '{key}' must be a string")),
    }
}

fn required_non_empty_string(
    args: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<String, String> {
    match args.get(key) {
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Err(format!("Argument '{key}' must not be empty"))
            } else {
                Ok(trimmed.to_string())
            }
        }
        Some(_) => Err(format!("Argument '{key}' must be a string")),
        None => Err(format!("Missing required string argument: {key}")),
    }
}

fn parse_lines_arg(value: Option<&Value>) -> Result<u32, String> {
    match value {
        None | Some(Value::Null) => Ok(DEFAULT_READ_LINES),
        Some(Value::Number(n)) => {
            let Some(lines) = n.as_u64() else {
                return Err("Argument 'lines' must be a positive integer".to_string());
            };
            if lines == 0 {
                return Err("Argument 'lines' must be at least 1".to_string());
            }
            let capped = u32::try_from(lines.min(u64::from(MAX_READ_LINES)))
                .unwrap_or(MAX_READ_LINES);
            Ok(capped)
        }
        Some(_) => Err("Argument 'lines' must be an integer".to_string()),
    }
}

struct ResolvedTarget {
    peer_name: Option<String>,
    human_name: String,
    session: RemoteSessionInfo,
}

fn resolve_target(
    snap: &TeamSnapshot,
    peer_arg: Option<&str>,
    session_query: &str,
) -> Result<ResolvedTarget, String> {
    let is_local = match peer_arg {
        None => true,
        Some(p) => p.trim().is_empty() || p.trim().eq_ignore_ascii_case("local"),
    };

    if is_local {
        let candidates: Vec<&RemoteSessionInfo> =
            snap.local_sessions.iter().map(|s| &s.info).collect();
        let session = resolve_session(&candidates, session_query, "this machine")?.clone();
        return Ok(ResolvedTarget {
            peer_name: None,
            human_name: snap.display_name.clone(),
            session,
        });
    }

    let peer_query = peer_arg.unwrap_or("").trim();
    let peer = resolve_peer(&snap.peers, peer_query)?;
    if !peer.online {
        let err_suffix = peer
            .last_error
            .as_deref()
            .map(|e| format!(" ({e})"))
            .unwrap_or_default();
        return Err(format!("Peer '{}' is currently offline{err_suffix}", peer.name));
    }

    let candidates: Vec<&RemoteSessionInfo> = peer.sessions.iter().collect();
    let scope = format!("peer '{}'", peer.name);
    let session = resolve_session(&candidates, session_query, &scope)?.clone();
    let human_name = peer
        .display_name
        .clone()
        .unwrap_or_else(|| peer.name.clone());

    Ok(ResolvedTarget {
        peer_name: Some(peer.name.clone()),
        human_name,
        session,
    })
}

fn resolve_peer<'a>(peers: &'a [PeerStatus], query: &str) -> Result<&'a PeerStatus, String> {
    if let Some(exact) = peers.iter().find(|p| p.name == query) {
        return Ok(exact);
    }
    let ci_matches: Vec<&PeerStatus> = peers
        .iter()
        .filter(|p| p.name.eq_ignore_ascii_case(query))
        .collect();
    if ci_matches.len() == 1 {
        return Ok(ci_matches[0]);
    }
    if ci_matches.len() > 1 {
        let names = ci_matches
            .iter()
            .map(|p| p.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!("Ambiguous peer '{query}'. Matches: {names}"));
    }

    let available = if peers.is_empty() {
        "none configured".to_string()
    } else {
        peers
            .iter()
            .map(|p| {
                let state = if p.online { "online" } else { "offline" };
                format!("{} ({state})", p.name)
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    Err(format!("Unknown peer '{query}'. Available peers: {available}"))
}

fn resolve_session<'a>(
    candidates: &[&'a RemoteSessionInfo],
    query: &str,
    scope_label: &str,
) -> Result<&'a RemoteSessionInfo, String> {
    resolve_session_by_query(candidates, query, scope_label, |s| &s.id, |s| &s.title).copied()
}

fn task_state_label(state: TaskState) -> &'static str {
    match state {
        TaskState::Pending => "pending",
        TaskState::Accepted => "accepted",
        TaskState::Delivered => "delivered",
        TaskState::Rejected => "rejected",
        TaskState::Failed => "failed",
        TaskState::Expired => "expired",
    }
}

fn format_team_snapshot(snap: &TeamSnapshot) -> String {
    let mut out = String::new();
    let short_id = snap
        .endpoint_id
        .as_deref()
        .map(short_endpoint_id)
        .unwrap_or_else(|| "unavailable".to_string());
    let status = if !snap.enabled {
        "offline"
    } else if snap.endpoint_ready {
        "ready"
    } else {
        "starting"
    };
    let _ = writeln!(
        out,
        "This machine: {} | team={} | id={short_id} | status={status}",
        snap.display_name,
        if snap.enabled { "enabled" } else { "disabled" }
    );
    if let Some(relay) = snap.home_relay_url.as_deref() {
        let _ = writeln!(out, "Home relay: {relay}");
    }
    if let Some(err) = snap.server_error.as_deref() {
        let _ = writeln!(out, "Endpoint note: {err}");
    }
    if !snap.watchers.is_empty() {
        let _ = writeln!(out, "Connected watchers: {}", snap.watchers.join(", "));
    }

    let _ = writeln!(out, "\nLocal live sessions ({}):", snap.local_sessions.len());
    if snap.local_sessions.is_empty() {
        let _ = writeln!(out, "  (none)");
    } else {
        for s in &snap.local_sessions {
            let tag = if s.shared { "shared" } else { "not shared" };
            write_session_line(&mut out, Some(tag), &s.info);
        }
    }

    let _ = writeln!(out, "\nPeers ({}):", snap.peers.len());
    if snap.peers.is_empty() {
        let _ = writeln!(out, "  (none)");
    } else {
        for peer in &snap.peers {
            let mut tags: Vec<String> = Vec::new();
            if peer.online {
                tags.push("online".to_string());
                if let Some(kind) = peer.connection_kind {
                    let kind_label = match kind {
                        PeerConnectionKind::Direct => "direct",
                        PeerConnectionKind::Relay => "relay",
                    };
                    if let Some(rtt) = peer.rtt_ms {
                        tags.push(format!("{kind_label} {rtt}ms"));
                    } else {
                        tags.push(kind_label.to_string());
                    }
                }
                if peer.full_control_active {
                    tags.push("full control".to_string());
                }
            } else {
                tags.push("offline".to_string());
            }
            let state = tags.join(" · ");
            let display = peer
                .display_name
                .as_deref()
                .filter(|d| *d != peer.name)
                .map(|d| format!(" (display: {d})"))
                .unwrap_or_default();
            let err = peer
                .last_error
                .as_deref()
                .map(|e| format!(" — {e}"))
                .unwrap_or_default();
            let peer_id_label = if peer.endpoint_id.trim().is_empty() {
                "missing id".to_string()
            } else {
                short_endpoint_id(&peer.endpoint_id)
            };
            let _ = writeln!(
                out,
                "  * {}{} [{state}] ({peer_id_label}){err}",
                peer.name, display
            );
            if peer.sessions.is_empty() {
                let _ = writeln!(out, "      (no shared sessions)");
            } else {
                for s in &peer.sessions {
                    write_session_line(&mut out, None, s);
                }
            }
        }
    }

    out.trim_end().to_string()
}

#[derive(Clone)]
struct LocalSessionRef {
    id: String,
    title: String,
}

fn short_id(id: &str) -> String {
    id.trim().chars().take(8).collect()
}

fn session_display_title(titles: &HashMap<String, String>, id: &str) -> String {
    titles
        .get(id)
        .map(String::as_str)
        .filter(|t| !t.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| short_id(id))
}

fn format_session_graph(
    snap: &SessionGraphSnapshot,
    titles: &HashMap<String, String>,
) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "Session graph ({} sessions):", snap.nodes.len());

    if snap.nodes.is_empty() {
        let _ = writeln!(out, "  (none)");
    } else {
        let node_ids: HashSet<&str> = snap.nodes.iter().map(|n| n.session_id.as_str()).collect();
        let mut children: HashMap<&str, Vec<&SessionGraphNode>> = HashMap::new();
        let mut roots: Vec<&SessionGraphNode> = Vec::new();

        for node in &snap.nodes {
            match node.leader_id.as_deref() {
                Some(lid) if lid != node.session_id && node_ids.contains(lid) => {
                    children.entry(lid).or_default().push(node);
                }
                _ => roots.push(node),
            }
        }

        let mut visited: HashSet<&str> = HashSet::new();
        for root in roots {
            if !visited.insert(root.session_id.as_str()) {
                continue;
            }
            let label = format_graph_node_label(root, titles);
            let _ = writeln!(out, "{label}");
            write_graph_children(
                &mut out,
                root.session_id.as_str(),
                "",
                &children,
                titles,
                &mut visited,
            );
        }
    }

    if snap.links.is_empty() {
        let _ = writeln!(out, "\nTraffic: (none)");
    } else {
        let _ = writeln!(out, "\nTraffic ({} links):", snap.links.len());
        for link in &snap.links {
            let from_title = session_display_title(titles, &link.from_session_id);
            let to_title = session_display_title(titles, &link.to_session_id);
            let fail_part = if link.failed > 0 {
                format!(", {} failed", link.failed)
            } else {
                String::new()
            };
            let _ = writeln!(
                out,
                "  \"{from_title}\" ({}) -> \"{to_title}\" ({}): {} delivered{fail_part}",
                short_id(&link.from_session_id),
                short_id(&link.to_session_id),
                link.delivered
            );
        }
    }

    out.trim_end().to_string()
}

fn format_graph_node_label(
    node: &SessionGraphNode,
    titles: &HashMap<String, String>,
) -> String {
    let title = session_display_title(titles, &node.session_id);
    let sid = short_id(&node.session_id);
    let suffix = match node.leader_source {
        Some(LeaderSource::Inferred) => " (auto)",
        _ if node.independent => " (independent)",
        _ => "",
    };
    format!("\"{title}\" ({sid}){suffix}")
}

fn write_graph_children<'a>(
    out: &mut String,
    parent_id: &'a str,
    prefix: &str,
    children: &HashMap<&'a str, Vec<&'a SessionGraphNode>>,
    titles: &HashMap<String, String>,
    visited: &mut HashSet<&'a str>,
) {
    let Some(list) = children.get(parent_id) else {
        return;
    };
    let len = list.len();
    for (idx, child) in list.iter().enumerate() {
        if !visited.insert(child.session_id.as_str()) {
            continue;
        }
        let is_last = idx + 1 == len;
        let branch = if is_last { "└─ " } else { "├─ " };
        let label = format_graph_node_label(child, titles);
        let _ = writeln!(out, "{prefix}{branch}{label}");
        let next_prefix = if is_last {
            format!("{prefix}   ")
        } else {
            format!("{prefix}│  ")
        };
        write_graph_children(
            out,
            child.session_id.as_str(),
            &next_prefix,
            children,
            titles,
            visited,
        );
    }
}

fn write_session_line(out: &mut String, tag: Option<&str>, s: &RemoteSessionInfo) {
    write_session_line_with_extra(out, tag, s, None);
}

fn write_session_line_with_extra(
    out: &mut String,
    tag: Option<&str>,
    s: &RemoteSessionInfo,
    extra_meta: Option<&str>,
) {
    let agent = s.active_agent.unwrap_or(s.agent_kind).display_name();
    let tag_prefix = tag.map(|t| format!("[{t}] ")).unwrap_or_default();
    let extra = extra_meta.map(|e| format!(", {e}")).unwrap_or_default();
    let summary = s
        .summary
        .as_deref()
        .filter(|m| !m.trim().is_empty())
        .map(|m| format!(" — {m}"))
        .unwrap_or_default();
    let _ = writeln!(
        out,
        "    - {tag_prefix}\"{}\" (id={}, agent={}, status={:?}, folder={}{extra}){summary}",
        s.title, s.id, agent, s.status, s.folder
    );
}

fn tool_definitions() -> Value {
    let mut tools = json!([
        {
            "name": "team_list",
            "description": "List this machine (display name, P2P Velox ID, status), configured teammates (online/offline, direct/relay path) with their shared sessions, and this machine's live sessions (marked shared or not). Note: when sending tasks with team_send_task, a human on the receiving machine must accept every task unless mutual Control total is active.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "team_send_task",
            "description": "Send a task request to a teammate's shared session or to a live session on this machine. A human on the receiving machine must accept every task; nothing runs automatically. Returns a ticket with request_id to poll via team_task_status.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "peer": {
                        "type": "string",
                        "description": "Teammate name from team_list. Omit, pass empty string, or pass \"local\" to target a session on this machine."
                    },
                    "session": {
                        "type": "string",
                        "description": "Target session ID or title (case-insensitive; exact ID wins, then exact title, then unique prefix)."
                    },
                    "text": {
                        "type": "string",
                        "description": "Task prompt to type into the target session once the receiving human accepts it (non-empty, max 16384 bytes)."
                    },
                    "from_session": {
                        "type": "string",
                        "description": "Optional title of your own session so the receiving human knows who sent the task."
                    }
                },
                "required": ["session", "text"]
            }
        },
        {
            "name": "team_task_status",
            "description": "Check the current status of a task sent with team_send_task. Because a human on the receiving machine must accept every task (nothing runs automatically), poll this tool while the state is pending.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request_id": {
                        "type": "string",
                        "description": "The request_id returned by team_send_task."
                    }
                },
                "required": ["request_id"]
            }
        },
        {
            "name": "team_read_session",
            "description": "Read-only inspection of the tail of a session's terminal output (ANSI stripped). Remote peers only expose shared sessions; cannot send input (use team_send_task instead, which requires human acceptance).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "peer": {
                        "type": "string",
                        "description": "Teammate name from team_list. Omit, pass empty string, or pass \"local\" for this machine."
                    },
                    "session": {
                        "type": "string",
                        "description": "Session ID or title (case-insensitive; exact ID, then exact title, then unique prefix)."
                    },
                    "lines": {
                        "type": "integer",
                        "description": "Number of lines to read from the end (default 60, max 400).",
                        "minimum": 1,
                        "maximum": MAX_READ_LINES
                    }
                },
                "required": ["session"]
            }
        },
        {
            "name": "session_list",
            "description": "List the live local Velox sessions on this machine, with IDs, titles, agent types, statuses, folders, and summaries. Sleeping sessions are only counted (sleepingHidden), except your own leader and workers.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "all": {
                        "type": "boolean",
                        "description": "Also list every sleeping session. Default false."
                    }
                }
            }
        },
        {
            "name": "session_send",
            "description": "Send a direct message to another Velox session on this same machine with zero manual inbox approval. Automatically wakes sleeping targets and queues behind confirmation prompts.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "to": {
                        "type": "string",
                        "description": "Target local session ID, exact title, or unique prefix (case-insensitive)."
                    },
                    "text": {
                        "type": "string",
                        "description": "Message text to deliver to the target session (non-empty, max 16384 bytes)."
                    },
                    "from_session": {
                        "type": "string",
                        "description": "Optional fallback title or ID of your own session if X-Velox-Session header is absent."
                    }
                },
                "required": ["to", "text"]
            }
        },
        {
            "name": "session_graph",
            "description": "Show the local session leader/vassal hierarchy tree (marking inferred relationships as (auto)) and direct-message traffic summary between sessions.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "session_set_leader",
            "description": "Pin a leader for a local Velox session, pin it as independent (leader=\"none\"), or reset it back to automatic traffic-based inference (leader=\"auto\"). Omit leader to assign the calling session as leader.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": {
                        "type": "string",
                        "description": "Target vassal session ID, exact title, or unique prefix (case-insensitive)."
                    },
                    "leader": {
                        "type": "string",
                        "description": "Optional leader session query, \"none\" to pin no leader (independent), \"auto\" to restore inference, or omit to use the calling session."
                    },
                    "from_session": {
                        "type": "string",
                        "description": "Optional fallback caller session ID or title when leader is omitted and X-Velox-Session header is absent."
                    }
                },
                "required": ["session"]
            }
        },
        {
            "name": "session_spawn",
            "description": "Request spawning a new worker agent session in a dedicated git worktree of your repository with you pinned as its leader. By default requires human approval in Velox and returns { status: \"pending\", requestId } immediately; poll session_spawn_result to check approval.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task": {
                        "type": "string",
                        "description": "Task instructions to deliver to the new worker agent once approved and ready (non-empty, max 16384 bytes)."
                    },
                    "preset": {
                        "type": "string",
                        "description": "Optional agent kind (claude, agy, codex, opencode, shell) or exact preset ID (e.g. claude-<profile>, or claude-default for the account without a profile). A bare kind means any account of that agent: Velox picks the one with the most usage left, counting its live workers. Pass an exact preset only when the user names an account. Leave it out to use whichever agent here has the most usage left; with a model, the default is the calling session's agent kind."
                    },
                    "branch": {
                        "type": "string",
                        "description": "Optional git branch name for the new worktree. Defaults to velox/<slug>."
                    },
                    "baseBranch": {
                        "type": "string",
                        "description": "Optional base git branch to create the worktree from. Defaults to the repository's current branch."
                    },
                    "title": {
                        "type": "string",
                        "description": "Optional tab title for the spawned worker session."
                    },
                    "model": {
                        "type": "string",
                        "description": "Optional model for the worker, as its CLI expects it (e.g. sonnet, opus). Defaults to the agent's own default."
                    },
                    "effort": {
                        "type": "string",
                        "enum": ["low", "medium", "high", "xhigh", "max"],
                        "description": "Optional reasoning effort. Defaults to medium while auto-orchestration is on. Ignored by opencode."
                    },
                    "from_session": {
                        "type": "string",
                        "description": "Optional fallback caller session ID or title when X-Velox-Session header is absent."
                    }
                },
                "required": ["task"]
            }
        },
        {
            "name": "session_spawn_result",
            "description": "Check the approval status of a worker spawn request returned by session_spawn: pending, approved (with sessionId), rejected, or expired (after 30 minutes).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "requestId": {
                        "type": "string",
                        "description": "The requestId returned by session_spawn."
                    }
                },
                "required": ["requestId"]
            }
        },
        {
            "name": "session_sleep",
            "description": "Put a worker you spawned to sleep once its work is integrated, freeing a worker slot. Sending it a message wakes it. Its branch, worktree, and conversation are kept, until Velox deletes it on its own once all its commits are in the default branch and it has been idle for a while.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": {
                        "type": "string",
                        "description": "Title or ID of one of your workers."
                    }
                },
                "required": ["session"]
            }
        },
        {
            "name": "session_remove",
            "description": "Permanently delete a worker you spawned: its session, its worktree folder on disk, and its branch if another branch already has its commits (otherwise the branch is kept). Use it when the work is integrated and you do not need the worker again; use session_sleep to keep it. Refused while there are uncommitted files, unless discardUncommitted is true.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session": {
                        "type": "string",
                        "description": "Title or ID of one of your workers, live or asleep."
                    },
                    "discardUncommitted": {
                        "type": "boolean",
                        "description": "Also delete uncommitted files, which cannot be recovered. Check them first. Defaults to false."
                    }
                },
                "required": ["session"]
            }
        },
        {
            "name": "session_relay",
            "description": "Hand your session over to a fresh one with empty context, which takes your title, role, leader, and workers. Use it when Velox asks for a context relay or the user requests it. End your turn after it succeeds: Velox then closes this session.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "handoff": {
                        "type": "string",
                        "description": "Markdown handoff: original request, decisions, current state, checks, next step, pending questions (max 65536 bytes)."
                    }
                },
                "required": ["handoff"]
            }
        }
    ]);
    // Apart from the list above: every entry there brings `json!` closer to its recursion limit.
    if let Some(list) = tools.as_array_mut() {
        list.push(session_progress_definition());
    }
    tools
}

fn session_progress_definition() -> Value {
    json!({
        "name": "session_progress",
        "description": "Show the user how far your current work is, under your session's terminal in Velox. For work with 3 or more steps, call it when you start and after finishing each step. Pass done and total, or clear to remove it. It only applies to your own session.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "done": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "Steps finished so far. Cannot be more than total."
                },
                "total": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 999,
                    "description": "Steps in the whole work."
                },
                "label": {
                    "type": "string",
                    "maxLength": 40,
                    "description": "Optional short name of the current step."
                },
                "clear": {
                    "type": "boolean",
                    "description": "Remove the progress instead of reporting it."
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agent::AgentKind;
    use crate::domain::error::VeloxError;
    use crate::domain::session::SessionStatus;
    use crate::progress::tasks::TaskUpdate;
    use crate::team::api::{
        LocalMessageReceipt, LocalSessionInfo, SpawnRequestState, SpawnRequestTicket,
        SpawnSessionRequest, SpawnSessionResult, TaskDirection, TaskTicket,
    };
    use crate::team::graph::{GraphMessageStatus, SessionGraphStore};
    use std::collections::HashMap;
    use std::sync::Mutex;

    type ReadReplyKey = (Option<String>, String, u32);

    struct FakeTeam {
        snapshot: TeamSnapshot,
        tickets: Mutex<HashMap<String, TaskTicket>>,
        sent_requests: Mutex<Vec<SendTaskRequest>>,
        sent_local: Mutex<Vec<SendLocalMessageRequest>>,
        spawn_requests: Mutex<Vec<SpawnSessionRequest>>,
        spawn_tickets: Mutex<HashMap<String, SpawnRequestTicket>>,
        read_replies: Mutex<HashMap<ReadReplyKey, String>>,
        progress: Mutex<Vec<(String, Option<TaskUpdate>)>>,
        graph: SessionGraphStore,
    }

    impl FakeTeam {
        fn sample() -> Self {
            let local_a = RemoteSessionInfo {
                id: "local-1111-aaaa".into(),
                title: "Velox Lider".into(),
                agent_kind: AgentKind::Claude,
                active_agent: None,
                status: SessionStatus::Idle,
                folder: "velox".into(),
                last_active_at: "2026-11-26T00:00:00Z".into(),
                summary: Some("Read team/api.rs".into()),
                cols: 120,
                rows: 40,
            };
            let local_b = RemoteSessionInfo {
                id: "local-2222-bbbb".into(),
                title: "Velox Build".into(),
                agent_kind: AgentKind::Shell,
                active_agent: None,
                status: SessionStatus::Running,
                folder: "velox".into(),
                last_active_at: "2026-11-26T00:00:00Z".into(),
                summary: None,
                cols: 120,
                rows: 40,
            };
            let ben_a = RemoteSessionInfo {
                id: "rem-aaaa-1111".into(),
                title: "API Server".into(),
                agent_kind: AgentKind::Claude,
                active_agent: None,
                status: SessionStatus::Idle,
                folder: "api".into(),
                last_active_at: "2026-11-26T00:00:00Z".into(),
                summary: Some("Edit routes.rs".into()),
                cols: 100,
                rows: 30,
            };
            let ben_b = RemoteSessionInfo {
                id: "rem-bbbb-2222".into(),
                title: "API Tests".into(),
                agent_kind: AgentKind::Agy,
                active_agent: None,
                status: SessionStatus::Running,
                folder: "api".into(),
                last_active_at: "2026-11-26T00:00:00Z".into(),
                summary: Some("Prompt: run integration suite".into()),
                cols: 100,
                rows: 30,
            };

            let mut read_replies = HashMap::new();
            read_replies.insert(
                (Some("Benjamin".into()), "rem-aaaa-1111".into(), 60),
                "server listening on :8080".into(),
            );
            read_replies.insert(
                (None, "local-1111-aaaa".into(), 10),
                "local tail output".into(),
            );

            let mut tickets = HashMap::new();
            tickets.insert(
                "req-done".into(),
                TaskTicket {
                    request_id: "req-done".into(),
                    direction: TaskDirection::Outgoing,
                    peer: Some("Benjamin".into()),
                    session_id: "rem-aaaa-1111".into(),
                    session_title: Some("API Server".into()),
                    from_name: "Rodolfo".into(),
                    from_session: Some("Velox Lider".into()),
                    text: "check logs".into(),
                    state: TaskState::Delivered,
                    message: Some("Typed into terminal".into()),
                    created_at: "2026-11-26T00:00:00Z".into(),
                    updated_at: "2026-11-26T00:01:00Z".into(),
                },
            );

            Self {
                snapshot: TeamSnapshot {
                    enabled: true,
                    display_name: "Rodolfo".into(),
                    endpoint_id: Some(
                        "1111111111111111111111111111111111111111111111111111111111111111".into(),
                    ),
                    invite_code: Some(
                        "velox://1111111111111111111111111111111111111111111111111111111111111111?name=Rodolfo"
                            .into(),
                    ),
                    endpoint_ready: true,
                    home_relay_url: Some("https://use1-1.relay.n0.iroh.link.".into()),
                    server_error: None,
                    peers: vec![
                        PeerStatus {
                            name: "Benjamin".into(),
                            endpoint_id:
                                "2222222222222222222222222222222222222222222222222222222222222222"
                                    .into(),
                            online: true,
                            display_name: Some("Benjamin".into()),
                            last_error: None,
                            connection_kind: Some(PeerConnectionKind::Direct),
                            rtt_ms: Some(20),
                            sessions: vec![ben_a, ben_b],
                            local_full_control: false,
                            remote_full_control: false,
                            full_control_active: false,
                        },
                        PeerStatus {
                            name: "OfflinePeer".into(),
                            endpoint_id:
                                "3333333333333333333333333333333333333333333333333333333333333333"
                                    .into(),
                            online: false,
                            display_name: None,
                            last_error: Some("connection timed out".into()),
                            connection_kind: None,
                            rtt_ms: None,
                            sessions: vec![],
                            local_full_control: false,
                            remote_full_control: false,
                            full_control_active: false,
                        },
                    ],
                    local_sessions: vec![
                        LocalSessionInfo {
                            info: local_a,
                            shared: true,
                            branch: Some("velox/api".into()),
                        },
                        LocalSessionInfo {
                            info: local_b,
                            shared: false,
                            branch: None,
                        },
                    ],
                    watchers: vec!["Benjamin".into()],
                    full_control_peers: vec![],
                },
                tickets: Mutex::new(tickets),
                sent_requests: Mutex::new(Vec::new()),
                sent_local: Mutex::new(Vec::new()),
                spawn_requests: Mutex::new(Vec::new()),
                spawn_tickets: Mutex::new(HashMap::new()),
                read_replies: Mutex::new(read_replies),
                progress: Mutex::new(Vec::new()),
                graph: SessionGraphStore::in_memory(),
            }
        }

        fn local_ids(&self) -> Vec<String> {
            self.snapshot
                .local_sessions
                .iter()
                .map(|s| s.info.id.clone())
                .collect()
        }
    }

    impl TeamApi for FakeTeam {
        fn snapshot(&self) -> TeamSnapshot {
            self.snapshot.clone()
        }

        fn send_task(&self, req: SendTaskRequest) -> BoxFuture<'_, crate::domain::error::VeloxResult<TaskTicket>> {
            Box::pin(async move {
                self.sent_requests.lock().expect("lock").push(req.clone());
                let ticket = TaskTicket {
                    request_id: "req-1".into(),
                    direction: TaskDirection::Outgoing,
                    peer: req.peer,
                    session_id: req.session_id,
                    session_title: Some("API Server".into()),
                    from_name: "Rodolfo".into(),
                    from_session: req.from_session,
                    text: req.text,
                    state: TaskState::Pending,
                    message: None,
                    created_at: "2026-11-26T00:00:00Z".into(),
                    updated_at: "2026-11-26T00:00:00Z".into(),
                };
                self.tickets
                    .lock()
                    .expect("lock")
                    .insert(ticket.request_id.clone(), ticket.clone());
                Ok(ticket)
            })
        }

        fn task_status(&self, request_id: &str) -> Option<TaskTicket> {
            self.tickets.lock().expect("lock").get(request_id).cloned()
        }

        fn read_session(
            &self,
            target: SessionTarget,
            max_lines: u32,
        ) -> BoxFuture<'_, crate::domain::error::VeloxResult<String>> {
            Box::pin(async move {
                self.read_replies
                    .lock()
                    .expect("lock")
                    .get(&(target.peer, target.session_id, max_lines))
                    .cloned()
                    .ok_or_else(|| VeloxError::SessionNotFound("not found".into()))
            })
        }

        fn all_local_sessions(&self) -> Vec<LocalSessionInfo> {
            self.snapshot.local_sessions.clone()
        }

        fn send_local_message(
            &self,
            req: SendLocalMessageRequest,
        ) -> BoxFuture<'_, crate::domain::error::VeloxResult<LocalMessageReceipt>> {
            Box::pin(async move {
                self.sent_local.lock().expect("lock").push(req.clone());
                let from_title = req
                    .from_session_id
                    .as_deref()
                    .and_then(|id| {
                        self.snapshot
                            .local_sessions
                            .iter()
                            .find(|s| s.info.id == id)
                            .map(|s| s.info.title.clone())
                    })
                    .or(req.from_session_query.clone())
                    .unwrap_or_else(|| "Rodolfo".into());
                Ok(LocalMessageReceipt {
                    message_id: "msg-1".into(),
                    from_session_id: req.from_session_id,
                    from_title,
                    to_session_id: "local-2222-bbbb".into(),
                    to_title: req.to,
                    status: LocalMessageStatus::Delivered,
                    woke_up: false,
                    detail: None,
                })
            })
        }

        fn set_session_progress(
            &self,
            session_id: &str,
            update: Option<TaskUpdate>,
        ) -> crate::domain::error::VeloxResult<()> {
            self.progress
                .lock()
                .expect("lock")
                .push((session_id.to_string(), update));
            Ok(())
        }

        fn session_graph(&self) -> SessionGraphSnapshot {
            self.graph.snapshot(&self.local_ids())
        }

        fn set_session_leader(
            &self,
            session_id: &str,
            leader_id: Option<&str>,
        ) -> crate::domain::error::VeloxResult<SessionGraphSnapshot> {
            self.graph.set_leader(session_id, leader_id, &self.local_ids())
        }

        fn reset_session_leader(
            &self,
            session_id: &str,
        ) -> crate::domain::error::VeloxResult<SessionGraphSnapshot> {
            Ok(self.graph.reset_leader(session_id, &self.local_ids()))
        }

        fn spawn_session(
            &self,
            req: SpawnSessionRequest,
        ) -> BoxFuture<'_, crate::domain::error::VeloxResult<SpawnSessionResult>> {
            let branch = req
                .branch
                .clone()
                .unwrap_or_else(|| "velox/mock-task".to_string());
            let title = req.title.clone().unwrap_or_else(|| "mock-task".to_string());
            let request_id = "spawn-req-1".to_string();
            let ticket = SpawnRequestTicket {
                request_id: request_id.clone(),
                state: SpawnRequestState::Pending,
                from_session_id: req
                    .from_session_id
                    .clone()
                    .unwrap_or_else(|| "local-1111-aaaa".to_string()),
                from_session_title: "API Server".to_string(),
                requester_leader_title: None,
                preset_id: req.preset.clone().unwrap_or_else(|| "claude".to_string()),
                preset_label: "Claude Code".to_string(),
                account: None,
                repo_root: r"C:\tmp\repo".to_string(),
                launch_options: None,
                branch: branch.clone(),
                base_branch: req.base_branch.clone().unwrap_or_else(|| "main".to_string()),
                title: title.clone(),
                task: req.task.clone(),
                session_id: None,
                worktree_path: None,
                message: None,
                created_at: "2026-12-11T00:00:00Z".to_string(),
                updated_at: "2026-12-11T00:00:00Z".to_string(),
            };
            self.spawn_requests.lock().unwrap().push(req);
            self.spawn_tickets
                .lock()
                .unwrap()
                .insert(request_id.clone(), ticket);
            Box::pin(async move {
                Ok(SpawnSessionResult {
                    request_id,
                    status: "pending".to_string(),
                    session_id: None,
                    title,
                    branch,
                    worktree_path: None,
                    preset_id: "claude".to_string(),
                    account: None,
                })
            })
        }

        fn spawn_request_status(&self, request_id: &str) -> Option<SpawnRequestTicket> {
            self.spawn_tickets.lock().unwrap().get(request_id).cloned()
        }
    }

    fn make_mcp() -> (TeamMcp, Arc<FakeTeam>) {
        let team = Arc::new(FakeTeam::sample());
        let mcp = TeamMcp::new(team.clone());
        (mcp, team)
    }

    #[tokio::test]
    async fn initialize_ping_notifications_and_errors() {
        let (mcp, _) = make_mcp();

        let init = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-03-26" }
            }))
            .await
            .expect("initialize response");
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(init["result"]["serverInfo"]["name"], "velox-team");
        assert_eq!(init["result"]["capabilities"]["tools"]["listChanged"], false);
        assert!(init["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("accept every task"));

        let ping = mcp
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}))
            .await
            .expect("ping response");
        assert_eq!(ping["result"], json!({}));

        assert!(mcp
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
            .await
            .is_none());

        let unknown = mcp
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "id": 3, "method": "foo/bar"}))
            .await
            .expect("error response");
        assert_eq!(unknown["error"]["code"], -32601);

        let batch = mcp
            .handle_jsonrpc(json!([{"jsonrpc": "2.0", "id": 1, "method": "ping"}]))
            .await
            .expect("batch error");
        assert_eq!(batch["error"]["code"], -32600);

        let malformed = mcp
            .handle_jsonrpc(json!({"not_jsonrpc": true}))
            .await
            .expect("malformed error");
        assert_eq!(malformed["error"]["code"], -32600);
    }

    #[tokio::test]
    async fn tools_list_exposes_tools_with_approval_direct_messaging_and_graph() {
        let (mcp, _) = make_mcp();
        let resp = mcp
            .handle_jsonrpc(json!({"jsonrpc": "2.0", "id": 10, "method": "tools/list"}))
            .await
            .expect("tools/list");
        let tools = resp["result"]["tools"].as_array().expect("tools array");
        assert_eq!(tools.len(), 14);

        let names: Vec<&str> = tools
            .iter()
            .map(|t| t["name"].as_str().expect("name"))
            .collect();
        assert_eq!(
            names,
            vec![
                "team_list",
                "team_send_task",
                "team_task_status",
                "team_read_session",
                "session_list",
                "session_send",
                "session_graph",
                "session_set_leader",
                "session_spawn",
                "session_spawn_result",
                "session_sleep",
                "session_remove",
                "session_relay",
                "session_progress"
            ]
        );
        for tool in tools {
            assert_eq!(tool["inputSchema"]["type"], "object");
        }
        let send_desc = tools[1]["description"].as_str().expect("desc");
        assert!(send_desc.contains("human on the receiving machine must accept every task"));
    }

    #[tokio::test]
    async fn session_progress_reports_for_the_calling_session_only() {
        let (mcp, team) = make_mcp();
        let call = |arguments: Value| {
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "session_progress", "arguments": arguments }
            })
        };
        let me = || Some("local-1111-aaaa".to_string());

        let ok = mcp
            .handle_jsonrpc_with_session(
                call(json!({ "done": 2, "total": 5, "label": "Tests" })),
                me(),
            )
            .await
            .expect("report");
        assert_eq!(ok["result"]["isError"], false);
        let cleared = mcp
            .handle_jsonrpc_with_session(call(json!({ "clear": true })), me())
            .await
            .expect("clear");
        assert_eq!(cleared["result"]["isError"], false);

        let bad = mcp
            .handle_jsonrpc_with_session(call(json!({ "done": 6, "total": 5 })), me())
            .await
            .expect("bad report");
        assert_eq!(bad["result"]["isError"], true);
        let anonymous = mcp
            .handle_jsonrpc(call(json!({ "done": 1, "total": 5 })))
            .await
            .expect("no session");
        assert_eq!(anonymous["result"]["isError"], true);
        assert!(anonymous["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("X-Velox-Session"));

        let expected = TaskUpdate {
            done: 2,
            total: 5,
            label: Some("Tests".to_string()),
        };
        assert_eq!(
            *team.progress.lock().expect("lock"),
            vec![
                ("local-1111-aaaa".to_string(), Some(expected)),
                ("local-1111-aaaa".to_string(), None),
            ]
        );
    }

    #[tokio::test]
    async fn team_list_and_happy_paths_work() {
        let (mcp, team) = make_mcp();

        let list = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "team_list", "arguments": {} }
            }))
            .await
            .expect("team_list");
        assert_eq!(list["result"]["isError"], false);
        let list_text = list["result"]["content"][0]["text"].as_str().unwrap();
        assert!(list_text.contains("Rodolfo"));
        assert!(list_text.contains("status=ready"));
        assert!(list_text.contains("Benjamin"));
        assert!(list_text.contains("direct 20ms"));
        assert!(list_text.contains("[shared]"));
        assert!(list_text.contains("[not shared]"));
        assert_eq!(list["result"]["structuredContent"]["displayName"], "Rodolfo");

        let sent = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "team_send_task",
                    "arguments": {
                        "peer": "Benjamin",
                        "session": "api server",
                        "text": "run cargo test",
                        "from_session": "Velox Lider"
                    }
                }
            }))
            .await
            .expect("send_task");
        assert_eq!(sent["result"]["isError"], false);
        let sent_text = sent["result"]["content"][0]["text"].as_str().unwrap();
        assert!(sent_text.contains("req-1"));
        assert!(sent_text.contains("Waiting for Benjamin to accept in Velox"));
        assert_eq!(
            team.sent_requests.lock().expect("lock")[0].session_id,
            "rem-aaaa-1111"
        );

        let status_pending = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "team_task_status", "arguments": { "request_id": "req-1" } }
            }))
            .await
            .expect("status pending");
        assert_eq!(status_pending["result"]["isError"], false);
        assert!(status_pending["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("poll team_task_status"));

        let status_done = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "team_task_status", "arguments": { "request_id": "req-done" } }
            }))
            .await
            .expect("status done");
        assert_eq!(status_done["result"]["isError"], false);
        assert!(status_done["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("delivered"));

        let read_remote = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "team_read_session",
                    "arguments": { "peer": "Benjamin", "session": "rem-aaaa" }
                }
            }))
            .await
            .expect("read remote");
        assert_eq!(read_remote["result"]["isError"], false);
        assert_eq!(
            read_remote["result"]["content"][0]["text"],
            "server listening on :8080"
        );

        let read_local = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "team_read_session",
                    "arguments": { "peer": "local", "session": "LOCAL-1111-AAAA", "lines": 10 }
                }
            }))
            .await
            .expect("read local");
        assert_eq!(read_local["result"]["isError"], false);
        assert_eq!(
            read_local["result"]["content"][0]["text"],
            "local tail output"
        );
    }

    #[tokio::test]
    async fn session_resolution_handles_ambiguous_unknown_and_validation_errors() {
        let (mcp, _) = make_mcp();

        // Ambiguous prefix "API" matches both "API Server" and "API Tests"
        let ambiguous = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "team_send_task",
                    "arguments": { "peer": "Benjamin", "session": "API", "text": "hello" }
                }
            }))
            .await
            .expect("ambiguous");
        assert_eq!(ambiguous["result"]["isError"], true);
        let amb_msg = ambiguous["result"]["content"][0]["text"].as_str().unwrap();
        assert!(amb_msg.contains("Ambiguous"));
        assert!(amb_msg.contains("API Server"));
        assert!(amb_msg.contains("API Tests"));

        // Unknown session lists candidates
        let unknown_sess = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "team_read_session",
                    "arguments": { "peer": "Benjamin", "session": "missing" }
                }
            }))
            .await
            .expect("unknown session");
        assert_eq!(unknown_sess["result"]["isError"], true);
        assert!(unknown_sess["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("API Server"));

        // Empty text and oversized text -> tool errors
        let empty_text = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "team_send_task",
                    "arguments": { "session": "Velox Lider", "text": "   " }
                }
            }))
            .await
            .expect("empty text");
        assert_eq!(empty_text["result"]["isError"], true);

        let too_big = "x".repeat(MAX_TASK_TEXT_BYTES + 1);
        let big_text = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "team_send_task",
                    "arguments": { "session": "Velox Lider", "text": too_big }
                }
            }))
            .await
            .expect("oversized text");
        assert_eq!(big_text["result"]["isError"], true);

        // Unknown tool -> JSON-RPC -32602
        let bad_tool = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "nonexistent_tool", "arguments": {} }
            }))
            .await
            .expect("unknown tool");
        assert_eq!(bad_tool["error"]["code"], -32602);
    }

    #[test]
    fn resolve_session_prefers_exact_id_then_exact_title_then_unique_prefix() {
        let s1 = RemoteSessionInfo {
            id: "alpha".into(),
            title: "API".into(),
            agent_kind: AgentKind::Claude,
            active_agent: None,
            status: SessionStatus::Idle,
            folder: "repo".into(),
            last_active_at: "2026-11-26T00:00:00Z".into(),
            summary: None,
            cols: 80,
            rows: 24,
        };
        let s2 = RemoteSessionInfo {
            id: "api".into(),
            title: "API Tests".into(),
            agent_kind: AgentKind::Claude,
            active_agent: None,
            status: SessionStatus::Idle,
            folder: "repo".into(),
            last_active_at: "2026-11-26T00:00:00Z".into(),
            summary: None,
            cols: 80,
            rows: 24,
        };
        let s3 = RemoteSessionInfo {
            id: "gamma-1".into(),
            title: "Unique Worker".into(),
            agent_kind: AgentKind::Agy,
            active_agent: None,
            status: SessionStatus::Running,
            folder: "repo".into(),
            last_active_at: "2026-11-26T00:00:00Z".into(),
            summary: None,
            cols: 80,
            rows: 24,
        };
        let list = vec![&s1, &s2, &s3];

        // "api" matches s2's exact id AND s1's exact title -> exact id wins (s2)
        assert_eq!(resolve_session(&list, "API", "test").unwrap().id, "api");
        // "API Tests" matches s2's exact title
        assert_eq!(
            resolve_session(&list, "api tests", "test").unwrap().id,
            "api"
        );
        // "unique" matches s3's title by unique prefix
        assert_eq!(
            resolve_session(&list, "unique", "test").unwrap().id,
            "gamma-1"
        );
    }

    #[tokio::test]
    async fn session_list_counts_sleeping_sessions_unless_all_is_set() {
        let mut fake = FakeTeam::sample();
        fake.snapshot.local_sessions[1].info.status = SessionStatus::Sleeping;
        let mcp = TeamMcp::new(Arc::new(fake));
        let list = |arguments: Value| {
            mcp.handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "session_list", "arguments": arguments }
            }))
        };

        let short = list(json!({})).await.unwrap();
        let text = short["result"]["content"][0]["text"].as_str().unwrap();
        assert!(!text.contains("local-2222-bbbb"));
        assert!(text.contains("+ 1 sleeping, not shown"));
        let structured = &short["result"]["structuredContent"];
        assert_eq!(structured["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(structured["sleepingHidden"], 1);

        let all = list(json!({ "all": true })).await.unwrap();
        let text = all["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("local-2222-bbbb"));
        assert!(!text.contains("not shown"));
        assert_eq!(all["result"]["structuredContent"]["sleepingHidden"], 0);
    }

    #[tokio::test]
    async fn session_list_marks_caller_from_header_and_session_send_prefers_header() {
        let (mcp, team) = make_mcp();

        let list = mcp
            .handle_jsonrpc_with_session(
                json!({
                    "jsonrpc": "2.0",
                    "id": 20,
                    "method": "tools/call",
                    "params": { "name": "session_list", "arguments": {} }
                }),
                Some("local-1111-aaaa".to_string()),
            )
            .await
            .expect("session_list response");
        assert_eq!(list["result"]["isError"], false);
        let list_text = list["result"]["content"][0]["text"].as_str().unwrap();
        assert!(list_text.contains("[current session]"));
        assert_eq!(
            list["result"]["structuredContent"]["currentSessionId"],
            "local-1111-aaaa"
        );
        assert_eq!(
            list["result"]["structuredContent"]["sessions"][0]["isSelf"],
            true
        );
        assert_eq!(
            list["result"]["structuredContent"]["sessions"][1]["isSelf"],
            false
        );

        let send = mcp
            .handle_jsonrpc_with_session(
                json!({
                    "jsonrpc": "2.0",
                    "id": 21,
                    "method": "tools/call",
                    "params": {
                        "name": "session_send",
                        "arguments": {
                            "to": "Velox Build",
                            "text": "Ping build check",
                            "from_session": "Forged Name"
                        }
                    }
                }),
                Some("local-1111-aaaa".to_string()),
            )
            .await
            .expect("session_send response");
        assert_eq!(send["result"]["isError"], false);
        assert_eq!(
            send["result"]["structuredContent"]["fromSessionId"],
            "local-1111-aaaa"
        );
        assert_eq!(
            send["result"]["structuredContent"]["fromTitle"],
            "Velox Lider"
        );

        let sent = team.sent_local.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].from_session_id.as_deref(), Some("local-1111-aaaa"));
        assert_eq!(sent[0].from_session_query.as_deref(), Some("Forged Name"));
        assert_eq!(sent[0].to, "Velox Build");
        assert_eq!(sent[0].text, "Ping build check");
    }

    #[tokio::test]
    async fn session_send_validates_empty_and_oversized_text() {
        let (mcp, _) = make_mcp();

        let empty = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": {
                    "name": "session_send",
                    "arguments": { "to": "Velox Build", "text": "   \n " }
                }
            }))
            .await
            .unwrap();
        assert_eq!(empty["result"]["isError"], true);

        let oversized = "a".repeat(MAX_TASK_TEXT_BYTES + 1);
        let too_big = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 31,
                "method": "tools/call",
                "params": {
                    "name": "session_send",
                    "arguments": { "to": "Velox Build", "text": oversized }
                }
            }))
            .await
            .unwrap();
        assert_eq!(too_big["result"]["isError"], true);
    }

    #[tokio::test]
    async fn session_graph_and_session_set_leader_and_session_list_leaders_work() {
        let (mcp, team) = make_mcp();

        // Record traffic from local-1111-aaaa -> local-2222-bbbb so leader is inferred
        team.graph.record_message(
            "m-1".into(),
            "local-1111-aaaa".into(),
            "local-2222-bbbb".into(),
            GraphMessageStatus::Delivered,
            "run build".into(),
            "2026-11-26T00:00:00Z".into(),
            Some(&team.local_ids()),
        );

        // session_graph formats tree with └─ and (auto) plus traffic summary
        let graph_resp = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 40,
                "method": "tools/call",
                "params": { "name": "session_graph", "arguments": {} }
            }))
            .await
            .unwrap();
        assert_eq!(graph_resp["result"]["isError"], false);
        let graph_text = graph_resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(graph_text.contains("\"Velox Lider\" (local-11)"));
        assert!(graph_text.contains("└─ \"Velox Build\" (local-22) (auto)"));
        assert!(graph_text.contains("1 delivered"));
        assert_eq!(
            graph_resp["result"]["structuredContent"]["nodes"][1]["leaderId"],
            "local-1111-aaaa"
        );
        assert_eq!(
            graph_resp["result"]["structuredContent"]["nodes"][1]["leaderSource"],
            "inferred"
        );

        // session_list includes leader="..." (...) and structured leaderId / leaderSource
        let list_resp = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 41,
                "method": "tools/call",
                "params": { "name": "session_list", "arguments": {} }
            }))
            .await
            .unwrap();
        assert_eq!(list_resp["result"]["isError"], false);
        let list_text = list_resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(list_text.contains("leader=\"Velox Lider\" (local-11)"));
        assert_eq!(
            list_resp["result"]["structuredContent"]["sessions"][1]["leaderId"],
            "local-1111-aaaa"
        );
        assert_eq!(
            list_resp["result"]["structuredContent"]["sessions"][1]["leaderSource"],
            "inferred"
        );

        // session_set_leader with omitted leader fails when no caller session is present
        let no_caller = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 42,
                "method": "tools/call",
                "params": {
                    "name": "session_set_leader",
                    "arguments": { "session": "Velox Build" }
                }
            }))
            .await
            .unwrap();
        assert_eq!(no_caller["result"]["isError"], true);

        // session_set_leader with omitted leader uses X-Velox-Session header
        let pin_from_header = mcp
            .handle_jsonrpc_with_session(
                json!({
                    "jsonrpc": "2.0",
                    "id": 43,
                    "method": "tools/call",
                    "params": {
                        "name": "session_set_leader",
                        "arguments": { "session": "Velox Build" }
                    }
                }),
                Some("local-1111-aaaa".to_string()),
            )
            .await
            .unwrap();
        assert_eq!(pin_from_header["result"]["isError"], false);
        assert_eq!(
            pin_from_header["result"]["structuredContent"]["nodes"][1]["leaderSource"],
            "explicit"
        );

        // Reject cycle: pinning Velox Lider under Velox Build must fail
        let cycle = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 44,
                "method": "tools/call",
                "params": {
                    "name": "session_set_leader",
                    "arguments": { "session": "Velox Lider", "leader": "Velox Build" }
                }
            }))
            .await
            .unwrap();
        assert_eq!(cycle["result"]["isError"], true);

        // leader="none" pins independent (blocks inference)
        let pin_none = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 45,
                "method": "tools/call",
                "params": {
                    "name": "session_set_leader",
                    "arguments": { "session": "Velox Build", "leader": "none" }
                }
            }))
            .await
            .unwrap();
        assert_eq!(pin_none["result"]["isError"], false);
        assert_eq!(
            pin_none["result"]["structuredContent"]["nodes"][1]["independent"],
            true
        );
        assert!(pin_none["result"]["structuredContent"]["nodes"][1]["leaderId"].is_null());

        // leader="auto" restores inferred leader from recorded traffic
        let reset_auto = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 46,
                "method": "tools/call",
                "params": {
                    "name": "session_set_leader",
                    "arguments": { "session": "Velox Build", "leader": "auto" }
                }
            }))
            .await
            .unwrap();
        assert_eq!(reset_auto["result"]["isError"], false);
        assert_eq!(
            reset_auto["result"]["structuredContent"]["nodes"][1]["independent"],
            false
        );
        assert_eq!(
            reset_auto["result"]["structuredContent"]["nodes"][1]["leaderId"],
            "local-1111-aaaa"
        );
        assert_eq!(
            reset_auto["result"]["structuredContent"]["nodes"][1]["leaderSource"],
            "inferred"
        );
    }

    // == Lane I ==
    #[tokio::test]
    async fn session_list_exposes_session_id_and_branch_and_session_spawn_validates_and_returns_fields() {
        let (mcp, fake) = make_mcp();

        let list_resp = mcp
            .handle_jsonrpc_with_session(
                json!({
                    "jsonrpc": "2.0",
                    "id": 50,
                    "method": "tools/call",
                    "params": { "name": "session_list", "arguments": {} }
                }),
                Some("local-1111-aaaa".to_string()),
            )
            .await
            .unwrap();
        assert_eq!(list_resp["result"]["isError"], false);
        let first = &list_resp["result"]["structuredContent"]["sessions"][0];
        assert_eq!(first["sessionId"], "local-1111-aaaa");
        assert_eq!(first["branch"], "velox/api");
        assert!(list_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("branch=velox/api"));

        // Oversized task rejected (> 16 KB)
        let too_big = "x".repeat(MAX_TASK_TEXT_BYTES + 1);
        let err_resp = mcp
            .handle_jsonrpc_with_session(
                json!({
                    "jsonrpc": "2.0",
                    "id": 51,
                    "method": "tools/call",
                    "params": {
                        "name": "session_spawn",
                        "arguments": { "task": too_big }
                    }
                }),
                Some("local-1111-aaaa".to_string()),
            )
            .await
            .unwrap();
        assert_eq!(err_resp["result"]["isError"], true);

        // Valid spawn passes X-Velox-Session and returns pending + requestId immediately.
        let ok_resp = mcp
            .handle_jsonrpc_with_session(
                json!({
                    "jsonrpc": "2.0",
                    "id": 52,
                    "method": "tools/call",
                    "params": {
                        "name": "session_spawn",
                        "arguments": {
                            "task": "Add unit tests",
                            "preset": "claude",
                            "branch": "velox/tests",
                            "baseBranch": "main",
                            "title": "Tests"
                        }
                    }
                }),
                Some("local-1111-aaaa".to_string()),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp["result"]["isError"], false);
        let sc = &ok_resp["result"]["structuredContent"];
        assert_eq!(sc["requestId"], "spawn-req-1");
        assert_eq!(sc["status"], "pending");
        assert_eq!(sc["title"], "Tests");
        assert_eq!(sc["branch"], "velox/tests");
        assert!(sc.get("sessionId").is_none() || sc["sessionId"].is_null());

        {
            let recorded = fake.spawn_requests.lock().unwrap();
            assert_eq!(recorded.len(), 1);
            assert_eq!(recorded[0].from_session_id.as_deref(), Some("local-1111-aaaa"));
            assert_eq!(recorded[0].preset.as_deref(), Some("claude"));
            assert_eq!(recorded[0].base_branch.as_deref(), Some("main"));
        }

        // Poll session_spawn_result -> pending, then simulate approval -> approved with sessionId.
        let poll_pending = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 53,
                "method": "tools/call",
                "params": {
                    "name": "session_spawn_result",
                    "arguments": { "requestId": "spawn-req-1" }
                }
            }))
            .await
            .unwrap();
        assert_eq!(poll_pending["result"]["isError"], false);
        assert_eq!(poll_pending["result"]["structuredContent"]["status"], "pending");

        {
            let mut tickets = fake.spawn_tickets.lock().unwrap();
            let t = tickets.get_mut("spawn-req-1").unwrap();
            t.state = SpawnRequestState::Approved;
            t.session_id = Some("worker-9999".to_string());
        }
        let poll_approved = mcp
            .handle_jsonrpc(json!({
                "jsonrpc": "2.0",
                "id": 54,
                "method": "tools/call",
                "params": {
                    "name": "session_spawn_result",
                    "arguments": { "requestId": "spawn-req-1" }
                }
            }))
            .await
            .unwrap();
        assert_eq!(poll_approved["result"]["isError"], false);
        assert_eq!(poll_approved["result"]["structuredContent"]["status"], "approved");
        assert_eq!(
            poll_approved["result"]["structuredContent"]["sessionId"],
            "worker-9999"
        );
    }
}
