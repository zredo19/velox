//! Core git operations for worktrees, diff inspection, commits, merge, and GitHub PRs.

use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::WorktreeInfo;
use crate::git::diff::{count_untracked_file_lines, parse_unified_diff, synthesize_untracked_diff};
use crate::git::runner::{
    normalize_os_path, run_gh, run_git, DEFAULT_GIT_TIMEOUT, LONG_GIT_TIMEOUT,
};
use crate::git::slug::{allocate_unique_worktree_path, resolve_worktree_root};
use crate::git::{
    GitChangesSnapshot, GitCommitResult, GitFileChange, GitFileDiff, GitFileStatus, GitMergeResult,
    GitPrInfo, GitPrResult, RemoveWorktreeMode, RemoveWorktreeResult,
};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

fn toplevel_dir(path: &Path) -> Option<PathBuf> {
    if !path.is_dir() {
        return None;
    }
    let out = run_git(path, ["rev-parse", "--show-toplevel"], true, DEFAULT_GIT_TIMEOUT).ok()?;
    if !out.success {
        return None;
    }
    let raw = normalize_os_path(&out.stdout_lossy());
    if raw.is_empty() {
        None
    } else {
        Some(PathBuf::from(raw))
    }
}

/// Resolves the main checkout root for `path` (if `path` is inside a linked worktree, resolves
/// its parent main repository via `--git-common-dir`; otherwise returns `--show-toplevel`).
fn main_checkout_dir(path: &Path) -> Option<PathBuf> {
    let top = toplevel_dir(path)?;
    if let Ok(out) = run_git(
        &top,
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        true,
        DEFAULT_GIT_TIMEOUT,
    ) {
        if out.success {
            let common = PathBuf::from(normalize_os_path(&out.stdout_lossy()));
            if common.file_name().and_then(|n| n.to_str()) == Some(".git") {
                if let Some(parent) = common.parent() {
                    if parent.is_dir() {
                        return Some(parent.to_path_buf());
                    }
                }
            }
        }
    }
    Some(top)
}

fn has_head_commit(dir: &Path) -> bool {
    run_git(
        dir,
        ["rev-parse", "--verify", "--quiet", "HEAD"],
        true,
        DEFAULT_GIT_TIMEOUT,
    )
    .map(|o| o.success)
    .unwrap_or(false)
}

