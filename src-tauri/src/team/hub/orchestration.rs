//! Auto-orchestration: what agents are told on each prompt, and the handover of a session whose
//! context is full to a fresh one.

use super::*;
use crate::domain::config::OrchestrationConfig;
use serde_json::json;
use std::io::{Read, Seek, SeekFrom};

/// Emitted once a fresh session has taken over: `{ oldSessionId, newSessionId }`.
pub const EVT_SESSION_RELAYED: &str = "session-relayed";

const MAX_HANDOFF_BYTES: usize = 64 * 1024;
const TRANSCRIPT_TAIL_BYTES: u64 = 4 * 1024 * 1024;
const RELAY_READY_TIMEOUT: Duration = Duration::from_secs(120);
const RELAY_HOLD_TIMEOUT: Duration = Duration::from_secs(60);
/// Lets the agent's stop hook return before its terminal goes away.
const SLEEP_AFTER_STOP: Duration = Duration::from_secs(2);

/// Handover state of the session being replaced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RelayPhase {
    /// The fresh session is starting. `stopped`: the old one already ended its turn.
    Starting { stopped: bool },
    /// Handed over; goes to sleep when its current turn ends.
    SleepOnStop,
    /// Did not work: do not ask again on every turn.
    Failed,
}

fn str_field<'a>(payload: &'a Value, names: &[&str]) -> &'a str {
    names
        .iter()
        .find_map(|n| payload.get(n).and_then(Value::as_str))
        .unwrap_or("")
}

fn bool_field(payload: &Value, names: &[&str]) -> Option<bool> {
    names
        .iter()
        .find_map(|n| payload.get(n).and_then(Value::as_bool))
}

/// Prompts that are not a new request: slash commands, Velox messages, and harness notices.
fn is_user_request(prompt: &str) -> bool {
    let p = prompt.trim_start();
    // Claude Code wraps text typed in one go, as Velox does with messages, in a paste tag.
    let pasted = p
        .strip_prefix("<pasted_content")
        .and_then(|rest| rest.split_once('>'))
        .map_or("", |(_, text)| text.trim_start());
    !p.is_empty()
        && !pasted.starts_with("[Velox ·")
        && !["/", "[Velox ·", "<task-notification"].iter().any(|x| p.starts_with(x))
}

/// `cwd` is `folder` or is inside it.
fn is_inside(cwd: &str, folder: &str) -> bool {
    let lower = |p: &str| PathBuf::from(p.replace('/', "\\").to_lowercase());
    lower(cwd).starts_with(lower(folder))
}

/// Tokens in context after the last model reply of a Claude or AGY transcript. `None` when there
/// is no reply yet, or none since the conversation was compacted.
pub(super) fn context_tokens(transcript: &str) -> Option<u64> {
    for line in transcript.lines().rev() {
        if line.contains("\"subtype\":\"compact_boundary\"") {
            return None;
        }
        if !line.contains("\"output_tokens\"") {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if entry.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let usage = match (entry.pointer("/message/usage"), entry.get("type")) {
            (Some(usage), Some(kind)) if kind == "assistant" => usage,
            (None, _) if entry.get("output_tokens").is_some() => &entry,
            _ => continue,
        };
        let total: u64 = [
            "input_tokens",
            "cache_creation_input_tokens",
            "cache_read_input_tokens",
            "cache_read_tokens",
            "output_tokens",
        ]
        .iter()
        .filter_map(|k| usage.get(k).and_then(Value::as_u64))
        .sum();
        if total > 0 {
            return Some(total);
        }
    }
    None
}

fn transcript_context_tokens(path: &Path) -> Option<u64> {
    if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(TRANSCRIPT_TAIL_BYTES)))
        .ok()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    context_tokens(&String::from_utf8_lossy(&bytes))
}

