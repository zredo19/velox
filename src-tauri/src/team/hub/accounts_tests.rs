use super::*;
use crate::domain::config::UsageConfig;
use crate::git::runner::{run_git, DEFAULT_GIT_TIMEOUT};
use crate::usage::UsageStatus;
use serde_json::json;

fn preset(id: &str, kind: AgentKind, profile: Option<&str>) -> AgentPreset {
    AgentPreset {
        id: id.to_string(),
        kind,
        label: id.split('-').next().unwrap().to_string(),
        profile: profile.map(str::to_string),
        description: String::new(),
        accent_color: String::new(),
        command: "agent".to_string(),
        args: vec![],
        env: HashMap::new(),
        installed: true,
    }
}

fn claude(profile: &str) -> AgentPreset {
    preset(&format!("claude-{profile}"), AgentKind::Claude, Some(profile))
}

fn in_hours(h: i64) -> String {
    (Utc::now() + chrono::Duration::hours(h)).to_rfc3339()
}

fn window(label: &str, used: f64, resets_in_hours: i64) -> UsageWindow {
    UsageWindow {
        label: label.to_string(),
        scope: if label.starts_with("5h") { WindowScope::Short } else { WindowScope::Long },
        used_percent: used,
        resets_at: Some(in_hours(resets_in_hours)),
    }
}

fn meter(id: &str, windows: Vec<UsageWindow>) -> UsageAccount {
    let (provider, profile) = id.split_once(':').unwrap();
    let kind = kind_from_word(provider).unwrap();
    UsageAccount {
        id: id.to_string(),
        provider: provider.to_string(),
        icon: kind,
        label: provider.to_string(),
        profile: Some(profile.to_string()),
        account: Some("max".to_string()),
        index: 1,
        group_size: 1,
        windows,
        status: UsageStatus::Ok,
        message: None,
        updated_at: Some(Utc::now().to_rfc3339()),
        aliases: Vec::new(),
        outdated: false,
        expired_login: None,
    }
}

/// `(used %, hours until reset)` per window.
fn candidate(
    id: &str,
    live: usize,
    weekly: Option<(f64, i64)>,
    short: Option<(f64, i64)>,
) -> Candidate {
    let start = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
    let gauge = |(used, hours): (f64, i64)| Gauge {
        used,
        resets_at: Some(start + chrono::Duration::hours(hours)),
    };
    Candidate {
        preset_id: id.to_string(),
        account: id.to_string(),
        live,
        short: short.map(gauge),
        weekly: weekly.map(gauge),
        at_least: 0.0,
    }
}

fn choose(candidates: &[Candidate]) -> (&str, AccountReason) {
    let (c, reason) = choose_account(candidates).unwrap();
    (&c.preset_id, reason)
}

#[test]
fn rules_apply_in_order() {
    use AccountReason::*;
    let low = Some((10.0, 1));
    assert!(choose_account(&[]).is_none());
    assert_eq!(choose(&[candidate("a", 9, None, None)]), ("a", OnlyAccount));
    // Much more usage left wins over fewer workers.
    let c = [candidate("a", 1, Some((1.0, 5)), low), candidate("b", 0, Some((90.0, 5)), low)];
    assert_eq!(choose(&c), ("a", MostLeft));
    // With similar usage, the busier one waits.
    let c = [candidate("a", 1, Some((12.0, 5)), low), candidate("b", 0, Some((20.0, 5)), low)];
    assert_eq!(choose(&c), ("b", FewestWorkers));
    // The fullest window counts, whichever it is.
    let c = [
        candidate("a", 0, Some((12.0, 5)), Some((50.0, 1))),
        candidate("b", 0, Some((40.0, 5)), Some((20.0, 1))),
    ];
    assert_eq!(choose(&c), ("b", MostLeft));
    // Same fullest window: the other one decides.
    let short = Some((50.0, 1));
    let c = [candidate("a", 0, Some((40.0, 5)), short), candidate("b", 0, Some((12.0, 5)), short)];
    assert_eq!(choose(&c), ("b", LowerWeekly));
    let c = [
        candidate("a", 0, Some((50.0, 5)), Some((40.0, 1))),
        candidate("b", 0, Some((50.0, 5)), Some((20.0, 1))),
    ];
    assert_eq!(choose(&c), ("b", LowerShort));
    let c = [candidate("a", 0, Some((12.0, 50)), low), candidate("b", 0, Some((12.0, 5)), low)];
    assert_eq!(choose(&c), ("b", ResetsSooner));
    let c = [candidate("b", 0, Some((12.0, 5)), low), candidate("a", 0, Some((12.0, 5)), low)];
    assert_eq!(choose(&c), ("a", Tie));
}

