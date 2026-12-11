//! Optional HTTPS through Tailscale Serve (phase 2).
//!
//! In this mode the mobile server listens on 127.0.0.1 only and Velox runs
//! `tailscale serve --bg --https=<httpsPort> http://127.0.0.1:<port>`, so the phone opens
//! `https://<machine>.<tailnet>.ts.net[:httpsPort]/mobile` (a real certificate: installable PWA,
//! notifications). Serve stays tailnet-only (it is not Funnel). Turning the mode off runs
//! `tailscale serve --https=<httpsPort> off`, which removes only that entry.
//!
//! Docs: https://tailscale.com/kb/1242/tailscale-serve (requires HTTPS certificates enabled in
//! the tailnet; forwarding a port does not need admin rights).

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const CMD_TIMEOUT: Duration = Duration::from_secs(20);
#[cfg(windows)]
const TAILSCALE_FALLBACK_PATH: &str = r"C:\Program Files\Tailscale\tailscale.exe";

/// Runs the `tailscale` CLI (a trait so tests never touch the real one).
pub trait TailscaleCli: Send + Sync {
    /// Returns stdout on success, or an error with stdout+stderr.
    fn run(&self, args: &[String]) -> Result<String, String>;
}

pub fn serve_on_args(https_port: u16, local_port: u16) -> Vec<String> {
    vec![
        "serve".into(),
        "--bg".into(),
        format!("--https={https_port}"),
        format!("http://127.0.0.1:{local_port}"),
    ]
}

pub fn serve_off_args(https_port: u16) -> Vec<String> {
    vec!["serve".into(), format!("--https={https_port}"), "off".into()]
}

pub fn status_args() -> Vec<String> {
    vec!["status".into(), "--json".into()]
}

/// `Self.DNSName` of `tailscale status --json`, without the trailing dot.
pub fn parse_dns_name(status_json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(status_json).ok()?;
    let name = v.get("Self")?.get("DNSName")?.as_str()?.trim().trim_end_matches('.');
    (!name.is_empty() && name.contains('.')).then(|| name.to_ascii_lowercase())
}

/// `https://host` (443) or `https://host:port`.
pub fn https_base(dns_name: &str, https_port: u16) -> String {
    if https_port == 443 {
        format!("https://{dns_name}")
    } else {
        format!("https://{dns_name}:{https_port}")
    }
}

/// Turns a CLI failure into a message for the settings section.
pub fn explain_failure(output: &str) -> String {
    let lower = output.to_ascii_lowercase();
    if let Some(url) = output
        .split_whitespace()
        .find(|w| w.starts_with("https://login.tailscale.com"))
    {
        return format!("Enable HTTPS certificates for your tailnet first: {url}");
    }
    if lower.contains("https") && lower.contains("not enabled") {
        return "Enable HTTPS certificates for your tailnet in the Tailscale admin console"
            .to_string();
    }
    let trimmed = output.trim();
    if trimmed.is_empty() {
        "tailscale serve failed".to_string()
    } else {
        format!("tailscale serve failed: {}", trimmed.chars().take(300).collect::<String>())
    }
}

/// Enables Serve and returns the public base URL (`https://machine.tailnet.ts.net[:port]`).
pub fn enable(cli: &dyn TailscaleCli, https_port: u16, local_port: u16) -> Result<String, String> {
    let status = cli.run(&status_args())?;
    let dns = parse_dns_name(&status).ok_or_else(|| {
        "Could not read this machine's Tailscale DNS name (is MagicDNS on?)".to_string()
    })?;
    cli.run(&serve_on_args(https_port, local_port))
        .map_err(|e| explain_failure(&e))?;
    Ok(https_base(&dns, https_port))
}

pub fn disable(cli: &dyn TailscaleCli, https_port: u16) -> Result<(), String> {
    cli.run(&serve_off_args(https_port)).map(|_| ())
}

