use crate::agent_install::{
    install_script, installer_for, installer_infos, is_missing_node, refresh_process_path,
    AgentInstallerInfo, InstallSignal, InstallSlot,
};
use crate::domain::agent::{AgentKind, AgentPreset};
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::{SessionRecord, SessionStatus};
use crate::AppState;
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

/// How often the watcher checks that the install tab is still open (only while installing).
const TAB_CHECK_INTERVAL: Duration = Duration::from_secs(2);

/// Payload of `agent-install-finished`: the installer ended or its tab was closed.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentInstallFinishedEvent {
    session_id: String,
    kind: AgentKind,
    installed: bool,
}

#[tauri::command(async)]
pub fn list_agent_installers() -> Vec<AgentInstallerInfo> {
    refresh_process_path();
    installer_infos()
}

/// Looks for the agents again, including PATH entries added since Velox started.
#[tauri::command(async)]
pub fn refresh_agent_presets(state: State<'_, AppState>) -> VeloxResult<Vec<AgentPreset>> {
    Ok(state.sessions.refresh_presets())
}

/// Runs the official installer of `kind` in a new visible PowerShell tab. The UI only names the
/// agent and the tab title: the command itself comes from the fixed table.
#[tauri::command(async)]
pub fn install_agent(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: AgentKind,
    title: Option<String>,
    cols: u16,
    rows: u16,
) -> VeloxResult<SessionRecord> {
    let installer = installer_for(kind)?;
    let slot = InstallSlot::acquire(kind)?;
    if is_installed(&state.sessions.refresh_presets(), kind) {
        return Err(VeloxError::InvalidInput(format!(
            "{} is already installed",
            kind.display_name()
        )));
    }
    if is_missing_node(installer) {
        return Err(VeloxError::InvalidInput(
            "Node.js (npm) is needed to install this agent".to_string(),
        ));
    }

    let signal = InstallSignal::create()?;
    let script = install_script(installer, signal.name());
    let record = state
        .sessions
        .create_script_session(&app, title, cols, rows, script)?;
    state.team.sync_local_sessions_now();

    let sessions = Arc::clone(&state.sessions);
    let session_id = record.id.clone();
    std::thread::Builder::new()
        .name("velox-agent-install".to_string())
        .spawn(move || {
            while !signal.wait(TAB_CHECK_INTERVAL) {
                let open = sessions.get_session(&session_id).is_some_and(|s| {
                    !matches!(s.status, SessionStatus::Sleeping | SessionStatus::Exited)
                });
                if !open {
                    break;
                }
            }
            let installed = is_installed(&sessions.refresh_presets(), kind);
            // Free the slot first: the UI may retry as soon as it hears about the end.
            drop(slot);
            let _ = app.emit(
                "agent-install-finished",
                AgentInstallFinishedEvent {
                    session_id,
                    kind,
                    installed,
                },
            );
        })?;
    Ok(record)
}

fn is_installed(presets: &[AgentPreset], kind: AgentKind) -> bool {
    presets.iter().any(|p| p.kind == kind && p.installed)
}
