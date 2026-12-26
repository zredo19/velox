//! Owns the one page webview. It exists only while the browser pane has a page open, and every
//! WebView2 object lives on the main thread; commands reach it through [`on_main_thread`].

use super::pick::PickedElement;
use crate::domain::error::{VeloxError, VeloxResult};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tokio::sync::oneshot;

/// Window that holds the page, and the only webview that receives browser events.
pub const PARENT_LABEL: &str = "main";
pub const EVT_STATE: &str = "browser-state";
pub const EVT_NOTICE: &str = "browser-notice";
pub const EVT_CLOSED: &str = "browser-closed";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserState {
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

/// Something the page tried to do and Velox stopped; the user may still want the link.
#[derive(Debug, Clone, Serialize)]
pub struct BrowserNotice {
    pub kind: &'static str,
    pub url: String,
}

/// Where the page goes, in physical pixels of the Velox window, and whether it shows.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct PageLayout {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub visible: bool,
    /// While hidden: freeze the page's timers and scripts too (another tab is on screen).
    #[serde(default)]
    pub suspend: bool,
}

impl PageLayout {
    /// Bounds come from the UI's layout; keep nonsense away from the window manager.
    fn sane(self) -> Self {
        const MAX: i32 = 32_000;
        Self {
            x: self.x.clamp(-MAX, MAX),
            y: self.y.clamp(-MAX, MAX),
            width: self.width.min(MAX as u32),
            height: self.height.min(MAX as u32),
            ..self
        }
    }

    fn shows(&self, minimized: bool) -> bool {
        self.visible && !minimized && self.width > 0 && self.height > 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PageAction {
    Back,
    Forward,
    Reload,
    Stop,
}

/// Result of a pick: the element, or `None` when cancelled.
pub type PickReceiver = oneshot::Receiver<VeloxResult<Option<PickedElement>>>;

/// Runs `task` on the main thread and returns its result. Must not be awaited from it.
pub async fn on_main_thread<T: Send + 'static>(
    app: &AppHandle,
    task: impl FnOnce(&AppHandle) -> VeloxResult<T> + Send + 'static,
) -> VeloxResult<T> {
    let (tx, rx) = oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(task(&handle));
    })
    .map_err(|err| VeloxError::Browser(err.to_string()))?;
    rx.await
        .map_err(|_| VeloxError::Browser("The browser did not answer".into()))?
}

#[cfg(windows)]
pub use imp::{act, cancel_pick, close, focus_ui, layout, open, start_pick};

