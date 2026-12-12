use crate::domain::error::{VeloxError, VeloxResult};
use crate::mobile::service::{MobileStatus, PairingInfo};
use crate::AppState;
use tauri::State;

#[tauri::command]
pub fn get_mobile_status(state: State<'_, AppState>) -> VeloxResult<MobileStatus> {
    Ok(state.mobile.status())
}

#[tauri::command]
pub fn start_mobile_pairing(state: State<'_, AppState>) -> VeloxResult<PairingInfo> {
    state
        .mobile
        .start_pairing()
        .map_err(VeloxError::InvalidInput)
}

/// Forgets a paired phone and closes its open connections right away.
#[tauri::command]
pub fn revoke_mobile_device(
    state: State<'_, AppState>,
    device_id: String,
) -> VeloxResult<MobileStatus> {
    state
        .mobile
        .revoke_device(&device_id)
        .map_err(VeloxError::Config)?;
    Ok(state.mobile.status())
}
