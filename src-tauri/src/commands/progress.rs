//! Tauri IPC commands for the progress strip under each session's terminal.

use crate::progress::ci::{session_ci, CiRef, CiRun};
use crate::progress::outputs::{session_outputs, OutputChunk};
use crate::progress::tasks::TaskProgress;
use crate::AppState;
use std::collections::HashMap;
use std::path::Path;
use tauri::State;

#[tauri::command(async)]
pub fn progress_outputs(
    state: State<'_, AppState>,
    session_id: String,
    cursors: HashMap<String, u64>,
) -> Vec<OutputChunk> {
    let Some(session) = state.sessions.get_session(&session_id) else {
        return Vec::new();
    };
    let kind = session.active_agent.unwrap_or(session.agent_kind);
    match session.agent_session_id.as_deref() {
        Some(agent_session_id) => session_outputs(kind, agent_session_id, &cursors),
        None => Vec::new(),
    }
}

#[tauri::command(async)]
pub fn progress_ci(
    state: State<'_, AppState>,
    session_id: String,
    refs: Vec<CiRef>,
) -> Result<Vec<CiRun>, String> {
    match state.sessions.get_session(&session_id) {
        Some(session) => session_ci(Path::new(&session.cwd), &refs),
        None => Ok(Vec::new()),
    }
}

#[tauri::command]
pub fn progress_tasks(state: State<'_, AppState>) -> HashMap<String, TaskProgress> {
    state.team.task_progress()
}
