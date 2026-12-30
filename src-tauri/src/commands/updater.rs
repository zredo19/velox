// == Lane V3 == Safe auto-updater commands (with graceful local/unsigned fallback)
// and `open_config_dir` (opens Velox's real config folder without shell injection).
use crate::domain::config::velox_config_dir;
use crate::domain::error::{VeloxError, VeloxResult};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

pub const DEFAULT_UPDATER_ENDPOINT: &str =
    "https://github.com/zredo19/velox/releases/latest/download/latest.json";
pub const EVT_UPDATER_PROGRESS: &str = "updater-progress";
pub const EVT_UPDATER_READY: &str = "updater-ready";
/// The background check found a newer published release: payload is its version.
pub const EVT_UPDATER_RELEASE: &str = "updater-release";
const RELEASES_PAGE: &str = "https://github.com/zredo19/velox/releases/latest";

/// Let startup and session restore settle before the first background check.
const AUTO_CHECK_INITIAL_DELAY: Duration = Duration::from_secs(20);
/// Short, so a release shows up almost at once: a check is about 14 KB.
const AUTO_CHECK_INTERVAL: Duration = Duration::from_secs(60);
/// The longest wait between checks while they keep failing (offline, or GitHub down).
const AUTO_CHECK_MAX_INTERVAL: Duration = Duration::from_secs(10 * 60);
/// The updater plugin sets no limits of its own, so a dead connection would wait forever.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// A download is given up when nothing arrives for this long. Slow ones may take all they need.
const DOWNLOAD_STALL_LIMIT: Duration = Duration::from_secs(60);

/// A verified package waiting to be installed. On Windows installing ends the process (and with
/// it every session), so it only happens when Velox is already exiting.
struct StagedUpdate {
    update: Update,
    bytes: Vec<u8>,
}

static STAGED: Mutex<Option<StagedUpdate>> = Mutex::new(None);
/// The newest release the background check found, for a window that loads after the event.
static AVAILABLE: Mutex<Option<String>> = Mutex::new(None);
static RESTART_AFTER_INSTALL: AtomicBool = AtomicBool::new(false);
/// One download at a time, wherever it is started from.
static DOWNLOAD_LOCK: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

fn staged_version() -> Option<String> {
    let staged = STAGED.lock().unwrap_or_else(|e| e.into_inner());
    staged.as_ref().map(|s| s.update.version.clone())
}

