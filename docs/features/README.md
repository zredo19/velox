# Velox feature map

What Velox does today and where it lives. Read this before adding or changing anything: the feature may already exist.

- One file per area. The code is the source of truth; when a doc and the code disagree, fix the doc in the same change.
- Every Tauri command, `velox` CLI command, `velox-team` MCP tool and config key must appear, in backticks, in some file of this folder. `tests/featureDocs.test.ts` checks it.

<!-- INDEX -->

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
