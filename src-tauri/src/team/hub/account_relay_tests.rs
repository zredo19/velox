//! Moving a session to another account, through the same fake sessions as the context relay.

use super::*;
use crate::domain::config::UsageConfig;
use crate::usage::{UsageAccount, UsageService, UsageStatus, UsageWindow, WindowScope};

fn preset(id: &str, kind: AgentKind) -> AgentPreset {
    AgentPreset {
        id: id.to_string(),
        kind,
        label: id.to_string(),
        profile: id.split_once('-').map(|(_, p)| p.to_string()),
        description: String::new(),
        accent_color: String::new(),
        command: "agent".to_string(),
        args: vec![],
        env: HashMap::new(),
        installed: true,
    }
}

fn meter(id: &str, used: f64) -> UsageAccount {
    let (provider, profile) = id.split_once(':').unwrap();
    UsageAccount {
        id: id.to_string(),
        provider: provider.to_string(),
        icon: AgentKind::Claude,
        label: provider.to_string(),
        profile: Some(profile.to_string()),
        account: None,
        index: 1,
        group_size: 1,
        windows: vec![UsageWindow {
            label: "5h".to_string(),
            scope: WindowScope::Short,
            used_percent: used,
            resets_at: Some((Utc::now() + chrono::Duration::hours(2)).to_rfc3339()),
        }],
        status: UsageStatus::Ok,
        message: None,
        updated_at: Some(Utc::now().to_rfc3339()),
        aliases: Vec::new(),
        outdated: false,
        expired_login: None,
    }
}

/// "boss" runs on claude-a. Auto-orchestration is off: the account relay does not need it.
fn setup_accounts(meters: Vec<UsageAccount>) -> (Arc<FakeSessions>, Arc<TeamHub>, Arc<UsageService>) {
    let (fake, hub) = setup();
    *fake.presets.lock().unwrap() = vec![
        preset("claude-a", AgentKind::Claude),
        preset("claude-b", AgentKind::Claude),
        preset("agy-solo", AgentKind::Agy),
    ];
    fake.cfg.lock().unwrap().auto_orchestrate = false;
    fake.update_session("boss", &mut |s| s.preset_id = "claude-a".to_string()).unwrap();
    let service = Arc::new(UsageService::new());
    service.publish(meters, &UsageConfig::default());
    hub.set_usage_service(Arc::clone(&service));
    (fake, hub, service)
}

fn tool_event() -> Value {
    json!({ "hook_event_name": "PostToolUse", "tool_name": "Read" })
}

fn limit_event() -> Value {
    json!({
        "hook_event_name": "StopFailure",
        "error": "rate_limit",
        "last_assistant_message": "You've hit your 5-hour limit · resets 6:20pm",
    })
}

fn reserved(hub: &TeamHub) -> usize {
    hub.spawn_tracker.lock().unwrap().reserved.len()
}

