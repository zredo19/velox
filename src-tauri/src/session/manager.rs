use crate::domain::agent::{
    agy_auth_log_path, agy_isolated_profile_dir, apply_launch_options, build_default_presets,
    encode_powershell_command, home_dir, is_isolated_agy_preset, prepare_agent_profile,
    resolve_launch_spec_with_options,
    trust_agy_workspace, AgentKind, AgyProfileLease,
    AgentLaunch, AgentPreset, AgentSpawnSpec, SessionLaunchContext,
};
use crate::domain::config::{velox_config_dir, VeloxConfig};
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::{
    NewSessionExtras, PtyOutputEvent, SessionRecord, SessionStatus, SessionUpdatedEvent, WorktreeInfo,
};
use crate::mcp::gateway::McpGatewayManager;
use crate::pty::manager::{ExitCallback, OutputCallback, PtyManager, StreamPos};
use crate::session::bootstrap::velox_cli_bin_dir;
use crate::session::draft::Draft;
use crate::session::detector::{
    agent_session_belongs_to_cwd, agy_conversation_exists, check_agent_session_resumable,
    claude_profile_from_transcript_path, detect_status_from_output,
    find_claude_transcript_with_profile, is_agy_subagent_conversation, is_uuid,
    match_agy_history_entries, read_active_agy_profile, read_agy_history_cached, AgyHistoryEntry,
    AgyMatchCandidate, Resumability,
};
use crate::session::links::{
    agent_links_dir, claude_profile_has_velox_hook, ensure_agent_hooks, read_agent_link_from,
    remove_agent_link, write_claude_launch_settings, AgentLinkRecord,
};
use crate::session::frame::encode_frame;
use crate::session::store::{awake_session_ids, load_sessions, save_sessions};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::{DateTime, Utc};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const MAX_ENTER_TIMESTAMPS_PER_SESSION: usize = 16;

/// Hook receiving live PTY output and resize notifications (used by `TeamHub`).
pub trait SessionTap: Send + Sync {
    fn on_output(&self, session_id: &str, data: &[u8], pos: StreamPos);
    fn on_resize(&self, session_id: &str, cols: u16, rows: u16);
}

/// Coordinates persisted sessions, ConPTY instances, lazy-restore, and auto-hibernation.
pub struct SessionManager {
    sessions: Arc<RwLock<Vec<SessionRecord>>>,
    pty: Arc<PtyManager>,
    config: RwLock<VeloxConfig>,
    /// Swapped whole by `refresh_presets` when an agent is installed while Velox runs.
    presets: RwLock<Arc<Vec<AgentPreset>>>,
    activity_epoch: Instant,
    last_activity: Arc<RwLock<HashMap<String, Arc<AtomicU64>>>>,
    started_at: Arc<Mutex<HashMap<String, DateTime<Utc>>>>,
    enter_timestamps: Arc<Mutex<HashMap<String, VecDeque<i64>>>>,
    /// What the user is writing in each terminal; see [`Self::user_is_typing`].
    drafts: Mutex<HashMap<String, Draft>>,
    shutting_down: Arc<AtomicBool>,
    /// Guards against overwriting disk state with an empty list if startup load failed.
    persistence_blocked: Arc<AtomicBool>,
    /// Whether the saved sessions were loaded at startup, so the list has all of them.
    sessions_restored: bool,
    /// Sessions that were awake when Velox last closed; woken again once the app is up.
    restore_awake: Mutex<Vec<String>>,
    claude_settings_path: RwLock<Option<PathBuf>>,
    /// Size a pane asked for while its PTY was still being spawned (applied at spawn).
    pending_sizes: Arc<Mutex<HashMap<String, (u16, u16)>>>,
    /// Current live PTY dimensions per session (`cols, rows`).
    pty_sizes: Arc<Mutex<HashMap<String, (u16, u16)>>>,
    /// Optional tap receiving live PTY output and resize events.
    tap: Arc<RwLock<Option<Arc<dyn SessionTap>>>>,
    /// Tauri application handle used by headless subsystems (e.g. direct local messaging wake).
    app_handle: RwLock<Option<AppHandle>>,
    /// Gateway that runs the stdio MCP servers of Claude tabs on demand.
    mcp: RwLock<Option<McpGatewayManager>>,
    /// Serializes the decision part of create/wake/sleep/close now that those commands run
    /// off the main thread (they used to be serialized by it).
    lifecycle: Mutex<()>,
    /// Serializes disk persistence of `sessions.json` so concurrent mutations never write stale
    /// snapshots out of order. Lock order: ALWAYS `save_lock` -> `sessions.read()`.
    save_lock: Arc<Mutex<()>>,
    /// Per-session generation token incremented on create/wake/sleep/close so a stale
    /// `spawn_in_background` thread can never overwrite or kill a newer wake's PTY.
    spawn_tokens: Arc<Mutex<HashMap<String, u64>>>,
    next_spawn_token: AtomicU64,
}

/// Saves every worktree folder from the automatic cleanup: its session may be one that was lost.
fn keep_all_worktrees(configured_root: &str) {
    let root = crate::git::slug::resolve_worktree_root(configured_root);
    for folder in crate::git::cleanup::worktree_folders(&root) {
        if let Err(err) = crate::git::cleanup::mark_kept(&folder) {
            tracing::warn!(path = %folder.display(), %err, "Could not mark a worktree to be kept");
        }
    }
}

impl SessionManager {
    pub fn new(config: VeloxConfig) -> Self {
        let presets = build_default_presets();
        let links_dir = agent_links_dir();
        let mut persistence_blocked = false;
        let mut sessions_restored = false;

        let mut restore_awake = Vec::new();
        let initial_sessions = if config.lazy_restore_on_startup {
            // Before load_sessions() turns every entry into Sleeping.
            restore_awake = awake_session_ids();
            match load_sessions() {
                Ok((mut loaded, from_backup)) => {
                    // An empty list may also mean that the file was lost.
                    sessions_restored = !loaded.is_empty() && !from_backup;
                    if from_backup {
                        // The next start will not know that sessions may be missing.
                        keep_all_worktrees(&config.git.worktree_root);
                    }
                    for id in close_relayed_leftovers(&mut loaded) {
                        tracing::info!(session_id = %id, "Closed a session that a fresh one took over");
                        remove_session_files(&id);
                    }
                    adopt_newer_agent_links(
                        &mut loaded,
                        &links_dir,
                        &presets,
                        is_agy_subagent_conversation,
                    );
                    heal_subagent_agy_sessions(
                        &mut loaded,
                        is_agy_subagent_conversation,
                        agy_conversation_exists,
                    );
                    repair_duplicate_agent_session_ids(
                        &mut loaded,
                        |s, id| {
                            agent_session_belongs_to_cwd(
                                s.agent_kind,
                                s.profile.as_deref(),
                                &s.cwd,
                                id,
                            )
                        },
                        |s, claimed| {
                            recover_from_agent_link(
                                &links_dir,
                                s,
                                claimed,
                                is_agy_subagent_conversation,
                            )
                        },
                    );
                    loaded
                }
                Err(err) => {
                    tracing::error!(
                        %err,
                        "Failed to load persisted sessions; protecting disk files from empty overwrite"
                    );
                    persistence_blocked = true;
                    Vec::new()
                }
            }
        } else {
            Vec::new()
        };

        let scrollback_bytes = config.scrollback_bytes;
        Self {
            sessions: Arc::new(RwLock::new(initial_sessions)),
            pty: Arc::new(PtyManager::new(scrollback_bytes)),
            config: RwLock::new(config),
            presets: RwLock::new(Arc::new(presets)),
            activity_epoch: Instant::now(),
            last_activity: Arc::new(RwLock::new(HashMap::new())),
            started_at: Arc::new(Mutex::new(HashMap::new())),
            enter_timestamps: Arc::new(Mutex::new(HashMap::new())),
            drafts: Mutex::new(HashMap::new()),
            shutting_down: Arc::new(AtomicBool::new(false)),
            persistence_blocked: Arc::new(AtomicBool::new(persistence_blocked)),
            sessions_restored,
            restore_awake: Mutex::new(restore_awake),
            claude_settings_path: RwLock::new(None),
            pending_sizes: Arc::new(Mutex::new(HashMap::new())),
            pty_sizes: Arc::new(Mutex::new(HashMap::new())),
            tap: Arc::new(RwLock::new(None)),
            app_handle: RwLock::new(None),
            mcp: RwLock::new(None),
            lifecycle: Mutex::new(()),
            save_lock: Arc::new(Mutex::new(())),
            spawn_tokens: Arc::new(Mutex::new(HashMap::new())),
            next_spawn_token: AtomicU64::new(1),
        }
    }

    /// Claude tabs launched from now on get their stdio MCP servers through `mcp`.
    pub fn set_mcp_gateway(&self, mcp: McpGatewayManager) {
        *self.mcp.write().unwrap_or_else(|e| e.into_inner()) = Some(mcp);
    }