#[test]
fn unknown_usage_counts_as_half_used() {
    use AccountReason::*;
    let unknown = |live| candidate("a", live, None, None);
    let known = |used, live| candidate("b", live, Some((used, 5)), Some((5.0, 1)));
    assert_eq!(choose(&[unknown(0), known(5.0, 1)]), ("b", MostLeft));
    assert_eq!(choose(&[unknown(0), known(90.0, 0)]), ("a", MostLeft));
    // Nothing known: only the workers count.
    let other = candidate("b", 0, None, None);
    assert_eq!(choose(&[unknown(0), other.clone()]), ("a", Tie));
    assert_eq!(choose(&[unknown(1), other]), ("b", FewestWorkers));
    // One unknown account does not stop the others from being compared.
    let nearly_full = candidate("c", 0, Some((94.0, 5)), None);
    assert_eq!(choose(&[nearly_full, known(5.0, 1), unknown(1)]), ("b", MostLeft));
}

#[test]
fn exhausted_accounts_are_skipped_while_another_is_available() {
    use AccountReason::*;
    let full_short = candidate("a", 0, Some((1.0, 90)), Some((95.0, 1)));
    let full_weekly = candidate("b", 0, Some((100.0, 20)), Some((0.0, 1)));
    let free = candidate("c", 5, Some((94.0, 5)), None);
    let all = [full_short.clone(), full_weekly.clone(), free];
    assert_eq!(choose(&all), ("c", OthersExhausted));
    // An account with unknown usage counts as available.
    let unknown = candidate("d", 5, None, None);
    assert_eq!(choose(&[full_short.clone(), unknown]), ("d", OthersExhausted));

    assert_eq!(choose(&[full_weekly.clone(), full_short.clone()]), ("a", AllExhausted));
    // Usable only once every full window has reset.
    let both = candidate("d", 0, Some((99.0, 40)), Some((99.0, 1)));
    assert_eq!(choose(&[both, full_weekly.clone()]), ("b", AllExhausted));
    let mut no_reset = full_short;
    no_reset.short.as_mut().unwrap().resets_at = None;
    assert_eq!(choose(&[no_reset, full_weekly]), ("b", AllExhausted));
}

#[test]
fn model_groups_only_count_for_their_models() {
    let claude = [window("7d", 30.0, 9), window("7d Opus", 97.0, 9)];
    let used = |w: &[UsageWindow], model| gauge(w, WindowScope::Long, model).unwrap().used;
    assert_eq!(used(&claude, None), 30.0);
    assert_eq!(used(&claude, Some("sonnet")), 30.0);
    assert_eq!(used(&claude, Some("claude-opus-5")), 97.0);
    let agy = [window("7d Claude/GPT", 99.0, 9), window("7d Gemini", 20.0, 9)];
    assert_eq!(used(&agy, None), 20.0);
    assert_eq!(used(&agy, Some("Gemini 3 Pro")), 20.0);
    assert_eq!(used(&agy, Some("claude-sonnet")), 99.0);
    assert!(gauge(&agy, WindowScope::Short, None).is_none());
}

#[test]
fn profiles_of_one_real_account_count_once() {
    let mut first = meter("claude:a", vec![]);
    first.aliases = vec!["claude:b".to_string()];
    let mut mail = meter("agy:x", vec![]);
    mail.account = Some("Me@example.com".to_string());
    let mut mail2 = meter("agy:y", vec![]);
    mail2.account = Some("me@example.com".to_string());
    let usage = [first, mail, mail2];
    let agy = |p: &str| preset(&format!("agy-{p}"), AgentKind::Agy, Some(p));
    assert_eq!(account_key(&claude("a"), &usage), account_key(&claude("b"), &usage));
    assert_ne!(account_key(&claude("a"), &usage), account_key(&claude("c"), &usage));
    assert_eq!(account_key(&agy("x"), &usage), account_key(&agy("y"), &usage));
    let presets = [claude("a"), claude("b"), claude("c")];
    assert_eq!(agents_summary(&presets, &usage), "claude (2 accounts: a, c)");
}

