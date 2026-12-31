//! Decides whether a worktree can be deleted without anyone asking for it: only when all the work
//! in it is already in the repository's default branch. Any doubt or git error is a reason to keep
//! the worktree, so every check here fails with that reason.

use crate::git::ops::{
    is_removal_leftover, main_checkout_dir, read_status_entries, worktree_admin_dir, StatusEntry,
};
use crate::git::runner::{normalize_os_path, run_git, DEFAULT_GIT_TIMEOUT};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Files that a tool rewrites every time an agent starts: a change in them (or an ignored copy of
/// them) is not work.
const DISPOSABLE_FILES: [&str; 2] = [".atl/.skill-registry.cache.json", ".atl/skill-registry.md"];

/// Left in git's data folder for the worktree while an operation is half done.
const OPERATION_MARKERS: [&str; 9] = [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "rebase-merge",
    "rebase-apply",
    "sequencer",
    "index.lock",
    "HEAD.lock",
];

/// Ignored folders that a build or an install makes again. Any other ignored file, such as `.env`
/// or a local database, may be the only copy.
const REBUILDABLE_FOLDERS: [&str; 14] = [
    "node_modules",
    "target",
    "dist",
    "build",
    ".codegraph",
    ".next",
    ".nuxt",
    ".turbo",
    ".vite",
    ".cache",
    "__pycache__",
    ".pytest_cache",
    ".venv",
    "coverage",
];

/// In git's data folder for a worktree that must outlive its session, so it never dirties the
/// worktree and goes away with it.
const KEEP_MARKER: &str = "velox-keep";

/// How many of the latest commits made in a worktree are looked up in its branch.
const MAX_OWN_COMMITS_CHECKED: usize = 20;

/// A worktree with no uncommitted work and all its commits in the default branch.
#[derive(Debug)]
pub struct IntegratedWorktree {
    /// Branch it has checked out, which can differ from the one it was created with.
    pub branch: String,
    /// Whether `branch` contains a commit made in this worktree. False for one just created.
    pub has_own_commits: bool,
}

struct ListedWorktree {
    path: PathBuf,
    head: String,
    branch: Option<String>,
    locked: bool,
    prunable: bool,
}

struct GitRef {
    commit: String,
    name: String,
    /// What a symbolic ref such as `origin/HEAD` points to; empty for the rest.
    target: String,
}

/// Checks that deleting the worktree at `folder` loses nothing. `created_branch` is the branch
/// Velox created it with: it goes away with the worktree, so its commits have to be safe as well.
pub fn check_integrated(
    repo_root: &Path,
    folder: &Path,
    created_branch: Option<&str>,
) -> Result<IntegratedWorktree, String> {
    let listed = parse_worktree_list(&git_text(repo_root, &["worktree", "list", "--porcelain"])?);
    // Git lists the main checkout first.
    let (main, linked) = listed.split_first().ok_or("git lists no worktrees")?;
    if same_dir(&main.path, folder) {
        return Err("it is the main checkout".to_string());
    }
    let worktree = linked
        .iter()
        .find(|w| same_dir(&w.path, folder))
        .ok_or("git does not know it as a worktree")?;
    if worktree.locked || worktree.prunable {
        return Err("it is locked or broken".to_string());
    }
    if listed
        .iter()
        .any(|w| dir_contains(folder, &w.path) && !same_dir(&w.path, folder))
    {
        return Err("another worktree is inside it".to_string());
    }
    let branch = worktree.branch.clone().ok_or("it has no branch checked out")?;

    let admin = worktree_admin_dir(folder)
        .filter(|dir| dir.is_dir())
        .ok_or("git's data for it is missing")?;
    if let Some(marker) = OPERATION_MARKERS.iter().find(|m| admin.join(m).exists()) {
        return Err(format!("a git operation is half done ({marker})"));
    }
    if admin.join("modules").exists() {
        return Err("it has submodules".to_string());
    }

    let refs = parse_refs(&git_text(
        repo_root,
        &[
            "for-each-ref",
            "--format=%(objectname) %(refname) %(symref)",
            "refs/heads",
            "refs/remotes",
        ],
    )?);
    let remotes: Vec<String> = git_text(repo_root, &["remote"])?
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    let (default_name, default_tips) = default_branch(&refs, &remotes)?;
    let created = created_branch.map(str::trim).filter(|b| !b.is_empty());
    for own in [Some(branch.as_str()), created].into_iter().flatten() {
        if same_name(own, &default_name) {
            return Err(format!("{own} is the default branch"));
        }
    }
    if !in_any(repo_root, &worktree.head, &default_tips)? {
        return Err(format!("{branch} has commits that {default_name} does not have"));
    }
    if let Some(created) = created.filter(|c| !same_name(c, &branch)) {
        let full = format!("refs/heads/{created}");
        if let Some(tip) = refs.iter().find(|r| same_name(&r.name, &full)) {
            if !in_any(repo_root, &tip.commit, &default_tips)? {
                return Err(format!("{created} has commits that {default_name} does not have"));
            }
        }
    }

    let changed = uncommitted(folder)?;
    if let Some(entry) = changed.iter().find(|e| !is_disposable(e)) {
        return Err(format!("it has uncommitted work ({})", entry.path));
    }
    if let Some(path) = ignored_files(folder)?.iter().find(|p| !is_ignorable(folder, p)) {
        return Err(format!("it has ignored files that git does not save ({path})"));
    }

    let has_own_commits = commits_made_in(&admin)
        .iter()
        .take(MAX_OWN_COMMITS_CHECKED)
        // A commit git no longer has is no proof of anything.
        .any(|commit| is_ancestor(repo_root, commit, &worktree.head).unwrap_or(false));
    Ok(IntegratedWorktree { branch, has_own_commits })
}

/// Undoes the changes in [`DISPOSABLE_FILES`], so that git deletes the worktree without being
/// forced. Fails, touching nothing, when there is any other change.
pub fn restore_disposable_files(folder: &Path) -> Result<(), String> {
    let changed = uncommitted(folder)?;
    if let Some(entry) = changed.iter().find(|e| !is_disposable(e)) {
        return Err(format!("it has uncommitted work ({})", entry.path));
    }
    if changed.is_empty() {
        return Ok(());
    }
    let mut args = vec!["checkout", "--"];
    args.extend(changed.iter().map(|e| e.path.as_str()));
    let out = run_git(folder, &args, false, DEFAULT_GIT_TIMEOUT).map_err(|e| e.to_string())?;
    if !out.success {
        return Err(out.error_text());
    }
    match uncommitted(folder)?.first() {
        Some(entry) => Err(format!("it has uncommitted work ({})", entry.path)),
        None => Ok(()),
    }
}

/// Leaves the worktree out of the deletion of folders without a session. A folder that is gone or
/// that git no longer knows has nothing to keep.
pub fn mark_kept(folder: &Path) -> std::io::Result<()> {
    match worktree_admin_dir(folder).filter(|dir| dir.is_dir()) {
        Some(admin) => std::fs::write(admin.join(KEEP_MARKER), ""),
        None => Ok(()),
    }
}

pub fn is_marked_kept(folder: &Path) -> bool {
    worktree_admin_dir(folder).is_some_and(|admin| admin.join(KEEP_MARKER).exists())
}

/// Worktree folders under Velox's own root, laid out as `<root>/<repo>/<worktree>`. Links and
/// junctions are left out: they lead somewhere else.
pub fn worktree_folders(root: &Path) -> Vec<PathBuf> {
    let subfolders = |dir: &Path| -> Vec<PathBuf> {
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
            .map(|entry| entry.path())
            .collect()
    };
    subfolders(root)
        .iter()
        .flat_map(|repo| subfolders(repo.as_path()))
        .filter(|folder| folder.join(".git").is_file() || is_removal_leftover(folder))
        .collect()
}

/// Repository a worktree belongs to.
pub fn main_checkout_of(folder: &Path) -> Result<PathBuf, String> {
    main_checkout_dir(folder)
        .filter(|main| !same_dir(main, folder))
        .ok_or_else(|| "its repository was not found".to_string())
}

/// Last sign of use of a worktree: when it was created, or when git last changed something in it.
pub fn last_used(folder: &Path) -> Option<SystemTime> {
    let created = std::fs::metadata(folder).ok()?.created().ok()?;
    let admin = worktree_admin_dir(folder)?;
    let modified = |path: PathBuf| std::fs::metadata(path).ok()?.modified().ok();
    [
        modified(folder.to_path_buf()),
        modified(admin.join("index")),
        modified(admin.join("logs").join("HEAD")),
    ]
    .into_iter()
    .flatten()
    .chain([created])
    .max()
}

/// Whether `inner` is `outer` or inside it, following links. False when either does not exist.
pub fn dir_contains(outer: &Path, inner: &Path) -> bool {
    match (real_dir(outer), real_dir(inner)) {
        (Some(outer), Some(inner)) => inner.starts_with(outer),
        _ => false,
    }
}

/// Whether both paths are the same existing folder.
pub fn same_dir(a: &Path, b: &Path) -> bool {
    match (real_dir(a), real_dir(b)) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// Real location, in lower case because Windows paths ignore it.
fn real_dir(path: &Path) -> Option<PathBuf> {
    let real = std::fs::canonicalize(path).ok()?;
    Some(PathBuf::from(real.to_string_lossy().to_lowercase()))
}

fn same_name(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn git_text(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = run_git(dir, args, true, DEFAULT_GIT_TIMEOUT).map_err(|e| e.to_string())?;
    if !out.success {
        return Err(out.error_text());
    }
    if out.stdout_truncated {
        return Err("git's answer was cut".to_string());
    }
    Ok(out.stdout_lossy())
}

fn parse_worktree_list(text: &str) -> Vec<ListedWorktree> {
    let mut list: Vec<ListedWorktree> = Vec::new();
    for line in text.lines() {
        let (key, value) = line.split_once(' ').unwrap_or((line, ""));
        if key == "worktree" {
            list.push(ListedWorktree {
                path: PathBuf::from(normalize_os_path(value)),
                head: String::new(),
                branch: None,
                locked: false,
                prunable: false,
            });
            continue;
        }
        let Some(current) = list.last_mut() else {
            continue;
        };
        match key {
            "HEAD" => current.head = value.to_string(),
            "branch" => current.branch = value.strip_prefix("refs/heads/").map(str::to_string),
            "locked" => current.locked = true,
            "prunable" => current.prunable = true,
            _ => {}
        }
    }
    list
}

fn parse_refs(text: &str) -> Vec<GitRef> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split(' ');
            Some(GitRef {
                commit: fields.next()?.to_string(),
                name: fields.next()?.to_string(),
                target: fields.next().unwrap_or("").to_string(),
            })
        })
        .collect()
}