    fn mcp_gateway(&self) -> Option<McpGatewayManager> {
        self.mcp.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn end_mcp_session(&self, session_id: &str) {
        if let Some(mcp) = self.mcp_gateway() {
            mcp.end_session(session_id);
        }
    }

    /// `preset` with `--mcp-config` for its lazy MCP servers, or unchanged when there are none.
    fn with_lazy_mcp(
        &self,
        preset: &AgentPreset,
        cwd: &Path,
        session_id: &str,
        gateway_url: Option<&str>,
    ) -> Option<AgentPreset> {
        let gateway_url = gateway_url?;
        if preset.kind != AgentKind::Claude || preset.args.iter().any(|a| a == "--mcp-config") {
            return None;
        }
        let config_dir = preset
            .env
            .get("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .or_else(dirs::home_dir)?;
        // What a server started by this tab's Claude would find in its environment.
        let mut env = preset.env.clone();
        env.insert("VELOX_SESSION_ID".to_string(), session_id.to_string());
        env.insert("VELOX_GATEWAY_URL".to_string(), gateway_url.to_string());
        env.insert(
            "CLAUDE_PROJECT_DIR".to_string(),
            cwd.to_string_lossy().into_owned(),
        );
        let path = self.mcp_gateway()?.begin_session(
            session_id,
            &config_dir.join(".claude.json"),
            cwd,
            &env,
            &velox_config_dir().join("mcp-launch"),
        )?;
        let mut preset = preset.clone();
        preset.args.push("--mcp-config".to_string());
        preset.args.push(path.to_string_lossy().into_owned());
        Some(preset)
    }

    /// Registers the Tauri app handle so non-IPC subsystems can wake sleeping sessions.
    pub fn set_app_handle(&self, app: AppHandle) {
        *self.app_handle.write().unwrap_or_else(|e| e.into_inner()) = Some(app);
    }

    /// Wakes a sleeping or exited session using the stored `AppHandle`.
    pub fn wake_session_headless(
        &self,
        session_id: &str,
        cols: u16,
        rows: u16,
    ) -> VeloxResult<SessionRecord> {
        let app = self
            .app_handle
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| {
                VeloxError::InvalidInput("Application handle is not initialized yet".to_string())
            })?;
        self.wake_session(&app, session_id, cols, rows)
    }

    // == Lane I ==
    /// Creates a new worktree-backed session using the stored `AppHandle` (used by MCP orchestration)
    /// and immediately emits `session-updated` so the tab appears in the UI while spawning.
    pub fn create_worktree_session_headless(
        &self,
        preset_id: &str,
        worktree: WorktreeInfo,
        title: Option<String>,
        cols: u16,
        rows: u16,
        extras: NewSessionExtras,
    ) -> VeloxResult<SessionRecord> {
        let app = self
            .app_handle
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| {
                VeloxError::InvalidInput("Application handle is not initialized yet".to_string())
            })?;
        let path = worktree.path.clone();
        let record = self.create_session_with_worktree(
            &app,
            preset_id,
            Some(path),
            title,
            cols,
            rows,
            Some(worktree),
            extras,
        )?;
        let _ = app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: record.clone(),
            },
        );
        Ok(record)
    }

    fn stored_app_handle(&self) -> VeloxResult<AppHandle> {
        self.app_handle
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| {
                VeloxError::InvalidInput("Application handle is not initialized yet".to_string())
            })
    }

    /// Opens a fresh conversation in the same folder as `session_id`, on `preset_id` or else on the
    /// same account. Model and effort only carry over to the same kind of agent. The worktree
    /// metadata stays with the original until the handover is confirmed.
    pub fn create_successor_headless(
        &self,
        session_id: &str,
        title: String,
        preset_id: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> VeloxResult<SessionRecord> {
        let app = self.stored_app_handle()?;
        let old = self
            .get_session(session_id)
            .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
        let preset_id = preset_id.unwrap_or(&old.preset_id);
        let same_agent = preset_id == old.preset_id
            || self
                .list_presets()
                .iter()
                .any(|p| p.id == preset_id && p.kind == old.agent_kind);
        let record = self.create_session_with_worktree(
            &app,
            preset_id,
            Some(old.cwd.clone()),
            Some(title),
            cols,
            rows,
            None,
            NewSessionExtras {
                spawned_by: old.spawned_by.clone(),
                launch_options: old.launch_options.clone().filter(|_| same_agent),
                ..Default::default()
            },
        )?;
        let _ = app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: record.clone(),
            },
        );
        Ok(record)
    }

    pub fn sleep_session_headless(&self, session_id: &str) -> VeloxResult<SessionRecord> {
        self.sleep_session(&self.stored_app_handle()?, session_id)
    }

    /// Closes a session at an agent's request and tells the UI to drop its tab.
    pub fn close_session_headless(&self, session_id: &str) -> VeloxResult<()> {
        let app = self.stored_app_handle()?;
        self.close_session(&app, session_id)?;
        let _ = app.emit(
            "session-closed",
            SessionClosedEvent {
                session_id: session_id.to_string(),
            },
        );
        Ok(())
    }

    /// Edits a session's metadata, then persists it and notifies the UI.
    pub fn update_session_headless(
        &self,
        session_id: &str,
        update: &mut dyn FnMut(&mut SessionRecord),
    ) -> VeloxResult<SessionRecord> {
        let updated = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            let record = guard
                .iter_mut()
                .find(|s| s.id == session_id)
                .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
            update(record);
            record.clone()
        };
        self.persist_current_sessions();
        if let Ok(app) = self.stored_app_handle() {
            let _ = app.emit(
                "session-updated",
                SessionUpdatedEvent {
                    session: updated.clone(),
                },
            );
        }
        Ok(updated)
    }

    fn bump_spawn_token(&self, session_id: &str) -> u64 {
        let token = self.next_spawn_token.fetch_add(1, Ordering::SeqCst);
        let mut tokens = self.spawn_tokens.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = tokens.get_mut(session_id) {
            *slot = token;
        } else {
            tokens.insert(session_id.to_string(), token);
        }
        token
    }

    fn activity_now_ms(&self) -> u64 {
        self.activity_epoch.elapsed().as_millis() as u64
    }

    fn activity_slot(&self, session_id: &str) -> Arc<AtomicU64> {
        let now_ms = self.activity_now_ms();
        {
            let guard = self.last_activity.read().unwrap_or_else(|e| e.into_inner());
            if let Some(slot) = guard.get(session_id) {
                slot.store(now_ms, Ordering::Relaxed);
                return Arc::clone(slot);
            }
        }
        let mut guard = self.last_activity.write().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = guard.get(session_id) {
            slot.store(now_ms, Ordering::Relaxed);
            Arc::clone(slot)
        } else {
            let slot = Arc::new(AtomicU64::new(now_ms));
            guard.insert(session_id.to_string(), Arc::clone(&slot));
            slot
        }
    }

    /// Time since the terminal of a session last printed something. `None` if it did not run since
    /// Velox started.
    pub fn quiet_for(&self, session_id: &str) -> Option<Duration> {
        let guard = self.last_activity.read().unwrap_or_else(|e| e.into_inner());
        let last_ms = guard.get(session_id)?.load(Ordering::Relaxed);
        Some(Duration::from_millis(
            self.activity_now_ms().saturating_sub(last_ms),
        ))
    }

    /// Whether the list has every session that may own a Velox worktree: false when the saved ones
    /// could not be loaded, and in a second Velox with its own settings, which shares the folder of
    /// worktrees with the main one.
    pub fn knows_every_session(&self) -> bool {
        self.sessions_restored
            && std::env::var_os("VELOX_CONFIG_DIR").is_none_or(|dir| dir.is_empty())
    }

    fn touch_activity(&self, session_id: &str) {
        let now_ms = self.activity_now_ms();
        {
            let guard = self.last_activity.read().unwrap_or_else(|e| e.into_inner());
            if let Some(slot) = guard.get(session_id) {
                slot.store(now_ms, Ordering::Relaxed);
                return;
            }
        }
        let mut guard = self.last_activity.write().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = guard.get(session_id) {
            slot.store(now_ms, Ordering::Relaxed);
        } else {
            guard.insert(session_id.to_string(), Arc::new(AtomicU64::new(now_ms)));
        }
    }

    /// Ensures agent hook scripts and global hook registrations exist on disk.
    pub fn ensure_hooks_ready(&self) {
        let _ = self.ensure_claude_settings_path();
    }

    fn persist_current_sessions(&self) {
        persist_latest_sessions(&self.save_lock, &self.persistence_blocked, &self.sessions);
    }

    fn ensure_claude_settings_path(&self) -> Option<PathBuf> {
        {
            let guard = self
                .claude_settings_path
                .read()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(p) = guard.as_ref() {
                if p.is_file() {
                    return Some(p.clone());
                }
            }
        }
        let refreshed = ensure_agent_hooks();
        *self
            .claude_settings_path
            .write()
            .unwrap_or_else(|e| e.into_inner()) = refreshed.clone();
        refreshed
    }

    fn prepare_spawn_spec(
        &self,
        preset: &AgentPreset,
        cwd: &Path,
        launch: AgentLaunch<'_>,
        velox_session_id: &str,
        session_title: &str,
    ) -> AgentSpawnSpec {
        let gateway_url = {
            let cfg = self.config.read().unwrap_or_else(|e| e.into_inner());
            (cfg.mcp_gateway_enabled && cfg.mcp_gateway_port > 0)
                .then(|| format!("http://127.0.0.1:{}", cfg.mcp_gateway_port))
        };
        let lazy_mcp = self.with_lazy_mcp(preset, cwd, velox_session_id, gateway_url.as_deref());
        let preset = lazy_mcp.as_ref().unwrap_or(preset);
        let cli_bin_dir = velox_cli_bin_dir();
        let ctx = SessionLaunchContext {
            session_id: velox_session_id,
            session_title,
            gateway_url: gateway_url.as_deref(),
            cli_bin_dir: Some(&cli_bin_dir),
        };
        let claude_settings = if preset.kind == AgentKind::Claude {
            let fallback = self.ensure_claude_settings_path();
            let has_hook = claude_profile_has_velox_hook(preset.profile.as_deref());
            write_claude_launch_settings(!has_hook, gateway_url.as_deref())
                .or_else(|| fallback.filter(|_| !has_hook))
        } else {
            if preset.kind == AgentKind::Agy {
                let _ = self.ensure_claude_settings_path();
            }
            None
        };
        let mut spec = resolve_launch_spec_with_options(
            preset,
            cwd,
            launch,
            Some(&ctx),
            claude_settings.as_deref(),
        );
        spec.env
            .insert("VELOX_SESSION_ID".to_string(), velox_session_id.to_string());
        spec.env.insert(
            "VELOX_AGENT_LINKS_DIR".to_string(),
            agent_links_dir().to_string_lossy().into_owned(),
        );
        spec
    }

    /// Registers a tap that receives live PTY output and resize notifications.
    pub fn set_tap(&self, tap: Arc<dyn SessionTap>) {
        *self.tap.write().unwrap_or_else(|e| e.into_inner()) = Some(tap);
    }

    /// Returns the last known live PTY dimensions `(cols, rows)` for `session_id`.
    pub fn pty_size(&self, session_id: &str) -> Option<(u16, u16)> {
        self.pty_sizes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .copied()
    }

    /// Returns raw scrollback bytes together with the stream position they cover.
    pub fn get_scrollback_with_pos(&self, session_id: &str) -> (Vec<u8>, StreamPos) {
        self.pty.get_scrollback_with_pos(session_id)
    }

    /// Returns at most the newest `max_bytes` of scrollback together with the stream position.
    pub fn get_scrollback_tail_with_pos(
        &self,
        session_id: &str,
        max_bytes: usize,
    ) -> (Vec<u8>, StreamPos) {
        self.pty.get_scrollback_tail_with_pos(session_id, max_bytes)
    }

    /// Returns `true` when the underlying PTY process for `session_id` is alive.
    pub fn is_pty_alive(&self, session_id: &str) -> bool {
        self.pty.is_alive(session_id)
    }

    pub fn list_sessions(&self) -> Vec<SessionRecord> {
        self.sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    // == Lane I ==
    pub fn get_session(&self, session_id: &str) -> Option<SessionRecord> {
        self.sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|s| s.id == session_id)
            .cloned()
    }

    pub fn list_presets(&self) -> Vec<AgentPreset> {
        self.presets().as_ref().clone()
    }

    fn presets(&self) -> Arc<Vec<AgentPreset>> {
        Arc::clone(&self.presets.read().unwrap_or_else(|e| e.into_inner()))
    }

    /// Detects the agents again (PATH changes included) and returns the new list.
    pub fn refresh_presets(&self) -> Vec<AgentPreset> {
        crate::agent_install::refresh_process_path();
        let fresh = build_default_presets();
        *self.presets.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(fresh.clone());
        fresh
    }

    pub fn list_recent_dirs(&self) -> Vec<String> {
        self.config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .recent_dirs
            .clone()
    }

    pub fn get_config(&self) -> VeloxConfig {
        self.config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn update_config(&self, mut next: VeloxConfig) -> VeloxResult<VeloxConfig> {
        {
            let mut guard = self.config.write().unwrap_or_else(|e| e.into_inner());
            // Preserve backend-tracked recent directories (most recent first) so saving settings or
            // toggling zoom/sound never erases folders added since the UI last loaded config.
            let mut merged_recent = guard.recent_dirs.clone();
            for dir in next.recent_dirs {
                if !merged_recent
                    .iter()
                    .any(|d| d.eq_ignore_ascii_case(&dir))
                {
                    merged_recent.push(dir);
                }
            }
            merged_recent.truncate(12);
            next.recent_dirs = merged_recent;
            *guard = next.clone();
        }
        next.save()?;
        Ok(next)
    }

    fn find_preset(&self, preset_id: &str) -> VeloxResult<AgentPreset> {
        self.presets()
            .iter()
            .find(|p| p.id == preset_id)
            .cloned()
            .ok_or_else(|| VeloxError::InvalidInput(format!("Unknown agent preset: {preset_id}")))
    }

    fn build_callbacks(
        &self,
        app: AppHandle,
        agent_kind: crate::domain::agent::AgentKind,
        session_id: &str,
    ) -> (OutputCallback, ExitCallback) {
        let sessions_out = Arc::clone(&self.sessions);
        let activity_slot = self.activity_slot(session_id);
        let activity_epoch = self.activity_epoch;
        let tap_out = Arc::clone(&self.tap);
        let app_out = app.clone();

        let on_output: OutputCallback =
            Arc::new(move |session_id: &str, data: &[u8], pos: StreamPos| {
                let data_b64 = BASE64.encode(data);
                let _ = app_out.emit(
                    "pty-output",
                    PtyOutputEvent {
                        session_id: session_id.to_string(),
                        data_b64,
                        generation: pos.generation,
                        end_offset: pos.end_offset,
                    },
                );

                if let Some(tap) = tap_out
                    .read()
                    .unwrap_or_else(|e| e.into_inner())
                    .as_ref()
                    .cloned()
                {
                    tap.on_output(session_id, data, pos);
                }

                activity_slot.store(
                    activity_epoch.elapsed().as_millis() as u64,
                    Ordering::Relaxed,
                );

                // Skip regex/UTF-8 work on tiny 1-3 byte keystroke echoes unless they carry a prompt glyph.
                let worth_checking = data.len() >= 4 || data.contains(&b'>');
                let detected = if worth_checking {
                    detect_status_from_output(agent_kind, data)
                } else {
                    None
                };
                if let Some(detected) = detected {
                    let needs_write = {
                        let guard = sessions_out.read().unwrap_or_else(|e| e.into_inner());
                        guard.iter().find(|s| s.id == session_id).is_some_and(|record| {
                            record.status != SessionStatus::Sleeping
                                && record.status != SessionStatus::Exited
                                && record.status != detected
                        })
                    };
                    if needs_write {
                        let updated = {
                            let mut guard = sessions_out.write().unwrap_or_else(|e| e.into_inner());
                            if let Some(record) = guard.iter_mut().find(|s| s.id == session_id) {
                                if record.status != SessionStatus::Sleeping
                                    && record.status != SessionStatus::Exited
                                    && record.status != detected
                                {
                                    record.status = detected;
                                    record.last_active_at = Utc::now().to_rfc3339();
                                    Some(record.clone())
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        };
                        if let Some(session) = updated {
                            let _ = app_out.emit("session-updated", SessionUpdatedEvent { session });
                        }
                    }
                }
            });

        let sessions_exit = Arc::clone(&self.sessions);
        let started_exit = Arc::clone(&self.started_at);
        let enters_exit = Arc::clone(&self.enter_timestamps);
        let sizes_exit = Arc::clone(&self.pty_sizes);
        let shutting_down = Arc::clone(&self.shutting_down);
        let persistence_blocked = Arc::clone(&self.persistence_blocked);
        let save_lock = Arc::clone(&self.save_lock);
        let presets_exit = self.presets();
        let app_exit = app;

        let on_exit: ExitCallback = Arc::new(move |session_id: &str, exit_code: Option<i32>| {
            // During app shutdown the IDs were already captured; don't let PTY teardown race it.
            if shutting_down.load(Ordering::SeqCst) {
                return;
            }
            sizes_exit
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(session_id);
            let started = started_exit
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(session_id)
                .copied()
                .unwrap_or_else(|| Utc::now() - chrono::Duration::minutes(5));
            let enters = enters_exit
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(session_id)
                .cloned()
                .unwrap_or_default();

            let links_dir = agent_links_dir();
            let (updated, snapshot_to_save) = {
                let mut guard = sessions_exit.write().unwrap_or_else(|e| e.into_inner());
                let claimed = claimed_agent_session_ids(&guard, session_id);
                let updated = if let Some(record) = guard.iter_mut().find(|s| s.id == session_id) {
                    if record.status == SessionStatus::Sleeping {
                        None
                    } else {
                        let min_ms = Some(started.timestamp_millis().saturating_sub(2_000));
                        if let Some(link) = valid_hook_link_for_session(
                            &links_dir,
                            record,
                            min_ms,
                            is_agy_subagent_conversation,
                        ) {
                            apply_hook_link_to_record(record, &link, &presets_exit);
                        } else if let Some(found_id) = resolve_single_session_id(
                            record,
                            started,
                            &enters,
                            &claimed,
                            &links_dir,
                            None,
                            agy_conversation_exists,
                            is_agy_subagent_conversation,
                        ) {
                            if record.agent_session_id.as_deref() != Some(found_id.as_str()) {
                                let old = record.agent_session_id.clone();
                                record.set_agent_session_id_preserving(Some(found_id.clone()));
                                tracing::info!(
                                    session_id = %record.id,
                                    old = ?old,
                                    new = %found_id,
                                    "Captured agent session ID on PTY exit"
                                );
                            }
                        }
                        record.status = SessionStatus::Exited;
                        record.active_agent = None;
                        record.pid = None;
                        record.memory_mb = 0.0;
                        record.exit_code = exit_code;
                        record.last_active_at = Utc::now().to_rfc3339();
                        Some(record.clone())
                    }
                } else {
                    None
                };
                let should_save = updated.is_some();
                (updated, should_save)
            };

            if snapshot_to_save {
                persist_latest_sessions(&save_lock, &persistence_blocked, &sessions_exit);
            }
            if let Some(session) = updated {
                let _ = app_exit.emit("session-updated", SessionUpdatedEvent { session });
            }
        });

        (on_output, on_exit)
    }

    pub fn create_session(
        &self,
        app: &AppHandle,
        preset_id: &str,
        cwd: Option<String>,
        title: Option<String>,
        cols: u16,
        rows: u16,
    ) -> VeloxResult<SessionRecord> {
        self.create_session_with_worktree(
            app,
            preset_id,
            cwd,
            title,
            cols,
            rows,
            None,
            NewSessionExtras::default(),
        )
    }

    /// Opens a visible PowerShell tab in the home folder that runs `script` once and stays open.
    /// Waking the tab later opens a plain shell: the script is not part of the session record.
    pub fn create_script_session(
        &self,
        app: &AppHandle,
        title: Option<String>,
        cols: u16,
        rows: u16,
        script: String,
    ) -> VeloxResult<SessionRecord> {
        self.create_session_with_worktree(
            app,
            "shell",
            Some(home_dir().to_string_lossy().into_owned()),
            title,
            cols,
            rows,
            None,
            NewSessionExtras {
                startup_script: Some(script),
                ..Default::default()
            },
        )
    }

    // == Lane I ==
    #[allow(clippy::too_many_arguments)]
    pub fn create_session_with_worktree(
        &self,
        app: &AppHandle,
        preset_id: &str,
        cwd: Option<String>,
        title: Option<String>,
        cols: u16,
        rows: u16,
        worktree: Option<WorktreeInfo>,
        extras: NewSessionExtras,
    ) -> VeloxResult<SessionRecord> {
        let _lifecycle = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        let mut preset = self.find_preset(preset_id)?;
        if let Some(options) = &extras.launch_options {
            apply_launch_options(&mut preset, options);
        }
        if let (AgentKind::Shell, Some(script)) = (preset.kind, &extras.startup_script) {
            preset.args.extend([
                "-NoExit".to_string(),
                "-EncodedCommand".to_string(),
                encode_powershell_command(script),
            ]);
        }

        // Resolve working directory and persist in recent_dirs without holding config lock across sync_all
        let (resolved_cwd, cfg_to_save) = {
            let mut cfg = self.config.write().unwrap_or_else(|e| e.into_inner());
            let dir = if let Some(ref wt) = worktree {
                cfg.record_recent_dir(&wt.repo_root);
                wt.path.clone()
            } else {
                let d = cwd
                    .filter(|d| !d.trim().is_empty())
                    .unwrap_or_else(|| cfg.default_cwd.clone());
                cfg.record_recent_dir(&d);
                d
            };
            (dir, cfg.clone())
        };
        let _ = cfg_to_save.save();

        let resolved_title = title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| {
            Path::new(&resolved_cwd)
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| preset.label.clone())
        });

        // Nobody is watching a worker's terminal to answer AGY's trust question.
        if preset.kind == AgentKind::Agy && extras.spawned_by.is_some() && worktree.is_some() {
            let home = home_dir();
            let data_dir = preset
                .profile
                .as_deref()
                .filter(|_| is_isolated_agy_preset(&preset))
                .and_then(|p| agy_isolated_profile_dir(&home, p))
                .unwrap_or_else(|| home.join(".gemini").join("antigravity-cli"));
            if let Err(err) = trust_agy_workspace(&data_dir, &resolved_cwd) {
                tracing::warn!(%err, cwd = %resolved_cwd, "Could not mark worker folder as trusted for AGY");
            }
        }

        let session_id = uuid::Uuid::new_v4().to_string();
        let now = Utc::now();
        let now_str = now.to_rfc3339();

        let record = SessionRecord {
            id: session_id.clone(),
            title: resolved_title,
            agent_kind: preset.kind,
            active_agent: None,
            preset_id: preset.id.clone(),
            profile: preset.profile.clone(),
            cwd: resolved_cwd.clone(),
            status: SessionStatus::Starting,
            // Claude lets us choose the conversation ID up-front, so this tab always knows
            // exactly which transcript to `--resume` later.
            agent_session_id: (preset.kind == AgentKind::Claude)
                .then(|| uuid::Uuid::new_v4().to_string()),
            previous_agent_session_ids: Vec::new(),
            wake_as_shell: preset.kind == crate::domain::agent::AgentKind::Shell,
            pid: None,
            memory_mb: 0.0,
            created_at: now_str.clone(),
            last_active_at: now_str,
            exit_code: None,
            shared: false,
            keep_awake: false,
            worktree,
            spawned_by: extras.spawned_by,
            relayed_to: None,
            relayed_from: Vec::new(),
            launch_options: extras.launch_options,
        };

        // Insert record before spawn so early PTY output callbacks find the session
        {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            guard.push(record.clone());
        }
        self.started_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(session_id.clone(), now);
        self.touch_activity(&session_id);
        self.enter_timestamps
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&session_id);
        self.drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&session_id);
        remove_agent_link(&session_id);

        let launch = match record.agent_session_id.as_deref() {
            Some(id) => AgentLaunch::NewWithId(id),
            None => AgentLaunch::Fresh,
        };
        let spec = self.prepare_spawn_spec(
            &preset,
            Path::new(&resolved_cwd),
            launch,
            &session_id,
            &record.title,
        );

        // The tab is returned right away in `Starting`; the slow part (credential swap, ConPTY
        // spawn) finishes in the background and is announced with `session-updated`.
        let spawn_token = self.bump_spawn_token(&session_id);
        self.spawn_in_background(
            app,
            &session_id,
            spawn_token,
            preset,
            true,
            SpawnFailure::RemoveTab,
            spec,
            cols,
            rows,
        );
        Ok(record)
    }

    /// Finish opening a tab off the IPC thread: swap the agent profile (AGY runs a PowerShell
    /// helper that takes seconds), spawn the ConPTY, then flip the record to `Running`.
    /// If the tab was closed, put to sleep, or superseded by a newer wake meanwhile, the fresh
    /// PTY is torn down by its exact generation without touching the newer spawn.
    #[allow(clippy::too_many_arguments)]
    fn spawn_in_background(
        &self,
        app: &AppHandle,
        session_id: &str,
        spawn_token: u64,
        preset: AgentPreset,
        prepare_profile: bool,
        on_failure: SpawnFailure,
        spec: AgentSpawnSpec,
        cols: u16,
        rows: u16,
    ) {
        let (on_output, on_exit) = self.build_callbacks(app.clone(), preset.kind, session_id);
        let pty = Arc::clone(&self.pty);
        let pending_sizes = Arc::clone(&self.pending_sizes);
        let pty_sizes = Arc::clone(&self.pty_sizes);
        let tap = Arc::clone(&self.tap);
        let sessions = Arc::clone(&self.sessions);
        let started_at = Arc::clone(&self.started_at);
        let shutting_down = Arc::clone(&self.shutting_down);
        let persistence_blocked = Arc::clone(&self.persistence_blocked);
        let save_lock = Arc::clone(&self.save_lock);
        let spawn_tokens = Arc::clone(&self.spawn_tokens);
        let app = app.clone();
        let session_id = session_id.to_string();

        let job = move || {
            let token_is_current = || {
                spawn_tokens
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&session_id)
                    .copied()
                    == Some(spawn_token)
            };

            // Held until this PTY is spawned and tracked, so no other tab can swap the shared
            // AGY credential to another account before this agent has read it.
            let mut profile_lease = if prepare_profile {
                prepare_agent_profile(&preset)
            } else {
                None
            };
            let auth_log = agy_auth_log_path(&preset, &session_id)
                .map(|log| (AgyProfileLease::log_offset(&log), log));
            let wanted = |sessions: &RwLock<Vec<SessionRecord>>| {
                !shutting_down.load(Ordering::SeqCst)
                    && token_is_current()
                    && sessions
                        .read()
                        .unwrap_or_else(|e| e.into_inner())
                        .iter()
                        .any(|s| s.id == session_id && is_pending_or_live(s.status))
            };
            if !wanted(&sessions) {
                return;
            }

            // The pane usually measured itself while the PTY did not exist yet: use that size.
            let take_size = || {
                pending_sizes
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&session_id)
            };
            let (cols, rows) = take_size().unwrap_or((cols, rows));
            let result =
                pty.spawn_with_generation(&session_id, &spec, cols, rows, on_output, on_exit);
            if let (Some(lease), Some((offset, log)), true) =
                (profile_lease.as_mut(), auth_log, result.is_ok())
            {
                lease.track(log.clone(), offset);
                if let Some(profile) = preset.profile.clone() {
                    let tokens = Arc::clone(&spawn_tokens);
                    let id = session_id.clone();
                    let still_current = move || {
                        tokens.lock().unwrap_or_else(|e| e.into_inner()).get(&id).copied()
                            == Some(spawn_token)
                    };
                    verify_agy_account(
                        app.clone(),
                        session_id.clone(),
                        profile,
                        log,
                        offset,
                        still_current,
                    );
                }
            }
            drop(profile_lease);

            let outcome = {
                let mut guard = sessions.write().unwrap_or_else(|e| e.into_inner());
                let still_wanted = !shutting_down.load(Ordering::SeqCst) && token_is_current();
                match guard.iter_mut().find(|s| s.id == session_id) {
                    Some(record) if still_wanted && is_pending_or_live(record.status) => {
                        match &result {
                            Ok((pid, _pty_gen)) => {
                                record.pid = Some(*pid);
                                record.exit_code = None;
                                // Early output may already have set a more precise status.
                                if record.status == SessionStatus::Starting {
                                    record.status = SessionStatus::Running;
                                }
                            }
                            Err(_) => {
                                // Wake failures go back to sleep with the conversation ID they
                                // had; create failures drop the tab, as the synchronous path did.
                                record.status = SessionStatus::Sleeping;
                                record.pid = None;
                                if let SpawnFailure::BackToSleep(previous_id, previous_history) =
                                    &on_failure
                                {
                                    record.agent_session_id = previous_id.clone();
                                    record.previous_agent_session_ids = previous_history.clone();
                                }
                            }
                        }
                        let session = record.clone();
                        if result.is_err() && on_failure == SpawnFailure::RemoveTab {
                            guard.retain(|s| s.id != session_id);
                        }
                        Some(session)
                    }
                    _ => None,
                }
            };

            match outcome {
                None => {
                    // Closed, hibernated, superseded by a newer wake, or shutting down.
                    // Kill ONLY our exact PTY generation so we never tear down a newer wake's PTY.
                    if let Ok((_, pty_gen)) = &result {
                        let _ = pty.kill_generation(&session_id, *pty_gen);
                    }
                }
                Some(session) => {
                    if result.is_ok() {
                        // Reset spawn grace timestamp now that the PTY actually started (after profile swap).
                        started_at
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .insert(session_id.clone(), Utc::now());
                        let mut final_cols = cols.max(10);
                        let mut final_rows = rows.max(2);
                        // A resize that raced with the spawn was parked instead of applied.
                        if let Some((c, r)) = take_size() {
                            if pty.resize(&session_id, c, r).is_ok() {
                                final_cols = c.max(10);
                                final_rows = r.max(2);
                            }
                        }
                        pty_sizes
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .insert(session_id.clone(), (final_cols, final_rows));
                        if let Some(t) = tap
                            .read()
                            .unwrap_or_else(|e| e.into_inner())
                            .as_ref()
                            .cloned()
                        {
                            t.on_resize(&session_id, final_cols, final_rows);
                        }
                    }

                    persist_latest_sessions(&save_lock, &persistence_blocked, &sessions);
                    if let Err(err) = &result {
                        tracing::warn!(session_id = %session_id, %err, "Failed to start session");
                        let _ = app.emit(
                            "session-spawn-failed",
                            SessionSpawnFailedEvent {
                                session_id: session_id.clone(),
                                message: err.to_string(),
                                removed: on_failure == SpawnFailure::RemoveTab,
                            },
                        );
                        if on_failure == SpawnFailure::RemoveTab {
                            return;
                        }
                    }
                    let _ = app.emit("session-updated", SessionUpdatedEvent { session });
                }
            }
        };

        let job = Arc::new(Mutex::new(Some(job)));
        let job_thread = Arc::clone(&job);
        let spawned = std::thread::Builder::new()
            .name("velox-session-spawn".to_string())
            .spawn(move || {
                if let Some(f) = job_thread.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    f();
                }
            });
        if spawned.is_err() {
            // Could not get a thread: do it inline rather than leave the tab stuck in Starting.
            if let Some(f) = job.lock().unwrap_or_else(|e| e.into_inner()).take() {
                f();
            }
        }
    }

    pub fn wake_session(
        &self,
        app: &AppHandle,
        session_id: &str,
        cols: u16,
        rows: u16,
    ) -> VeloxResult<SessionRecord> {
        let _lifecycle = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        let existing = {
            let guard = self.sessions.read().unwrap_or_else(|e| e.into_inner());
            guard
                .iter()
                .find(|s| s.id == session_id)
                .cloned()
                .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?
        };

        // Already running, or a wake/create for it is still spawning (double click).
        if existing.status == SessionStatus::Starting || self.pty.is_alive(session_id) {
            return Ok(existing);
        }

        let (mut preset, resume_id, is_shell_wake) =
            select_wake_preset_and_resume(&self.presets(), &existing)?;

        // If a Claude conversation was recorded under one profile (or none) and its transcript
        // lives in another profile directory, wake with the owning profile so `--resume` succeeds.
        let mut resolved_profile_change = false;
        if !is_shell_wake && preset.kind == AgentKind::Claude {
            if let Some(id) = resume_id {
                let current_profile = preset.profile.as_deref().or(existing.profile.as_deref());
                if let Some((_, owner_profile)) =
                    find_claude_transcript_with_profile(current_profile, id)
                {
                    if owner_profile.as_deref() != preset.profile.as_deref() {
                        if let Some(matching) =
                            build_claude_preset_for_profile(&self.presets(), owner_profile.as_deref())
                        {
                            tracing::info!(
                                session_id,
                                old_preset = %preset.id,
                                new_preset = %matching.id,
                                "Switching Claude preset on wake to match transcript profile"
                            );
                            preset = matching;
                            resolved_profile_change = true;
                        }
                    }
                }
            }
        }

        if let Some(options) = &existing.launch_options {
            if preset.kind == existing.agent_kind {
                apply_launch_options(&mut preset, options);
            }
        }

        // Only resume conversations that really exist and have content; otherwise preserve the
        // old ID in `previous_agent_session_ids`, log why it wasn't resumable, and start fresh.
        // We never steal another folder's conversation via mtime heuristics.
        let claimed = {
            let guard = self.sessions.read().unwrap_or_else(|e| e.into_inner());
            claimed_agent_session_ids(&guard, session_id)
        };
        let profile = preset.profile.as_deref().or(existing.profile.as_deref());
        let (next_agent_session_id, resume, archived_unusable): (
            Option<String>,
            bool,
            Option<String>,
        ) = if is_shell_wake {
            (existing.agent_session_id.clone(), false, None)
        } else {
            let mut rejected_old: Option<String> = None;
            let usable = match resume_id {
                Some(id) if claimed.contains(id) => {
                    tracing::warn!(
                        session_id,
                        old_id = %id,
                        "Stored conversation is already owned by another tab; preserving in previous_agent_session_ids and starting fresh"
                    );
                    rejected_old = Some(id.to_string());
                    None
                }
                Some(id) => match check_agent_session_resumable(preset.kind, profile, id) {
                    Resumability::Resumable => Some(id.to_string()),
                    Resumability::NotResumable(reason) => {
                        tracing::warn!(
                            session_id,
                            old_id = %id,
                            reason = %reason,
                            "Stored conversation is not resumable; preserving in previous_agent_session_ids and starting fresh"
                        );
                        rejected_old = Some(id.to_string());
                        None
                    }
                },
                None => None,
            };
            match usable {
                Some(id) => (Some(id), true, None),
                None if preset.kind == AgentKind::Claude => {
                    (Some(uuid::Uuid::new_v4().to_string()), false, rejected_old)
                }
                None => (None, false, rejected_old),
            }
        };
        let launch = match next_agent_session_id.as_deref() {
            Some(id) if resume => AgentLaunch::Resume(id),
            Some(id) if !is_shell_wake && preset.kind == AgentKind::Claude => {
                AgentLaunch::NewWithId(id)
            }
            _ => AgentLaunch::Fresh,
        };

        self.pty_sizes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        let _ = self.pty.kill(session_id);

        let now = Utc::now();
        self.started_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(session_id.to_string(), now);
        self.touch_activity(session_id);
        self.enter_timestamps
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        self.drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        remove_agent_link(session_id);

        let spec = self.prepare_spawn_spec(
            &preset,
            Path::new(&existing.cwd),
            launch,
            session_id,
            &existing.title,
        );

        // Claim the conversation ID now (so a parallel wake sees it) and show the tab as
        // Starting; the spawn itself finishes in the background.
        let updated = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            let record = guard
                .iter_mut()
                .find(|s| s.id == session_id)
                .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
            record.status = SessionStatus::Starting;
            record.active_agent = None;
            if resolved_profile_change {
                record.preset_id = preset.id.clone();
                record.profile = preset.profile.clone();
            }
            if let Some(old_id) = archived_unusable.as_deref() {
                record.preserve_previous_agent_session_id(old_id);
            }
            record.agent_session_id = next_agent_session_id;
            record.pid = None;
            record.exit_code = None;
            record.last_active_at = now.to_rfc3339();
            record.clone()
        };
        let _ = app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: updated.clone(),
            },
        );

        let spawn_token = self.bump_spawn_token(session_id);
        self.spawn_in_background(
            app,
            session_id,
            spawn_token,
            preset,
            !is_shell_wake,
            SpawnFailure::BackToSleep(
                existing.agent_session_id.clone(),
                existing.previous_agent_session_ids.clone(),
            ),
            spec,
            cols,
            rows,
        );
        Ok(updated)
    }

    pub fn sleep_session(&self, app: &AppHandle, session_id: &str) -> VeloxResult<SessionRecord> {
        self.sleep_session_inner(app, session_id, true)
    }

    fn sleep_session_inner(
        &self,
        app: &AppHandle,
        session_id: &str,
        persist: bool,
    ) -> VeloxResult<SessionRecord> {
        let _lifecycle = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        let _ = self.bump_spawn_token(session_id);
        let started = self
            .started_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .copied()
            .unwrap_or_else(|| Utc::now() - chrono::Duration::hours(1));
        let enters = self
            .enter_timestamps
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .cloned()
            .unwrap_or_default();

        // Capture resume session ID deterministically before terminating the PTY tree.
        let links_dir = agent_links_dir();
        let (needs_agy_history, claimed, snapshot_record) = {
            let guard = self.sessions.read().unwrap_or_else(|e| e.into_inner());
            let record = guard
                .iter()
                .find(|s| s.id == session_id)
                .cloned()
                .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
            let needs_agy = record.agent_kind == AgentKind::Agy && record.agent_session_id.is_none();
            (
                needs_agy,
                claimed_agent_session_ids(&guard, session_id),
                record,
            )
        };
        let min_ms = Some(started.timestamp_millis().saturating_sub(2_000));
        let hook_link = valid_hook_link_for_session(
            &links_dir,
            &snapshot_record,
            min_ms,
            is_agy_subagent_conversation,
        );
        let agy_history = if hook_link.is_none() && needs_agy_history {
            read_agy_history_cached()
        } else {
            None
        };
        let discovered_id = if hook_link.is_some() {
            None
        } else {
            resolve_single_session_id(
                &snapshot_record,
                started,
                &enters,
                &claimed,
                &links_dir,
                agy_history.as_deref().map(Vec::as_slice),
                agy_conversation_exists,
                is_agy_subagent_conversation,
            )
        };

        // Mark sleeping BEFORE kill so the reader thread's on_exit does not flip status to Exited
        let updated = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            let record = guard
                .iter_mut()
                .find(|s| s.id == session_id)
                .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
            let promoted_by_link = if let Some(ref link) = hook_link {
                apply_hook_link_to_record(record, link, &self.presets())
            } else {
                false
            };
            if let Some(id) = discovered_id {
                if record.agent_session_id.as_deref() != Some(id.as_str()) {
                    let old = record.agent_session_id.clone();
                    record.set_agent_session_id_preserving(Some(id.clone()));
                    tracing::info!(
                        session_id = %record.id,
                        old = ?old,
                        new = %id,
                        "Captured agent session ID before sleep"
                    );
                }
            }
            if !promoted_by_link {
                if record.active_agent == Some(crate::domain::agent::AgentKind::Shell) {
                    record.wake_as_shell = true;
                } else if record.active_agent.is_some() {
                    record.wake_as_shell = false;
                }
            }
            record.active_agent = None;
            record.status = SessionStatus::Sleeping;
            record.pid = None;
            record.memory_mb = 0.0;
            record.exit_code = None;
            record.last_active_at = Utc::now().to_rfc3339();
            record.clone()
        };

        self.pty_sizes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        let _ = self.pty.kill(session_id);
        self.end_mcp_session(session_id);
        if persist {
            self.persist_current_sessions();
        }
        let _ = app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: updated.clone(),
            },
        );

        Ok(updated)
    }

    pub fn sleep_idle_sessions(
        &self,
        app: &AppHandle,
        exclude_session_id: Option<&str>,
    ) -> VeloxResult<Vec<SessionRecord>> {
        let targets: Vec<String> = {
            let guard = self.sessions.read().unwrap_or_else(|e| e.into_inner());
            idle_sleep_targets(&guard, exclude_session_id)
        };

        let mut any_slept = false;
        for id in targets {
            if self.sleep_session_inner(app, &id, false).is_ok() {
                any_slept = true;
            }
        }
        if any_slept {
            self.persist_current_sessions();
        }

        Ok(self.list_sessions())
    }

    pub fn close_session(&self, _app: &AppHandle, session_id: &str) -> VeloxResult<()> {
        let _lifecycle = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        self.spawn_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        self.pending_sizes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        self.pty_sizes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        let _ = self.pty.kill(session_id);
        self.end_mcp_session(session_id);
        {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            guard.retain(|s| s.id != session_id);
        }
        self.last_activity
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        self.started_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        self.enter_timestamps
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        self.drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
        remove_session_files(session_id);
        self.persist_current_sessions();
        Ok(())
    }

    pub fn rename_session(
        &self,
        app: &AppHandle,
        session_id: &str,
        title: String,
    ) -> VeloxResult<SessionRecord> {
        let clean = title.trim();
        if clean.is_empty() {
            return Err(VeloxError::InvalidInput(
                "Session title cannot be empty".to_string(),
            ));
        }

        let updated = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            let record = guard
                .iter_mut()
                .find(|s| s.id == session_id)
                .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
            record.title = clean.to_string();
            record.clone()
        };

        self.persist_current_sessions();
        let _ = app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: updated.clone(),
            },
        );
        Ok(updated)
    }

    pub fn move_session_cwd(
        &self,
        app: &AppHandle,
        session_id: &str,
        cwd: String,
    ) -> VeloxResult<SessionRecord> {
        let (updated, changed, should_cd_shell) = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            update_session_cwd_in_list(&mut guard, session_id, &cwd)?
        };

        if !changed {
            return Ok(updated);
        }

        let clean = updated.cwd.clone();
        let cfg_to_save = {
            let mut cfg = self.config.write().unwrap_or_else(|e| e.into_inner());
            cfg.record_recent_dir(&clean);
            cfg.clone()
        };
        let _ = cfg_to_save.save();

        if should_cd_shell && self.pty.is_alive(session_id) {
            let escaped = clean.replace('\'', "''");
            let cmd = format!("Set-Location -LiteralPath '{escaped}'\r");
            let _ = self.pty.write(session_id, cmd.as_bytes());
        }

        self.persist_current_sessions();
        let _ = app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: updated.clone(),
            },
        );
        Ok(updated)
    }

    pub fn reorder_sessions(&self, session_ids: &[String]) -> Vec<SessionRecord> {
        let snapshot = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            apply_session_order(&mut guard, session_ids);
            guard.clone()
        };
        self.persist_current_sessions();
        snapshot
    }

    pub fn set_session_shared(
        &self,
        app: &AppHandle,
        session_id: &str,
        shared: bool,
    ) -> VeloxResult<SessionRecord> {
        let updated = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            let record = guard
                .iter_mut()
                .find(|s| s.id == session_id)
                .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
            record.shared = shared;
            record.clone()
        };

        self.persist_current_sessions();
        let _ = app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: updated.clone(),
            },
        );
        Ok(updated)
    }

    // == Lane S ==
    /// Pins (or unpins) a session as "always awake". Does not wake or sleep it by itself.
    pub fn set_session_keep_awake(
        &self,
        app: &AppHandle,
        session_id: &str,
        keep_awake: bool,
    ) -> VeloxResult<SessionRecord> {
        let updated = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            let record = guard
                .iter_mut()
                .find(|s| s.id == session_id)
                .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;
            record.keep_awake = keep_awake;
            record.clone()
        };

        self.persist_current_sessions();
        let _ = app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: updated.clone(),
            },
        );
        Ok(updated)
    }

    /// Input that does not come from the user's own pane: what Velox types, a phone, a teammate.
    pub fn write_pty_bytes(&self, session_id: &str, data: &[u8]) -> VeloxResult<()> {
        self.write_pty_raw(session_id, data)?;
        // Its Enter or Ctrl+C empties the prompt, with whatever the user had there.
        if data.ends_with(b"\r") || data == b"\x03" {
            self.forget_draft(session_id);
        }
        Ok(())
    }

    fn forget_draft(&self, session_id: &str) {
        self.drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
    }

    fn write_pty_raw(&self, session_id: &str, data: &[u8]) -> VeloxResult<()> {
        self.touch_activity(session_id);
        if data.contains(&b'\r') || data.contains(&b'\n') {
            let now_ms = Utc::now().timestamp_millis();
            let mut enters = self
                .enter_timestamps
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let queue = if let Some(q) = enters.get_mut(session_id) {
                q
            } else {
                enters.entry(session_id.to_string()).or_default()
            };
            queue.push_back(now_ms);
            while queue.len() > MAX_ENTER_TIMESTAMPS_PER_SESSION {
                queue.pop_front();
            }
        }
        self.pty.write(session_id, data)
    }

    /// Input from the user's own terminal pane. Anything else goes through `write_pty_bytes`.
    pub fn write_pty(&self, session_id: &str, data: &str) -> VeloxResult<()> {
        let shell = self
            .sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|s| s.id == session_id)
            .is_some_and(|s| s.active_agent.unwrap_or(s.agent_kind) == AgentKind::Shell);
        self.drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(session_id.to_string())
            .or_default()
            .on_input(data, shell, Instant::now());
        let written = self.write_pty_raw(session_id, data.as_bytes());
        if written.is_err() {
            // The text never reached the terminal.
            self.forget_draft(session_id);
        }
        written
    }

    /// The user is writing there: typing a message now would mix both texts and send them.
    pub fn user_is_typing(&self, session_id: &str) -> bool {
        self.drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .is_some_and(|draft| draft.holds_messages(Instant::now()))
    }

    pub fn resize_pty(&self, session_id: &str, cols: u16, rows: u16) -> VeloxResult<()> {
        if !self.pty.is_alive(session_id) {
            // Still spawning: remember the size so the agent starts with the real pane size.
            let starting = self
                .sessions
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .any(|s| s.id == session_id && s.status == SessionStatus::Starting);
            if starting {
                let mut pending = self
                    .pending_sizes
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if let Some(slot) = pending.get_mut(session_id) {
                    *slot = (cols, rows);
                } else {
                    pending.insert(session_id.to_string(), (cols, rows));
                }
            }
            return Ok(());
        }
        self.pty.resize(session_id, cols, rows)?;
        let clamped = (cols.max(10), rows.max(2));
        {
            let mut sizes = self.pty_sizes.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(slot) = sizes.get_mut(session_id) {
                *slot = clamped;
            } else {
                sizes.insert(session_id.to_string(), clamped);
            }
        }
        if let Some(tap) = self
            .tap
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .cloned()
        {
            tap.on_resize(session_id, clamped.0, clamped.1);
        }
        Ok(())
    }

    /// Scrollback snapshot as one binary frame (16-byte stream-position header, see `frame`).
    pub fn get_scrollback_frame(&self, session_id: &str) -> Vec<u8> {
        let (bytes, pos) = self.pty.get_scrollback_with_pos(session_id);
        encode_frame(pos, &bytes)
    }

    pub fn apply_ram_telemetry(&self, session_ram: &HashMap<String, f64>) {
        let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
        for s in guard.iter_mut() {
            if s.status == SessionStatus::Sleeping || s.status == SessionStatus::Exited {
                s.memory_mb = 0.0;
            } else if let Some(&mb) = session_ram.get(&s.id) {
                s.memory_mb = mb;
            }
        }
    }

    pub fn apply_telemetry(
        &self,
        app: &AppHandle,
        session_ram: &HashMap<String, f64>,
        active_agents: &HashMap<String, Option<AgentKind>>,
    ) {
        let now = Utc::now();
        let started_snapshot = self
            .started_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();

        let (changed, snapshot_to_persist) = {
            let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
            let mut changed = Vec::new();
            let mut promoted = false;
            for s in guard.iter_mut() {
                if s.status == SessionStatus::Sleeping || s.status == SessionStatus::Exited {
                    s.memory_mb = 0.0;
                    continue;
                }
                if let Some(&mb) = session_ram.get(&s.id) {
                    s.memory_mb = mb;
                }
                if s.status == SessionStatus::Starting {
                    continue;
                }
                if let Some(&detected) = active_agents.get(&s.id) {
                    let elapsed_secs = started_snapshot
                        .get(&s.id)
                        .map(|started| now.signed_duration_since(*started).num_seconds())
                        .unwrap_or(SPAWN_GRACE_SECS);
                    let next = resolve_next_active_agent(s, detected, elapsed_secs);
                    let mut record_changed = false;
                    if let Some(kind) = next {
                        s.wake_as_shell = kind == AgentKind::Shell;
                        if s.agent_kind == AgentKind::Shell && kind != AgentKind::Shell {
                            s.agent_kind = kind;
                            if kind == AgentKind::Agy && s.profile.is_none() {
                                s.profile = read_active_agy_profile();
                            }
                            if kind == AgentKind::Claude && s.profile.is_none() {
                                s.preset_id = "claude".to_string();
                            } else if let Some(preset) = find_preset_for_agent(
                                &self.presets(),
                                kind,
                                s.profile.as_deref(),
                            ) {
                                s.preset_id = preset.id.clone();
                            }
                            record_changed = true;
                            promoted = true;
                            tracing::info!(
                                session_id = %s.id,
                                agent = ?kind,
                                profile = ?s.profile,
                                preset = %s.preset_id,
                                "Promoted shell tab to detected agent"
                            );
                        }
                    }
                    if s.active_agent != next {
                        s.active_agent = next;
                        record_changed = true;
                    }
                    if record_changed {
                        changed.push(s.clone());
                    }
                }
            }
            (changed, promoted)
        };

        if snapshot_to_persist {
            self.persist_current_sessions();
        }
        for session in changed {
            let _ = app.emit("session-updated", SessionUpdatedEvent { session });
        }
    }

    pub fn hibernate_stale_sessions(&self, app: &AppHandle) {
        let minutes = self
            .config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .auto_hibernate_minutes;
        if minutes == 0 {
            return;
        }
        let threshold_ms = minutes.saturating_mul(60).saturating_mul(1000);
        let now_ms = self.activity_now_ms();

        let activity = self.last_activity.read().unwrap_or_else(|e| e.into_inner());
        let stale_ids: Vec<String> = {
            let guard = self.sessions.read().unwrap_or_else(|e| e.into_inner());
            stale_session_ids(
                &guard,
                |id| activity.get(id).map(|last| last.load(Ordering::Relaxed)),
                now_ms,
                threshold_ms,
            )
        };
        drop(activity);

        let mut any_slept = false;
        for id in stale_ids {
            tracing::info!(session_id = %id, minutes, "Auto-hibernating idle session");
            if self.sleep_session_inner(app, &id, false).is_ok() {
                any_slept = true;
            }
        }
        if any_slept {
            self.persist_current_sessions();
        }
    }

    /// Reconcile live agent conversation IDs using deterministic hook link files (for Claude &
    /// AGY) and unique Enter-timestamp matching (AGY fallback when unlinked). Never overwrites a
    /// stored ID without strong evidence.
    fn refresh_live_agent_session_ids(&self) -> Vec<SessionRecord> {
        let started_snapshot = self
            .started_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let enters_snapshot = self
            .enter_timestamps
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let sessions_snapshot = self.sessions.read().unwrap_or_else(|e| e.into_inner()).clone();

        // Perform all disk I/O (hook links, history.jsonl, conv_exists) without holding `sessions`.
        let links_dir = agent_links_dir();
        let mut hook_links: Vec<(String, AgentLinkRecord)> = Vec::new();
        let mut live_agy_candidates: Vec<AgyMatchCandidate> = Vec::new();
        let mut has_unlinked_agy_with_enters = false;
        let mut claimed: HashSet<String> = sessions_snapshot
            .iter()
            .filter_map(|s| s.agent_session_id.clone())
            .collect();

        for record in sessions_snapshot {
            if matches!(record.status, SessionStatus::Sleeping | SessionStatus::Exited) {
                continue;
            }
            let Some(started) = started_snapshot.get(&record.id).copied() else {
                continue;
            };
            let min_ms = Some(started.timestamp_millis().saturating_sub(2_000));
            if let Some(link) =
                valid_hook_link_for_session(&links_dir, &record, min_ms, is_agy_subagent_conversation)
            {
                let mut probe = record.clone();
                if apply_hook_link_to_record(&mut probe, &link, &self.presets()) {
                    claimed.insert(link.agent_session_id.clone());
                    hook_links.push((record.id.clone(), link));
                }
                if probe.agent_kind == AgentKind::Agy {
                    let enters = enters_snapshot
                        .get(&record.id)
                        .map(|q| q.iter().copied().collect())
                        .unwrap_or_default();
                    live_agy_candidates.push(AgyMatchCandidate {
                        velox_session_id: record.id,
                        started_at_ms: started.timestamp_millis(),
                        enter_timestamps_ms: enters,
                    });
                }
                continue;
            }

            if record.agent_kind == AgentKind::Agy {
                let enters: Vec<i64> = enters_snapshot
                    .get(&record.id)
                    .map(|q| q.iter().copied().collect())
                    .unwrap_or_default();
                if record.agent_session_id.is_none() && !enters.is_empty() {
                    has_unlinked_agy_with_enters = true;
                }
                live_agy_candidates.push(AgyMatchCandidate {
                    velox_session_id: record.id,
                    started_at_ms: started.timestamp_millis(),
                    enter_timestamps_ms: enters,
                });
            }
        }

        let agy_matches = if has_unlinked_agy_with_enters {
            if let Some(history) = read_agy_history_cached() {
                match_agy_history_entries(&history, &live_agy_candidates, &claimed, |id| {
                    agy_conversation_exists(id) && !is_agy_subagent_conversation(id)
                })
            } else {
                HashMap::new()
            }
        } else {
            HashMap::new()
        };

        if hook_links.is_empty() && agy_matches.is_empty() {
            return Vec::new();
        }

        let mut guard = self.sessions.write().unwrap_or_else(|e| e.into_inner());
        let mut changed = Vec::new();
        let mut changed_ids = HashSet::new();

        for (session_id, link) in hook_links {
            if let Some(record) = guard.iter_mut().find(|s| s.id == session_id) {
                if !matches!(record.status, SessionStatus::Sleeping | SessionStatus::Exited)
                    && apply_hook_link_to_record(record, &link, &self.presets())
                    && changed_ids.insert(record.id.clone())
                {
                    changed.push(record.clone());
                }
            }
        }

        for (tab_id, conv_id) in agy_matches {
            let already_claimed = guard
                .iter()
                .any(|s| s.agent_session_id.as_deref() == Some(conv_id.as_str()));
            if already_claimed {
                continue;
            }
            if let Some(record) = guard.iter_mut().find(|s| s.id == tab_id) {
                if !matches!(record.status, SessionStatus::Sleeping | SessionStatus::Exited)
                    && record.agent_session_id.is_none()
                {
                    record.agent_session_id = Some(conv_id.clone());
                    tracing::info!(
                        session_id = %record.id,
                        new = %conv_id,
                        "Assigned AGY conversation ID from unique Enter timestamp"
                    );
                    if let Some(existing) = changed.iter_mut().find(|s| s.id == record.id) {
                        *existing = record.clone();
                    } else {
                        changed.push(record.clone());
                    }
                }
            }
        }

        changed
    }

    /// Periodically persist the current conversation IDs so a crash or forced close still
    /// resumes the right conversations.
    pub fn refresh_agent_session_ids(&self, app: &AppHandle) {
        let changed = self.refresh_live_agent_session_ids();
        if changed.is_empty() {
            return;
        }
        self.persist_current_sessions();
        for session in changed {
            let _ = app.emit("session-updated", SessionUpdatedEvent { session });
        }
    }

    /// Flush live conversation links and persist `sessions.json` without killing PTYs (used on
    /// Windows `WM_QUERYENDSESSION`).
    pub fn persist_snapshot(&self) {
        self.refresh_live_agent_session_ids();
        self.persist_current_sessions();
    }

    /// Wake the sessions that were awake when Velox last closed (the rest stay asleep).
    /// Runs once, after the app handle is set; one at a time so agents don't all start together.
    pub fn wake_restored_sessions(&self) {
        let ids = std::mem::take(&mut *self.restore_awake.lock().unwrap_or_else(|e| e.into_inner()));
        for (i, id) in ids.iter().enumerate() {
            if self.shutting_down.load(Ordering::SeqCst) {
                return;
            }
            let sleeping = self
                .sessions
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .any(|s| &s.id == id && s.status == SessionStatus::Sleeping);
            if !sleeping {
                continue; // closed meanwhile, or the user already woke it
            }
            if i > 0 {
                std::thread::sleep(std::time::Duration::from_millis(400));
            }
            match self.wake_session_headless(id, 120, 32) {
                Ok(_) => tracing::info!(session = %id, "restored awake session"),
                Err(err) => tracing::warn!(session = %id, %err, "could not restore awake session"),
            }
        }
    }

    pub fn shutdown(&self) {
        if self.shutting_down.swap(true, Ordering::SeqCst) {
            return;
        }
        self.refresh_live_agent_session_ids();
        self.persist_current_sessions();
        self.pty.kill_all();
    }
}