#[tokio::test]
async fn a_session_near_its_limit_is_asked_once_in_the_middle_of_a_turn() {
    let (_fake, hub, service) =
        setup_accounts(vec![meter("claude:a", 85.0), meter("claude:b", 10.0)]);
    assert_eq!(hub.handle_hook_event("boss", "claude", &tool_event()), None, "under the limit");

    service.publish(
        vec![meter("claude:a", 91.0), meter("claude:b", 10.0)],
        &UsageConfig::default(),
    );
    let mut subagent = tool_event();
    subagent["agent_id"] = json!("x");
    assert_eq!(hub.handle_hook_event("boss", "claude", &subagent), None);

    let reply = hub.handle_hook_event("boss", "claude", &tool_event()).expect("request");
    assert_eq!(reply["hookSpecificOutput"]["hookEventName"], "PostToolUse");
    let text = reply["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
    assert!(text.contains("claude a") && text.contains("claude b") && text.contains("91%"));
    assert!(text.contains("velox relay --file"));

    assert_eq!(hub.handle_hook_event("boss", "claude", &tool_event()), None);
    let stop = json!({ "hook_event_name": "Stop" });
    assert_eq!(hub.handle_hook_event("boss", "claude", &stop), None);
}

#[tokio::test]
async fn the_end_of_a_turn_also_asks_and_zero_turns_it_off() {
    let meters = || vec![meter("claude:a", 95.0), meter("claude:b", 10.0)];
    let stop = json!({ "hook_event_name": "Stop" });
    let (fake, hub, _) = setup_accounts(meters());
    fake.cfg.lock().unwrap().relay_usage_percent = 0;
    assert_eq!(hub.handle_hook_event("boss", "claude", &stop), None);
    assert!(hub.start_relay("boss", "resumen").is_err());
    fake.cfg.lock().unwrap().relay_usage_percent = 90;
    let reply = hub.handle_hook_event("boss", "claude", &stop).expect("request");
    assert_eq!(reply["decision"], "block");
}

#[tokio::test]
async fn the_work_continues_on_the_other_account_with_its_roles() {
    let (fake, hub, _) = setup_accounts(vec![meter("claude:a", 92.0), meter("claude:b", 10.0)]);
    let options = LaunchOptions { model: Some("opus".to_string()), effort: None };
    fake.update_session("boss", &mut |s| s.launch_options = Some(options.clone())).unwrap();
    hub.handle_hook_event("boss", "claude", &tool_event()).expect("request");
    hub.start_relay("boss", "seguir con T2").expect("relay");
    assert_eq!(reserved(&hub), 1, "its place is taken while it moves");
    hub.handle_hook_event("boss", "claude", &json!({ "hook_event_name": "Stop" }));
    wait_for("old session closed", || !is_open(&fake, "boss")).await;

    let new = session(&fake, "fresh-1");
    assert_eq!((new.preset_id.as_str(), new.title.as_str()), ("claude-b", "Boss"));
    assert_eq!(new.launch_options, Some(options));
    assert_eq!(session(&fake, "w1").spawned_by.as_deref(), Some("fresh-1"));
    assert!(handoff_text(&fake).contains("close to its usage limit"));
    assert_eq!(reserved(&hub), 0);
    // The new account has room, so it does not move back.
    assert_eq!(hub.handle_hook_event("fresh-1", "claude", &tool_event()), None);
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn another_agent_is_used_only_when_no_account_of_the_same_one_has_room() {
    let full = || vec![meter("claude:a", 92.0), meter("claude:b", 75.0), meter("agy:solo", 5.0)];
    let target = |hub: &TeamHub, excluded: &[String]| {
        hub.relay_target(&preset("claude-a", AgentKind::Claude), excluded, None, None)
            .map(|p| p.id)
    };
    let (_fake, hub, service) = setup_accounts(full());
    assert_eq!(target(&hub, &[]).as_deref(), Some("agy-solo"));
    assert_eq!(target(&hub, &["agy-solo".to_string()]), None);

    let mut meters = full();
    meters[1] = meter("claude:b", 60.0);
    service.publish(meters, &UsageConfig::default());
    assert_eq!(target(&hub, &[]).as_deref(), Some("claude-b"));

    // Unknown usage does not prove there is room.
    service.publish(vec![meter("claude:a", 92.0)], &UsageConfig::default());
    assert_eq!(target(&hub, &[]), None);
}

#[tokio::test]
async fn without_room_anywhere_the_session_stays_and_is_asked_when_there_is() {
    let (_fake, hub, service) =
        setup_accounts(vec![meter("claude:a", 92.0), meter("claude:b", 80.0)]);
    assert_eq!(hub.handle_hook_event("boss", "claude", &tool_event()), None);
    assert!(hub.start_relay("boss", "resumen").is_err());
    assert_eq!(hub.relay_phase("boss"), None);
    service.publish(
        vec![meter("claude:a", 93.0), meter("claude:b", 0.0)],
        &UsageConfig::default(),
    );
    assert!(hub.handle_hook_event("boss", "claude", &tool_event()).is_some());
}

#[tokio::test]
async fn after_the_limit_velox_writes_the_handoff_itself() {
    let (fake, hub, _) = setup_accounts(vec![meter("claude:a", 80.0), meter("claude:b", 10.0)]);
    std::fs::create_dir_all(&fake.dir).unwrap();
    let transcript = fake.dir.join("t.jsonl");
    let line = json!({ "type": "user", "message": { "content": "arregla el login" } });
    std::fs::write(&transcript, line.to_string()).unwrap();

    // A burst of requests is not the plan's limit.
    let mut burst = limit_event();
    burst["last_assistant_message"] = json!("API Error: Request rejected (429)");
    hub.handle_hook_event("boss", "claude", &burst);
    assert_eq!(hub.relay_phase("boss"), None);

    let mut limit = limit_event();
    limit["transcript_path"] = json!(transcript);
    assert_eq!(hub.handle_hook_event("boss", "claude", &limit), None);
    wait_for("old session asleep", || {
        session(&fake, "boss").status == SessionStatus::Sleeping
    })
    .await;
    let new = session(&fake, "fresh-1");
    assert_eq!((new.preset_id.as_str(), new.title.as_str()), ("claude-b", "Boss"));
    let text = handoff_text(&fake);
    assert!(text.contains("> arregla el login") && text.contains("reached its usage limit"));
    let _ = std::fs::remove_dir_all(&fake.dir);
}

#[tokio::test]
async fn after_the_limit_without_another_account_nothing_changes() {
    let (fake, hub, _) = setup_accounts(vec![meter("claude:a", 100.0)]);
    hub.handle_hook_event("boss", "claude", &limit_event());
    wait_for("given up", || hub.relay_phase("boss").is_none()).await;
    assert_eq!(fake.list_sessions().len(), 2);
    assert!(is_live_status(session(&fake, "boss").status));
}
