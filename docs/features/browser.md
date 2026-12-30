# Browser

Displays an isolated in-app web page beside the active session terminal so the user can preview a local dev server, pick up to 5 DOM elements with optional notes, and send them to the session's agent as sanitized, fenced data.

## Features

### Isolated Side-Pane Browser
- **What it does:** Docked right-hand pane tied to a single session (`BrowserPane`). Provides back, forward, reload/stop, address bar, element picker button, open-in-external-browser button, close button, and a drag-resize left edge. Open/close with `Ctrl+Shift+O`.
- **Works like this:**
  - Because the page is untrusted, it runs in a plain `wry` child webview, NOT a Tauri webview: no injected Tauri IPC script, no custom protocols, no message handler, and its own data directory (`<app_local_data_dir>/browser-profile`).
  - `src-tauri/src/browser/host.rs` enforces hardening: `SetIsWebMessageEnabled(false)`, `SetAreHostObjectsAllowed(false)`, `SetIsNonClientRegionSupportEnabled(false)` (prevents fake draggable title bars), `with_devtools(false)`, `with_autoplay(false)`, `with_general_autofill_enabled(false)`, `--disable-features=msWebOOUI,msPdfOOUI` (keeping SmartScreen on), denies popups (`NewWindowResponse::Deny`), denies downloads, denies permissions (`PermissionResponse::Deny`), and cancels external URI schemes (`LaunchingExternalUriScheme`).
  - Blocked popups, downloads, and disallowed navigations emit `browser-notice` (`kind`: `"popup"`, `"download"`, or `"blocked"`), displayed as plain text with optional open-here (for popups) or open-external buttons.
  - Allowed URLs: `http` and `https` only, without embedded username/password, max length `8192` bytes in Rust (`MAX_TYPED_URL` `2048` in frontend). Reserved hosts `tauri.localhost`, `ipc.localhost`, and `asset.localhost` are refused. Bare ports (e.g. `5173`) normalize to `http://localhost:5173`.
  - When no page is open, the start screen reads the last `256 KiB` (`SCROLLBACK_TAIL_BYTES`) of the session scrollback, strips ANSI escapes, ignores `/mcp` and `/sse` endpoints, and offers the last detected localhost URL as a one-click button.
  - Because the native WebView2 window draws above HTML, `useNativePage` measures the host div in physical pixels (rounding edges to prevent gaps at 125%/150% DPI), observes `ResizeObserver` and `MutationObserver` (throttled by `OVERLAY_CHECK_MS` `50` ms), and hides the native window when covered by any `OVERLAY_SELECTOR` element (with `OVERLAY_MARGIN` `12` px). When hidden (another tab, Changes panel, or minimized window), WebView2 `TrySuspend` freezes the page's scripts and timers.
  - Pane width persists in `localStorage` key `velox.browser.width` (`DEFAULT_PANE_WIDTH` `560`, `MIN_PANE_WIDTH` `320`, `MIN_TERMINAL_WIDTH` `300`; visually capped by `max-w-[65vw]`). Sets `--velox-right-dock` CSS variable so floating inboxes and toasts stay clear of the native page.
- **Code:** `src/components/browser/BrowserPane.tsx`, `src/components/browser/useNativePage.ts`, `src/lib/browserApi.ts`, `src/lib/browserLayout.ts`, `src/lib/browserUrl.ts`, `src-tauri/src/browser/mod.rs`, `src-tauri/src/browser/host.rs`, `src-tauri/src/browser/url.rs`, `src-tauri/src/commands/browser.rs`.
- **Tests:** `tests/browser.test.ts`; unit tests in `src-tauri/src/browser/mod.rs`, `src-tauri/src/browser/host.rs`, `src-tauri/src/browser/url.rs`, `src-tauri/src/browser/live_test.rs` (Windows).