fn current_branch_name(dir: &Path) -> String {
    if let Ok(out) = run_git(dir, ["branch", "--show-current"], true, DEFAULT_GIT_TIMEOUT) {
        if out.success {
            let name = out.stdout_lossy().trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
    }
    if let Ok(out) = run_git(
        dir,
        ["rev-parse", "--short", "HEAD"],
        true,
        DEFAULT_GIT_TIMEOUT,
    ) {
        if out.success {
            let sha = out.stdout_lossy().trim().to_string();
            if !sha.is_empty() {
                return format!("HEAD ({sha})");
            }
        }
    }
    String::new()
}

fn list_local_branches(dir: &Path, current: &str) -> Vec<String> {
    let mut branches = Vec::new();
    if let Ok(out) = run_git(
        dir,
        ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        true,
        DEFAULT_GIT_TIMEOUT,
    ) {
        if out.success {
            for line in out.stdout_lossy().lines() {
                let b = line.trim();
                if !b.is_empty() {
                    branches.push(b.to_string());
                }
            }
        }
    }
    if branches.is_empty() && !current.is_empty() && !current.starts_with("HEAD (") {
        branches.push(current.to_string());
    }
    // Put current branch first for ergonomic defaults, keep the rest sorted.
    branches.sort();
    if let Some(pos) = branches.iter().position(|b| b == current) {
        let cur = branches.remove(pos);
        branches.insert(0, cur);
    }
    branches
}

#[derive(Debug, Clone)]
struct StatusEntry {
    x: char,
    y: char,
    path: String,
    old_path: Option<String>,
}

/// Parses `git status --porcelain=v1 -z -uall` output safely (supports spaces, UTF-8, renames).
fn parse_porcelain_z(bytes: &[u8]) -> Vec<StatusEntry> {
    let mut entries = Vec::new();
    let parts: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();
    let mut i = 0;
    while i < parts.len() {
        let raw = parts[i];
        i += 1;
        if raw.len() < 4 || raw[2] != b' ' {
            continue;
        }
        let x = raw[0] as char;
        let y = raw[1] as char;
        let path = String::from_utf8_lossy(&raw[3..]).into_owned();
        let is_rename_or_copy = matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C');
        let old_path = if is_rename_or_copy && i < parts.len() {
            let orig = String::from_utf8_lossy(parts[i]).into_owned();
            i += 1;
            (!orig.is_empty()).then_some(orig)
        } else {
            None
        };
        entries.push(StatusEntry {
            x,
            y,
            path,
            old_path,
        });
    }
    entries
}

fn read_status_entries(dir: &Path) -> VeloxResult<Vec<StatusEntry>> {
    let out = run_git(
        dir,
        ["status", "--porcelain=v1", "-z", "-uall"],
        true,
        DEFAULT_GIT_TIMEOUT,
    )?;
    if !out.success {
        return Err(VeloxError::Git(out.error_text()));
    }
    Ok(parse_porcelain_z(&out.stdout))
}

#[derive(Debug, Clone, Copy, Default)]
struct NumstatEntry {
    additions: u32,
    deletions: u32,
    is_binary: bool,
}

/// Parses `git diff --numstat -z ...` output into a map keyed by destination path.
fn parse_numstat_z(bytes: &[u8]) -> HashMap<String, NumstatEntry> {
    let mut map: HashMap<String, NumstatEntry> = HashMap::new();
    let parts: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();
    let mut i = 0;
    while i < parts.len() {
        let rec = parts[i];
        i += 1;
        if rec.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(rec);
        let mut fields = text.splitn(3, '\t');
        let Some(add_str) = fields.next() else {
            continue;
        };
        let Some(del_str) = fields.next() else {
            continue;
        };
        let Some(path_field) = fields.next() else {
            continue;
        };

        let (additions, deletions, is_binary) = if add_str == "-" || del_str == "-" {
            (0, 0, true)
        } else {
            (
                add_str.trim().parse::<u32>().unwrap_or(0),
                del_str.trim().parse::<u32>().unwrap_or(0),
                false,
            )
        };

        // Rename format in `--numstat -z`: `<add>\t<del>\t\0<old_path>\0<new_path>\0`
        let path = if path_field.is_empty() && i + 1 < parts.len() {
            let _old = parts[i];
            let new_p = String::from_utf8_lossy(parts[i + 1]).into_owned();
            i += 2;
            new_p
        } else {
            path_field.to_string()
        };

        if !path.is_empty() {
            let entry = map.entry(path).or_default();
            entry.additions = entry.additions.saturating_add(additions);
            entry.deletions = entry.deletions.saturating_add(deletions);
            entry.is_binary |= is_binary;
        }
    }
    map
}

fn validate_relative_file(file: &str) -> VeloxResult<&str> {
    let trimmed = file.trim();
    if trimmed.is_empty() {
        return Err(VeloxError::InvalidInput(
            "File path cannot be empty".to_string(),
        ));
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        return Err(VeloxError::InvalidInput(
            "File path must be relative to the repository root".to_string(),
        ));
    }
    for comp in p.components() {
        if matches!(
            comp,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(VeloxError::InvalidInput(
                "Invalid file path traversal".to_string(),
            ));
        }
    }
    Ok(trimmed)
}

/// Inspects whether `path` is inside a git repository and returns branches + dirty count.
pub fn repo_info(path: &Path) -> crate::git::GitRepoInfo {
    let Some(top) = toplevel_dir(path) else {
        return crate::git::GitRepoInfo {
            is_repo: false,
            repo_root: String::new(),
            current_branch: String::new(),
            branches: Vec::new(),
            dirty_files: 0,
        };
    };
    let main_root = main_checkout_dir(&top).unwrap_or_else(|| top.clone());
    let current_branch = current_branch_name(&top);
    let branches = list_local_branches(&top, &current_branch);
    let dirty_files = read_status_entries(&top).map(|v| v.len()).unwrap_or(0);

    crate::git::GitRepoInfo {
        is_repo: true,
        repo_root: main_root.to_string_lossy().into_owned(),
        current_branch,
        branches,
        dirty_files,
    }
}

/// Creates a new git worktree on a new branch based on `base_branch` under `worktree_root`.
pub fn create_worktree(
    repo_path: &Path,
    configured_worktree_root: &str,
    branch_name: &str,
    base_branch: &str,
    title_hint: Option<&str>,
) -> VeloxResult<WorktreeInfo> {
    let main_root = main_checkout_dir(repo_path).ok_or_else(|| {
        VeloxError::Git("Selected folder is not a git repository".to_string())
    })?;

    let branch = branch_name.trim();
    if branch.is_empty() {
        return Err(VeloxError::InvalidInput(
            "Branch name cannot be empty".to_string(),
        ));
    }

    // Validate branch name using git's own rules before touching disk.
    let check = run_git(
        &main_root,
        ["check-ref-format", "--branch", branch],
        true,
        DEFAULT_GIT_TIMEOUT,
    )?;
    if !check.success {
        return Err(VeloxError::InvalidInput(format!(
            "Invalid git branch name: {branch}"
        )));
    }

    if !has_head_commit(&main_root) {
        return Err(VeloxError::Git(
            "Repository has no commits yet. Make an initial commit before creating a worktree."
                .to_string(),
        ));
    }

    let resolved_base = if base_branch.trim().is_empty() {
        current_branch_name(&main_root)
    } else {
        base_branch.trim().to_string()
    };
    if resolved_base.is_empty() {
        return Err(VeloxError::InvalidInput(
            "Base branch cannot be empty".to_string(),
        ));
    }

    let root = resolve_worktree_root(configured_worktree_root);
    let slug_source = title_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(branch);
    let target_path = allocate_unique_worktree_path(&root, &main_root, slug_source);

    if let Some(parent) = target_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let target_str = target_path.to_string_lossy().into_owned();
    let out = run_git(
        &main_root,
        [
            "worktree",
            "add",
            "-b",
            branch,
            target_str.as_str(),
            resolved_base.as_str(),
        ],
        false,
        LONG_GIT_TIMEOUT,
    )?;

    if !out.success {
        return Err(VeloxError::Git(out.error_text()));
    }

    Ok(WorktreeInfo {
        repo_root: main_root.to_string_lossy().into_owned(),
        path: target_str,
        branch: branch.to_string(),
        base_branch: resolved_base,
    })
}

/// Lists all changed and untracked files in `path` relative to HEAD with +/- line counts.
pub fn list_changes(path: &Path) -> VeloxResult<GitChangesSnapshot> {
    let Some(top) = toplevel_dir(path) else {
        return Ok(GitChangesSnapshot {
            is_repo: false,
            repo_root: String::new(),
            branch: String::new(),
            files: Vec::new(),
            total_additions: 0,
            total_deletions: 0,
        });
    };

    let branch = current_branch_name(&top);
    let status_entries = read_status_entries(&top)?;

    let mut numstats = HashMap::new();
    if has_head_commit(&top) {
        if let Ok(out) = run_git(
            &top,
            ["diff", "--numstat", "-z", "-M", "HEAD"],
            true,
            DEFAULT_GIT_TIMEOUT,
        ) {
            if out.success {
                numstats = parse_numstat_z(&out.stdout);
            }
        }
    } else {
        // Unborn HEAD: combine staged and unstaged numstat.
        for args in [
            vec!["diff", "--numstat", "-z", "-M", "--cached"],
            vec!["diff", "--numstat", "-z", "-M"],
        ] {
            if let Ok(out) = run_git(&top, args, true, DEFAULT_GIT_TIMEOUT) {
                if out.success {
                    for (k, v) in parse_numstat_z(&out.stdout) {
                        let slot = numstats.entry(k).or_default();
                        slot.additions = slot.additions.saturating_add(v.additions);
                        slot.deletions = slot.deletions.saturating_add(v.deletions);
                        slot.is_binary |= v.is_binary;
                    }
                }
            }
        }
    }

    let mut files = Vec::with_capacity(status_entries.len());
    let mut total_additions: u32 = 0;
    let mut total_deletions: u32 = 0;

    for entry in status_entries {
        let untracked = entry.x == '?' && entry.y == '?';
        let status = if untracked {
            GitFileStatus::A
        } else if entry.x == 'R' || entry.y == 'R' {
            GitFileStatus::R
        } else if entry.x == 'D' || entry.y == 'D' {
            GitFileStatus::D
        } else if entry.x == 'A' || entry.y == 'A' {
            GitFileStatus::A
        } else {
            GitFileStatus::M
        };

        let (additions, deletions, is_binary) = if untracked {
            let full = top.join(&entry.path);
            let (lines, bin) = count_untracked_file_lines(&full);
            (lines, 0, bin)
        } else if let Some(stat) = numstats.get(&entry.path) {
            (stat.additions, stat.deletions, stat.is_binary)
        } else {
            (0, 0, false)
        };

        total_additions = total_additions.saturating_add(additions);
        total_deletions = total_deletions.saturating_add(deletions);

        files.push(GitFileChange {
            path: entry.path,
            old_path: entry.old_path,
            status,
            additions,
            deletions,
            untracked,
            is_binary,
        });
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));

    Ok(GitChangesSnapshot {
        is_repo: true,
        repo_root: top.to_string_lossy().into_owned(),
        branch,
        files,
        total_additions,
        total_deletions,
    })
}

