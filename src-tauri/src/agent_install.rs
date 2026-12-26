//! Installing agent CLIs from Velox with the vendor's own installer.
//!
//! Velox never ships, mirrors or modifies an agent binary: it opens a visible PowerShell tab that
//! runs the command each vendor publishes, which downloads from the vendor at that moment. The
//! command table is fixed here and picked by [`AgentKind`]; no command text crosses the IPC
//! boundary. Signing in happens later, inside the vendor's own CLI.

use crate::domain::agent::{find_executable, ps_single_quote, AgentKind};
use crate::domain::error::{VeloxError, VeloxResult};
use serde::Serialize;
use std::sync::Mutex;
use std::time::Duration;

/// Program that runs the published command line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallerRunner {
    /// Windows PowerShell, which the `irm ... | iex` one-liners are published for.
    PowerShell,
    /// `cmd.exe`, so `npm` resolves to `npm.cmd`: the `npm.ps1` shim fails under the default
    /// script execution policy.
    Npm,
}

/// One vendor-published way to install an agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentInstaller {
    pub kind: AgentKind,
    pub vendor: &'static str,
    /// The command the vendor publishes; also exactly what the confirmation shows.
    pub command: &'static str,
    /// Vendor page about installing the agent.
    pub docs_url: &'static str,
    pub runner: InstallerRunner,
}

/// Commands checked against each vendor's documentation on 2026-12-26.
pub const AGENT_INSTALLERS: [AgentInstaller; 4] = [
    AgentInstaller {
        kind: AgentKind::Claude,
        vendor: "Anthropic",
        command: "irm https://claude.ai/install.ps1 | iex",
        docs_url: "https://code.claude.com/docs/en/setup",
        runner: InstallerRunner::PowerShell,
    },
    AgentInstaller {
        kind: AgentKind::Agy,
        vendor: "Google",
        command: "irm https://antigravity.google/cli/install.ps1 | iex",
        docs_url: "https://antigravity.google/docs/getting-started",
        runner: InstallerRunner::PowerShell,
    },
    AgentInstaller {
        kind: AgentKind::Codex,
        vendor: "OpenAI",
        command: "irm https://chatgpt.com/codex/install.ps1 | iex",
        docs_url: "https://github.com/openai/codex",
        runner: InstallerRunner::PowerShell,
    },
    AgentInstaller {
        kind: AgentKind::OpenCode,
        vendor: "OpenCode",
        command: "npm install -g @opencode/cli",
        docs_url: "https://opencode.ai/docs/",
        runner: InstallerRunner::Npm,
    },
];

/// The installer of `kind`, or an error for kinds Velox does not install (PowerShell itself).
pub fn installer_for(kind: AgentKind) -> VeloxResult<&'static AgentInstaller> {
    AGENT_INSTALLERS
        .iter()
        .find(|i| i.kind == kind)
        .ok_or_else(|| {
            VeloxError::InvalidInput(format!("{} has no installer", kind.display_name()))
        })
}

/// What the confirmation dialog shows about an installer.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstallerInfo {
    pub kind: AgentKind,
    pub vendor: &'static str,
    pub command: &'static str,
    pub docs_url: &'static str,
    /// The command needs Node.js (npm) and this PC does not have it.
    pub missing_node: bool,
}

pub fn installer_infos() -> Vec<AgentInstallerInfo> {
    AGENT_INSTALLERS
        .iter()
        .map(|i| AgentInstallerInfo {
            kind: i.kind,
            vendor: i.vendor,
            command: i.command,
            docs_url: i.docs_url,
            missing_node: is_missing_node(i),
        })
        .collect()
}

/// Whether `installer` runs through npm and npm is not on PATH.
pub fn is_missing_node(installer: &AgentInstaller) -> bool {
    installer.runner == InstallerRunner::Npm
        && find_executable(&["npm.cmd", "npm.exe"], &[]).is_none()
}