/// The real `tailscale` executable (PATH, then the default Windows install path).
pub struct SystemTailscale;

fn run_program(program: &str, args: &[String]) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Cannot run {program}: {e}"))?;
    // Read pipes on threads so a chatty CLI never blocks on a full pipe.
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let out_t = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(o) = stdout.as_mut() {
            let _ = o.read_to_string(&mut s);
        }
        s
    });
    let err_t = std::thread::spawn(move || {
        let mut s = String::new();
        if let Some(e) = stderr.as_mut() {
            let _ = e.read_to_string(&mut s);
        }
        s
    });
    let deadline = Instant::now() + CMD_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                let out = out_t.join().unwrap_or_default();
                let err = err_t.join().unwrap_or_default();
                // e.g. waiting for the user to enable HTTPS in the browser.
                return Err(format!("timed out. {out} {err}"));
            }
        }
    };
    let out = out_t.join().unwrap_or_default();
    let err = err_t.join().unwrap_or_default();
    if status.success() {
        Ok(out)
    } else {
        Err(format!("{out}\n{err}"))
    }
}

impl TailscaleCli for SystemTailscale {
    fn run(&self, args: &[String]) -> Result<String, String> {
        match run_program("tailscale", args) {
            Err(e) if e.starts_with("Cannot run") => {
                #[cfg(windows)]
                if std::path::Path::new(TAILSCALE_FALLBACK_PATH).is_file() {
                    return run_program(TAILSCALE_FALLBACK_PATH, args);
                }
                Err(e)
            }
            other => other,
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct FakeCli {
        pub calls: Mutex<Vec<Vec<String>>>,
        pub serve_result: Option<Result<String, String>>,
    }

    impl TailscaleCli for FakeCli {
        fn run(&self, args: &[String]) -> Result<String, String> {
            self.calls.lock().unwrap().push(args.to_vec());
            if args[0] == "status" {
                return Ok(r#"{"Self":{"DNSName":"pc-dip.tail1234.ts.net.","TailscaleIPs":["100.64.0.1"]}}"#.into());
            }
            self.serve_result.clone().unwrap_or(Ok(String::new()))
        }
    }

    #[test]
    fn builds_exact_serve_commands() {
        assert_eq!(
            serve_on_args(8443, 43140),
            ["serve", "--bg", "--https=8443", "http://127.0.0.1:43140"]
        );
        assert_eq!(serve_off_args(8443), ["serve", "--https=8443", "off"]);
    }

    #[test]
    fn parses_dns_name_and_builds_https_url() {
        assert_eq!(
            parse_dns_name(r#"{"Self":{"DNSName":"PC-Dip.tail1234.ts.net."}}"#).as_deref(),
            Some("pc-dip.tail1234.ts.net")
        );
        assert_eq!(parse_dns_name(r#"{"Self":{"DNSName":""}}"#), None);
        assert_eq!(parse_dns_name("not json"), None);
        assert_eq!(https_base("a.b.ts.net", 443), "https://a.b.ts.net");
        assert_eq!(https_base("a.b.ts.net", 8443), "https://a.b.ts.net:8443");
    }

    #[test]
    fn enable_reads_status_then_serves() {
        let cli = FakeCli::default();
        assert_eq!(
            enable(&cli, 8443, 43140).unwrap(),
            "https://pc-dip.tail1234.ts.net:8443"
        );
        let calls = cli.calls.lock().unwrap();
        assert_eq!(calls[0], status_args());
        assert_eq!(calls[1], serve_on_args(8443, 43140));
    }

    #[test]
    fn enable_explains_https_not_enabled() {
        let cli = FakeCli {
            serve_result: Some(Err(
                "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n https://login.tailscale.com/f/serve?node=abc".into(),
            )),
            ..Default::default()
        };
        let err = enable(&cli, 443, 43140).unwrap_err();
        assert!(err.contains("https://login.tailscale.com/f/serve?node=abc"), "{err}");
    }
}