/// Returns a structured unified diff (hunks and old/new line numbers) for a single file.
pub fn file_diff(path: &Path, file: &str) -> VeloxResult<GitFileDiff> {
    let rel = validate_relative_file(file)?;
    let top = toplevel_dir(path)
        .ok_or_else(|| VeloxError::Git("Directory is not a git repository".to_string()))?;

    // Detect if this specific file is untracked so we synthesize an all-added diff cleanly.
    if let Ok(st) = run_git(
        &top,
        ["status", "--porcelain=v1", "-z", "-uall", "--", rel],
        true,
        DEFAULT_GIT_TIMEOUT,
    ) {
        if st.success {
            let entries = parse_porcelain_z(&st.stdout);
            if entries
                .iter()
                .any(|e| e.x == '?' && e.y == '?' && e.path == rel)
            {
                return Ok(synthesize_untracked_diff(rel, &top.join(rel)));
            }
        }
    }

    let out = if has_head_commit(&top) {
        run_git(
            &top,
            ["diff", "-U3", "-M", "HEAD", "--", rel],
            true,
            DEFAULT_GIT_TIMEOUT,
        )?
    } else {
        let cached = run_git(
            &top,
            ["diff", "-U3", "-M", "--cached", "--", rel],
            true,
            DEFAULT_GIT_TIMEOUT,
        )?;
        if cached.success && !cached.stdout.is_empty() {
            cached
        } else {
            run_git(&top, ["diff", "-U3", "-M", "--", rel], true, DEFAULT_GIT_TIMEOUT)?
        }
    };

    if !out.success {
        return Err(VeloxError::Git(out.error_text()));
    }

    Ok(parse_unified_diff(
        rel,
        &out.stdout_lossy(),
        out.stdout_truncated,
    ))
}