/// PowerShell script of the visible install tab: echoes the command, runs it in a child process
/// (vendor scripts call `exit`, which would close the tab and hide their errors), then signals
/// `signal_name` even if the user pressed Ctrl+C. The tab stays open as a normal shell.
pub fn install_script(installer: &AgentInstaller, signal_name: &str) -> String {
    build_script(installer.runner, installer.command, signal_name)
}

fn build_script(runner: InstallerRunner, command: &str, signal_name: &str) -> String {
    let command = ps_single_quote(command);
    let signal = ps_single_quote(signal_name);
    let run = match runner {
        InstallerRunner::PowerShell => format!(
            r#"& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command {command}"#
        ),
        InstallerRunner::Npm => format!(r#"& "$env:SystemRoot\System32\cmd.exe" /d /c {command}"#),
    };
    [
        format!("Write-Host ('> ' + {command}) -ForegroundColor Cyan"),
        format!("try {{ {run} }} finally {{"),
        format!(
            "try {{ $veloxDone = [Threading.EventWaitHandle]::OpenExisting({signal}); \
             [void]$veloxDone.Set(); $veloxDone.Dispose() }} catch {{ }}"
        ),
        "Remove-Variable veloxDone -ErrorAction SilentlyContinue }".to_string(),
    ]
    .join("\n")
}

/// Agents being installed right now, so a second click cannot start the same installer twice.
static RUNNING: Mutex<Vec<AgentKind>> = Mutex::new(Vec::new());

/// Marks an agent as being installed until dropped.
#[derive(Debug)]
pub struct InstallSlot(AgentKind);

impl InstallSlot {
    pub fn acquire(kind: AgentKind) -> VeloxResult<Self> {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if running.contains(&kind) {
            return Err(VeloxError::InvalidInput(format!(
                "{} is already being installed",
                kind.display_name()
            )));
        }
        running.push(kind);
        Ok(Self(kind))
    }
}

impl Drop for InstallSlot {
    fn drop(&mut self) {
        RUNNING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|k| *k != self.0);
    }
}

/// Named Windows event the install tab sets when the installer ends.
pub struct InstallSignal {
    name: String,
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

// SAFETY: a kernel event handle may be used and closed from any thread.
#[cfg(windows)]
unsafe impl Send for InstallSignal {}

impl InstallSignal {
    pub fn create() -> VeloxResult<Self> {
        let name = format!("Local\\velox-agent-install-{}", uuid::Uuid::new_v4());
        #[cfg(windows)]
        {
            let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
            // SAFETY: `wide` is a NUL-terminated UTF-16 string that outlives the call; null
            // security attributes mean the default descriptor of this user.
            let handle = unsafe {
                windows_sys::Win32::System::Threading::CreateEventW(
                    std::ptr::null(),
                    1,
                    0,
                    wide.as_ptr(),
                )
            };
            if handle.is_null() {
                return Err(std::io::Error::last_os_error().into());
            }
            Ok(Self { name, handle })
        }
        #[cfg(not(windows))]
        Ok(Self { name })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// Blocks up to `timeout`; `true` once the installer has ended.
    pub fn wait(&self, timeout: Duration) -> bool {
        #[cfg(windows)]
        {
            let ms = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX - 1);
            // SAFETY: `handle` is a valid event handle owned by `self`.
            let res = unsafe {
                windows_sys::Win32::System::Threading::WaitForSingleObject(self.handle, ms)
            };
            res == windows_sys::Win32::Foundation::WAIT_OBJECT_0
        }
        #[cfg(not(windows))]
        {
            std::thread::sleep(timeout);
            false
        }
    }
}

#[cfg(windows)]
impl Drop for InstallSignal {
    fn drop(&mut self) {
        // SAFETY: `handle` was created by `create` and is closed exactly once.
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.handle) };
    }
}

