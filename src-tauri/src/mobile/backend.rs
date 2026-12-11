//! What the mobile server needs from the rest of Velox, behind a trait so the server can be tested
//! without Tauri (see the end-to-end test in `mobile/server.rs`).

use crate::domain::agent::AgentKind;
use crate::domain::session::{SessionStatus, SessionUpdatedEvent};
use crate::mobile::mirror::{DEFAULT_COLS, DEFAULT_ROWS};
use crate::mobile::protocol::{LaunchPreset, LaunchWorkspace, MobileSession};
use crate::session::detector::{detect_screen_activity, AgentActivity};
use crate::session::manager::SessionManager;
use crate::team::api::{BoxFuture, TeamApi};
use crate::team::hub::TeamHub;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

/// Scrollback tail rendered to classify an agent's screen (same as the desktop detector).
const ACTIVITY_SCROLLBACK_BYTES: usize = 256 * 1024;

/// Session operations the phone can trigger. Blocking methods are called off the async runtime.
pub trait MobileBackend: Send + Sync {
    /// Every non-exited local session (blocking: may refresh activity summaries from disk).
    fn sessions(&self) -> Vec<MobileSession>;
    fn launch_options(&self) -> (Vec<LaunchPreset>, Vec<LaunchWorkspace>);
    /// Raw bytes to a running PTY.
    fn write_input(&self, session_id: &str, data: &[u8]) -> Result<(), String>;
    /// Sanitized bracketed paste + Enter into a running agent (`team/delivery.rs`).
    fn send_prompt(&self, session_id: String, text: String) -> BoxFuture<'_, Result<(), String>>;
    /// Blocking.
    fn wake(&self, session_id: &str) -> Result<(), String>;
    /// Blocking.
    fn sleep(&self, session_id: &str) -> Result<(), String>;
    /// Blocking. Returns the new session id. `cwd` was already checked against the workspaces.
    fn create(&self, preset_id: &str, cwd: &str, title: Option<String>) -> Result<String, String>;
    /// Blocking: classifies the session's current screen.
    fn screen_activity(&self, session_id: &str) -> Option<AgentActivity>;
}

/// Basename of a cwd (never the full path).
pub fn folder_name(cwd: &str) -> String {
    Path::new(cwd.trim_end_matches(['\\', '/']))
        .file_name()
        .and_then(|n| n.to_str())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| cwd.to_string())
}

/// Production backend over the session manager and the team hub.
pub struct TauriBackend {
    sessions: Arc<SessionManager>,
    team: Arc<TeamHub>,
    app: AppHandle,
}

impl TauriBackend {
    pub fn new(sessions: Arc<SessionManager>, team: Arc<TeamHub>, app: AppHandle) -> Self {
        Self {
            sessions,
            team,
            app,
        }
    }

    fn record(&self, session_id: &str) -> Result<crate::domain::session::SessionRecord, String> {
        self.sessions
            .list_sessions()
            .into_iter()
            .find(|s| s.id == session_id)
            .ok_or_else(|| "Session not found".to_string())
    }
}

impl MobileBackend for TauriBackend {
    fn sessions(&self) -> Vec<MobileSession> {
        let infos = TeamApi::all_local_sessions(&*self.team);
        let leaders: HashMap<String, String> = self
            .team
            .session_graph_snapshot()
            .nodes
            .into_iter()
            .filter_map(|n| n.leader_id.map(|l| (n.session_id, l)))
            .collect();
        infos
            .into_iter()
            .map(|s| {
                let info = s.info;
                MobileSession {
                    leader_id: leaders.get(&info.id).cloned(),
                    id: info.id,
                    title: info.title,
                    agent_kind: info.agent_kind,
                    active_agent: info.active_agent,
                    status: info.status,
                    folder: info.folder,
                    summary: info.summary,
                    worktree_branch: s.branch,
                    cols: info.cols,
                    rows: info.rows,
                    last_active_at: info.last_active_at,
                }
            })
            .collect()
    }

