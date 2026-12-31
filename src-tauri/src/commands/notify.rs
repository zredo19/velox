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
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::ipc::{InvokeBody, Request, Response};

/// Must match `identifier` in `tauri.conf.json`, so the installed app (whose Start menu shortcut
/// carries the same AUMID) and the dev/release exe share one notification identity.
pub const APP_USER_MODEL_ID: &str = "dev.velox.ade";
/// Event emitted to the frontend when a toast is clicked. Payload: [`ActivatedPayload`].
pub const ACTIVATED_EVENT: &str = "velox://notification-activated";
const DISPLAY_NAME: &str = "Velox";
const ICON_FILE: &str = "notification-icon.png";
const ICON_PNG: &[u8] = include_bytes!("../../icons/128x128.png");
const CUSTOM_SOUND_DIR: &str = "sounds";
const CUSTOM_SOUND_STEM: &str = "completion-sound";
const CUSTOM_SOUND_EXTENSIONS: &[&str] = &["mp3", "wav", "ogg", "m4a"];
/// Maximum accepted custom completion sound size (5 MB).
pub const CUSTOM_SOUND_MAX_BYTES: usize = 5 * 1024 * 1024;
const CUSTOM_SOUND_MAX_NAME_CHARS: usize = 120;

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

fn custom_sound_dir() -> std::path::PathBuf {
    crate::domain::config::velox_config_dir().join(CUSTOM_SOUND_DIR)
}

/// Validates extension and size, returning the canonical lowercase extension and a sanitized
/// display filename (basename only, never a filesystem path).
pub fn validate_custom_sound(
    filename: &str,
    bytes_len: usize,
) -> Result<(&'static str, String), String> {
    let base = filename.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let ext = base
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    let canonical_ext = CUSTOM_SOUND_EXTENSIONS
        .iter()
        .copied()
        .find(|allowed| *allowed == ext)
        .ok_or_else(|| "Unsupported audio format. Use mp3, wav, ogg, or m4a.".to_string())?;
    if bytes_len == 0 {
        return Err("Audio file is empty.".to_string());
    }
    if bytes_len > CUSTOM_SOUND_MAX_BYTES {
        return Err("Audio file is too large (max 5 MB).".to_string());
    }
    let display_name = base
        .chars()
        .filter(|c| !c.is_control())
        .take(CUSTOM_SOUND_MAX_NAME_CHARS)
        .collect();
    Ok((canonical_ext, display_name))
}