#[cfg(all(test, windows))]
pub use imp::core_webview;

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::browser::pick;
    use crate::browser::url::is_navigation_allowed;
    use std::cell::{Cell, RefCell};
    use std::path::Path;
    use std::rc::Rc;
    use std::sync::Once;
    use tauri::{Emitter, Manager, Url, WindowEvent};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2Settings9, ICoreWebView2_18, ICoreWebView2_3,
    };
    use webview2_com::{
        take_pwstr, CallDevToolsProtocolMethodCompletedHandler, DocumentTitleChangedEventHandler,
        HistoryChangedEventHandler, LaunchingExternalUriSchemeEventHandler,
        NavigationCompletedEventHandler, TrySuspendCompletedHandler,
        WindowCloseRequestedEventHandler,
    };
    use windows::core::{Interface, BOOL, HSTRING, PWSTR};
    use wry::dpi::{PhysicalPosition, PhysicalSize};
    use wry::{
        NewWindowResponse, PermissionResponse, Rect, WebContext, WebView, WebViewBuilder,
        WebViewBuilderExtWindows, WebViewExtWindows,
    };

    type PickSlot = Rc<RefCell<Option<oneshot::Sender<VeloxResult<Option<PickedElement>>>>>>;

    struct Page {
        webview: WebView,
        layout: Cell<PageLayout>,
        shown: Cell<bool>,
        minimized: Cell<bool>,
        pick: RefCell<Option<PickSlot>>,
        // Dropped after the webview, which was created from it.
        _context: WebContext,
    }

    thread_local! {
        static PAGE: RefCell<Option<Rc<Page>>> = const { RefCell::new(None) };
        static CREATING: Cell<bool> = const { Cell::new(false) };
    }

    fn failed(err: impl std::fmt::Display) -> VeloxError {
        VeloxError::Browser(format!("Browser error: {err}"))
    }

    /// A clone, so no borrow is held while WebView2 or the window manager calls back into Velox.
    fn page() -> VeloxResult<Rc<Page>> {
        PAGE.with(|p| p.borrow().clone())
            .ok_or_else(|| VeloxError::Browser("No page is open".into()))
    }

    /// Shows `url`, creating the webview the first time.
    pub fn open(
        app: &AppHandle,
        data_dir: &Path,
        url: &Url,
        layout: PageLayout,
    ) -> VeloxResult<()> {
        if let Ok(page) = page() {
            page.set_layout(layout);
            return page.webview.load_url(url.as_str()).map_err(failed);
        }
        // Creating a webview pumps window messages, so a second request can arrive meanwhile.
        if CREATING.replace(true) {
            return Err(VeloxError::Browser("The browser is still starting".into()));
        }
        let created = Page::create(app, data_dir, layout);
        CREATING.set(false);
        let created = Rc::new(created?);
        PAGE.with(|p| *p.borrow_mut() = Some(Rc::clone(&created)));
        watch_minimize(app);
        created.webview.load_url(url.as_str()).map_err(failed)
    }

    /// Destroys the webview; its browser processes end with it.
    pub fn close() {
        let page = PAGE.with(|p| p.borrow_mut().take());
        if let Some(page) = page {
            page.end_pick();
        }
    }

    pub fn layout(layout: PageLayout) -> VeloxResult<()> {
        page()?.set_layout(layout);
        Ok(())
    }

    pub fn act(action: PageAction) -> VeloxResult<()> {
        let page = page()?;
        match action {
            PageAction::Back => page.webview.go_back().map_err(failed),
            PageAction::Forward => page.webview.go_forward().map_err(failed),
            PageAction::Reload => page.webview.reload().map_err(failed),
            PageAction::Stop => unsafe { page.webview.webview().Stop() }.map_err(failed),
        }
    }

    /// Starts the element picker. The receiver resolves when the user clicks an element or
    /// cancels, or when the page navigates away or closes.
    pub fn start_pick() -> VeloxResult<PickReceiver> {
        let page = page()?;
        page.end_pick();
        let (tx, rx) = oneshot::channel();
        // One slot per pick: a late answer of a previous one cannot resolve this one.
        let slot: PickSlot = Rc::new(RefCell::new(Some(tx)));
        *page.pick.borrow_mut() = Some(Rc::clone(&slot));
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |status, response: String| {
                let Some(tx) = slot.borrow_mut().take() else {
                    return Ok(());
                };
                // Fails when the page navigates while picking: same as a cancel.
                let _ = tx.send(match status {
                    Ok(()) => pick::parse_evaluate_response(&response),
                    Err(_) => Ok(None),
                });
                Ok(())
            },
        ));
        unsafe {
            page.webview.webview().CallDevToolsProtocolMethod(
                &HSTRING::from("Runtime.evaluate"),
                &HSTRING::from(pick::evaluate_params()),
                &done,
            )
        }
        .map_err(failed)?;
        // Esc must reach the page.
        let _ = page.webview.focus();
        Ok(rx)
    }

    pub fn cancel_pick() {
        if let Ok(page) = page() {
            page.end_pick();
        }
    }

    /// Gives the keyboard back to Velox's UI: a page control cannot be focused from HTML while
    /// the native page has it.
    pub fn focus_ui() {
        if let Ok(page) = page() {
            let _ = page.webview.focus_parent();
        }
    }

    impl Page {
        fn create(app: &AppHandle, data_dir: &Path, layout: PageLayout) -> VeloxResult<Self> {
            let window = app
                .get_webview_window(PARENT_LABEL)
                .ok_or_else(|| VeloxError::Browser("The Velox window is not available".into()))?;
            let layout = layout.sane();
            let loading = Rc::new(Cell::new(false));
            let mut context = WebContext::new(Some(data_dir.to_path_buf()));

            let nav_loading = Rc::clone(&loading);
            let (nav_app, popup_app, download_app) = (app.clone(), app.clone(), app.clone());
            let webview = WebViewBuilder::new_with_web_context(&mut context)
                .with_bounds(rect(layout))
                .with_visible(layout.shows(false))
                .with_focused(false)
                .with_devtools(false)
                .with_autoplay(false)
                .with_hotkeys_zoom(true)
                .with_general_autofill_enabled(false)
                // wry's default also turns SmartScreen off; pages here are untrusted.
                .with_additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI")
                .with_navigation_handler(move |uri| {
                    let allowed = is_navigation_allowed(&uri);
                    if allowed {
                        nav_loading.set(true);
                    } else {
                        notify(&nav_app, "blocked", &uri);
                    }
                    allowed
                })
                .with_new_window_req_handler(move |uri, _| {
                    notify(&popup_app, "popup", &uri);
                    NewWindowResponse::Deny
                })
                .with_download_started_handler(move |uri, _| {
                    notify(&download_app, "download", &uri);
                    false
                })
                .with_permission_handler(|_| PermissionResponse::Deny)
                .build_as_child(&window)
                .map_err(failed)?;

            harden(&webview.webview(), app).map_err(failed)?;
            report_state(&webview.webview(), app, &loading).map_err(failed)?;
            Ok(Self {
                webview,
                layout: Cell::new(layout),
                shown: Cell::new(layout.shows(false)),
                minimized: Cell::new(false),
                pick: RefCell::new(None),
                _context: context,
            })
        }

        fn set_layout(&self, layout: PageLayout) {
            let layout = layout.sane();
            let previous = self.layout.replace(layout);
            let moved = (previous.x, previous.y, previous.width, previous.height)
                != (layout.x, layout.y, layout.width, layout.height);
            if moved && layout.width > 0 && layout.height > 0 {
                if let Err(err) = self.webview.set_bounds(rect(layout)) {
                    tracing::warn!(%err, "browser: could not place the page");
                }
            }
            self.apply_visibility();
        }

        fn apply_visibility(&self) {
            let layout = self.layout.get();
            let show = layout.shows(self.minimized.get());
            if self.shown.replace(show) != show {
                if let Err(err) = self.webview.set_visible(show) {
                    tracing::warn!(%err, "browser: could not show or hide the page");
                }
                if !show {
                    // The keyboard may have been in the page: give it back to Velox's UI.
                    let _ = self.webview.focus_parent();
                }
            }
            if !show && (layout.suspend || self.minimized.get()) {
                self.suspend();
            }
        }

        /// Freezes a hidden page. WebView2 resumes it by itself when it becomes visible.
        fn suspend(&self) {
            if let Ok(webview) = self.webview.webview().cast::<ICoreWebView2_3>() {
                let done = TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(())));
                let _ = unsafe { webview.TrySuspend(&done) };
            }
        }

        fn end_pick(&self) {
            let Some(slot) = self.pick.borrow_mut().take() else {
                return;
            };
            let sender = slot.borrow_mut().take();
            if let Some(tx) = sender {
                let _ = tx.send(Ok(None));
                let _ = self.webview.evaluate_script(pick::CANCEL_JS);
            }
        }
    }

    #[cfg(test)]
    pub fn core_webview() -> VeloxResult<ICoreWebView2> {
        Ok(page()?.webview.webview())
    }

    fn rect(layout: PageLayout) -> Rect {
        Rect {
            position: PhysicalPosition::new(layout.x, layout.y).into(),
            size: PhysicalSize::new(layout.width, layout.height).into(),
        }
    }

    /// Closes what is left of the way into the host, and keeps the page from leaving the web.
    fn harden(webview: &ICoreWebView2, app: &AppHandle) -> windows::core::Result<()> {
        let mut token = 0;
        unsafe {
            let settings = webview.Settings()?;
            settings.SetIsWebMessageEnabled(false)?;
            settings.SetAreHostObjectsAllowed(false)?;
            if let Ok(settings) = settings.cast::<ICoreWebView2Settings9>() {
                // Otherwise a page could draw a fake title bar that drags the Velox window.
                settings.SetIsNonClientRegionSupportEnabled(false)?;
            }
            if let Ok(webview) = webview.cast::<ICoreWebView2_18>() {
                // vscode://, ms-settings:… never start another program, not even from a frame.
                webview.add_LaunchingExternalUriScheme(
                    &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                        args.map_or(Ok(()), |args| args.SetCancel(true))
                    })),
                    &mut token,
                )?;
            }
            // `window.close()`: wry destroys the page's window, so drop the rest as well. Not
            // from inside the WebView2 callback, where closing the controller is not allowed.
            let app = app.clone();
            webview.add_WindowCloseRequested(
                &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = on_main_thread(&app, |app| {
                            close();
                            let _ = app.emit_to(PARENT_LABEL, EVT_CLOSED, ());
                            Ok(())
                        })
                        .await;
                    });
                    Ok(())
                })),
                &mut token,
            )?;
        }
        Ok(())
    }

    fn report_state(
        webview: &ICoreWebView2,
        app: &AppHandle,
        loading: &Rc<Cell<bool>>,
    ) -> windows::core::Result<()> {
        let mut token = 0;
        let emit = {
            let (app, loading) = (app.clone(), Rc::clone(loading));
            move |webview: Option<ICoreWebView2>| -> windows::core::Result<()> {
                if let Some(webview) = webview {
                    let state = read_state(&webview, loading.get())?;
                    let _ = app.emit_to(PARENT_LABEL, EVT_STATE, state);
                }
                Ok(())
            }
        };
        let (on_history, on_title, loading) = (emit.clone(), emit.clone(), Rc::clone(loading));
        unsafe {
            webview.add_HistoryChanged(
                &HistoryChangedEventHandler::create(Box::new(move |webview, _| on_history(webview))),
                &mut token,
            )?;
            webview.add_DocumentTitleChanged(
                &DocumentTitleChangedEventHandler::create(Box::new(move |webview, _| {
                    on_title(webview)
                })),
                &mut token,
            )?;
            webview.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(move |webview, _| {
                    loading.set(false);
                    emit(webview)
                })),
                &mut token,
            )?;
        }
        Ok(())
    }

    fn read_state(webview: &ICoreWebView2, loading: bool) -> windows::core::Result<BrowserState> {
        let (mut url, mut title) = (PWSTR::null(), PWSTR::null());
        let (mut back, mut forward) = (BOOL::default(), BOOL::default());
        unsafe {
            webview.Source(&mut url)?;
            webview.DocumentTitle(&mut title)?;
            webview.CanGoBack(&mut back)?;
            webview.CanGoForward(&mut forward)?;
        }
        Ok(BrowserState {
            url: pick::clean_text(&take_pwstr(url), 4096),
            title: pick::clean_text(&take_pwstr(title), 200),
            loading,
            can_go_back: back.as_bool(),
            can_go_forward: forward.as_bool(),
        })
    }

    fn notify(app: &AppHandle, kind: &'static str, url: &str) {
        let url = pick::clean_text(url, 2048);
        let _ = app.emit_to(PARENT_LABEL, EVT_NOTICE, BrowserNotice { kind, url });
    }

    /// The UI gets no event when the window is minimized, so the page is suspended from here.
    fn watch_minimize(app: &AppHandle) {
        static ONCE: Once = Once::new();
        let Some(window) = app.get_webview_window(PARENT_LABEL) else {
            return;
        };
        ONCE.call_once(|| {
            window.on_window_event(|event| {
                if let (WindowEvent::Resized(size), Ok(page)) = (event, page()) {
                    let minimized = size.width == 0 || size.height == 0;
                    if page.minimized.replace(minimized) != minimized {
                        page.apply_visibility();
                    }
                }
            });
        });
    }
}