fn available_version() -> Option<String> {
    AVAILABLE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Remembers the newest release. True when it was not known yet, so it is announced once.
fn record_available(version: &str) -> bool {
    let mut available = AVAILABLE.lock().unwrap_or_else(|e| e.into_inner());
    if available.as_deref() == Some(version) {
        return false;
    }
    *available = Some(version.to_string());
    true
}

/// The server has nothing newer. If a withdrawn release comes back, it is announced again.
fn forget_available() {
    *AVAILABLE.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// Minimum delta in bytes between consecutive progress IPC events (64 KiB).
const PROGRESS_EMIT_STEP_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterStatus {
    pub configured: bool,
    pub current_version: String,
    pub endpoint: String,
    pub config_dir: String,
    /// Version already downloaded and waiting for Velox to close, if any.
    pub ready_version: Option<String>,
    /// Newer version found by the background check, if any.
    pub available_version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    /// "unconfigured" | "upToDate" | "available"
    pub status: String,
    pub current_version: String,
    pub version: Option<String>,
    pub date: Option<String>,
    pub body: Option<String>,
    pub endpoint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterProgressEvent {
    /// "downloading" | "finished"
    pub phase: String,
    pub downloaded: u64,
    pub total: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadUpdateResult {
    pub version: String,
    /// False when there was nothing newer to download.
    pub ready: bool,
}

/// Checks whether a minisign public key string looks populated and usable (not blank or placeholder).
pub fn has_valid_pubkey(pubkey: Option<&str>) -> bool {
    let Some(raw) = pubkey else {
        return false;
    };
    let trimmed = raw.trim();
    if trimmed.len() < 32 {
        return false;
    }
    let upper = trimmed.to_ascii_uppercase();
    if upper.contains("REPLACE") || upper.contains("YOUR_") || upper.contains("TODO") {
        return false;
    }
    !trimmed.chars().any(char::is_whitespace)
}

/// Extracts `(pubkey, endpoint)` from the `plugins.updater` JSON block in `tauri.conf.json`.
pub fn extract_updater_config(plugin_cfg: Option<&serde_json::Value>) -> (Option<String>, String) {
    let compile_time_key = option_env!("VELOX_UPDATER_PUBKEY")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let cfg_key = plugin_cfg
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let pubkey = cfg_key.or(compile_time_key);

    let endpoint = plugin_cfg
        .and_then(|v| v.get("endpoints"))
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_UPDATER_ENDPOINT)
        .to_string();

    (pubkey, endpoint)
}

/// Decides whether to emit a progress event so IPC stays smooth without flooding the UI.
pub fn should_emit_progress(downloaded: u64, last_emitted: u64, total: Option<u64>) -> bool {
    if last_emitted == 0 && downloaded > 0 {
        return true;
    }
    if let Some(t) = total {
        if downloaded >= t {
            return true;
        }
    }
    downloaded.saturating_sub(last_emitted) >= PROGRESS_EMIT_STEP_BYTES
}

/// Returns true if the bundled Tauri config (or compile-time env) carries a usable signing pubkey.
pub fn is_updater_configured(app: &AppHandle) -> bool {
    let plugin_cfg = app.config().plugins.0.get("updater");
    let (pubkey, _) = extract_updater_config(plugin_cfg);
    has_valid_pubkey(pubkey.as_deref())
}

fn resolved_updater_settings(app: &AppHandle) -> (Option<String>, String) {
    let plugin_cfg = app.config().plugins.0.get("updater");
    extract_updater_config(plugin_cfg)
}

#[tauri::command]
pub fn get_updater_status(app: AppHandle) -> UpdaterStatus {
    let (pubkey, endpoint) = resolved_updater_settings(&app);
    UpdaterStatus {
        configured: has_valid_pubkey(pubkey.as_deref()),
        current_version: app.package_info().version.to_string(),
        endpoint,
        config_dir: velox_config_dir().to_string_lossy().into_owned(),
        ready_version: staged_version(),
        available_version: available_version(),
    }
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> VeloxResult<UpdateCheckResult> {
    let current_version = app.package_info().version.to_string();
    let (pubkey, endpoint) = resolved_updater_settings(&app);

    if !has_valid_pubkey(pubkey.as_deref()) {
        return Ok(UpdateCheckResult {
            status: "unconfigured".to_string(),
            current_version,
            version: None,
            date: None,
            body: None,
            endpoint,
        });
    }

    let pubkey = pubkey.expect("validated above");
    let updater = app
        .updater_builder()
        .pubkey(pubkey)
        .build()
        .map_err(|e| VeloxError::Config(format!("Updater initialization failed: {e}")))?;

    let update = check_release(&updater)
        .await
        .map_err(|e| VeloxError::Config(format!("Update check failed: {e}")))?;

    match update {
        Some(u) => Ok(UpdateCheckResult {
            status: "available".to_string(),
            current_version,
            version: Some(u.version),
            date: u.date.map(|d| d.to_string()),
            body: u.body,
            endpoint,
        }),
        None => Ok(UpdateCheckResult {
            status: "upToDate".to_string(),
            current_version,
            version: None,
            date: None,
            body: None,
            endpoint,
        }),
    }
}

async fn check_release(updater: &Updater) -> Result<Option<Update>, String> {
    let update = match tokio::time::timeout(CHECK_TIMEOUT, updater.check()).await {
        Ok(result) => result.map_err(|e| e.to_string())?,
        Err(_) => return Err("the server did not answer in time".to_string()),
    };
    if update.is_none() {
        forget_available();
    }
    Ok(update)
}

/// Resolves once `received` has not grown for a whole `limit`.
async fn wait_for_stall(received: &AtomicU64, limit: Duration) {
    let mut last = received.load(Ordering::Relaxed);
    loop {
        tokio::time::sleep(limit).await;
        let now = received.load(Ordering::Relaxed);
        if now == last {
            return;
        }
        last = now;
    }
}

/// Downloads and verifies the newest release, leaving it staged for [`install_staged_on_exit`].
async fn stage_latest_update(app: &AppHandle) -> VeloxResult<DownloadUpdateResult> {
    let (pubkey, _) = resolved_updater_settings(app);
    let Some(pubkey) = pubkey.filter(|k| has_valid_pubkey(Some(k))) else {
        return Err(VeloxError::Config(
            "Automatic updates are not configured in this local build".to_string(),
        ));
    };

    let _guard = DOWNLOAD_LOCK.lock().await;
    let updater = app
        .updater_builder()
        .pubkey(pubkey)
        .build()
        .map_err(|e| VeloxError::Config(format!("Updater initialization failed: {e}")))?;

    let Some(update) = check_release(&updater)
        .await
        .map_err(|e| VeloxError::Config(format!("Update check failed: {e}")))?
    else {
        return Ok(DownloadUpdateResult {
            version: app.package_info().version.to_string(),
            ready: false,
        });
    };

    let version = update.version.clone();
    if staged_version().as_deref() == Some(version.as_str()) {
        return Ok(DownloadUpdateResult {
            version,
            ready: true,
        });
    }

    let received = Arc::new(AtomicU64::new(0));
    let downloaded_acc = received.clone();
    let last_emitted = AtomicU64::new(0);
    let progress_app = app.clone();
    let finish_app = app.clone();

    let download = update.download(
        move |chunk_len, content_len| {
            let prev = downloaded_acc.fetch_add(chunk_len as u64, Ordering::Relaxed);
            let total_now = prev.saturating_add(chunk_len as u64);
            let last = last_emitted.load(Ordering::Relaxed);
            if should_emit_progress(total_now, last, content_len) {
                last_emitted.store(total_now, Ordering::Relaxed);
                let _ = progress_app.emit(
                    EVT_UPDATER_PROGRESS,
                    UpdaterProgressEvent {
                        phase: "downloading".to_string(),
                        downloaded: total_now,
                        total: content_len,
                    },
                );
            }
        },
        move || {
            let _ = finish_app.emit(
                EVT_UPDATER_PROGRESS,
                UpdaterProgressEvent {
                    phase: "finished".to_string(),
                    downloaded: 0,
                    total: None,
                },
            );
        },
    );
    let bytes = tokio::select! {
        result = download => {
            result.map_err(|e| VeloxError::Config(format!("Update download failed: {e}")))?
        }
        _ = wait_for_stall(&received, DOWNLOAD_STALL_LIMIT) => {
            return Err(VeloxError::Config(
                "Update download failed: the connection stopped responding".to_string(),
            ));
        }
    };

    *STAGED.lock().unwrap_or_else(|e| e.into_inner()) = Some(StagedUpdate { update, bytes });
    let _ = app.emit(EVT_UPDATER_READY, version.clone());
    Ok(DownloadUpdateResult {
        version,
        ready: true,
    })
}

#[tauri::command]
pub async fn download_update(app: AppHandle) -> VeloxResult<DownloadUpdateResult> {
    stage_latest_update(&app).await
}

/// The wait before the next background check: doubles with each failure in a row, up to a limit.
fn next_check_delay(failures: u32) -> Duration {
    AUTO_CHECK_INTERVAL
        .saturating_mul(2u32.saturating_pow(failures))
        .min(AUTO_CHECK_MAX_INTERVAL)
}

/// Looks for a newer release shortly after launch and then periodically, and tells the window about
/// it. Nothing is downloaded until the user asks. Copies built from source have no signing key and
/// cannot update themselves: for them the button opens the download page.
pub fn spawn_release_notice(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(AUTO_CHECK_INITIAL_DELAY).await;
        let mut failures = 0u32;
        loop {
            match newest_release(&app).await {
                Ok(found) => {
                    failures = 0;
                    if let Some(version) = found.filter(|v| record_available(v)) {
                        let _ = app.emit(EVT_UPDATER_RELEASE, version);
                    }
                }
                // Being offline or GitHub failing is routine: just try again later.
                Err(err) => {
                    failures = failures.saturating_add(1);
                    tracing::warn!(error = %err, failures, "release check failed");
                }
            }
            tokio::time::sleep(next_check_delay(failures)).await;
        }
    });
}

async fn newest_release(app: &AppHandle) -> Result<Option<String>, String> {
    let updater = app.updater_builder().build().map_err(|e| e.to_string())?;
    let update = check_release(&updater).await?;
    Ok(update.map(|u| u.version))
}

/// Opens the fixed page with the newest installer in the default browser.
#[tauri::command]
pub fn open_releases_page() -> VeloxResult<()> {
    #[cfg(target_os = "windows")]
    let opener = "explorer.exe";
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let opener = "xdg-open";
    std::process::Command::new(opener)
        .arg(RELEASES_PAGE)
        .spawn()
        .map_err(VeloxError::Io)?;
    Ok(())
}

/// Closes Velox through the normal shutdown path, installs the staged update and reopens it.
#[tauri::command]
pub fn restart_for_update(app: AppHandle) {
    if staged_version().is_some() {
        RESTART_AFTER_INSTALL.store(true, Ordering::SeqCst);
        app.exit(0);
    } else {
        app.restart();
    }
}

/// Runs the staged installer, if any. Call last during exit, once sessions are saved and shut
/// down: on success it never returns on Windows.
pub fn install_staged_on_exit() {
    let staged = STAGED.lock().unwrap_or_else(|e| e.into_inner()).take();
    let Some(StagedUpdate { update, bytes }) = staged else {
        return;
    };
    let restart = RESTART_AFTER_INSTALL.load(Ordering::SeqCst);
    if let Err(err) = update.restart_after_install(restart).install(bytes) {
        tracing::error!(error = %err, "failed to install staged update");
    }
}
/// Opens Velox's real configuration folder in the OS file manager without invoking a shell.
#[tauri::command]
pub fn open_config_dir() -> VeloxResult<String> {
    let dir = velox_config_dir();
    std::fs::create_dir_all(&dir)?;

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn()
            .map_err(VeloxError::Io)?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(VeloxError::Io)?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(VeloxError::Io)?;
    }

    Ok(dir.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_release_is_announced_once_until_a_newer_one_appears() {
        assert!(record_available("0.4.1"));
        assert!(!record_available("0.4.1"));
        assert!(record_available("0.4.2"));
        assert_eq!(available_version().as_deref(), Some("0.4.2"));
        forget_available();
        assert_eq!(available_version(), None);
        assert!(record_available("0.4.2"));
    }

    #[test]
    fn failed_checks_wait_longer_each_time_up_to_a_limit() {
        let minutes = |failures| next_check_delay(failures).as_secs() / 60;
        assert_eq!([0, 1, 2, 3, 4].map(minutes), [1, 2, 4, 8, 10]);
        assert_eq!(next_check_delay(u32::MAX), AUTO_CHECK_MAX_INTERVAL);
    }

    #[tokio::test]
    async fn a_download_stalls_only_when_nothing_arrives() {
        let received = AtomicU64::new(0);
        let limit = Duration::from_millis(200);
        let feed = async {
            for _ in 0..20 {
                tokio::time::sleep(Duration::from_millis(40)).await;
                received.fetch_add(1, Ordering::Relaxed);
            }
        };
        tokio::select! {
            _ = wait_for_stall(&received, limit) => panic!("gave up while data was arriving"),
            _ = feed => {}
        }
        tokio::time::timeout(Duration::from_secs(5), wait_for_stall(&received, limit))
            .await
            .expect("a silent download is given up");
    }

    #[test]
    fn pubkey_validation_rejects_empty_and_placeholders() {
        assert!(!has_valid_pubkey(None));
        assert!(!has_valid_pubkey(Some("")));
        assert!(!has_valid_pubkey(Some("   ")));
        assert!(!has_valid_pubkey(Some("REPLACE_WITH_MINISIGN_PUBKEY_BASE64_STRING")));
        assert!(!has_valid_pubkey(Some("short")));
        assert!(!has_valid_pubkey(Some(
            "dW50cnVzdGVkIGNvbW1lbnQ= with spaces in the middle"
        )));
    }

    #[test]
    fn pubkey_validation_accepts_base64_key() {
        let sample = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDEyMzQ1Njc4OTA=";
        assert!(has_valid_pubkey(Some(sample)));
    }

    #[test]
    fn extract_config_falls_back_to_default_endpoint() {
        let (key, ep) = extract_updater_config(None);
        assert!(key.is_none());
        assert_eq!(ep, DEFAULT_UPDATER_ENDPOINT);

        let cfg = json!({
            "endpoints": ["https://example.com/latest.json"],
            "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDEyMzQ1Njc4OTA="
        });
        let (key2, ep2) = extract_updater_config(Some(&cfg));
        assert!(has_valid_pubkey(key2.as_deref()));
        assert_eq!(ep2, "https://example.com/latest.json");
    }

    #[test]
    fn progress_throttle_emits_start_step_and_finish() {
        assert!(should_emit_progress(1024, 0, Some(200_000)));
        assert!(!should_emit_progress(10_000, 1024, Some(200_000)));
        assert!(should_emit_progress(1024 + PROGRESS_EMIT_STEP_BYTES, 1024, Some(200_000)));
        assert!(should_emit_progress(200_000, 199_000, Some(200_000)));
    }
}