#[test]
fn summary_groups_accounts_and_shows_the_fullest_window() {
    let usage = [
        meter("claude:personal", vec![window("5h", 3.0, 1), window("7d", 12.0, 9)]),
        meter("claude:trabajo", vec![window("5h", 96.2, 1), window("7d", 40.0, 9)]),
        meter("agy:solo", vec![window("7d Gemini", 7.0, 9)]),
    ];
    let mut missing = preset("opencode", AgentKind::OpenCode, None);
    missing.installed = false;
    let presets = [
        claude("personal"),
        claude("trabajo"),
        preset("agy-solo", AgentKind::Agy, Some("solo")),
        preset("codex", AgentKind::Codex, None),
        missing,
        preset("shell", AgentKind::Shell, None),
    ];
    assert_eq!(
        agents_summary(&presets, &usage),
        "claude (2 accounts: personal 12% weekly, trabajo 96% 5h), agy (1 account: solo 7% weekly), codex"
    );
}

fn session(id: &str, preset: &AgentPreset, spawned_by: Option<&str>) -> SessionRecord {
    serde_json::from_value(json!({
        "id": id, "title": id, "agentKind": preset.kind, "presetId": preset.id,
        "profile": preset.profile, "cwd": "C:\\repo", "status": "running", "agentSessionId": null,
        "pid": 1, "memoryMb": 0.0, "createdAt": "", "lastActiveAt": "", "exitCode": null,
        "spawnedBy": spawned_by
    }))
    .expect("record")
}

#[test]
fn targets_exact_kind_and_default() {
    let presets = [
        preset("agy", AgentKind::Agy, None),
        preset("agy-work", AgentKind::Agy, Some("work")),
        claude("a"),
        claude("b"),
    ];
    let caller = session("boss", &presets[3], None);
    let resolve = |req: Option<&str>, balance| {
        resolve_spawn_target(req, &caller, &presets, balance).unwrap()
    };
    let exact = |id: &str, named| SpawnTarget::Preset {
        id: id.to_string(),
        label: id.split('-').next().unwrap().to_string(),
        named,
    };
    assert_eq!(resolve(None, true), SpawnTarget::AnyAgent(AgentKind::Claude));
    assert_eq!(resolve(Some(" "), true), SpawnTarget::AnyAgent(AgentKind::Claude));
    assert_eq!(resolve(Some("claude"), true), SpawnTarget::AnyAccount(AgentKind::Claude));
    assert_eq!(resolve(Some("antigravity"), true), SpawnTarget::AnyAccount(AgentKind::Agy));
    for balance in [true, false] {
        assert_eq!(resolve(Some("Claude-A"), balance), SpawnTarget::Preset {
            id: "claude-a".into(),
            label: "claude".into(),
            named: true,
        });
        // The account without a profile shares its ID with the kind; this names it.
        assert_eq!(resolve(Some("agy-default"), balance), exact("agy", true));
        assert!(resolve_spawn_target(Some("nope"), &caller, &presets, balance).is_err());
    }
    assert_eq!(exact_preset_id("agy"), "agy-default");
    assert_eq!(exact_preset_id("agy-work"), "agy-work");
    // Switched off: as before, the caller's own preset or the first of the kind.
    assert_eq!(resolve(None, false), exact("claude-b", false));
    assert_eq!(resolve(Some("claude"), false), exact("claude-a", false));

    // An agent opened by hand in a shell tab counts; an uninstalled kind falls back.
    let mut shell = session("sh", &preset("shell", AgentKind::Shell, None), None);
    shell.active_agent = Some(AgentKind::Agy);
    let target = resolve_spawn_target(None, &shell, &presets, true).unwrap();
    assert_eq!(target, SpawnTarget::AnyAgent(AgentKind::Agy));
    let codex = session("cx", &preset("codex", AgentKind::Codex, None), None);
    let target = resolve_spawn_target(None, &codex, &presets, true).unwrap();
    assert_eq!(target, exact("codex", false));
}

