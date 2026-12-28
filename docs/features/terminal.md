# Terminal

Renders live xterm.js terminal panes with WebGL acceleration, scrollback syncing, in-terminal search, smart copy/paste, image and file drops (including SSH upload), click/select prompt editing, zoom, Windows voice typing, split view, Command Palette, and shortcuts.

## Features

### Terminal pane and rendering
- **What it does:** Renders awake sessions inside xterm.js (`cursorBlink: true`, `cursorStyle: "bar"`, `tabStopWidth: 4`, `scrollback: 3000` lines, `Unicode11Addon`, `WebLinksAddon`, `FitAddon`). Sleeping/exited sessions unmount xterm to release DOM and WebGL memory, showing a compact or full wake card (`Enter` wakes when focused).
- **Works like this:** Subscribes to `pty-output` events first, then fetches the raw binary scrollback snapshot via `get_scrollback` (16-byte header: `generation: u64 LE | end_offset: u64 LE | raw bytes`) to merge live output with zero gaps or duplicates (`takeUnwritten`). Active panes write the first chunk immediately after a `>14 ms` quiet gap (0 ms typing echo) and coalesce bursts in `requestAnimationFrame`. Hidden panes coalesce into `250 ms` batches capped at `512 KiB`, flushing on reveal. WebGL (`@xterm/addon-webgl`) attaches only while visible and releases `15 s` after hiding (falling back to DOM renderer). Light mode enables `minimumContrastRatio: 7.5`, `fontWeight: "500"`, and `lineHeight: 1.32` (dark: `1`, `"400"`, `1.24`). Pane disposal is delayed one macrotask (`setTimeout(..., 0)`) to avoid an xterm 5.5 `syncScrollArea` teardown race. ResizeObserver debounces `fitIfVisible()` by `45 ms` and skips hidden/tiny (`<40 px`) containers.
- **Settings:** `scrollbackBytes` (default: `2097152` / 2 MB backend ring buffer), `fontFamily` (default: `'JetBrains Mono', 'Cascadia Code', 'Cascadia Mono', Consolas, monospace`), `fontSize` (default: `13`), `animatedBackgrounds` (default: `true`).
- **Code:** `src/components/LiveTerminalPane.tsx`, `src/components/TerminalPane.tsx`, `src/lib/ptyFrame.ts`, `src/lib/xtermTransparencyFix.ts`, `src-tauri/src/pty/scrollback.rs`, `src-tauri/src/session/frame.rs`, `src-tauri/src/commands/sessions.rs`.
- **Tests:** `tests/ptyFrame.test.ts`.

### Scroll anchoring and clear
- **What it does:** Keeps the pane pinned to the bottom during streaming unless the user scrolls up (wheel, key, or pointer). When scrolled up, an xterm `IMarker` anchors the viewed line through scrollback trimming. "Clear terminal" in the Command Palette clears the active screen and refocuses it.
- **Works like this:** Only scrolls within `400 ms` of a user wheel/key/pointer event update `pinnedToBottomRef` and the marker anchor, preventing agent redraws from pulling the user back down.
- **Code:** `src/components/LiveTerminalPane.tsx`.
- **Tests:** none.

### In-terminal search
- **What it does:** Floating search bar opened via `Ctrl+Alt+F` (plain `Ctrl+F` stays with agents like Claude Code) or Command Palette. Pre-fills with a short single-line selection (`<= 200` chars). Supports match-case (`Alt+C`), regex (`Alt+R`), next/prev (`Enter`/`F3` and `Shift+Enter`/`Shift+F3`), and `Esc` to close and refocus.
- **Works like this:** Lazy-loads `@xterm/addon-search` once per terminal (`WeakMap`), with `SEARCH_HIGHLIGHT_LIMIT = 1000`. Calls `findNext`/`findPrevious` wrapped in `withoutSelectionCopy` so search highlights never overwrite the clipboard. Theme accent colors are mixed into opaque `#rrggbb` values for xterm decorations (`0.22`/`0.45` in light mode, `0.3`/`0.6` in dark mode). Hiding a pane closes its search bar. Requests flow through a listener bus (`requestTerminalSearch`) so remote mirrors (`__remote__`) reuse the same shortcut.
- **Code:** `src/components/TerminalSearchBar.tsx`, `src/lib/terminalSearch.ts`.
- **Tests:** `tests/terminalSearch.test.ts`.