const SPAWN_GRACE_SECS: i64 = 15;

/// Files Velox keeps for an open session. Its conversation belongs to the agent and stays.
fn remove_session_files(session_id: &str) {
    let _ = std::fs::remove_file(
        velox_config_dir()
            .join("mcp-launch")
            .join(format!("{session_id}.json")),
    );
    remove_agent_link(session_id);
}

/// Drops the sessions that are not live and whose work moved to one still in `sessions`, which
/// takes over their IDs. Returns the dropped ones.
fn close_relayed_leftovers(sessions: &mut Vec<SessionRecord>) -> Vec<String> {
    let list: &[SessionRecord] = sessions;
    let closing: Vec<(String, String)> = list
        .iter()
        .filter(|s| matches!(s.status, SessionStatus::Sleeping | SessionStatus::Exited))
        .filter_map(|s| Some((s.id.clone(), last_successor(list, s)?)))
        .collect();
    for (old_id, successor_id) in &closing {
        let Some(old) = sessions.iter_mut().find(|s| &s.id == old_id) else {
            continue;
        };
        let mut ids = std::mem::take(&mut old.relayed_from);
        ids.push(old_id.clone());
        if let Some(successor) = sessions.iter_mut().find(|s| &s.id == successor_id) {
            for id in ids {
                if !successor.relayed_from.contains(&id) {
                    successor.relayed_from.push(id);
                }
            }
        }
    }
    let closed: Vec<String> = closing.into_iter().map(|(old_id, _)| old_id).collect();
    sessions.retain(|s| !closed.contains(&s.id));
    closed
}

