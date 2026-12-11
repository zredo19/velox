use crate::domain::config::VeloxConfig;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::SystemTelemetry;
use crate::AppState;
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn get_telemetry(state: State<'_, AppState>) -> VeloxResult<SystemTelemetry> {
    let mcp_snap = state.mcp.snapshot().await;
    let sessions_mgr = Arc::clone(&state.sessions);
    let telemetry_mgr = Arc::clone(&state.telemetry);
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = sessions_mgr.list_sessions();
        let sample = telemetry_mgr.sample(&sessions, mcp_snap.total_memory_mb);
        sessions_mgr.apply_ram_telemetry(&sample.session_ram);
        sample
    })
    .await
    .map_err(|e| VeloxError::Pty(e.to_string()))
}

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> VeloxResult<VeloxConfig> {
    Ok(state.sessions.get_config())
}

#[tauri::command]
pub async fn update_config(
    state: State<'_, AppState>,
    config: VeloxConfig,
) -> VeloxResult<VeloxConfig> {
    let team_cfg = config.team.clone();
    let mobile_cfg = config.mobile.clone(); // Lane L
    let sessions_mgr = Arc::clone(&state.sessions);
    let updated =
        tauri::async_runtime::spawn_blocking(move || sessions_mgr.update_config(config))
            .await
            .map_err(|e| VeloxError::Config(e.to_string()))??;
    state.team.apply_config(team_cfg).await;
    state.mobile.apply_config(mobile_cfg).await; // Lane L
    Ok(updated)
}