/// Real git repository, fake terminals.
struct Fake {
    sessions: Mutex<Vec<SessionRecord>>,
    presets: Vec<AgentPreset>,
    cfg: Mutex<OrchestrationConfig>,
    root: PathBuf,
    fail_create: AtomicBool,
    writes: Mutex<Vec<Vec<u8>>>,
}

impl Drop for Fake {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

impl LocalSessions for Fake {
    fn list_sessions(&self) -> Vec<SessionRecord> {
        self.sessions.lock().unwrap().clone()
    }
    fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
        Some((120, 30))
    }
    fn get_scrollback_with_pos(&self, _: &str) -> (Vec<u8>, StreamPos) {
        let bytes = "──────────\r\n❯ \r\n──────────\r\n".as_bytes().to_vec();
        let end_offset = bytes.len() as u64;
        (bytes, StreamPos { generation: 1, end_offset })
    }
    fn write_pty_bytes(&self, _: &str, bytes: &[u8]) -> VeloxResult<()> {
        self.writes.lock().unwrap().push(bytes.to_vec());
        Ok(())
    }
    fn is_pty_alive(&self, _: &str) -> bool {
        true
    }
    fn wake_session(&self, id: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
        Err(VeloxError::SessionNotFound(id.to_string()))
    }
    fn create_worktree_session(
        &self,
        preset_id: &str,
        worktree: WorktreeInfo,
        title: Option<String>,
        _: u16,
        _: u16,
        extras: NewSessionExtras,
    ) -> VeloxResult<SessionRecord> {
        if self.fail_create.load(Ordering::SeqCst) {
            return Err(VeloxError::InvalidInput("no terminal".to_string()));
        }
        let preset = self.presets.iter().find(|p| p.id == preset_id).unwrap();
        let id = format!("worker-{}", Uuid::new_v4());
        let mut rec = session(&id, preset, extras.spawned_by.as_deref());
        rec.title = title.unwrap_or(id);
        rec.worktree = Some(worktree);
        self.sessions.lock().unwrap().push(rec.clone());
        Ok(rec)
    }
    fn git_worktree_root(&self) -> String {
        self.root.join("wt").to_string_lossy().into_owned()
    }
    fn list_presets(&self) -> Vec<AgentPreset> {
        self.presets.clone()
    }
    fn orchestration(&self) -> OrchestrationConfig {
        self.cfg.lock().unwrap().clone()
    }
}

/// "boss" runs on the first preset. `auto` is the auto-orchestration switch.
fn setup(presets: Vec<AgentPreset>, auto: bool) -> (Arc<Fake>, Arc<TeamHub>) {
    let root = std::env::temp_dir().join(format!("velox-accounts-{}", Uuid::new_v4()));
    let repo = root.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    for args in [
        ["init", "-b", "main"].as_slice(),
        ["config", "user.email", "test@velox.local"].as_slice(),
        ["config", "user.name", "Velox Test"].as_slice(),
        ["commit", "--allow-empty", "-m", "init"].as_slice(),
    ] {
        assert!(run_git(&repo, args, false, DEFAULT_GIT_TIMEOUT).unwrap().success);
    }
    let mut boss = session("boss", &presets[0], None);
    boss.cwd = repo.to_string_lossy().into_owned();
    let fake = Arc::new(Fake {
        sessions: Mutex::new(vec![boss]),
        presets,
        cfg: Mutex::new(OrchestrationConfig {
            auto_orchestrate: auto,
            max_workers_per_task: 6,
            ..OrchestrationConfig::default()
        }),
        root,
        fail_create: AtomicBool::new(false),
        writes: Mutex::new(Vec::new()),
    });
    let hub = TeamHub::new_with_backends(fake.clone(), None, TeamConfig::default());
    (fake, hub)
}

fn request(preset: Option<&str>, title: &str) -> SpawnSessionRequest {
    SpawnSessionRequest {
        task: "x".to_string(),
        preset: preset.map(str::to_string),
        branch: None,
        base_branch: None,
        model: None,
        effort: None,
        title: Some(title.to_string()),
        from_session_id: Some("boss".to_string()),
        from_session_query: None,
    }
}

