use super::*;
use crate::domain::session::WorktreeInfo;
use crate::git::ops::{create_worktree, remove_worktree};
use crate::git::RemoveWorktreeMode;

/// A repository on `main` with the two disposable files tracked, and a worktree of it.
struct Fixture {
    dir: PathBuf,
    repo: PathBuf,
    wt: WorktreeInfo,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = run_git(dir, args, false, DEFAULT_GIT_TIMEOUT).unwrap();
    assert!(out.success, "git {args:?}: {}", out.error_text());
}

fn commit(dir: &Path, name: &str) {
    std::fs::write(dir.join(name), name).unwrap();
    git(dir, &["add", name]);
    git(dir, &["commit", "-q", "-m", name]);
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("velox-cleanup-{}", uuid::Uuid::new_v4()));
        let repo = dir.join("repo");
        std::fs::create_dir_all(repo.join(".atl")).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["config", "user.email", "test@velox.local"]);
        git(&repo, &["config", "user.name", "Velox Test"]);
        for file in DISPOSABLE_FILES {
            std::fs::write(repo.join(file), "original\n").unwrap();
        }
        std::fs::write(repo.join(".atl/notes.md"), "notes\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);
        let root = dir.join("worktrees");
        let wt = create_worktree(&repo, root.to_str().unwrap(), "velox/work", "main", None).unwrap();
        Self { dir, repo, wt }
    }

    fn folder(&self) -> &Path {
        Path::new(&self.wt.path)
    }

    fn check(&self) -> Result<IntegratedWorktree, String> {
        check_integrated(&self.repo, self.folder(), Some(&self.wt.branch))
    }

    fn assert_kept(&self, reason: &str) {
        let err = self.check().expect_err(reason);
        assert!(err.contains(reason), "expected {reason:?}, got {err:?}");
    }

    fn merge(&self) {
        git(&self.repo, &["merge", "-q", "--no-ff", "-m", "merge", "velox/work"]);
    }
}

#[test]
fn only_a_worktree_with_its_own_commits_in_main_is_done() {
    let f = Fixture::new();
    // Just created: everything is in main, but nothing was done in it.
    assert!(!f.check().unwrap().has_own_commits);

    // Catching up with main is not work of its own.
    commit(&f.repo, "other.txt");
    git(f.folder(), &["merge", "-q", "--ff-only", "main"]);
    assert!(!f.check().unwrap().has_own_commits);
    git(f.folder(), &["reset", "-q", "--hard", "HEAD~1"]);
    git(f.folder(), &["reset", "-q", "--hard", "main"]);
    assert!(!f.check().unwrap().has_own_commits);

    commit(f.folder(), "work.txt");
    f.assert_kept("commits that main does not have");
    f.merge();
    let done = f.check().unwrap();
    assert!(done.has_own_commits);
    assert_eq!(done.branch, "velox/work");

    // More work after the merge.
    commit(f.folder(), "more.txt");
    f.assert_kept("commits that main does not have");
}

#[test]
fn rebased_and_amended_commits_are_still_its_own() {
    let f = Fixture::new();
    commit(f.folder(), "work.txt");
    git(f.folder(), &["commit", "-q", "--amend", "-m", "better message"]);
    commit(&f.repo, "other.txt");
    git(f.folder(), &["rebase", "-q", "main"]);
    git(&f.repo, &["merge", "-q", "--ff-only", "velox/work"]);
    assert!(f.check().unwrap().has_own_commits);
}

#[test]
fn being_in_another_branch_or_in_its_pushed_copy_is_not_enough() {
    let f = Fixture::new();
    git(&f.repo, &["remote", "add", "github", "."]);
    commit(f.folder(), "work.txt");
    git(&f.repo, &["branch", "feature", "velox/work"]);
    git(&f.repo, &["update-ref", "refs/remotes/github/feature", "velox/work"]);
    git(&f.repo, &["update-ref", "refs/remotes/github/velox/work", "velox/work"]);
    f.assert_kept("commits that main does not have");

    // GitHub made the first pushed branch its default one: that proves nothing.
    git(
        &f.repo,
        &["symbolic-ref", "refs/remotes/github/HEAD", "refs/remotes/github/velox/work"],
    );
    f.assert_kept("made by Velox");
}

