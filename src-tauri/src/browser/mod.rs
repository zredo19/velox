//! In-app browser: one page beside the terminal, to point at an element and send it to the agent.
//!
//! The page is untrusted, so it must never reach Velox's IPC. That is why it is a plain `wry`
//! child webview and not a Tauri one: Tauri injects its IPC script and key, and serves
//! `tauri.localhost` / `ipc.localhost`, in every webview it creates, leaving only the
//! capability files between a page and Velox's commands. This webview is unknown to Tauri: no
//! injected script, no custom protocol, no message handler (web messages are switched off), and
//! its own data directory, so not even the browser process is shared.
//!
//! The only thing that comes back from the page is the element picker's return value, which
//! [`pick`] bounds, cleans and treats as data.

pub mod host;
pub mod pick;
pub mod url;

#[cfg(all(test, windows))]
mod live_test;

#[cfg(test)]
mod isolation_tests {
    use serde_json::Value;
    use std::path::Path;

    /// Widening a capability to other webviews or to remote URLs would hand Velox's commands to
    /// web content if a Tauri webview ever showed it.
    #[test]
    fn capabilities_cover_only_the_main_window_and_no_remote_url() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut seen = 0;
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let capability: Value =
                serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let name = path.display();
            assert!(capability.get("remote").is_none(), "{name} has remote URLs");
            assert!(capability.get("webviews").is_none(), "{name} names webviews");
            assert_eq!(capability["windows"], serde_json::json!(["main"]), "{name}");
            seen += 1;
        }
        assert!(seen > 0);
    }

    #[test]
    fn config_adds_no_capability_window_or_global_api() {
        let config: Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert!(config["app"]["security"].get("capabilities").is_none());
        assert_ne!(config["app"]["withGlobalTauri"], Value::Bool(true));
        let windows = config["app"]["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0]["label"], "main");
    }

    /// The page webview must stay outside Tauri, with no way to call into the app.
    #[test]
    fn page_webview_has_no_ipc_surface() {
        let host = include_str!("host.rs");
        let code = host.split("#[cfg(test)]\nmod tests").next().unwrap();
        for forbidden in [
            "WebviewWindowBuilder",
            "WebviewBuilder",
            "add_child",
            "with_ipc_handler",
            "with_custom_protocol",
            "with_asynchronous_custom_protocol",
            "add_WebMessageReceived",
            "AddHostObjectToScript",
        ] {
            assert!(!code.contains(forbidden), "host.rs must not use {forbidden}");
        }
        for required in [
            "SetIsWebMessageEnabled(false)",
            "SetAreHostObjectsAllowed(false)",
            "PermissionResponse::Deny",
            "NewWindowResponse::Deny",
        ] {
            assert!(code.contains(required), "host.rs must keep {required}");
        }
    }
}
