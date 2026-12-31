# Orchestration

Coordinate local Velox agent sessions: spawn isolated worker sessions in git worktrees, balance them across agents and accounts, inject auto-orchestration policy via hooks, hand off full-context sessions through context relay, and clean up integrated workers automatically.

## Features

### Auto-orchestration policy
- **What it does:** Injects standing delegation instructions into non-worker leader sessions on each new user prompt. Configured in Settings under the Orchestration section.
- **Works like this:** When `autoOrchestrate` is enabled, agent hooks post to `/hooks/claude` or `/hooks/agy`. On `UserPromptSubmit` (Claude) or `PreInvocation` (AGY, deduplicated per prompt string), Velox skips slash commands, messages starting with `[Velox ·` (including `<pasted_content>` wrappers), and `<task-notification`. For genuine user requests in non-worker sessions, it returns a policy block that makes the agent decide first how many agents the request needs (1 when simple or sequential, one per independent part otherwise), listing installed agents, remaining usage, account-sharing guidance, and the `maxWorkersPerTask` cap. Claude receives `hookSpecificOutput.additionalContext`; AGY receives `injectSteps`. A Claude conversation gets the whole block once and a short reminder (`policy_reminder`: rules still apply, cap, agents, usage) on later prompts; the whole block comes back in a new conversation (`/clear`), after a compaction, when `balanceAccounts` changes, or after Velox restarts (`needs_whole_policy`). AGY always gets the whole block.
- **Settings:** `autoOrchestrate` (default `false`), `maxWorkersPerTask` (default `3`, UI range `1`-`20`).
- **Code:** `src-tauri/src/team/hub/orchestration.rs`, `src-tauri/src/session/links.rs`, `src-tauri/src/session/session_link_hook.ps1`, `src/components/changes/OrchestrationSettingsSection.tsx`.
- **Tests:** `src-tauri/src/team/hub/orchestration_tests.rs`, `src-tauri/src/session/links.rs`.

### Worker spawning, approval, and limits
- **What it does:** Lets an agent (or the graph UI) request a new worker session running in its own git worktree on a new branch. Requests wait in the `SpawnInbox` toast queue unless auto-approval is on.
- **Works like this:** `session_spawn` (or `velox spawn` / `spawn_graph_worker`) validates task size (`MAX_TASK_TEXT_BYTES`, 16 KB), checks the calling session's git repo, resolves a unique branch (avoiding existing repo branches and pending tickets) and unique title, and reserves an account slot. By default (`autoApproveSpawn` and `autoOrchestrate` both `false`), it emits a `pending` ticket to `orchestration-spawns-updated` and waits up to 30 minutes (`SPAWN_REQUEST_EXPIRY`). The inbox shows up to 3 grouped cards at once with single or batch approve/reject actions. Up to `MAX_TICKETS_RETAINED` (`200`) tickets are kept in memory. When either `autoApproveSpawn` or `autoOrchestrate` is `true`, workers execute immediately. Live limits count running/starting/idle/blocked workers plus in-flight spawns: `maxWorkersPerTask` applies per leader when `autoOrchestrate` is on, and the global cap is `maxSpawned` (or `max(maxSpawned, maxWorkersPerTask)` when `autoOrchestrate` is on).
- **Settings:** `maxSpawned` (default `6`, UI range `1`-`20`), `autoApproveSpawn` (default `false`), `autoOrchestrate` (default `false`), `maxWorkersPerTask` (default `3`).
- **Code:** `src-tauri/src/team/hub.rs`, `src-tauri/src/team/hub/orchestration.rs`, `src-tauri/src/team/api.rs`, `src-tauri/src/commands/graph.rs`, `src/components/changes/SpawnInbox.tsx`, `src/hooks/useSpawnRequests.ts`, `src/lib/spawnInbox.ts`.
- **Tests:** `src-tauri/src/team/hub.rs`, `src-tauri/src/team/hub/orchestration_tests.rs`.