/// Stages changes (`git add`) and commits (`git commit -m`). Never uses `--no-verify`.
pub fn commit_changes(
    path: &Path,
    message: &str,
    files: Option<&[String]>,
) -> VeloxResult<GitCommitResult> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err(VeloxError::InvalidInput(
            "Commit message cannot be empty".to_string(),
        ));
    }

    let top = toplevel_dir(path)
        .ok_or_else(|| VeloxError::Git("Directory is not a git repository".to_string()))?;

    match files {
        Some(list) if !list.is_empty() => {
            let mut args: Vec<&str> = Vec::with_capacity(list.len() + 2);
            args.push("add");
            args.push("--");
            for f in list {
                args.push(validate_relative_file(f)?);
            }
            let add_out = run_git(&top, args, false, DEFAULT_GIT_TIMEOUT)?;
            if !add_out.success {
                return Err(VeloxError::Git(add_out.error_text()));
            }
        }
        _ => {
            let add_out = run_git(&top, ["add", "-A"], false, DEFAULT_GIT_TIMEOUT)?;
            if !add_out.success {
                return Err(VeloxError::Git(add_out.error_text()));
            }
        }
    }

    let commit_out = run_git(&top, ["commit", "-m", msg], false, LONG_GIT_TIMEOUT)?;
    if !commit_out.success {
        return Err(VeloxError::Git(commit_out.error_text()));
    }

    let commit_hash = run_git(
        &top,
        ["rev-parse", "--short", "HEAD"],
        true,
        DEFAULT_GIT_TIMEOUT,
    )
    .ok()
    .filter(|o| o.success)
    .map(|o| o.stdout_lossy().trim().to_string())
    .unwrap_or_default();

    let stdout = commit_out.stdout_lossy().trim().to_string();
    let summary = stdout
        .lines()
        .next()
        .unwrap_or("Commit created")
        .to_string();

    Ok(GitCommitResult {
        commit_hash,
        summary,
        stdout,
    })
}

