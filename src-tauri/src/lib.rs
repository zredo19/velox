pub mod agent_install;
pub mod commands;
pub mod domain;
pub mod hud;
pub mod mcp;
pub mod mobile; // Lane L
pub mod pty;
pub mod session;
pub mod spotify;
pub mod team;
pub mod telemetry;
pub mod usage;
// == Lane I ==
pub mod git;
// == Lane K ==
pub mod connectors;
// == Lane V1 ==
pub mod skills;
// == Browser pane ==
pub mod browser;
// == Progress strip ==
pub mod progress;
// == PR follow-up watcher ==
pub mod pr_watch;
#[cfg(windows)]
mod window_drag;

use crate::domain::config::VeloxConfig;
use crate::mcp::gateway::McpGatewayManager;
use crate::session::manager::{SessionManager, SessionTap};
use crate::team::hub::TeamHub;
use crate::telemetry::monitor::TelemetryMonitor;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager, RunEvent};

/// Shared application state managed by Tauri across IPC commands and background tasks.
#[derive(Clone)]
pub struct AppState {
    pub sessions: Arc<SessionManager>,
    pub mcp: McpGatewayManager,
    pub telemetry: Arc<TelemetryMonitor>,
    pub team: Arc<TeamHub>,
    pub usage: Arc<crate::usage::UsageService>,
    // == Lane L ==
    pub mobile: Arc<crate::mobile::service::MobileService>,
    pub spotify: Arc<crate::spotify::SpotifyService>,
    pub pr_watch: Arc<crate::pr_watch::PrWatchService>,
}

impl AppState {
    pub fn new(config: VeloxConfig) -> Self {
        let team_config = config.team.clone();
        let mobile_config = config.mobile.clone(); // Lane L
        let mcp = McpGatewayManager::new(
            PathBuf::from(&config.mcp_backends_path),
            config.mcp_gateway_port,
        );
        let sessions = Arc::new(SessionManager::new(config));
        sessions.set_mcp_gateway(mcp.clone());
        let telemetry = Arc::new(TelemetryMonitor::new());
        let team = TeamHub::new(Arc::clone(&sessions), team_config);
        let usage = Arc::new(crate::usage::UsageService::new());
        team.set_usage_service(Arc::clone(&usage));
        // == Lane L ==
        let mobile = crate::mobile::service::MobileService::new(
            Arc::clone(&sessions) as Arc<dyn crate::team::hub::LocalSessions>,
            mobile_config,
            crate::mobile::devices::DeviceStore::open_default(),
        );
        let pr_watch = crate::pr_watch::PrWatchService::new(Arc::clone(&sessions), Arc::clone(&team));
        Self {
            sessions,
            mcp,
            telemetry,
            team,
            usage,
            mobile,
            spotify: crate::spotify::SpotifyService::new(),
            pr_watch,
        }
    }
}

/// Per-session markers of the agent that launched Velox (a Claude Code or Velox tab). Tabs
/// inherit Velox's environment, and with these every new Claude would think it is a child
/// session of that agent (it then stops saving transcripts) or reuse its ids and sockets.
/// Velox sets its own values for each tab, so inherited ones are always stale.
const PARENT_SESSION_MARKERS: &[&str] = &[
    "CLAUDECODE",
    "CLAUDE_PID",
    "CLAUDE_EFFORT",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_CHILD_NOTES_DIR",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_SSE_PORT",
    "VELOX_SESSION_ID",
    "VELOX_SESSION_TITLE",
    "VELOX_GATEWAY_URL",
    "VELOX_AGENT_LINKS_DIR",
];