/// Spawns `n` workers at the same time and returns how many each preset got.
async fn spawn_together(hub: &Arc<TeamHub>, n: usize) -> HashMap<String, usize> {
    let spawns = (0..n).map(|i| {
        let hub = Arc::clone(hub);
        tokio::spawn(async move { hub.spawn_session_inner(request(None, &format!("t{i}"))).await })
    });
    let mut counts = HashMap::new();
    for result in futures_util::future::join_all(spawns).await {
        *counts.entry(result.unwrap().unwrap().preset_id).or_default() += 1;
    }
    counts
}

fn reserved(hub: &TeamHub) -> usize {
    hub.spawn_tracker.lock().unwrap().reserved.len()
}

fn reason(result: &SpawnSessionResult) -> (&str, AccountReason) {
    let account = result.account.as_ref().unwrap();
    (&account.name, account.reason)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn parallel_spawns_alternate_between_accounts() {
    let (_fake, hub) = setup(vec![claude("personal"), claude("trabajo")], true);
    let counts = spawn_together(&hub, 4).await;
    assert_eq!((counts["claude-personal"], counts["claude-trabajo"]), (2, 2));
    assert_eq!(reserved(&hub), 0);

    let (_fake, hub) = setup(vec![claude("a"), claude("b"), claude("c")], true);
    let counts = spawn_together(&hub, 3).await;
    assert_eq!(counts.len(), 3, "one worker per account: {counts:?}");
}

/// The workers of a Claude leader go to whichever agent has usage left.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workers_without_an_agent_go_where_usage_is_left() {
    let agy = || preset("agy-solo", AgentKind::Agy, Some("solo"));
    let codex = || preset("codex", AgentKind::Codex, None);
    let meters = |claude_used: f64, agy_used: f64| {
        vec![
            meter("claude:a", vec![window("7d", claude_used, 20)]),
            meter("claude:b", vec![window("7d", claude_used, 20)]),
            meter("agy:solo", vec![window("7d Gemini", agy_used, 20)]),
        ]
    };
    // Codex is installed but shows no usage, so it may not be signed in: it gets nothing.
    let (_fake, hub) = setup(vec![claude("a"), claude("b"), agy(), codex()], true);
    let service = Arc::new(UsageService::new());
    hub.set_usage_service(Arc::clone(&service));
    service.publish(meters(89.0, 8.0), &UsageConfig::default());
    let counts = spawn_together(&hub, 4).await;
    assert_eq!(counts.get("agy-solo"), Some(&4), "{counts:?}");
    // A model without an agent is one of the caller's.
    let mut with_model = request(None, "model");
    with_model.model = Some("sonnet".to_string());
    let res = hub.spawn_session_inner(with_model).await.unwrap();
    assert!(res.preset_id.starts_with("claude-"), "{}", res.preset_id);

    // Closer numbers: agy fills up to where the Claude accounts are, then they share.
    let (_fake, hub) = setup(vec![claude("a"), claude("b"), agy()], true);
    let service = Arc::new(UsageService::new());
    hub.set_usage_service(Arc::clone(&service));
    service.publish(meters(30.0, 8.0), &UsageConfig::default());
    let counts = spawn_together(&hub, 4).await;
    assert_eq!(counts.get("agy-solo"), Some(&2), "{counts:?}");
    assert_eq!((counts.get("claude-a"), counts.get("claude-b")), (Some(&1), Some(&1)));

    // A kind at its limit is skipped, and a named kind is always honoured.
    let (_fake, hub) = setup(vec![claude("a"), agy()], true);
    let service = Arc::new(UsageService::new());
    hub.set_usage_service(Arc::clone(&service));
    service.publish(meters(97.0, 8.0), &UsageConfig::default());
    for title in ["one", "two"] {
        let res = hub.spawn_session_inner(request(None, title)).await.unwrap();
        assert_eq!(res.preset_id, "agy-solo");
    }
    let named = hub.spawn_session_inner(request(Some("claude"), "three")).await.unwrap();
    assert_eq!(named.preset_id, "claude-a");
}

#[test]
fn old_numbers_only_count_while_a_full_window_lasts() {
    let mut account = meter("claude:a", vec![window("7d", 100.0, 9), window("7d Opus", 40.0, 9)]);
    account.outdated = true;
    let weekly = |a: &UsageAccount| account_gauge(Some(a), WindowScope::Long, None).map(|g| g.used);
    assert_eq!(weekly(&account), Some(100.0));
    account.windows[0].used_percent = 60.0;
    assert_eq!(weekly(&account), None);
    // The full group does not stand in for the rest of the account.
    account.windows[1].used_percent = 100.0;
    assert_eq!(weekly(&account), None);
    account.outdated = false;
    assert_eq!(weekly(&account), Some(60.0));
}

