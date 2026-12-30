//! Deletes on its own the workers whose work is already in the repository's default branch, and the
//! worktree folders that were left without a session. Every condition has to hold; any doubt keeps
//! the folder. Which git state counts as safe is decided in `git::cleanup`.

use super::orchestration::is_inside;
use super::*;
use crate::git::cleanup as git_cleanup;
use crate::session::detector::detect_screen_activity;
use std::time::SystemTime;

/// Lets the sessions that were awake at the last close come back first.
const FIRST_CLEANUP_DELAY: Duration = Duration::from_secs(3 * 60);
const CLEANUP_INTERVAL: Duration = Duration::from_secs(10 * 60);
const WORKER_IDLE_TIME: Duration = Duration::from_secs(10 * 60);
const ORPHAN_MIN_AGE: Duration = Duration::from_secs(24 * 60 * 60);
/// Branches with names given by Velox. The others may be someone's own.
const VELOX_BRANCH_PREFIX: &str = "velox/";

impl TeamHub {
    /// Checks now and then, one check at a time and off the async threads.
    pub(super) fn start_cleanup(&self) {
        let hub = self.self_weak.clone();
        spawn_on_runtime(async move {
            tokio::time::sleep(FIRST_CLEANUP_DELAY).await;
            loop {
                let Some(hub) = hub.upgrade() else {
                    return;
                };
                if hub.shutting_down.load(Ordering::SeqCst) {
                    return;
                }
                let _ = tokio::task::spawn_blocking(move || {
                    if hub.delete_integrated_worktrees(SystemTime::now()) {
                        hub.sync_local_sessions_now();
                    }
                })
                .await;
                tokio::time::sleep(CLEANUP_INTERVAL).await;
            }
        });
    }

    /// Runs one check. `true` when something was deleted.
    pub(super) fn delete_integrated_worktrees(&self, now: SystemTime) -> bool {
        let root = git_slug::resolve_worktree_root(&self.sessions.git_worktree_root());
        if !root.is_dir() {
            return false;
        }
        let mut deleted = false;
        let mut report = |what: &str, result: Result<String, String>| match result {
            Ok(done) => {
                deleted = true;
                tracing::info!("Automatic cleanup: {done}");
            }
            Err(reason) => tracing::debug!(what, %reason, "Automatic cleanup kept a worktree"),
        };
        for session in self.sessions.list_sessions() {
            if self.shutting_down.load(Ordering::SeqCst) {
                return true;
            }
            if session.spawned_by.is_some() && session.worktree.is_some() {
                report(&session.title, self.delete_worker_if_integrated(&session.id, &root));
            }
        }
        if self.sessions.knows_every_session() {
            for folder in git_cleanup::worktree_folders(&root) {
                if self.shutting_down.load(Ordering::SeqCst) {
                    return true;
                }
                let result = self.delete_orphan_if_integrated(&folder, &root, now);
                report(&folder.to_string_lossy(), result);
            }
        }
        deleted
    }

    fn delete_worker_if_integrated(&self, id: &str, root: &Path) -> Result<String, String> {
        let (worker, worktree) = self.finished_worker(id, root)?;
        // An earlier removal, checked back then, that a file in use cut short.
        if git_ops::is_removal_leftover(Path::new(&worktree.path)) {
            return self.remove_worker_blocking(&worker, false).map_err(|err| err.to_string());
        }
        check_worker_worktree(&worktree)?;
        git_cleanup::restore_disposable_files(Path::new(&worktree.path))?;
        // All of it again right before deleting. The session goes last: it changes fastest.
        check_worker_worktree(&worktree)?;
        let (worker, current) = self.finished_worker(id, root)?;
        if current != worktree {
            return Err("its worktree changed meanwhile".to_string());
        }
        self.remove_worker_blocking(&worker, false).map_err(|err| {
            tracing::warn!(worker = %worker.title, %err, "Automatic cleanup could not delete a worker");
            err.to_string()
        })
    }

    /// The worker with this ID and its worktree, if nothing in the session itself says to keep it.
    fn finished_worker(
        &self,
        id: &str,
        root: &Path,
    ) -> Result<(SessionRecord, WorktreeInfo), String> {
        let all = self.sessions.list_sessions();
        let worker = all.iter().find(|s| s.id == id).ok_or("it was closed")?;
        let (Some(_), Some(worktree)) = (&worker.spawned_by, &worker.worktree) else {
            return Err("it is not a worker with its own worktree".to_string());
        };
        if worker.keep_awake {
            return Err("it is pinned as always awake".to_string());
        }
        if worker.relayed_to.is_some()
            || self.relay_phase(id).is_some_and(|phase| phase != RelayPhase::Failed)
        {
            return Err("it is handing over to a fresh session".to_string());
        }
        if self.has_queued_input(id) {
            return Err("it has messages waiting".to_string());
        }
        let folder = Path::new(&worktree.path);
        if !is_strictly_inside(folder, root) {
            return Err("it is outside Velox's worktree folder".to_string());
        }
        if let Some(other) = all.iter().find(|s| s.id != id && uses_folder(s, folder)) {
            return Err(format!("the session \"{}\" uses the same folder", other.title));
        }
        self.check_idle(worker)?;
        Ok((worker.clone(), worktree.clone()))
    }