/// Removes a Velox-created worktree (or keeps it when `mode == Keep`).
/// Refuses deletion when uncommitted changes exist unless `force` is true.
/// Deletes the branch only with `-d` (merged) unless `force` is true (`-D`).
pub fn remove_worktree(
    worktree: &WorktreeInfo,
    mode: RemoveWorktreeMode,
    force: bool,
) -> VeloxResult<RemoveWorktreeResult> {
    if mode == RemoveWorktreeMode::Keep {
        return Ok(RemoveWorktreeResult {
            removed_worktree: false,
            deleted_branch: false,
            branch_delete_note: None,
        });
    }

    let repo_root = Path::new(&worktree.repo_root);
    let wt_path = Path::new(&worktree.path);

    if wt_path.is_dir() {
        let dirty = read_status_entries(wt_path).map(|v| v.len()).unwrap_or(0);
        if dirty > 0 && !force {
            return Err(VeloxError::Git(format!(
                "Worktree has {dirty} uncommitted change(s). Confirm force delete to discard them."
            )));
        }

        // Retry briefly on Windows in case a just-terminated PTY process is still releasing its CWD handle.
        let mut last_err = String::new();
        let mut removed = false;
        for attempt in 0..5 {
            let mut args = vec!["worktree", "remove"];
            if force {
                args.push("--force");
            }
            args.push(worktree.path.as_str());

            let out = run_git(repo_root, args, false, LONG_GIT_TIMEOUT)?;
            if out.success {
                removed = true;
                break;
            }
            last_err = out.error_text();
            if attempt < 4 {
                std::thread::sleep(Duration::from_millis(120));
            }
        }
        if !removed {
            return Err(VeloxError::Git(last_err));
        }
    } else {
        // Folder already gone on disk: prune stale worktree metadata.
        let _ = run_git(repo_root, ["worktree", "prune"], false, DEFAULT_GIT_TIMEOUT);
    }

    // Remove the branch only if merged (`-d`), or force-delete (`-D`) when explicitly forced.
    let mut deleted_branch = false;
    let mut branch_delete_note = None;

    let branch = worktree.branch.trim();
    if !branch.is_empty() && repo_root.is_dir() {
        let flag = if force { "-D" } else { "-d" };
        let br_out = run_git(
            repo_root,
            ["branch", flag, branch],
            false,
            DEFAULT_GIT_TIMEOUT,
        )?;
        if br_out.success {
            deleted_branch = true;
        } else {
            let err_text = br_out.error_text();
            // If branch was already deleted, treat silently; otherwise surface the note.
            if !err_text.to_lowercase().contains("not found") {
                branch_delete_note = Some(err_text);
            }
        }
    }

    Ok(RemoveWorktreeResult {
        removed_worktree: true,
        deleted_branch,
        branch_delete_note,
    })
}

/// Phase 2: Merges `branch` into `base_branch` with `--no-ff` from `repo_root`, only when
/// `repo_root` is clean. Aborts the merge immediately if any conflict occurs.
pub fn merge_into_base(
    repo_root: &Path,
    branch: &str,
    base_branch: &str,
) -> VeloxResult<GitMergeResult> {
    let top = toplevel_dir(repo_root)
        .ok_or_else(|| VeloxError::Git("Main checkout is not a git repository".to_string()))?;
    let branch = branch.trim();
    let base_branch = base_branch.trim();
    if branch.is_empty() || base_branch.is_empty() {
        return Err(VeloxError::InvalidInput(
            "Both branch and base branch are required".to_string(),
        ));
    }
    if branch == base_branch {
        return Err(VeloxError::InvalidInput(
            "Source branch and base branch are the same".to_string(),
        ));
    }

    let dirty = read_status_entries(&top)?.len();
    if dirty > 0 {
        return Err(VeloxError::Git(format!(
            "Main checkout has {dirty} uncommitted change(s). Clean or commit them before merging."
        )));
    }

    let current = current_branch_name(&top);
    if current != base_branch {
        let checkout = run_git(&top, ["checkout", base_branch], false, DEFAULT_GIT_TIMEOUT)?;
        if !checkout.success {
            return Err(VeloxError::Git(checkout.error_text()));
        }
    }

    let merge_msg = format!("Merge branch '{branch}' into {base_branch}");
    let merge_out = run_git(
        &top,
        ["merge", "--no-ff", branch, "-m", merge_msg.as_str()],
        false,
        LONG_GIT_TIMEOUT,
    )?;

    if !merge_out.success {
        // Always abort a conflicted merge so the main checkout stays completely clean.
        let _ = run_git(&top, ["merge", "--abort"], false, DEFAULT_GIT_TIMEOUT);
        return Err(VeloxError::Git(format!(
            "Merge aborted due to conflicts or error:\n{}",
            merge_out.error_text()
        )));
    }

    Ok(GitMergeResult {
        merged: true,
        branch: branch.to_string(),
        base_branch: base_branch.to_string(),
        stdout: merge_out.stdout_lossy().trim().to_string(),
    })
}

