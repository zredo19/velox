# Sessions

Manages agent and shell tab lifecycles, account detection, persistence, hibernation, workspaces, sidebar navigation, vendor-based agent installation, notifications, sounds, and process-tree telemetry.

## Features

### Session lifecycle and ConPTY management
- **What it does:** Creates, wakes, sleeps, renames, moves, duplicates, reorders, shares, and closes terminal sessions. Clicking a sleeping card or pressing `Enter` wakes it. Closing a working or blocked session asks for a second confirmation within `7000 ms`. Worktree sessions prompt to keep or delete the worktree; "Close all" always keeps worktrees.
- **Works like this:** `create_session` and `wake_session` return immediately in `starting` status while a background thread runs profile swapping (if needed) and spawns ConPTY via `portable-pty` (`PtyManager`). Each spawn assigns a monotonic `generation` and Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK`). Per-session `spawn_tokens` prevent stale background threads from overwriting or killing a newer wake. Dedicated OS pipe reader, coalescing emitter (`5 ms` window, `12 ms` quiet gap, `64 KiB` max chunk), FIFO writer (`1024` queue capacity), and exit waiter threads run per session. On `createSession` in the frontend, duplicate folder titles are numbered (`name #2`, `name #3`, etc.).
- **Settings:** `defaultCwd` (default: `D:\Workspace` if present, else home dir, else `.`), `recentDirs` (default: `[defaultCwd]`, max `12`).
- **Code:** `src-tauri/src/pty/manager.rs`, `src-tauri/src/pty/job_object.rs`, `src-tauri/src/session/manager.rs`, `src-tauri/src/commands/sessions.rs`, `src-tauri/src/domain/session.rs`, `src/hooks/useSessions.ts`, `src/lib/sessionTitles.ts`, `src/lib/closeAllSessions.ts`, `src/components/sidebar/CloseAllDialog.tsx`.
- **Tests:** `tests/sessionTitles.test.ts`, `tests/closeAllSessions.test.ts`.

### Launcher and empty state
- **What it does:** Opens from the sidebar `+`, `EmptyState`, Command Palette (`Ctrl+K`), or `Ctrl+N` / `Ctrl+Shift+N`. Lists detected presets in order (`claude`, `agy`, `codex`, `opencode`, `shell`), lets the user pick a folder (with native Windows `IFileOpenDialog` via `pick_directory`), choose workspaces or up to 5 non-workspace recent dirs, set an optional title, or launch with a git worktree. Press `1`–`9` (when not in a text field) or `Enter` to launch.
- **Works like this:** When no sessions exist, `EmptyState` renders quick-launch cards for AI presets and a compact row for shell presets, plus buttons for the launcher and Command Palette.
- **Code:** `src/components/AgentLauncherModal.tsx`, `src/components/EmptyState.tsx`, `src-tauri/src/commands/agents.rs`.
- **Tests:** none.