### Account balancing
- **What it does:** Spreads spawned workers across installed agent kinds and accounts based on remaining quota and current worker load, avoiding signed-out or exhausted accounts.
- **Works like this:** When `balanceAccounts` is `true`, omitting `preset` targets any installed non-shell kind whose usage is readable (`AnyAgent`), unless `model` is specified (which restricts to the caller's kind). Passing a bare kind (`claude`, `agy`, `codex`, `opencode`) balances accounts within that kind (`AnyAccount`). Passing an exact preset ID (e.g. `claude-work` or `exact_preset_id` from the graph UI) pins that account (`Requested`). Accounts with any window at or above `EXHAUSTED_PERCENT` (`95.0%`) are skipped unless all are exhausted (in which case the one resetting soonest wins). Expected use is `used + live * WORKER_PERCENT` (`15.0%` per live/reserved worker); unknown usage defaults to `UNKNOWN_PERCENT` (`50.0%`). Ties break by fewest live workers, lower weekly usage, lower short (5h) usage, earlier weekly reset, then preset ID. Missing usage data triggers a background refresh with up to `USAGE_WAIT` (2s) initial wait. Signed-out Claude or isolated AGY profiles are excluded while another signed-in account exists. Duplicate logins (matching email) are deduplicated per account key.
- **Settings:** `balanceAccounts` (default `true`).
- **Code:** `src-tauri/src/team/hub/accounts.rs`, `src-tauri/src/team/api.rs`.
- **Tests:** `src-tauri/src/team/hub/accounts_tests.rs`.

### Leader/vassals and local messaging
- **What it does:** Connects local sessions in a leader/vassal hierarchy and delivers direct inter-session messages without human inbox approval.
- **Works like this:** Messages sent via `session_send`, `velox msg`, or `send_local_session_message` (up to `MAX_TASK_TEXT_BYTES`, 16 KB) wake sleeping sessions if needed, queue up to `LOCAL_QUEUE_TIMEOUT` (120s, polled every `200ms`) if the target is not yet ready, and type into the PTY as bracketed paste (for TUI agents) or single line (for shell) followed by `\r` after `CHUNK_DELAY_MS` (150ms). While the user is writing in the target terminal, messages wait and that time does not count towards the timeout (`src-tauri/src/session/draft.rs`): up to 10 min after the last key with unsent text, 60 s if a key may have emptied the prompt, and 15 s after any other key. Sending or cancelling the text releases them at once. Control characters (ESC, C0 except `\n`/`\t`, DEL, C1) are stripped by `delivery.rs`. Each delivered message is recorded in `session-graph.json`. Leaders can be set explicitly (`session_set_leader` / `velox lead` / `velox unlead` / UI) or inferred from traffic (see `docs/features/session-graph.md`). Spawned workers automatically have their spawner recorded in `spawned_by` and `spawn_tracker`.
- **Code:** `src-tauri/src/team/hub.rs`, `src-tauri/src/team/delivery.rs`, `src-tauri/src/team/graph.rs`, `src-tauri/src/team/hub/initial_prompt.rs`, `src-tauri/src/team/hub/orchestration.rs`.
- **Tests:** `src-tauri/src/team/delivery.rs`, `src-tauri/src/team/graph.rs`.

### Context relay
- **What it does:** Hands a session whose context window is nearly full over to a fresh session with empty context, moving its role, worktree, leader, and workers, then closes the old session.
- **Works like this:**
  - **Trigger:** Runs on the `Stop` hook when `autoOrchestrate` is `true` and `relayTokens > 0`, provided `stop_hook_active`/`continuationActive` is not `true`, there are no `background_tasks` and `fullyIdle` is not `false`, and `terminationReason` is empty or `"NO_TOOL_CALL"`. Velox reads the last `TRANSCRIPT_TAIL_BYTES` (4 MB) of the hook's `transcript_path` (must end in `.jsonl`). It scans backward for the newest non-sidechain assistant/usage entry with `output_tokens` and sums `input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `cache_read_tokens`, and `output_tokens`. A `"subtype":"compact_boundary"` line stops the scan and returns `None` (no relay after compaction until new usage exceeds the limit). If the sum is `>= relayTokens`, Velox replies with `decision: "block"` (Claude) or `"continue"` (AGY) instructing the agent to write a handoff file and run `velox relay --file "<path>"`.
  - **Account for the new session:** the same one (`old.preset_id`), unless that account is running out: see "Account relay".
  - **What moves:** `start_relay` writes the handoff (1..=`MAX_HANDOFF_BYTES`, 64 KB) to `<config_dir>/handoffs/<short_id>-<timestamp>.md` and spawns the successor copying `old.preset_id`, `old.cwd`, `old.spawned_by`, and `old.launch_options`. It waits up to `RELAY_READY_TIMEOUT` (120s) for the new session to become ready, puts the relay instructions (role, leader, workers, policy) at the top of the handoff file, types one short line that points to that file (falling back to the local message queue), and waits for the new session's own hook to report that prompt: up to `HANDOFF_ATTEMPTS` (3) tries of `HANDOFF_RECEIPT_TIMEOUT` (30s). If it never shows up, the new session is put to sleep and the old one keeps the work. Then it runs `transfer_roles` under a global mutex: moves `title`, `worktree`, `shared`, `keep_awake`, and appends `old.id` to `relayed_from`; renames the old session to `<title> (anterior)`, clears its `worktree`, sets `shared = false`, `keep_awake = false`, `spawned_by = None`, `relayed_to = Some(new.id)`, clears `relayed_from`; reassigns all workers' `spawned_by` and `spawn_tracker.workers` entries to `new.id`; reassigns pending `spawn_requests` whose `from_session_id == old.id`; detaches `old.id`'s graph leader first (to avoid cycles), assigns `old`'s leader to `new.id`, and reparents all graph vassals to `new.id`. It then emits `session-relayed` (`{ oldSessionId, newSessionId, account }`, where `account` is the target display name or `null`) and notifies the live leader.
  - **Closing and message routing:** Messages sent during a relay wait up to `RELAY_HOLD_TIMEOUT` (60s) and follow `relayed_from` links to the successor (even after the old session is closed). Once the old session stops, `close_soon` waits `CLOSE_AFTER_STOP` (2s) and closes it (or puts it to sleep if the user already closed the successor). If the user typed a new request into the old session while it was relaying, it enters `KeptOpen` and stays open until Velox restarts.
- **Settings:** `autoOrchestrate` (default `false`), `relayTokens` (default `200000`, `0` disables; UI shows thousands, step `10`, range `0`-`2000`).
- **Code:** `src-tauri/src/team/hub/orchestration.rs`, `src-tauri/src/session/manager.rs`.
- **Tests:** `src-tauri/src/team/hub/orchestration_tests.rs`.

### Account relay
- **What it does:** Moves a session to another account before its usage limit stops it, with the same handoff, title, worktree, leader, and workers as a context relay. Works with `autoOrchestrate` off.
- **Works like this:**
  - **Trigger:** on every `PostToolUse` (Claude, not in subagents), repeated `PreInvocation` of the same prompt (AGY), and `Stop`, Velox looks at the fullest window that applies to the model of the session. At `relayUsagePercent` it asks the agent to write the handoff and run `velox relay`. It asks once per session and window. Old numbers do not count.
  - **Usage numbers:** hooks refresh them when they are past the configured interval, and every 3 minutes from 15 points below the limit.
  - **Target:** an account of the same agent with recent numbers under 70% (`RELAY_TARGET_PERCENT`); if there is none, one of another agent among Claude, AGY, and Codex. Signed-out accounts, `relayExcludedPresets`, and other names of the same account are skipped. `start_relay` picks it again and holds a place on it until the relay ends. Model and effort only carry over to the same kind of agent.
  - **No room anywhere:** the session stays, and `account-relay-blocked` tells the user when the first account gets room. If one gets room before the window resets, the agent is asked then.
  - **The limit came first:** Claude's `StopFailure` hook reports `rate_limit`. If the message or the numbers show it is the plan's limit, Velox waits up to `REFRESH_AFTER_LIMIT` (`20s`) for fresh usage numbers on other accounts before choosing a target, writes the handoff itself (first message, last messages, git state, transcript path), and moves the session. The old session is put to sleep instead of closed. Tried once per session until Velox restarts.
- **Settings:** `relayUsagePercent` (default `90`, `0` disables, range `0`-`100`), `relayExcludedPresets` (default empty; accounts that never receive a session).
- **Code:** `src-tauri/src/team/hub/account_relay.rs`, `src-tauri/src/team/hub/accounts.rs`, `src-tauri/src/team/hub/orchestration.rs`.
- **Tests:** `src-tauri/src/team/hub/account_relay.rs`, `src-tauri/src/team/hub/account_relay_tests.rs`.

### Worker sleep, manual removal, and automatic cleanup
- **What it does:** Lets a leader put its workers to sleep or delete them, and periodically deletes integrated worker worktrees and abandoned orphan folders automatically.
- **Works like this:** `session_sleep` (`velox sleep`) sleeps one of the caller's own workers while keeping its branch, worktree, and conversation; a later message wakes it. `session_remove` (`velox remove`) refuses to remove a worker that is currently relaying or whose worktree is used by another live session. If there are uncommitted files, it refuses unless `discardUncommitted` (`--discard`) is `true`. It sleeps the live terminal, deletes the worktree (and deletes the branch only when saved elsewhere), and closes the session last. Automatic cleanup starts `FIRST_CLEANUP_DELAY` (3 min) after boot and runs every `CLEANUP_INTERVAL` (10 min). It removes a worker only when it has `spawned_by` and `worktree`, is not `keep_awake`, is not relaying, has no queued local/remote/task input, is strictly inside the worktree root, is unused by other sessions, has been idle for `WORKER_IDLE_TIME` (10 min) with an idle screen (never plain shell), has its own commits, and passes git integration checks in `git::cleanup`. Orphan folders inside the worktree root are deleted only when `knows_every_session` is `true`, no session uses them, they are not marked kept, they have not been used for `ORPHAN_MIN_AGE` (24 hours), and they pass integration checks; only branches starting with `velox/` are deleted on orphan cleanup.
- **Code:** `src-tauri/src/team/hub/orchestration.rs`, `src-tauri/src/team/hub/cleanup.rs`.
- **Tests:** `src-tauri/src/team/hub/cleanup_tests.rs`.

### Hooks, `velox` CLI, and `velox-team` MCP server
- **What it does:** Provisions local session messaging, session-ID linking, and orchestration hooks on startup so agents inside Velox tabs can coordinate with zero manual setup.
- **Works like this:** On startup, `bootstrap_local_messaging` writes `velox.ps1`, `velox.cmd`, and `velox` (POSIX sh shim) into `%LOCALAPPDATA%\velox\bin`. When `mcpGatewayEnabled` is `true`, it registers `velox-team` at `http://127.0.0.1:<mcpGatewayPort>/mcp/velox-team` in `~/.claude.json`, every `~/.claude-<profile>/.claude.json`, `~/.gemini/config/mcp_config.json`, `~/.gemini/antigravity-cli/mcp_config.json`, and AGY profile configs. It also upserts an idempotent `<!-- velox:begin --> ... <!-- velox:end -->` rule block within the first `16000` bytes of `~/.gemini/GEMINI.md`, `~/.codex/AGENTS.md`, and `~/.config/opencode/AGENTS.md`. `ensure_agent_hooks` writes `session-link.ps1` and `claude-settings.json` under `<config_dir>/hooks/`, installs the `SessionStart` hook in Claude profiles' `settings.json`, and installs the `PreInvocation` and `Stop` hooks (via quote-free `hooks\velox-session-link.cmd` wrapper on Windows) under `"velox"` in `~/.gemini/config/hooks.json`. For Velox-launched Claude tabs, `build_claude_settings_json` adds HTTP hooks for `UserPromptSubmit`, `PostToolUse`, `Stop`, and `StopFailure` pointing to `<gateway_url>/hooks/claude` with `X-Velox-Session: $VELOX_SESSION_ID`. Link records are written to `<config_dir>/agent-links/<session_id>.json`.
- **Code:** `src-tauri/src/session/bootstrap.rs`, `src-tauri/src/session/links.rs`, `src-tauri/src/session/session_link_hook.ps1`, `src-tauri/src/team/mcp.rs`.
- **Tests:** `src-tauri/src/session/bootstrap.rs`, `src-tauri/src/session/links.rs`.

## Commands and events

| Name | What it does |
| --- | --- |
| `list_spawn_requests` | Tauri command: lists recent spawn request tickets (newest first). |
| `respond_spawn_request` | Tauri command: approves or rejects a pending spawn request. |
| `respond_spawn_requests_batch` | Tauri command: approves or rejects a batch of pending spawn requests. |
| `send_local_session_message` | Tauri command: sends a direct local message through the hub. |
| `spawn_graph_worker` | Tauri command: spawns a worker for a leader session using `exact_preset_id`. |
| `orchestration-spawns-updated` | Event: emits `Vec<SpawnRequestTicket>` when spawn requests change. |
| `team-local-message` | Event: emits `LocalMessageEvent` on queued/delivered/failed direct messages. |
| `session-relayed` | Event: emits `{ oldSessionId, newSessionId, account }` when a relay finishes transfer. `account` is the new account, or `null` when it did not change. |
| `account-relay-blocked` | Event: emits `{ sessionId, resetsAt }` when a session is running out of usage and no account has room. |
| `velox list` | CLI (`ls` alias): lists live sessions and counts the sleeping ones (`--all` lists them, `--json` always has every session; calls `session_list`). |
| `velox msg` | CLI (`send` alias): sends a direct message (`--from`, `--json`, calls `session_send`). |
| `velox read` | CLI: reads recent terminal output (`lines`, default 60, calls `team_read_session`). |
| `velox graph` | CLI: shows session leader/vassal graph (calls `session_graph`). |
| `velox lead` | CLI: sets leader for one or more sessions (`--leader`, calls `session_set_leader`). |
| `velox unlead` | CLI: pins session as independent or `--auto` (calls `session_set_leader`). |
| `velox spawn` | CLI: requests a worker or checks `--status <requestId>` (calls `session_spawn` / `session_spawn_result`). |
| `velox sleep` | CLI: puts one of the caller's workers to sleep (calls `session_sleep`). |
| `velox remove` | CLI (`rm` alias): deletes caller's workers (`--discard`, calls `session_remove`). |
| `velox relay` | CLI: starts context relay from `--file <handoff.md>` (calls `session_relay`). |
| `velox progress` | CLI: reports `<done>/<total> ["<label>"]` or `--clear` (calls `session_progress`). |
| `session_list` | MCP tool: lists live local sessions with branch and leader metadata. Sleeping ones are only counted, except the caller's leader and workers; `all: true` lists them. |
| `session_send` | MCP tool: sends a direct message to a local session. |
| `session_graph` | MCP tool: returns the session hierarchy graph snapshot. |
| `session_set_leader` | MCP tool: pins a leader, `none`, or `auto` for a session. |
| `session_spawn` | MCP tool: queues or executes a worker spawn in a new git worktree. |
| `session_spawn_result` | MCP tool: checks status of a spawn request by `requestId`. |
| `session_sleep` | MCP tool: puts a worker spawned by the caller to sleep. |
| `session_remove` | MCP tool: removes a worker spawned by the caller (optional `discardUncommitted`). |
| `session_relay` | MCP tool: starts handing the caller session over using `handoff` text. |
| `session_progress` | MCP tool: sets or clears the caller's step progress counter. |
| `SessionStart` | Claude hook: writes session link record via `session-link.ps1`. |
| `UserPromptSubmit` | Claude HTTP hook: requests orchestration policy on new user prompts. |
| `PreInvocation` | AGY hook: writes session link record and posts to `/hooks/agy` for orchestration policy. |
| `Stop` | Claude HTTP hook / AGY hook: triggers the account and context relay checks or closes a relayed session. |
| `PostToolUse` | Claude HTTP hook: triggers the account relay check in the middle of a turn. |
| `StopFailure` | Claude HTTP hook: moves the session to another account when the usage limit ended the turn. |

## Limits and gotchas
- **Account relay needs usage numbers:** with usage meters disabled (`usage.enabled = false`), or for an account whose usage cannot be read, nothing triggers it and no session moves there.
- **Account relay after the limit is Claude only:** AGY gives no known signal when its limit ends a turn, so only the check before the limit covers it. Codex can receive a session but not hand one over.
- **Context relay agent coverage:** Only Claude and AGY register `/hooks/<agent>` hooks for auto-orchestration and context relay. Codex, OpenCode, and plain Shell sessions do not trigger automatic relays or policy injection.
- **Context relay transcript format:** `transcript_context_tokens` returns `None` for any file that does not end in `.jsonl`, and resets to `None` after a `"subtype":"compact_boundary"` line. Only the last 4 MB are scanned.
- **Text typed into a loading agent can be lost:** an AGY tab looks ready as soon as its banner is drawn. Only the relay confirms arrival, and only for Claude and AGY sessions whose hooks reach Velox. Tasks for new workers and messages between sessions are still typed without confirmation.
- **Manual relay:** with `autoOrchestrate` off, `velox relay` only works while the account of the session is at `relayUsagePercent` or more.
- **Relayed `KeptOpen` state:** If a user types a new prompt into the old session while a relay is in progress or closing, the old session stays open (`KeptOpen`) until Velox restarts.
- **CLI/MCP config keys:** `[orchestration]` keys are camelCase in TOML: `maxSpawned`, `autoApproveSpawn`, `autoOrchestrate`, `maxWorkersPerTask`, `relayTokens`, `relayUsagePercent`, `relayExcludedPresets`, `balanceAccounts`.
- **In-memory tickets:** Spawn request tickets (`spawn_requests`) are kept in memory only (capped at `200`) and do not survive a Velox restart.
- **AGY subagent filtering:** `session_link_hook.ps1` ignores AGY invocations with `parentConversationId`, `agentName`, mismatched `rootConversationId`, or transcripts starting at step 0 with `SYSTEM_MESSAGE`.