#[test]
fn an_account_last_seen_nearly_full_does_not_pass_for_half_used() {
    let mut old = meter("claude:a", vec![window("7d", 92.0, 9), window("5h", 10.0, 2)]);
    assert_eq!(outdated_use(Some(&old), None), 0.0);
    old.outdated = true;
    assert_eq!(outdated_use(Some(&old), None), 92.0);
    assert_eq!(outdated_use(None, None), 0.0);

    let mut a = candidate("a", 0, None, None);
    a.at_least = outdated_use(Some(&old), None);
    let b = candidate("b", 0, Some((60.0, 9)), None);
    assert_eq!(choose(&[a.clone(), b.clone()]), ("b", AccountReason::MostLeft));
    // Low old numbers say little: the account may have been used since.
    a.at_least = 5.0;
    assert_eq!(a.used(), UNKNOWN_PERCENT);

    // The window reset since then.
    old.windows[0].used_percent = 0.0;
    old.windows[0].resets_at = None;
    assert_eq!(outdated_use(Some(&old), None), 10.0);
}

#[tokio::test]
async fn signed_out_accounts_get_no_workers_while_another_is_signed_in() {
    let home = std::env::temp_dir().join(format!("velox-signed-out-{}", Uuid::new_v4()));
    let with_dir = |name: &str, signed_in: bool| {
        let dir = home.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("settings.json"), "{}").unwrap();
        if signed_in {
            let login = r#"{"claudeAiOauth":{"accessToken":"x","expiresAt":1}}"#;
            std::fs::write(dir.join(".credentials.json"), login).unwrap();
        }
        let mut p = claude(name);
        p.env.insert("CLAUDE_CONFIG_DIR".into(), dir.to_string_lossy().into_owned());
        p
    };
    let presets = vec![with_dir("a", false), with_dir("b", true)];
    let ids = |list: Vec<&AgentPreset>| list.iter().map(|p| p.id.clone()).collect::<Vec<_>>();
    assert_eq!(ids(usable_presets(&presets, AgentKind::Claude)), ["claude-b"]);
    // Nobody signed in: any of them, so the user sees the sign-in screen.
    assert_eq!(usable_presets(&presets[..1], AgentKind::Claude).len(), 1);

    let (_fake, hub) = setup(presets, true);
    let per_account = spawn_together(&hub, 2).await;
    assert_eq!(per_account.get("claude-b"), Some(&2), "{per_account:?}");
    let _ = std::fs::remove_dir_all(&home);
}

#[tokio::test]
async fn usage_decides_and_full_accounts_are_skipped() {
    let (_fake, hub) = setup(vec![claude("a"), claude("b")], true);
    let service = Arc::new(UsageService::new());
    hub.set_usage_service(Arc::clone(&service));
    let publish = |a: f64, b: f64| {
        let meters = vec![
            meter("claude:a", vec![window("7d", a, 20)]),
            meter("claude:b", vec![window("7d", b, 10)]),
        ];
        service.publish(meters, &UsageConfig::default());
    };
    publish(60.0, 20.0);
    let first = hub.spawn_session_inner(request(None, "one")).await.unwrap();
    assert_eq!(reason(&first), ("b", AccountReason::MostLeft));
    publish(60.0, 96.0);
    for title in ["two", "three"] {
        let next = hub.spawn_session_inner(request(Some("claude"), title)).await.unwrap();
        assert_eq!(reason(&next), ("a", AccountReason::OthersExhausted));
    }
    // The user's own choice is honoured even on a full account.
    let named = hub.spawn_session_inner(request(Some("claude-b"), "four")).await.unwrap();
    assert_eq!(reason(&named), ("b", AccountReason::Requested));
    publish(99.0, 96.0);
    let last = hub.spawn_session_inner(request(None, "five")).await.unwrap();
    assert_eq!(reason(&last), ("b", AccountReason::AllExhausted));
    let account = last.account.unwrap();
    assert!(account.resets_at.is_some());
    assert!(account.summary().contains("every account of this agent is at its usage limit"));
}

