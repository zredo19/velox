//! IPC of the in-app browser pane (see `crate::browser` for why the page itself has none).

use crate::browser::host::{self, on_main_thread, PageAction, PageLayout};
use crate::browser::pick::{clean_prompt, PickedElement};
use crate::browser::url::parse_page_url;
use crate::domain::agent::AgentKind;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::SessionStatus;
use crate::team::delivery::{build_task_input, CHUNK_DELAY_MS};
use crate::AppState;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

/// Opens `url` in the page, creating the webview if there is none.
#[tauri::command]
pub async fn browser_open(app: AppHandle, url: String, layout: PageLayout) -> VeloxResult<()> {
    let url = parse_page_url(&url)?;
    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|err| VeloxError::Browser(err.to_string()))?
        // Next to, never inside, the profile of Velox's own UI.
        .join("browser-profile");
    on_main_thread(&app, move |app| host::open(app, &data_dir, &url, layout)).await
}

#[tauri::command]
pub async fn browser_layout(app: AppHandle, layout: PageLayout) -> VeloxResult<()> {
    on_main_thread(&app, move |_| host::layout(layout)).await
}

#[tauri::command]
pub async fn browser_act(app: AppHandle, action: PageAction) -> VeloxResult<()> {
    on_main_thread(&app, move |_| host::act(action)).await
}

#[tauri::command]
pub async fn browser_close(app: AppHandle) -> VeloxResult<()> {
    on_main_thread(&app, |_| {
        host::close();
        Ok(())
    })
    .await
}

/// Waits for the user to click an element in the page. `None` means they cancelled.
#[tauri::command]
pub async fn browser_pick(app: AppHandle) -> VeloxResult<Option<PickedElement>> {
    let picked = on_main_thread(&app, |_| host::start_pick()).await?;
    let picked = picked.await.unwrap_or(Ok(None));
    // The note is typed in Velox, not in the page.
    on_main_thread(&app, |_| {
        host::focus_ui();
        Ok(())
    })
    .await?;
    picked
}

#[tauri::command]
pub async fn browser_cancel_pick(app: AppHandle) -> VeloxResult<()> {
    on_main_thread(&app, |_| {
        host::cancel_pick();
        Ok(())
    })
    .await
}

/// Hands a link to the system browser.
#[tauri::command(async)]
pub fn browser_open_external(url: String) -> VeloxResult<()> {
    let url = parse_page_url(&url)?;
    #[cfg(windows)]
    {
        use windows::core::{w, HSTRING, PCWSTR};
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        // A validated http(s) URL always goes to the default browser, with no shell parsing it.
        let result = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                &HSTRING::from(url.as_str()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize <= 32 {
            return Err(VeloxError::Browser("Could not open the system browser".into()));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err(VeloxError::Browser("Only available on Windows".into()))
    }
}

/// The prompt quotes untrusted page content. An agent reads it; a shell would run it.
fn prompt_input(kind: AgentKind, text: &str) -> VeloxResult<Vec<Vec<u8>>> {
    if kind == AgentKind::Shell {
        return Err(VeloxError::Browser(
            "This session is a plain terminal: open an agent in it first".into(),
        ));
    }
    let chunks = build_task_input(kind, &clean_prompt(text)?);
    if chunks.is_empty() {
        return Err(VeloxError::Browser("Nothing to send".into()));
    }
    Ok(chunks)
}

/// Sends the selected elements to a session's agent as one message.
#[tauri::command]
pub async fn browser_send_prompt(
    state: State<'_, AppState>,
    session_id: String,
    text: String,
) -> VeloxResult<()> {
    let session = state
        .sessions
        .get_session(&session_id)
        .ok_or_else(|| VeloxError::SessionNotFound(session_id.clone()))?;
    if matches!(session.status, SessionStatus::Sleeping | SessionStatus::Exited)
        || !state.sessions.is_pty_alive(&session_id)
    {
        return Err(VeloxError::Browser("The session is asleep: wake it first".into()));
    }
    let kind = session.active_agent.unwrap_or(session.agent_kind);
    for (idx, chunk) in prompt_input(kind, &text)?.iter().enumerate() {
        if idx > 0 {
            tokio::time::sleep(Duration::from_millis(CHUNK_DELAY_MS)).await;
        }
        state.sessions.write_pty_bytes(&session_id, chunk)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_content_is_never_typed_into_a_shell() {
        assert!(prompt_input(AgentKind::Shell, "rm -rf /").is_err());
    }

    #[test]
    fn page_content_cannot_leave_the_bracketed_paste() {
        let chunks = prompt_input(AgentKind::Claude, "a\u{1b}[201~\rb\u{202e}\nc").unwrap();
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0], b"\x1b[200~a[201~b\nc\x1b[201~");
        assert_eq!(chunks[1], b"\r");
    }

    #[test]
    fn empty_prompt_is_refused() {
        assert!(prompt_input(AgentKind::Claude, " \u{200b}\n").is_err());
    }
}
