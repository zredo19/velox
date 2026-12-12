//! Velox-branded Windows toasts.
//!
//! `tauri-plugin-notification` only stamps the app's AppUserModelID on a toast when the exe does
//! not run from `target\debug` or `target\release`; otherwise it falls back to PowerShell's
//! AUMID, so the toast reads "Windows PowerShell" with its icon. Velox runs from
//! `src-tauri\target\release`, so this module sends the attention toasts itself:
//!
//! - [`init`] registers the AUMID under `HKCU\Software\Classes\AppUserModelId\<id>` with the
//!   display name "Velox" and an icon PNG that Velox writes to its local data folder. That is
//!   enough for Windows to brand toasts of an unpackaged app; nothing has to be installed.
//! - [`notify_attention`] shows the toast under that AUMID, with the Velox logo cropped to a
//!   circle as `appLogoOverride`, and emits [`ACTIVATED_EVENT`] when the user clicks it.
//!
//! The toast background follows the Windows theme; an app cannot change it.

use serde::Serialize;

/// Must match `identifier` in `tauri.conf.json`, so the installed app (whose Start menu shortcut
/// carries the same AUMID) and the dev/release exe share one notification identity.
pub const APP_USER_MODEL_ID: &str = "dev.velox.ade";
/// Event emitted to the frontend when a toast is clicked. Payload: [`ActivatedPayload`].
pub const ACTIVATED_EVENT: &str = "velox://notification-activated";
const DISPLAY_NAME: &str = "Velox";
const ICON_FILE: &str = "notification-icon.png";
const ICON_PNG: &[u8] = include_bytes!("../../icons/128x128.png");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivatedPayload {
    pub session_id: Option<String>,
}

/// Escapes text for an XML attribute or element.
fn xml_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // XML 1.0 forbids most control characters; a stray one would make LoadXml fail.
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => {}
            c => out.push(c),
        }
    }
    out
}

/// Builds the toast XML: the Velox logo in a circle, a one-line title and the body.
/// `logo_uri` is a `file:///` URI, or `None` to let Windows use the AUMID icon alone.
pub fn toast_xml(title: &str, body: &str, logo_uri: Option<&str>) -> String {
    let logo = logo_uri
        .map(|uri| {
            format!(
                r#"<image placement="appLogoOverride" hint-crop="circle" src="{}" alt="Velox"/>"#,
                xml_escape(uri)
            )
        })
        .unwrap_or_default();
    format!(
        concat!(
            r#"<toast activationType="foreground">"#,
            r#"<visual><binding template="ToastGeneric">"#,
            "{logo}",
            r#"<text hint-maxLines="1">{title}</text>"#,
            "<text>{body}</text>",
            "</binding></visual>",
            r#"<audio src="ms-winsoundevent:Notification.Default"/>"#,
            "</toast>"
        ),
        logo = logo,
        title = xml_escape(title),
        body = xml_escape(body),
    )
}

#[cfg_attr(not(windows), allow(dead_code))]
/// `file:///C:/…` URI for a local path, as toast XML and `IconUri` expect.
fn file_uri(path: &std::path::Path) -> String {
    format!("file:///{}", path.display().to_string().replace('\\', "/"))
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::path::PathBuf;
    use std::sync::OnceLock;
    use tauri::{AppHandle, Emitter, Manager};
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    static ICON_PATH: OnceLock<Option<PathBuf>> = OnceLock::new();

    fn write_icon(app: &AppHandle) -> Option<PathBuf> {
        let dir = app.path().app_local_data_dir().ok()?;
        std::fs::create_dir_all(&dir).ok()?;
        let path = dir.join(ICON_FILE);
        let current = std::fs::read(&path).ok();
        if current.as_deref() != Some(ICON_PNG) {
            std::fs::write(&path, ICON_PNG).ok()?;
        }
        Some(path)
    }

    fn register_aumid(icon: Option<&PathBuf>) -> windows_registry::Result<()> {
        let key = windows_registry::CURRENT_USER.create(format!(
            r"Software\Classes\AppUserModelId\{APP_USER_MODEL_ID}"
        ))?;
        key.set_string("DisplayName", DISPLAY_NAME)?;
        if let Some(icon) = icon {
            key.set_string("IconUri", icon.display().to_string())?;
        }
        Ok(())
    }

    pub fn init(app: &AppHandle) {
        let icon = ICON_PATH.get_or_init(|| write_icon(app)).clone();
        if icon.is_none() {
            tracing::warn!("notify: could not write the notification icon");
        }
        if let Err(error) = register_aumid(icon.as_ref()) {
            tracing::warn!(%error, "notify: could not register the AppUserModelID");
        }
    }

    pub fn show(
        app: &AppHandle,
        title: &str,
        body: &str,
        session_id: Option<String>,
    ) -> windows::core::Result<()> {
        let logo = ICON_PATH
            .get()
            .and_then(|p| p.as_deref())
            .map(super::file_uri);
        let doc = XmlDocument::new()?;
        doc.LoadXml(&HSTRING::from(toast_xml(title, body, logo.as_deref())))?;
        let toast = ToastNotification::CreateToastNotification(&doc)?;
        let app = app.clone();
        // Fires while the toast is on screen; a toast already moved to the Action Center
        // would need a COM activator, which an unpackaged exe does not have.
        toast.Activated(&TypedEventHandler::new(move |_, _| {
            let _ = app.emit(
                ACTIVATED_EVENT,
                ActivatedPayload {
                    session_id: session_id.clone(),
                },
            );
            Ok(())
        }))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_USER_MODEL_ID))?
            .Show(&toast)
    }
}

/// Registers the Velox notification identity (name + icon). Best effort; call once at startup.
pub fn init(app: &tauri::AppHandle) {
    #[cfg(windows)]
    platform::init(app);
    #[cfg(not(windows))]
    let _ = app;
}

/// Shows a Velox-branded toast. On platforms other than Windows it returns an error so the
/// frontend falls back to `tauri-plugin-notification`.
#[tauri::command]
pub fn notify_attention(
    app: tauri::AppHandle,
    title: String,
    body: String,
    session_id: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        platform::show(&app, &title, &body, session_id).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, title, body, session_id);
        Err("velox toasts are Windows-only".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_markup_and_quotes() {
        assert_eq!(
            xml_escape(r#"<a & "b" 'c'>"#),
            "&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;"
        );
    }

    #[test]
    fn drops_control_characters_but_keeps_newlines() {
        assert_eq!(xml_escape("a\u{1}b\nc\td"), "ab\nc\td");
    }

    #[test]
    fn toast_carries_escaped_title_body_and_circular_logo() {
        let xml = toast_xml("Claude · <Lider> terminó", "R&D listo", Some("file:///C:/v/i.png"));
        assert!(xml.contains(r#"<text hint-maxLines="1">Claude · &lt;Lider&gt; terminó</text>"#));
        assert!(xml.contains("<text>R&amp;D listo</text>"));
        assert!(xml.contains(
            r#"<image placement="appLogoOverride" hint-crop="circle" src="file:///C:/v/i.png" alt="Velox"/>"#
        ));
        assert!(xml.starts_with("<toast") && xml.ends_with("</toast>"));
    }

    #[test]
    fn toast_without_logo_has_no_image() {
        assert!(!toast_xml("t", "b", None).contains("<image"));
    }

    #[test]
    fn file_uri_uses_forward_slashes() {
        assert_eq!(
            file_uri(std::path::Path::new(r"C:\Users\x\AppData\Local\dev.velox.ade\i.png")),
            "file:///C:/Users/x/AppData/Local/dev.velox.ade/i.png"
        );
    }
}