/// The last session in the list that `session`'s work was passed on to, if any.
fn last_successor(sessions: &[SessionRecord], session: &SessionRecord) -> Option<String> {
    let mut next_id = session.relayed_to.as_deref()?;
    let mut last = None;
    // Each hop is a different session, unless the data is wrong and they form a circle.
    for _ in 0..=sessions.len() {
        let Some(next) = sessions.iter().find(|s| s.id == next_id) else {
            return last;
        };
        last = Some(next.id.clone());
        match next.relayed_to.as_deref() {
            Some(id) => next_id = id,
            None => return last,
        }
    }
    None
}

// == Lane S ==
/// Sessions that "Sleep idle sessions" puts to sleep: every awake one except the excluded
/// (focused) session and the ones pinned as always awake.
fn idle_sleep_targets(sessions: &[SessionRecord], exclude_session_id: Option<&str>) -> Vec<String> {
    sessions
        .iter()
        .filter(|s| {
            matches!(
                s.status,
                SessionStatus::Running | SessionStatus::Idle | SessionStatus::Blocked
            ) && !s.keep_awake
                && exclude_session_id != Some(s.id.as_str())
        })
        .map(|s| s.id.clone())
        .collect()
}

/// Sessions that auto-hibernation puts to sleep: running or idle ones with no activity for at
/// least `threshold_ms`, never the ones pinned as always awake.
fn stale_session_ids(
    sessions: &[SessionRecord],
    last_activity_ms: impl Fn(&str) -> Option<u64>,
    now_ms: u64,
    threshold_ms: u64,
) -> Vec<String> {
    sessions
        .iter()
        .filter(|s| matches!(s.status, SessionStatus::Idle | SessionStatus::Running))
        .filter(|s| !s.keep_awake)
        .filter(|s| {
            last_activity_ms(&s.id).is_some_and(|last| now_ms.saturating_sub(last) >= threshold_ms)
        })
        .map(|s| s.id.clone())
        .collect()
}

