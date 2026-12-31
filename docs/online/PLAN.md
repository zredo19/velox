# Velox Online — Architecture & Plan (Native `iroh` 1.6 P2P)

Two or more teammates, each on their own PC with Velox, see each other's **shared** agent
sessions live in the Velox sidebar (labeled with the teammate's name), mirror terminals with
warm caching + VT100 compaction, exchange **task requests** with one-click Accept/Reject (or
direct execution under opt-in mutual **Control total**), and message local tabs directly via
`velox msg` / `velox-team` MCP.

## Decisions

| Topic | Decision |
|---|---|
| Network | **Native embedded P2P (`iroh` 1.6)** over UDP QUIC with automatic NAT hole-punching, LAN mDNS (`iroh-mdns-address-lookup`), and stateless E2EE relay fallback (n0 defaults or optional custom `relayUrl`). Zero Tailscale, zero accounts, zero ports to forward. |
| Transport | One shared `iroh::Endpoint` per Velox instance (ALPN `velox-team/2`), handling both inbound accept loop and outbound `PeerClient` streams. Length-prefixed JSON frames (`ServerMsg` / `ClientMsg`) over QUIC bidirectional streams. |
| Auth & Identity | Persistent Ed25519 `SecretKey` stored exclusively in `%APPDATA%/velox/team.key` (honoring `VELOX_CONFIG_DIR`). Mutual `EndpointId` allowlist verified cryptographically by TLS 1.3 before accepting any stream (code `401` reject, code `403` hot revoke). No shared bearer token. |
| Pairing | 1-click `velox://<endpointId>?name=<displayName>` invite URI with smart-paste in Settings → Team. |
| What is shared | Only sessions with `shared = true` (opt-in per session, off by default). |
| Remote view | Live PTY mirror rendered at the source's cols/rows, scaled to fit, with 90 s warm mirror cache and VT100 snapshot compaction. Read-only by default. |
| Mutual Control total | Off by default per peer; activates only when BOTH sides enable it for each other. Unlocks interactive keyboard input (raw bytes), auto-delivered sanitized tasks, and waking sleeping shared sessions. Instant hot toggle and backend cutoff. |
| Agent access | Built-in MCP server `velox-team` served by the embedded gateway at `http://127.0.0.1:43111/mcp/velox-team` plus local CLI `velox list` / `velox msg` / `velox read`. |

## Architecture

```
            Rodolfo's PC                                      Benjamin's PC
┌─────────────────────────────────────┐          ┌─────────────────────────────────────┐
│ Velox                               │          │ Velox                               │
│  SessionManager ──tap──► TeamHub    │          │ TeamHub ◄──tap── SessionManager     │
│  team.key (Ed25519)       │         │  QUIC    │         │       team.key (Ed25519)  │
│                    iroh::Endpoint ◄─┼──────────┼────────► iroh::Endpoint             │
│  gateway /mcp/velox-team ─┘         │ TLS 1.3  │         └─ gateway /mcp/velox-team  │
│  React: sidebar, mirror, inbox      │          │                                     │
└─────────────────────────────────────┘          └─────────────────────────────────────┘
```

### Module Map

* `src-tauri/src/team/identity.rs` — persistent `team.key` atomic I/O and `velox://` invite formatting/parsing.
* `src-tauri/src/team/framing.rs` — length-prefixed JSON framing over QUIC streams with pre-allocation bounds (`MAX_CLIENT_FRAME_BYTES = 64 KiB`, `MAX_SERVER_FRAME_BYTES = 2 MiB`).
* `src-tauri/src/team/protocol.rs` — wire messages (`ServerMsg`, `ClientMsg`, `TEAM_ALPN = b"velox-team/2"`).
* `src-tauri/src/team/api.rs` — `TeamApi` trait, `TeamSnapshot`, `PeerStatus`, `PeerConnectionKind`, `TaskTicket`, Tauri event payloads.
* `src-tauri/src/team/graph.rs` — local session leader/vassal hierarchy and traffic store.
* `src-tauri/src/team/hub.rs` and `src-tauri/src/team/hub/` (`account_relay.rs`, `accounts.rs`, `cleanup.rs`, `initial_prompt.rs`, `orchestration.rs`) — `TeamHub`: shared `iroh::Endpoint` lifecycle, allowlist/revocation, local shared sessions, peer clients, mutual Control total, tasks, local messaging, spawning, and relay.
* `src-tauri/src/team/server.rs` — inbound `iroh::Endpoint` accept loop (`401` immediate reject, `403` hot revoke).
* `src-tauri/src/team/client.rs` — per-peer `PeerClient` (lazy-stream deadlock-free `Hello` priming, bucketed path/RTT telemetry, 90 s warm mirror cache, reconnect backoff).
* `src-tauri/src/team/mcp.rs` — `velox-team` MCP tools (14 tools: `team_*` and `session_*`) over `TeamApi`.
* `src-tauri/src/team/delivery.rs` — safe bytes for typing a task into a TUI.
* `src-tauri/src/team/summary.rs` — latest-action line from agent transcripts.
* `src/types/ipc.ts`, `src/lib/teamInvite.ts`, `src/lib/tauri.ts`, `src/hooks/useTeam.ts` — frontend contracts and smart-paste helpers.
* `src/components/team/` — `TeamSettingsSection.tsx`, `TeamSidebarSection.tsx`, `RemoteTerminalPane.tsx`, `TaskInbox.tsx`, `TeamTasksPopover.tsx`, `LeaderPicker.tsx`, `SidebarHierarchyMarks.tsx`, `taskStyles.ts`.

### Config (`%APPDATA%/velox/config.toml`)

```toml
[team]
enabled = true
displayName = "Rodolfo"
autoApproveLocal = false
relayUrl = "" # optional custom iroh relay URL; empty = n0 public relays

[[team.peers]]
name = "Benjamin"
endpointId = "<64-char-ed25519-public-key>"
fullControl = false
```

Legacy Tailscale fields (`listenPort`, `bindHost`, `token`, `host`, `port`) are ignored cleanly on load so existing `config.toml` files upgrade without losing workspaces, usage meters, or preferences.

### Tauri IPC (`commands/team.rs`)

| Command | Args | Returns |
|---|---|---|
| `get_team_status` | – | `TeamSnapshot` |
| `set_session_shared` (`commands/sessions.rs`) | `session_id, shared` | `SessionRecord` |
| `team_subscribe` | `peer, session_id` | `()` (then `team-pty-snapshot` event) |
| `team_unsubscribe` | `peer, session_id` | `()` |
| `team_send_input` | `peer, session_id, data` | `()` (enforces mutual Control total) |
| `set_peer_full_control` | `peer, enabled` | `VeloxConfig` (hot-toggles without disconnecting) |
| `send_team_task` | `peer: Option<String>, session_id, text` | `TaskTicket` |
| `list_team_tasks` | – | `Vec<TaskTicket>` (newest first, max 50) |
| `respond_team_task` | `request_id, accept` | `TaskTicket` |
| `update_config` (`commands/system.rs`) | `config` | applies `config.team` live (keeps endpoint up on peer-only edits) |

### Security Invariants

1. Private key (`team.key`) stays strictly on disk and never crosses IPC or enters `config.toml`.
2. Inbound QUIC connections whose TLS-verified `conn.remote_id()` is not in `config.team.peers` are rejected immediately with code `401` before accepting any stream.
3. Removing a peer via `apply_config` immediately revokes (`403`) its active inbound QUIC connection.
4. Mutual `Control total` resolves peer identity exclusively from the TLS-authenticated `EndpointId` (`verified_peer`, never from `Hello.peerName`). Note: the displayed `from_name` on incoming task tickets still reads `Hello.peer_name`.
5. Only `shared` sessions are listed, mirrored, readable, or targetable by remote peers.
6. Client frames > 64 KiB are rejected **before** buffer allocation; max 20 task requests per minute per connection; task text <= 16 KiB with ESC/C0 bytes stripped.
7. `RemoteSessionInfo` never exposes full paths, env vars, PIDs, or private keys.