    fn launch_options(&self) -> (Vec<LaunchPreset>, Vec<LaunchWorkspace>) {
        let presets = self
            .sessions
            .list_presets()
            .into_iter()
            .filter(|p| p.installed)
            .map(|p| LaunchPreset {
                id: p.id,
                label: p.label,
                agent_kind: p.kind,
            })
            .collect();
        let cfg = self.sessions.get_config();
        let mut workspaces: Vec<LaunchWorkspace> = cfg
            .workspaces
            .iter()
            .map(|w| LaunchWorkspace {
                name: w.name.clone(),
                path: w.path.clone(),
            })
            .collect();
        if workspaces.is_empty() && !cfg.default_cwd.trim().is_empty() {
            workspaces.push(LaunchWorkspace {
                name: folder_name(&cfg.default_cwd),
                path: cfg.default_cwd.clone(),
            });
        }
        (presets, workspaces)
    }

    fn write_input(&self, session_id: &str, data: &[u8]) -> Result<(), String> {
        if !self.sessions.is_pty_alive(session_id) {
            return Err("Session is not running".to_string());
        }
        self.sessions
            .write_pty_bytes(session_id, data)
            .map_err(|e| e.to_string())
    }

    fn send_prompt(&self, session_id: String, text: String) -> BoxFuture<'_, Result<(), String>> {
        Box::pin(async move {
            let record = self.record(&session_id)?;
            if matches!(record.status, SessionStatus::Sleeping | SessionStatus::Exited)
                || !self.sessions.is_pty_alive(&session_id)
            {
                return Err("Session is not running; wake it first".to_string());
            }
            let kind: AgentKind = record.active_agent.unwrap_or(record.agent_kind);
            self.team.write_prompt_to_pty(&session_id, kind, &text).await
        })
    }

    fn wake(&self, session_id: &str) -> Result<(), String> {
        let (cols, rows) = self
            .sessions
            .pty_size(session_id)
            .unwrap_or((DEFAULT_COLS, DEFAULT_ROWS));
        self.sessions
            .wake_session(&self.app, session_id, cols, rows)
            .map_err(|e| e.to_string())?;
        self.team.sync_local_sessions_now();
        Ok(())
    }

    fn sleep(&self, session_id: &str) -> Result<(), String> {
        self.sessions
            .sleep_session(&self.app, session_id)
            .map_err(|e| e.to_string())?;
        self.team.sync_local_sessions_now();
        Ok(())
    }

    fn create(&self, preset_id: &str, cwd: &str, title: Option<String>) -> Result<String, String> {
        let record = self
            .sessions
            .create_session(
                &self.app,
                preset_id,
                Some(cwd.to_string()),
                title,
                DEFAULT_COLS,
                DEFAULT_ROWS,
            )
            .map_err(|e| e.to_string())?;
        // The desktop only learns about tabs it did not open itself through this event.
        let _ = self.app.emit(
            "session-updated",
            SessionUpdatedEvent {
                session: record.clone(),
            },
        );
        self.team.sync_local_sessions_now();
        Ok(record.id)
    }

    fn screen_activity(&self, session_id: &str) -> Option<AgentActivity> {
        let record = self.record(session_id).ok()?;
        if !matches!(
            record.status,
            SessionStatus::Running | SessionStatus::Idle | SessionStatus::Blocked
        ) {
            return None;
        }
        let kind = record.active_agent.unwrap_or(record.agent_kind);
        if kind == AgentKind::Shell {
            return None;
        }
        let (bytes, _) = self
            .sessions
            .get_scrollback_tail_with_pos(session_id, ACTIVITY_SCROLLBACK_BYTES);
        let (cols, rows) = self
            .sessions
            .pty_size(session_id)
            .unwrap_or((DEFAULT_COLS, DEFAULT_ROWS));
        detect_screen_activity(kind, &bytes, cols, rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_name_is_basename_only() {
        assert_eq!(folder_name(r"C:\Users\dip\velox"), "velox");
        assert_eq!(folder_name(r"C:\Users\dip\velox\"), "velox");
        assert_eq!(folder_name("/home/dip/app"), "app");
    }
}
