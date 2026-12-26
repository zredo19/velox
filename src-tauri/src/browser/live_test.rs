//! End-to-end check with a real WebView2, outside the Velox app: a bare off-screen window, its
//! own identifier and temporary profiles, and a page served from this process. Ignored by
//! default because it needs a desktop session. Run it alone:
//!
//! `cargo test --lib browser::live_test -- --ignored --nocapture`

use super::host::{self, on_main_thread, PageAction, PageLayout, EVT_NOTICE, EVT_STATE};
use super::url::parse_page_url;
use crate::domain::error::VeloxResult;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};
use sysinfo::{Pid, ProcessesToUpdate, System};
use tauri::{AppHandle, Listener, WebviewUrl, WebviewWindowBuilder};
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::core::HSTRING;

/// The title reports every way into the host that the page can see.
const PAGE: &str = r#"<!doctype html><title>loading</title>
<body style="margin:0"><button id="save" data-source="src/Save.tsx:7:3"
  style="position:absolute;left:20px;top:20px;width:120px;height:40px;font-size:14px">Save</button>
<script>
  const found = ["__TAURI_INTERNALS__", "__TAURI__", "__TAURI_INVOKE_KEY__", "ipc"].filter((k) => k in window);
  let ticks = 0;
  setInterval(() => { ticks += 1; }, 50);
  fetch("http://ipc.localhost/list_sessions", { method: "POST" })
    .then(() => found.push("ipc.localhost"), () => {})
    .then(() => { document.title = "surface:" + found.join(","); });
</script>"#;

fn serve() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let _ = stream.read(&mut [0; 4096]);
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{PAGE}",
                PAGE.len()
            );
        }
    });
    url
}

fn layout(visible: bool, suspend: bool) -> PageLayout {
    PageLayout { x: 100, y: 50, width: 500, height: 400, visible, suspend }
}

fn wait_for(events: &Receiver<Value>, what: &str, accept: impl Fn(&Value) -> bool) -> Value {
    let end = Instant::now() + Duration::from_secs(30);
    while let Some(left) = end.checked_duration_since(Instant::now()) {
        match events.recv_timeout(left) {
            Ok(event) if accept(&event) => return event,
            Ok(_) => {}
            Err(_) => break,
        }
    }
    panic!("timed out waiting for {what}");
}

async fn devtools(app: &AppHandle, method: &'static str, params: Value) -> Value {
    let (tx, rx) = tokio::sync::oneshot::channel();
    on_main_thread(app, move |_| {
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |_, response: String| {
                let _ = tx.send(response);
                Ok(())
            },
        ));
        unsafe {
            host::core_webview()?.CallDevToolsProtocolMethod(
                &HSTRING::from(method),
                &HSTRING::from(params.to_string()),
                &done,
            )
        }
        .unwrap();
        Ok(())
    })
    .await
    .unwrap();
    serde_json::from_str(&rx.await.unwrap()).unwrap_or(Value::Null)
}

/// Working set of the page's browser process and everything below it.
fn memory(root: u32) -> (usize, u64) {
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All, true);
    let mut family = vec![Pid::from_u32(root)];
    loop {
        let more: Vec<Pid> = system
            .processes()
            .iter()
            .filter(|(pid, p)| !family.contains(pid) && p.parent().is_some_and(|up| family.contains(&up)))
            .map(|(pid, _)| *pid)
            .collect();
        if more.is_empty() {
            break;
        }
        family.extend(more);
    }
    let alive: Vec<_> = family.iter().filter_map(|pid| system.process(*pid)).collect();
    (alive.len(), alive.iter().map(|p| p.memory()).sum::<u64>() / (1024 * 1024))
}

fn report(stage: &str, pid: u32) {
    let (count, mb) = memory(pid);
    println!("{stage}: {count} processes, {mb} MB working set");
}

