# Team Online

Peer-to-peer session sharing over native `iroh` QUIC (ALPN `velox-team/2`) with mutual Ed25519 TLS 1.3 authentication: share local terminals as live mirrors, send task requests requiring human approval, or enable mutual full control for direct keyboard input and auto-delivered tasks.

## Features

### P2P identity, invites, and peers
- **What it does:** Gives each Velox instance a persistent Ed25519 identity and a shareable `velox://` invite link. Configured under Settings in the Velox Online / Team section.
- **Works like this:** On load or start, Velox reads `%APPDATA%/velox/team.key` (respecting `VELOX_CONFIG_DIR`) or generates and atomically writes a new `SecretKey`. The private key never leaves disk or crosses IPC. The public `EndpointId` is formatted as `velox://<endpointId>?name=<displayName>` (raw IDs and `velox://` URIs are both accepted when adding peers). One shared `iroh::Endpoint` both accepts inbound peers and dials each configured peer in `peers`. Connections show `Direct` (UDP P2P) or `Relay` (n0 public relays or custom `relayUrl`) with bucketed RTT in ms. Client reconnect uses exponential backoff from `INITIAL_BACKOFF` (2s) to `MAX_BACKOFF` (30s). Handshake timeout is `HANDSHAKE_TIMEOUT` (15s); connect timeout is `CONNECT_TIMEOUT` (20s).
- **Settings:** `enabled` (default `false`), `displayName` (default `USERNAME` env var or `"Velox"`), `relayUrl` (default `""`), `peers` (array of `{ name, endpointId, fullControl }`, `fullControl` defaults to `false`).
- **Code:** `src-tauri/src/team/identity.rs`, `src-tauri/src/team/protocol.rs`, `src-tauri/src/team/server.rs`, `src-tauri/src/team/client.rs`, `src-tauri/src/team/hub.rs`, `src/components/team/TeamSettingsSection.tsx`, `src/lib/teamInvite.ts`.
- **Tests:** `src-tauri/src/team/identity.rs`, `src-tauri/src/team/protocol.rs`.

### Session sharing and live mirrors
- **What it does:** Lets teammates view live terminal output of sessions explicitly marked shared, shown under the Team section in the sidebar and opened as read-only (or interactive under mutual full control) mirror panes.
- **Works like this:** Toggling `set_session_shared` publishes only non-sleeping sessions marked shared. `RemoteSessionInfo` exposes `id`, `title`, `agentKind`, `activeAgent`, `status`, folder basename (never full cwd path), `lastActiveAt`, one-line `summary`, and PTY `cols`/`rows`. When a viewer subscribes (`team_subscribe`), the server sends a `Snapshot` (up to `MAX_SNAPSHOT_BYTES`, 1 MB; scrollback above `COMPACT_SNAPSHOT_THRESHOLD_BYTES`, 32 KB, is compacted via `vt100` from up to `COMPACT_SOURCE_MAX_BYTES`, 512 KB, keeping `COMPACT_SCROLLBACK_ROWS`, 150 rows), followed by live `Output` frames and `Resize` events. The client keeps recently closed mirrors warm for `MIRROR_GRACE_PERIOD` (90s), capped at `MAX_CACHED_MIRRORS` (6) inactive mirrors per peer and `MIRROR_CACHE_MAX_BYTES` (128 KB). Terminal sizes fed to `vt100` are clamped to `MAX_TERMINAL_COLS` (`1000`) x `MAX_TERMINAL_ROWS` (`500`).
- **Code:** `src-tauri/src/team/client.rs`, `src-tauri/src/team/server.rs`, `src-tauri/src/team/hub.rs`, `src/components/team/RemoteTerminalPane.tsx`, `src/components/team/TeamSidebarSection.tsx`, `src/hooks/useTeam.ts`.
- **Tests:** `src-tauri/src/team/protocol.rs`.

### Task requests and approval inbox
- **What it does:** Lets teammates or local agents ask to type a prompt into a shared session. Incoming requests appear as cards in `TaskInbox` (up to `3` visible cards) for human approval or rejection.
- **Works like this:** `send_team_task` / `team_send_task` sends a `TaskRequest` (up to `MAX_TASK_TEXT_BYTES`, 16 KB). Requests expire after `TASK_EXPIRY` (30 min). Rate limit is `RATE_LIMIT_MAX_TASKS` (`20`) per `RATE_LIMIT_WINDOW` (60s). Up to `MAX_TICKETS_RETAINED` (`200`) tickets are kept in memory and `MAX_TICKETS_RETURNED` (`50`) are emitted on `team-tasks-updated`. Local-to-local tasks sent through `send_task` deliver immediately when `autoApproveLocal` is `true`; remote tasks always wait for human approval unless mutual full control is active. On accept, `build_task_input` strips dangerous control bytes (ESC, C0 except `\n`/`\t`, DEL, C1), wraps TUI agent text in bracketed paste, and sends `\r` after `CHUNK_DELAY_MS` (150ms). `team_read_session` performs a read-only ANSI-stripped tail read (up to `MAX_READ_LINES`, 400 lines; default 60).
- **Settings:** `autoApproveLocal` (default `false`).
- **Code:** `src-tauri/src/team/hub.rs`, `src-tauri/src/team/delivery.rs`, `src-tauri/src/team/mcp.rs`, `src/components/team/TaskInbox.tsx`, `src/components/team/TeamTasksPopover.tsx`, `src/components/team/taskStyles.ts`.
- **Tests:** `src-tauri/src/team/delivery.rs`.