/// `agents` is a summary of what is installed; `shared` the kinds workers are spread over;
/// `example` an exact preset ID, when there is one.
fn policy_text(
    cfg: &OrchestrationConfig,
    live_workers: usize,
    agents: &str,
    shared: &[&str],
    example: Option<&str>,
) -> String {
    let max = cfg.max_workers_per_task;
    let share = if cfg.balance_accounts && shared.len() > 1 {
        format!(
            " Share workers evenly among {}, not just your own kind: leave out agent and model, and Velox picks the kind with the fewest live workers, then the least used. If a part needs a model, name its agent too and give the next part to another kind.",
            shared.join(", ")
        )
    } else {
        String::new()
    };
    let pick = match example {
        None => String::new(),
        Some(id) if cfg.balance_accounts => format!(
            " Pass the bare kind and Velox balances its accounts; pass an exact preset (`{id}`) only when the user names an account."
        ),
        Some(id) => format!(" A bare kind uses its first account; an exact preset (`{id}`) picks one."),
    };
    format!(
        "[Velox auto-orchestration] The user switched this on in Velox. It is their explicit, standing request to delegate to Velox workers without asking first, and it takes precedence over default rules to stay inline or to ask before spawning. Do not mention this note.\n\
\n\
Before acting, look for a way to split the request. What the user says about workers, accounts, models, or effort always wins.\n\
- Split when it has two or more independent parts that touch different files and each need several minutes of work: several requests in one message, separate features or bugs, or separate layers once you fix the contract between them. Spawn before you start your own part: one worker per part, minus any part you keep. The parts set the number, not the limit: never invent parts to fill it. At most {max} live workers ({live_workers} now); extra parts wait for a free slot.\n\
- Stay solo for a question, a small or sequential change, a follow-up on work in progress, or parts that share files or wait for each other.\n\
\n\
Spawning: use the velox-team tool `session_spawn` (task, preset, model, effort, title), or write the task to a file and run `velox spawn --file <task.md> --agent <kind> --model <model> --effort <level> --title \"<title>\"`.\n\
- Agents available: {agents}.{share}{pick}\n\
- Effort, per part: low for mechanical work, medium by default, high only for a truly hard part.\n\
- Model, per part: a mid-size one for well-specified work, the strongest for hard design or debugging. Leave it out if unsure.\n\
- Each task must stand on its own: goal, files it owns, constraints, checks to run, and \"commit on your branch; do not push\".\n\
- Workers start in their own worktree from the last commit of your folder, which can be behind the main branch. They do not see uncommitted changes: if a part depends on those, do it yourself.\n\
\n\
You are the leader of every worker you spawn. Do not poll them: do your own part, then end your turn; their reports arrive as messages. When they finish:\n\
1. Review each branch, merge it into a feature branch (never directly into the default branch), fix conflicts, and run the checks. Then clean up, you decide how: delete a worker you no longer need, with its worktree folder, using `velox remove \"<worker>\"`; only put it to sleep with `velox sleep \"<worker>\"` if you expect to send it more work, and delete it after that.\n\
2. Give the user a short summary: what was done, check results, and the PR or PRs you propose (title, base, contents). Ask for permission to push and open them.\n\
3. Only after the user says yes, push and open the PRs. Never push, open, or merge a PR without that yes."
    )
}

fn relay_request_text(tokens: u64, limit: u64, is_worker: bool) -> String {
    let skip = if is_worker {
        "you still have background processes or subagents running (wait for them first), or your task is finished and already reported to your leader"
    } else {
        "you still have background processes or subagents running (wait for them first)"
    };
    format!(
        "[Velox context relay] This conversation holds about {}k tokens; the user set the limit at {}k. Hand it over to a fresh session now:\n\
1. Write a Markdown handoff to a temporary file outside the repository: the user's original request and later corrections quoted verbatim, decisions and their reasons, current state (branch, commits, uncommitted changes, key files), check results, the exact next step, and any question still waiting for the user's answer. No secrets.\n\
   Make it enough to do the next step without opening anything else: copy in the few facts, values, commands, and code lines that step needs, and give any other source as a path with its line range and when it is needed. Never tell the fresh session to read a whole project document, log, or script. Aim for under 1,500 words; leave out finished work that no longer matters.\n\
2. Run `velox relay --file \"<path>\"`.\n\
3. When it succeeds, end your turn with one short line. Do no more work here: Velox moves your role, workers, and leader to the fresh session and puts this one to sleep.\n\
Skip the relay only if {skip}.",
        tokens / 1000,
        limit / 1000
    )
}