/// Serializes `sessions.json` persistence and always reads the latest in-memory vector while
/// holding `save_lock`, so concurrent callers can never overwrite newer state with a stale snapshot.
fn persist_latest_sessions(
    save_lock: &Mutex<()>,
    persistence_blocked: &AtomicBool,
    sessions: &RwLock<Vec<SessionRecord>>,
) {
    let _guard = save_lock.lock().unwrap_or_else(|e| e.into_inner());
    let snapshot = sessions.read().unwrap_or_else(|e| e.into_inner()).clone();
    save_if_allowed(persistence_blocked, &snapshot);
}

fn save_if_allowed(persistence_blocked: &AtomicBool, snapshot: &[SessionRecord]) {
    if persistence_blocked.load(Ordering::SeqCst) && snapshot.is_empty() {
        tracing::warn!(
            "Skipping empty sessions.json save because startup load failed; protecting existing files"
        );
        return;
    }
    if !snapshot.is_empty() {
        persistence_blocked.store(false, Ordering::SeqCst);
    }
    if let Err(err) = save_sessions(snapshot) {
        tracing::warn!(%err, "Failed to persist sessions.json");
    }
}

fn agent_kind_from_link(agent: &str) -> Option<AgentKind> {
    match agent {
        "claude" => Some(AgentKind::Claude),
        "agy" => Some(AgentKind::Agy),
        _ => None,
    }
}

fn find_preset_for_agent<'a>(
    presets: &'a [AgentPreset],
    kind: AgentKind,
    profile: Option<&str>,
) -> Option<&'a AgentPreset> {
    if let Some(p) = profile {
        if let Some(exact) = presets
            .iter()
            .find(|preset| preset.kind == kind && preset.profile.as_deref() == Some(p))
        {
            return Some(exact);
        }
    }
    presets
        .iter()
        .find(|preset| preset.kind == kind && preset.profile.is_none())
        .or_else(|| presets.iter().find(|preset| preset.kind == kind))
}

fn build_claude_preset_for_profile(
    presets: &[AgentPreset],
    profile: Option<&str>,
) -> Option<AgentPreset> {
    if let Some(exact) = presets
        .iter()
        .find(|p| p.kind == AgentKind::Claude && p.profile.as_deref() == profile)
    {
        return Some(exact.clone());
    }
    let mut base = presets.iter().find(|p| p.kind == AgentKind::Claude)?.clone();
    match profile {
        Some(p) => {
            base.id = format!("claude-{p}");
            base.profile = Some(p.to_string());
            if let Some(home) = dirs::home_dir() {
                base.env.insert(
                    "CLAUDE_CONFIG_DIR".to_string(),
                    home.join(format!(".claude-{p}"))
                        .to_string_lossy()
                        .into_owned(),
                );
            }
        }
        None => {
            base.id = "claude".to_string();
            base.profile = None;
            base.env.remove("CLAUDE_CONFIG_DIR");
        }
    }
    Some(base)
}

fn paths_equal_ci(a: &str, b: &str) -> bool {
    a.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .eq_ignore_ascii_case(b.trim().replace('/', "\\").trim_end_matches('\\'))
}

fn valid_hook_link_for_session(
    links_dir: &Path,
    record: &SessionRecord,
    min_updated_at_ms: Option<i64>,
    is_agy_subagent: impl Fn(&str) -> bool,
) -> Option<AgentLinkRecord> {
    let link = read_agent_link_from(links_dir, &record.id)?;
    let link_kind = agent_kind_from_link(&link.agent)?;
    if !is_uuid(&link.agent_session_id) {
        return None;
    }
    if link_kind == AgentKind::Agy && is_agy_subagent(&link.agent_session_id) {
        return None;
    }
    let allowed = record.agent_kind == link_kind
        || record.agent_kind == AgentKind::Shell
        || record.active_agent == Some(link_kind);
    if !allowed {
        return None;
    }
    if let Some(min_ms) = min_updated_at_ms {
        if link.updated_at_ms > 0 && link.updated_at_ms < min_ms {
            return None;
        }
    }
    Some(link)
}