/// Name of the default branch and its commits, local and in every remote. The remotes say which
/// one it is; without that, it is `main` or `master` when only one of them exists.
fn default_branch(refs: &[GitRef], remotes: &[String]) -> Result<(String, Vec<String>), String> {
    let find = |name: String| refs.iter().find(move |r| r.name == name);
    let tips_of = |name: &str| -> Vec<String> {
        std::iter::once(format!("refs/heads/{name}"))
            .chain(remotes.iter().map(|r| format!("refs/remotes/{r}/{name}")))
            .filter_map(|full| find(full).map(|r| r.commit.clone()))
            .collect()
    };
    let mut names: Vec<String> = remotes
        .iter()
        .filter_map(|remote| {
            let head = find(format!("refs/remotes/{remote}/HEAD"))?;
            let prefix = format!("refs/remotes/{remote}/");
            head.target.strip_prefix(prefix.as_str()).map(str::to_string)
        })
        .collect();
    names.sort();
    names.dedup();
    if names.is_empty() {
        names = ["main", "master"]
            .into_iter()
            .filter(|name| !tips_of(*name).is_empty())
            .map(str::to_string)
            .collect();
    }
    let [name] = names.as_slice() else {
        return Err("the default branch is not clear".to_string());
    };
    // The first branch pushed to a new GitHub repository becomes its default one, even a worker's.
    if name.starts_with("velox/") {
        return Err(format!("the default branch is {name}, made by Velox"));
    }
    let tips = tips_of(name.as_str());
    if tips.is_empty() {
        return Err(format!("the default branch {name} was not found"));
    }
    Ok((name.clone(), tips))
}