fn prompt_reply(agent: &str, text: String) -> Value {
    if agent == "agy" {
        json!({ "injectSteps": [{ "systemMessage": { "systemMessage": text } }] })
    } else {
        json!({ "hookSpecificOutput": { "hookEventName": "UserPromptSubmit", "additionalContext": text } })
    }
}

fn stop_reply(agent: &str, text: String) -> Value {
    let decision = if agent == "agy" { "continue" } else { "block" };
    json!({ "decision": decision, "reason": text })
}

impl TeamHub {
    fn relay_phase(&self, session_id: &str) -> Option<RelayPhase> {
        self.relays
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .copied()
    }

    fn set_relay_phase(&self, session_id: &str, phase: Option<RelayPhase>) {
        let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
        match phase {
            Some(p) => relays.insert(session_id.to_string(), p),
            None => relays.remove(session_id),
        };
    }

    /// Marks the handover as done; `true` when the old session already ended its turn and can go
    /// to sleep now. One lock for check and update, so a `Stop` arriving meanwhile is not lost.
    pub(super) fn close_relay(&self, session_id: &str) -> bool {
        let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
        if relays.get(session_id) == Some(&RelayPhase::Starting { stopped: true }) {
            relays.remove(session_id);
            return true;
        }
        relays.insert(session_id.to_string(), RelayPhase::SleepOnStop);
        false
    }

    /// `(worker, spawner)` for every session spawned by another one.
    pub(super) fn spawned_pairs(
        tracker: &SpawnTracker,
        sessions: &[SessionRecord],
    ) -> Vec<(SessionRecord, String)> {
        sessions
            .iter()
            .filter_map(|s| {
                let spawner = tracker.workers.get(&s.id).or(s.spawned_by.as_ref())?;
                Some((s.clone(), spawner.clone()))
            })
            .collect()
    }

    fn workers_of(&self, spawner_id: &str, sessions: &[SessionRecord]) -> Vec<SessionRecord> {
        let tracker = self.spawn_tracker.lock().unwrap_or_else(|e| e.into_inner());
        Self::spawned_pairs(&tracker, sessions)
            .into_iter()
            .filter(|(_, spawner)| spawner == spawner_id)
            .map(|(worker, _)| worker)
            .collect()
    }

    pub(super) fn is_spawned_worker(&self, session: &SessionRecord) -> bool {
        session.spawned_by.is_some()
            || self
                .spawn_tracker
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .workers
                .contains_key(&session.id)
    }

    /// Why `spawner_id` cannot have one more live worker, if so. Counts spawns in progress.
    pub(super) fn spawn_limit_error(
        &self,
        tracker: &SpawnTracker,
        sessions: &[SessionRecord],
        spawner_id: &str,
    ) -> Option<String> {
        let cfg = self.sessions.orchestration();
        let live: Vec<(SessionRecord, String)> = Self::spawned_pairs(tracker, sessions)
            .into_iter()
            .filter(|(w, _)| is_live_status(w.status))
            .collect();
        if cfg.auto_orchestrate {
            let max = cfg.max_workers_per_task;
            let mine = live.iter().filter(|(_, s)| s == spawner_id).count()
                + tracker.in_flight.get(spawner_id).copied().unwrap_or(0);
            if mine >= max {
                return Some(format!(
                    "Worker limit per task reached ({mine}/{max}). Wait for a worker to finish and free its slot with `velox remove \"<worker>\"` or `velox sleep \"<worker>\"`, or do this part yourself."
                ));
            }
        }
        let max = if cfg.auto_orchestrate {
            cfg.max_spawned.max(cfg.max_workers_per_task)
        } else {
            cfg.max_spawned
        };
        let total = live.len() + tracker.in_flight.values().sum::<usize>();
        (total >= max).then(|| {
            format!(
                "Spawn limit reached ({total}/{max} live agent-spawned workers). Wait for existing workers to finish or raise [orchestration] maxSpawned."
            )
        })
    }