### Copy, selection, and OSC 52
- **What it does:** Left-click drag, double-click, and triple-click select and auto-copy on release without holding `Shift`, even inside mouse-reporting TUIs (Claude Code, Bubble Tea, vim, tmux). Selection stays highlighted so `Ctrl+C` copies instead of sending `SIGINT`. `Ctrl+Shift+C` copies selection. Right-click copies if selected, otherwise pastes clipboard text. Hold `Alt` while clicking/dragging to pass raw mouse events to the TUI. Supports OSC 52 write payloads (`\x1b]52;<sel>;<b64>\x07`); ignores `?` read queries.
- **Works like this:** Patches xterm's `_selectionService.shouldForceSelection` for left-button non-Alt events. Shows a `1800 ms` notice with Unicode char count (and line count for multiline). `copyTextToClipboard` tries `navigator.clipboard.writeText` first and falls back to an offscreen textarea + `execCommand("copy")`.
- **Code:** `src/lib/terminalSelectionCopy.ts`, `src/components/LiveTerminalPane.tsx`.
- **Tests:** `tests/workspacesAndCopy.test.ts`.

### Paste, clipboard images, and file drops (with SSH upload)
- **What it does:** Plain text paste uses xterm's native handler (`Ctrl+V`, `Ctrl+Shift+V`, `Shift+Insert`, bracketed paste). Pasting a clipboard image (when no `text/plain` exists) saves it locally and pastes its path (quoted if spaces exist). Dropping files on the active window pastes their paths (space-separated). If the active shell session is running interactive `ssh`, images are uploaded to `/tmp/` on the remote host and the remote path is pasted instead.
- **Works like this:** `useTerminalPaste` intercepts capture-phase `paste` events and Tauri `onDragDropEvent`. Maximum image size is `20 MB` (`MAX_IMAGE_BYTES`). Local staging writes to `%TEMP%\velox-clipboard\velox-clipboard-<nanos>.<ext>` (extensions sanitized to `png`, `jpg`, `gif`, `webp`, `bmp`) and deletes files older than `24 h`. SSH inspection (`find_ssh_target`) runs only when `effective_agent_kind == Shell`, scans descendant `ssh`/`ssh.exe` processes (depth limit `32`), skips tunnels (`-N`, `-W`) and non-interactive commands without `-t`, drops forward/tty flags (`DLRWNfntTMsO`), and uploads via the same `ssh` binary with `BatchMode=yes`, `ConnectTimeout=8`, `ClearAllForwardings=yes`, `-T`, `umask 077`, `60 s` timeout, and concurrent stderr draining (`64 KiB` cap). Shows a copying notice after `300 ms`; errors stay visible for `6000 ms`.
- **Code:** `src/lib/useTerminalPaste.ts`, `src-tauri/src/session/paste.rs`, `src-tauri/src/commands/paste.rs`.
- **Tests:** none (unit tests live in Rust source files).

### Prompt editing
- **What it does:** Clicking inside the active editable prompt moves the cursor there; selecting text inside the prompt and pressing `Backspace` or `Delete` removes it in one shot. In Antigravity (`agy`), `Ctrl+Backspace` is remapped to `Ctrl+W` (`\x17`) to delete the previous word.
- **Works like this:** `findEditablePrompt` checks only the normal buffer (never alt-screen vim/htop or selection menus). It detects boxed TUI prompts (`> `, `❯ `, `› ` between horizontal rules or `╭─╮`/`╰─╯` frames, up to 30 rows tall, excluding menus with navigation footers) and wrapped shell prompts. Cursor position comes from hardware cursor first, else a unique inverse cell. Multi-line navigation sends vertical arrows first, waits for `onWriteParsed` (`75 ms` timeout), re-reads cursor position, then sends horizontal arrows (capped at `4096` steps). Multi-line deletion runs up to `6` polish passes stopping at the target anchor.
- **Code:** `src/lib/terminalPromptEdit.ts`, `src/components/LiveTerminalPane.tsx`.
- **Tests:** `tests/promptEdit.test.ts`.

### Zoom
- **What it does:** `Ctrl+=` / `Ctrl++` zooms in, `Ctrl+-` zooms out, and `Ctrl+0` resets terminal font size to `13 px`. Also available in the Command Palette.
- **Works like this:** `adjustFontSize` clamps `fontSize` to `10`–`20 px`, persists it via `update_config`, and shows a toast.
- **Settings:** `fontSize` (default: `13`, clamped `10`–`20`).
- **Code:** `src/App.tsx`.
- **Tests:** none.

### Voice typing
- **What it does:** Floating microphone button on the active terminal (hidden while search is open) and `Ctrl+Shift+U` trigger Windows voice typing (`Win+H`). Velox does not record audio, call speech services, or press `Enter`.
- **Works like this:** Backend `open_voice_typing` verifies the Velox window is the foreground window (`GetForegroundWindow`), releases any currently held modifiers (`Shift`, `Ctrl`, `Alt`) via `SendInput`, then sends `Win+H`. Frontend `attachInsertedTextGuard` blocks Chromium's IME keyCode `229` events from xterm and forwards `insertText` events (converted to single-line by replacing `\r`/`\n` with spaces) once, plus `deleteContentBackward` as `\x7f`.
- **Code:** `src-tauri/src/commands/voice.rs`, `src/lib/voice.ts`, `src/components/VoiceButton.tsx`, `src/components/LiveTerminalPane.tsx`.
- **Tests:** `tests/voice.test.ts`.