fn apply_hook_link_to_record(
    record: &mut SessionRecord,
    link: &AgentLinkRecord,
    presets: &[AgentPreset],
) -> bool {
    let Some(link_kind) = agent_kind_from_link(&link.agent) else {
        return false;
    };

    let mut changed = false;
    let was_shell = record.agent_kind == AgentKind::Shell;
    let kind_changed = record.agent_kind != link_kind;
    if kind_changed {
        record.agent_kind = link_kind;
        changed = true;
    }

    // Claude profiles are per-process (`CLAUDE_CONFIG_DIR` / transcript path), whereas AGY's
    // `.active` file is global across tabs, so never clobber an existing AGY tab's profile.
    let next_profile: Option<Option<String>> = match link_kind {
        AgentKind::Claude => {
            if let Some(p) = link.profile.as_deref().filter(|s| !s.trim().is_empty()) {
                Some(Some(p.trim().to_string()))
            } else if let Some(tp) = link.transcript_path.as_deref() {
                Some(claude_profile_from_transcript_path(tp))
            } else if kind_changed {
                Some(None)
            } else {
                None
            }
        }
        AgentKind::Agy => {
            if kind_changed || record.profile.is_none() {
                link.profile
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(|p| Some(p.trim().to_string()))
            } else {
                None
            }
        }
        _ => None,
    };
    if let Some(profile) = next_profile {
        if record.profile != profile {
            record.profile = profile;
            changed = true;
        }
    }

    let target_preset_id = find_preset_for_agent(presets, link_kind, record.profile.as_deref())
        .filter(|p| p.profile == record.profile)
        .map(|p| p.id.clone())
        .unwrap_or_else(|| match (link_kind, record.profile.as_deref()) {
            (AgentKind::Claude, Some(p)) => format!("claude-{p}"),
            (AgentKind::Claude, None) => "claude".to_string(),
            (AgentKind::Agy, Some(p)) => format!("agy-{p}"),
            (AgentKind::Agy, None) => "agy".to_string(),
            _ => record.preset_id.clone(),
        });
    let current_preset_matches = presets
        .iter()
        .find(|p| p.id == record.preset_id)
        .is_some_and(|p| p.kind == link_kind && p.profile == record.profile);
    if !current_preset_matches && record.preset_id != target_preset_id {
        record.preset_id = target_preset_id;
        changed = true;
    }

    let id_changed = record.agent_session_id.as_deref() != Some(link.agent_session_id.as_str());
    if id_changed {
        let old = record.agent_session_id.clone();
        record.set_agent_session_id_preserving(Some(link.agent_session_id.clone()));
        tracing::info!(
            session_id = %record.id,
            agent = ?link_kind,
            profile = ?record.profile,
            old = ?old,
            new = %link.agent_session_id,
            source = ?link.source,
            "Updated agent session from hook link"
        );
        changed = true;
    }

    if was_shell || (link_kind == AgentKind::Claude && id_changed) {
        if let Some(cwd) = link.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if !paths_equal_ci(&record.cwd, cwd) && Path::new(cwd).is_dir() {
                record.cwd = cwd.to_string();
                changed = true;
            }
        }
    }

    // Only clear wake_as_shell when the link introduced a change, so an older already-applied link
    // never overrides an intentional exit back to PowerShell.
    if changed {
        if record.wake_as_shell {
            record.wake_as_shell = false;
        }
        if !matches!(record.status, SessionStatus::Sleeping | SessionStatus::Exited) {
            record.active_agent = Some(link_kind);
        }
    }

    changed
}

fn parse_rfc3339_ms(raw: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

/// On startup, adopt any `agent-links/<velox_id>.json` written after `last_active_at` (or when
/// `agent_session_id` is still empty), recovering conversation switches and shell-launched agents
/// even after an unexpected power loss between periodic saves.
fn adopt_newer_agent_links(
    sessions: &mut [SessionRecord],
    links_dir: &Path,
    presets: &[AgentPreset],
    is_agy_subagent: impl Fn(&str) -> bool,
) {
    for s in sessions.iter_mut() {
        let min_ms = if s.agent_session_id.is_none() {
            None
        } else {
            parse_rfc3339_ms(&s.last_active_at)
        };
        if let Some(link) = valid_hook_link_for_session(links_dir, s, min_ms, &is_agy_subagent) {
            apply_hook_link_to_record(s, &link, presets);
        }
    }
}

/// If an AGY tab's stored `agent_session_id` was hijacked by a subagent conversation, restore the
/// most recent non-subagent, unclaimed conversation from `previous_agent_session_ids` (or clear it).
fn heal_subagent_agy_sessions(
    sessions: &mut [SessionRecord],
    is_agy_subagent: impl Fn(&str) -> bool,
    agy_conv_exists: impl Fn(&str) -> bool,
) {
    let poisoned_indices: Vec<usize> = sessions
        .iter()
        .enumerate()
        .filter_map(|(idx, s)| {
            (s.agent_kind == AgentKind::Agy
                && s.agent_session_id.as_deref().is_some_and(&is_agy_subagent))
            .then_some(idx)
        })
        .collect();

    for idx in poisoned_indices {
        let claimed: HashSet<String> = sessions
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != idx)
            .filter_map(|(_, s)| s.agent_session_id.clone())
            .collect();
        let bad_id = sessions[idx].agent_session_id.clone();
        let restored = sessions[idx]
            .previous_agent_session_ids
            .iter()
            .rev()
            .find(|cand| {
                !claimed.contains(cand.as_str())
                    && !is_agy_subagent(cand)
                    && agy_conv_exists(cand)
            })
            .cloned();
        sessions[idx].agent_session_id = restored.clone();
        if let Some(ref good_id) = restored {
            sessions[idx]
                .previous_agent_session_ids
                .retain(|id| id != good_id);
        }
        tracing::warn!(
            session_id = %sessions[idx].id,
            subagent_id = ?bad_id,
            restored_id = ?restored,
            "Healed AGY tab whose resume ID pointed to a subagent conversation"
        );
    }
}

fn recover_from_agent_link(
    links_dir: &Path,
    record: &SessionRecord,
    claimed: &HashSet<String>,
    is_agy_subagent: impl Fn(&str) -> bool,
) -> Option<String> {
    let link = valid_hook_link_for_session(links_dir, record, None, is_agy_subagent)?;
    if claimed.contains(&link.agent_session_id) {
        return None;
    }
    Some(link.agent_session_id)
}

#[allow(clippy::too_many_arguments)]
fn resolve_single_session_id(
    record: &SessionRecord,
    started_at: DateTime<Utc>,
    enters: &VecDeque<i64>,
    claimed: &HashSet<String>,
    links_dir: &Path,
    agy_history: Option<&[AgyHistoryEntry]>,
    agy_conv_exists: impl Fn(&str) -> bool,
    is_agy_subagent: impl Fn(&str) -> bool,
) -> Option<String> {
    let min_ms = Some(started_at.timestamp_millis().saturating_sub(2_000));
    if let Some(link) = valid_hook_link_for_session(links_dir, record, min_ms, &is_agy_subagent) {
        return Some(link.agent_session_id);
    }
    if record.agent_kind == AgentKind::Agy && record.agent_session_id.is_none() {
        if let Some(history) = agy_history {
            let candidate = AgyMatchCandidate {
                velox_session_id: record.id.clone(),
                started_at_ms: started_at.timestamp_millis(),
                enter_timestamps_ms: enters.iter().copied().collect(),
            };
            let matched = match_agy_history_entries(history, &[candidate], claimed, |id| {
                agy_conv_exists(id) && !is_agy_subagent(id)
            });
            return matched.get(&record.id).cloned();
        }
    }
    None
}

/// Core deterministic refresh logic extracted for unit testing.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn refresh_live_sessions_with(
    sessions: &mut [SessionRecord],
    presets: &[AgentPreset],
    started_at: &HashMap<String, DateTime<Utc>>,
    enter_timestamps: &HashMap<String, VecDeque<i64>>,
    links_dir: &Path,
    agy_history: Option<&[AgyHistoryEntry]>,
    agy_conv_exists: impl Fn(&str) -> bool,
    is_agy_subagent: impl Fn(&str) -> bool,
) -> Vec<SessionRecord> {
    let mut changed = Vec::new();
    let mut live_agy_candidates = Vec::new();
    let mut has_unlinked_agy = false;

    for record in sessions.iter_mut() {
        if matches!(record.status, SessionStatus::Sleeping | SessionStatus::Exited) {
            continue;
        }
        let Some(started) = started_at.get(&record.id).copied() else {
            continue;
        };
        let min_ms = Some(started.timestamp_millis().saturating_sub(2_000));
        if let Some(link) = valid_hook_link_for_session(links_dir, record, min_ms, &is_agy_subagent)
        {
            if apply_hook_link_to_record(record, &link, presets) {
                changed.push(record.clone());
            }
            if record.agent_kind == AgentKind::Agy {
                let enters = enter_timestamps
                    .get(&record.id)
                    .map(|q| q.iter().copied().collect())
                    .unwrap_or_default();
                live_agy_candidates.push(AgyMatchCandidate {
                    velox_session_id: record.id.clone(),
                    started_at_ms: started.timestamp_millis(),
                    enter_timestamps_ms: enters,
                });
            }
            continue;
        }

        if record.agent_kind == AgentKind::Agy {
            if record.agent_session_id.is_none() {
                has_unlinked_agy = true;
            }
            let enters = enter_timestamps
                .get(&record.id)
                .map(|q| q.iter().copied().collect())
                .unwrap_or_default();
            live_agy_candidates.push(AgyMatchCandidate {
                velox_session_id: record.id.clone(),
                started_at_ms: started.timestamp_millis(),
                enter_timestamps_ms: enters,
            });
        }
    }

    if has_unlinked_agy {
        if let Some(history) = agy_history {
            let claimed: HashSet<String> = sessions
                .iter()
                .filter_map(|s| s.agent_session_id.clone())
                .collect();
            let matches = match_agy_history_entries(history, &live_agy_candidates, &claimed, |id| {
                agy_conv_exists(id) && !is_agy_subagent(id)
            });
            for (tab_id, conv_id) in matches {
                if let Some(record) = sessions.iter_mut().find(|s| s.id == tab_id) {
                    if record.agent_session_id.is_none() {
                        record.agent_session_id = Some(conv_id.clone());
                        tracing::info!(
                            session_id = %record.id,
                            new = %conv_id,
                            "Assigned AGY conversation ID from unique Enter timestamp"
                        );
                        changed.push(record.clone());
                    }
                }
            }
        }
    }

    changed
}

/// What to do with a tab whose background spawn failed.
#[derive(Debug, Clone, PartialEq, Eq)]
enum SpawnFailure {
    /// A brand-new tab: drop it (the frontend is told via `session-spawn-failed`).
    RemoveTab,
    /// A woken tab: put it back to sleep with this conversation ID and history.
    BackToSleep(Option<String>, Vec<String>),
}

/// Emitted when a tab could not be started in the background.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionSpawnFailedEvent {
    session_id: String,
    message: String,
    /// The tab was removed (failed create) instead of put back to sleep (failed wake).
    removed: bool,
}

/// Emitted when an agent closed a session, so the UI drops its tab.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionClosedEvent {
    session_id: String,
}

/// A background spawn still applies: the tab was not closed or hibernated meanwhile.
fn is_pending_or_live(status: SessionStatus) -> bool {
    !matches!(status, SessionStatus::Sleeping | SessionStatus::Exited)
}

/// Older builds could store the same conversation on several tabs, which made them resume the same
/// conversation (duplicated tab) and orphaned the real one. Keep each ID on a single tab, preferring
/// the tab whose folder the conversation belongs to, preserving replaced IDs in
/// `previous_agent_session_ids`.
pub fn repair_duplicate_agent_session_ids(
    sessions: &mut [SessionRecord],
    belongs: impl Fn(&SessionRecord, &str) -> bool,
    mut recover: impl FnMut(&SessionRecord, &HashSet<String>) -> Option<String>,
) {
    let mut owners: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, s) in sessions.iter().enumerate() {
        if let Some(id) = &s.agent_session_id {
            owners.entry(id.clone()).or_default().push(i);
        }
    }

    let mut losers = Vec::new();
    for (id, idxs) in owners.iter().filter(|(_, v)| v.len() > 1) {
        let winner = idxs.iter().copied().find(|&i| belongs(&sessions[i], id));
        for &i in idxs {
            if Some(i) != winner {
                losers.push(i);
            }
        }
        tracing::warn!(id, tabs = idxs.len(), ?winner, "Repairing duplicated conversation ID");
    }
    losers.sort_unstable();

    for &i in &losers {
        sessions[i].set_agent_session_id_preserving(None);
    }
    for i in losers {
        let claimed: HashSet<String> = sessions
            .iter()
            .filter_map(|s| s.agent_session_id.clone())
            .collect();
        sessions[i].agent_session_id = recover(&sessions[i], &claimed);
    }
}

/// Conversation IDs owned by every Velox tab except `exclude_session_id`, so two tabs in the same
/// folder never end up resuming the same conversation.
fn claimed_agent_session_ids(
    sessions: &[SessionRecord],
    exclude_session_id: &str,
) -> HashSet<String> {
    sessions
        .iter()
        .filter(|s| s.id != exclude_session_id)
        .filter_map(|s| s.agent_session_id.clone())
        .collect()
}

/// Choose the preset and optional resume ID when waking a hibernated session.
/// If the session was at the shell when it went to sleep (`wake_as_shell`), wake it as a plain shell.
pub fn select_wake_preset_and_resume<'a>(
    presets: &[AgentPreset],
    existing: &'a SessionRecord,
) -> VeloxResult<(AgentPreset, Option<&'a str>, bool)> {
    if existing.wake_as_shell {
        let shell_preset = presets
            .iter()
            .find(|p| p.kind == AgentKind::Shell)
            .cloned()
            .ok_or_else(|| VeloxError::InvalidInput("No shell preset found".to_string()))?;
        return Ok((shell_preset, None, true));
    }

    let preset = presets
        .iter()
        .find(|p| p.id == existing.preset_id && p.kind == existing.agent_kind)
        .cloned()
        .or_else(|| {
            if existing.agent_kind == AgentKind::Claude {
                build_claude_preset_for_profile(presets, existing.profile.as_deref())
            } else {
                find_preset_for_agent(presets, existing.agent_kind, existing.profile.as_deref())
                    .cloned()
            }
        })
        .ok_or_else(|| {
            VeloxError::InvalidInput(format!("No preset found for {}", existing.preset_id))
        })?;
    Ok((preset, existing.agent_session_id.as_deref(), false))
}

/// Compute the next `active_agent` value, suppressing `"shell"` during the initial spawn grace
/// period for agent sessions before the CLI child process appears.
pub fn resolve_next_active_agent(
    session: &SessionRecord,
    detected: Option<AgentKind>,
    elapsed_since_spawn_secs: i64,
) -> Option<AgentKind> {
    match detected {
        Some(AgentKind::Shell)
            if session.agent_kind != AgentKind::Shell
                && !session.wake_as_shell
                && session.active_agent.is_none()
                && elapsed_since_spawn_secs < SPAWN_GRACE_SECS =>
        {
            None
        }
        other => other,
    }
}