### Agents, accounts, and launch context
- **What it does:** Auto-detects installed CLIs (`claude`, `agy`, `codex`, `opencode`, `powershell`/`pwsh`) on `PATH` and fallback Windows locations. Discovers Claude profiles (`~/.claude-<name>` containing `.credentials.json`, `projects`, `settings.json`, or `.claude.json`) and both Antigravity swap profiles (`~/.gemini/antigravity-cli/profiles/<name>`) and isolated accounts (`~/.gemini/antigravity-cli-<name>` with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`).
- **Works like this:** Non-shell agents launch inside PowerShell (`-NoLogo -NoExit -EncodedCommand ...`) with UTF-16LE base64 and legacy native argument escaping so exiting an agent returns to a shell. Injects `TERM=xterm-256color`, `COLORTERM=truecolor`, `VELOX_SESSION_ID`, `VELOX_SESSION_TITLE`, `VELOX_GATEWAY_URL`, `VELOX_AGENT_LINKS_DIR`, and prepends `%LOCALAPPDATA%\velox\bin` to `PATH`. Claude tabs also receive `--append-system-prompt` and `--settings` (hooks) when needed. Velox strips inherited parent session markers (`CLAUDECODE`, `VELOX_SESSION_ID`, etc.) at app startup. For swap-profiled AGY accounts, `agy-profile.ps1 -PrepareOnly` holds a mutex lease until the tab logs `keyringAuth:` or `ChainedAuth:` (timeout `90 s`). `verify_agy_account` checks `applyAuthResult: email=` for `180 s` against `profiles/<name>/email` and restarts up to `2` times on mismatch. `LaunchOptions` supports `model` and `effort` (`low`, `medium`, `high`, `xhigh`, `max`).
- **Settings:** `mcpGatewayEnabled` (default: `true`), `mcpGatewayPort` (default: `43111`), `mcpBackendsPath` (default: `D:\Workspace\lazy-mcp-gateway\backends.json` if present, else `%APPDATA%\velox\mcp-backends.json`).
- **Code:** `src-tauri/src/domain/agent.rs`, `src-tauri/src/session/bootstrap.rs`, `src-tauri/src/session/manager.rs`, `src-tauri/src/lib.rs`.
- **Tests:** none (unit tests live in Rust source files).

### Persistence, hooks, and resume
- **What it does:** Saves sessions to `%APPDATA%\velox\sessions.json` (overridable by `VELOX_CONFIG_DIR`) with atomic `sync_all` + rename and a `.bak` backup. Restores tabs on startup, preserving conversation IDs and previous IDs (up to `20` in `previousAgentSessionIds`) so resuming works across restarts.
- **Works like this:** If `sessions.json` is corrupt, Velox renames it to `sessions.json.corrupt-<timestamp>` and recovers from `.bak`; if both fail, `persistence_blocked` prevents overwriting disk state with an empty list. Hooks written to `%APPDATA%\velox\hooks\session-link.ps1` (plus Claude `settings.json` `SessionStart` and AGY `~/.gemini/config/hooks.json` `PreInvocation`/`Stop`) write `%APPDATA%\velox\agent-links\<id>.json`; Velox also generates `%APPDATA%\velox\hooks\claude-settings.json` (passed via `--settings`) with `SessionStart` (if absent) and HTTP hooks `UserPromptSubmit`, `PostToolUse`, `Stop`, and `StopFailure` when the gateway is up. On Claude tabs, Velox pre-assigns a UUID via `--session-id` at creation. Resume flags are `--resume` (Claude), `--conversation` (AGY), `--session` (OpenCode), and `resume` (Codex). AGY falls back to unique Enter-timestamp matching (`16` recent timestamps) against `history.jsonl`. Startup repairs subagent-hijacked AGY IDs and duplicated IDs across tabs. Windows `WM_QUERYENDSESSION` flushes state; `WM_ENDSESSION` triggers shutdown.
- **Settings:** `lazyRestoreOnStartup` (default: `true`).
- **Code:** `src-tauri/src/session/store.rs`, `src-tauri/src/session/links.rs`, `src-tauri/src/session/session_link_hook.ps1`, `src-tauri/src/session/detector.rs`, `src-tauri/src/session/manager.rs`, `src-tauri/src/lib.rs`.
- **Tests:** none (unit tests live in Rust source files).

### Hibernation and keep-awake
- **What it does:** Puts idle sessions to sleep (0 MB RAM) manually via context menu / `Ctrl+Shift+H` / sidebar footer "Hibernate idle" button, or automatically after inactivity. Users can pin sessions as "always awake" (coffee icon) via hover button, context menu, or Command Palette.
- **Works like this:** Every `60 s` (every 10th `6 s` telemetry tick), `hibernate_stale_sessions` sleeps `running` or `idle` sessions whose elapsed time since last output/input meets `autoHibernateMinutes`. Pinned (`keepAwake: true`) sessions are skipped by auto-hibernation and "Sleep idle sessions", and are woken on startup even if they were asleep at close. On sleep, Velox captures the latest conversation ID before killing the PTY and marks `status: sleeping` first so `on_exit` does not flip it to `exited`.
- **Settings:** `autoHibernateMinutes` (default: `20`; `0` disables; UI presets `10`, `20`, `30`, `60`, `0`).
- **Code:** `src-tauri/src/session/manager.rs`, `src/components/sidebar/KeepAwakeButton.tsx`, `src/lib/keepAwake.ts`, `src/lib/keepAwakeModel.ts`.
- **Tests:** `tests/keepAwake.test.ts`.

### Workspaces and sidebar
- **What it does:** Groups sessions under pinned workspace folders (longest-path match, using `worktree.repoRoot` when present) or "Other". Supports collapsing groups (saved in `localStorage` under `velox.collapsedWorkspaces`), filtering by title/cwd/agent/profile, double-click inline rename, block-preserving drag-to-reorder, drag-to-workspace move, drag-to-split-view, right-click context menus (session, workspace, close all), and `Ctrl+1`–`9` / `Ctrl+Tab` navigation matching top-to-bottom visual order.
- **Works like this:** Moving a sleeping session updates `cwd`. Moving an awake shell sends `Set-Location -LiteralPath '...'`. Moving an awake agent keeps its running directory and shows a toast offering to restart (sleep + wake) in the new folder. The sidebar footer collapses inter-session messages into a summary pill and shows the Hibernate button and `AgentCrew` bar.
- **Settings:** `workspaces` (default: `[]`; each `WorkspaceConfig` has `id`, `name`, `path`).
- **Code:** `src/components/Sidebar.tsx`, `src/components/sidebar/SidebarSessionRow.tsx`, `src/components/sidebar/SidebarContextMenu.tsx`, `src/components/sidebar/SidebarFooter.tsx`, `src/lib/workspaces.ts`, `src/lib/sidebarFooterState.ts`, `src/lib/sidebarRowLayout.ts`, `src/lib/sessionStatus.ts`.
- **Tests:** `tests/workspacesAndCopy.test.ts`, `tests/sessionStatus.test.ts`, `tests/sidebarFooterState.test.ts`, `tests/sidebarRowLayout.test.ts`, `tests/sessionHierarchy.test.ts`.

### Onboarding and vendor agent installation
- **What it does:** First-run 4-step modal (`welcome`, `theme`, `agents`, `connectors`) opens automatically when no sessions exist and `velox.onboarding.completed.v1` is unset (or with `?onboarding=1`). Existing users with saved sessions are silently marked completed. Missing agents can be installed via a confirmation dialog showing the exact vendor command and docs URL.
- **Works like this:** `install_agent` picks a hardcoded command from `AGENT_INSTALLERS` (never accepting command text from IPC): PowerShell `irm ... | iex` for Claude, AGY, and Codex; `cmd.exe /d /c npm install -g @opencode/cli` for OpenCode (requires npm on `PATH`). It opens a visible PowerShell tab, waits on a named Windows event (`Local\velox-agent-install-<uuid>`), checks every `2 s` if the tab closed, refreshes process `PATH` from registry and re-scans presets, then emits `agent-install-finished`. An `InstallSlot` mutex prevents concurrent installs of the same kind.
- **Code:** `src-tauri/src/agent_install.rs`, `src-tauri/src/commands/agent_install.rs`, `src/components/onboarding/OnboardingHost.tsx`, `src/components/onboarding/OnboardingModal.tsx`, `src/components/onboarding/AgentInstallHost.tsx`, `src/components/onboarding/AgentInstallViews.tsx`, `src/lib/onboardingState.ts`, `src/lib/agentInstall.ts`, `src/lib/agentInstallApi.ts`, `src/lib/useAgentInstall.ts`.
- **Tests:** `tests/onboardingState.test.ts`, `tests/agentInstall.test.ts`.

### Activity detection, notifications, and completion sound
- **What it does:** Shows live agent state (`working`, `blocked`, `idle`) and completed green indicators in the sidebar. Plays a synthesized completion sound (7 built-in tones, defaulting to `soft-chime`, or a user-supplied MP3/WAV/OGG/M4A file capped at `5 MB` and `5 s` with a fade-out) with adjustable volume when a working turn of at least `1500 ms` ends or blocks. Sends native Windows toasts and flashes the taskbar (`Critical` for blocked, `Informational` for finished) when the session is not in view (window unfocused, remote selected, or not in any visible split pane).
- **Works like this:** Backend parses OSC 0/2 titles and renders scrollback via `vt100` (`src-tauri/src/session/detector.rs`) plus fast chunk checks (`detect_status_from_output`). Frontend polls dirty awake terminals every `500 ms` (`useAgentActivity.ts`), suspending idle ones. `useAttentionNotifications` batches transitions in a `1200 ms` window with a `15000 ms` per-session/reason cooldown and tracks up to `64` notification IDs. On Windows, `notify_attention` registers AUMID `dev.velox.ade` under `HKCU\Software\Classes\AppUserModelId\dev.velox.ade` with the Velox logo and shows the toast directly; clicking it emits `velox://notification-activated` to focus Velox and open the session. Falls back to `tauri-plugin-notification` if `notify_attention` fails. Completion sound unlocks Web Audio on first user gesture, decodes custom audio bytes in memory via `decodeAudioData` (no path-reading command and no CSP loosening), falls back to `soft-chime` if the custom file is missing or unreadable, and suspends after playback finishes to keep idle CPU at 0%. Custom audio files are stored inside `%APPDATA%\velox\sounds\` as `completion-sound.<ext>` (respecting `VELOX_CONFIG_DIR`).
- **Settings:** `completionSound` (default: `true`), `completionSoundId` (default: `"soft-chime"`; unknown ids fall back to `"soft-chime"`), `completionSoundVolume` (default: `70`, range `0`–`100`), `customCompletionSoundName` (default: `null`; display filename only), `notifications` (default: `true`).
- **Code:** `src-tauri/src/session/detector.rs`, `src-tauri/src/commands/notify.rs`, `src/lib/useAgentActivity.ts`, `src/lib/agentActivity.ts`, `src/lib/completionSound.ts`, `src/components/settings/CompletionSoundSettings.tsx`, `src/lib/attentionNotifications.ts`, `src/hooks/useAttentionNotifications.ts`.
- **Tests:** `tests/agentActivity.test.ts`, `tests/attentionNotifications.test.ts`, `tests/completionSound.test.ts`.

### Telemetry and active-agent promotion
- **What it does:** Measures RAM for Velox, each awake session's process tree, and MCP backends, updating the UI only when rounded values change. Automatically promotes a plain `shell` tab to the detected agent (`claude`, `agy`, `codex`, `opencode`) when the user starts one manually.
- **Works like this:** A background task ticks every `6 s`, calling `TelemetryMonitor::sample_with_agents` via `sysinfo`. When no awake PIDs exist, it refreshes only Velox's own PID. For awake trees, it reads memory for all processes, caches `(start_time, Option<AgentKind>)` per PID, and only inspects PEB cmdlines/exe paths for newly seen script/shell hosts (`node`, `bun`, `deno`, `tsx`, `cmd`, `powershell`, `pwsh`). It suppresses emitting `telemetry-updated` unless rounded MB or session counts change.
- **Code:** `src-tauri/src/telemetry/monitor.rs`, `src-tauri/src/commands/system.rs`, `src-tauri/src/lib.rs`, `src/hooks/useSystemTelemetry.ts`.
- **Tests:** none (unit tests live in Rust source files).

## Commands and events

| Name | Kind | What it does |
| --- | --- | --- |
| `list_sessions` | Tauri command | Returns all in-memory `SessionRecord` entries. |
| `create_session` | Tauri command | Creates a session and spawns its PTY in the background. |
| `wake_session` | Tauri command | Wakes a sleeping/exited session, resuming its conversation if valid. |
| `sleep_session` | Tauri command | Captures conversation ID, kills PTY, sets status to `sleeping`. |
| `sleep_idle_sessions` | Tauri command | Sleeps awake non-pinned sessions except `exclude_session_id`. |
| `close_session` | Tauri command | Kills PTY, deletes session record and temporary files. |
| `rename_session` | Tauri command | Updates a session title (rejects empty strings). |
| `move_session_cwd` | Tauri command | Updates `cwd` and sends `Set-Location` to awake shells. |
| `reorder_sessions` | Tauri command | Reorders sessions and persists `sessions.json`. |
| `set_session_shared` | Tauri command | Toggles `shared` flag on a session. |
| `set_session_keep_awake` | Tauri command | Toggles `keepAwake` pin on a session. |
| `list_agent_presets` | Tauri command | Returns cached detected `AgentPreset` list. |
| `list_recent_dirs` | Tauri command | Returns `config.recentDirs`. |
| `pick_directory` | Tauri command | Opens native Windows `IFileOpenDialog` folder picker on STA thread. |
| `get_telemetry` | Tauri command | Samples and applies RAM telemetry, returning `SystemTelemetry`. |
| `get_config` | Tauri command | Returns current `VeloxConfig`. |
| `update_config` | Tauri command | Merges `recentDirs`, saves `config.toml`, applies team and mobile configs. |
| `list_agent_installers` | Tauri command | Refreshes `PATH` from registry and returns vendor installer infos. |
| `refresh_agent_presets` | Tauri command | Refreshes `PATH` from registry and re-detects agent presets. |
| `install_agent` | Tauri command | Runs a hardcoded vendor installer in a visible PowerShell tab. |
| `notify_attention` | Tauri command | Shows a Velox-branded Windows toast (errors on non-Windows). |
| `save_custom_completion_sound` | Tauri command | Validates extension/size (mp3/wav/ogg/m4a, max 5 MB) and saves bytes inside `%APPDATA%\velox\sounds\`. |
| `read_custom_completion_sound` | Tauri command | Reads the stored custom completion audio bytes (no path argument). |
| `delete_custom_completion_sound` | Tauri command | Deletes any stored custom completion audio file from `%APPDATA%\velox\sounds\`. |
| `session-updated` | Event | Emitted with `{ session }` whenever a session record changes. |
| `session-spawn-failed` | Event | Emitted with `{ sessionId, message, removed }` on spawn or AGY retry failure. |
| `session-closed` | Event | Emitted with `{ sessionId }` when an agent closes a session headlessly. |
| `session-relayed` | Event | Listened to in `App.tsx` with `{ oldSessionId, newSessionId, account }` on context or account relay. |
| `telemetry-updated` | Event | Emitted every `6 s` (when rounded fingerprint changes) with `SystemTelemetry`. |
| `agent-install-finished` | Event | Emitted with `{ sessionId, kind, installed }` when installer finishes or tab closes. |
| `velox://notification-activated` | Event | Emitted with `{ sessionId }` when a Windows toast is clicked while on screen. |
| `velox` CLI | CLI (`bootstrap.rs`) | Installs `velox.ps1`, `velox.cmd`, `velox` into `%LOCALAPPDATA%\velox\bin` for `list`, `msg`, `read`, `graph`, `lead`, `unlead`, `spawn`, `sleep`, `remove`, `relay`, `progress`. |

## Limits and gotchas

- **`lazyRestoreOnStartup` vs auto-wake:** The doc comment on `VeloxConfig::lazy_restore_on_startup` says restored sessions stay asleep until clicked. In `lib.rs` and `manager.rs`, when it is `true`, Velox loads and normalizes records to `sleeping`, then `wake_restored_sessions` immediately wakes sessions that were awake at close (plus `keepAwake` ones) sequentially (`400 ms` apart) at hardcoded `120x32`. When it is `false`, `SessionManager::new` skips `load_sessions()` entirely and starts with an empty list.
- **Hardcoded Windows fallback paths:** `default_cwd` checks `D:\Workspace` and `default_mcp_backends_path` checks `D:\Workspace\lazy-mcp-gateway\backends.json` before falling back to user/config directories.
- **Windows-only subsystems:** `ProcessJobObject` (`job_object.rs`) is a no-op outside Windows; `pick_directory` returns `Ok(None)`; `notify_attention` returns an error so the frontend falls back to `tauri-plugin-notification`; `refresh_process_path` is a no-op.
- **Action Center click limit:** Windows toast `Activated` handlers only fire while the toast is on screen. Once it moves to Action Center, clicking does nothing because unpackaged binaries lack a COM activator.
- **Hardcoded Spanish error:** When `verify_agy_account` exhausts `AGY_ACCOUNT_MAX_RETRIES`, it emits a hardcoded Spanish string inside `session-spawn-failed` rather than a localized message.
- **OpenCode requires Node.js:** `install_agent` fails for `opencode` if `npm.cmd`/`npm.exe` is missing from `PATH`. Velox does not install Node.js.
- **Nested Job Object warnings:** If Velox runs inside a restricted parent job, `AssignProcessToJobObject` logs a warning and returns `Ok(())`; child cleanup on exit is best-effort in that case.
- **Unreachable/partial config note:** `update_config` preserves backend-tracked `recentDirs` (merging any new entries up to 12) so stale frontend config snapshots cannot wipe recent folders.
