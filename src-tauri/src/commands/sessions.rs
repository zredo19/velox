use crate::domain::error::VeloxResult;
use crate::domain::session::SessionRecord;
use crate::AppState;
use std::sync::Arc;
use tauri::ipc::{Channel, InvokeResponseBody, Response};
use tauri::{AppHandle, State, Webview};

// Lifecycle commands are `async` so Tauri runs them on its worker pool instead of the main
// thread: a slow disk write or process spawn there froze the whole window.
// `write_pty`/`resize_pty` stay on the main thread, which keeps keystrokes strictly ordered.

#[tauri::command(async)]
pub fn list_sessions(state: State<'_, AppState>) -> VeloxResult<Vec<SessionRecord>> {
    Ok(state.sessions.list_sessions())
}

#[tauri::command(async)]
pub fn create_session(
    app: AppHandle,
    state: State<'_, AppState>,
    preset_id: String,
    cwd: Option<String>,
    title: Option<String>,
    cols: u16,
    rows: u16,
) -> VeloxResult<SessionRecord> {
    let record = state
        .sessions
        .create_session(&app, &preset_id, cwd, title, cols, rows)?;
    state.team.sync_local_sessions_now();
    Ok(record)
}

#[tauri::command(async)]
pub fn wake_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> VeloxResult<SessionRecord> {
    let record = state.sessions.wake_session(&app, &session_id, cols, rows)?;
    state.team.sync_local_sessions_now();
    Ok(record)
}

#[tauri::command(async)]
pub fn sleep_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> VeloxResult<SessionRecord> {
    let record = state.sessions.sleep_session(&app, &session_id)?;
    state.team.sync_local_sessions_now();
    Ok(record)
}

#[tauri::command(async)]
pub fn sleep_idle_sessions(
    app: AppHandle,
    state: State<'_, AppState>,
    exclude_session_id: Option<String>,
) -> VeloxResult<Vec<SessionRecord>> {
    let records = state
        .sessions
        .sleep_idle_sessions(&app, exclude_session_id.as_deref())?;
    state.team.sync_local_sessions_now();
    Ok(records)
}

#[tauri::command(async)]
pub fn close_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> VeloxResult<()> {
    state.sessions.close_session(&app, &session_id)?;
    state.team.sync_local_sessions_now();
    Ok(())
}

#[tauri::command(async)]
pub fn rename_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    title: String,
) -> VeloxResult<SessionRecord> {
    let record = state.sessions.rename_session(&app, &session_id, title)?;
    state.team.sync_local_sessions_now();
    Ok(record)
}

#[tauri::command(async)]
pub fn move_session_cwd(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    cwd: String,
) -> VeloxResult<SessionRecord> {
    let record = state.sessions.move_session_cwd(&app, &session_id, cwd)?;
    state.team.sync_local_sessions_now();
    Ok(record)
}

#[tauri::command(async)]
pub fn set_session_shared(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    shared: bool,
) -> VeloxResult<SessionRecord> {
    let record = state
        .sessions
        .set_session_shared(&app, &session_id, shared)?;
    state.team.sync_local_sessions_now();
    Ok(record)
}

#[tauri::command(async)]
pub fn reorder_sessions(
    state: State<'_, AppState>,
    session_ids: Vec<String>,
) -> VeloxResult<Vec<SessionRecord>> {
    Ok(state.sessions.reorder_sessions(&session_ids))
}

#[tauri::command]
pub fn write_pty(state: State<'_, AppState>, session_id: String, data: String) -> VeloxResult<()> {
    state.sessions.write_pty(&session_id, &data)
}

#[tauri::command]
pub fn resize_pty(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> VeloxResult<()> {
    state.sessions.resize_pty(&session_id, cols, rows)
}

/// Scrollback snapshot as one binary frame: `generation` u64 LE, `end_offset` u64 LE, raw bytes.
#[tauri::command(async)]
pub fn get_scrollback(state: State<'_, AppState>, session_id: String) -> Response {
    Response::new(state.sessions.get_scrollback_frame(&session_id))
}

/// Streams live PTY output of a session to `on_output` as binary frames (see `get_scrollback`).
/// Returns the subscription id to pass to `unsubscribe_pty_output`.
#[tauri::command]
pub fn subscribe_pty_output(
    webview: Webview,
    state: State<'_, AppState>,
    session_id: String,
    on_output: Channel<InvokeResponseBody>,
) -> u64 {
    state
        .sessions
        .subscribe_output(&session_id, webview.label(), Arc::new(on_output))
}

#[tauri::command]
pub fn unsubscribe_pty_output(
    state: State<'_, AppState>,
    session_id: String,
    subscription_id: u64,
) -> bool {
    state
        .sessions
        .unsubscribe_output(&session_id, subscription_id)
}
