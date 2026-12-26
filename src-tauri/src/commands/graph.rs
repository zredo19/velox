//! Tauri IPC commands for the local session leader/vassal graph.

use crate::domain::error::VeloxResult;
use crate::team::api::{
    LocalMessageReceipt, SendLocalMessageRequest, SpawnSessionRequest, SpawnSessionResult, TeamApi,
};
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

// == Lane U ==
/// Sends a direct message to a local session using Velox's existing local messaging pipeline.
#[tauri::command]
pub async fn send_local_session_message(
    state: State<'_, AppState>,
    to_session_id: String,
    text: String,
    from_session_id: Option<String>,
) -> VeloxResult<LocalMessageReceipt> {
    TeamApi::send_local_message(
        &*state.team,
        SendLocalMessageRequest {
            to: to_session_id,
            text,
            from_session_id,
            from_session_query: None,
        },
    )
    .await
}

/// Spawns a new worker for `leader_session_id` using Velox's existing `session_spawn` / SpawnInbox flow.
#[tauri::command]
pub async fn spawn_graph_worker(
    state: State<'_, AppState>,
    leader_session_id: String,
    task: String,
    preset: Option<String>,
    branch: Option<String>,
    title: Option<String>,
) -> VeloxResult<SpawnSessionResult> {
    TeamApi::spawn_session(
        &*state.team,
        SpawnSessionRequest {
            task,
            // The user picked this account in the panel: never read it as "any account".
            preset: preset.as_deref().map(crate::team::hub::exact_preset_id),
            branch,
            base_branch: None,
            model: None,
            effort: None,
            title,
            from_session_id: Some(leader_session_id),
            from_session_query: None,
        },
    )
    .await
}