fn pause(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

async fn scenario(app: AppHandle, profile: PathBuf) -> VeloxResult<()> {
    let (tx, states) = channel();
    app.listen_any(EVT_STATE, move |e| drop(tx.send(serde_json::from_str(e.payload()).unwrap())));
    let (tx, notices) = channel();
    app.listen_any(EVT_NOTICE, move |e| drop(tx.send(serde_json::from_str(e.payload()).unwrap())));

    let url = parse_page_url(&serve())?;
    let started = Instant::now();
    let page_url = url.clone();
    on_main_thread(&app, move |app| host::open(app, &profile, &page_url, layout(true, false))).await?;
    println!("open: {} ms", started.elapsed().as_millis());

    // 1. The page sees no Velox or Tauri entry point.
    let state = wait_for(&states, "the page title", |s| {
        s["title"].as_str().is_some_and(|t| t.starts_with("surface:"))
    });
    assert_eq!(state["title"], "surface:");
    assert_eq!(state["url"], url.as_str());

    let pid = on_main_thread(&app, |_| {
        let mut pid = 0;
        unsafe { host::core_webview()?.BrowserProcessId(&mut pid) }.unwrap();
        Ok(pid)
    })
    .await?;
    pause(1500);
    report("visible", pid);

    // 2. Clicking an element in pick mode returns it.
    let picked = on_main_thread(&app, |_| host::start_pick()).await?;
    pause(300);
    for kind in ["mouseMoved", "mousePressed", "mouseReleased"] {
        let button = if kind == "mouseMoved" { "none" } else { "left" };
        let params = json!({ "type": kind, "x": 60, "y": 40, "button": button, "clickCount": 1 });
        devtools(&app, "Input.dispatchMouseEvent", params).await;
    }
    let element = tokio::time::timeout(Duration::from_secs(10), picked)
        .await
        .expect("pick timed out")
        .unwrap()?
        .expect("an element");
    println!("picked: {element:?}");
    assert_eq!((element.selector.as_str(), element.tag.as_str()), ("#save", "button"));
    assert_eq!((element.width, element.height), (120.0, 40.0));
    assert_eq!(element.styles["font-size"], "14px");
    let source = element.source.unwrap();
    assert_eq!((source.file.as_deref(), source.line), (Some("src/Save.tsx"), Some(7)));

    // 3. Cancelling from Velox, with Esc, and by navigating away all end the pick.
    let picked = on_main_thread(&app, |_| host::start_pick()).await?;
    on_main_thread(&app, |_| Ok(host::cancel_pick())).await?;
    assert_eq!(picked.await.unwrap()?, None);

    let picked = on_main_thread(&app, |_| host::start_pick()).await?;
    pause(300);
    let esc = json!({ "type": "keyDown", "key": "Escape", "windowsVirtualKeyCode": 27 });
    devtools(&app, "Input.dispatchKeyEvent", esc).await;
    assert_eq!(tokio::time::timeout(Duration::from_secs(10), picked).await.unwrap().unwrap()?, None);

    let picked = on_main_thread(&app, |_| host::start_pick()).await?;
    pause(300);
    on_main_thread(&app, |_| host::act(PageAction::Reload)).await?;
    assert_eq!(tokio::time::timeout(Duration::from_secs(10), picked).await.unwrap().unwrap()?, None);
    wait_for(&states, "the reload", |s| s["loading"] == false);

    // 4. The page cannot leave the web, open windows or download.
    for (script, kind) in [
        ("location.href = 'file:///C:/Windows/win.ini'", "blocked"),
        ("location.href = 'http://tauri.localhost/'", "blocked"),
        ("window.open('https://example.com/')", "popup"),
        (
            "Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['x'])), download: 'x.exe' }).click()",
            "download",
        ),
    ] {
        let params = json!({ "expression": script, "userGesture": true });
        devtools(&app, "Runtime.evaluate", params).await;
        if script.contains("file:") {
            continue; // Chromium refuses this one by itself, before asking the host.
        }
        let notice = wait_for(&notices, script, |n| n["kind"] == kind);
        println!("stopped: {notice}");
    }
    let still = devtools(&app, "Runtime.evaluate", json!({ "expression": "location.href" })).await;
    assert_eq!(still["result"]["value"], url.as_str());

    // 5. Hidden behind another tab the page's scripts stop, and they go on when it returns.
    let ticks = |app: AppHandle| async move {
        let params = json!({ "expression": "ticks" });
        devtools(&app, "Runtime.evaluate", params).await["result"]["value"].as_u64().unwrap()
    };
    let before = ticks(app.clone()).await;
    on_main_thread(&app, |_| host::layout(layout(false, true))).await?;
    pause(4000);
    report("suspended", pid);
    on_main_thread(&app, |_| host::layout(layout(true, false))).await?;
    let after = ticks(app.clone()).await;
    println!("timer ticks while hidden for 4 s: {} (80 if running)", after - before);
    assert!(after - before < 40, "the page kept running while hidden");

    // 6. Closing leaves nothing behind.
    on_main_thread(&app, |_| Ok(host::close())).await?;
    let end = Instant::now() + Duration::from_secs(15);
    while memory(pid).0 > 0 && Instant::now() < end {
        pause(250);
    }
    report("closed", pid);
    assert_eq!(memory(pid).0, 0, "browser processes outlived the pane");
    assert!(on_main_thread(&app, |_| host::layout(layout(true, false))).await.is_err());
    Ok(())
}

#[test]
#[ignore = "opens a real WebView2 window; needs a desktop session"]
fn real_page_is_isolated_pickable_and_leaves_nothing_behind() {
    let temp = std::env::temp_dir().join(format!("velox-browser-test-{}", uuid::Uuid::new_v4()));
    let (ui_profile, page_profile) = (temp.join("ui"), temp.join("page"));

    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "dev.velox.browser-test".into();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .build(context)
        .expect("test app");
    WebviewWindowBuilder::new(
        &app,
        host::PARENT_LABEL,
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .data_directory(ui_profile)
    .inner_size(900.0, 600.0)
    // Off every monitor, and out of the way of whoever is using the PC.
    .position(-20_000.0, -20_000.0)
    .focused(false)
    .skip_taskbar(true)
    .build()
    .expect("test window");

    let handle = app.handle().clone();
    let outcome = std::thread::spawn(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            tauri::async_runtime::block_on(scenario(handle.clone(), page_profile))
        }));
        handle.exit(0);
        result
    });
    app.run_return(|_, _| {});
    let outcome = outcome.join().unwrap();
    let _ = std::fs::remove_dir_all(&temp);
    match outcome {
        Ok(result) => result.unwrap(),
        Err(panic) => std::panic::resume_unwind(panic),
    }
}