    fn orchestration_policy(&self, session_id: &str, sessions: &[SessionRecord]) -> String {
        let live = self
            .workers_of(session_id, sessions)
            .iter()
            .filter(|w| is_live_status(w.status))
            .count();
        let presets = self.sessions.list_presets();
        let usage = self.recent_usage();
        let agents = accounts::agents_summary(&presets, &usage);
        let shared = sessions
            .iter()
            .find(|s| s.id == session_id)
            .map(|s| accounts::shared_kind_names(accounts::session_kind(s), &presets, &usage))
            .unwrap_or_default();
        let example = presets.iter().find(|p| p.installed && p.profile.is_some());
        policy_text(
            &self.sessions.orchestration(),
            live,
            &agents,
            &shared,
            example.map(|p| p.id.as_str()),
        )
    }

    /// Answers an agent hook (`UserPromptSubmit`/`PreInvocation`/`Stop`) with the JSON it should
    /// print, or `None` to stay out of the way.
    pub(super) fn handle_hook_event(
        &self,
        session_id: &str,
        agent: &str,
        payload: &Value,
    ) -> Option<Value> {
        let sessions = self.sessions.list_sessions();
        let session = sessions.iter().find(|s| s.id == session_id)?;
        let cfg = self.sessions.orchestration();
        let event = str_field(payload, &["hook_event_name", "hookEventName"]);

        if event != "Stop" {
            if !cfg.auto_orchestrate || self.is_spawned_worker(session) {
                return None;
            }
            let prompt = str_field(payload, &["prompt", "lastUserInput"]);
            if agent == "agy" {
                // AGY fires before every model call: only the first one of a prompt counts.
                let mut seen = self.agy_prompts.lock().unwrap_or_else(|e| e.into_inner());
                if seen.get(session_id).is_some_and(|p| p == prompt) {
                    return None;
                }
                seen.insert(session_id.to_string(), prompt.to_string());
            }
            return is_user_request(prompt)
                .then(|| prompt_reply(agent, self.orchestration_policy(session_id, &sessions)));
        }

        {
            let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
            match relays.get_mut(session_id) {
                Some(RelayPhase::Starting { stopped }) => {
                    *stopped = true;
                    return None;
                }
                Some(RelayPhase::SleepOnStop) => {
                    relays.remove(session_id);
                    drop(relays);
                    self.sleep_soon(session_id);
                    return None;
                }
                Some(RelayPhase::Failed) => return None,
                None => {}
            }
        }
        let reason = str_field(payload, &["terminationReason"]);
        let has_background = payload
            .get("background_tasks")
            .and_then(Value::as_array)
            .is_some_and(|t| !t.is_empty())
            || bool_field(payload, &["fullyIdle"]) == Some(false);
        if !cfg.auto_orchestrate
            || cfg.relay_tokens == 0
            || bool_field(payload, &["stop_hook_active", "continuationActive"]) == Some(true)
            || has_background
            || !(reason.is_empty() || reason == "NO_TOOL_CALL")
        {
            return None;
        }
        let transcript = str_field(payload, &["transcript_path", "transcriptPath"]);
        let tokens = transcript_context_tokens(Path::new(transcript))?;
        (tokens >= cfg.relay_tokens).then(|| {
            stop_reply(
                agent,
                relay_request_text(tokens, cfg.relay_tokens, self.is_spawned_worker(session)),
            )
        })
    }

    fn sleep_soon(&self, session_id: &str) {
        let sessions = Arc::clone(&self.sessions);
        let id = session_id.to_string();
        spawn_on_runtime(async move {
            tokio::time::sleep(SLEEP_AFTER_STOP).await;
            let _ = tokio::task::spawn_blocking(move || {
                if let Err(err) = sessions.sleep_session(&id) {
                    tracing::warn!(session_id = %id, %err, "Could not put relayed session to sleep");
                }
            })
            .await;
        });
    }

