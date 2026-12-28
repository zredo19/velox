# Velox feature map

What Velox does today and where it lives. Read this before adding or changing anything: the feature may already exist.

- One file per area. The code is the source of truth; when a doc and the code disagree, fix the doc in the same change.
- Every Tauri command, `velox` CLI command, `velox-team` MCP tool and config key must appear, in backticks, in some file of this folder. `tests/featureDocs.test.ts` checks it.

| Area | What is in it |
| --- | --- |
| [Sessions](sessions.md) | Tabs, accounts, saving and restoring, sleep, workspaces, sidebar, notifications, installing agents |
| [Terminal](terminal.md) | Panes, split view, search, paste and file drops, voice typing, command palette, shortcuts |
| [Orchestration](orchestration.md) | Workers, account balancing, messages between sessions, context relay, automatic cleanup, `velox` CLI |
| [Session graph](session-graph.md) | Leaders and vassals as a live graph |
| [Usage and progress](usage-and-progress.md) | Plan usage per account, and tests, CI and steps under each terminal |
| [Git and GitHub](git-and-github.md) | Worktrees, changes and review comments, commits, pull requests and their checks, issues |
| [MCP and connectors](mcp-and-connectors.md) | Shared MCP gateway, connector catalog and secrets |
| [Skills](skills.md) | Installing skills and syncing them across agents |
| [Browser](browser.md) | In-app page beside the terminal, with elements sent to the agent |
| [Team online](team-online.md) | Sharing sessions and sending tasks between computers |
| [Mobile](mobile.md) | Using sessions from the phone |
| [Appearance](appearance.md) | Themes, backgrounds, language, title bar, settings window |
| [HUD](hud.md) | Full-window telemetry and cinema mode |
| [Music](music.md) | Spotify, lyrics, focus music and radio |
| [Daily stats](daily-stats.md) | The "Your day" summary |
| [Updates and release](updates-and-release.md) | Automatic updates, CI, releases and scripts |

## Format of an area file

```markdown
# <Area>

One or two sentences: what the user gets.

## Features
### <Feature>
- **What it does:** behavior the user sees, including where to find it in the UI and its shortcut.
- **Works like this:** the flow in a few lines, with the limits and defaults that matter (real values from the code).
- **Settings:** config keys, with defaults. Omit when there are none.
- **Code:** main files, backend and frontend.
- **Tests:** files that cover it, or "none".

## Commands and events
Table: name (in backticks) | what it does. Tauri commands, events, CLI commands, MCP tools, hooks.

## Limits and gotchas
What it does NOT do, platform limits, traps that already caused bugs.
```