#[test]
fn the_remote_default_branch_counts_and_an_unclear_one_does_not() {
    let f = Fixture::new();
    git(&f.repo, &["remote", "add", "github", "."]);
    commit(f.folder(), "work.txt");
    // Merged on GitHub and fetched, with the local main still behind.
    git(&f.repo, &["update-ref", "refs/remotes/github/main", "velox/work"]);
    assert!(f.check().unwrap().has_own_commits);

    // The remote says that its default branch is another one, which lacks the commit.
    git(&f.repo, &["update-ref", "refs/remotes/github/develop", "main"]);
    git(
        &f.repo,
        &["symbolic-ref", "refs/remotes/github/HEAD", "refs/remotes/github/develop"],
    );
    f.assert_kept("commits that develop does not have");

    git(&f.repo, &["symbolic-ref", "--delete", "refs/remotes/github/HEAD"]);
    git(&f.repo, &["branch", "master", "main"]);
    f.assert_kept("default branch is not clear");
}

#[test]
fn the_branch_it_switched_to_and_the_one_it_was_created_with_both_count() {
    let f = Fixture::new();
    git(f.folder(), &["switch", "-q", "-c", "feat/other"]);
    commit(f.folder(), "work.txt");
    f.assert_kept("feat/other has commits");
    git(&f.repo, &["merge", "-q", "--ff-only", "feat/other"]);
    let done = f.check().unwrap();
    assert!(done.has_own_commits);
    assert_eq!(done.branch, "feat/other");

    // Something was left behind in the original branch.
    git(f.folder(), &["switch", "-q", "velox/work"]);
    commit(f.folder(), "forgotten.txt");
    git(f.folder(), &["switch", "-q", "feat/other"]);
    f.assert_kept("velox/work has commits");

    git(f.folder(), &["switch", "-q", "--detach"]);
    f.assert_kept("no branch");
}

#[test]
fn uncommitted_work_locks_and_half_done_operations_keep_it() {
    let f = Fixture::new();
    commit(f.folder(), "work.txt");
    f.merge();
    assert!(f.check().is_ok());

    let draft = f.folder().join("draft.txt");
    std::fs::write(&draft, "x").unwrap();
    f.assert_kept("uncommitted work (draft.txt)");
    std::fs::remove_file(&draft).unwrap();
    std::fs::write(f.folder().join("work.txt"), "changed").unwrap();
    f.assert_kept("uncommitted work (work.txt)");
    git(f.folder(), &["checkout", "--", "work.txt"]);

    git(&f.repo, &["worktree", "lock", &f.wt.path]);
    f.assert_kept("locked");
    git(&f.repo, &["worktree", "unlock", &f.wt.path]);

    let admin = worktree_admin_dir(f.folder()).unwrap();
    for marker in ["MERGE_HEAD", "rebase-merge", "index.lock"] {
        std::fs::write(admin.join(marker), "").unwrap();
        f.assert_kept(marker);
        std::fs::remove_file(admin.join(marker)).unwrap();
    }
    assert!(f.check().is_ok());
}

#[test]
fn git_errors_and_other_folders_are_reasons_to_keep() {
    let f = Fixture::new();
    let check = |folder: &Path| check_integrated(&f.repo, folder, None).unwrap_err();
    assert!(check(&f.repo).contains("main checkout"));
    assert!(check(&f.dir).contains("does not know it"));
    assert!(check(&f.dir.join("missing")).contains("does not know it"));
    assert!(check_integrated(&f.dir.join("missing"), f.folder(), None).is_err());

    // Without git's log there is no proof that anything was done here.
    commit(f.folder(), "work.txt");
    f.merge();
    let admin = worktree_admin_dir(f.folder()).unwrap();
    std::fs::remove_file(admin.join("logs").join("HEAD")).unwrap();
    assert!(!f.check().unwrap().has_own_commits);
}

