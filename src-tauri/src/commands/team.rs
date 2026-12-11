//! Tauri IPC commands for Velox Online (team sharing, mirrors, and task requests).

use crate::domain::config::VeloxConfig;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::team::api::{SendTaskRequest, TaskTicket, TeamApi, TeamSnapshot};
use crate::AppState;
use tauri::State;

#[tauri::command]
pub fn get_team_status(state: State<'_, AppState>) -> VeloxResult<TeamSnapshot> {
    Ok(state.team.snapshot())
}

#[tauri::command]
pub async fn team_subscribe(
    state: State<'_, AppState>,
    peer: String,
    session_id: String,
) -> VeloxResult<()> {
    state.team.subscribe(&peer, &session_id).await
}

#[tauri::command]
pub async fn team_unsubscribe(
    state: State<'_, AppState>,
    peer: String,
    session_id: String,
) -> VeloxResult<()> {
    state.team.unsubscribe(&peer, &session_id).await
}

#[tauri::command]
pub async fn team_send_input(
    state: State<'_, AppState>,
    peer: String,
    session_id: String,
    data: String,
) -> VeloxResult<()> {
    state.team.send_remote_input(&peer, &session_id, &data).await
}

#[tauri::command]
pub async fn set_peer_full_control(
    state: State<'_, AppState>,
    peer: String,
    enabled: bool,
) -> VeloxResult<VeloxConfig> {
    let mut cfg = state.sessions.get_config();
    let target = cfg
        .team
        .peers
        .iter_mut()
        .find(|p| p.name.eq_ignore_ascii_case(peer.trim()))
        .ok_or_else(|| VeloxError::InvalidInput(format!("Unknown peer: {peer}")))?;
    target.full_control = enabled;
    let team_cfg = cfg.team.clone();
    let updated = state.sessions.update_config(cfg)?;
    state.team.apply_config(team_cfg).await;
    Ok(updated)
}

#[tauri::command]
pub async fn send_team_task(
    state: State<'_, AppState>,
    peer: Option<String>,
    session_id: String,
    text: String,
) -> VeloxResult<TaskTicket> {
    state
        .team
        .send_task(SendTaskRequest {
            peer,
            session_id,
            text,
            from_session: None,
        })
        .await
}

#[tauri::command]
pub fn list_team_tasks(state: State<'_, AppState>) -> VeloxResult<Vec<TaskTicket>> {
    Ok(state.team.list_tasks())
}

#[tauri::command]
pub async fn respond_team_task(
    state: State<'_, AppState>,
    request_id: String,
    accept: bool,
) -> VeloxResult<TaskTicket> {
    state.team.respond_task(&request_id, accept).await
}
