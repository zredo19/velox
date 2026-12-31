use super::*;

#[path = "account_relay_tests.rs"]
mod account_relay;

const PROMPT_READY: &str = "────────────────────\r\n❯ \r\n────────────────────\r\n";
const PERMISSION_MENU: &str = "Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n";

struct FakeSessions {
    sessions: Mutex<Vec<SessionRecord>>,
    writes: Mutex<HashMap<String, Vec<u8>>>,
    /// Sessions whose terminal takes no input.
    broken: Mutex<HashSet<String>>,
    /// Sessions where the user has unsent text.
    typing: Mutex<HashSet<String>>,
    /// Sessions whose agent shows a menu.
    in_menu: Mutex<HashSet<String>>,
    /// Pastes into the fresh session that its agent, still loading, will drop.
    dropped_pastes: Mutex<usize>,
    cfg: Mutex<OrchestrationConfig>,
    presets: Mutex<Vec<AgentPreset>>,
    dir: PathBuf,
}

fn record(id: &str, title: &str) -> SessionRecord {
    serde_json::from_value(json!({
        "id": id, "title": title, "agentKind": "claude", "presetId": "claude-default",
        "profile": null, "cwd": "C:\\repo", "status": "running", "agentSessionId": null,
        "pid": 1, "memoryMb": 0.0, "createdAt": "", "lastActiveAt": "", "exitCode": null
    }))
    .expect("record")
}