/// Drop [`PARENT_SESSION_MARKERS`] from Velox's own environment. When Velox was opened from
/// inside Claude Code, that session's `CLAUDE_CONFIG_DIR` (its profile) goes too, so default
/// tabs use the default profile. Must run before any thread or child process starts.
fn forget_parent_agent_session() {
    let from_claude = std::env::var_os("CLAUDECODE").is_some()
        || std::env::var_os("CLAUDE_CODE_CHILD_SESSION").is_some();
    for key in PARENT_SESSION_MARKERS {
        std::env::remove_var(key);
    }
    if from_claude {
        std::env::remove_var("CLAUDE_CONFIG_DIR");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    forget_parent_agent_session();
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("velox=info")),
        )
        .try_init();

    let config = VeloxConfig::load_or_default();
    let mcp_enabled = config.mcp_gateway_enabled;
    let mcp_port = config.mcp_gateway_port;
    let state = AppState::new(config);
    let state_for_exit = state.clone();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(state.clone())
        .invoke_handler(tauri::generate_handler![
            commands::notify::notify_attention,
            commands::notify::save_custom_completion_sound,
            commands::notify::read_custom_completion_sound,
            commands::notify::delete_custom_completion_sound,
            commands::hud::get_hud_metrics,
            commands::sessions::list_sessions,
            commands::sessions::create_session,
            commands::sessions::wake_session,
            commands::sessions::sleep_session,
            commands::sessions::sleep_idle_sessions,
            commands::sessions::close_session,
            commands::sessions::rename_session,
            commands::sessions::move_session_cwd,
            commands::sessions::reorder_sessions,
            commands::sessions::set_session_shared,
            commands::sessions::set_session_keep_awake, // == Lane S ==
            commands::sessions::write_pty,
            commands::sessions::resize_pty,
            commands::sessions::get_scrollback,
            commands::paste::paste_image,
            commands::paste::paste_files,
            commands::agents::list_agent_presets,
            commands::agents::list_recent_dirs,
            commands::agents::pick_directory,
            commands::mcp::get_mcp_status,
            commands::mcp::sleep_mcp_backend,
            commands::mcp::sleep_all_mcps,
            commands::mcp::list_stdio_mcp_servers,
            commands::mcp::share_stdio_mcp_server,
            commands::mcp::restore_stdio_mcp_server,
            commands::system::get_telemetry,
            commands::system::get_config,
            commands::system::update_config,
            commands::team::get_team_status,
            commands::team::team_subscribe,
            commands::team::team_unsubscribe,
            commands::team::team_send_input,
            commands::team::set_peer_full_control,
            commands::team::send_team_task,
            commands::team::list_team_tasks,
            commands::team::respond_team_task,
            commands::graph::get_session_graph,
            commands::graph::set_session_leader,
            commands::graph::reset_session_leader,
            commands::graph::clear_session_graph_history,
            // == Lane U ==
            commands::graph::send_local_session_message,
            commands::graph::spawn_graph_worker,
            commands::usage::get_usage,
            commands::usage::test_usage_command,
            // == Lane L ==
            commands::mobile::get_mobile_status,
            commands::mobile::start_mobile_pairing,
            commands::mobile::revoke_mobile_device,
            // == Lane I ==
            commands::git::git_repo_info,
            commands::git::create_worktree_session,
            commands::git::git_changes,
            commands::git::git_file_diff,
            commands::git::git_commit,
            commands::git::git_worktree_removal_preview,
            commands::git::remove_session_worktree,
            commands::git::send_review_to_session,
            commands::git::git_merge_into_base,
            commands::git::git_pr_info,
            commands::git::git_create_pr,
            commands::git::git_pr_status,
            commands::git::pr_watch_list,
            commands::git::pr_watch_refresh,
            commands::git::git_pr_failed_logs,
            commands::git::gh_issue_list,
            commands::git::gh_issue_detail,
            commands::git::send_external_prompt_to_session,
            commands::git::queue_first_prompt,
            commands::git::list_spawn_requests,
            commands::git::respond_spawn_request,
            commands::git::respond_spawn_requests_batch,
            // == Lane K ==
            commands::connectors::list_connectors,
            commands::connectors::enable_connector,
            commands::connectors::disable_connector,
            commands::connectors::test_connector,
            commands::connectors::open_connector_link,
            commands::connectors::add_custom_connector,
            commands::connectors::remove_custom_connector,
            commands::connectors::list_import_candidates,
            commands::connectors::import_claude_mcp,
            // == Lane Q ==
            commands::connectors::list_connector_tools,
            commands::connectors::call_connector_tool,
            commands::connectors::connector_logs,
            commands::connectors::restart_connector,
            commands::connectors::search_connector_registry,
            commands::connectors::add_registry_connector,
            // == Lane V1 ==
            commands::skills::list_skills,
            commands::skills::install_catalog_skill,
            commands::skills::install_skill_from_github,
            commands::skills::install_skill_from_folder,
            commands::skills::set_skill_targets,
            commands::skills::remove_skill,
            commands::skills::read_skill_content,
            commands::spotify::spotify_state,
            commands::spotify::spotify_login,
            commands::spotify::spotify_cancel_login,
            commands::spotify::spotify_connect,
            commands::spotify::spotify_logout,
            commands::spotify::spotify_play,
            commands::spotify::spotify_play_desktop,
            commands::spotify::spotify_control,
            commands::spotify::spotify_set_volume,
            commands::spotify::spotify_seek,
            commands::spotify::spotify_playlists,
            commands::spotify::spotify_tracks,
            commands::spotify::spotify_search,
            commands::spotify::spotify_app_login,
            commands::spotify::spotify_app_client_id,
            commands::spotify::spotify_web_token,
            commands::spotify::spotify_web_device,
            commands::spotify::spotify_open_dashboard,
            commands::spotify::spotify_open_app,
            commands::spotify::spotify_lyrics,
            commands::spotify::spotify_cover_data_url,
            // == Lane V3 ==
            commands::updater::get_updater_status,
            commands::updater::check_for_update,
            commands::updater::download_update,
            commands::updater::restart_for_update,
            commands::updater::open_config_dir,
            commands::updater::open_releases_page,
            // Agent installers & voice typing
            commands::agent_install::list_agent_installers,
            commands::agent_install::refresh_agent_presets,
            commands::agent_install::install_agent,
            commands::voice::open_voice_typing,
            // == Browser pane ==
            commands::browser::browser_open,
            commands::browser::browser_layout,
            commands::browser::browser_act,
            commands::browser::browser_close,
            commands::browser::browser_pick,
            commands::browser::browser_cancel_pick,
            commands::browser::browser_open_external,
            commands::browser::browser_send_prompt,
            // == Progress strip ==
            commands::progress::progress_outputs,
            commands::progress::progress_ci,
            commands::progress::progress_tasks,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            // == Lane V3 ==
            if let Err(err) = handle.plugin(tauri_plugin_updater::Builder::new().build()) {
                tracing::warn!(error = %err, "failed to register updater plugin");
            } else if commands::updater::is_updater_configured(&handle) || !cfg!(debug_assertions) {
                commands::updater::spawn_release_notice(handle.clone());
            }
            commands::notify::init(&handle);
            let setup_state = state.clone();

            // Lane L: PTY output feeds both the team mirrors and the phone mirrors.
            let tap: Arc<dyn SessionTap> = Arc::new(mobile::mirror::FanoutTap(vec![
                setup_state.team.clone(),
                setup_state.mobile.mirror(),
            ]));
            setup_state.sessions.set_tap(tap);
            setup_state.sessions.set_app_handle(handle.clone());
            // Sessions awake at the last close come back awake; sleeping ones stay asleep.
            let sessions_to_restore = Arc::clone(&setup_state.sessions);
            tauri::async_runtime::spawn_blocking(move || {
                sessions_to_restore.wake_restored_sessions();
            });
            setup_state.team.start(handle.clone());
            setup_state.pr_watch.start(handle.clone());
            // == Lane L ==
            {
                let emit_handle = handle.clone();
                setup_state.mobile.start(
                    Arc::new(mobile::backend::TauriBackend::new(
                        Arc::clone(&setup_state.sessions),
                        Arc::clone(&setup_state.team),
                        handle.clone(),
                    )),
                    Arc::new(mobile::server::TauriAssets::new(handle.clone())),
                    Some(Arc::new(move |status: &mobile::service::MobileStatus| {
                        let _ = emit_handle.emit(mobile::service::EVT_MOBILE_UPDATED, status);
                    })),
                );
            }
            setup_state.spotify.set_app_handle(handle.clone());
            setup_state.spotify.start_smtc();
            setup_state.spotify.restore_login();

            let bootstrap_port = if mcp_enabled { mcp_port } else { 0 };
            let sessions_for_hooks = Arc::clone(&setup_state.sessions);
            tauri::async_runtime::spawn_blocking(move || {
                sessions_for_hooks.ensure_hooks_ready();
                session::bootstrap::bootstrap_local_messaging(bootstrap_port);
            });

            #[cfg(windows)]
            if let Some(main_win) = app.get_webview_window("main") {
                install_windows_shutdown_hook(&main_win, Arc::clone(&setup_state.sessions));
            }

            // Boot embedded Lazy MCP Gateway if enabled
            if mcp_enabled {
                let mcp_handle = handle.clone();
                let mcp_mgr = setup_state.mcp.clone();
                let team_hub = setup_state.team.clone();
                tauri::async_runtime::spawn(async move {
                    mcp_mgr
                        .register_builtin(
                            team::mcp::TEAM_MCP_NAME,
                            Arc::new(team::mcp::TeamMcp::new(team_hub)),
                        )
                        .await;
                    match mcp_mgr.start().await {
                        Ok(snapshot) => {
                            let _ = mcp_handle.emit("mcp-updated", snapshot);
                        }
                        Err(err) => {
                            tracing::warn!(%err, "Lazy MCP Gateway failed to start");
                        }
                    }
                });
            }

            // Periodic lightweight RAM + MCP telemetry emitter (every 6s) & auto-hibernation (every 60s)
            let tick_handle = handle.clone();
            let tick_state = setup_state;
            tauri::async_runtime::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(6));
                let mut ticks: u64 = 0;
                // Last display-relevant fingerprints sent: sub-1MB RAM noise and per-tick MCP
                // countdown drift must not wake the WebView React tree.
                let mut last_telemetry: Option<TelemetryFingerprint> = None;
                let mut last_mcp: Option<McpFingerprint> = None;
                loop {
                    ticker.tick().await;
                    ticks = ticks.wrapping_add(1);

                    let mcp_snap = tick_state.mcp.snapshot().await;
                    let sessions = tick_state.sessions.list_sessions();
                    let telemetry_mgr = Arc::clone(&tick_state.telemetry);
                    let mcp_mem = mcp_snap.total_memory_mb;
                    let Ok(sample) = tauri::async_runtime::spawn_blocking(move || {
                        telemetry_mgr.sample_with_agents(&sessions, mcp_mem)
                    })
                    .await
                    else {
                        continue;
                    };

                    tick_state.sessions.apply_telemetry(
                        &tick_handle,
                        &sample.telemetry.session_ram,
                        &sample.active_agents,
                    );

                    let tel_fp = telemetry_fingerprint(&sample.telemetry);
                    if last_telemetry.as_ref() != Some(&tel_fp) {
                        let _ = tick_handle.emit("telemetry-updated", sample.telemetry);
                        last_telemetry = Some(tel_fp);
                    }

                    let mcp_fp = mcp_fingerprint(&mcp_snap);
                    if last_mcp.as_ref() != Some(&mcp_fp) {
                        let _ = tick_handle.emit("mcp-updated", mcp_snap);
                        last_mcp = Some(mcp_fp);
                    }

                    // Keep persisted conversation links and shell-promoted profiles fresh off the
                    // async executor so disk reads never stall WebSocket/IPC tasks.
                    let sess_mgr = Arc::clone(&tick_state.sessions);
                    let refresh_handle = tick_handle.clone();
                    let should_hibernate = ticks.is_multiple_of(10);
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        sess_mgr.refresh_agent_session_ids(&refresh_handle);
                        if should_hibernate {
                            sess_mgr.hibernate_stale_sessions(&refresh_handle);
                        }
                    })
                    .await;
                }
            });

            Ok(())
        });

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(err) => {
            tracing::error!(%err, "Failed to build Velox Tauri application");
            return;
        }
    };

    app.run(move |_app_handle, event| {
        let exiting = matches!(event, RunEvent::Exit);
        if exiting || matches!(event, RunEvent::ExitRequested { .. }) {
            state_for_exit.sessions.shutdown();
            state_for_exit.pr_watch.shutdown();
            tauri::async_runtime::block_on(async {
                state_for_exit.team.shutdown().await;
                state_for_exit.mobile.shutdown().await; // Lane L
                state_for_exit.mcp.shutdown().await;
            });
        }
        if exiting {
            commands::updater::install_staged_on_exit();
        }
    });
}

