//! Tauri IPC commands for the local session leader/vassal graph.

use crate::domain::error::VeloxResult;
use crate::team::graph::SessionGraphSnapshot;
use crate::AppState;
use tauri::State;

#[tauri::command]
pub fn get_session_graph(state: State<'_, AppState>) -> VeloxResult<SessionGraphSnapshot> {
    Ok(state.team.session_graph_snapshot())
}

#[tauri::command]
pub fn set_session_leader(
    state: State<'_, AppState>,
    session_id: String,
    leader_id: Option<String>,
) -> VeloxResult<SessionGraphSnapshot> {
    state
        .team
        .set_session_leader(&session_id, leader_id.as_deref())
}

#[tauri::command]
pub fn reset_session_leader(
    state: State<'_, AppState>,
    session_id: String,
) -> VeloxResult<SessionGraphSnapshot> {
    Ok(state.team.reset_session_leader(&session_id))
}

#[tauri::command]
pub fn clear_session_graph_history(
    state: State<'_, AppState>,
) -> VeloxResult<SessionGraphSnapshot> {
    Ok(state.team.clear_session_graph_history())
}
