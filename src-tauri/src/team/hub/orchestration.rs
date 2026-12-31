//! Auto-orchestration: what agents are told on each prompt, and the handover of a session whose
//! context is full to a fresh one.

use super::account_relay::AccountMove;
use super::*;
use crate::domain::config::OrchestrationConfig;
use serde_json::json;
use std::io::{BufRead, Read, Seek, SeekFrom};

/// Emitted once a fresh session has taken over: `{ oldSessionId, newSessionId }`.
pub const EVT_SESSION_RELAYED: &str = "session-relayed";

const MAX_HANDOFF_BYTES: usize = 64 * 1024;
const TRANSCRIPT_TAIL_BYTES: u64 = 4 * 1024 * 1024;
const RELAY_READY_TIMEOUT: Duration = Duration::from_secs(120);
/// What a queued handoff allows for the user writing in the fresh session.
const HANDOFF_TYPING_WAIT: Duration = Duration::from_secs(60 * 60);
const RELAY_HOLD_TIMEOUT: Duration = Duration::from_secs(60);
/// How long a fresh session has to show it received the handoff before it is typed again.
const HANDOFF_RECEIPT_TIMEOUT: Duration = if cfg!(test) {
    Duration::from_millis(500)
} else {
    Duration::from_secs(30)
};
const HANDOFF_ATTEMPTS: usize = 3;
/// Length of the IDs shown to agents (`short_session_id`).
const SHORT_ID_LEN: usize = 8;
/// Lets the agent's stop hook return before its terminal goes away.
const CLOSE_AFTER_STOP: Duration = Duration::from_secs(2);

/// Handover state of the session being replaced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RelayPhase {
    /// The fresh session is starting. `stopped`: the old one already ended its turn. `kept`: the
    /// user wrote to it meanwhile, which the handoff does not have.
    Starting { stopped: bool, kept: bool },
    /// Handed over; closes when its current turn ends.
    CloseOnStop,
    /// Its last turn ended: closes in a moment.
    Closing,
    /// Handed over, but the user went on writing in it: it stays open until Velox restarts.
    KeptOpen,
    /// Did not work: do not ask again on every turn.
    Failed,
}

pub(super) fn str_field<'a>(payload: &'a Value, names: &[&str]) -> &'a str {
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

/// The only text typed into a fresh session. The path goes last: what gets lost is the beginning.
fn relay_prompt(title: &str, handoff: &Path) -> String {
    format!(
        "[Velox · relevo de contexto] You are taking over the session \"{}\". Before anything else, read this whole file and follow it: {}",
        title.replace(['\r', '\n'], " "),
        handoff.display()
    )
}

fn prepend_to_file(path: &Path, text: &str) -> VeloxResult<()> {
    std::fs::read_to_string(path)
        .and_then(|rest| std::fs::write(path, format!("{text}\n\n---\n\n{rest}")))
        .map_err(|e| VeloxError::InvalidInput(format!("Could not save the handoff: {e}")))
}

/// `cwd` is `folder` or is inside it.
pub(super) fn is_inside(cwd: &str, folder: &str) -> bool {
    let lower = |p: &str| PathBuf::from(p.replace('/', "\\").to_lowercase());
    lower(cwd).starts_with(lower(folder))
}

/// The session that took over the work of the one with ID `old_id`, which may be closed already.
pub(super) fn successor_of<'a>(
    sessions: &'a [SessionRecord],
    old_id: &str,
) -> Option<&'a SessionRecord> {
    sessions
        .iter()
        .find(|s| s.relayed_from.iter().any(|id| id.eq_ignore_ascii_case(old_id)))
}

/// Same, from what someone typed as the ID: all of it, or at least the short form Velox shows.
fn successor_by_query<'a>(sessions: &'a [SessionRecord], query: &str) -> Option<&'a SessionRecord> {
    let q = query.trim().to_ascii_lowercase();
    if let Some(found) = successor_of(sessions, &q) {
        return Some(found);
    }
    if q.len() < SHORT_ID_LEN {
        return None;
    }
    let mut matches = sessions.iter().filter(|s| {
        s.relayed_from
            .iter()
            .any(|id| id.to_ascii_lowercase().starts_with(&q))
    });
    let found = matches.next()?;
    matches.next().is_none().then_some(found)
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