#[derive(PartialEq, Eq)]
struct TelemetryFingerprint {
    app: i64,
    sessions: i64,
    mcp: i64,
    total: i64,
    active: usize,
    sleeping: usize,
    ram: Vec<(String, i64)>,
}

fn telemetry_fingerprint(t: &crate::domain::session::SystemTelemetry) -> TelemetryFingerprint {
    let mut ram: Vec<(String, i64)> = t
        .session_ram
        .iter()
        .map(|(id, mb)| (id.clone(), mb.round() as i64))
        .collect();
    ram.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    TelemetryFingerprint {
        app: t.app_memory_mb.round() as i64,
        sessions: t.sessions_memory_mb.round() as i64,
        mcp: t.mcp_memory_mb.round() as i64,
        total: t.total_memory_mb.round() as i64,
        active: t.active_sessions,
        sleeping: t.sleeping_sessions,
        ram,
    }
}

#[derive(PartialEq, Eq)]
struct McpBackendFingerprint {
    name: String,
    running: bool,
    pid: Option<u32>,
    mb: i64,
    in_flight: usize,
    cached: usize,
    rem_bucket: Option<u64>,
}

#[derive(PartialEq, Eq)]
struct McpFingerprint {
    mode: crate::domain::session::McpGatewayMode,
    addr: String,
    total: usize,
    active: usize,
    mb: i64,
    error: Option<String>,
    backends: Vec<McpBackendFingerprint>,
}