impl LocalSessions for FakeSessions {
    fn list_sessions(&self) -> Vec<SessionRecord> {
        self.sessions.lock().unwrap().clone()
    }
    fn pty_size(&self, _: &str) -> Option<(u16, u16)> {
        Some((120, 30))
    }
    fn get_scrollback_with_pos(&self, id: &str) -> (Vec<u8>, StreamPos) {
        let in_menu = self.in_menu.lock().unwrap().contains(id);
        let screen = if in_menu { PERMISSION_MENU } else { PROMPT_READY };
        let bytes = screen.as_bytes().to_vec();
        let end_offset = bytes.len() as u64;
        (bytes, StreamPos { generation: 1, end_offset })
    }
    fn write_pty_bytes(&self, id: &str, data: &[u8]) -> VeloxResult<()> {
        if self.broken.lock().unwrap().contains(id) {
            return Err(VeloxError::InvalidInput("terminal is gone".to_string()));
        }
        let mut dropped = self.dropped_pastes.lock().unwrap();
        if id == "fresh-1" && *dropped > 0 && data.starts_with(b"\x1b[200~") {
            *dropped -= 1;
            return Ok(());
        }
        self.writes
            .lock()
            .unwrap()
            .entry(id.to_string())
            .or_default()
            .extend_from_slice(data);
        Ok(())
    }
    fn is_pty_alive(&self, _: &str) -> bool {
        true
    }
    fn user_is_typing(&self, id: &str) -> bool {
        self.typing.lock().unwrap().contains(id)
    }
    fn wake_session(&self, id: &str, _: u16, _: u16) -> VeloxResult<SessionRecord> {
        Err(VeloxError::SessionNotFound(id.to_string()))
    }
    fn orchestration(&self) -> OrchestrationConfig {
        self.cfg.lock().unwrap().clone()
    }
    fn list_presets(&self) -> Vec<AgentPreset> {
        self.presets.lock().unwrap().clone()
    }
    fn create_successor(
        &self,
        id: &str,
        title: String,
        preset_id: Option<&str>,
        _: u16,
        _: u16,
    ) -> VeloxResult<SessionRecord> {
        let old = self.list_sessions().into_iter().find(|s| s.id == id).unwrap();
        let mut new = record("fresh-1", &title);
        new.preset_id = preset_id.unwrap_or(&old.preset_id).to_string();
        new.spawned_by = old.spawned_by;
        new.launch_options = old.launch_options;
        self.sessions.lock().unwrap().push(new.clone());
        Ok(new)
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
    fn handoffs_dir(&self) -> PathBuf {
        self.dir.clone()
    }
}

/// "boss" leads "w1"; the switch is on.
fn setup() -> (Arc<FakeSessions>, Arc<TeamHub>) {
    let mut worker = record("w1", "Worker");
    worker.spawned_by = Some("boss".to_string());
    let fake = Arc::new(FakeSessions {
        sessions: Mutex::new(vec![record("boss", "Boss"), worker]),
        writes: Mutex::new(HashMap::new()),
        broken: Mutex::new(HashSet::new()),
        typing: Mutex::new(HashSet::new()),
        in_menu: Mutex::new(HashSet::new()),
        dropped_pastes: Mutex::new(0),
        cfg: Mutex::new(OrchestrationConfig {
            auto_orchestrate: true,
            relay_tokens: 1000,
            ..OrchestrationConfig::default()
        }),
        presets: Mutex::new(Vec::new()),
        dir: std::env::temp_dir().join(format!("velox-relay-test-{}", Uuid::new_v4())),
    });
    let hub = TeamHub::new_with_backends(fake.clone(), None, TeamConfig::default());
    hub.set_session_leader("w1", Some("boss")).unwrap();
    tokio::spawn(submit_first_prompt(Arc::downgrade(&fake), Arc::downgrade(&hub)));
    (fake, hub)
}

/// The agent of the fresh session: its hook reports the first prompt that reaches it.
async fn submit_first_prompt(
    fake: std::sync::Weak<FakeSessions>,
    hub: std::sync::Weak<TeamHub>,
) {
    while let (Some(fake), Some(hub)) = (fake.upgrade(), hub.upgrade()) {
        let text = written(&fake, "fresh-1");
        if let Some(start) = text.find("[Velox") {
            hub.handle_hook_event("fresh-1", "claude", &prompt_event(&text[start..]));
            return;
        }
        drop((fake, hub));
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn handoff_text(fake: &FakeSessions) -> String {
    let file = std::fs::read_dir(&fake.dir)
        .unwrap()
        .flatten()
        .map(|f| f.path())
        .find(|p| p.extension().is_some_and(|e| e == "md"))
        .expect("handoff file");
    std::fs::read_to_string(file).unwrap()
}

fn written(fake: &FakeSessions, id: &str) -> String {
    String::from_utf8_lossy(fake.writes.lock().unwrap().get(id).map_or(&[][..], |v| v)).into_owned()
}

fn session(fake: &FakeSessions, id: &str) -> SessionRecord {
    fake.list_sessions().into_iter().find(|s| s.id == id).unwrap()
}

fn is_open(fake: &FakeSessions, id: &str) -> bool {
    fake.list_sessions().iter().any(|s| s.id == id)
}

async fn wait_for(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(8);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

fn prompt_event(prompt: &str) -> Value {
    json!({ "hook_event_name": "UserPromptSubmit", "prompt": prompt })
}

#[tokio::test]
async fn policy_reaches_leaders_only_for_real_requests_and_only_while_on() {
    let (fake, hub) = setup();
    let reply = hub
        .handle_hook_event("boss", "claude", &prompt_event("Rediseña la app"))
        .expect("policy");
    let text = reply["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
    assert_eq!(reply["hookSpecificOutput"]["hookEventName"], "UserPromptSubmit");
    assert!(text.contains("At most 3 live workers (1 now)"));
    assert!(text.contains("Ask for permission to push"));

    let pasted = "<pasted_content id=\"cc68\">\nmira este error\n</pasted_content>";
    assert!(hub.handle_hook_event("boss", "claude", &prompt_event(pasted)).is_some());

    for prompt in [
        "/clear",
        "[Velox · mensaje de \"Worker\" (w1)]\nlisto",
        "\n<pasted_content id=\"cc68\">\n[Velox · mensaje de \"Worker\" (w1)]\nlisto\n</pasted_content>",
        "  ",
    ] {
        assert_eq!(hub.handle_hook_event("boss", "claude", &prompt_event(prompt)), None, "{prompt}");
    }
    assert_eq!(hub.handle_hook_event("w1", "claude", &prompt_event("hola")), None);
    assert_eq!(hub.handle_hook_event("ghost", "claude", &prompt_event("hola")), None);

    fake.cfg.lock().unwrap().auto_orchestrate = false;
    assert_eq!(hub.handle_hook_event("boss", "claude", &prompt_event("hola")), None);
}

#[tokio::test]
async fn claude_gets_the_whole_policy_once_per_conversation_and_again_after_a_compaction() {
    let (fake, hub) = setup();
    std::fs::create_dir_all(&fake.dir).unwrap();
    let path = fake.dir.join("policy.jsonl");
    let ask = |conversation: &str| {
        let event = json!({
            "hook_event_name": "UserPromptSubmit",
            "prompt": "sigue",
            "session_id": conversation,
            "transcript_path": path,
        });
        let reply = hub.handle_hook_event("boss", "claude", &event).expect("a note");
        reply["hookSpecificOutput"]["additionalContext"].as_str().unwrap().to_string()
    };
    let is_whole = |text: &str| text.contains("You are the leader of every worker you spawn");

    // Claude creates the transcript after its first prompt.
    assert!(is_whole(&ask("c1")));
    std::fs::write(&path, "{\"type\":\"user\"}\n").unwrap();
    let short = ask("c1");
    assert!(!is_whole(&short));
    assert!(short.contains("At most 3 live workers (1 now)"));
    assert!(short.contains("Never push"));

    let mut log = std::fs::read_to_string(&path).unwrap();
    log.push_str("{\"type\":\"system\",\"subtype\":\"compact_boundary\"}\n");
    std::fs::write(&path, &log).unwrap();
    assert!(is_whole(&ask("c1")));
    log.push_str(&"{\"type\":\"assistant\"}\n".repeat(4));
    std::fs::write(&path, &log).unwrap();
    assert!(!is_whole(&ask("c1")));

    assert!(is_whole(&ask("c2")), "another conversation after /clear");
    assert!(!is_whole(&ask("c2")));
    std::fs::remove_file(&path).unwrap();
    assert!(is_whole(&ask("c2")), "unreadable transcript");
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn agy_gets_the_policy_once_per_prompt() {
    let (_, hub) = setup();
    let event = |p: &str| json!({ "hookEventName": "PreInvocation", "lastUserInput": p });
    let first = hub.handle_hook_event("boss", "agy", &event("uno")).expect("policy");
    assert!(first["injectSteps"][0]["systemMessage"]["systemMessage"].is_string());
    assert_eq!(hub.handle_hook_event("boss", "agy", &event("uno")), None);
    assert!(hub.handle_hook_event("boss", "agy", &event("dos")).is_some());
}

#[test]
fn context_tokens_reads_claude_and_agy_and_resets_on_compaction() {
    let claude = r#"{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":4,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":6}}}"#;
    let side = r#"{"type":"assistant","isSidechain":true,"message":{"usage":{"input_tokens":9,"output_tokens":9}}}"#;
    assert_eq!(context_tokens(&format!("{claude}\n{side}\n")), Some(1110));
    let boundary = r#"{"type":"system","subtype":"compact_boundary"}"#;
    assert_eq!(context_tokens(&format!("{claude}\n{boundary}\n")), None);
    let agy = r#"{"type":"PLANNER_RESPONSE","input_tokens":2,"cache_read_tokens":50,"output_tokens":7}"#;
    assert_eq!(context_tokens(agy), Some(59));
    assert_eq!(context_tokens(""), None);
}

#[tokio::test]
async fn stop_asks_for_a_relay_only_over_the_limit() {
    let (fake, hub) = setup();
    std::fs::create_dir_all(&fake.dir).unwrap();
    let path = fake.dir.join("t.jsonl");
    let usage = |n: u64| {
        json!({ "type": "assistant", "message": { "usage": { "input_tokens": n, "output_tokens": 1 } } })
            .to_string()
    };
    let stop = |extra: Value| {
        let mut e = json!({ "hook_event_name": "Stop", "transcript_path": path });
        e.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        e
    };
    std::fs::write(&path, usage(500)).unwrap();
    assert_eq!(hub.handle_hook_event("boss", "claude", &stop(json!({}))), None);

    std::fs::write(&path, usage(1500)).unwrap();
    let ask = hub.handle_hook_event("boss", "claude", &stop(json!({}))).expect("relay request");
    assert_eq!(ask["decision"], "block");
    assert!(ask["reason"].as_str().unwrap().contains("velox relay --file"));
    let agy = hub.handle_hook_event("boss", "agy", &stop(json!({"terminationReason": "NO_TOOL_CALL"})));
    assert_eq!(agy.unwrap()["decision"], "continue");

    for quiet in [
        json!({ "stop_hook_active": true }),
        json!({ "terminationReason": "USER_CANCELED" }),
        json!({ "fullyIdle": false }),
        json!({ "background_tasks": [{ "id": "x" }] }),
    ] {
        assert_eq!(hub.handle_hook_event("boss", "claude", &stop(quiet.clone())), None, "{quiet}");
    }
    fake.cfg.lock().unwrap().relay_tokens = 0;
    assert_eq!(hub.handle_hook_event("boss", "claude", &stop(json!({}))), None);
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn relaying_a_leader_moves_workers_and_redirects_messages() {
    let (fake, hub) = setup();
    hub.start_relay("boss", "# Estado\nseguir con T2").expect("relay");
    assert!(hub.start_relay("boss", "otra vez").is_err(), "only one relay at a time");
    // The old session ends its turn while the fresh one is starting.
    let stop = json!({ "hook_event_name": "Stop" });
    assert_eq!(hub.handle_hook_event("boss", "claude", &stop), None);

    wait_for("old session closed", || !is_open(&fake, "boss")).await;

    let new = session(&fake, "fresh-1");
    assert_eq!(new.title, "Boss");
    assert_eq!(new.relayed_from, ["boss"]);
    assert_eq!(session(&fake, "w1").spawned_by.as_deref(), Some("fresh-1"));
    let graph = hub.session_graph_snapshot();
    let worker = graph.nodes.iter().find(|n| n.session_id == "w1").unwrap();
    assert_eq!(worker.leader_id.as_deref(), Some("fresh-1"));

    let prompt = written(&fake, "fresh-1");
    assert!(prompt.contains("relevo de contexto"));
    // A long paste can arrive cut, so everything else is in the file.
    assert!(prompt.len() < 600, "{} bytes", prompt.len());
    let text = handoff_text(&fake);
    assert!(text.contains("\"Worker\" (id w1") && text.contains("auto-orchestration]"));
    // Fresh sessions used to spend most of their context re-reading whole project documents.
    assert!(text.contains("do not rebuild the old context") && text.contains("line range"));
    let request = relay_request_text(200_000, 200_000, false);
    assert!(request.contains("without opening anything else") && request.contains("line range"));
    assert!(request.contains("closes this one"));
    let handoff = std::fs::read_dir(&fake.dir).unwrap().next().unwrap().unwrap().path();
    assert!(prompt.contains(&*handoff.to_string_lossy()));
    assert!(text.contains("seguir con T2"));

    // The worker still knows its leader by the old ID.
    let receipt = hub
        .send_local_message_inner(SendLocalMessageRequest {
            to: "boss".to_string(),
            text: "terminé".to_string(),
            from_session_id: Some("w1".to_string()),
            from_session_query: None,
        })
        .await
        .unwrap();
    assert_eq!(receipt.to_session_id, "fresh-1");
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn relaying_a_worker_keeps_its_role_and_tells_the_leader() {
    let (fake, hub) = setup();
    let folder = fake.dir.join("worktree");
    std::fs::create_dir_all(&folder).unwrap();
    let worktree = WorktreeInfo {
        repo_root: "C:\\repo".to_string(),
        path: folder.to_string_lossy().into_owned(),
        branch: "velox/w1".to_string(),
        base_branch: "main".to_string(),
    };
    fake.update_session("w1", &mut |s| s.worktree = Some(worktree.clone())).unwrap();
    hub.start_relay("w1", "resumen").expect("relay");
    wait_for("leader notice", || written(&fake, "boss").contains("Aviso de relevo")).await;

    let new = session(&fake, "fresh-1");
    assert_eq!(new.spawned_by.as_deref(), Some("boss"));
    assert_eq!(session(&fake, "w1").spawned_by, None);
    assert_eq!(hub.handle_hook_event("fresh-1", "claude", &prompt_event("hola")), None);
    let text = handoff_text(&fake);
    assert!(text.contains("velox msg \"boss\"") && !text.contains("auto-orchestration]"));

    // Still in its turn: it closes when that ends, once.
    let old = session(&fake, "w1");
    assert!(is_live_status(old.status));
    assert_eq!((old.title.as_str(), new.title.as_str()), ("Worker (anterior)", "Worker"));
    assert_eq!(old.relayed_to.as_deref(), Some("fresh-1"));
    hub.handle_hook_event("w1", "claude", &json!({ "hook_event_name": "Stop" }));
    wait_for("worker closed", || !is_open(&fake, "w1")).await;
    assert_eq!(hub.relay_phase("w1"), None);

    // The worktree went to the fresh session, and closing the old one deleted no files.
    assert_eq!(session(&fake, "fresh-1").worktree, Some(worktree));
    assert!(folder.is_dir());
    let handoffs = std::fs::read_dir(&fake.dir).unwrap().flatten();
    assert_eq!(handoffs.filter(|f| f.path().extension().is_some_and(|e| e == "md")).count(), 1);
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn a_handoff_that_cannot_be_delivered_keeps_the_old_session() {
    let (fake, hub) = setup();
    fake.broken.lock().unwrap().insert("fresh-1".to_string());
    hub.start_relay("boss", "resumen").expect("relay");
    let stop = json!({ "hook_event_name": "Stop" });
    hub.handle_hook_event("boss", "claude", &stop);
    wait_for("failure notice", || written(&fake, "boss").contains("El relevo de contexto falló"))
        .await;

    let old = session(&fake, "boss");
    assert_eq!((old.title.as_str(), old.relayed_to), ("Boss", None));
    assert!(session(&fake, "fresh-1").relayed_from.is_empty());
    assert_eq!(session(&fake, "w1").spawned_by.as_deref(), Some("boss"));
    assert_eq!(hub.relay_phase("boss"), Some(RelayPhase::Failed));
    hub.handle_hook_event("boss", "claude", &stop);
    tokio::time::sleep(CLOSE_AFTER_STOP + Duration::from_millis(500)).await;
    assert!(is_live_status(session(&fake, "boss").status), "nothing closes it later");
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn a_handoff_the_agent_dropped_is_typed_again() {
    let (fake, hub) = setup();
    *fake.dropped_pastes.lock().unwrap() = 1;
    hub.handle_hook_event("boss", "claude", &prompt_event("sigue"));
    hub.start_relay("boss", "resumen").expect("relay");
    hub.handle_hook_event("boss", "claude", &json!({ "hook_event_name": "Stop" }));
    wait_for("old session closed", || !is_open(&fake, "boss")).await;
    assert_eq!(written(&fake, "fresh-1").matches("relevo de contexto").count(), 1);
    assert_eq!(session(&fake, "fresh-1").relayed_from, ["boss"]);
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn a_handoff_confirmed_late_is_not_typed_again() {
    let (fake, hub) = setup();
    *fake.dropped_pastes.lock().unwrap() = 5;
    hub.handle_hook_event("boss", "claude", &prompt_event("sigue"));
    hub.start_relay("boss", "resumen").expect("relay");
    hub.handle_hook_event("boss", "claude", &json!({ "hook_event_name": "Stop" }));
    wait_for("first attempt", || *fake.dropped_pastes.lock().unwrap() < 5).await;
    fake.typing.lock().unwrap().insert("fresh-1".to_string());
    tokio::time::sleep(HANDOFF_RECEIPT_TIMEOUT + Duration::from_millis(300)).await;
    let typed = *fake.dropped_pastes.lock().unwrap();

    let handoff = std::fs::read_dir(&fake.dir)
        .unwrap()
        .flatten()
        .map(|f| f.file_name().to_string_lossy().into_owned())
        .find(|name| name.ends_with(".md"))
        .expect("handoff file");
    hub.handle_hook_event("fresh-1", "claude", &prompt_event(&handoff));
    fake.typing.lock().unwrap().clear();
    wait_for("old session closed", || !is_open(&fake, "boss")).await;
    assert_eq!(*fake.dropped_pastes.lock().unwrap(), typed);
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn a_handoff_that_never_arrives_keeps_the_old_session() {
    let (fake, hub) = setup();
    *fake.dropped_pastes.lock().unwrap() = usize::MAX;
    hub.handle_hook_event("boss", "claude", &prompt_event("sigue"));
    hub.start_relay("boss", "resumen").expect("relay");
    hub.handle_hook_event("boss", "claude", &json!({ "hook_event_name": "Stop" }));
    wait_for("failure notice", || written(&fake, "boss").contains("El relevo de contexto falló"))
        .await;
    assert_eq!(hub.relay_phase("boss"), Some(RelayPhase::Failed));
    assert_eq!(session(&fake, "boss").relayed_to, None);
    assert_eq!(session(&fake, "w1").spawned_by.as_deref(), Some("boss"));
    assert_eq!(session(&fake, "fresh-1").status, SessionStatus::Sleeping);
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn the_old_session_is_not_closed_if_the_fresh_one_is_gone() {
    let (fake, hub) = setup();
    hub.start_relay("boss", "resumen").expect("relay");
    wait_for("roles moved", || {
        hub.relay_phase("boss") == Some(RelayPhase::CloseOnStop)
    })
    .await;
    fake.close_session("fresh-1").unwrap();
    hub.handle_hook_event("boss", "claude", &json!({ "hook_event_name": "Stop" }));
    wait_for("old session asleep", || {
        session(&fake, "boss").status == SessionStatus::Sleeping
    })
    .await;
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn old_ids_reach_the_last_session_of_a_chain_after_a_restart() {
    let (fake, hub) = setup();
    // "boss" took over from two earlier sessions; the worker still has the ID of the first one.
    let first = "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let second = "22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    fake.update_session("boss", &mut |s| s.relayed_from = vec![first.into(), second.into()])
        .unwrap();
    fake.update_session("w1", &mut |s| s.spawned_by = Some(first.into())).unwrap();
    hub.start_relay("boss", "resumen").expect("relay");
    hub.handle_hook_event("boss", "claude", &json!({ "hook_event_name": "Stop" }));
    wait_for("old session closed", || !is_open(&fake, "boss")).await;

    // Restart: only what was written to disk is left.
    let path = fake.dir.join("sessions.json");
    crate::session::store::save_sessions_to(&path, &fake.list_sessions()).unwrap();
    let (restarted, hub) = setup();
    *restarted.sessions.lock().unwrap() =
        crate::session::store::load_sessions_from(&path).unwrap();

    for old_id in ["boss", first, second, "11111111", "22222222-BBBB"] {
        let target = hub.resolve_message_target(old_id).await.expect(old_id);
        assert_eq!(target.id, "fresh-1", "{old_id}");
    }
    for unknown in ["1111", "33333333"] {
        assert!(hub.resolve_message_target(unknown).await.is_err(), "{unknown}");
    }
    let sessions = restarted.list_sessions();
    let workers = hub.workers_of("fresh-1", &sessions);
    assert_eq!(workers.len(), 1, "its worker is still its own");
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn messages_already_waiting_for_the_old_session_reach_the_fresh_one() {
    let (fake, hub) = setup();
    hub.set_relay_phase("boss", Some(RelayPhase::Starting { stopped: true, kept: false }));
    let (done_tx, done_rx) = oneshot::channel();
    let waiting = QueuedLocalMessage {
        message_id: "m1".to_string(),
        from_session_id: Some("w1".to_string()),
        from_title: "Worker".to_string(),
        to_session_id: "boss".to_string(),
        to_title: "Boss".to_string(),
        payload: "avance importante".to_string(),
        preview: "avance".to_string(),
        woke_up: false,
        waiting_after_wake: false,
        enqueued_at: Instant::now(),
        agent_only: false,
        done_tx: Some(done_tx),
    };
    hub.local_queues.lock().unwrap().insert(
        "boss".to_string(),
        TargetLocalQueue {
            pending: VecDeque::from([waiting]),
            worker_running: true,
        },
    );
    let drain = tokio::spawn(Arc::clone(&hub).drain_local_queue("boss".to_string()));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(written(&fake, "boss"), "", "held during the handover");

    let mut fresh = record("fresh-1", "Boss");
    fresh.relayed_from = vec!["boss".to_string()];
    fake.sessions.lock().unwrap().push(fresh);
    fake.close_session("boss").unwrap();
    hub.set_relay_phase("boss", None);
    done_rx.await.unwrap().unwrap();
    drain.await.unwrap();
    assert!(written(&fake, "fresh-1").contains("avance importante"));
}

#[tokio::test]
async fn a_message_waits_while_the_user_writes_and_never_times_out() {
    let (fake, hub) = setup();
    fake.typing.lock().unwrap().insert("boss".to_string());
    let (done_tx, done_rx) = oneshot::channel();
    let expired = Instant::now().checked_sub(LOCAL_QUEUE_TIMEOUT).unwrap();
    let waiting = |id: &str, done_tx| QueuedLocalMessage {
        message_id: id.to_string(),
        from_session_id: Some("w1".to_string()),
        from_title: "Worker".to_string(),
        to_session_id: "boss".to_string(),
        to_title: "Boss".to_string(),
        payload: format!("avance {id}"),
        preview: "avance".to_string(),
        woke_up: false,
        waiting_after_wake: false,
        enqueued_at: expired,
        agent_only: false,
        done_tx,
    };
    hub.local_queues.lock().unwrap().insert(
        "boss".to_string(),
        TargetLocalQueue {
            pending: VecDeque::from([waiting("m1", None), waiting("m2", Some(done_tx))]),
            worker_running: true,
        },
    );
    let drain = tokio::spawn(Arc::clone(&hub).drain_local_queue("boss".to_string()));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(written(&fake, "boss"), "", "nothing is typed over the user's text");
    let recent = hub.local_queues.lock().unwrap()["boss"]
        .pending
        .iter()
        .all(|m| m.enqueued_at.elapsed() < LOCAL_QUEUE_TIMEOUT);
    assert!(recent, "the ones behind the first do not time out either");

    fake.typing.lock().unwrap().clear();
    done_rx.await.unwrap().unwrap();
    drain.await.unwrap();
    assert!(written(&fake, "boss").contains("avance m1"));
}

#[tokio::test]
async fn a_handoff_is_not_typed_into_a_menu_that_opened_while_the_user_wrote() {
    let (fake, hub) = setup();
    fake.typing.lock().unwrap().insert("boss".to_string());
    let typing = {
        let (hub, boss) = (Arc::clone(&hub), session(&fake, "boss"));
        tokio::spawn(async move {
            hub.type_handoff(&boss, AgentKind::Claude, "lee el relevo".to_string())
                .await
        })
    };
    tokio::time::sleep(Duration::from_millis(300)).await;
    fake.in_menu.lock().unwrap().insert("boss".to_string());
    fake.typing.lock().unwrap().clear();
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert_eq!(written(&fake, "boss"), "", "its Enter would answer the menu");

    fake.in_menu.lock().unwrap().clear();
    typing.await.unwrap().unwrap();
    assert!(written(&fake, "boss").contains("lee el relevo"));
}

#[tokio::test]
async fn relay_is_refused_while_off() {
    let (fake, hub) = setup();
    fake.cfg.lock().unwrap().auto_orchestrate = false;
    assert!(hub.start_relay("boss", "x").is_err());
    assert_eq!(fake.list_sessions().len(), 2);
}

#[tokio::test]
async fn limits_are_per_leader_and_configurable_and_workers_cannot_spawn() {
    let (fake, hub) = setup();
    let add = |id: &str| {
        let mut w = record(id, id);
        w.spawned_by = Some("boss".to_string());
        fake.sessions.lock().unwrap().push(w);
    };
    let check = |spawner: &str| {
        let tracker = hub.spawn_tracker.lock().unwrap();
        hub.spawn_limit_error(&tracker, &fake.list_sessions(), spawner)
    };
    add("w2");
    assert_eq!(check("boss"), None);
    *hub.spawn_tracker.lock().unwrap().in_flight.entry("boss".into()).or_default() += 1;
    assert!(check("boss").unwrap().contains("(3/3)"), "a spawn in progress counts");
    assert_eq!(check("other"), None);

    // Raising it past the global maximum works too.
    for i in 3..8 {
        add(&format!("w{i}"));
    }
    fake.cfg.lock().unwrap().max_workers_per_task = 10;
    assert_eq!(check("boss"), None);

    let req = |from: &str, effort: Option<&str>| SpawnSessionRequest {
        task: "x".to_string(),
        preset: None,
        branch: None,
        base_branch: None,
        model: None,
        effort: effort.map(str::to_string),
        title: None,
        from_session_id: Some(from.to_string()),
        from_session_query: None,
    };
    let err = hub.spawn_session_inner(req("w1", None)).await.unwrap_err();
    assert!(err.to_string().contains("Workers cannot spawn"));
    let err = hub.spawn_session_inner(req("boss", Some("turbo"))).await.unwrap_err();
    assert!(err.to_string().contains("Invalid effort"));
}

#[tokio::test]
async fn a_leader_only_puts_its_own_workers_to_sleep() {
    let (fake, hub) = setup();
    fake.sessions.lock().unwrap().push(record("mine", "Personal"));
    assert!(hub.sleep_worker("boss", "Personal").await.is_err());
    assert_eq!(hub.sleep_worker("boss", "Worker").await.unwrap(), "Worker");
    assert_eq!(session(&fake, "w1").status, SessionStatus::Sleeping);
    assert!(is_live_status(session(&fake, "mine").status));
}

#[tokio::test]
async fn a_leader_deletes_its_own_workers_without_losing_work() {
    let (fake, hub) = setup();
    let root = std::env::temp_dir().join(format!("velox-remove-test-{}", Uuid::new_v4()));
    let repo = root.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    let git = |dir: &Path, args: &[&str]| {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@velox.local"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    let wt_root = root.join("worktrees");
    let attach = |id: &str, branch: &str| {
        let wt = git_ops::create_worktree(&repo, wt_root.to_str().unwrap(), branch, "main", None)
            .unwrap();
        let path = PathBuf::from(&wt.path);
        fake.update_session(id, &mut |s| {
            s.cwd = wt.path.clone();
            s.worktree = Some(wt.clone());
        })
        .unwrap();
        path
    };

    fake.sessions.lock().unwrap().push(record("mine", "Personal"));
    assert!(hub.remove_worker("boss", "Personal", true).await.is_err(), "not its worker");

    // Uncommitted files: refused, and the worker keeps running.
    let first = attach("w1", "velox/one");
    std::fs::write(first.join("draft.txt"), "x").unwrap();
    let err = hub.remove_worker("boss", "Worker", false).await.unwrap_err().to_string();
    assert!(err.contains("1 uncommitted") && err.contains("--discard"), "{err}");
    assert!(first.is_dir() && is_live_status(session(&fake, "w1").status));

    // Someone else is in the folder.
    let inside = first.join("src").to_string_lossy().to_uppercase();
    fake.update_session("mine", &mut |s| s.cwd = inside.clone()).unwrap();
    let err = hub.remove_worker("boss", "Worker", true).await.unwrap_err().to_string();
    assert!(err.contains("Personal"), "{err}");
    fake.update_session("mine", &mut |s| s.cwd = "C:\\repo".to_string()).unwrap();

    // A commit nobody else has: the folder goes, the branch stays.
    git(&first, &["add", "."]);
    git(&first, &["commit", "-q", "-m", "work"]);
    let done = hub.remove_worker("boss", "Worker", false).await.unwrap();
    assert!(done.contains("velox/one was kept"), "{done}");
    assert!(!first.exists() && fake.list_sessions().iter().all(|s| s.id != "w1"));
    assert!(git(&repo, &["branch"]).contains("velox/one"));

    // Merged into a feature branch that the main checkout does not have open: all of it goes,
    // also when the worker is asleep.
    let mut second = record("w2", "Second");
    second.spawned_by = Some("boss".to_string());
    second.status = SessionStatus::Sleeping;
    fake.sessions.lock().unwrap().push(second);
    let path = attach("w2", "velox/two");
    git(&path, &["commit", "-q", "--allow-empty", "-m", "more work"]);
    git(&repo, &["branch", "feature", "velox/two"]);
    let done = hub.remove_worker("boss", "w2", false).await.unwrap();
    assert!(done.contains("velox/two was deleted"), "{done}");
    assert!(!path.exists() && !git(&repo, &["branch"]).contains("velox/two"));
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn closing_a_relay_never_loses_the_old_session_stop() {
    let (_, hub) = setup();
    // Turn already over: close now, nothing left to wait for.
    hub.set_relay_phase("s1", Some(RelayPhase::Starting { stopped: true, kept: false }));
    assert!(hub.close_relay("s1"));
    assert_eq!(hub.relay_phase("s1"), Some(RelayPhase::Closing));
    // Still working: close when its turn ends.
    hub.set_relay_phase("s1", Some(RelayPhase::Starting { stopped: false, kept: false }));
    assert!(!hub.close_relay("s1"));
    assert_eq!(hub.relay_phase("s1"), Some(RelayPhase::CloseOnStop));
}

#[tokio::test]
async fn writing_to_a_session_being_relayed_keeps_it_open() {
    let (fake, hub) = setup();
    let stop = json!({ "hook_event_name": "Stop" });
    let message = prompt_event("[Velox · mensaje de \"w1\"] listo");

    // While the fresh one starts: a message only postpones the close, the user prevents it.
    hub.set_relay_phase("boss", Some(RelayPhase::Starting { stopped: true, kept: false }));
    hub.handle_hook_event("boss", "claude", &message);
    let phase = RelayPhase::Starting { stopped: false, kept: false };
    assert_eq!(hub.relay_phase("boss"), Some(phase));
    hub.handle_hook_event("boss", "claude", &prompt_event("otra cosa"));
    hub.handle_hook_event("boss", "claude", &stop);
    assert!(!hub.close_relay("boss"));
    assert_eq!(hub.relay_phase("boss"), Some(RelayPhase::KeptOpen));

    // In the moment before it closes.
    hub.set_relay_phase("boss", Some(RelayPhase::CloseOnStop));
    hub.handle_hook_event("boss", "claude", &stop);
    assert_eq!(hub.relay_phase("boss"), Some(RelayPhase::Closing));
    hub.handle_hook_event("boss", "claude", &prompt_event("espera"));
    tokio::time::sleep(CLOSE_AFTER_STOP + Duration::from_millis(500)).await;
    assert!(is_live_status(session(&fake, "boss").status));
    assert_eq!(hub.relay_phase("boss"), Some(RelayPhase::KeptOpen));

    // AGY repeats the same prompt before every model call of the turn that asked for the relay.
    let call = json!({ "hook_event_name": "PreInvocation", "lastUserInput": "sigue" });
    hub.set_relay_phase("boss", None);
    hub.handle_hook_event("boss", "agy", &call);
    hub.set_relay_phase("boss", Some(RelayPhase::CloseOnStop));
    hub.handle_hook_event("boss", "agy", &call);
    assert_eq!(hub.relay_phase("boss"), Some(RelayPhase::CloseOnStop));
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn a_worker_relayed_along_with_its_leader_ends_under_the_fresh_leader() {
    let (fake, hub) = setup();
    let mut fresh_leader = record("fresh-boss", "Boss");
    fresh_leader.relayed_from = vec!["boss".to_string()];
    fake.sessions.lock().unwrap().push(fresh_leader);
    fake.sessions.lock().unwrap().push(record("fresh-w1", "Worker"));
    // "boss" is the leader read before its own relay finished.
    let (old, new) = (session(&fake, "w1"), session(&fake, "fresh-w1"));
    hub.transfer_roles(&old, &new, Some("boss")).unwrap();
    assert_eq!(hub.leader_of("fresh-w1").as_deref(), Some("fresh-boss"));
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[test]
fn policy_sizes_by_parts_and_leaves_accounts_to_velox() {
    let mut cfg = OrchestrationConfig::default();
    let agents = "claude (2 accounts: personal 12% weekly, trabajo 96% 5h)";
    let text = policy_text(&cfg, 1, agents, &["claude", "agy"], Some("claude-personal"));
    for part in [
        agents,
        "always wins",
        "how many agents does this request need, counting you?",
        "1, just you: a question",
        "never invent parts to fill it",
        "Effort, per part: low",
        "Model, per part:",
        "Share workers among claude, agy",
        "pass the bare kind",
        "an exact preset (`claude-personal`) only when the user names an account",
        "can be behind the main branch",
        "Never push, open, or merge a PR without that yes.",
    ] {
        assert!(text.contains(part), "missing {part:?}");
    }
    // AGY pays it on every prompt: keep it short.
    assert!(text.len() < 3_600, "{} bytes", text.len());
    let short = policy_reminder(cfg.max_workers_per_task, 1, agents);
    assert!(short.contains("how many agents it needs: 1 (just you)"));
    assert!(short.contains(agents) && short.len() < 700, "{} bytes", short.len());

    cfg.balance_accounts = false;
    let off = policy_text(&cfg, 0, agents, &["claude", "agy"], Some("claude-personal"));
    assert!(!off.contains("balances") && !off.contains("Share workers"));
    cfg.balance_accounts = true;
    let single = policy_text(&cfg, 0, "codex", &["codex"], None);
    assert!(single.contains("Agents available: codex.\n"));
}

#[tokio::test]
async fn progress_is_kept_per_session_until_it_closes() {
    struct Sink(Mutex<Vec<(String, Value)>>);
    impl EventSink for Sink {
        fn emit_json(&self, event: &str, payload: Value) {
            self.0.lock().unwrap().push((event.to_string(), payload));
        }
    }
    let (fake, _) = setup();
    let sink = Arc::new(Sink(Mutex::new(Vec::new())));
    let hub = TeamHub::new_with_backends(fake.clone(), Some(sink.clone()), TeamConfig::default());
    let report = |done: u32| {
        Some(TaskUpdate {
            done,
            total: 3,
            label: None,
        })
    };

    hub.set_session_progress("boss", report(1)).unwrap();
    hub.set_session_progress("w1", report(2)).unwrap();
    assert!(hub.set_session_progress("nobody", report(1)).is_err());
    assert_eq!(hub.task_progress().len(), 2);

    // Asleep is not closed.
    fake.sleep_session("w1").unwrap();
    hub.refresh_local_sessions().await;
    assert_eq!(hub.task_progress().len(), 2);

    fake.close_session("w1").unwrap();
    hub.refresh_local_sessions().await;
    let left = hub.task_progress();
    assert_eq!((left.len(), left["boss"].done), (1, 1));

    hub.set_session_progress("boss", None).unwrap();
    assert!(hub.task_progress().is_empty());

    let events: Vec<(String, bool)> = sink
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(event, _)| event == "session-progress")
        .map(|(_, p)| {
            let id = p["sessionId"].as_str().unwrap().to_string();
            (id, p["progress"].is_null())
        })
        .collect();
    let expected: Vec<(String, bool)> =
        [("boss", false), ("w1", false), ("w1", true), ("boss", true)]
            .into_iter()
            .map(|(id, cleared)| (id.to_string(), cleared))
            .collect();
    assert_eq!(events, expected);
}