    fn has_queued_input(&self, id: &str) -> bool {
        let local = self
            .local_queues
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(id);
        let remote = self
            .remote_input_queues
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .is_some_and(|q| q.worker_running || !q.pending.is_empty());
        let task = self
            .tickets
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|t| t.ticket.session_id == id && t.ticket.state == TaskState::Pending);
        local || remote || task
    }

    /// Fails unless the worker has had nothing to do for a while: neither working nor waiting for
    /// an answer.
    fn check_idle(&self, worker: &SessionRecord) -> Result<(), String> {
        let quiet = match worker.status {
            SessionStatus::Starting => return Err("it is starting".to_string()),
            SessionStatus::Blocked => return Err("it waits for an answer".to_string()),
            SessionStatus::Sleeping | SessionStatus::Exited => {
                chrono::DateTime::parse_from_rfc3339(&worker.last_active_at)
                    .ok()
                    .and_then(|at| Utc::now().signed_duration_since(at).to_std().ok())
            }
            SessionStatus::Running | SessionStatus::Idle => {
                self.check_screen_idle(worker)?;
                self.sessions.quiet_for(&worker.id)
            }
        };
        match quiet {
            Some(quiet) if quiet >= WORKER_IDLE_TIME => Ok(()),
            Some(_) => Err("it was active a moment ago".to_string()),
            None => Err("its last activity is not known".to_string()),
        }
    }

    fn check_screen_idle(&self, worker: &SessionRecord) -> Result<(), String> {
        let kind = effective_kind(worker);
        if kind == AgentKind::Shell {
            return Err("its terminal is a plain shell, which may be running something".to_string());
        }
        let (raw, _) = self
            .sessions
            .get_scrollback_tail_with_pos(&worker.id, ACTIVITY_SCROLLBACK_BYTES);
        let (cols, rows) = self
            .sessions
            .pty_size(&worker.id)
            .unwrap_or((DEFAULT_PTY_COLS, DEFAULT_PTY_ROWS));
        if raw.is_empty()
            || detect_screen_activity(kind, &raw, cols, rows) != Some(AgentActivity::Idle)
        {
            return Err("it is working or waiting for an answer".to_string());
        }
        Ok(())
    }

    fn delete_orphan_if_integrated(
        &self,
        folder: &Path,
        root: &Path,
        now: SystemTime,
    ) -> Result<String, String> {
        if git_ops::is_removal_leftover(folder) {
            if !is_strictly_inside(folder, root) {
                return Err("it is outside Velox's worktree folder".to_string());
            }
            self.check_unowned(folder)?;
            git_ops::delete_worktree_folder(folder).map_err(|err| err.to_string())?;
            return Ok(format!("What was left of {} was deleted.", folder.display()));
        }
        self.check_abandoned(folder, root, now)?;
        let repo = git_cleanup::main_checkout_of(folder)?;
        git_cleanup::check_integrated(&repo, folder, None)?;
        // Restoring files counts as using the folder, so check first that nobody else did.
        self.check_abandoned(folder, root, now)?;
        git_cleanup::restore_disposable_files(folder)?;
        // All of it again right before deleting.
        let branch = git_cleanup::check_integrated(&repo, folder, None)?.branch;
        self.check_unowned(folder)?;

        let worktree = WorktreeInfo {
            repo_root: repo.to_string_lossy().into_owned(),
            path: folder.to_string_lossy().into_owned(),
            // An empty name keeps the branch.
            branch: if branch.starts_with(VELOX_BRANCH_PREFIX) {
                branch.clone()
            } else {
                String::new()
            },
            base_branch: String::new(),
        };
        let removed = git_ops::remove_worktree(&worktree, RemoveWorktreeMode::Delete, false, false)
            .map_err(|err| {
                tracing::warn!(path = %worktree.path, %err, "Automatic cleanup could not delete a folder");
                err.to_string()
            })?;
        let kept = if removed.deleted_branch { "was deleted too" } else { "was kept" };
        Ok(format!(
            "The folder {}, which had no session, was deleted. Branch {branch} {kept}.",
            worktree.path
        ))
    }

    fn check_abandoned(&self, folder: &Path, root: &Path, now: SystemTime) -> Result<(), String> {
        if !is_strictly_inside(folder, root) {
            return Err("it is outside Velox's worktree folder".to_string());
        }
        self.check_unowned(folder)?;
        if git_cleanup::is_marked_kept(folder) {
            return Err("it was marked to be kept".to_string());
        }
        let age = git_cleanup::last_used(folder).and_then(|at| now.duration_since(at).ok());
        if age.is_none_or(|age| age < ORPHAN_MIN_AGE) {
            return Err("it was used in the last day".to_string());
        }
        Ok(())
    }

    fn check_unowned(&self, folder: &Path) -> Result<(), String> {
        let sessions = self.sessions.list_sessions();
        match sessions.iter().find(|s| uses_folder(s, folder)) {
            Some(owner) => Err(format!("the session \"{}\" uses it", owner.title)),
            None => Ok(()),
        }
    }
}

fn check_worker_worktree(worktree: &WorktreeInfo) -> Result<(), String> {
    let state = git_cleanup::check_integrated(
        Path::new(&worktree.repo_root),
        Path::new(&worktree.path),
        Some(&worktree.branch),
    )?;
    if !state.has_own_commits {
        return Err(format!("nothing was committed in {} yet", state.branch));
    }
    Ok(())
}

fn is_strictly_inside(folder: &Path, root: &Path) -> bool {
    git_cleanup::dir_contains(root, folder) && !git_cleanup::same_dir(root, folder)
}

/// Whether the session, live or not, works in `folder` or has its worktree there. Compares the
/// paths as written too, for folders that are gone.
fn uses_folder(session: &SessionRecord, folder: &Path) -> bool {
    let written = folder.to_string_lossy();
    let worktree = session.worktree.as_ref().map(|wt| wt.path.as_str());
    [Some(session.cwd.as_str()), worktree]
        .into_iter()
        .flatten()
        .any(|path| {
            is_inside(path, &written) || git_cleanup::dir_contains(folder, Path::new(path))
        })
}

#[cfg(test)]
#[path = "cleanup_tests.rs"]
mod tests;