#[tokio::test]
async fn manual_approval_keeps_the_account_shown_and_frees_it_when_rejected() {
    let (fake, hub) = setup(vec![claude("a"), claude("b")], false);
    let mut asked = Vec::new();
    for title in ["one", "two", "three"] {
        let res = hub.spawn_session_inner(request(None, title)).await.unwrap();
        assert_eq!(res.status, "pending");
        asked.push(res);
    }
    let presets: Vec<&str> = asked.iter().map(|r| r.preset_id.as_str()).collect();
    assert_eq!(presets, ["claude-a", "claude-b", "claude-a"]);
    assert_eq!(fake.list_sessions().len(), 1, "nothing runs before approval");

    // A failed start leaves the request pending, still holding its place.
    fake.fail_create.store(true, Ordering::SeqCst);
    assert!(hub.respond_spawn_request(&asked[1].request_id, true).await.is_err());
    assert_eq!(reserved(&hub), 3);
    fake.fail_create.store(false, Ordering::SeqCst);

    let ticket = hub.respond_spawn_request(&asked[1].request_id, true).await.unwrap();
    assert_eq!(ticket.preset_id, "claude-b");
    assert_eq!(ticket.account.unwrap().name, "b");
    assert_eq!(fake.list_sessions().last().unwrap().preset_id, "claude-b");

    for i in [0, 2] {
        hub.respond_spawn_request(&asked[i].request_id, false).await.unwrap();
    }
    assert_eq!(reserved(&hub), 0);
    let next = hub.spawn_session_inner(request(None, "four")).await.unwrap();
    assert_eq!(reason(&next), ("a", AccountReason::FewestWorkers));

    hub.spawn_requests.lock().unwrap().last_mut().unwrap().created_instant =
        Instant::now() - SPAWN_REQUEST_EXPIRY - Duration::from_secs(5);
    hub.list_spawn_requests();
    assert_eq!(reserved(&hub), 0, "an expired request frees its account");
}

#[tokio::test]
async fn a_failed_automatic_spawn_frees_its_account() {
    let (fake, hub) = setup(vec![claude("a"), claude("b")], true);
    fake.fail_create.store(true, Ordering::SeqCst);
    assert!(hub.spawn_session_inner(request(None, "one")).await.is_err());
    assert_eq!(reserved(&hub), 0);
}

#[tokio::test]
async fn single_accounts_and_the_switch_off_behave_as_before() {
    let (_fake, hub) = setup(vec![preset("claude", AgentKind::Claude, None)], true);
    for (req, title) in [(None, "one"), (Some("claude"), "two")] {
        let res = hub.spawn_session_inner(request(req, title)).await.unwrap();
        assert_eq!((res.preset_id.as_str(), res.account), ("claude", None));
    }

    // Off: the caller's own account every time.
    let (fake, hub) = setup(vec![claude("b"), claude("a")], true);
    fake.cfg.lock().unwrap().balance_accounts = false;
    for title in ["one", "two"] {
        let res = hub.spawn_session_inner(request(None, title)).await.unwrap();
        assert_eq!((res.preset_id.as_str(), res.account), ("claude-b", None));
    }
}

/// The first prompt quotes a GitHub issue: a shell would run it.
#[tokio::test]
async fn a_first_prompt_waits_while_the_tab_is_a_plain_shell() {
    let (fake, hub) = setup(vec![claude("a")], true);
    let set_agent = |kind| fake.sessions.lock().unwrap()[0].active_agent = Some(kind);
    set_agent(AgentKind::Shell);
    let tab = fake.list_sessions().remove(0);
    hub.queue_initial_prompt(&tab, "issue #1", "bug; echo pwned".to_string());
    tokio::time::sleep(LOCAL_QUEUE_POLL_INTERVAL * 3).await;
    assert!(fake.writes.lock().unwrap().is_empty());

    set_agent(AgentKind::Claude);
    let deadline = Instant::now() + Duration::from_secs(3);
    while fake.writes.lock().unwrap().is_empty() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    let writes = fake.writes.lock().unwrap();
    assert!(writes.first().is_some_and(|w| w.starts_with(b"\x1b[200~")));
}
