//! Background pull request watcher: one tracker per open PR, independent of the Changes panel.
//!
//! Shares the `gh` hourly request budget with `progress::ci`, slows down once checks settle,
//! persists automatic attempt counts across restarts, delivers failed check logs (never review
//! comments) to the owning non-shell session when idle, and notifies once when ready or exhausted.
//! Never runs `git push` or `git merge`.

pub mod logic;

use crate::domain::agent::AgentKind;
use crate::domain::config::velox_config_dir;
use crate::domain::session::{SessionRecord, SessionStatus};
use crate::git::github::{self, GhState, PrStatus};
use crate::git::ops;
use crate::progress::ci;
use crate::session::detector::{detect_screen_activity, AgentActivity};
use crate::session::manager::SessionManager;
use crate::team::hub::TeamHub;
use logic::{
    decide_action, format_auto_fix_prompt, is_pr_ready, owns_branch, pick_owner_session, poll_interval,
    pr_watch_key, record_sent, should_stop_watching, AutoAction, PersistedPrWatch,
    MAX_AUTO_ATTEMPTS,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Event emitted to the frontend whenever a watched PR's visible state changes.
pub const EVT_PR_WATCH_UPDATED: &str = "pr-watch-updated";
/// Event asking the frontend to show a notification: the interface language is only known there.
pub const EVT_PR_WATCH_NOTICE: &str = "pr-watch-notice";
/// File inside `%APPDATA%/velox/` persisting attempt counters across restarts.
const STATE_FILE: &str = "pr-watch.json";
/// How often the scheduler checks for due PRs or newly opened sessions.
const LOOP_TICK_SECS: u64 = 15;
/// Wait before probing a repo/branch that previously had no open PR.
const DISCOVERY_INTERVAL_SECS: u64 = 180;
const SCREEN_BYTES: usize = 256 * 1024;

/// Payload of [`EVT_PR_WATCH_NOTICE`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PrWatchNotice {
    kind: PrWatchNoticeKind,
    number: u64,
    attempts: u32,
    session_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum PrWatchNoticeKind {
    Ready,
    Exhausted,
}

static NEXT_TMP_ID: AtomicU64 = AtomicU64::new(1);

/// Snapshot sent to `PrStatusRow` over IPC (`pr_watch_list`, `pr_watch_refresh`, event).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrWatchEntry {
    pub key: String,
    pub cwd: String,
    pub repo_root: String,
    pub branch: String,
    pub owner_session_id: Option<String>,
    pub status: PrStatus,
    pub attempts: u32,
    pub max_attempts: u32,
    pub ready: bool,
    pub exhausted: bool,
    pub waiting_for_idle: bool,
}

#[derive(Debug, Clone)]
struct WatchedTarget {
    cwd: String,
    repo_root: String,
    branch: String,
    status: PrStatus,
    watched_since: Instant,
    next_poll_at: Instant,
    consecutive_errors: u32,
    waiting_for_idle: bool,
    owner_session_id: Option<String>,
}

#[derive(Default)]
struct WatchState {
    targets: HashMap<String, WatchedTarget>,
    /// Cooldown for folders/branches that recently had no open PR.
    no_pr_cooldown: HashMap<String, Instant>,
    persisted: HashMap<String, PersistedPrWatch>,
    last_emitted: Vec<PrWatchEntry>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn state_path() -> PathBuf {
    velox_config_dir().join(STATE_FILE)
}

fn load_persisted(path: &Path) -> HashMap<String, PersistedPrWatch> {
    match std::fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => HashMap::new(),
    }
}