fn normalized_dir(dir: &str) -> String {
    dir.trim().trim_end_matches(['\\', '/']).to_ascii_lowercase()
}

/// Appends to `current` the directories of `registry` it lacks; `None` when nothing is new.
/// Existing entries keep their order and precedence.
pub fn merge_path_entries(current: &str, registry: &[String]) -> Option<String> {
    let mut known: Vec<String> = current.split(';').map(normalized_dir).collect();
    let mut merged = current.trim_end_matches(';').to_string();
    let mut changed = false;
    for dir in registry.iter().flat_map(|value| value.split(';')) {
        let key = normalized_dir(dir);
        if key.is_empty() || known.contains(&key) {
            continue;
        }
        if !merged.is_empty() {
            merged.push(';');
        }
        merged.push_str(dir.trim());
        known.push(key);
        changed = true;
    }
    changed.then_some(merged)
}

/// Expands `%NAME%` references with `lookup`; unknown names stay as written.
pub fn expand_env_refs(value: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        let after = &rest[start + 1..];
        let Some(len) = after.find('%') else { break };
        match lookup(&after[..len]).filter(|_| len > 0) {
            Some(resolved) => {
                out.push_str(&rest[..start]);
                out.push_str(&resolved);
                rest = &after[len + 1..];
            }
            None => {
                out.push_str(&rest[..=start]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Picks up PATH entries that installers added to the registry after Velox started, so agent
/// detection and new tabs see them without a restart.
#[cfg(windows)]
pub fn refresh_process_path() {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let read = |root: &windows_registry::Key, path: &str| {
        root.open(path).and_then(|k| k.get_string("Path")).ok()
    };
    let registry: Vec<String> = [
        read(
            windows_registry::LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        ),
        read(windows_registry::CURRENT_USER, "Environment"),
    ]
    .into_iter()
    .flatten()
    .map(|value| {
        expand_env_refs(&value, |name| {
            // Text between two unrelated `%` signs is not a variable name.
            (!name.contains(['=', '\0', ';']))
                .then(|| std::env::var(name).ok())
                .flatten()
        })
    })
    .collect();

    // A PATH that is not valid Unicode is left alone rather than rewritten lossily.
    if let Ok(current) = std::env::var("PATH") {
        if let Some(merged) = merge_path_entries(&current, &registry) {
            std::env::set_var("PATH", merged);
        }
    }
}

#[cfg(not(windows))]
pub fn refresh_process_path() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_has_one_official_command_per_agent_and_none_for_the_shell() {
        for kind in [
            AgentKind::Claude,
            AgentKind::Agy,
            AgentKind::Codex,
            AgentKind::OpenCode,
        ] {
            assert_eq!(AGENT_INSTALLERS.iter().filter(|i| i.kind == kind).count(), 1);
            let installer = installer_for(kind).unwrap();
            assert!(installer.docs_url.starts_with("https://"));
            match installer.runner {
                InstallerRunner::PowerShell => {
                    assert!(installer.command.starts_with("irm https://"));
                    assert!(installer.command.ends_with("/install.ps1 | iex"));
                }
                InstallerRunner::Npm => {
                    assert!(installer.command.starts_with("npm install -g "));
                }
            }
        }
        assert!(installer_for(AgentKind::Shell).is_err());
    }

    #[test]
    fn commands_come_from_the_vendor_domains() {
        let command = |kind| installer_for(kind).unwrap().command;
        assert!(command(AgentKind::Claude).contains("https://claude.ai/"));
        assert!(command(AgentKind::Codex).contains("https://chatgpt.com/codex/"));
        assert!(command(AgentKind::Agy).contains("https://antigravity.google/cli/"));
        assert!(command(AgentKind::OpenCode).ends_with(" @opencode/cli"));
    }

    #[test]
    fn script_shows_and_runs_the_exact_command_without_elevation_or_hidden_windows() {
        for installer in &AGENT_INSTALLERS {
            let script = install_script(installer, "Local\\velox-test");
            assert_eq!(script.matches(installer.command).count(), 2, "{script}");
            assert!(script.contains("OpenExisting('Local\\velox-test')"));
            let lower = script.to_ascii_lowercase();
            for banned in ["runas", "hidden", "executionpolicy", "bypass", "start-process"] {
                assert!(!lower.contains(banned), "{banned} in {script}");
            }
        }
    }

    #[test]
    fn info_serializes_for_the_ui_and_only_npm_installers_can_miss_node() {
        for info in installer_infos() {
            if info.kind != AgentKind::OpenCode {
                assert!(!info.missing_node);
            }
            let json = serde_json::to_value(&info).unwrap();
            assert!(json.get("docsUrl").is_some() && json.get("missingNode").is_some());
        }
    }

    #[test]
    fn a_kind_can_only_be_installed_once_at_a_time() {
        let slot = InstallSlot::acquire(AgentKind::Codex).unwrap();
        assert!(InstallSlot::acquire(AgentKind::Codex).is_err());
        let other = InstallSlot::acquire(AgentKind::OpenCode).unwrap();
        drop(slot);
        assert!(InstallSlot::acquire(AgentKind::Codex).is_ok());
        drop(other);
    }

    #[test]
    fn merge_path_appends_only_new_entries() {
        let registry = vec![
            r"C:\Windows;c:\tools\".to_string(),
            r"C:\Users\u\.local\bin;;C:\Windows\".to_string(),
        ];
        assert_eq!(
            merge_path_entries(r"C:\Tools;C:\Windows", &registry).as_deref(),
            Some(r"C:\Tools;C:\Windows;C:\Users\u\.local\bin")
        );
        assert_eq!(
            merge_path_entries(r"C:\Tools\;C:\WINDOWS;C:\Users\u\.local\bin", &registry),
            None
        );
        assert_eq!(
            merge_path_entries("", &["C:\\a".into()]).as_deref(),
            Some("C:\\a")
        );
    }

    #[test]
    fn expands_known_variables_and_keeps_the_rest() {
        let lookup = |name: &str| (name == "USERPROFILE").then(|| r"C:\Users\ñu".to_string());
        assert_eq!(
            expand_env_refs(r"%USERPROFILE%\bin;C:\x", lookup),
            r"C:\Users\ñu\bin;C:\x"
        );
        assert_eq!(
            expand_env_refs(r"%NOPE%\bin;%USERPROFILE%", lookup),
            r"%NOPE%\bin;C:\Users\ñu"
        );
        assert_eq!(expand_env_refs("100%", lookup), "100%");
        assert_eq!(expand_env_refs("%%", lookup), "%%");
    }

    /// Runs the real wrapper around a harmless command; no installer is involved.
    #[cfg(windows)]
    #[test]
    fn wrapper_runs_the_command_and_signals_the_end_even_when_it_exits_with_an_error() {
        use crate::domain::agent::encode_powershell_command;
        for (runner, command) in [
            (
                InstallerRunner::PowerShell,
                "'velox-' + 'ran' | Write-Output; exit 3",
            ),
            (InstallerRunner::Npm, "echo velox-ran& exit 3"),
        ] {
            let signal = InstallSignal::create().unwrap();
            assert!(!signal.wait(Duration::ZERO));
            let script = build_script(runner, command, signal.name());
            let out = std::process::Command::new("powershell.exe")
                .args(["-NoLogo", "-NoProfile", "-EncodedCommand"])
                .arg(encode_powershell_command(&format!("{script}\n'still-open'")))
                .output()
                .unwrap();
            let text = String::from_utf8_lossy(&out.stdout);
            assert!(text.contains("velox-ran"), "{text}");
            assert!(text.contains("still-open"), "{text}");
            assert!(signal.wait(Duration::ZERO), "{runner:?} did not signal");
        }
    }
}