### Split view
- **What it does:** Shows `2` to `4` sessions at once on a CSS grid. Toggle with `Ctrl+Shift+S`, sidebar context menu "Open in split", or Command Palette. Drag a session from the sidebar onto the terminal area (right/bottom in single view; add slot or replace/swap cell in split view). Drag dividers to resize; double-click divider to reset to `50%`.
- **Works like this:** Pure layout state persists in `localStorage` under `velox.splitLayout`. Two panes use `columns` or `rows`; `3` panes use a 2x2 grid with a wide bottom row; `4` panes use 2x2. Ratios clamp to `0.2`–`0.8`. Panes keep their DOM order across layout changes so terminals never remount. Selecting a session outside the group shows it alone without dissolving the group. Closing/pruning sessions down to `<2` dissolves the group. `SessionProgressStrip` renders at the bottom of each visible pane.
- **Code:** `src/components/SplitView.tsx`, `src/hooks/useSplitLayout.ts`, `src/lib/splitLayout.ts`.
- **Tests:** `tests/splitLayout.test.ts`.

### Command Palette and shortcuts modal
- **What it does:** `Ctrl+K` (or `Ctrl+Shift+P`) opens the fuzzy-searchable Command Palette with sections: `sessions`, `launch`, `session`, `views`, `preferences`, `themes`. `Ctrl+/` opens the Shortcuts modal listing Navigation, Sessions, and Terminal bindings.
- **Works like this:** `isVeloxGlobalShortcut` keeps global `Ctrl` and `Ctrl+Shift` combos (plus `Ctrl+Alt+F` and `Ctrl+Shift+U`) out of xterm so agents receive their own keys (`Ctrl+B`, `Ctrl+M`, `Ctrl+H`, `Ctrl+W`, `Ctrl+F`, `Ctrl+.`). `Ctrl+W` closes a session only when focus is outside the terminal.
- **Code:** `src/components/CommandPalette.tsx`, `src/components/ShortcutsModal.tsx`, `src/lib/shortcuts.ts`, `src/App.tsx`.
- **Tests:** none.

## Commands and events

| Name | Kind | What it does |
| --- | --- | --- |
| `write_pty` | Tauri command | Writes UTF-8 input bytes to a session's FIFO ConPTY writer (main thread for ordering). |
| `resize_pty` | Tauri command | Resizes live ConPTY or parks pending size while `starting` (min `10x2`). |
| `get_scrollback` | Tauri command | Returns raw binary scrollback frame (`generation`, `end_offset`, raw bytes). |
| `paste_image` | Tauri command | Decodes base64 image (`<= 20 MB`), stages locally or uploads over SSH, returns quoted path. |
| `paste_files` | Tauri command | Returns space-separated quoted paths; uploads image files over SSH in shell sessions. |
| `open_voice_typing` | Tauri command | Sends `Win+H` via `SendInput` if Velox is the foreground window (Windows only). |
| `pty-output` | Event | Emitted with `{ sessionId, dataB64, generation, endOffset }` for live PTY output chunks. |

## Limits and gotchas

- **Separate scrollback limits:** Backend `scrollbackBytes` defaults to `2 MB` per session ring buffer, while xterm.js on the frontend is hardcoded to `3000` lines.
- **Voice typing is Windows-only:** `open_voice_typing` returns an error outside Windows and refuses to act if Velox is not the foreground window.
- **SSH image upload scope:** `paste_image` and `paste_files` inspect for `ssh` only when `effective_agent_kind == Shell`. If an agent runs `ssh` as a tool, local paths are still pasted. Password-based SSH fails because `BatchMode=yes` is forced.
- **Non-image files dropped in SSH:** Only files matching `png`, `jpg`, `jpeg`, `gif`, `webp`, `bmp` are uploaded over SSH; other dropped files paste their local path.
- **Prompt editing scope:** `findEditablePrompt` does not run on alternate-screen buffers (vim, htop) or menus with arrow-navigation footers, and ignores empty prompts.
- **Hardcoded `Ctrl+W` and `Ctrl+F` preservation:** `Ctrl+W` closes tabs only when focus is outside xterm. Plain `Ctrl+F` stays with agents; Velox search uses `Ctrl+Alt+F`.
- **xterm 5.5 viewport workarounds:** `LiveTerminalPane` resets `_core.viewport._lastRecordedViewportHeight = -1` and calls `syncScrollArea(true)` on reveal/fit, and delays disposal by one macrotask to avoid crashes.
- **Split view max:** Capped at `4` panes; adding a 5th replaces the last non-focused pane.
- **No reader-aid module found:** Beyond `minimumContrastRatio` in light mode, `Unicode11Addon`, `WebLinksAddon`, search highlights, and `SessionProgressStrip`, no separate reader-aid component exists in the inspected code.
