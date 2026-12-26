//! Safe, non-interactive `git` and `gh` subprocess execution with timeout and `CREATE_NO_WINDOW`.

use crate::domain::error::{VeloxError, VeloxResult};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Default timeout for quick read-only git commands.
pub const DEFAULT_GIT_TIMEOUT: Duration = Duration::from_secs(15);
/// Longer timeout for worktree creation, merge, push, and PR creation.
pub const LONG_GIT_TIMEOUT: Duration = Duration::from_secs(45);
/// Cap captured stdout/stderr per invocation (4 MiB) so massive binary/generated diffs cannot OOM.
const MAX_CAPTURE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct CommandOutput {
    pub status_code: Option<i32>,
    pub success: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub stdout_truncated: bool,
}

impl CommandOutput {
    pub fn stdout_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn stderr_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }

    /// Best human-readable error message from a failed command.
    pub fn error_text(&self) -> String {
        let stderr = self.stderr_lossy();
        let trimmed_err = stderr.trim();
        if !trimmed_err.is_empty() {
            return trimmed_err.to_string();
        }
        let stdout = self.stdout_lossy();
        let trimmed_out = stdout.trim();
        if !trimmed_out.is_empty() {
            return trimmed_out.to_string();
        }
        match self.status_code {
            Some(code) => format!("Command exited with status {code}"),
            None => "Command terminated unexpectedly".to_string(),
        }
    }
}

fn read_bounded<R: Read>(mut reader: R, limit: usize) -> (Vec<u8>, bool) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() < limit {
                    let take = (limit - buf.len()).min(n);
                    buf.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (buf, truncated)
}

/// Which end of stdout survives when a command prints more than the limit.
#[derive(Clone, Copy)]
enum Capture {
    Head,
    Tail(usize),
}

fn read_tail<R: Read>(mut reader: R, keep: usize) -> (Vec<u8>, bool) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                // Trim in batches so the shift is amortized.
                if buf.len() > keep.saturating_mul(2) {
                    buf.drain(..buf.len() - keep);
                    truncated = true;
                }
            }
        }
    }
    if buf.len() > keep {
        buf.drain(..buf.len() - keep);
        truncated = true;
    }
    (buf, truncated)
}

fn run_command_with_timeout(
    cmd: Command,
    timeout: Duration,
    program_label: &str,
) -> VeloxResult<CommandOutput> {
    run_command_capturing(cmd, timeout, program_label, Capture::Head)
}

fn run_command_capturing(
    mut cmd: Command,
    timeout: Duration,
    program_label: &str,
    capture: Capture,
) -> VeloxResult<CommandOutput> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            VeloxError::Git(format!("{program_label} was not found in PATH"))
        } else {
            VeloxError::Git(format!("Failed to start {program_label}: {err}"))
        }
    })?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let out_handle = std::thread::spawn(move || {
        stdout_pipe
            .map(|r| match capture {
                Capture::Head => read_bounded(r, MAX_CAPTURE_BYTES),
                Capture::Tail(keep) => read_tail(r, keep),
            })
            .unwrap_or_else(|| (Vec::new(), false))
    });
    let err_handle = std::thread::spawn(move || {
        stderr_pipe
            .map(|r| read_bounded(r, MAX_CAPTURE_BYTES))
            .unwrap_or_else(|| (Vec::new(), false))
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err(VeloxError::Git(format!(
                        "{program_label} timed out after {}s",
                        timeout.as_secs()
                    )));
                }
                std::thread::sleep(Duration::from_millis(12));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = out_handle.join();
                let _ = err_handle.join();
                return Err(VeloxError::Git(format!(
                    "Failed waiting for {program_label}: {err}"
                )));
            }
        }
    };

    let (stdout, stdout_truncated) = out_handle.join().unwrap_or_else(|_| (Vec::new(), false));
    let (stderr, _) = err_handle.join().unwrap_or_else(|_| (Vec::new(), false));

    Ok(CommandOutput {
        status_code: status.code(),
        success: status.success(),
        stdout,
        stderr,
        stdout_truncated,
    })
}

/// Runs `git -C <dir> <args...>` with `CREATE_NO_WINDOW`, non-interactive env, and timeout.
/// When `read_only` is true, sets `GIT_OPTIONAL_LOCKS=0` so read commands never contend with
/// an agent's own git writes.
pub fn run_git<I, S>(
    dir: &Path,
    args: I,
    read_only: bool,
    timeout: Duration,
) -> VeloxResult<CommandOutput>
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir);
    cmd.args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.env("GCM_INTERACTIVE", "never");
    if read_only {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    run_command_with_timeout(cmd, timeout, "git")
}

/// Runs `gh <args...>` inside `dir` with `CREATE_NO_WINDOW` and timeout.
pub fn run_gh<I, S>(dir: &Path, args: I, timeout: Duration) -> VeloxResult<CommandOutput>
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    let mut cmd = Command::new("gh");
    cmd.current_dir(dir);
    cmd.args(args);
    cmd.env("GH_PROMPT_DISABLED", "1");
    run_command_with_timeout(cmd, timeout, "gh")
}

/// Like [`run_gh`], but keeps the LAST `keep` bytes of stdout: a CI log ends with the error.
pub fn run_gh_tail<I, S>(
    dir: &Path,
    args: I,
    timeout: Duration,
    keep: usize,
) -> VeloxResult<CommandOutput>
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    let mut cmd = Command::new("gh");
    cmd.current_dir(dir);
    cmd.args(args);
    cmd.env("GH_PROMPT_DISABLED", "1");
    run_command_capturing(cmd, timeout, "gh", Capture::Tail(keep))
}

/// Normalizes git's forward-slash Windows paths (e.g. `C:/Users/foo`) to native OS separators.
pub fn normalize_os_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    #[cfg(windows)]
    {
        let mut s = trimmed.replace('/', "\\");
        // Strip extended-length prefix if canonicalize/git ever emitted one.
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            s = rest.to_string();
        }
        s
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_tail_keeps_the_end_of_a_long_stream() {
        let data: Vec<u8> = (0..100_000u32).map(|i| (i % 251) as u8).collect();
        let (tail, truncated) = read_tail(&data[..], 1000);
        assert!(truncated);
        assert_eq!(tail, data[data.len() - 1000..]);
        assert_eq!(read_tail(&data[..10], 1000), (data[..10].to_vec(), false));
    }
}