#[test]
fn files_a_tool_rewrites_are_restored_and_the_rest_keeps_the_worktree() {
    let f = Fixture::new();
    commit(f.folder(), "work.txt");
    f.merge();
    for file in DISPOSABLE_FILES {
        std::fs::write(f.folder().join(file), "rewritten\n").unwrap();
    }
    assert!(f.check().is_ok());

    // Any other change, also in the same folder, keeps the worktree and touches nothing.
    for (file, tracked) in [(".atl/notes.md", true), (".atl/new.md", false)] {
        std::fs::write(f.folder().join(file), "mine\n").unwrap();
        f.assert_kept(file);
        assert!(restore_disposable_files(f.folder()).unwrap_err().contains(file));
        let tool_file = std::fs::read_to_string(f.folder().join(DISPOSABLE_FILES[0])).unwrap();
        assert_eq!(tool_file, "rewritten\n");
        if tracked {
            git(f.folder(), &["checkout", "--", file]);
        } else {
            std::fs::remove_file(f.folder().join(file)).unwrap();
        }
    }

    // Staged or deleted is not "merely modified".
    git(f.folder(), &["add", DISPOSABLE_FILES[1]]);
    f.assert_kept(DISPOSABLE_FILES[1]);
    git(f.folder(), &["reset", "-q"]);
    std::fs::remove_file(f.folder().join(DISPOSABLE_FILES[1])).unwrap();
    f.assert_kept(DISPOSABLE_FILES[1]);
    std::fs::write(f.folder().join(DISPOSABLE_FILES[1]), "rewritten\n").unwrap();

    restore_disposable_files(f.folder()).unwrap();
    assert!(uncommitted(f.folder()).unwrap().is_empty());
    let removed = remove_worktree(&f.wt, RemoveWorktreeMode::Delete, false, false).unwrap();
    assert!(removed.removed_worktree && removed.deleted_branch);
    assert!(!f.folder().exists());
}

#[test]
fn untracked_files_with_those_names_are_work() {
    let f = Fixture::new();
    git(&f.repo, &["rm", "-q", "-r", "--cached", ".atl"]);
    git(&f.repo, &["commit", "-q", "-m", "stop tracking"]);
    git(f.folder(), &["merge", "-q", "--ff-only", "main"]);
    std::fs::create_dir_all(f.folder().join(".atl")).unwrap();
    std::fs::write(f.folder().join(DISPOSABLE_FILES[1]), "mine\n").unwrap();
    f.assert_kept("uncommitted work");
}

#[test]
fn ignored_files_that_cannot_be_rebuilt_keep_it() {
    let f = Fixture::new();
    std::fs::write(f.repo.join(".gitignore"), "node_modules/\n.env*\n/data/\nbuild\n").unwrap();
    git(&f.repo, &["add", ".gitignore"]);
    git(&f.repo, &["commit", "-q", "-m", "ignore"]);
    git(f.folder(), &["merge", "-q", "--ff-only", "main"]);
    let write = |path: &str| {
        let path = f.folder().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "x").unwrap();
    };
    write("node_modules/pkg/index.js");
    write("packages/app/node_modules/pkg/.env");
    f.check().expect("an install brings these back");
    for path in [".env.local", "packages/app/.env", "data/dev.sqlite", "build"] {
        write(path);
        f.assert_kept("ignored files");
        std::fs::remove_file(f.folder().join(path)).unwrap();
    }
}

#[test]
fn ignored_atl_allows_only_the_two_registry_files() {
    let f = Fixture::new();
    git(&f.repo, &["rm", "-q", "-r", "--cached", ".atl"]);
    std::fs::write(f.repo.join(".gitignore"), ".atl/\n").unwrap();
    git(&f.repo, &["add", ".gitignore"]);
    git(&f.repo, &["commit", "-q", "-m", "ignore .atl"]);
    git(f.folder(), &["merge", "-q", "--ff-only", "main"]);
    let write = |path: &str| {
        let path = f.folder().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "x").unwrap();
    };
    for file in DISPOSABLE_FILES {
        write(file);
    }
    f.check().expect("ignored registry files are disposable");

    // Any other file or subfolder inside ignored .atl/ keeps the worktree.
    write(".atl/notes.md");
    f.assert_kept("ignored files");
    std::fs::remove_file(f.folder().join(".atl/notes.md")).unwrap();

    write(".atl/extra/notes.md");
    f.assert_kept("ignored files");
    std::fs::remove_dir_all(f.folder().join(".atl/extra")).unwrap();
    f.check().expect("only disposable files remain");
}

#[test]
fn finds_worktree_folders_and_their_repository() {
    let f = Fixture::new();
    let root = f.dir.join("worktrees");
    std::fs::create_dir_all(root.join("repo").join("plain")).unwrap();
    let found = worktree_folders(&root);
    assert_eq!(found.len(), 1);
    assert!(same_dir(&found[0], f.folder()));
    assert!(same_dir(&main_checkout_of(&found[0]).unwrap(), &f.repo));
    assert!(main_checkout_of(&f.repo).is_err());
    assert!(last_used(&found[0]).is_some());
    assert!(worktree_folders(&f.dir.join("missing")).is_empty());
}