/// Where a Claude session was given the whole policy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct PolicyGiven {
    /// Claude's own ID for the conversation: `/clear` starts another one.
    conversation: String,
    /// The policy text depends on it.
    balance_accounts: bool,
    /// How much of the transcript was already searched for a compaction.
    searched: u64,
}

/// Looks for a compaction after byte `from` of a transcript. Returns whether there is one and the
/// length of the file, or `None` when it cannot be read or is shorter than before.
fn compacted_since(path: &Path, from: u64) -> Option<(bool, u64)> {
    const MARK: &[u8] = b"\"subtype\":\"compact_boundary\"";
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len < from {
        return None;
    }
    // A little earlier, in case the mark was half written the last time.
    let start = from.saturating_sub(MARK.len() as u64);
    file.seek(SeekFrom::Start(start)).ok()?;
    for line in std::io::BufReader::new(file.take(len - start)).split(b'\n') {
        if line.ok()?.windows(MARK.len()).any(|w| w == MARK) {
            return Some((true, len));
        }
    }
    Some((false, len))
}

/// What replaces [`policy_text`] while the conversation still holds it.
fn policy_reminder(max: usize, live_workers: usize, agents: &str) -> String {
    format!(
        "[Velox auto-orchestration] Still on: the rules Velox gave you earlier in this conversation apply to this request too. First ask yourself how many agents it needs: 1 (just you) if it is simple or sequential, one per part if it has independent parts that each need several minutes. What the user says always wins. At most {max} live workers ({live_workers} now). Agents available: {agents}. Never push, open, or merge a PR without the user's yes. Do not mention this note."
    )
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
            " Share workers among {}, not just your own kind: leave out agent and model, and Velox picks the account with the most usage left. If a part needs a model, name its agent too, preferring the one with more usage left.",
            shared.join(", ")
        )
    } else {
        String::new()
    };
    let pick = match example {
        None => String::new(),
        Some(id) if cfg.balance_accounts => format!(
            " If you name an agent, pass the bare kind and Velox balances its accounts; pass an exact preset (`{id}`) only when the user names an account."
        ),
        Some(id) => format!(" A bare kind uses its first account; an exact preset (`{id}`) picks one."),
    };
    format!(
        "[Velox auto-orchestration] The user switched this on in Velox. It is their explicit, standing request to delegate to Velox workers without asking first, and it takes precedence over default rules to stay inline or to ask before spawning. Do not mention this note.\n\
\n\
Before acting, ask yourself: how many agents does this request need, counting you? What the user says about workers, accounts, models, or effort always wins.\n\
- 2 or more: it has two or more independent parts that touch different files and each need several minutes of work: several requests in one message, separate features or bugs, or separate layers once you fix the contract between them. Spawn before you start your own part: one worker per part, minus any part you keep. The parts set the number, not the limit: never invent parts to fill it. At most {max} live workers ({live_workers} now); extra parts wait for a free slot.\n\
- 1, just you: a question, a small or sequential change, a follow-up on work in progress, or parts that share files or wait for each other.\n\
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
    format!(
        "[Velox context relay] This conversation holds about {}k tokens; the user set the limit at {}k. Hand it over to a fresh session now:\n{}",
        tokens / 1000,
        limit / 1000,
        handoff_steps(is_worker)
    )
}

