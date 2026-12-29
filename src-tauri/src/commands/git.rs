//! Tauri IPC commands for git worktrees, Changes panel, review delivery, and Phase 2 merge/PR.
//! Owned by Lane I.

use crate::domain::agent::AgentKind;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::{NewSessionExtras, SessionRecord, SessionStatus};
use crate::git::github::{self, FailedCheckLog, IssueDetail, IssueList, PrCheck, PrStatus};
use crate::git::ops;
use crate::git::{
    GitChangesSnapshot, GitCommitResult, GitFileDiff, GitMergeResult, GitPrInfo, GitPrResult,
    GitRepoInfo, RemoveWorktreeMode, RemoveWorktreeResult, WorktreeRemovalPreview,
};
use crate::team::api::SpawnRequestTicket;
use crate::team::delivery::{build_task_input, CHUNK_DELAY_MS};
use crate::AppState;
use std::path::Path;
use std::time::Duration;
use tauri::{AppHandle, State};

#[tauri::command(async)]
pub fn git_repo_info(path: String) -> GitRepoInfo {
    ops::repo_info(Path::new(&path))
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn create_worktree_session(
    app: AppHandle,
    state: State<'_, AppState>,
    preset_id: String,
    repo_path: String,
    branch_name: String,
    base_branch: String,
    title: Option<String>,
    cols: u16,
    rows: u16,
) -> VeloxResult<SessionRecord> {
    let worktree_root = state.sessions.get_config().git.worktree_root;
    let worktree = ops::create_worktree(
        Path::new(&repo_path),
        &worktree_root,
        &branch_name,
        &base_branch,
        title.as_deref(),
    )?;

    let session_title = title.filter(|t| !t.trim().is_empty()).or_else(|| {
        let trimmed = branch_name
            .trim()
            .strip_prefix("velox/")
            .unwrap_or(branch_name.trim());
        (!trimmed.is_empty()).then(|| trimmed.to_string())
    });

    match state.sessions.create_session_with_worktree(
        &app,
        &preset_id,
        Some(worktree.path.clone()),
        session_title,
        cols,
        rows,
        Some(worktree.clone()),
        NewSessionExtras::default(),
    ) {
        Ok(record) => {
            state.team.sync_local_sessions_now();
            Ok(record)
        }
        Err(err) => {
            // Roll back the brand-new worktree if session creation failed before spawning.
            let _ = ops::remove_worktree(&worktree, RemoveWorktreeMode::Delete, true, true);
            Err(err)
        }
    }
}

#[tauri::command(async)]
pub fn git_changes(path: String) -> VeloxResult<GitChangesSnapshot> {
    ops::list_changes(Path::new(&path))
}

#[tauri::command(async)]
pub fn git_file_diff(path: String, file: String) -> VeloxResult<GitFileDiff> {
    ops::file_diff(Path::new(&path), &file)
}

#[tauri::command(async)]
pub fn git_commit(
    path: String,
    message: String,
    files: Option<Vec<String>>,
) -> VeloxResult<GitCommitResult> {
    ops::commit_changes(Path::new(&path), &message, files.as_deref())
}

#[tauri::command(async)]
pub fn git_worktree_removal_preview(
    state: State<'_, AppState>,
    session_id: String,
) -> VeloxResult<WorktreeRemovalPreview> {
    let session = state
        .sessions
        .get_session(&session_id)
        .ok_or_else(|| VeloxError::SessionNotFound(session_id.clone()))?;
    let worktree = session.worktree.ok_or_else(|| {
        VeloxError::InvalidInput("Session does not have an attached worktree".to_string())
    })?;
    ops::worktree_removal_preview(&worktree)
}

#[tauri::command(async)]
pub fn remove_session_worktree(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    mode: RemoveWorktreeMode,
    discard_uncommitted: Option<bool>,
    delete_unmerged_branch: Option<bool>,
) -> VeloxResult<RemoveWorktreeResult> {
    let discard_uncommitted = discard_uncommitted.unwrap_or(false);
    let delete_unmerged_branch = delete_unmerged_branch.unwrap_or(false);
    let session = state
        .sessions
        .get_session(&session_id)
        .ok_or_else(|| VeloxError::SessionNotFound(session_id.clone()))?;

    let Some(worktree) = session.worktree.clone() else {
        state.sessions.close_session(&app, &session_id)?;
        state.team.sync_local_sessions_now();
        return Ok(RemoveWorktreeResult {
            removed_worktree: false,
            deleted_branch: false,
            branch_delete_note: None,
        });
    };

    if mode == RemoveWorktreeMode::Keep {
        // First, so that a failure here does not leave the folder to the automatic cleanup.
        crate::git::cleanup::mark_kept(std::path::Path::new(&worktree.path))?;
        state.sessions.close_session(&app, &session_id)?;
        state.team.sync_local_sessions_now();
        return Ok(RemoveWorktreeResult {
            removed_worktree: false,
            deleted_branch: false,
            branch_delete_note: None,
        });
    }

    // Validate BEFORE closing the session so the user never loses their running tab on a rejected delete.
    // Propagates status errors instead of assuming 0 dirty files.
    let preview = ops::worktree_removal_preview(&worktree)?;
    if preview.dirty_files > 0 && !discard_uncommitted {
        return Err(VeloxError::Git(format!(
            "Worktree has {} uncommitted change(s). Confirm discarding uncommitted changes to remove it.",
            preview.dirty_files
        )));
    }

    // Stop the PTY first so it releases its CWD handle on Windows. The tab goes away only once the
    // folder is deleted: if that fails, it stays asleep and the user can try again.
    state.sessions.sleep_session(&app, &session_id)?;
    let removed = ops::remove_worktree(
        &worktree,
        RemoveWorktreeMode::Delete,
        discard_uncommitted,
        delete_unmerged_branch,
    );
    if removed.is_ok() {
        state.sessions.close_session(&app, &session_id)?;
    }
    state.team.sync_local_sessions_now();
    removed
}

/// Sends a code review summary to a live session using the exact same bracketed-paste +
/// sanitization delivery pipeline as Velox team tasks (`team::delivery::build_task_input`).
#[tauri::command]
pub async fn send_review_to_session(
    state: State<'_, AppState>,
    session_id: String,
    text: String,
) -> VeloxResult<()> {
    let session = state
        .sessions
        .get_session(&session_id)
        .ok_or_else(|| VeloxError::SessionNotFound(session_id.clone()))?;

    if matches!(session.status, SessionStatus::Sleeping | SessionStatus::Exited)
        || !state.sessions.is_pty_alive(&session_id)
    {
        return Err(VeloxError::InvalidInput(
            "Session is not running. Wake the session before sending review comments.".to_string(),
        ));
    }

    let kind = session.active_agent.unwrap_or(session.agent_kind);
    let chunks = build_task_input(kind, &text);
    if chunks.is_empty() {
        return Err(VeloxError::InvalidInput(
            "Review text is empty".to_string(),
        ));
    }

    for (idx, chunk) in chunks.iter().enumerate() {
        if idx > 0 {
            tokio::time::sleep(Duration::from_millis(CHUNK_DELAY_MS)).await;
        }
        state.sessions.write_pty_bytes(&session_id, chunk)?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn git_merge_into_base(
    repo_root: String,
    branch: String,
    base_branch: String,
) -> VeloxResult<GitMergeResult> {
    ops::merge_into_base(Path::new(&repo_root), &branch, &base_branch)
}

#[tauri::command(async)]
pub fn git_pr_info(path: String) -> GitPrInfo {
    ops::pr_info(Path::new(&path))
}

#[tauri::command(async)]
pub fn git_create_pr(
    path: String,
    base_branch: Option<String>,
    title: Option<String>,
    body: Option<String>,
) -> VeloxResult<GitPrResult> {
    ops::create_pr(
        Path::new(&path),
        base_branch.as_deref(),
        title.as_deref(),
        body.as_deref(),
    )
}

#[tauri::command(async)]
pub fn git_pr_status(path: String) -> PrStatus {
    github::pr_status(Path::new(&path))
}

#[tauri::command]
pub fn pr_watch_list(state: State<'_, AppState>) -> Vec<crate::pr_watch::PrWatchEntry> {
    state.pr_watch.list()
}

#[tauri::command]
pub async fn pr_watch_refresh(
    state: State<'_, AppState>,
    path: String,
) -> VeloxResult<Option<crate::pr_watch::PrWatchEntry>> {
    Ok(state.pr_watch.refresh_path(&path).await)
}

#[tauri::command(async)]
pub fn git_pr_failed_logs(path: String, checks: Vec<PrCheck>) -> Vec<FailedCheckLog> {
    github::failed_check_logs(Path::new(&path), &checks)
}

#[tauri::command(async)]
pub fn gh_issue_list(path: String, assigned_to_me: bool) -> IssueList {
    github::issue_list(Path::new(&path), assigned_to_me)
}

#[tauri::command(async)]
pub fn gh_issue_detail(path: String, number: u64) -> VeloxResult<IssueDetail> {
    github::issue_detail(Path::new(&path), number)
}

/// Text quoting other people must only reach an agent: a shell would execute it.
fn ensure_agent(kind: AgentKind) -> VeloxResult<()> {
    if kind == AgentKind::Shell {
        return Err(VeloxError::InvalidInput(
            "This session is a plain shell. Send GitHub text to an agent session.".to_string(),
        ));
    }
    Ok(())
}

/// [`send_review_to_session`] for prompts that quote GitHub content.
#[tauri::command]
pub async fn send_external_prompt_to_session(
    state: State<'_, AppState>,
    session_id: String,
    text: String,
) -> VeloxResult<()> {
    let session = state
        .sessions
        .get_session(&session_id)
        .ok_or_else(|| VeloxError::SessionNotFound(session_id.clone()))?;
    ensure_agent(session.active_agent.unwrap_or(session.agent_kind))?;
    send_review_to_session(state, session_id, github::sanitize_external(&text)).await
}

/// Types `text` into a just-created agent session once its prompt is ready.
#[tauri::command]
pub async fn queue_first_prompt(
    state: State<'_, AppState>,
    session_id: String,
    text: String,
    source: String,
) -> VeloxResult<()> {
    let session = state
        .sessions
        .get_session(&session_id)
        .ok_or_else(|| VeloxError::SessionNotFound(session_id.clone()))?;
    ensure_agent(session.agent_kind)?;
    let text = github::sanitize_external(&text);
    if text.trim().is_empty() {
        return Err(VeloxError::InvalidInput("Prompt is empty".to_string()));
    }
    state.team.queue_initial_prompt(&session, &source, text);
    Ok(())
}

#[tauri::command(async)]
pub fn list_spawn_requests(state: State<'_, AppState>) -> Vec<SpawnRequestTicket> {
    state.team.list_spawn_requests()
}

#[tauri::command]
pub async fn respond_spawn_request(
    state: State<'_, AppState>,
    request_id: String,
    accept: bool,
) -> VeloxResult<SpawnRequestTicket> {
    state.team.respond_spawn_request(&request_id, accept).await
}

#[tauri::command]
pub async fn respond_spawn_requests_batch(
    state: State<'_, AppState>,
    request_ids: Vec<String>,
    accept: bool,
) -> VeloxResult<Vec<SpawnRequestTicket>> {
    let mut results = Vec::with_capacity(request_ids.len());
    for id in request_ids {
        match state.team.respond_spawn_request(&id, accept).await {
            Ok(ticket) => results.push(ticket),
            Err(err) => {
                // If earlier items succeeded, still return the error clearly for the failing item.
                return Err(err);
            }
        }
    }
    Ok(results)
}