fn mcp_fingerprint(snap: &crate::domain::session::McpGatewaySnapshot) -> McpFingerprint {
    let backends = snap
        .backends
        .iter()
        .map(|b| McpBackendFingerprint {
            name: b.name.clone(),
            running: b.running,
            pid: b.pid,
            mb: b.memory_mb.round() as i64,
            in_flight: b.in_flight,
            cached: b.cached_methods,
            // Bucket countdown to 10s so idle MCP backends do not wake the UI every tick.
            rem_bucket: b.remaining_idle_ms.map(|ms| ms / 10_000),
        })
        .collect();
    McpFingerprint {
        mode: snap.mode,
        addr: snap.listen_addr.clone(),
        total: snap.total_backends,
        active: snap.active_backends,
        mb: snap.total_memory_mb.round() as i64,
        error: snap.error.clone(),
        backends,
    }
}

#[cfg(windows)]
fn install_windows_shutdown_hook(win: &tauri::WebviewWindow, sessions: Arc<SessionManager>) {
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::OnceLock;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, DefWindowProcW, SetWindowLongPtrW, GWLP_WNDPROC, WM_ENDSESSION,
        WM_QUERYENDSESSION, WNDPROC,
    };

    static SESSIONS: OnceLock<Arc<SessionManager>> = OnceLock::new();
    static PREV_WNDPROC: AtomicIsize = AtomicIsize::new(0);
    static DRAG: window_drag::DragRelease = window_drag::DragRelease::new();

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_QUERYENDSESSION {
            if let Some(mgr) = SESSIONS.get() {
                mgr.persist_snapshot();
            }
        } else if msg == WM_ENDSESSION && wparam.0 != 0 {
            if let Some(mgr) = SESSIONS.get() {
                mgr.shutdown();
            }
        }
        let prev = PREV_WNDPROC.load(Ordering::SeqCst);
        if prev != 0 {
            let prev_fn: WNDPROC = Some(std::mem::transmute::<
                isize,
                unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
            >(prev));
            DRAG.handle(msg, |msg| CallWindowProcW(prev_fn, hwnd, msg, wparam, lparam))
        } else {
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
    }

    let Ok(raw_hwnd) = win.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);
    let _ = SESSIONS.set(sessions);
    // Only install once; compare_exchange prevents overwriting PREV_WNDPROC on re-entry.
    if PREV_WNDPROC.load(Ordering::SeqCst) == 0 {
        unsafe {
            let prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, wnd_proc as *const () as isize);
            if prev != 0 {
                PREV_WNDPROC.store(prev, Ordering::SeqCst);
            }
        }
    }
}
