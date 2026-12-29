//! Account relay: moves a session to another account before the usage limit of its own stops it,
//! or right after, when the limit came first.

use super::accounts::{account_use, display_name, next_room_at, AccountUse, EXHAUSTED_PERCENT};
use super::orchestration::{handoff_steps, str_field};
use super::*;
use crate::git::runner::{run_git, DEFAULT_GIT_TIMEOUT};
use chrono::DateTime;
use serde_json::json;
use std::io::{Read, Seek, SeekFrom};

/// Emitted when a session is running out of usage and no account has room for it:
/// `{ sessionId, resetsAt }`.
pub const EVT_ACCOUNT_RELAY_BLOCKED: &str = "account-relay-blocked";

/// Usage is measured more often once a session is this close to the limit, in points.
const CLOSE_TO_LIMIT: f64 = 15.0;
const REFRESH_WHEN_CLOSE: Duration = Duration::from_secs(180);
/// Longest a session stopped by the limit waits for new numbers of the other accounts.
const REFRESH_AFTER_LIMIT: Duration = Duration::from_secs(20);
/// Two reset times this close are the same window: the services round them differently.
const SAME_WINDOW: i64 = 10 * 60;

/// How much of each end of a transcript is read to write a handoff.
const TRANSCRIPT_END_BYTES: u64 = 1024 * 1024;
const RECENT_MESSAGES: usize = 12;
const REQUEST_CHARS: usize = 8_000;
const MESSAGE_CHARS: usize = 2_500;
const GIT_LINES: usize = 60;

/// What was said about one window of the account of a session.
#[derive(Debug, Clone, Copy)]
struct Notice {
    resets_at: Option<DateTime<Utc>>,
    /// The agent was asked to move. Otherwise there was nowhere to go, and the user was told.
    asked: bool,
}

#[derive(Default)]
pub(super) struct AccountRelays {
    notices: HashMap<String, Notice>,
    /// Sessions the limit stopped before they could write their own handoff.
    cut: HashSet<String>,
}

impl AccountRelays {
    /// The notice of the window that resets at `resets_at`, if that window got one.
    fn notice(&self, session_id: &str, resets_at: Option<DateTime<Utc>>) -> Option<Notice> {
        self.notices
            .get(session_id)
            .copied()
            .filter(|n| same_window(n.resets_at, resets_at))
    }
}

fn same_window(a: Option<DateTime<Utc>>, b: Option<DateTime<Utc>>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => (a - b).num_seconds().abs() <= SAME_WINDOW,
        (None, None) => true,
        _ => false,
    }
}

/// A relay that also changes the account.
#[derive(Debug, Clone)]
pub(super) struct AccountMove {
    pub target: AgentPreset,
    /// The limit came first, so Velox wrote the handoff and the old session cannot answer.
    pub after_limit: bool,
}

impl AccountMove {
    pub(super) fn why(&self) -> &'static str {
        if self.after_limit {
            "the account it ran on reached its usage limit"
        } else {
            "the account it ran on was close to its usage limit"
        }
    }
}

fn reservation_id(session_id: &str) -> String {
    format!("relay:{session_id}")
}

fn request_text(
    from: &str,
    usage: &AccountUse,
    target: &str,
    is_worker: bool,
    mid_turn: bool,
) -> String {
    let when = if mid_turn {
        "Finish only the step in hand, so that no file is left half edited, and then hand it over"
    } else {
        "Hand it over now"
    };
    format!(
        "[Velox account relay] This session runs on the account \"{from}\", which has used {:.0}% of its {} limit. The user set Velox to move the work to the account \"{target}\" before it runs out. {when}:\n{}\nThe fresh session may be a different agent: name files and commands, not tools that only you have.",
        usage.used,
        usage.window,
        handoff_steps(is_worker)
    )
}