/// Reorder `sessions` in place to match `session_ids`.
/// Unknown IDs and duplicates are ignored; unlisted sessions keep their relative order at the end.
pub fn apply_session_order(sessions: &mut Vec<SessionRecord>, session_ids: &[String]) {
    let mut reordered = Vec::with_capacity(sessions.len());
    let mut seen = HashSet::with_capacity(session_ids.len());

    for id in session_ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        if let Some(pos) = sessions.iter().position(|s| s.id == *id) {
            reordered.push(sessions.remove(pos));
        }
    }

    reordered.append(sessions);
    *sessions = reordered;
}

fn update_session_cwd_in_list(
    sessions: &mut [SessionRecord],
    session_id: &str,
    cwd: &str,
) -> VeloxResult<(SessionRecord, bool, bool)> {
    let clean = cwd.trim();
    if clean.is_empty() {
        return Err(VeloxError::InvalidInput(
            "Target workspace folder cannot be empty".to_string(),
        ));
    }
    if !Path::new(clean).is_dir() {
        return Err(VeloxError::InvalidInput(format!(
            "Workspace folder does not exist: {clean}"
        )));
    }

    let record = sessions
        .iter_mut()
        .find(|s| s.id == session_id)
        .ok_or_else(|| VeloxError::SessionNotFound(session_id.to_string()))?;

    let norm_old = record
        .cwd
        .trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase();
    let norm_new = clean
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase();

    if norm_old == norm_new {
        return Ok((record.clone(), false, false));
    }

    record.cwd = clean.to_string();
    let effective = record.active_agent.unwrap_or(record.agent_kind);
    let is_awake = !matches!(
        record.status,
        SessionStatus::Sleeping | SessionStatus::Exited
    );
    let should_cd_shell = is_awake && effective == AgentKind::Shell;
    Ok((record.clone(), true, should_cd_shell))
}

/// Restarts per session after AGY signed in with the wrong account (reset on a good start).
static AGY_ACCOUNT_RETRIES: Mutex<Option<HashMap<String, u32>>> = Mutex::new(None);
const AGY_ACCOUNT_MAX_RETRIES: u32 = 2;
const AGY_ACCOUNT_VERIFY_WINDOW: std::time::Duration = std::time::Duration::from_secs(180);

