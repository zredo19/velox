use super::*;
use serde_json::json;

const IDLE_SCREEN: &str = "────────────────────\r\n❯ \r\n────────────────────\r\n";
const WORKING_SCREEN: &str =
    "────────────────────\r\n❯ \r\n────────────────────\r\n⏵⏵ esc to interrupt\r\n";
const HOUR: Duration = Duration::from_secs(60 * 60);

struct Fake {
    sessions: Mutex<Vec<SessionRecord>>,
    screen: Mutex<&'static str>,
    quiet: Mutex<Option<Duration>>,
    knows_all: AtomicBool,
    root: PathBuf,
}

impl LocalSessions for Fake {
    fn list_sessions(&self) -> Vec<SessionRecord> {
        self.sessions.lock().unwrap().clone()
    }
    fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
        Some((120, 30))
    }
    fn get_scrollback_with_pos(&self, _: &str) -> (Vec<u8>, StreamPos) {
        let bytes = self.screen.lock().unwrap().as_bytes().to_vec();
        let end_offset = bytes.len() as u64;
        (bytes, StreamPos { generation: 1, end_offset })
    }
    fn write_pty_bytes(&self, _: &str, _: &[u8]) -> VeloxResult<()> {
        Ok(())
    }
    fn is_pty_alive(&self, _: &str) -> bool {
        true
    }
    fn wake_session(&self, id: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
        Err(VeloxError::SessionNotFound(id.to_string()))
    }
    fn git_worktree_root(&self) -> String {
        self.root.to_string_lossy().into_owned()
    }
    fn sleep_session(&self, id: &str) -> VeloxResult<SessionRecord> {
        self.update_session(id, &mut |s| s.status = SessionStatus::Sleeping)
    }
    fn close_session(&self, id: &str) -> VeloxResult<()> {
        self.sessions.lock().unwrap().retain(|s| s.id != id);
        Ok(())
    }
    fn update_session(
        &self,
        id: &str,
        update: &mut dyn FnMut(&mut SessionRecord),
    ) -> VeloxResult<SessionRecord> {
        let mut sessions = self.sessions.lock().unwrap();
        let s = sessions
            .iter_mut()
            .find(|s| s.id == id)
            .ok_or_else(|| VeloxError::SessionNotFound(id.to_string()))?;
        update(s);
        Ok(s.clone())
    }
    fn quiet_for(&self, _: &str) -> Option<Duration> {
        *self.quiet.lock().unwrap()
    }
    fn knows_every_session(&self) -> bool {
        self.knows_all.load(Ordering::SeqCst)
    }
}

fn record(id: &str, cwd: &str) -> SessionRecord {
    serde_json::from_value(json!({
        "id": id, "title": id, "agentKind": "claude", "presetId": "claude-default",
        "profile": null, "cwd": cwd, "status": "idle", "agentSessionId": null,
        "pid": 1, "memoryMb": 0.0, "createdAt": "", "lastActiveAt": "", "exitCode": null
    }))
    .expect("record")
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@velox.local"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

struct Setup {
    dir: PathBuf,
    repo: PathBuf,
    fake: Arc<Fake>,
    hub: Arc<TeamHub>,
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Setup {
    /// A repository on `main` whose sessions have all been quiet for an hour.
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("velox-auto-clean-{}", Uuid::new_v4()));
        let repo = dir.join("repo");
        let root = dir.join("worktrees");
        std::fs::create_dir_all(repo.join(".atl")).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(repo.join(".atl/skill-registry.md"), "original\n").unwrap();
        std::fs::write(repo.join(".atl/notes.md"), "notes\n").unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "init"]);
        let fake = Arc::new(Fake {
            sessions: Mutex::new(vec![record("boss", &repo.to_string_lossy())]),
            screen: Mutex::new(IDLE_SCREEN),
            quiet: Mutex::new(Some(HOUR)),
            knows_all: AtomicBool::new(true),
            root,
        });
        let hub = TeamHub::new_with_backends(fake.clone(), None, TeamConfig::default());
        Self { dir, repo, fake, hub }
    }

    fn worktree(&self, branch: &str) -> WorktreeInfo {
        let root = self.fake.git_worktree_root();
        git_ops::create_worktree(&self.repo, &root, branch, "main", None).unwrap()
    }

    /// A worker of "boss" in a worktree of its own, with nothing done yet.
    fn worker(&self, id: &str) -> PathBuf {
        let wt = self.worktree(&format!("velox/{id}"));
        let folder = PathBuf::from(&wt.path);
        let mut worker = record(id, &wt.path);
        worker.spawned_by = Some("boss".to_string());
        worker.worktree = Some(wt);
        self.fake.sessions.lock().unwrap().push(worker);
        folder
    }

    /// Same, with one commit that is in `main` already.
    fn finished_worker(&self, id: &str) -> PathBuf {
        let folder = self.worker(id);
        git(&folder, &["commit", "-q", "--allow-empty", "-m", "work"]);
        git(&self.repo, &["merge", "-q", "--ff-only", &format!("velox/{id}")]);
        folder
    }

    fn update(&self, id: &str, mut update: impl FnMut(&mut SessionRecord)) {
        self.fake.update_session(id, &mut update).unwrap();
    }

    fn is_open(&self, id: &str) -> bool {
        self.fake.list_sessions().iter().any(|s| s.id == id)
    }

    fn check(&self) -> bool {
        self.hub.delete_integrated_worktrees(SystemTime::now())
    }

    fn branches(&self) -> String {
        git(&self.repo, &["branch"])
    }
}