fn find_github_remote(dir: &Path) -> Option<(String, String)> {
    let out = run_git(dir, ["remote", "-v"], true, DEFAULT_GIT_TIMEOUT).ok()?;
    if !out.success {
        return None;
    }
    let mut fallback: Option<(String, String)> = None;
    for line in out.stdout_lossy().lines() {
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else {
            continue;
        };
        let Some(url) = parts.next() else {
            continue;
        };
        if !url.to_ascii_lowercase().contains("github.com") {
            continue;
        }
        if name == "origin" {
            return Some((name.to_string(), url.to_string()));
        }
        if fallback.is_none() {
            fallback = Some((name.to_string(), url.to_string()));
        }
    }
    fallback
}

/// Phase 2: Checks whether `gh` CLI is available and whether this repo has a GitHub remote.
pub fn pr_info(path: &Path) -> GitPrInfo {
    let Some(top) = toplevel_dir(path) else {
        return GitPrInfo {
            has_gh: false,
            has_github_remote: false,
            remote_name: None,
            remote_url: None,
            current_branch: String::new(),
        };
    };

    let current_branch = current_branch_name(&top);
    let has_gh = run_gh(&top, ["--version"], DEFAULT_GIT_TIMEOUT)
        .map(|o| o.success)
        .unwrap_or(false);
    let remote = find_github_remote(&top);

    GitPrInfo {
        has_gh,
        has_github_remote: remote.is_some(),
        remote_name: remote.as_ref().map(|(n, _)| n.clone()),
        remote_url: remote.map(|(_, u)| u),
        current_branch,
    }
}

