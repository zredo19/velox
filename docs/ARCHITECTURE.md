# Velox architecture

Velox is a Windows desktop app that runs coding agents (Claude Code, Antigravity, Codex, OpenCode) and shells in tabs, and lets them work together. Backend: Rust, Tauri v2. Frontend: React, TypeScript, Tailwind v4, `xterm.js`.

What each feature does is in [`docs/features`](features/README.md). This file covers how the code is laid out.

## Backend: `src-tauri/src`

| Module | Responsibility |
|---|---|
| `lib.rs` | Startup, shared state, command registration, periodic tick, shutdown |
| `commands/` | Tauri IPC, thin: one file per area |
| `domain/` | Shared types: agent presets, sessions, config, errors |
| `pty/` | ConPTY processes, Windows Job Objects, bounded scrollback |
| `session/` | Session lifecycle, persistence, resume, status detection from the screen, hooks and the `velox` CLI |
| `team/` | Messages between sessions, workers, leaders, accounts, relay, and P2P with teammates |
| `mcp/` | Lazy MCP gateway on `127.0.0.1` (default port 43111) |
| `connectors/` | One-click MCP integrations |
| `skills/` | Agent skills catalog and installer |
| `git/` | Worktrees, diffs, commits, merge, pull requests and issues through `gh` |
| `browser/` | In-app browser |
| `mobile/` | Phone access over LAN and iroh |
| `usage/` | Usage meters per agent account |
| `progress/` | Progress strip: command output, CI runs, agent steps |
| `pr_watch/` | Pull request and CI status polling |
| `telemetry/` | RAM of Velox, its sessions and MCP servers |
| `spotify/`, `hud/` | Music and HUD data |
| `agent_install.rs` | Runs the vendors' own agent installers |

## Frontend: `src`

| Folder | Responsibility |
|---|---|
| `App.tsx` | Main window: state, shortcuts, overlays |
| `assets/`, `styles/` | Static assets and shared stylesheets |
| `components/` | UI, grouped by area |
| `hooks/` | Subscriptions to backend state |
| `lib/` | Pure logic, tested from `tests/`; `lib/tauri.ts` is the only typed IPC client, with mocks for the browser |
| `types/ipc.ts` | TypeScript mirror of the Rust types |
| `themes/`, `hud/` | Animated backgrounds (`OffscreenCanvas` worker when available) and HUD scenes |
| `mobile/` | Phone web app, its own bundle |
| `i18n/` | English and Spanish texts |

`landing/` is the public site, a separate project.

## Rules that hold everywhere

- **No orphan processes.** Every agent and MCP server runs in a Job Object that kills its tree when Velox lets go of it.
- **Sleeping costs nothing.** A sleeping session has no process and resumes its conversation when woken. MCP servers start on first use and stop when idle.
- **Bounded memory.** Scrollback, logs and queues have a fixed maximum.
- **Quiet when idle.** Backend events are sent only when something visible changed; decorations share one clock and stop when hidden.
- **External text is untrusted.** Web pages, GitHub text and teammates' messages are sanitized and quoted before reaching an agent, and never become shell commands.
- **One contract, three places.** A command changes together in Rust, `src/lib/tauri.ts` and `src/types/ipc.ts`.
- **Every UI text** goes in both `src/i18n/en.ts` and `src/i18n/es.ts`.
- **Config** is `%APPDATA%/velox/config.toml`. Every new key needs a serde default, so old files keep loading.

## Rust standards

- No `.unwrap()` or `.expect()` outside tests. Propagate `VeloxResult<T>` with `?`.
- Never hold a lock across `.await`.
- Blocking work (disk, `git`, `gh`) goes through `spawn_blocking`.
- Skills: `rust-best-practices` and `rust-async-patterns`, in `.agents/skills`.