/// Whether a turn that ended in an API error ran out of the plan's usage. The same error code also
/// covers short bursts of requests, which pass on their own.
fn is_usage_limit(payload: &Value, usage: Option<&AccountUse>) -> bool {
    if str_field(payload, &["error"]) != "rate_limit" {
        return false;
    }
    let message = str_field(payload, &["last_assistant_message"]).to_ascii_lowercase();
    (message.contains("hit your") && message.contains("limit"))
        || usage.is_some_and(|u| u.used >= EXHAUSTED_PERCENT)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Message {
    from_user: bool,
    text: String,
}

/// What the user and the agent wrote in a Claude transcript, without tools, subagents, or notices.
fn transcript_messages(transcript: &str) -> Vec<Message> {
    let parse = |line: &str| -> Option<Message> {
        let entry: Value = serde_json::from_str(line).ok()?;
        let flag = |name: &str| entry.get(name).and_then(Value::as_bool) == Some(true);
        if flag("isSidechain") || flag("isMeta") || flag("isApiErrorMessage") {
            return None;
        }
        let from_user = match str_field(&entry, &["type"]) {
            "user" => true,
            "assistant" => false,
            _ => return None,
        };
        let text = match entry.pointer("/message/content")? {
            Value::String(s) => s.trim().to_string(),
            Value::Array(blocks) => blocks
                .iter()
                .filter(|b| str_field(b, &["type"]) == "text")
                .map(|b| str_field(b, &["text"]).trim())
                .filter(|t| !t.is_empty())
                .collect::<Vec<_>>()
                .join("\n\n"),
            _ => return None,
        };
        let is_notice = ["<command-", "<local-command", "<task-notification", "<system-reminder"]
            .iter()
            .any(|tag| text.starts_with(tag));
        (!text.is_empty() && !is_notice).then_some(Message { from_user, text })
    };
    transcript.lines().filter_map(parse).collect()
}

/// `text` as a Markdown quote, cut to `max` characters.
fn quote(text: &str, max: usize) -> String {
    let mut cut: String = text.chars().take(max).collect();
    if cut.len() < text.len() {
        cut.push_str(" […]");
    }
    cut.lines()
        .map(|l| format!("> {l}"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The handoff Velox writes for a session that can no longer write its own.
fn automatic_handoff(head: &str, tail: &str, transcript: &str, git: &str) -> String {
    let mut text = "# Handoff written by Velox\n\n\
         The usage limit stopped the previous session in the middle of its work, so it could not write this itself. It may be incomplete: check the files before you go on, and ask the user if the next step is not clear.\n"
        .to_string();
    if let Some(first) = transcript_messages(head).into_iter().find(|m| m.from_user) {
        text.push_str(&format!(
            "\n## First message of the session\n\nIf it names an earlier handoff file, read that file too: it has the original request.\n\n{}\n",
            quote(&first.text, REQUEST_CHARS)
        ));
    }
    let messages = transcript_messages(tail);
    let recent = &messages[messages.len().saturating_sub(RECENT_MESSAGES)..];
    if !recent.is_empty() {
        text.push_str("\n## Last messages, oldest first\n");
        for m in recent {
            let who = if m.from_user { "User" } else { "Agent" };
            text.push_str(&format!("\n{who}:\n\n{}\n", quote(&m.text, MESSAGE_CHARS)));
        }
    }
    if !git.is_empty() {
        text.push_str(&format!("\n## Git, when it stopped\n\n```\n{git}\n```\n"));
    }
    if !transcript.is_empty() {
        text.push_str(&format!(
            "\n## Full conversation\n\n`{transcript}` (JSON Lines, long). Search it only for something missing above.\n"
        ));
    }
    text
}

/// Start and end of a transcript. The same text twice when it is short.
fn read_ends(path: &Path) -> Option<(String, String)> {
    if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut read_from = |start: u64| -> Option<String> {
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut bytes = Vec::new();
        file.by_ref().take(TRANSCRIPT_END_BYTES).read_to_end(&mut bytes).ok()?;
        Some(String::from_utf8_lossy(&bytes).into_owned())
    };
    Some((read_from(0)?, read_from(len.saturating_sub(TRANSCRIPT_END_BYTES))?))
}

/// Branch, uncommitted files, and last commits of `cwd`. Empty outside a repository.
fn git_state(cwd: &Path) -> String {
    let run = |args: &[&str]| {
        run_git(cwd, args, true, DEFAULT_GIT_TIMEOUT)
            .ok()
            .filter(|out| out.success)
            .map(|out| out.stdout_lossy())
            .unwrap_or_default()
    };
    let status = run(&["status", "--short", "--branch"]);
    let mut lines: Vec<&str> = status.lines().take(GIT_LINES).collect();
    if status.lines().count() > GIT_LINES {
        lines.push("[…]");
    }
    let log = run(&["log", "-5", "--oneline"]);
    lines.extend(log.lines());
    lines.join("\n")
}

impl TeamHub {
    /// The account of `session` and how full it is. `None` for agents without hooks or numbers.
    fn session_usage(
        &self,
        session: &SessionRecord,
        model: Option<&str>,
    ) -> Option<(AgentPreset, AccountUse)> {
        let preset = self
            .sessions
            .list_presets()
            .into_iter()
            .find(|p| p.id == session.preset_id)
            .filter(|p| matches!(p.kind, AgentKind::Claude | AgentKind::Agy))?;
        let usage = account_use(&preset, model, &self.recent_usage())?;
        Some((preset, usage))
    }

    /// Keeps the numbers recent while agents work, also with no window open to ask for them.
    fn refresh_usage(&self, close_to_limit: bool) {
        let (Some(service), Some(cfg)) = (self.usage.get(), self.sessions.usage_config()) else {
            return;
        };
        let due = if close_to_limit {
            service.age().is_none_or(|age| age >= REFRESH_WHEN_CLOSE)
        } else {
            !service.is_fresh(&cfg)
        };
        if !cfg.enabled || !due || self.usage_refreshing.swap(true, Ordering::SeqCst) {
            return;
        }
        let Some(hub) = self.self_weak.upgrade() else {
            self.usage_refreshing.store(false, Ordering::SeqCst);
            return;
        };
        let service = Arc::clone(service);
        spawn_on_runtime(async move {
            service.snapshot(&cfg, close_to_limit).await;
            hub.usage_refreshing.store(false, Ordering::SeqCst);
        });
    }

    /// What to tell the agent of `session` when its account is running out and another one has
    /// room. Said once per usage window.
    pub(super) fn account_relay_request(
        &self,
        session: &SessionRecord,
        payload: &Value,
        mid_turn: bool,
    ) -> Option<String> {
        let cfg = self.sessions.orchestration();
        if cfg.relay_usage_percent == 0 || self.relay_phase(&session.id).is_some() {
            return None;
        }
        let limit = cfg.relay_usage_percent as f64;
        let model = session_model(session, payload);
        let known = self.session_usage(session, model.as_deref());
        self.refresh_usage(known.as_ref().is_some_and(|(_, u)| u.used >= limit - CLOSE_TO_LIMIT));
        let (own, usage) = known.filter(|(_, u)| u.used >= limit)?;

        let target = self.relay_target(&own, &cfg.relay_excluded_presets, model.as_deref(), None);
        {
            let mut relays = self.account_relays.lock().unwrap_or_else(|e| e.into_inner());
            let before = relays.notice(&session.id, usage.resets_at);
            // An account can get room after the user was told that none had.
            if before.is_some_and(|n| n.asked || target.is_none()) {
                return None;
            }
            let notice = Notice { resets_at: usage.resets_at, asked: target.is_some() };
            relays.notices.insert(session.id.clone(), notice);
        }
        let Some(target) = target else {
            self.report_blocked_move(session, Some(&own));
            return None;
        };
        Some(request_text(
            &display_name(&own),
            &usage,
            &display_name(&target),
            self.is_spawned_worker(session),
            mid_turn,
        ))
    }

    /// The account a relay of `old` should move to, with a place taken on it. `Ok(None)`: it stays
    /// on its account, because only its context is full.
    pub(super) fn account_move(&self, old: &SessionRecord) -> VeloxResult<Option<AccountMove>> {
        let cfg = self.sessions.orchestration();
        let model = session_model(old, &Value::Null);
        let limit = cfg.relay_usage_percent as f64;
        let asked = {
            let mut relays = self.account_relays.lock().unwrap_or_else(|e| e.into_inner());
            let asked = relays
                .notices
                .get_mut(&old.id)
                .filter(|n| n.asked && n.resets_at.is_none_or(|at| at > Utc::now()));
            match asked {
                // A second try, if this one is refused, is about something else.
                Some(notice) => {
                    notice.asked = false;
                    true
                }
                None => false,
            }
        };
        let own = self.sessions.list_presets().into_iter().find(|p| p.id == old.preset_id);
        let is_full = || {
            self.session_usage(old, model.as_deref())
                .is_some_and(|(_, u)| u.used >= limit)
        };
        if let Some(own) = own.filter(|_| cfg.relay_usage_percent > 0 && (asked || is_full())) {
            let id = reservation_id(&old.id);
            let excluded = &cfg.relay_excluded_presets;
            if let Some(target) = self.relay_target(&own, excluded, model.as_deref(), Some(&id)) {
                return Ok(Some(AccountMove { target, after_limit: false }));
            }
            if asked || !cfg.auto_orchestrate {
                return Err(VeloxError::InvalidInput(
                    "No other account has room for this session now. Keep working in this one."
                        .to_string(),
                ));
            }
        }
        if !cfg.auto_orchestrate {
            return Err(VeloxError::InvalidInput(
                "Auto-orchestration is off in Velox, so sessions are only relayed when their account is running out".to_string(),
            ));
        }
        Ok(None)
    }

    pub(super) fn release_relay_account(&self, session_id: &str) {
        self.release_accounts([&reservation_id(session_id)]);
    }

    pub(super) fn was_cut_by_limit(&self, session_id: &str) -> bool {
        self.account_relays
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .cut
            .contains(session_id)
    }

    /// Tells the user that a session is running out and stays where it is.
    pub(super) fn report_blocked_move(&self, session: &SessionRecord, own: Option<&AgentPreset>) {
        let resets_at = own.and_then(|own| {
            let excluded = self.sessions.orchestration().relay_excluded_presets;
            next_room_at(own, &excluded, &self.sessions.list_presets(), &self.recent_usage())
        });
        self.emit_event(
            EVT_ACCOUNT_RELAY_BLOCKED,
            &json!({ "sessionId": session.id, "resetsAt": resets_at.map(|d| d.to_rfc3339()) }),
        );
    }

    /// The usage limit ended a turn of `session`: goes on in another account with a handoff that
    /// Velox writes. Tried once per session, so a relay that fails does not repeat forever.
    pub(super) fn relay_after_limit(&self, session: &SessionRecord, payload: &Value) {
        let cfg = self.sessions.orchestration();
        let model = session_model(session, payload);
        let usage = self.session_usage(session, model.as_deref()).map(|(_, u)| u);
        if cfg.relay_usage_percent == 0
            || !str_field(payload, &["agent_id"]).is_empty()
            || !is_usage_limit(payload, usage.as_ref())
        {
            return;
        }
        let own = self.sessions.list_presets().into_iter().find(|p| p.id == session.preset_id);
        let (Some(hub), Some(own)) = (self.self_weak.upgrade(), own) else {
            return;
        };
        let previous = {
            let mut relays = self.relays.lock().unwrap_or_else(|e| e.into_inner());
            let phase = relays.get(&session.id).copied();
            if self.was_cut_by_limit(&session.id) || !matches!(phase, None | Some(RelayPhase::Failed))
            {
                return;
            }
            // The turn already ended.
            let starting = RelayPhase::Starting { stopped: true, kept: false };
            relays.insert(session.id.clone(), starting)
        };
        let session = session.clone();
        let transcript = str_field(payload, &["transcript_path"]).to_string();
        spawn_on_runtime(async move {
            hub.refresh_after_limit().await;
            let id = reservation_id(&session.id);
            let excluded = &cfg.relay_excluded_presets;
            let Some(target) = hub.relay_target(&own, excluded, model.as_deref(), Some(&id)) else {
                hub.set_relay_phase(&session.id, previous);
                hub.report_blocked_move(&session, Some(&own));
                return;
            };
            hub.account_relays
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .cut
                .insert(session.id.clone());
            let cwd = PathBuf::from(&session.cwd);
            let handoff = tokio::task::spawn_blocking(move || {
                let (head, tail) = read_ends(Path::new(&transcript)).unwrap_or_default();
                automatic_handoff(&head, &tail, &transcript, &git_state(&cwd))
            })
            .await
            .unwrap_or_else(|_| automatic_handoff("", "", "", ""));
            let account = AccountMove { target, after_limit: true };
            if let Err(err) = hub.launch_relay(session.clone(), &handoff, Some(account)) {
                tracing::warn!(session_id = %session.id, %err, "Could not move a session after its limit");
                hub.report_blocked_move(&session, Some(&own));
            }
        });
    }

    async fn refresh_after_limit(&self) {
        let (Some(service), Some(cfg)) = (self.usage.get(), self.sessions.usage_config()) else {
            return;
        };
        if !cfg.enabled {
            return;
        }
        let service = Arc::clone(service);
        // Giving up on the handle leaves the refresh running.
        let refresh = tokio::spawn(async move {
            service.snapshot(&cfg, true).await;
        });
        let _ = tokio::time::timeout(REFRESH_AFTER_LIMIT, refresh).await;
    }
}

/// The model in use, which decides what limits apply: some cover only a group of models.
fn session_model(session: &SessionRecord, payload: &Value) -> Option<String> {
    let running = str_field(payload, &["model"]);
    if !running.is_empty() {
        return Some(running.to_string());
    }
    session.launch_options.as_ref()?.model.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(kind: &str, content: Value) -> String {
        json!({ "type": kind, "message": { "content": content } }).to_string()
    }

    #[test]
    fn only_the_plan_limit_counts_as_running_out() {
        let failure = |error: &str, message: &str| {
            json!({ "error": error, "last_assistant_message": message })
        };
        let limit = "You've hit your 5-hour limit · resets 6:20pm (America/Santiago)";
        assert!(is_usage_limit(&failure("rate_limit", limit), None));
        assert!(!is_usage_limit(&failure("server_error", limit), None));
        // Too many requests at once: the account still has usage left.
        let burst = failure("rate_limit", "API Error: Request rejected (429)");
        let used = |used: f64| AccountUse { used, window: "5h", resets_at: None };
        assert!(!is_usage_limit(&burst, None));
        assert!(!is_usage_limit(&burst, Some(&used(40.0))));
        assert!(is_usage_limit(&burst, Some(&used(99.0))));
    }

    #[test]
    fn windows_are_told_apart_by_their_reset() {
        let at = |s: i64| DateTime::from_timestamp(1_800_000_000 + s, 0);
        assert!(same_window(at(0), at(60)));
        assert!(!same_window(at(0), at(5 * 3600)));
        assert!(same_window(None, None));
        assert!(!same_window(at(0), None));
    }

    #[test]
    fn the_automatic_handoff_has_the_request_the_last_messages_and_git() {
        let side = json!({ "type": "assistant", "isSidechain": true,
            "message": { "content": "de un subagente" } });
        let limit = json!({ "type": "assistant", "isApiErrorMessage": true,
            "message": { "content": [{ "type": "text", "text": "You've hit your 5-hour limit" }] } });
        let mut lines = vec![
            line("user", json!("arregla el login\ny los tests")),
            line("assistant", json!([{ "type": "text", "text": "lo miro" }, { "type": "tool_use" }])),
            line("user", json!([{ "type": "tool_result", "content": "salida enorme" }])),
            line("user", json!("<task-notification>listo</task-notification>")),
            side.to_string(),
        ];
        for i in 0..RECENT_MESSAGES {
            lines.push(line("assistant", json!([{ "type": "text", "text": format!("paso {i}.") }])));
        }
        lines.push(limit.to_string());
        lines.push("{\"cut".to_string());
        let all = lines.join("\n");
        let text = automatic_handoff(&all, &all, "C:\\t.jsonl", "## main\n M a.rs");
        assert!(text.contains("> arregla el login\n> y los tests"));
        assert!(text.contains("paso 0.") && text.contains("paso 11."));
        assert!(text.contains(" M a.rs") && text.contains("C:\\t.jsonl"));
        for noise in ["lo miro", "salida enorme", "task-notification", "subagente", "hit your"] {
            assert!(!text.contains(noise), "{noise}");
        }
        // Without a transcript there is still something to start from.
        assert!(automatic_handoff("", "", "", "").contains("check the files"));
    }

    #[test]
    fn long_messages_are_cut_by_characters() {
        assert_eq!(quote("ñandú", 3), "> ñan […]");
        assert_eq!(quote("uno\ndos", 100), "> uno\n> dos");
    }

    #[test]
    fn both_ends_of_a_transcript_are_read() {
        let path = std::env::temp_dir().join(format!("velox-ends-{}.jsonl", Uuid::new_v4()));
        let middle = "x".repeat(3 * TRANSCRIPT_END_BYTES as usize);
        std::fs::write(&path, format!("primero\n{middle}\núltimo")).unwrap();
        let (head, tail) = read_ends(&path).unwrap();
        assert!(head.starts_with("primero") && !head.contains("último"));
        assert!(tail.ends_with("último") && !tail.contains("primero"));
        std::fs::write(&path, "corto").unwrap();
        assert_eq!(read_ends(&path), Some(("corto".to_string(), "corto".to_string())));
        let _ = std::fs::remove_file(&path);
        assert_eq!(read_ends(Path::new("C:\\no.db")), None);
    }
}
