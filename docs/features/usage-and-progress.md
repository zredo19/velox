# Usage and Progress

Shows plan quota usage meters per agent account (plus custom command sources) in the title bar, and the progress of each visible session (beside Claude Code's status line, or in a strip under the terminal for the other agents) showing running test counts, GitHub Actions CI runs, and agent-reported steps.

## Features

### Built-in account usage meters
- **What it does:** Displays compact rings or percentages in the title bar (`UsageMeters`) for each Claude, Codex, and Antigravity account with an awake session (custom sources always show; when the account of a session is unknown, all of its agent show). Hovering opens a popover with bars and reset times; clicking opens `UsageModal` to customize visibility, order, labels, thresholds, and custom sources.
- **Works like this:** The UI polls `get_usage` every `POLL_MS` (60s) only while the window is visible, while the backend caches snapshots for `refreshMinutes` (minimum 1 min; forced refresh throttled by `MIN_FORCED_REFRESH`, 30s). Narrow viewports show the fullest account first; up to `MEDIUM_WIDTH_METERS` (4) appear at `xl` width. Each provider reads its own source:
  - **Claude:** Calls `https://api.anthropic.com/api/oauth/usage` with the OAuth token from `~/.claude/.credentials.json` and each `~/.claude-<profile>/.credentials.json` (never rotates refresh tokens; expired tokens show stale last-good numbers).
  - **Codex:** Reads the newest `rate_limits` snapshot from the `RECENT_LOGS` (12) latest `*.jsonl` logs under `$CODEX_HOME/sessions` and `~/.codex-<profile>/sessions` (offline, nothing leaves the machine).
  - **Antigravity (AGY):** Runs `agy usage --json` (timeout `30s`) per account (isolated `~/.gemini/antigravity-cli-<name>` accounts run directly; shared OS credential profiles swap under lock). Parses `remaining_fraction` per model group into `5h` and `7d` windows.
  - Windows whose `resetsAt` has passed decay to `0%`. Recent snapshots mark accounts `outdated` after `max(refreshMinutes * 2, 60 min)`.
- **Settings:** `enabled` (default `true`), `refreshMinutes` (default `5`), `display` (default `"max"`; also `"short"` or `"long"`), `warnPercent` (default `70`), `criticalPercent` (default `90`), `showPercent` (default `true`), `hidden` (default `[]`), `order` (default `[]`), `labels` (default `{}`).
- **Code:** `src-tauri/src/usage/mod.rs`, `src-tauri/src/usage/claude.rs`, `src-tauri/src/usage/codex.rs`, `src-tauri/src/usage/agy.rs`, `src-tauri/src/commands/usage.rs`, `src/components/UsageMeters.tsx`, `src/components/UsageModal.tsx`, `src/hooks/useUsage.ts`, `src/lib/usage.ts`, `src/lib/usageCore.ts`.
- **Tests:** `src-tauri/src/usage/mod.rs`, `src-tauri/src/usage/claude.rs`, `src-tauri/src/usage/codex.rs`, `src-tauri/src/usage/agy.rs`.

### Custom usage sources
- **What it does:** Lets users add command-driven meters (meter ID becomes `custom:<id>`) in `UsageModal` and preview them via `test_usage_command`.
- **Works like this:** Each enabled entry in `sources` runs its `command` in PowerShell (`-NoLogo -NoProfile -NonInteractive -Command`, `CREATE_NO_WINDOW`) with a `COMMAND_TIMEOUT` of 20s. `parse_custom_output` parses the full stdout (falling back to the last line) as JSON accepting: a bare number (`42`), `{ "percent": 42, "label": "...", "resetsAt": "...", "account": "..." }` (also accepts `usedPercent`, `used_percent`, `utilization`, or `"55%"` strings), `{ "used": 30, "limit": 120 }`, or `{ "windows": [{ "label": "...", "percent": 12, "scope": "short|long" }], "account": "..." }`. Values are clamped to `0.0..=999.0`.
- **Settings:** `sources` (array of `{ id, label, icon, command, enabled }`; `icon` defaults to `"shell"`, `enabled` defaults to `true`).
- **Code:** `src-tauri/src/usage/custom.rs`, `src-tauri/src/commands/usage.rs`, `src/components/UsageModal.tsx`.
- **Tests:** `src-tauri/src/usage/custom.rs`.

### Progress strip: live command outputs (tests)
- **What it does:** Shows live test runner progress (`done/total`, optional `~` estimate, failed count) for each visible, non-sleeping session. In Claude Code sessions `InlineSessionProgress` draws it over the terminal, right after the status line (`⏵⏵ bypass permissions on · 1 shell`) that `findFooterSpot` locates; when there is no such line or no room, it goes to the bottom right. Other agents get `SessionProgressStrip` under the terminal.
- **Works like this:** Nothing runs in the background on the backend. When a session is visible and working (or has recent activity), `useSessionProgress` polls `progress_outputs` every `OUTPUT_POLL_MS` (2000ms) passing per-file byte cursors. The backend validates that `agent_session_id` is a UUID and reads only `*.output` files under `%TEMP%/claude/*/<agent_session_id>/tasks` (Claude) or `task-*.log` under AGY `brain/<agent_session_id>/.system_generated/tasks`. Each read returns at most `MAX_CHUNK_BYTES` (256 KB) without splitting UTF-8 characters. First reads on files larger than `BIG_FILE_BYTES` (2 MB) start from the last chunk. Files untouched longer than `MAX_AGE` (3 min) are treated as finished once drained. Finished results remain visible for `RESULT_MS` (60s).
- **Code:** `src-tauri/src/progress/outputs.rs`, `src-tauri/src/commands/progress.rs`, `src/components/SessionProgressStrip.tsx`, `src/lib/claudeFooter.ts`, `src/lib/useFooterSpot.ts`, `src/hooks/useSessionProgress.ts`, `src/lib/sessionProgress.ts`, `src/lib/sessionProgressStore.ts`.
- **Tests:** `src-tauri/src/progress/outputs.rs`.

### Progress strip: GitHub Actions CI runs
- **What it does:** Displays up to `MAX_CI_ITEMS` (2) GitHub Actions runs (status, percentage estimate vs median duration or elapsed minutes, and active job/step) in `SessionProgressStrip`.
- **Works like this:** Terminal output and command outputs are scanned for PR/run references (`CiRef`: `pr` or `run` + `id` + `owner/name`), which are filtered against up to `MAX_REPOS` (3) GitHub remotes of the session's folder (up to `MAX_REFS`, 6 refs). If no active linked run exists, Velox queries runs for the folder's `HEAD` commit via `gh api`. Backend caches answers in memory with adaptive TTL (`ANSWER_TTL` 15s, `SETTLED_TTL` 2 min for closed PRs or runs completed >= 10 min ago; scaled by 4x at 500–999 req/h and 20x at 1000+ req/h, capped at `MAX_ANSWER_TTL` 5 min; failures cached `FAILURE_TTL` 5s; max `MAX_ANSWERS` 200 entries). Typical run duration is the median of the last 5 successful runs (`TYPICAL_TTL` 30 min). Field strings are sanitized and truncated to `MAX_FIELD_CHARS` (80). On the frontend, `CiPoller` polls active runs every `ACTIVE_POLL_MS` (20s), idle working sessions every `IDLE_POLL_MS` (60s), waiting runs every `WAITING_POLL_MS` (300s), enforces `MIN_GAP_MS` (10s), retries new links up to `NEW_LINK_RETRY_MS` (330s), keeps following a run that was going when its link is pushed out by newer ones (`MAX_FOLLOWED`, 4), and drops stale running state after `MAX_FAILURES` (5) consecutive errors.
- **Code:** `src-tauri/src/progress/ci.rs`, `src-tauri/src/commands/progress.rs`, `src/lib/ciPoller.ts`, `src/lib/sessionProgress.ts`, `src/hooks/useSessionProgress.ts`.
- **Tests:** `src-tauri/src/progress/ci.rs`.

### Progress strip: agent-reported steps
- **What it does:** Displays an agent's self-reported step counter (`<label> <done>/<total>`) in `SessionProgressStrip`.
- **Works like this:** Agents call `session_progress` (or `velox progress <done>/<total> ["<label>"]` / `--clear`). `parse_update` accepts `done` >= 0, `total` in `1..=999` (`MAX_TOTAL`), `done <= total`, and optional sanitized `label` up to `MAX_LABEL_CHARS` (40 chars). Updates are stored in memory only in `TaskProgressStore` and pushed via `session-progress`. `progress_tasks` seeds the UI on mount. Completed counters stay visible for `RESULT_MS` (60s); unfinished counters expire on the UI after `TASKS_STALE_MS` (2h).
- **Code:** `src-tauri/src/progress/tasks.rs`, `src-tauri/src/commands/progress.rs`, `src/components/SessionProgressStrip.tsx`, `src/hooks/useSessionProgress.ts`.
- **Tests:** `src-tauri/src/progress/tasks.rs`.

## Commands and events

| Name | What it does |
| --- | --- |
| `get_usage` | Tauri command: returns `UsageSnapshot` (`force` bypasses TTL down to 30s). |
| `test_usage_command` | Tauri command: runs a custom PowerShell command once and returns parsed windows. |
| `progress_outputs` | Tauri command: reads incremental UTF-8-safe chunks from agent task output files. |
| `progress_ci` | Tauri command: fetches GitHub Actions CI runs via `gh` for refs or `HEAD`. |
| `progress_tasks` | Tauri command: returns current in-memory `TaskProgress` map per session. |
| `session-progress` | Event: emits `SessionProgressEvent` (`{ sessionId, progress }`) on update or clear. |
| `velox progress` | CLI: reports `<done>/<total> ["<label>"]` or `--clear`. |
| `session_progress` | MCP tool: reports or clears the calling session's step counter. |

## Limits and gotchas
- **Output tracking agent support:** `progress_outputs` only supports Claude and Antigravity (`AgentKind::Claude` and `AgentKind::Agy`). Codex, OpenCode, and Shell sessions return empty output chunks.
- **No persistence for task progress:** `TaskProgressStore` is memory-only; step counters disappear when Velox restarts.
- **GitHub CLI dependency:** `progress_ci` requires `gh` to be installed and authenticated for `github.com`. Non-GitHub remotes and GitHub Enterprise hosts are ignored.
- **Claude token rotation:** Velox intentionally never refreshes Claude OAuth tokens so it does not invalidate Claude Code's own refresh token.
- **Custom usage error strings:** Several error messages in `src-tauri/src/usage/custom.rs` and `src-tauri/src/usage/claude.rs` / `agy.rs` are hardcoded in Spanish.