### Element Picker and Agent Prompt Delivery
- **What it does:** Clicking Pick injects the element selector overlay into the page. Clicking an element adds it to the selection list (up to 5) with an optional note per element; pressing Send (or `Enter` in a note) delivers all picks as one prompt to the owning session's agent.
- **Works like this:**
  - `browser_pick` executes `src-tauri/src/browser/picker.js` via WebView2 DevTools `Runtime.evaluate` with `awaitPromise: true` and `returnByValue: true` (no polling or postMessage). Pressing `Esc` or navigating away cancels the pick; `browser_pick` always returns focus to Velox's UI afterwards (`focus_ui`).
  - Rust validates and cleans every field (`MAX_RESULT_BYTES` `64 KiB`, `MAX_STYLES` `24`, `url` `2000`, `selector` `600`, `tag` `60`, `text` `240`, `html` `1200`, style key `40`, style value `120`, `source.file` `400`, `source.component` `80`), stripping control and invisible characters.
  - Frontend caps picks at `MAX_PICKS` `5` and note length at `MAX_NOTE` `1000`. `buildBrowserPrompt` wraps all untrusted page data inside random-nonce `<<<PAGE-DATA-<nonce>` / `PAGE-DATA-<nonce}>>>` fences while keeping user notes outside.
  - `browser_send_prompt` rejects sleeping/exited sessions and plain `shell` sessions. Cleans the prompt (`MAX_PROMPT_CHARS` `40000`, preserves `\n`, strips control/invisible chars) and sends it via `team::delivery::build_task_input` with `CHUNK_DELAY_MS` between chunks.
- **Code:** `src-tauri/src/browser/pick.rs`, `src-tauri/src/browser/picker.js`, `src-tauri/src/commands/browser.rs`, `src/lib/browserPrompt.ts`, `src/components/browser/BrowserPane.tsx`.
- **Tests:** `tests/browserPicker.test.ts`; unit tests in `src-tauri/src/browser/pick.rs`, `src-tauri/src/commands/browser.rs`.

## Commands and events

| Name | What it does |
| --- | --- |
| `browser_open` | Tauri command validating `url` and creating or navigating the isolated child webview inside `layout`. |
| `browser_layout` | Tauri command updating physical bounds, visibility, and suspend state of the child webview. |
| `browser_act` | Tauri command running `back`, `forward`, `reload`, or `stop` on the open page. |
| `browser_close` | Tauri command destroying the child webview and its browser processes. |
| `browser_pick` | Tauri command running the DevTools `Runtime.evaluate` element picker and returning cleaned `PickedElement` or `null`. |
| `browser_cancel_pick` | Tauri command aborting an active element pick via `window.__veloxCancelPick?.()`. |
| `browser_open_external` | Tauri command opening a validated `http`/`https` URL in the system browser via `ShellExecuteW`. |
| `browser_send_prompt` | Tauri command sanitizing and pasting selected element data into a live non-shell session. |
| `browser-state` | Tauri event emitted to `main` with `url`, `title`, `loading`, `canGoBack`, and `canGoForward`. |
| `browser-notice` | Tauri event emitted to `main` when a `popup`, `download`, or `blocked` navigation is stopped. |
| `browser-closed` | Tauri event emitted to `main` when the page requests `window.close()`. |

## Limits and gotchas
- Windows only: on non-Windows platforms, `src-tauri/src/browser/host.rs` returns `"The in-app browser is only available on Windows"`.
- Only one native page webview exists at a time (owned by `browserOwnerId` in `src/App.tsx`); opening it for another session closes the previous one.
- Opening the Changes panel (`Ctrl+Shift+D`) hides the browser pane (keeping `browserOwnerId`). Opening the browser closes Changes and also clears `selectedRemote`, `graphOpen`, and turns off `hudOn`.
- Outside Tauri (`pnpm dev`), every `browserApi` call is a no-op.
- Plain `shell` sessions cannot receive picked elements (`browser_send_prompt` refuses them).
- Isolation invariants (`capabilities/` restricted to `main`, no remote URLs, no `withGlobalTauri`, no `with_ipc_handler`) are enforced by `isolation_tests` in `src-tauri/src/browser/mod.rs`.