/// Phase 2: Pushes the current branch to GitHub (`git push -u`) and creates a PR (`gh pr create`).
/// Call ONLY after explicit user confirmation in the UI.
pub fn create_pr(
    path: &Path,
    base_branch: Option<&str>,
    title: Option<&str>,
    body: Option<&str>,
) -> VeloxResult<GitPrResult> {
    let top = toplevel_dir(path)
        .ok_or_else(|| VeloxError::Git("Directory is not a git repository".to_string()))?;

    let (remote_name, _) = find_github_remote(&top)
        .ok_or_else(|| VeloxError::Git("No GitHub remote found for this repository".to_string()))?;

    let push_out = run_git(
        &top,
        ["push", "-u", remote_name.as_str(), "HEAD"],
        false,
        LONG_GIT_TIMEOUT,
    )?;
    if !push_out.success {
        return Err(VeloxError::Git(push_out.error_text()));
    }

    let mut args: Vec<String> = vec!["pr".into(), "create".into()];
    if let Some(base) = base_branch.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--base".into());
        args.push(base.to_string());
    }
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--title".into());
        args.push(t.to_string());
        args.push("--body".into());
        args.push(body.unwrap_or("").trim().to_string());
    } else {
        args.push("--fill".into());
    }

    let pr_out = run_gh(&top, &args, LONG_GIT_TIMEOUT)?;
    if !pr_out.success {
        return Err(VeloxError::Git(pr_out.error_text()));
    }

    let stdout = pr_out.stdout_lossy().trim().to_string();
    let url = stdout
        .lines()
        .rev()
        .find(|l| l.trim().starts_with("http://") || l.trim().starts_with("https://"))
        .map(|l| l.trim().to_string())
        .unwrap_or_else(|| stdout.clone());

    Ok(GitPrResult { url, stdout })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let p = std::env::temp_dir().join(format!("velox-{prefix}-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn git_ok(dir: &Path, args: &[&str]) {
        let out = run_git(dir, args, false, DEFAULT_GIT_TIMEOUT).unwrap();
        assert!(
            out.success,
            "git {:?} failed: {}",
            args,
            out.error_text()
        );
    }

    fn init_temp_repo(prefix: &str) -> TempDirGuard {
        let guard = TempDirGuard::new(prefix);
        let dir = &guard.0;
        git_ok(dir, ["init", "-b", "main"].as_slice());
        git_ok(dir, ["config", "user.email", "test@velox.local"].as_slice());
        git_ok(dir, ["config", "user.name", "Velox Test"].as_slice());
        std::fs::write(dir.join("README.md"), "line 1\nline 2\nline 3\n").unwrap();
        git_ok(dir, ["add", "README.md"].as_slice());
        git_ok(dir, ["commit", "-m", "initial commit"].as_slice());
        guard
    }

    #[test]
    fn repo_info_handles_non_repo_and_valid_repo() {
        let plain = TempDirGuard::new("non-repo");
        let non_info = repo_info(&plain.0);
        assert!(!non_info.is_repo);
        assert!(non_info.branches.is_empty());

        let repo = init_temp_repo("repo-info");
        let info = repo_info(&repo.0);
        assert!(info.is_repo);
        assert_eq!(info.current_branch, "main");
        assert!(info.branches.contains(&"main".to_string()));
        assert_eq!(info.dirty_files, 0);

        std::fs::write(repo.0.join("notes.txt"), "hello\n").unwrap();
        let dirty_info = repo_info(&repo.0);
        assert_eq!(dirty_info.dirty_files, 1);
    }

    #[test]
    fn worktree_lifecycle_enforces_uncommitted_guard_and_safe_branch_delete() {
        let repo = init_temp_repo("wt-life");
        let wt_root = TempDirGuard::new("wt-root");

        let wt = create_worktree(
            &repo.0,
            wt_root.0.to_str().unwrap(),
            "velox/fix-login",
            "main",
            Some("Fix Login"),
        )
        .expect("create worktree");

        assert_eq!(wt.branch, "velox/fix-login");
        assert_eq!(wt.base_branch, "main");
        assert!(Path::new(&wt.path).is_dir());

        // Add an uncommitted file inside the worktree: non-force delete MUST refuse.
        let wt_dir = PathBuf::from(&wt.path);
        std::fs::write(wt_dir.join("dirty.txt"), "unsaved\n").unwrap();
        let err = remove_worktree(&wt, RemoveWorktreeMode::Delete, false).unwrap_err();
        assert!(
            err.to_string().contains("uncommitted"),
            "expected uncommitted guard error, got: {err}"
        );
        assert!(wt_dir.is_dir());

        // Keep mode is a safe no-op.
        let kept = remove_worktree(&wt, RemoveWorktreeMode::Keep, false).unwrap();
        assert!(!kept.removed_worktree);
        assert!(wt_dir.is_dir());

        // Commit the file -> branch is now unmerged; non-force delete removes worktree but keeps unmerged branch.
        commit_changes(&wt_dir, "add dirty file", None).expect("commit in worktree");
        let removed = remove_worktree(&wt, RemoveWorktreeMode::Delete, false).unwrap();
        assert!(removed.removed_worktree);
        assert!(!removed.deleted_branch);
        assert!(removed.branch_delete_note.is_some());
        assert!(!wt_dir.exists());

        // Second worktree with no extra commits: non-force delete removes both worktree AND branch.
        let wt2 = create_worktree(
            &repo.0,
            wt_root.0.to_str().unwrap(),
            "velox/clean-branch",
            "main",
            None,
        )
        .expect("create second worktree");
        let removed2 = remove_worktree(&wt2, RemoveWorktreeMode::Delete, false).unwrap();
        assert!(removed2.removed_worktree);
        assert!(removed2.deleted_branch);
        assert!(removed2.branch_delete_note.is_none());
    }

    #[test]
    fn list_changes_file_diff_and_commit_handle_modified_untracked_and_deleted() {
        let repo = init_temp_repo("changes");
        // Modify tracked file
        std::fs::write(repo.0.join("README.md"), "line 1\nline 2 edited\nline 3\nline 4\n").unwrap();
        // Add untracked file
        std::fs::write(repo.0.join("new_file.rs"), "fn hi() {}\nfn bye() {}\n").unwrap();

        let snap = list_changes(&repo.0).expect("list changes");
        assert!(snap.is_repo);
        assert_eq!(snap.branch, "main");
        assert_eq!(snap.files.len(), 2);

        let readme = snap.files.iter().find(|f| f.path == "README.md").unwrap();
        assert_eq!(readme.status, GitFileStatus::M);
        assert_eq!(readme.additions, 2);
        assert_eq!(readme.deletions, 1);

        let added = snap.files.iter().find(|f| f.path == "new_file.rs").unwrap();
        assert_eq!(added.status, GitFileStatus::A);
        assert!(added.untracked);
        assert_eq!(added.additions, 2);
        assert_eq!(added.deletions, 0);

        let readme_diff = file_diff(&repo.0, "README.md").expect("readme diff");
        assert_eq!(readme_diff.additions, 2);
        assert_eq!(readme_diff.deletions, 1);
        assert!(!readme_diff.hunks.is_empty());

        let untracked_diff = file_diff(&repo.0, "new_file.rs").expect("untracked diff");
        assert_eq!(untracked_diff.additions, 2);
        assert_eq!(untracked_diff.hunks[0].lines[0].new_line, Some(1));
        assert_eq!(untracked_diff.hunks[0].lines[1].content, "fn bye() {}");

        // Commit everything and verify working tree is clean.
        let commit = commit_changes(&repo.0, "feat: edit readme and add new_file", None)
            .expect("commit changes");
        assert!(!commit.commit_hash.is_empty());
        let after = list_changes(&repo.0).expect("list after commit");
        assert!(after.files.is_empty());
    }

    #[test]
    fn merge_into_base_succeeds_when_clean_and_aborts_on_conflict() {
        let repo = init_temp_repo("merge");
        let wt_root = TempDirGuard::new("merge-wt");

        let wt = create_worktree(
            &repo.0,
            wt_root.0.to_str().unwrap(),
            "velox/feature-ok",
            "main",
            None,
        )
        .unwrap();
        let wt_dir = PathBuf::from(&wt.path);
        std::fs::write(wt_dir.join("feature.txt"), "hello feature\n").unwrap();
        commit_changes(&wt_dir, "add feature", None).unwrap();

        // Dirty main checkout must refuse merge.
        std::fs::write(repo.0.join("temp.txt"), "dirty\n").unwrap();
        let dirty_err = merge_into_base(&repo.0, "velox/feature-ok", "main").unwrap_err();
        assert!(dirty_err.to_string().contains("uncommitted"));
        std::fs::remove_file(repo.0.join("temp.txt")).unwrap();

        // Clean merge succeeds with --no-ff.
        let res = merge_into_base(&repo.0, "velox/feature-ok", "main").unwrap();
        assert!(res.merged);
        assert!(repo.0.join("feature.txt").is_file());

        // Now create a conflicting branch and verify conflict is aborted cleanly.
        let wt_conflict = create_worktree(
            &repo.0,
            wt_root.0.to_str().unwrap(),
            "velox/conflict",
            "main",
            None,
        )
        .unwrap();
        let wt_c_dir = PathBuf::from(&wt_conflict.path);
        std::fs::write(wt_c_dir.join("README.md"), "branch version\n").unwrap();
        commit_changes(&wt_c_dir, "branch edits readme", None).unwrap();

        std::fs::write(repo.0.join("README.md"), "main version\n").unwrap();
        commit_changes(&repo.0, "main edits readme", None).unwrap();

        let conflict_err = merge_into_base(&repo.0, "velox/conflict", "main").unwrap_err();
        assert!(conflict_err.to_string().contains("aborted"));
        // Main checkout must remain clean after abort.
        let after_abort = list_changes(&repo.0).unwrap();
        assert!(after_abort.files.is_empty());

        let _ = remove_worktree(&wt, RemoveWorktreeMode::Delete, true);
        let _ = remove_worktree(&wt_conflict, RemoveWorktreeMode::Delete, true);
    }
}
