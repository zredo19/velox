use crate::domain::error::{VeloxError, VeloxResult};
use crate::hud::{collect, HudMetrics};
use crate::AppState;
use std::sync::Arc;
use tauri::State;

/// HUD show-off mode: transcript metrics and process-tree CPU for the given sessions.
#[tauri::command]
pub async fn get_hud_metrics(
    state: State<'_, AppState>,
    session_ids: Vec<String>,
) -> VeloxResult<HudMetrics> {
    let sessions_mgr = Arc::clone(&state.sessions);
    tauri::async_runtime::spawn_blocking(move || collect(&sessions_mgr.list_sessions(), &session_ids))
        .await
        .map_err(|e| VeloxError::Pty(e.to_string()))
}