fn is_ancestor(dir: &Path, commit: &str, of: &str) -> Result<bool, String> {
    let out = run_git(
        dir,
        ["merge-base", "--is-ancestor", commit, of],
        true,
        DEFAULT_GIT_TIMEOUT,
    )
    .map_err(|e| e.to_string())?;
    match out.status_code {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(out.error_text()),
    }
}

fn in_any(dir: &Path, commit: &str, tips: &[String]) -> Result<bool, String> {
    for tip in tips {
        if is_ancestor(dir, commit, tip)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn uncommitted(folder: &Path) -> Result<Vec<StatusEntry>, String> {
    read_status_entries(folder).map_err(|e| e.to_string())
}

/// Files and folders that git ignores, relative to `folder`. A folder ignored whole ends in `/`.
fn ignored_files(folder: &Path) -> Result<Vec<String>, String> {
    let args = ["status", "--porcelain=v1", "-z", "-uall", "--ignored=matching"];
    Ok(git_text(folder, &args)?
        .split('\0')
        .filter_map(|entry| entry.strip_prefix("!! "))
        .map(str::to_string)
        .collect())
}

/// Whether an ignored path reported by git can be discarded safely.
fn is_ignorable(folder: &Path, path: &str) -> bool {
    if is_rebuildable(path) || DISPOSABLE_FILES.contains(&path) {
        return true;
    }
    if path == ".atl/" {
        return only_disposable_in_dir(folder, &folder.join(".atl"));
    }
    false
}

/// True when `dir` holds only regular files listed in [`DISPOSABLE_FILES`]. Any subdirectory,
/// symlink, other file, or read error returns false so the worktree is kept.
fn only_disposable_in_dir(folder: &Path, dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    for entry in entries {
        let Ok(entry) = entry else {
            return false;
        };
        let Ok(kind) = entry.file_type() else {
            return false;
        };
        if !kind.is_file() {
            return false;
        }
        let path = entry.path();
        let Ok(rel) = path.strip_prefix(folder) else {
            return false;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if !DISPOSABLE_FILES.contains(&rel.as_str()) {
            return false;
        }
    }
    true
}

/// Only what is inside one of [`REBUILDABLE_FOLDERS`]; a plain file with that name is not.
fn is_rebuildable(path: &str) -> bool {
    path.rsplit_once('/').is_some_and(|(folders, _)| {
        folders.split('/').any(|name| REBUILDABLE_FOLDERS.contains(&name))
    })
}

/// Only a tracked file that was modified and not staged.
fn is_disposable(entry: &StatusEntry) -> bool {
    entry.x == ' ' && entry.y == 'M' && DISPOSABLE_FILES.contains(&entry.path.as_str())
}

/// Commits made in a worktree, newest first, from git's log of what its HEAD went through. Moving
/// to commits of others (checkout, reset, pull) does not count.
fn commits_made_in(admin: &Path) -> Vec<String> {
    let Ok(bytes) = std::fs::read(admin.join("logs").join("HEAD")) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    text.lines()
        .rev()
        .filter_map(|line| {
            // `<old commit> <new commit> <author> <time>\t<action>: <details>`
            let (moves, message) = line.split_once('\t')?;
            let action = message.split(':').next().unwrap_or("").trim();
            makes_a_commit(action).then(|| moves.split(' ').nth(1).map(str::to_string))?
        })
        .collect()
}

fn makes_a_commit(action: &str) -> bool {
    let word = action.split(' ').next().unwrap_or("");
    matches!(word, "commit" | "cherry-pick" | "am" | "revert")
        || ["(pick)", "(reword)", "(edit)", "(squash)", "(fixup)", "(continue)"]
            .iter()
            .any(|step| action.ends_with(step))
}

#[cfg(test)]
#[path = "cleanup_tests.rs"]
mod tests;