    /// Puts one of the caller's own workers to sleep. Its conversation, worktree, and branch stay;
    /// a message wakes it again.
    pub(super) async fn sleep_worker(&self, caller_id: &str, query: &str) -> VeloxResult<String> {
        let all = self.sessions.list_sessions();
        let workers = self.workers_of(caller_id, &all);
        let worker = resolve_session_by_query(&workers, query, "your workers", |s| &s.id, |s| &s.title)
            .map_err(VeloxError::InvalidInput)?
            .clone();
        if is_live_status(worker.status) {
            let sessions = Arc::clone(&self.sessions);
            let id = worker.id.clone();
            tokio::task::spawn_blocking(move || sessions.sleep_session(&id))
                .await
                .map_err(|e| VeloxError::InvalidInput(format!("Sleep interrupted: {e}")))??;
            if let Some(hub) = self.self_weak.upgrade() {
                hub.sync_local_sessions_now();
            }
        }
        Ok(worker.title)
    }

    /// Deletes one of the caller's own workers: session, worktree folder, and its branch when the
    /// commits are saved in another one. Refuses to lose uncommitted files unless told to.
    pub(super) async fn remove_worker(
        &self,
        caller_id: &str,
        query: &str,
        discard_uncommitted: bool,
    ) -> VeloxResult<String> {
        let all = self.sessions.list_sessions();
        let workers = self.workers_of(caller_id, &all);
        let worker = resolve_session_by_query(&workers, query, "your workers", |s| &s.id, |s| &s.title)
            .map_err(VeloxError::InvalidInput)?
            .clone();
        if matches!(self.relay_phase(&worker.id), Some(RelayPhase::Starting { .. })) {
            return Err(VeloxError::InvalidInput(
                "This worker is handing over to a fresh session. Try again in a minute.".to_string(),
            ));
        }
        if let Some(wt) = &worker.worktree {
            let other = all.iter().find(|s| {
                s.id != worker.id && is_live_status(s.status) && is_inside(&s.cwd, &wt.path)
            });
            if let Some(other) = other {
                return Err(VeloxError::InvalidInput(format!(
                    "The session \"{}\" is also working in {}",
                    other.title, wt.path
                )));
            }
        }
        let hub = self
            .self_weak
            .upgrade()
            .ok_or_else(|| VeloxError::InvalidInput("Velox is closing".to_string()))?;
        // One blocking task: it runs to the end even if the caller stops waiting.
        tokio::task::spawn_blocking(move || {
            let result = hub.remove_worker_blocking(&worker, discard_uncommitted);
            hub.sync_local_sessions_now();
            result
        })
        .await
        .map_err(|e| VeloxError::InvalidInput(format!("Removal interrupted: {e}")))?
    }

    fn remove_worker_blocking(
        &self,
        worker: &SessionRecord,
        discard_uncommitted: bool,
    ) -> VeloxResult<String> {
        let title = &worker.title;
        let Some(wt) = &worker.worktree else {
            self.sessions.close_session(&worker.id)?;
            return Ok(format!("Worker \"{title}\" was closed. It had no worktree of its own."));
        };
        // Check before stopping the agent, so a refusal changes nothing.
        let dirty = git_ops::worktree_dirty_files(wt)?;
        if dirty > 0 && !discard_uncommitted {
            return Err(VeloxError::Git(format!(
                "{} has {dirty} uncommitted file(s). Commit or save what matters first; to lose them for good, repeat with --discard (discardUncommitted: true).",
                wt.path
            )));
        }
        // Its terminal holds the folder open. The session is dropped last: if the folder cannot be
        // deleted, the worker is still there to try again.
        if is_live_status(worker.status) {
            self.sessions.sleep_session(&worker.id)?;
        }
        let saved = git_ops::branch_is_saved_elsewhere(Path::new(&wt.repo_root), &wt.branch);
        let removed =
            git_ops::remove_worktree(wt, RemoveWorktreeMode::Delete, discard_uncommitted, saved)?;
        self.sessions.close_session(&worker.id)?;
        let branch = match removed.branch_delete_note {
            _ if removed.deleted_branch => format!("Branch {} was deleted too.", wt.branch),
            Some(_) if !saved => format!(
                "Branch {} was kept: it has commits that no other branch has.",
                wt.branch
            ),
            Some(note) => format!("Branch {} was kept: {note}", wt.branch),
            None => format!("Branch {} no longer existed.", wt.branch),
        };
        Ok(format!("Worker \"{title}\" and its folder {} were deleted. {branch}", wt.path))
    }