fn save_persisted(path: &Path, data: &HashMap<String, PersistedPrWatch>) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(json) = serde_json::to_string_pretty(data) else {
        return;
    };
    let seq = NEXT_TMP_ID.fetch_add(1, Ordering::Relaxed);
    let tmp = PathBuf::from(format!(
        "{}.{}.{seq}.tmp",
        path.display(),
        std::process::id()
    ));
    let res = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(json.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

/// Manages one background watcher entry per open PR.
pub struct PrWatchService {
    sessions: Arc<SessionManager>,
    team: Arc<TeamHub>,
    state: Mutex<WatchState>,
    /// One status at a time: the panel and the loop could otherwise both send the same failure.
    applying: tokio::sync::Mutex<()>,
    stop: AtomicBool,
    app_handle: Mutex<Option<AppHandle>>,
}

impl PrWatchService {
    pub fn new(sessions: Arc<SessionManager>, team: Arc<TeamHub>) -> Arc<Self> {
        let persisted = load_persisted(&state_path());
        Arc::new(Self {
            sessions,
            team,
            state: Mutex::new(WatchState {
                persisted,
                ..WatchState::default()
            }),
            applying: tokio::sync::Mutex::new(()),
            stop: AtomicBool::new(false),
            app_handle: Mutex::new(None),
        })
    }

    pub fn start(self: &Arc<Self>, app: AppHandle) {
        *lock(&self.app_handle) = Some(app);
        let svc = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            // First check after one full tick: a notice sent before the window loads would be lost.
            let tick = Duration::from_secs(LOOP_TICK_SECS);
            let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + tick, tick);
            loop {
                ticker.tick().await;
                if svc.stop.load(Ordering::Relaxed) {
                    break;
                }
                svc.tick().await;
            }
        });
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }

    /// Returns the latest cached watcher entries for the UI.
    pub fn list(&self) -> Vec<PrWatchEntry> {
        let guard = lock(&self.state);
        build_entries(&guard)
    }

    /// Forces an immediate refresh for `path` (called by the manual refresh button in `PrStatusRow`).
    pub async fn refresh_path(self: &Arc<Self>, path: &str) -> Option<PrWatchEntry> {
        let path_owned = path.trim().to_string();
        if path_owned.is_empty() {
            return None;
        }
        let info = tokio::task::spawn_blocking({
            let p = path_owned.clone();
            move || ops::repo_info(Path::new(&p))
        })
        .await
        .ok()?;
        if !info.is_repo {
            return None;
        }

        let status = tokio::task::spawn_blocking({
            let p = path_owned.clone();
            move || github::pr_status(Path::new(&p))
        })
        .await
        .ok()?;

        let entry = self
            .apply_status(&path_owned, &info.repo_root, &info.current_branch, status)
            .await;
        self.emit_if_changed();
        entry
    }

    /// What the agent is doing according to its screen. The stored status is guessed from pieces of
    /// output, and says `Idle` or `Running` at the wrong times.
    fn live_status(&self, session: &SessionRecord) -> SessionStatus {
        if !matches!(
            session.status,
            SessionStatus::Running | SessionStatus::Idle | SessionStatus::Blocked
        ) {
            return session.status;
        }
        if self.team.is_relaying(&session.id) {
            return SessionStatus::Running;
        }
        let kind = session.active_agent.unwrap_or(session.agent_kind);
        let (raw, _) = self.sessions.get_scrollback_tail_with_pos(&session.id, SCREEN_BYTES);
        let (cols, rows) = self.sessions.pty_size(&session.id).unwrap_or((120, 30));
        match detect_screen_activity(kind, &raw, cols, rows) {
            Some(AgentActivity::Idle) => SessionStatus::Idle,
            Some(AgentActivity::Blocked) => SessionStatus::Blocked,
            _ => SessionStatus::Running,
        }
    }

    async fn tick(self: &Arc<Self>) {
        let now = Instant::now();
        let sessions = self.sessions.list_sessions();

        // Collect unique repo/branch targets to poll or discover.
        let mut to_poll: Vec<(String, String, String)> = Vec::new();
        {
            let guard = lock(&self.state);
            for target in guard.targets.values() {
                if now >= target.next_poll_at {
                    to_poll.push((
                        target.cwd.clone(),
                        target.repo_root.clone(),
                        target.branch.clone(),
                    ));
                }
            }
        }

        // Discover PRs for sessions that have not been probed recently.
        let mut candidate_cwds: Vec<String> = Vec::new();
        for s in &sessions {
            if s.active_agent.unwrap_or(s.agent_kind) == AgentKind::Shell {
                continue;
            }
            let cwd = s.cwd.trim();
            if cwd.is_empty() {
                continue;
            }
            let key = cwd.to_ascii_lowercase();
            let already_tracked = {
                let guard = lock(&self.state);
                guard.targets.values().any(|t| t.cwd.eq_ignore_ascii_case(cwd))
                    || guard
                        .no_pr_cooldown
                        .get(&key)
                        .is_some_and(|until| now < *until)
            };
            if !already_tracked && !candidate_cwds.iter().any(|c| c.eq_ignore_ascii_case(cwd)) {
                candidate_cwds.push(cwd.to_string());
            }
        }

        for cwd in candidate_cwds {
            if self.stop.load(Ordering::Relaxed) {
                return;
            }
            let info = tokio::task::spawn_blocking({
                let p = cwd.clone();
                move || ops::repo_info(Path::new(&p))
            })
            .await
            .ok();
            let Some(info) = info.filter(|i| i.is_repo) else {
                lock(&self.state)
                    .no_pr_cooldown
                    .insert(cwd.to_ascii_lowercase(), Instant::now() + Duration::from_secs(DISCOVERY_INTERVAL_SECS));
                continue;
            };
            // Avoid polling the same PR twice when two sessions share a branch/repo.
            let already_tracked_branch = {
                let guard = lock(&self.state);
                guard.targets.values().any(|t| {
                    t.repo_root.eq_ignore_ascii_case(&info.repo_root)
                        && t.branch == info.current_branch
                })
            };
            let already_polling = already_tracked_branch
                || to_poll.iter().any(|(_, r, b)| {
                    r.eq_ignore_ascii_case(&info.repo_root) && b == &info.current_branch
                });
            if already_polling {
                lock(&self.state).no_pr_cooldown.insert(
                    cwd.to_ascii_lowercase(),
                    Instant::now() + Duration::from_secs(DISCOVERY_INTERVAL_SECS),
                );
                continue;
            }
            let status = tokio::task::spawn_blocking({
                let p = cwd.clone();
                move || github::pr_status(Path::new(&p))
            })
            .await
            .ok();
            if let Some(status) = status {
                self.apply_status(&cwd, &info.repo_root, &info.current_branch, status)
                    .await;
            }
        }

        for (cwd, _, _) in to_poll {
            if self.stop.load(Ordering::Relaxed) {
                return;
            }
            // The folder may be on another branch by now.
            let read = tokio::task::spawn_blocking({
                let p = cwd.clone();
                move || (ops::repo_info(Path::new(&p)), github::pr_status(Path::new(&p)))
            })
            .await
            .ok();
            if let Some((info, status)) = read {
                self.apply_status(&cwd, &info.repo_root, &info.current_branch, status)
                    .await;
            }
        }

        self.emit_if_changed();
    }

    async fn apply_status(
        self: &Arc<Self>,
        cwd: &str,
        repo_root: &str,
        branch: &str,
        status: PrStatus,
    ) -> Option<PrWatchEntry> {
        let _one_at_a_time = self.applying.lock().await;
        let now = Instant::now();
        let cwd_lower = cwd.to_ascii_lowercase();

        if should_stop_watching(status.state) {
            let mut guard = lock(&self.state);
            guard
                .targets
                .retain(|_, t| !t.cwd.eq_ignore_ascii_case(cwd));
            guard.no_pr_cooldown.insert(
                cwd_lower,
                now + Duration::from_secs(DISCOVERY_INTERVAL_SECS),
            );
            return None;
        }

        // A failed read has no PR in it: it counts for the one this folder had, so that one waits.
        let known = lock(&self.state)
            .targets
            .iter()
            .find(|(_, t)| t.cwd.eq_ignore_ascii_case(cwd))
            .map(|(key, _)| key.clone())
            .filter(|_| status.state != GhState::Ok);
        let key = known.unwrap_or_else(|| pr_watch_key(&status, cwd));
        let mut sessions = self.sessions.list_sessions();
        if status.failed > 0 {
            for s in sessions.iter_mut().filter(|s| owns_branch(s, repo_root, branch, cwd)) {
                s.status = self.live_status(s);
            }
        }
        let owner = pick_owner_session(&sessions, repo_root, branch, cwd).cloned();
        let owner_status = owner.as_ref().map(|s| s.status);
        let owner_is_shell = owner
            .as_ref()
            .is_some_and(|s| s.active_agent.unwrap_or(s.agent_kind) == AgentKind::Shell);
        let owner_id = owner.as_ref().map(|s| s.id.clone());

        let config = self.sessions.get_config();
        let auto_enabled = config.pr_watch.enabled;
        let notifications_enabled = config.notifications;
        let gh_last_hour = ci::gh_requests_last_hour();

        let (action, watched_secs) = {
            let mut guard = lock(&self.state);
            guard.no_pr_cooldown.remove(&cwd_lower);
            // One PR per folder: the one of the branch it had before is no longer polled from here.
            guard
                .targets
                .retain(|k, t| *k == key || !t.cwd.eq_ignore_ascii_case(cwd));

            let prev_errors = guard
                .targets
                .get(&key)
                .map(|t| t.consecutive_errors)
                .unwrap_or(0);
            let consecutive_errors = if status.state == GhState::Error {
                prev_errors.saturating_add(1)
            } else {
                0
            };

            let watched_since = guard
                .targets
                .get(&key)
                .map(|t| t.watched_since)
                .unwrap_or(now);
            let watched_secs = now.saturating_duration_since(watched_since).as_secs();
            let next_poll_at =
                now + poll_interval(&status, watched_secs, consecutive_errors, gh_last_hour);

            let persisted_snapshot = guard.persisted.get(&key).cloned().unwrap_or_default();
            let action = decide_action(
                auto_enabled,
                &status,
                watched_secs,
                owner_status,
                owner_is_shell,
                &persisted_snapshot,
            );
            let waiting_for_idle = matches!(action, AutoAction::WaitForIdle | AutoAction::WakeOwner);

            guard.targets.insert(
                key.clone(),
                WatchedTarget {
                    cwd: cwd.to_string(),
                    repo_root: repo_root.to_string(),
                    branch: branch.to_string(),
                    status: status.clone(),
                    watched_since,
                    next_poll_at,
                    consecutive_errors,
                    waiting_for_idle,
                    owner_session_id: owner_id.clone(),
                },
            );
            (action, watched_secs)
        };

        match action {
            AutoAction::None | AutoAction::WaitForIdle => {}
            AutoAction::WakeOwner => {
                if let Some(id) = owner_id.clone() {
                    let mgr = Arc::clone(&self.sessions);
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = mgr.wake_session_headless(&id, 120, 40);
                    })
                    .await;
                }
            }
            AutoAction::SendFailedChecks(checks) => {
                if let Some(owner_rec) = owner.as_ref() {
                    if self.sessions.is_pty_alive(&owner_rec.id) {
                        let checks_for_record = checks.clone();
                        let cwd_for_logs = cwd.to_string();
                        let logs = tokio::task::spawn_blocking(move || {
                            github::failed_check_logs(Path::new(&cwd_for_logs), &checks)
                        })
                        .await
                        .unwrap_or_default();
                        let prompt =
                            github::sanitize_external(&format_auto_fix_prompt(&status, &logs));
                        let kind = owner_rec.active_agent.unwrap_or(owner_rec.agent_kind);
                        // The logs took a while: the user may have asked for something meanwhile.
                        let still_idle = self
                            .sessions
                            .list_sessions()
                            .iter()
                            .find(|s| s.id == owner_rec.id)
                            .is_some_and(|s| self.live_status(s) == SessionStatus::Idle);
                        if still_idle
                            && !self.sessions.user_is_typing(&owner_rec.id)
                            && self
                                .team
                                .write_prompt_to_pty(&owner_rec.id, kind, &prompt)
                                .await
                                .is_ok()
                        {
                            let to_save = {
                                let mut guard = lock(&self.state);
                                let entry = guard.persisted.entry(key.clone()).or_default();
                                record_sent(entry, &status.head_sha, &checks_for_record);
                                guard.persisted.clone()
                            };
                            let path = state_path();
                            let _ = tokio::task::spawn_blocking(move || save_persisted(&path, &to_save)).await;
                        }
                    }
                }
            }
            AutoAction::NotifyExhausted => {
                let to_save = {
                    let mut guard = lock(&self.state);
                    let entry = guard.persisted.entry(key.clone()).or_default();
                    entry.notified_exhausted_sha = Some(status.head_sha.trim().to_string());
                    guard.persisted.clone()
                };
                let path = state_path();
                let _ = tokio::task::spawn_blocking(move || save_persisted(&path, &to_save)).await;
                if notifications_enabled {
                    self.emit_notice(PrWatchNoticeKind::Exhausted, status.number, owner_id.clone());
                }
            }
            AutoAction::NotifyReady => {
                let to_save = {
                    let mut guard = lock(&self.state);
                    let entry = guard.persisted.entry(key.clone()).or_default();
                    entry.notified_ready_sha = Some(status.head_sha.trim().to_string());
                    guard.persisted.clone()
                };
                let path = state_path();
                let _ = tokio::task::spawn_blocking(move || save_persisted(&path, &to_save)).await;
                if notifications_enabled {
                    self.emit_notice(PrWatchNoticeKind::Ready, status.number, owner_id.clone());
                }
            }
        }

        let guard = lock(&self.state);
        let target = guard.targets.get(&key)?;
        let persisted = guard.persisted.get(&key);
        let attempts = persisted.map(|p| p.attempts).unwrap_or(0);
        Some(PrWatchEntry {
            key,
            cwd: target.cwd.clone(),
            repo_root: target.repo_root.clone(),
            branch: target.branch.clone(),
            owner_session_id: target.owner_session_id.clone(),
            ready: is_pr_ready(&target.status, watched_secs),
            exhausted: target.status.failed > 0 && attempts >= MAX_AUTO_ATTEMPTS,
            attempts,
            max_attempts: MAX_AUTO_ATTEMPTS,
            waiting_for_idle: target.waiting_for_idle,
            status: target.status.clone(),
        })
    }

    fn emit_notice(&self, kind: PrWatchNoticeKind, number: u64, session_id: Option<String>) {
        if let Some(app) = lock(&self.app_handle).clone() {
            let notice = PrWatchNotice {
                kind,
                number,
                attempts: MAX_AUTO_ATTEMPTS,
                session_id,
            };
            let _ = app.emit(EVT_PR_WATCH_NOTICE, &notice);
        }
    }

    fn emit_if_changed(&self) {
        let entries = {
            let mut guard = lock(&self.state);
            let next = build_entries(&guard);
            if guard.last_emitted == next {
                return;
            }
            guard.last_emitted = next.clone();
            next
        };
        if let Some(app) = lock(&self.app_handle).clone() {
            let _ = app.emit(EVT_PR_WATCH_UPDATED, &entries);
        }
    }
}

fn build_entries(guard: &WatchState) -> Vec<PrWatchEntry> {
    let now = Instant::now();
    let mut entries: Vec<PrWatchEntry> = guard
        .targets
        .iter()
        .map(|(key, target)| {
            let attempts = guard.persisted.get(key).map(|p| p.attempts).unwrap_or(0);
            let watched_secs = now.saturating_duration_since(target.watched_since).as_secs();
            PrWatchEntry {
                key: key.clone(),
                cwd: target.cwd.clone(),
                repo_root: target.repo_root.clone(),
                branch: target.branch.clone(),
                owner_session_id: target.owner_session_id.clone(),
                ready: is_pr_ready(&target.status, watched_secs),
                exhausted: target.status.failed > 0 && attempts >= MAX_AUTO_ATTEMPTS,
                attempts,
                max_attempts: MAX_AUTO_ATTEMPTS,
                waiting_for_idle: target.waiting_for_idle,
                status: target.status.clone(),
            }
        })
        .collect();
    entries.sort_by(|a, b| a.key.cmp(&b.key));
    entries
}