#[tokio::test]
async fn deletes_finished_workers_and_keeps_the_rest() {
    let s = Setup::new();
    let done = s.finished_worker("done");
    let asleep = s.finished_worker("asleep");
    s.update("asleep", |w| {
        w.status = SessionStatus::Sleeping;
        w.last_active_at = (Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
    });
    let fresh = s.worker("fresh");
    let unmerged = s.worker("unmerged");
    git(&unmerged, &["commit", "-q", "--allow-empty", "-m", "work"]);
    git(&s.repo, &["branch", "feature", "velox/unmerged"]);

    assert!(s.check());
    assert!(!done.exists() && !asleep.exists());
    assert!(!s.is_open("done") && !s.is_open("asleep"));
    assert!(fresh.is_dir() && s.is_open("fresh"), "a worker that just started");
    assert!(unmerged.is_dir() && s.is_open("unmerged"), "only in a feature branch");
    let branches = s.branches();
    assert!(!branches.contains("velox/done") && !branches.contains("velox/asleep"));
    assert!(branches.contains("velox/fresh") && branches.contains("velox/unmerged"));

    assert!(!s.check(), "nothing left to delete");
}

#[tokio::test]
async fn a_worker_that_may_still_be_in_use_is_kept() {
    let s = Setup::new();
    let folder = s.finished_worker("w1");
    let original = s.fake.list_sessions().pop().unwrap();
    let assert_kept = |why: &str| {
        assert!(!s.check(), "{why}");
        assert!(folder.is_dir() && s.is_open("w1"), "{why}");
        // Kept means untouched: its agent was not stopped either.
        let restored = original.clone();
        s.update("w1", |w| *w = restored.clone());
    };

    s.update("w1", |w| w.status = SessionStatus::Blocked);
    assert_kept("waiting for an answer");
    s.update("w1", |w| w.status = SessionStatus::Starting);
    assert_kept("starting");
    s.update("w1", |w| w.keep_awake = true);
    assert_kept("always awake");
    s.update("w1", |w| w.spawned_by = None);
    assert_kept("opened by the user");
    s.update("w1", |w| w.relayed_to = Some("other".to_string()));
    assert_kept("relayed");
    s.update("w1", |w| w.active_agent = Some(AgentKind::Shell));
    assert_kept("a plain shell");
    s.update("w1", |w| {
        w.status = SessionStatus::Sleeping;
        w.last_active_at = Utc::now().to_rfc3339();
    });
    assert_kept("put to sleep a moment ago");
    s.update("w1", |w| w.status = SessionStatus::Sleeping);
    assert_kept("asleep since an unknown time");

    for quiet in [None, Some(Duration::from_secs(60))] {
        *s.fake.quiet.lock().unwrap() = quiet;
        assert_kept("active a moment ago, or not known");
    }
    *s.fake.quiet.lock().unwrap() = Some(HOUR);
    for screen in [WORKING_SCREEN, ""] {
        *s.fake.screen.lock().unwrap() = screen;
        assert_kept("working, or not known");
    }
    *s.fake.screen.lock().unwrap() = IDLE_SCREEN;

    for phase in [RelayPhase::Starting { stopped: false, kept: false }, RelayPhase::CloseOnStop] {
        s.hub.relays.lock().unwrap().insert("w1".to_string(), phase);
        assert_kept("handing over");
    }
    s.hub.relays.lock().unwrap().clear();

    s.hub
        .local_queues
        .lock()
        .unwrap()
        .insert("w1".to_string(), TargetLocalQueue::default());
    assert_kept("messages waiting");
    s.hub.local_queues.lock().unwrap().clear();

    let inside = folder.join("src").to_string_lossy().to_uppercase();
    s.fake.sessions.lock().unwrap().push(record("mine", &inside));
    assert_kept("another session in the folder");
    s.fake.close_session("mine").unwrap();

    assert!(s.check(), "nothing holds it back anymore");
    assert!(!folder.exists() && !s.is_open("w1"));
}

#[tokio::test]
async fn a_worker_outside_the_worktree_folder_is_kept() {
    let s = Setup::new();
    let elsewhere = s.dir.join("elsewhere");
    let root = elsewhere.to_string_lossy();
    let wt = git_ops::create_worktree(&s.repo, &root, "velox/far", "main", None).unwrap();
    let folder = PathBuf::from(&wt.path);
    git(&folder, &["commit", "-q", "--allow-empty", "-m", "work"]);
    git(&s.repo, &["merge", "-q", "--ff-only", "velox/far"]);
    let mut worker = record("far", &wt.path);
    worker.spawned_by = Some("boss".to_string());
    worker.worktree = Some(wt);
    s.fake.sessions.lock().unwrap().push(worker);

    assert!(!s.check());
    assert!(folder.is_dir() && s.is_open("far"));
}

#[tokio::test]
async fn files_rewritten_by_a_tool_do_not_hold_a_worker_back_but_others_do() {
    let s = Setup::new();
    let clean = s.finished_worker("clean");
    let busy = s.finished_worker("busy");
    for folder in [&clean, &busy] {
        std::fs::write(folder.join(".atl/skill-registry.md"), "rewritten\n").unwrap();
    }
    std::fs::write(busy.join(".atl/notes.md"), "mine\n").unwrap();

    // Asking for it is as strict as before.
    let err = s.hub.remove_worker("boss", "clean", false).await.unwrap_err();
    assert!(err.to_string().contains("1 uncommitted"), "{err}");

    assert!(s.check());
    assert!(!clean.exists() && !s.is_open("clean"));
    assert!(s.is_open("busy"));
    let kept = |file: &str| std::fs::read_to_string(busy.join(file)).unwrap();
    assert_eq!(kept(".atl/notes.md"), "mine\n");
    assert_eq!(kept(".atl/skill-registry.md"), "rewritten\n");
}

/// Leaves a worktree as a removal that a file in use cut short: git no longer knows it.
fn cut_short(s: &Setup, folder: &Path) {
    git(&s.repo, &["worktree", "remove", "--force", &folder.to_string_lossy()]);
    std::fs::create_dir_all(folder).unwrap();
    std::fs::write(folder.join("in-use.log"), "x").unwrap();
    std::fs::write(folder.join(".velox-removing"), "").unwrap();
}

#[tokio::test]
async fn a_removal_cut_short_is_finished_later() {
    let s = Setup::new();
    let worker = s.finished_worker("w1");
    let orphan = PathBuf::from(s.worktree("velox/orphan").path);
    cut_short(&s, &worker);
    cut_short(&s, &orphan);
    assert!(s.check());
    assert!(!worker.exists() && !orphan.exists());
    assert!(!s.is_open("w1") && !s.branches().contains("velox/w1"));
}

#[tokio::test]
async fn a_folder_marked_to_be_kept_is_kept() {
    let s = Setup::new();
    let folder = PathBuf::from(s.worktree("velox/kept").path);
    git_cleanup::mark_kept(&folder).unwrap();
    assert!(!s.hub.delete_integrated_worktrees(SystemTime::now() + HOUR * 25));
    assert!(folder.is_dir());
}

#[tokio::test]
async fn deletes_old_folders_without_a_session_and_nothing_else() {
    let s = Setup::new();
    let orphan = PathBuf::from(s.worktree("velox/orphan").path);
    let own_name = PathBuf::from(s.worktree("feat/mine").path);
    let unmerged = PathBuf::from(s.worktree("velox/unmerged").path);
    git(&unmerged, &["commit", "-q", "--allow-empty", "-m", "work"]);
    let draft = PathBuf::from(s.worktree("velox/draft").path);
    std::fs::write(draft.join("draft.txt"), "x").unwrap();
    // Opened by hand in a folder that Velox made, and asleep.
    let opened = PathBuf::from(s.worktree("velox/opened").path);
    let mut mine = record("mine", &opened.to_string_lossy());
    mine.status = SessionStatus::Sleeping;
    s.fake.sessions.lock().unwrap().push(mine);
    // Not in Velox's folder.
    let outside = s.dir.join("outside");
    let outside_arg = outside.to_string_lossy();
    git(&s.repo, &["worktree", "add", "-q", "-b", "velox/outside", &outside_arg]);
    let plain = s.fake.root.join("repo").join("plain");
    std::fs::create_dir_all(&plain).unwrap();

    assert!(!s.check(), "used in the last day");
    assert!(orphan.is_dir());
    let tomorrow = SystemTime::now() + HOUR * 25;
    s.fake.knows_all.store(false, Ordering::SeqCst);
    assert!(!s.hub.delete_integrated_worktrees(tomorrow), "the list may lack sessions");
    assert!(orphan.is_dir());

    s.fake.knows_all.store(true, Ordering::SeqCst);
    assert!(s.hub.delete_integrated_worktrees(tomorrow));
    assert!(!orphan.exists() && !own_name.exists());
    for kept in [&unmerged, &draft, &opened, &outside, &plain, &s.repo] {
        assert!(kept.is_dir(), "{}", kept.display());
    }
    let branches = s.branches();
    assert!(!branches.contains("velox/orphan"));
    assert!(branches.contains("feat/mine"), "a branch Velox did not name");
}