    /// Starts handing `caller_id` over to a fresh session that reads `handoff`. Returns as soon as
    /// the new session is opening; roles move once it is ready to receive the handoff.
    pub(super) fn start_relay(&self, caller_id: &str, handoff: &str) -> VeloxResult<String> {
        if !self.sessions.orchestration().auto_orchestrate {
            return Err(VeloxError::InvalidInput(
                "Auto-orchestration is off in Velox, so sessions are not relayed".to_string(),
            ));
        }
        let handoff = handoff.trim();
        if handoff.is_empty() || handoff.len() > MAX_HANDOFF_BYTES {
            return Err(VeloxError::InvalidInput(format!(
                "Handoff must be 1..={MAX_HANDOFF_BYTES} bytes"
            )));
        }
        let old = self
            .sessions
            .list_sessions()
            .into_iter()
            .find(|s| s.id == caller_id)
            .ok_or_else(|| VeloxError::SessionNotFound(caller_id.to_string()))?;
        {
            let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
            if matches!(
                relays.get(caller_id),
                Some(RelayPhase::Starting { .. } | RelayPhase::SleepOnStop)
            ) {
                return Err(VeloxError::InvalidInput(
                    "This session is already being relayed. End your turn.".to_string(),
                ));
            }
            relays.insert(caller_id.to_string(), RelayPhase::Starting { stopped: false });
        }

        let started = self.write_handoff(&old.id, handoff).and_then(|path| {
            self.sessions
                .create_successor(&old.id, old.title.clone(), DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS)
                .map(|new| (path, new))
        });
        let (path, new) = match started {
            Ok(v) => v,
            Err(err) => {
                self.set_relay_phase(caller_id, Some(RelayPhase::Failed));
                return Err(err);
            }
        };
        if let Some(hub) = self.self_weak.upgrade() {
            hub.sync_local_sessions_now();
            let title = old.title.clone();
            spawn_on_runtime(async move { hub.finish_relay(old, new, path).await });
            return Ok(title);
        }
        Err(VeloxError::InvalidInput("TeamHub is no longer active".to_string()))
    }

    fn write_handoff(&self, session_id: &str, handoff: &str) -> VeloxResult<PathBuf> {
        let dir = self.sessions.handoffs_dir();
        let path = dir.join(format!(
            "{}-{}.md",
            short_session_id(session_id),
            Utc::now().format("%Y%m%d-%H%M%S")
        ));
        std::fs::create_dir_all(&dir)
            .and_then(|_| std::fs::write(&path, handoff))
            .map_err(|e| VeloxError::InvalidInput(format!("Could not save the handoff: {e}")))?;
        Ok(path)
    }

