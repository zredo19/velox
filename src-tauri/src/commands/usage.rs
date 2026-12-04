use crate::domain::error::{VeloxError, VeloxResult};
use crate::usage::{UsageSnapshot, UsageWindow};
use crate::AppState;
use serde::Serialize;
use tauri::State;

/// Usage meters for every detected account; `force` refreshes now (at most every 30 s).
#[tauri::command]
pub async fn get_usage(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> VeloxResult<UsageSnapshot> {
    let cfg = state.sessions.get_config().usage;
    Ok(state.usage.snapshot(&cfg, force.unwrap_or(false)).await)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageCommandTest {
    pub windows: Vec<UsageWindow>,
    pub account: Option<String>,
}

/// Run a custom source's command once and show what Velox would read from it.
#[tauri::command]
pub async fn test_usage_command(command: String) -> VeloxResult<UsageCommandTest> {
    crate::usage::evaluate_custom(&command)
        .await
        .map(|(windows, account)| UsageCommandTest { windows, account })
        .map_err(VeloxError::InvalidInput)
}
