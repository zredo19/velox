//! Git worktree management, diff inspection, commits, and Phase 2 merge/PR helpers.
//! Owned by Lane I.

pub mod cleanup;
pub mod diff;
pub mod github;
pub mod ops;
pub mod runner;
pub mod slug;

use serde::{Deserialize, Serialize};

/// Repository metadata returned by `git_repo_info`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRepoInfo {
    pub is_repo: bool,
    pub repo_root: String,
    pub current_branch: String,
    pub branches: Vec<String>,
    pub dirty_files: usize,
}

/// Short git status code for a changed file in the Changes panel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum GitFileStatus {
    A,
    M,
    D,
    R,
}

/// One changed file compared to HEAD (including untracked files).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileChange {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: GitFileStatus,
    pub additions: u32,
    pub deletions: u32,
    pub untracked: bool,
    pub is_binary: bool,
}

/// Aggregated changes snapshot for a session directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChangesSnapshot {
    pub is_repo: bool,
    pub repo_root: String,
    pub branch: String,
    pub files: Vec<GitFileChange>,
    pub total_additions: u32,
    pub total_deletions: u32,
}

/// Kind of a line inside a unified diff hunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitDiffLineKind {
    Context,
    Add,
    Delete,
    Meta,
}

/// Single line inside a parsed diff hunk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffLine {
    pub kind: GitDiffLineKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub content: String,
}

/// Single hunk inside a parsed unified diff.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffHunk {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<GitDiffLine>,
}

/// Parsed diff for a single file, ready to render without frontend text parsing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileDiff {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub is_binary: bool,
    pub truncated: bool,
    pub additions: u32,
    pub deletions: u32,
    pub hunks: Vec<GitDiffHunk>,
}

/// Outcome of `git_commit`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResult {
    pub commit_hash: String,
    pub summary: String,
    pub stdout: String,
}

/// Disposition for a session's git worktree when closing the session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoveWorktreeMode {
    Keep,
    Delete,
}

/// Preview of potential data loss before removing a session's git worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRemovalPreview {
    pub dirty_files: usize,
    pub unmerged_commits: usize,
    pub branch: String,
    pub base_branch: String,
    pub worktree_exists: bool,
}

/// Outcome of `remove_session_worktree`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveWorktreeResult {
    pub removed_worktree: bool,
    pub deleted_branch: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_delete_note: Option<String>,
}

/// Outcome of `git_merge_into_base` (Phase 2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitMergeResult {
    pub merged: bool,
    pub branch: String,
    pub base_branch: String,
    pub stdout: String,
}

/// GitHub PR readiness check for a repo (Phase 2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPrInfo {
    pub has_gh: bool,
    pub has_github_remote: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_url: Option<String>,
    pub current_branch: String,
}

/// Outcome of `git_create_pr` (Phase 2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPrResult {
    pub url: String,
    pub stdout: String,
}