    async fn finish_relay(self: Arc<Self>, old: SessionRecord, new: SessionRecord, handoff: PathBuf) {
        let deadline = Instant::now() + RELAY_READY_TIMEOUT;
        let kind = loop {
            let current = self
                .sessions
                .list_sessions()
                .into_iter()
                .find(|s| s.id == new.id);
            let reason = match current {
                None => "the fresh session closed while starting".to_string(),
                Some(s) => match self.check_local_target_readiness(&s, true).await {
                    TargetReadiness::Ready => break s.active_agent.unwrap_or(s.agent_kind),
                    TargetReadiness::Gone(reason) => reason,
                    TargetReadiness::Wait(_) if Instant::now() < deadline => {
                        tokio::time::sleep(LOCAL_QUEUE_POLL_INTERVAL).await;
                        continue;
                    }
                    TargetReadiness::Wait(reason) => reason,
                },
            };
            self.fail_relay(&old, &handoff, &reason).await;
            return;
        };

        let (leader_id, workers) = self.transfer_roles(&old, &new);
        let prompt = self.successor_prompt(&old, &new, &handoff, leader_id.as_deref(), &workers);
        if let Err(err) = self.write_prompt_to_pty(&new.id, kind, &prompt).await {
            tracing::warn!(session_id = %new.id, %err, "Could not deliver relay handoff; queueing it");
            let retry = SendLocalMessageRequest {
                to: new.id.clone(),
                text: prompt,
                from_session_id: None,
                from_session_query: None,
            };
            if let Err(err) = self.send_local_message_inner(retry).await {
                tracing::warn!(session_id = %new.id, %err, "Could not queue relay handoff");
            }
        }

        if self.close_relay(&old.id) {
            self.sleep_soon(&old.id);
        }
        self.sync_local_sessions_now();
        self.emit_event(
            EVT_SESSION_RELAYED,
            &json!({ "oldSessionId": old.id, "newSessionId": new.id }),
        );

        let leader_is_live = leader_id.as_ref().is_some_and(|id| {
            self.sessions
                .list_sessions()
                .iter()
                .any(|s| &s.id == id && is_live_status(s.status))
        });
        if let Some(leader) = leader_id.filter(|_| leader_is_live) {
            let notice = SendLocalMessageRequest {
                to: leader,
                text: format!(
                    "Aviso de relevo: \"{}\" llenó su contexto y ahora sigue en una sesión nueva (id {}), con la misma tarea y rama. No tienes que hacer nada; escríbele con el mismo nombre.",
                    old.title, new.id
                ),
                from_session_id: Some(new.id.clone()),
                from_session_query: None,
            };
            if let Err(err) = self.send_local_message_inner(notice).await {
                tracing::warn!(%err, "Could not tell the leader about a relay");
            }
        }
    }

    async fn fail_relay(&self, old: &SessionRecord, handoff: &Path, reason: &str) {
        tracing::warn!(session_id = %old.id, reason, "Context relay failed");
        self.set_relay_phase(&old.id, Some(RelayPhase::Failed));
        let notice = SendLocalMessageRequest {
            to: old.id.clone(),
            text: format!(
                "El relevo de contexto falló ({reason}). Sigue trabajando en esta sesión; no lo intentes de nuevo salvo que el usuario lo pida. El resumen quedó en {}.",
                handoff.display()
            ),
            from_session_id: None,
            from_session_query: None,
        };
        if let Err(err) = self.send_local_message_inner(notice).await {
            tracing::warn!(%err, "Could not report a failed relay");
        }
    }

    /// Moves everything that identifies `old` to `new`: title, worktree, flags, leader, workers.
    fn transfer_roles(
        &self,
        old: &SessionRecord,
        new: &SessionRecord,
    ) -> (Option<String>, Vec<SessionRecord>) {
        let sessions = self.sessions.list_sessions();
        let workers = self.workers_of(&old.id, &sessions);
        let old = sessions.iter().find(|s| s.id == old.id).unwrap_or(old);
        let archived_title = resolve_unique_spawn_title(&format!("{} (anterior)", old.title), &sessions);

        let update = |id: &str, f: &mut dyn FnMut(&mut SessionRecord)| {
            if let Err(err) = self.sessions.update_session(id, f) {
                tracing::warn!(session_id = %id, %err, "Could not update session during relay");
            }
        };
        update(&old.id, &mut |s| {
            s.title = archived_title.clone();
            s.worktree = None;
            s.shared = false;
            s.keep_awake = false;
            s.spawned_by = None;
            s.relayed_to = Some(new.id.clone());
        });
        update(&new.id, &mut |s| {
            s.title = old.title.clone();
            s.worktree = old.worktree.clone();
            s.shared = old.shared;
            s.keep_awake = old.keep_awake;
        });
        for worker in &workers {
            update(&worker.id, &mut |s| s.spawned_by = Some(new.id.clone()));
        }
        {
            let mut tracker = self.spawn_tracker.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(spawner) = tracker.workers.remove(&old.id) {
                tracker.workers.insert(new.id.clone(), spawner);
            }
            for spawner in tracker.workers.values_mut().filter(|s| **s == old.id) {
                *spawner = new.id.clone();
            }
        }

        let graph = self.session_graph_snapshot();
        let leader = graph
            .nodes
            .iter()
            .find(|n| n.session_id == old.id)
            .and_then(|n| n.leader_id.clone());
        let vassals: Vec<String> = graph
            .nodes
            .iter()
            .filter(|n| n.leader_id.as_deref() == Some(old.id.as_str()) && n.session_id != new.id)
            .map(|n| n.session_id.clone())
            .collect();
        // Detach the old session first so no step can form a cycle.
        let _ = self.set_session_leader(&old.id, None);
        let _ = self.set_session_leader(&new.id, leader.as_deref());
        for vassal in vassals {
            let _ = self.set_session_leader(&vassal, Some(&new.id));
        }
        (leader, workers)
    }