fn save_custom_sound_to(
    dir: &std::path::Path,
    filename: &str,
    bytes: &[u8],
) -> Result<String, String> {
    let (ext, display_name) = validate_custom_sound(filename, bytes.len())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let target = dir.join(format!("{CUSTOM_SOUND_STEM}.{ext}"));
    let tmp = dir.join(format!("{CUSTOM_SOUND_STEM}.{ext}.tmp"));
    let write_res = (|| -> std::io::Result<()> {
        use std::io::Write;
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, &target)?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    for other_ext in CUSTOM_SOUND_EXTENSIONS {
        if *other_ext != ext {
            let old = dir.join(format!("{CUSTOM_SOUND_STEM}.{other_ext}"));
            if old.exists() {
                let _ = std::fs::remove_file(old);
            }
        }
    }
    Ok(display_name)
}

/// The newest one: a replaced sound of another format stays there if it could not be deleted.
fn stored_custom_sound(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    CUSTOM_SOUND_EXTENSIONS
        .iter()
        .map(|ext| dir.join(format!("{CUSTOM_SOUND_STEM}.{ext}")))
        .filter(|path| path.is_file())
        .max_by_key(|path| path.metadata().and_then(|m| m.modified()).ok())
}

fn read_custom_sound_from(dir: &std::path::Path) -> Result<Option<Vec<u8>>, String> {
    let Some(path) = stored_custom_sound(dir) else {
        return Ok(None);
    };
    let len = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if len == 0 || len > CUSTOM_SOUND_MAX_BYTES as u64 {
        return Err("Stored custom sound file exceeds size limits.".to_string());
    }
    std::fs::read(&path).map(Some).map_err(|e| e.to_string())
}

fn delete_custom_sound_from(dir: &std::path::Path) -> Result<(), String> {
    for ext in CUSTOM_SOUND_EXTENSIONS {
        let path = dir.join(format!("{CUSTOM_SOUND_STEM}.{ext}"));
        if path.exists() {
            std::fs::remove_file(path).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

// The three commands are `async` so Tauri runs them on its worker pool instead of the main
// thread, and the lock keeps them one at a time.
static CUSTOM_SOUND_LOCK: Mutex<()> = Mutex::new(());

fn lock_custom_sound() -> MutexGuard<'static, ()> {
    CUSTOM_SOUND_LOCK
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// Validates and stores the user's custom completion audio inside Velox's app data folder.
/// Never reads an arbitrary path; receives file bytes directly from the UI picker, as the raw
/// request body. The file name comes in the `x-velox-filename` header as an ASCII JSON string.
#[tauri::command(async)]
pub fn save_custom_completion_sound(request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the audio as raw bytes.".to_string());
    };
    let filename: String = request
        .headers()
        .get("x-velox-filename")
        .and_then(|value| serde_json::from_slice(value.as_bytes()).ok())
        .ok_or_else(|| "Missing audio file name.".to_string())?;
    let _guard = lock_custom_sound();
    save_custom_sound_to(&custom_sound_dir(), &filename, bytes)
}

/// Reads the stored custom completion audio from Velox's app data folder as raw bytes, empty
/// when there is none. Takes no path argument so arbitrary filesystem reads are impossible.
#[tauri::command(async)]
pub fn read_custom_completion_sound() -> Result<Response, String> {
    let _guard = lock_custom_sound();
    let bytes = read_custom_sound_from(&custom_sound_dir())?;
    Ok(Response::new(bytes.unwrap_or_default()))
}

/// Deletes any stored custom completion audio from Velox's app data folder.
#[tauri::command(async)]
pub fn delete_custom_completion_sound() -> Result<(), String> {
    let _guard = lock_custom_sound();
    delete_custom_sound_from(&custom_sound_dir())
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

    #[test]
    fn validate_custom_sound_accepts_allowed_extensions_and_strips_paths() {
        let (ext, name) = validate_custom_sound(r"C:\fakepath\My Chime.WAV", 1024).unwrap();
        assert_eq!(ext, "wav");
        assert_eq!(name, "My Chime.WAV");

        let (ext2, name2) =
            validate_custom_sound("/tmp/sub/alert.mp3", CUSTOM_SOUND_MAX_BYTES).unwrap();
        assert_eq!(ext2, "mp3");
        assert_eq!(name2, "alert.mp3");

        assert!(validate_custom_sound("note.ogg", 42).is_ok());
        assert!(validate_custom_sound("tone.m4a", 42).is_ok());
    }

    #[test]
    fn validate_custom_sound_shortens_a_long_name_without_losing_its_format() {
        let (ext, name) =
            validate_custom_sound(&format!("{}.mp3", "a".repeat(200)), 1024).unwrap();
        assert_eq!(ext, "mp3");
        assert_eq!(name.chars().count(), CUSTOM_SOUND_MAX_NAME_CHARS);
    }

    #[test]
    fn a_replaced_sound_that_could_not_be_deleted_does_not_come_back() {
        let dir = std::env::temp_dir().join(format!("velox-sound-test-{}", uuid::Uuid::new_v4()));
        save_custom_sound_to(&dir, "new.wav", b"new").unwrap();
        let old = dir.join("completion-sound.mp3");
        std::fs::write(&old, b"old").unwrap();
        let years_ago = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        let file = std::fs::File::options().write(true).open(&old).unwrap();
        file.set_modified(years_ago).unwrap();
        assert_eq!(read_custom_sound_from(&dir).unwrap().as_deref(), Some(&b"new"[..]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_custom_sound_rejects_bad_format_empty_and_oversize() {
        assert!(validate_custom_sound("malware.exe", 100).is_err());
        assert!(validate_custom_sound("noext", 100).is_err());
        assert!(validate_custom_sound("empty.wav", 0).is_err());
        assert!(validate_custom_sound("huge.mp3", CUSTOM_SOUND_MAX_BYTES + 1).is_err());
    }

    #[test]
    fn custom_sound_save_replace_read_and_delete_round_trip() {
        let dir = std::env::temp_dir().join(format!("velox-sound-test-{}", uuid::Uuid::new_v4()));
        assert_eq!(read_custom_sound_from(&dir).unwrap(), None);

        let name1 = save_custom_sound_to(&dir, "first.wav", b"RIFFfake").unwrap();
        assert_eq!(name1, "first.wav");
        assert_eq!(
            read_custom_sound_from(&dir).unwrap().as_deref(),
            Some(&b"RIFFfake"[..])
        );

        // Replacing with a different extension removes the previous file.
        let name2 = save_custom_sound_to(&dir, r"D:\audio\second.mp3", b"ID3fake").unwrap();
        assert_eq!(name2, "second.mp3");
        assert!(!dir.join("completion-sound.wav").exists());
        assert!(dir.join("completion-sound.mp3").exists());
        assert_eq!(
            read_custom_sound_from(&dir).unwrap().as_deref(),
            Some(&b"ID3fake"[..])
        );

        delete_custom_sound_from(&dir).unwrap();
        assert_eq!(read_custom_sound_from(&dir).unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