#[cfg(not(windows))]
mod unsupported {
    use super::*;
    use std::path::Path;

    fn unsupported<T>() -> VeloxResult<T> {
        Err(VeloxError::Browser(
            "The in-app browser is only available on Windows".into(),
        ))
    }
    pub fn open(_: &AppHandle, _: &Path, _: &tauri::Url, _: PageLayout) -> VeloxResult<()> {
        unsupported()
    }
    pub fn close() {}
    pub fn layout(_: PageLayout) -> VeloxResult<()> {
        unsupported()
    }
    pub fn act(_: PageAction) -> VeloxResult<()> {
        unsupported()
    }
    pub fn start_pick() -> VeloxResult<PickReceiver> {
        unsupported()
    }
    pub fn cancel_pick() {}
    pub fn focus_ui() {}
}
#[cfg(not(windows))]
pub use unsupported::{act, cancel_pick, close, focus_ui, layout, open, start_pick};

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(width: u32, visible: bool) -> PageLayout {
        PageLayout { x: 10, y: 10, width, height: 100, visible, suspend: false }
    }

    #[test]
    fn page_shows_only_with_room_and_a_visible_window() {
        assert!(layout(100, true).shows(false));
        assert!(!layout(100, false).shows(false));
        assert!(!layout(0, true).shows(false));
        assert!(!layout(100, true).shows(true), "minimized");
    }

    #[test]
    fn layout_is_bounded() {
        let sane = PageLayout { x: i32::MIN, y: i32::MAX, width: u32::MAX, ..layout(1, true) }.sane();
        assert_eq!((sane.x, sane.y, sane.width), (-32_000, 32_000, 32_000));
    }
}