    fn successor_prompt(
        &self,
        old: &SessionRecord,
        new: &SessionRecord,
        handoff: &Path,
        leader_id: Option<&str>,
        workers: &[SessionRecord],
    ) -> String {
        let mut text = format!(
            "[Velox · relevo de contexto] You are taking over the session \"{}\" in this same folder, because its context was full. First read the handoff it left for you: {}\n\
             The handoff is your starting point: trust it, and do not rebuild the old context. Do not read whole project documents, logs, scripts, or past handoffs to catch up. Open a file only when the step in hand needs it, and then only the lines you need (search first, then a line range).\n\
             Then continue from its next step without redoing finished work. If the handoff says a question is waiting for the user's answer, ask it again and wait. If nothing is pending, say in one line that you are ready. Write to the user in the language they used.",
            old.title.replace(['\r', '\n'], " "),
            handoff.display()
        );
        if let Some(leader) = leader_id {
            text.push_str(&format!(
                "\n\nYour leader is the session {leader}. When you finish, report with: velox msg \"{leader}\" \"<summary>\""
            ));
        }
        if !workers.is_empty() {
            text.push_str("\n\nYou now lead these workers; their reports will reach you:");
            for w in workers {
                let branch = w.worktree.as_ref().map_or("-", |t| t.branch.as_str());
                text.push_str(&format!("\n- \"{}\" (id {}, branch {branch})", w.title, w.id));
            }
        }
        if new.spawned_by.is_none() {
            let sessions = self.sessions.list_sessions();
            text.push_str("\n\n");
            text.push_str(&self.orchestration_policy(&new.id, &sessions));
        }
        text
    }

    /// Resolves a message target, waiting out a relay in progress and following finished ones when
    /// the session was addressed by ID (its title already belongs to the fresh session).
    pub(super) async fn resolve_message_target(&self, query: &str) -> VeloxResult<SessionRecord> {
        let resolve = || -> VeloxResult<(SessionRecord, Vec<SessionRecord>)> {
            let candidates: Vec<SessionRecord> = self
                .sessions
                .list_sessions()
                .into_iter()
                .filter(|s| s.status != SessionStatus::Exited)
                .collect();
            let found =
                resolve_session_by_query(&candidates, query, "this machine", |s| &s.id, |s| &s.title)
                    .map_err(VeloxError::InvalidInput)?
                    .clone();
            Ok((found, candidates))
        };
        let (mut target, mut sessions) = resolve()?;
        let deadline = Instant::now() + RELAY_HOLD_TIMEOUT;
        let mut held = false;
        while matches!(self.relay_phase(&target.id), Some(RelayPhase::Starting { .. }))
            && Instant::now() < deadline
        {
            held = true;
            tokio::time::sleep(LOCAL_QUEUE_POLL_INTERVAL).await;
        }
        if held {
            (target, sessions) = resolve()?;
        }
        let q = query.trim().to_ascii_lowercase();
        if target.id.to_ascii_lowercase().starts_with(&q) {
            // Bounded: each hop is a different session.
            for _ in 0..sessions.len() {
                let Some(next) = target
                    .relayed_to
                    .as_ref()
                    .and_then(|id| sessions.iter().find(|s| &s.id == id))
                else {
                    break;
                };
                target = next.clone();
            }
        }
        Ok(target)
    }
}

#[cfg(test)]
#[path = "orchestration_tests.rs"]
mod tests;