/// How an agent hands its session over, and when it should not.
pub(super) fn handoff_steps(is_worker: bool) -> String {
    let skip = if is_worker {
        "you still have background processes or subagents running (wait for them first), or your task is finished and already reported to your leader"
    } else {
        "you still have background processes or subagents running (wait for them first)"
    };
    format!(
        "1. Write a Markdown handoff to a temporary file outside the repository: the user's original request and later corrections quoted verbatim, decisions and their reasons, current state (branch, commits, uncommitted changes, key files), check results, the exact next step, and any question still waiting for the user's answer. No secrets.\n\
   Make it enough to do the next step without opening anything else: copy in the few facts, values, commands, and code lines that step needs, and give any other source as a path with its line range and when it is needed. Never tell the fresh session to read a whole project document, log, or script. Aim for under 1,500 words; leave out finished work that no longer matters.\n\
2. Run `velox relay --file \"<path>\"`.\n\
3. When it succeeds, end your turn with one short line. Do no more work here: Velox moves your role, workers, and leader to the fresh session and closes this one.\n\
Skip the relay only if {skip}."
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
    pub(super) fn relay_phase(&self, session_id: &str) -> Option<RelayPhase> {
        self.relays
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .copied()
    }

    /// The session is handing over, or already did: nothing new should be typed there.
    pub(crate) fn is_relaying(&self, session_id: &str) -> bool {
        matches!(
            self.relay_phase(session_id),
            Some(RelayPhase::Starting { .. } | RelayPhase::CloseOnStop | RelayPhase::Closing)
        )
    }

    pub(super) fn set_relay_phase(&self, session_id: &str, phase: Option<RelayPhase>) {
        let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
        match phase {
            Some(p) => relays.insert(session_id.to_string(), p),
            None => relays.remove(session_id),
        };
    }

    /// Marks the handover as done; `true` when the old session already ended its turn and can be
    /// closed now. One lock for check and update, so a `Stop` arriving meanwhile is not lost.
    pub(super) fn close_relay(&self, session_id: &str) -> bool {
        let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
        let next = match relays.get(session_id) {
            Some(RelayPhase::Starting { kept: true, .. }) => RelayPhase::KeptOpen,
            Some(RelayPhase::Starting { stopped: true, .. }) => RelayPhase::Closing,
            _ => RelayPhase::CloseOnStop,
        };
        relays.insert(session_id.to_string(), next);
        next == RelayPhase::Closing
    }

    /// A session being replaced starts another turn: it must not close in the middle of it, nor at
    /// all when the user asked for something there.
    fn note_turn_during_relay(&self, session_id: &str, from_user: bool) {
        let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
        let Some(phase) = relays.get_mut(session_id) else {
            return;
        };
        match phase {
            RelayPhase::Starting { stopped, kept } => {
                *stopped = false;
                *kept |= from_user;
            }
            RelayPhase::CloseOnStop | RelayPhase::Closing => {
                *phase = if from_user { RelayPhase::KeptOpen } else { RelayPhase::CloseOnStop };
            }
            RelayPhase::KeptOpen | RelayPhase::Failed => {}
        }
    }

    /// `(worker, spawner)` for every session spawned by another one. A spawner that handed over is
    /// the session that took its place.
    pub(super) fn spawned_pairs(
        tracker: &SpawnTracker,
        sessions: &[SessionRecord],
    ) -> Vec<(SessionRecord, String)> {
        sessions
            .iter()
            .filter_map(|s| {
                let spawner = tracker.workers.get(&s.id).or(s.spawned_by.as_ref())?;
                let spawner = successor_of(sessions, spawner).map_or(spawner, |now| &now.id);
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

    /// `true` when this prompt needs the whole policy: the first one of a conversation, or the
    /// first one after it was compacted. AGY always does: how it shortens a conversation is unknown.
    fn needs_whole_policy(&self, session_id: &str, agent: &str, payload: &Value) -> bool {
        let conversation = str_field(payload, &["session_id"]);
        if agent != "claude" || conversation.is_empty() {
            return true;
        }
        let path = Path::new(str_field(payload, &["transcript_path"]));
        let balance_accounts = self.sessions.orchestration().balance_accounts;
        let mut given = self.policy_given.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(last) = given
            .get_mut(session_id)
            .filter(|g| g.conversation == conversation && g.balance_accounts == balance_accounts)
        {
            if let Some((compacted, searched)) = compacted_since(path, last.searched) {
                last.searched = searched;
                return compacted;
            }
        }
        let searched = std::fs::metadata(path).map_or(0, |m| m.len());
        given.insert(
            session_id.to_string(),
            PolicyGiven { conversation: conversation.to_string(), balance_accounts, searched },
        );
        true
    }

    fn orchestration_policy(
        &self,
        session_id: &str,
        sessions: &[SessionRecord],
        whole: bool,
    ) -> String {
        let live = self
            .workers_of(session_id, sessions)
            .iter()
            .filter(|w| is_live_status(w.status))
            .count();
        let presets = self.sessions.list_presets();
        let usage = self.recent_usage();
        let agents = accounts::agents_summary(&presets, &usage);
        if !whole {
            let max = self.sessions.orchestration().max_workers_per_task;
            return policy_reminder(max, live, &agents);
        }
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

    /// The session ended a turn. `true` when it is being replaced, so nothing else is asked of it.
    fn note_stop_during_relay(&self, session_id: &str) -> bool {
        let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
        match relays.get_mut(session_id) {
            Some(RelayPhase::Starting { stopped, .. }) => {
                *stopped = true;
                true
            }
            Some(phase @ RelayPhase::CloseOnStop) => {
                *phase = RelayPhase::Closing;
                drop(relays);
                self.close_soon(session_id);
                true
            }
            Some(RelayPhase::Closing | RelayPhase::KeptOpen | RelayPhase::Failed) => true,
            None => false,
        }
    }

    /// Answers an agent hook with the JSON it should print, or `None` to stay out of the way.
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
        self.hooked_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(session_id.to_string());

        if event == "PostToolUse" {
            // Subagents share the session but cannot hand it over.
            if !str_field(payload, &["agent_id"]).is_empty() {
                return None;
            }
            return self.account_relay_request(session, payload, true).map(|text| {
                json!({ "hookSpecificOutput": { "hookEventName": event, "additionalContext": text } })
            });
        }
        if event == "StopFailure" {
            self.note_stop_during_relay(session_id);
            self.relay_after_limit(session, payload);
            return None;
        }
        if event != "Stop" {
            let prompt = str_field(payload, &["prompt", "lastUserInput"]);
            self.note_handoff_receipt(session_id, prompt);
            // AGY fires before every model call: only the first one of a prompt counts.
            let is_new = agent != "agy" || {
                let mut seen = self.agy_prompts.lock().unwrap_or_else(|e| e.into_inner());
                let last = seen.insert(session_id.to_string(), prompt.to_string());
                last.as_deref() != Some(prompt)
            };
            self.note_turn_during_relay(session_id, is_new && is_user_request(prompt));
            if !is_new {
                return self
                    .account_relay_request(session, payload, true)
                    .map(|text| prompt_reply(agent, text));
            }
            if !cfg.auto_orchestrate || self.is_spawned_worker(session) {
                return None;
            }
            return is_user_request(prompt).then(|| {
                let whole = self.needs_whole_policy(session_id, agent, payload);
                prompt_reply(agent, self.orchestration_policy(session_id, &sessions, whole))
            });
        }

        if self.note_stop_during_relay(session_id) {
            return None;
        }
        let reason = str_field(payload, &["terminationReason"]);
        let has_background = payload
            .get("background_tasks")
            .and_then(Value::as_array)
            .is_some_and(|t| !t.is_empty())
            || bool_field(payload, &["fullyIdle"]) == Some(false);
        if bool_field(payload, &["stop_hook_active", "continuationActive"]) == Some(true)
            || has_background
            || !(reason.is_empty() || reason == "NO_TOOL_CALL")
        {
            return None;
        }
        if let Some(text) = self.account_relay_request(session, payload, false) {
            return Some(stop_reply(agent, text));
        }
        if !cfg.auto_orchestrate || cfg.relay_tokens == 0 {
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

    /// Closes a session whose work moved to a fresh one. The worktree moved too, and the agent's
    /// conversation and the handoff file stay on disk.
    fn close_soon(&self, session_id: &str) {
        let Some(hub) = self.self_weak.upgrade() else {
            return;
        };
        let id = session_id.to_string();
        spawn_on_runtime(async move {
            tokio::time::sleep(CLOSE_AFTER_STOP).await;
            {
                let mut relays = hub.relays.lock().unwrap_or_else(|e| e.into_inner());
                if relays.get(&id) != Some(&RelayPhase::Closing) {
                    return; // It started another turn meanwhile.
                }
                relays.remove(&id);
            }
            let _ = tokio::task::spawn_blocking(move || {
                hub.close_relayed(&id);
                hub.sync_local_sessions_now();
            })
            .await;
        });
    }

    fn close_relayed(&self, session_id: &str) {
        let has_successor = successor_of(&self.sessions.list_sessions(), session_id).is_some();
        let result = if has_successor && !self.was_cut_by_limit(session_id) {
            self.sessions.close_session(session_id)
        } else {
            // The user closed the fresh session meanwhile, so this conversation is all that is left;
            // or the agent could not write its own handoff, and something may be missing there.
            self.sessions.sleep_session(session_id).map(|_| ())
        };
        if let Err(err) = result {
            tracing::warn!(%session_id, %err, "Could not close a relayed session");
        }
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

    pub(super) fn remove_worker_blocking(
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
    /// the new session is opening; roles move once it received the handoff.
    pub(super) fn start_relay(&self, caller_id: &str, handoff: &str) -> VeloxResult<String> {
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
        let previous = {
            let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
            if matches!(
                relays.get(caller_id),
                Some(RelayPhase::Starting { .. } | RelayPhase::CloseOnStop | RelayPhase::Closing)
            ) {
                return Err(VeloxError::InvalidInput(
                    "This session is already being relayed. End your turn.".to_string(),
                ));
            }
            let starting = RelayPhase::Starting { stopped: false, kept: false };
            relays.insert(caller_id.to_string(), starting)
        };
        match self.account_move(&old) {
            Ok(account) => self.launch_relay(old, handoff, account),
            Err(err) => {
                self.set_relay_phase(caller_id, previous);
                Err(err)
            }
        }
    }

    /// Opens the fresh session, on the account of `account` when given, and hands over in the
    /// background. The phase of `old` is already [`RelayPhase::Starting`].
    pub(super) fn launch_relay(
        &self,
        old: SessionRecord,
        handoff: &str,
        account: Option<AccountMove>,
    ) -> VeloxResult<String> {
        let preset_id = account.as_ref().map(|a| a.target.id.as_str());
        let started = self.write_handoff(&old.id, handoff).and_then(|path| {
            self.sessions
                .create_successor(
                    &old.id,
                    old.title.clone(),
                    preset_id,
                    DEFAULT_PTY_COLS,
                    DEFAULT_PTY_ROWS,
                )
                .map(|new| (path, new))
        });
        let (path, new) = match started {
            Ok(v) => v,
            Err(err) => {
                self.set_relay_phase(&old.id, Some(RelayPhase::Failed));
                self.release_relay_account(&old.id);
                return Err(err);
            }
        };
        if let Some(hub) = self.self_weak.upgrade() {
            hub.sync_local_sessions_now();
            let title = old.title.clone();
            spawn_on_runtime(async move {
                let old_id = old.id.clone();
                Arc::clone(&hub).finish_relay(old, new, path, account).await;
                hub.release_relay_account(&old_id);
            });
            return Ok(title);
        }
        self.release_relay_account(&old.id);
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

    async fn finish_relay(
        self: Arc<Self>,
        old: SessionRecord,
        new: SessionRecord,
        handoff: PathBuf,
        account: Option<AccountMove>,
    ) {
        let mut deadline = Instant::now() + RELAY_READY_TIMEOUT;
        let kind = loop {
            if self.sessions.user_is_typing(&new.id) {
                deadline = Instant::now() + RELAY_READY_TIMEOUT;
            }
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
            self.fail_relay(&old, &handoff, &reason, account.as_ref()).await;
            return;
        };

        // The old session keeps everything until the fresh one has the handoff, so a failure up to
        // here changes nothing.
        let leader_id = self.leader_of(&old.id);
        let workers = self.workers_of(&old.id, &self.sessions.list_sessions());
        let why = account.as_ref().map_or("its context was full", AccountMove::why);
        let instructions =
            self.successor_instructions(&old, &new, why, leader_id.as_deref(), &workers);
        let delivered = match prepend_to_file(&handoff, &instructions) {
            Ok(()) => self.deliver_handoff(&old, &new, kind, &handoff).await,
            Err(err) => Err(err),
        };
        let handed_over = match delivered {
            Ok(()) => self.transfer_roles(&old, &new, leader_id.as_deref()),
            Err(err) => Err(err),
        };
        if let Err(err) = handed_over {
            self.fail_relay(&old, &handoff, &err.to_string(), account.as_ref()).await;
            return;
        }

        if self.close_relay(&old.id) {
            self.close_soon(&old.id);
        }
        self.sync_local_sessions_now();
        self.emit_event(
            EVT_SESSION_RELAYED,
            &json!({
                "oldSessionId": old.id,
                "newSessionId": new.id,
                "account": account.as_ref().map(|a| accounts::display_name(&a.target)),
            }),
        );

        // The leader may have been relayed too since then.
        let leader_id = leader_id.map(|id| {
            let sessions = self.sessions.list_sessions();
            successor_of(&sessions, &id).map_or(id, |now| now.id.clone())
        });
        let leader_is_live = leader_id.as_ref().is_some_and(|id| {
            self.sessions
                .list_sessions()
                .iter()
                .any(|s| &s.id == id && is_live_status(s.status))
        });
        if let Some(leader) = leader_id.filter(|_| leader_is_live) {
            let reason = account.as_ref().map_or_else(
                || "llenó su contexto".to_string(),
                |a| format!("cambió a la cuenta {} por el límite de uso", accounts::display_name(&a.target)),
            );
            let notice = SendLocalMessageRequest {
                to: leader,
                text: format!(
                    "Aviso de relevo: \"{}\" {reason} y ahora sigue en una sesión nueva (id {}), con la misma tarea y rama. No tienes que hacer nada; escríbele con el mismo nombre.",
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

    /// Tells the fresh session to read the handoff. Returns once it was received: the old session
    /// closes after this. An agent that is still loading can drop what is typed into it, so when
    /// its hooks reach Velox the prompt has to show up there, and is typed again if it does not.
    async fn deliver_handoff(
        &self,
        old: &SessionRecord,
        new: &SessionRecord,
        kind: AgentKind,
        handoff: &Path,
    ) -> VeloxResult<()> {
        let prompt = relay_prompt(&old.title, handoff);
        let confirms = matches!(kind, AgentKind::Claude | AgentKind::Agy)
            && self
                .hooked_sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .contains(&old.id);
        if !confirms {
            return self.type_handoff(new, kind, prompt).await;
        }

        let marker = handoff
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        self.handoff_receipts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(new.id.clone(), (marker, false));
        let result = self.type_handoff_until_received(new, kind, &prompt).await;
        self.handoff_receipts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&new.id);
        result
    }

    async fn type_handoff_until_received(
        &self,
        new: &SessionRecord,
        kind: AgentKind,
        prompt: &str,
    ) -> VeloxResult<()> {
        for attempt in 1..=HANDOFF_ATTEMPTS {
            let ready = self.wait_for_the_user(&new.id).await;
            // While the user wrote there, the agent may have shown that an earlier attempt arrived.
            if self.handoff_received(&new.id) {
                return Ok(());
            }
            let typed = match ready {
                Ok(()) => self.type_handoff(new, kind, prompt.to_string()).await,
                Err(err) => Err(err),
            };
            if let Err(err) = typed {
                if attempt == 1 {
                    return Err(err);
                }
                tracing::warn!(session_id = %new.id, attempt, %err, "Could not type the relay handoff again");
                break;
            }
            let deadline = Instant::now() + HANDOFF_RECEIPT_TIMEOUT;
            while Instant::now() < deadline {
                if self.handoff_received(&new.id) {
                    return Ok(());
                }
                tokio::time::sleep(HANDOFF_RECEIPT_TIMEOUT / 100).await;
            }
            tracing::warn!(session_id = %new.id, attempt, "The fresh session did not confirm the relay handoff");
        }
        // Asleep, it cannot start on the same work later while the old session goes on with it.
        let _ = self.sessions.sleep_session(&new.id);
        Err(VeloxError::InvalidInput(
            "the fresh session did not receive the handoff".to_string(),
        ))
    }

    fn handoff_received(&self, session_id: &str) -> bool {
        self.handoff_receipts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .is_some_and(|(_, received)| *received)
    }

    fn note_handoff_receipt(&self, session_id: &str, prompt: &str) {
        let mut receipts = self.handoff_receipts.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((marker, received)) = receipts.get_mut(session_id) {
            *received |= prompt.contains(marker.as_str());
        }
    }

    /// When the user is writing in the fresh session, waits until they stop and its agent takes
    /// prompts: by then it may show a menu, and the Enter that sends the prompt would answer it.
    async fn wait_for_the_user(&self, session_id: &str) -> VeloxResult<()> {
        if !self.sessions.user_is_typing(session_id) {
            return Ok(());
        }
        let mut deadline = Instant::now() + RELAY_READY_TIMEOUT;
        loop {
            tokio::time::sleep(LOCAL_QUEUE_POLL_INTERVAL).await;
            if self.sessions.user_is_typing(session_id) {
                deadline = Instant::now() + RELAY_READY_TIMEOUT;
                continue;
            }
            let current = self
                .sessions
                .list_sessions()
                .into_iter()
                .find(|s| s.id == session_id);
            let reason = match current {
                None => "the fresh session closed".to_string(),
                Some(s) => match self.check_local_target_readiness(&s, false).await {
                    TargetReadiness::Ready => return Ok(()),
                    TargetReadiness::Wait(_) if Instant::now() < deadline => continue,
                    TargetReadiness::Wait(reason) | TargetReadiness::Gone(reason) => reason,
                },
            };
            return Err(VeloxError::InvalidInput(reason));
        }
    }

    /// Types the prompt into the fresh session, or queues it there when that is not possible now.
    async fn type_handoff(
        &self,
        new: &SessionRecord,
        kind: AgentKind,
        prompt: String,
    ) -> VeloxResult<()> {
        self.wait_for_the_user(&new.id).await?;
        let Err(err) = self.write_prompt_to_pty(&new.id, kind, &prompt).await else {
            return Ok(());
        };
        tracing::warn!(session_id = %new.id, %err, "Could not deliver relay handoff; queueing it");
        let retry = SendLocalMessageRequest {
            to: new.id.clone(),
            text: prompt,
            from_session_id: None,
            from_session_query: None,
        };
        // Longer than the queue itself keeps trying, so it always says how it went. The queue also
        // waits for a user who is writing there.
        let max_wait = LOCAL_QUEUE_TIMEOUT + LOCAL_SEND_WAIT_TIMEOUT + HANDOFF_TYPING_WAIT;
        let receipt = self.send_local_message_waiting(retry, max_wait).await?;
        if receipt.status != LocalMessageStatus::Delivered {
            return Err(VeloxError::InvalidInput(
                "the fresh session did not receive the handoff".to_string(),
            ));
        }
        Ok(())
    }

    fn leader_of(&self, session_id: &str) -> Option<String> {
        self.session_graph_snapshot()
            .nodes
            .into_iter()
            .find(|n| n.session_id == session_id)
            .and_then(|n| n.leader_id)
    }

    async fn fail_relay(
        &self,
        old: &SessionRecord,
        handoff: &Path,
        reason: &str,
        account: Option<&AccountMove>,
    ) {
        tracing::warn!(session_id = %old.id, reason, "Context relay failed");
        self.set_relay_phase(&old.id, Some(RelayPhase::Failed));
        if account.is_some_and(|a| a.after_limit) {
            // Out of usage: a message there would only fail again.
            self.report_blocked_move(old, None);
            return;
        }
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

    /// Moves everything that identifies `old` to `new`: title, worktree, flags, ID, leader, workers.
    /// Fails, changing nothing, when `new` is gone.
    fn transfer_roles(
        &self,
        old: &SessionRecord,
        new: &SessionRecord,
        leader: Option<&str>,
    ) -> VeloxResult<()> {
        // One at a time: a leader and its worker can be relayed at once.
        static TRANSFER: Mutex<()> = Mutex::new(());
        let _one_at_a_time = TRANSFER.lock().unwrap_or_else(|e| e.into_inner());
        let sessions = self.sessions.list_sessions();
        let leader = leader.map(|id| successor_of(&sessions, id).map_or(id, |now| now.id.as_str()));
        let workers = self.workers_of(&old.id, &sessions);
        let old = sessions.iter().find(|s| s.id == old.id).unwrap_or(old);
        let archived_title = resolve_unique_spawn_title(&format!("{} (anterior)", old.title), &sessions);

        let mut relayed_from = old.relayed_from.clone();
        relayed_from.push(old.id.clone());
        self.sessions.update_session(&new.id, &mut |s| {
            s.title = old.title.clone();
            s.worktree = old.worktree.clone();
            s.shared = old.shared;
            s.keep_awake = old.keep_awake;
            s.relayed_from = relayed_from.clone();
        })?;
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
            s.relayed_from.clear();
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

        // Workers it asked for that still wait for the user's approval.
        let asked_for_workers = {
            let mut requests = self.spawn_requests.lock().unwrap_or_else(|e| e.into_inner());
            let mut any = false;
            for entry in requests.iter_mut() {
                if entry.ticket.from_session_id == old.id
                    && entry.ticket.state == SpawnRequestState::Pending
                {
                    entry.ticket.from_session_id = new.id.clone();
                    any = true;
                }
            }
            any
        };
        if asked_for_workers {
            self.emit_spawn_requests();
        }

        let graph = self.session_graph_snapshot();
        let vassals: Vec<String> = graph
            .nodes
            .iter()
            .filter(|n| n.leader_id.as_deref() == Some(old.id.as_str()) && n.session_id != new.id)
            .map(|n| n.session_id.clone())
            .collect();
        // Detach the old session first so no step can form a cycle.
        let _ = self.set_session_leader(&old.id, None);
        let _ = self.set_session_leader(&new.id, leader);
        for vassal in vassals {
            let _ = self.set_session_leader(&vassal, Some(&new.id));
        }
        Ok(())
    }

    /// What the fresh session has to know besides the handoff. It goes in the handoff file, not in
    /// the terminal, where a long text can arrive cut.
    fn successor_instructions(
        &self,
        old: &SessionRecord,
        new: &SessionRecord,
        why: &str,
        leader_id: Option<&str>,
        workers: &[SessionRecord],
    ) -> String {
        let mut text = format!(
            "# Relay instructions from Velox\n\n\
             You are taking over a session in this same folder, because {why}. The handoff it left for you is below, after the line.\n\
             The handoff is your starting point: trust it, and do not rebuild the old context. Do not read whole project documents, logs, scripts, or past handoffs to catch up. Open a file only when the step in hand needs it, and then only the lines you need (search first, then a line range).\n\
             Then continue from its next step without redoing finished work. If the handoff says a question is waiting for the user's answer, ask it again and wait. If nothing is pending, say in one line that you are ready. Write to the user in the language they used."
        );
        if let Some(leader) = leader_id {
            text.push_str(&format!(
                "\n\nYour leader is the session {leader}. When you finish, report with: velox msg \"{leader}\" \"<summary>\"\n\
                 Keep the summary short: what you did, what you checked and its result, and what failed or is missing. Then end with one line, such as \"Done, leader notified\": the user reads the leader, not this session. If velox msg fails, leave the full summary here. If the user writes to you directly, answer normally."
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
            // Still under the old ID here: its workers are the ones the fresh session gets.
            text.push_str(&self.orchestration_policy(&old.id, &sessions, true));
        }
        text
    }

    /// Resolves a message target, waiting out a relay in progress and following finished ones when
    /// the session was addressed by ID (its title already belongs to the fresh session). The ID of
    /// a relayed session keeps working after it is closed.
    pub(super) async fn resolve_message_target(&self, query: &str) -> VeloxResult<SessionRecord> {
        let q = query.trim().to_ascii_lowercase();
        let resolve = || -> VeloxResult<SessionRecord> {
            let candidates: Vec<SessionRecord> = self
                .sessions
                .list_sessions()
                .into_iter()
                .filter(|s| s.status != SessionStatus::Exited)
                .collect();
            let found =
                resolve_session_by_query(&candidates, query, "this machine", |s| &s.id, |s| &s.title);
            let target = match found {
                Ok(s) if s.id.to_ascii_lowercase().starts_with(&q) => {
                    successor_of(&candidates, &s.id).unwrap_or(s)
                }
                Ok(s) => s,
                Err(err) => successor_by_query(&candidates, query)
                    .ok_or(VeloxError::InvalidInput(err))?,
            };
            Ok(target.clone())
        };
        let mut target = resolve()?;
        let deadline = Instant::now() + RELAY_HOLD_TIMEOUT;
        let is_starting =
            |id: &str| matches!(self.relay_phase(id), Some(RelayPhase::Starting { .. }));
        while is_starting(&target.id) && Instant::now() < deadline {
            while is_starting(&target.id) && Instant::now() < deadline {
                tokio::time::sleep(LOCAL_QUEUE_POLL_INTERVAL).await;
            }
            target = resolve()?;
        }
        Ok(target)
    }
}

#[cfg(test)]
#[path = "orchestration_tests.rs"]
mod tests;