/// Watch a just-started AGY tab's log for the account it signed in as. If it is not the
/// profile's pinned account (`profiles/<name>/email`), restart the tab so it picks up the
/// right credential; after repeated failures, tell the user instead of looping.
fn verify_agy_account(
    app: AppHandle,
    session_id: String,
    profile: String,
    log: PathBuf,
    offset: u64,
    still_current: impl Fn() -> bool + Send + 'static,
) {
    let Some(expected) = crate::domain::agent::agy_profile_expected_email(&profile) else {
        return;
    };
    let _ = std::thread::Builder::new()
        .name("velox-agy-account-check".to_string())
        .spawn(move || {
            let deadline = std::time::Instant::now() + AGY_ACCOUNT_VERIFY_WINDOW;
            let actual = loop {
                if !still_current() {
                    return;
                }
                if let Some(email) = crate::domain::agent::agy_log_auth_email(&log, offset) {
                    break email;
                }
                if std::time::Instant::now() >= deadline {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(400));
            };
            let attempts = {
                let mut guard = AGY_ACCOUNT_RETRIES.lock().unwrap_or_else(|e| e.into_inner());
                let map = guard.get_or_insert_with(HashMap::new);
                if actual == expected {
                    map.remove(&session_id);
                    return;
                }
                let n = map.entry(session_id.clone()).or_insert(0);
                *n += 1;
                *n
            };
            tracing::error!(
                session_id = %session_id,
                profile = %profile,
                %expected,
                %actual,
                attempts,
                "AGY tab signed in with the wrong account"
            );
            if !still_current() {
                return;
            }
            let manager = Arc::clone(&app.state::<crate::AppState>().sessions);
            if attempts <= AGY_ACCOUNT_MAX_RETRIES {
                let (cols, rows) = manager.pty_size(&session_id).unwrap_or((120, 30));
                if manager.sleep_session(&app, &session_id).is_ok() {
                    let _ = manager.wake_session(&app, &session_id, cols, rows);
                }
            } else {
                let _ = app.emit(
                    "session-spawn-failed",
                    SessionSpawnFailedEvent {
                        session_id: session_id.clone(),
                        message: format!(
                            "Antigravity '{profile}' inició sesión como {actual} en vez de {expected}. Cierra sesión en esa pestaña (/logout) y entra con {expected}."
                        ),
                        removed: false,
                    },
                );
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agent::AgentKind;

    fn dummy_session(id: &str) -> SessionRecord {
        SessionRecord {
            id: id.to_string(),
            title: id.to_string(),
            agent_kind: AgentKind::Shell,
            active_agent: None,
            preset_id: "shell".to_string(),
            profile: None,
            cwd: ".".to_string(),
            status: SessionStatus::Sleeping,
            agent_session_id: None,
            previous_agent_session_ids: Vec::new(),
            wake_as_shell: false,
            pid: None,
            memory_mb: 0.0,
            created_at: "2026-11-24T00:00:00Z".to_string(),
            last_active_at: "2026-11-24T00:00:00Z".to_string(),
            exit_code: None,
            shared: false,
            keep_awake: false,
            worktree: None,
            spawned_by: None,
            relayed_to: None,
            relayed_from: Vec::new(),
            launch_options: None,
        }
    }

    // == Lane S ==
    fn session_with(id: &str, status: SessionStatus, keep_awake: bool) -> SessionRecord {
        SessionRecord {
            status,
            keep_awake,
            ..dummy_session(id)
        }
    }

    #[test]
    fn sleep_idle_skips_keep_awake_and_the_excluded_session() {
        let sessions = vec![
            session_with("running", SessionStatus::Running, false),
            session_with("idle", SessionStatus::Idle, false),
            session_with("blocked", SessionStatus::Blocked, false),
            session_with("pinned-running", SessionStatus::Running, true),
            session_with("pinned-idle", SessionStatus::Idle, true),
            session_with("focused", SessionStatus::Running, false),
            session_with("sleeping", SessionStatus::Sleeping, false),
            session_with("exited", SessionStatus::Exited, false),
        ];
        assert_eq!(
            idle_sleep_targets(&sessions, Some("focused")),
            ["running", "idle", "blocked"]
        );
        assert_eq!(
            idle_sleep_targets(&sessions, None),
            ["running", "idle", "blocked", "focused"]
        );
    }

    #[test]
    fn auto_hibernate_never_picks_keep_awake_sessions() {
        let sessions = vec![
            session_with("stale", SessionStatus::Idle, false),
            session_with("stale-running", SessionStatus::Running, false),
            session_with("stale-pinned", SessionStatus::Idle, true),
            session_with("stale-pinned-running", SessionStatus::Running, true),
            session_with("fresh", SessionStatus::Idle, false),
            session_with("stale-blocked", SessionStatus::Blocked, false),
            session_with("no-activity", SessionStatus::Idle, false),
        ];
        let last = |id: &str| match id {
            "fresh" => Some(9_500),
            "no-activity" => None,
            _ => Some(1_000),
        };
        assert_eq!(
            stale_session_ids(&sessions, last, 10_000, 5_000),
            ["stale", "stale-running"]
        );
    }

    #[test]
    fn relayed_leftovers_close_only_when_their_successor_is_in_the_list() {
        let relayed = |id: &str, to: &str, status: SessionStatus| {
            let mut s = session_with(id, status, false);
            s.relayed_to = Some(to.to_string());
            s
        };
        let mut sessions = vec![
            relayed("a", "b", SessionStatus::Sleeping),
            relayed("b", "c", SessionStatus::Exited),
            session_with("c", SessionStatus::Sleeping, false),
            relayed("lost", "closed-by-user", SessionStatus::Sleeping),
            relayed("live", "c", SessionStatus::Running),
            relayed("x", "y", SessionStatus::Sleeping),
            relayed("y", "x", SessionStatus::Sleeping),
        ];
        sessions[0].relayed_from = vec!["older".to_string()];

        assert_eq!(close_relayed_leftovers(&mut sessions), ["a", "b"]);
        let left: Vec<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(left, ["c", "lost", "live", "x", "y"]);
        assert_eq!(sessions[0].relayed_from, ["older", "a", "b"]);
        assert!(close_relayed_leftovers(&mut sessions).is_empty(), "once is enough");
    }

    #[test]
    fn apply_session_order_handles_partial_unknown_and_duplicate_ids() {
        let mut sessions = vec![
            dummy_session("a"),
            dummy_session("b"),
            dummy_session("c"),
            dummy_session("d"),
        ];

        let order = vec![
            "c".to_string(),
            "missing".to_string(),
            "a".to_string(),
            "c".to_string(),
        ];
        apply_session_order(&mut sessions, &order);

        let ids: Vec<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["c", "a", "b", "d"]);
    }

    #[test]
    fn repair_duplicate_ids_keeps_folder_owner_and_recovers_others() {
        let mut a = dummy_session("a");
        a.cwd = "D:/Digycrypt".to_string();
        a.agent_session_id = Some("dup".to_string());
        let mut b = dummy_session("b");
        b.cwd = "D:/Workspace".to_string();
        b.agent_session_id = Some("dup".to_string());
        let mut c = dummy_session("c");
        c.agent_session_id = Some("solo".to_string());
        let mut sessions = vec![a, b, c];

        repair_duplicate_agent_session_ids(
            &mut sessions,
            |s, _| s.cwd == "D:/Workspace",
            |s, claimed| {
                assert!(claimed.contains("dup") && claimed.contains("solo"));
                Some(format!("recovered-{}", s.id))
            },
        );
        let ids: Vec<_> = sessions.iter().map(|s| s.agent_session_id.as_deref()).collect();
        assert_eq!(ids, vec![Some("recovered-a"), Some("dup"), Some("solo")]);

        // Nobody owns it by folder: every duplicate is recovered (or cleared).
        let mut x = dummy_session("x");
        x.agent_session_id = Some("dup".to_string());
        let mut y = dummy_session("y");
        y.agent_session_id = Some("dup".to_string());
        let mut sessions = vec![x, y];
        repair_duplicate_agent_session_ids(&mut sessions, |_, _| false, |_, _| None);
        assert!(sessions.iter().all(|s| s.agent_session_id.is_none()));
    }

    #[test]
    fn apply_session_order_empty_input_preserves_order() {
        let mut sessions = vec![dummy_session("a"), dummy_session("b")];
        apply_session_order(&mut sessions, &[]);
        let ids: Vec<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "b"]);
    }

    #[test]
    fn select_wake_preset_uses_shell_when_wake_as_shell_is_set() {
        let presets = build_default_presets();
        let mut session = dummy_session("s1");
        session.agent_kind = AgentKind::Agy;
        session.preset_id = "agy".to_string();
        session.agent_session_id = Some("conv-1".to_string());
        session.wake_as_shell = true;

        let (preset, resume, is_shell) =
            select_wake_preset_and_resume(&presets, &session).expect("wake preset");
        assert_eq!(preset.kind, AgentKind::Shell);
        assert_eq!(resume, None);
        assert!(is_shell);

        session.wake_as_shell = false;
        let (preset, resume, is_shell) =
            select_wake_preset_and_resume(&presets, &session).expect("wake preset");
        assert_eq!(preset.kind, AgentKind::Agy);
        assert_eq!(resume, Some("conv-1"));
        assert!(!is_shell);
    }

    #[test]
    fn resolve_next_active_agent_suppresses_shell_during_spawn_grace_window() {
        let mut session = dummy_session("s1");
        session.agent_kind = AgentKind::Claude;
        session.preset_id = "claude".to_string();
        session.wake_as_shell = false;
        session.active_agent = None;

        // First few seconds after spawning an agent: suppress "shell"
        assert_eq!(
            resolve_next_active_agent(&session, Some(AgentKind::Shell), 2),
            None
        );
        // Once the agent appears, report it immediately even inside grace window
        assert_eq!(
            resolve_next_active_agent(&session, Some(AgentKind::Claude), 2),
            Some(AgentKind::Claude)
        );
        // After grace window expires, report "shell"
        assert_eq!(
            resolve_next_active_agent(&session, Some(AgentKind::Shell), SPAWN_GRACE_SECS + 1),
            Some(AgentKind::Shell)
        );
        // If agent was already observed and then exited early, report "shell" immediately
        session.active_agent = Some(AgentKind::Claude);
        assert_eq!(
            resolve_next_active_agent(&session, Some(AgentKind::Shell), 3),
            Some(AgentKind::Shell)
        );
    }

    #[test]
    fn refresh_never_overwrites_ids_without_hook_or_unique_evidence() {
        let links_dir =
            std::env::temp_dir().join(format!("velox-refresh-noop-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&links_dir).expect("create links dir");

        let now = Utc::now();
        let claude_id = "11111111-1111-4111-8111-111111111111";
        let agy_id = "22222222-2222-4222-8222-222222222222";
        let other_agy_id = "33333333-3333-4333-8333-333333333333";

        let mut c1 = dummy_session("tab-c1");
        c1.agent_kind = AgentKind::Claude;
        c1.status = SessionStatus::Running;
        c1.agent_session_id = Some(claude_id.to_string());

        let mut a1 = dummy_session("tab-a1");
        a1.agent_kind = AgentKind::Agy;
        a1.status = SessionStatus::Running;
        a1.agent_session_id = Some(agy_id.to_string());

        let mut a2 = dummy_session("tab-a2");
        a2.agent_kind = AgentKind::Agy;
        a2.status = SessionStatus::Running;
        a2.agent_session_id = None;

        let mut a3 = dummy_session("tab-a3");
        a3.agent_kind = AgentKind::Agy;
        a3.status = SessionStatus::Running;
        a3.agent_session_id = None;

        let mut sessions = vec![c1, a1, a2, a3];
        let mut started_at = HashMap::new();
        for s in &sessions {
            started_at.insert(s.id.clone(), now - chrono::Duration::seconds(30));
        }
        // Ambiguous Enters on a2 and a3 at the exact same time
        let mut enters = HashMap::new();
        let enter_ms = now.timestamp_millis() - 500;
        enters.insert("tab-a2".to_string(), VecDeque::from([enter_ms]));
        enters.insert("tab-a3".to_string(), VecDeque::from([enter_ms + 20]));

        let history = vec![AgyHistoryEntry {
            timestamp_ms: enter_ms + 200,
            workspace: r"d:\workspace".to_string(),
            conversation_id: Some(other_agy_id.to_string()),
        }];

        let presets = build_default_presets();
        let changed = refresh_live_sessions_with(
            &mut sessions,
            &presets,
            &started_at,
            &enters,
            &links_dir,
            Some(&history),
            |_| true,
            |_| false,
        );
        let _ = std::fs::remove_dir_all(&links_dir);

        assert!(changed.is_empty(), "refresh must not overwrite or guess ambiguously");
        assert_eq!(sessions[0].agent_session_id.as_deref(), Some(claude_id));
        assert_eq!(sessions[1].agent_session_id.as_deref(), Some(agy_id));
        assert_eq!(sessions[2].agent_session_id, None);
        assert_eq!(sessions[3].agent_session_id, None);
    }

    #[test]
    fn refresh_updates_id_from_hook_link_and_preserves_previous_id() {
        let links_dir =
            std::env::temp_dir().join(format!("velox-refresh-link-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&links_dir).expect("create links dir");

        let now = Utc::now();
        let old_id = "11111111-1111-4111-8111-111111111111";
        let new_id = "44444444-4444-4444-8444-444444444444";

        let mut tab = dummy_session("tab-claude");
        tab.agent_kind = AgentKind::Claude;
        tab.status = SessionStatus::Idle;
        tab.agent_session_id = Some(old_id.to_string());

        let link = AgentLinkRecord {
            velox_session_id: "tab-claude".to_string(),
            agent: "claude".to_string(),
            agent_session_id: new_id.to_string(),
            transcript_path: None,
            cwd: Some(r"D:\Workspace".to_string()),
            profile: None,
            source: Some("clear".to_string()),
            updated_at_ms: now.timestamp_millis(),
        };
        std::fs::write(
            links_dir.join("tab-claude.json"),
            serde_json::to_string(&link).unwrap(),
        )
        .unwrap();

        let mut sessions = vec![tab];
        let mut started_at = HashMap::new();
        started_at.insert(
            "tab-claude".to_string(),
            now - chrono::Duration::seconds(10),
        );

        let presets = build_default_presets();
        let changed = refresh_live_sessions_with(
            &mut sessions,
            &presets,
            &started_at,
            &HashMap::new(),
            &links_dir,
            None,
            |_| false,
            |_| false,
        );
        let _ = std::fs::remove_dir_all(&links_dir);

        assert_eq!(changed.len(), 1);
        assert_eq!(sessions[0].agent_session_id.as_deref(), Some(new_id));
        assert_eq!(
            sessions[0].previous_agent_session_ids,
            vec![old_id.to_string()]
        );
    }

    #[test]
    fn refresh_assigns_agy_from_unique_enter_and_ignores_stale_links() {
        let links_dir =
            std::env::temp_dir().join(format!("velox-refresh-agy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&links_dir).expect("create links dir");

        let now = Utc::now();
        let agy_conv = "55555555-5555-4555-8555-555555555555";
        let stale_id = "66666666-6666-4666-8666-666666666666";

        // Stale link written long before spawn must be ignored
        let stale_link = AgentLinkRecord {
            velox_session_id: "tab-agy".to_string(),
            agent: "agy".to_string(),
            agent_session_id: stale_id.to_string(),
            transcript_path: None,
            cwd: None,
            profile: None,
            source: Some("pre-invocation".to_string()),
            updated_at_ms: now.timestamp_millis() - 60_000,
        };
        std::fs::write(
            links_dir.join("tab-agy.json"),
            serde_json::to_string(&stale_link).unwrap(),
        )
        .unwrap();

        let mut tab = dummy_session("tab-agy");
        tab.agent_kind = AgentKind::Agy;
        tab.status = SessionStatus::Running;

        let mut sessions = vec![tab];
        let mut started_at = HashMap::new();
        started_at.insert("tab-agy".to_string(), now - chrono::Duration::seconds(5));

        let mut enters = HashMap::new();
        let enter_ms = now.timestamp_millis() - 1_000;
        enters.insert("tab-agy".to_string(), VecDeque::from([enter_ms]));

        let history = vec![AgyHistoryEntry {
            timestamp_ms: enter_ms + 300,
            workspace: r"d:\workspace\velox".to_string(),
            conversation_id: Some(agy_conv.to_string()),
        }];

        let presets = build_default_presets();
        let changed = refresh_live_sessions_with(
            &mut sessions,
            &presets,
            &started_at,
            &enters,
            &links_dir,
            Some(&history),
            |id| id == agy_conv,
            |_| false,
        );
        let _ = std::fs::remove_dir_all(&links_dir);

        assert_eq!(changed.len(), 1);
        assert_eq!(sessions[0].agent_session_id.as_deref(), Some(agy_conv));
    }

    #[test]
    fn startup_adopts_newer_link_and_repair_preserves_lost_duplicate() {
        let links_dir =
            std::env::temp_dir().join(format!("velox-startup-links-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&links_dir).expect("create links dir");

        let old_id = "11111111-1111-4111-8111-111111111111";
        let newer_id = "77777777-7777-4777-8777-777777777777";
        let base_time = Utc::now();

        let mut s = dummy_session("tab-1");
        s.agent_kind = AgentKind::Claude;
        s.agent_session_id = Some(old_id.to_string());
        s.last_active_at = base_time.to_rfc3339();

        let link = AgentLinkRecord {
            velox_session_id: "tab-1".to_string(),
            agent: "claude".to_string(),
            agent_session_id: newer_id.to_string(),
            transcript_path: None,
            cwd: None,
            profile: None,
            source: Some("resume".to_string()),
            updated_at_ms: base_time.timestamp_millis() + 1_500,
        };
        std::fs::write(
            links_dir.join("tab-1.json"),
            serde_json::to_string(&link).unwrap(),
        )
        .unwrap();

        let presets = build_default_presets();
        let mut sessions = vec![s];
        adopt_newer_agent_links(&mut sessions, &links_dir, &presets, |_| false);
        let _ = std::fs::remove_dir_all(&links_dir);

        assert_eq!(sessions[0].agent_session_id.as_deref(), Some(newer_id));
        assert_eq!(
            sessions[0].previous_agent_session_ids,
            vec![old_id.to_string()]
        );

        // Duplicate repair preserves displaced ID in previous_agent_session_ids
        let mut d1 = dummy_session("d1");
        d1.agent_session_id = Some("dup".to_string());
        let mut d2 = dummy_session("d2");
        d2.agent_session_id = Some("dup".to_string());
        let mut dups = vec![d1, d2];
        repair_duplicate_agent_session_ids(&mut dups, |s, _| s.id == "d1", |_, _| None);
        assert_eq!(dups[0].agent_session_id.as_deref(), Some("dup"));
        assert_eq!(dups[1].agent_session_id, None);
        assert_eq!(dups[1].previous_agent_session_ids, vec!["dup".to_string()]);
    }

    #[test]
    fn shell_tab_promotes_to_claude_profile_via_hook_and_wakes_resuming() {
        let tmp_root =
            std::env::temp_dir().join(format!("velox-shell-promote-{}", uuid::Uuid::new_v4()));
        let links_dir = tmp_root.join("links");
        let proj_dir = tmp_root.join("my-project");
        std::fs::create_dir_all(&links_dir).expect("create links dir");
        std::fs::create_dir_all(&proj_dir).expect("create proj dir");

        let now = Utc::now();
        let conv_id = "88888888-8888-4888-8888-888888888888";

        let mut tab = dummy_session("tab-shell");
        tab.agent_kind = AgentKind::Shell;
        tab.preset_id = "shell".to_string();
        tab.status = SessionStatus::Running;
        tab.wake_as_shell = true;
        tab.cwd = tmp_root.to_string_lossy().into_owned();

        let link = AgentLinkRecord {
            velox_session_id: "tab-shell".to_string(),
            agent: "claude".to_string(),
            agent_session_id: conv_id.to_string(),
            transcript_path: Some(format!(
                r"C:\Users\Test\.claude-personal\projects\my-project\{conv_id}.jsonl"
            )),
            cwd: Some(proj_dir.to_string_lossy().into_owned()),
            profile: Some("personal".to_string()),
            source: Some("startup".to_string()),
            updated_at_ms: now.timestamp_millis(),
        };
        std::fs::write(
            links_dir.join("tab-shell.json"),
            serde_json::to_string(&link).unwrap(),
        )
        .unwrap();

        let presets = build_default_presets();
        let mut sessions = vec![tab];
        let mut started_at = HashMap::new();
        started_at.insert("tab-shell".to_string(), now - chrono::Duration::seconds(5));

        let changed = refresh_live_sessions_with(
            &mut sessions,
            &presets,
            &started_at,
            &HashMap::new(),
            &links_dir,
            None,
            |_| false,
            |_| false,
        );

        assert_eq!(changed.len(), 1);
        assert_eq!(sessions[0].agent_kind, AgentKind::Claude);
        assert_eq!(sessions[0].profile.as_deref(), Some("personal"));
        assert_eq!(sessions[0].preset_id, "claude-personal");
        assert_eq!(sessions[0].agent_session_id.as_deref(), Some(conv_id));
        assert_eq!(sessions[0].cwd, proj_dir.to_string_lossy());
        assert!(!sessions[0].wake_as_shell);

        let (wake_preset, wake_resume, is_shell) =
            select_wake_preset_and_resume(&presets, &sessions[0]).expect("wake preset");
        assert_eq!(wake_preset.kind, AgentKind::Claude);
        assert_eq!(wake_preset.profile.as_deref(), Some("personal"));
        assert_eq!(wake_resume, Some(conv_id));
        assert!(!is_shell);

        // If the user later exits Claude back to PowerShell, re-reading the same link must not
        // clobber `wake_as_shell = true`.
        sessions[0].active_agent = Some(AgentKind::Shell);
        sessions[0].wake_as_shell = true;
        let second_pass = refresh_live_sessions_with(
            &mut sessions,
            &presets,
            &started_at,
            &HashMap::new(),
            &links_dir,
            None,
            |_| false,
            |_| false,
        );
        let _ = std::fs::remove_dir_all(&tmp_root);
        assert!(second_pass.is_empty());
        assert!(sessions[0].wake_as_shell);
    }

    #[test]
    fn agy_subagent_hook_link_is_rejected_and_does_not_overwrite_parent() {
        let links_dir =
            std::env::temp_dir().join(format!("velox-subagent-reject-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&links_dir).expect("create links dir");

        let now = Utc::now();
        let parent_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let subagent_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

        let mut tab = dummy_session("tab-agy");
        tab.agent_kind = AgentKind::Agy;
        tab.preset_id = "agy-personal".to_string();
        tab.profile = Some("personal".to_string());
        tab.status = SessionStatus::Running;
        tab.agent_session_id = Some(parent_id.to_string());

        let sub_link = AgentLinkRecord {
            velox_session_id: "tab-agy".to_string(),
            agent: "agy".to_string(),
            agent_session_id: subagent_id.to_string(),
            transcript_path: None,
            cwd: None,
            profile: Some("trabajo".to_string()),
            source: Some("pre-invocation".to_string()),
            updated_at_ms: now.timestamp_millis(),
        };
        std::fs::write(
            links_dir.join("tab-agy.json"),
            serde_json::to_string(&sub_link).unwrap(),
        )
        .unwrap();

        let presets = build_default_presets();
        let mut sessions = vec![tab];
        let mut started_at = HashMap::new();
        started_at.insert("tab-agy".to_string(), now - chrono::Duration::seconds(10));

        let changed = refresh_live_sessions_with(
            &mut sessions,
            &presets,
            &started_at,
            &HashMap::new(),
            &links_dir,
            None,
            |_| true,
            |id| id == subagent_id,
        );
        let _ = std::fs::remove_dir_all(&links_dir);

        assert!(changed.is_empty());
        assert_eq!(sessions[0].agent_session_id.as_deref(), Some(parent_id));
        assert_eq!(sessions[0].profile.as_deref(), Some("personal"));
    }

    #[test]
    fn heal_subagent_agy_sessions_restores_parent_from_history() {
        let parent_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let sub_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let sub_2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

        let mut tab = dummy_session("tab-videos");
        tab.agent_kind = AgentKind::Agy;
        tab.agent_session_id = Some(sub_2.to_string());
        tab.previous_agent_session_ids = vec![parent_id.to_string(), sub_1.to_string()];

        let mut sessions = vec![tab];
        heal_subagent_agy_sessions(
            &mut sessions,
            |id| id == sub_1 || id == sub_2,
            |id| id == parent_id,
        );

        assert_eq!(sessions[0].agent_session_id.as_deref(), Some(parent_id));
        assert_eq!(sessions[0].previous_agent_session_ids, vec![sub_1.to_string()]);
    }

    #[test]
    fn update_session_cwd_moves_folder_and_flags_live_shell_cd() {
        let dir_a = std::env::temp_dir().join(format!("velox-mv-a-{}", uuid::Uuid::new_v4()));
        let dir_b = std::env::temp_dir().join(format!("velox-mv-b-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        let a_str = dir_a.to_string_lossy().into_owned();
        let b_str = dir_b.to_string_lossy().into_owned();

        let mut shell_awake = dummy_session("s-shell");
        shell_awake.agent_kind = AgentKind::Shell;
        shell_awake.active_agent = Some(AgentKind::Shell);
        shell_awake.status = SessionStatus::Running;
        shell_awake.cwd = a_str.clone();

        let mut claude_awake = dummy_session("s-claude");
        claude_awake.agent_kind = AgentKind::Claude;
        claude_awake.active_agent = Some(AgentKind::Claude);
        claude_awake.status = SessionStatus::Running;
        claude_awake.cwd = a_str.clone();

        let mut shell_sleep = dummy_session("s-sleep");
        shell_sleep.agent_kind = AgentKind::Shell;
        shell_sleep.active_agent = None;
        shell_sleep.status = SessionStatus::Sleeping;
        shell_sleep.cwd = a_str.clone();

        let mut list = vec![shell_awake, claude_awake, shell_sleep];

        let (moved_shell, changed, should_cd) =
            update_session_cwd_in_list(&mut list, "s-shell", &b_str).unwrap();
        assert!(changed);
        assert!(should_cd);
        assert_eq!(moved_shell.cwd, b_str);

        // Equivalent path is a no-op
        let (_, changed_again, should_cd_again) =
            update_session_cwd_in_list(&mut list, "s-shell", &format!("{b_str}\\")).unwrap();
        assert!(!changed_again);
        assert!(!should_cd_again);

        // Awake agent updates cwd without attempting shell cd
        let (moved_claude, changed_c, should_cd_c) =
            update_session_cwd_in_list(&mut list, "s-claude", &b_str).unwrap();
        assert!(changed_c);
        assert!(!should_cd_c);
        assert_eq!(moved_claude.cwd, b_str);

        // Sleeping shell updates cwd without attempting live shell cd
        let (_, changed_s, should_cd_s) =
            update_session_cwd_in_list(&mut list, "s-sleep", &b_str).unwrap();
        assert!(changed_s);
        assert!(!should_cd_s);

        // Missing folder returns error
        assert!(update_session_cwd_in_list(
            &mut list,
            "s-shell",
            r"D:\__velox_definitely_does_not_exist_12345__"
        )
        .is_err());

        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
    }
}