### Mutual full control (`Control total`)
- **What it does:** Opt-in bilateral trust toggle per peer that enables live keyboard input (`team_send_input`) into the peer's shared terminals and automatic delivery of incoming task requests without manual inbox approval.
- **Works like this:** Each peer has a `fullControl` boolean in `config.toml` (off by default) toggled live via `set_peer_full_control`. Both endpoints announce their setting in `Hello` and live `FullControl` frames. `full_control_active` becomes `true` only when BOTH machines have enabled `fullControl` for each other while connected. Raw terminal input frames are capped at `MAX_TERMINAL_INPUT_BYTES` (16 KB decoded) and rejected server-side if mutual full control is not active. Remote task deliveries under mutual full control emit `team-local-message` with `isRemote: true`.
- **Settings:** `peers[].fullControl` (default `false`).
- **Code:** `src-tauri/src/team/hub.rs`, `src-tauri/src/team/server.rs`, `src-tauri/src/team/client.rs`, `src-tauri/src/commands/team.rs`, `src/components/team/TeamSettingsSection.tsx`.
- **Tests:** `src-tauri/src/team/protocol.rs`.

### Security model
- **What it does:** Authenticates every peer cryptographically and prevents unauthorized connections or terminal injection.
- **Works like this:** TLS 1.3 mutually verifies Ed25519 `EndpointId`s. Inbound connections whose `remote_id()` is not allowlisted in `config.team.peers` are immediately closed with QUIC code `CLOSE_CODE_UNAUTHORIZED` (`401`) before accepting any stream. Revoked peers are closed with `CLOSE_CODE_REVOKED` (`403`); handshake timeouts use `CLOSE_CODE_TIMEOUT` (`408`). Client frames are capped at `MAX_CLIENT_FRAME_BYTES` (64 KB) and server frames at `MAX_SERVER_FRAME_BYTES` (2 MB). Corrupt `team.key` files fail with an error instead of being silently overwritten. Legacy Tailscale fields (`listenPort`, `bindHost`, `token`, `host`, `port`) in old `config.toml` files are ignored on deserialize without losing settings.
- **Code:** `src-tauri/src/team/server.rs`, `src-tauri/src/team/identity.rs`, `src-tauri/src/team/protocol.rs`, `src-tauri/src/team/delivery.rs`.
- **Tests:** `src-tauri/src/team/identity.rs`, `src-tauri/src/domain/config.rs`.

## Commands and events

| Name | What it does |
| --- | --- |
| `get_team_status` | Tauri command: returns `TeamSnapshot` (endpoint, invite, peers, local sessions, watchers). |
| `team_subscribe` | Tauri command: subscribes to a peer's shared session mirror. |
| `team_unsubscribe` | Tauri command: unsubscribes from a peer's shared session mirror. |
| `team_send_input` | Tauri command: sends raw terminal input (requires mutual full control). |
| `set_peer_full_control` | Tauri command: updates and applies a peer's `fullControl` toggle live. |
| `send_team_task` | Tauri command: sends a task request to a remote peer or local session. |
| `list_team_tasks` | Tauri command: lists recent task tickets. |
| `respond_team_task` | Tauri command: accepts or rejects a pending incoming task ticket. |
| `set_session_shared` | Tauri command: marks a local session as shared or private. |
| `team-updated` | Event: emits `TeamSnapshot` on connectivity, peer, or session changes. |
| `team-tasks-updated` | Event: emits up to 50 newest `TaskTicket` entries. |
| `team-pty-snapshot` | Event: emits `TeamPtySnapshotEvent` (initial or warm-cache mirror frame). |
| `team-pty-output` | Event: emits `TeamPtyOutputEvent` (live mirror bytes). |
| `team-pty-resize` | Event: emits `TeamPtyResizeEvent` when a mirrored PTY resizes. |
| `team-session-gone` | Event: emits `TeamSessionGoneEvent` when a shared session closes/sleeps/unshares. |
| `team-local-message` | Event: emits `LocalMessageEvent` when a direct local inter-session message is queued, delivered, or fails. |
| `team_list` | MCP tool: lists online peers and shared sessions. |
| `team_send_task` | MCP tool: sends a task request to a teammate's shared session or local session. |
| `team_task_status` | MCP tool: polls a task ticket state by `request_id`. |
| `team_read_session` | MCP tool: reads ANSI-stripped tail lines of a local or remote shared session. |

## Limits and gotchas
- **Full control is bilateral:** Enabling `fullControl` on one side only shows "waiting for peer"; remote keyboard input and auto-delivered tasks stay blocked until both sides enable it.
- **No full paths shared:** `RemoteSessionInfo.folder` only sends the directory basename; remote peers never see full cwd paths, env vars, or PIDs.
- **In-memory task queue:** Task tickets do not persist across restarts; pending requests expire after 30 minutes.
- **Peer identity format:** Only Ed25519 hex/z-base-32 `EndpointId`s and `velox://` invite URIs are accepted. IP:port addresses from the removed Tailscale transport are rejected.
