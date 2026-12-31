# `velox-team` MCP Tools

Velox embeds an in-process Streamable HTTP MCP server named `velox-team` inside the Lazy MCP Gateway at:

```
http://127.0.0.1:43111/mcp/velox-team
```

(Replace `43111` with your configured `mcpGatewayPort` if customized.)

## Core Rule: Human-in-the-Loop Approval

- **Remote tasks:** A human on the receiving machine must accept every task (`pending` → **Accept / Reject** card in the Team Task Inbox) **unless** mutual **Control total** is enabled on both sides for each other.
- Only after approval (or under mutual Control total) does Velox sanitize the text (stripping ESC/C0/DEL/C1 control sequences, preserving `\n` and `\t` for TUI agents) and type it into the target terminal as bracketed paste followed by Enter (`\r`).
- If `team.autoApproveLocal = true` is configured, only tasks originating on the **same machine** are delivered immediately without prompting. Remote tasks from peers are auto-accepted only when mutual Control total is active.
- Remote peers can only list, read, and send tasks to sessions marked `shared = true`. (Sleeping shared sessions are included only under mutual Control total.)
- **Local messaging (`session_send`):** direct local session-to-session messaging on the same PC requires no manual approval and wakes sleeping targets automatically.

## Registration

Register `velox-team` for all local Claude Code profiles and Antigravity CLI configs with:

```powershell
.\scripts\register-velox-team-mcp.ps1 -DryRun
.\scripts\register-velox-team-mcp.ps1
```

## Protocol Notes

- Transport: HTTP `POST` to `/mcp/velox-team` with JSON-RPC 2.0 body.
- Notifications (`notifications/*`, or any message without `id`) return `202 Accepted` (`None` from handler).
- Batch requests (JSON arrays) are not supported and return `-32600` (`Invalid Request`).
- Unknown tools return JSON-RPC `-32602` (`Invalid params`).
- Tool validation or execution failures return `{ "content": [{ "type": "text", "text": "..." }], "isError": true }`.

---

## Team Tools

### 1. `team_list`

Lists this machine's team status, live local sessions (marked `[shared]` or `[not shared]`), and every configured teammate with their online/offline state and shared sessions.

#### Arguments

None (`{}`).

#### Example `tools/call`

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "team_list",
    "arguments": {}
  }
}
```

#### Example Output

```json
{
  "content": [
    {
      "type": "text",
      "text": "This machine: Rodolfo | team=enabled | id=a1b2c3d4 | status=ready\n\nLocal live sessions (1):\n    - [shared] \"Velox Lider\" (id=local-1111, agent=Claude Code, status=Idle, folder=velox) — Read team/api.rs\n\nPeers (1):\n  * Benjamin [online · direct 18ms] (e5f6a7b8)\n      - \"API Server\" (id=rem-aaaa, agent=Claude Code, status=Idle, folder=api) — Edit routes.rs"
    }
  ],
  "structuredContent": {
    "enabled": true,
    "displayName": "Rodolfo",
    "endpointId": "<64-char-ed25519-public-key>",
    "endpointReady": true,
    "homeRelayUrl": null,
    "serverError": null,
    "peers": [ ... ],
    "localSessions": [ ... ],
    "watchers": []
  },
  "isError": false
}
```

---

### 2. `team_send_task`

Sends a task request to a teammate's shared session or a live session on this machine. **A human on the receiving machine must accept every task unless mutual Control total is active.**

#### Arguments

| Name | Type | Required | Description |
|---|---|---|---|
| `peer` | `string` | No | Teammate name from `team_list`. Omit, pass `""`, or pass `"local"` to target this machine. |
| `session` | `string` | Yes | Target session ID or title (case-insensitive: exact ID wins, then exact title, then unique prefix). |
| `text` | `string` | Yes | Task instructions to type into the target session after human approval (non-empty, max `16384` bytes). |
| `from_session` | `string` | No | Optional title of the requesting session, shown on the receiver's approval card. |

#### Example `tools/call`

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "team_send_task",
    "arguments": {
      "peer": "Benjamin",
      "session": "API Server",
      "text": "Run cargo test in src-tauri and report any failures.",
      "from_session": "Velox Lider"
    }
  }
}
```

#### Example Output

```json
{
  "content": [
    {
      "type": "text",
      "text": "Task queued (request_id: req-1, state: pending). Waiting for Benjamin to accept in Velox. Poll team_task_status with this request_id to check progress."
    }
  ],
  "structuredContent": {
    "requestId": "req-1",
    "direction": "outgoing",
    "peer": "Benjamin",
    "sessionId": "rem-aaaa",
    "sessionTitle": "API Server",
    "fromName": "Rodolfo",
    "fromSession": "Velox Lider",
    "text": "Run cargo test in src-tauri and report any failures.",
    "state": "pending",
    "message": null,
    "createdAt": "2026-11-26T04:00:00Z",
    "updatedAt": "2026-11-26T04:00:00Z"
  },
  "isError": false
}
```

If `session` matches multiple sessions or none, the tool returns `isError: true` with the candidate titles and IDs.

---

### 3. `team_task_status`

Polls the current state of a task request created by `team_send_task`.

#### Arguments

| Name | Type | Required | Description |
|---|---|---|---|
| `request_id` | `string` | Yes | Ticket `request_id` returned by `team_send_task`. |

#### Task States

- `pending`: Waiting for the human on the receiving machine to accept or reject.
- `accepted`: Accepted by the human (or mutual Control total); being typed into the PTY.
- `delivered`: Typed into the target terminal and submitted.
- `rejected`: Rejected by the human on the receiving machine.
- `failed`: Delivery failed (session asleep/closed, unshared, or PTY write error).
- `expired`: Timed out after 30 minutes without a response.

#### Example `tools/call`

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "team_task_status",
    "arguments": {
      "request_id": "req-1"
    }
  }
}
```

#### Example Output

```json
{
  "content": [
    {
      "type": "text",
      "text": "Task req-1 for session \"API Server\": state=delivered — Typed into terminal"
    }
  ],
  "structuredContent": {
    "requestId": "req-1",
    "state": "delivered",
    "message": "Typed into terminal"
  },
  "isError": false
}
```

---

### 4. `team_read_session`

Read-only inspection of the tail of a session's terminal output (ANSI escape sequences stripped). Remote peers only allow reading sessions marked `shared = true`.

#### Arguments

| Name | Type | Required | Description |
|---|---|---|---|
| `peer` | `string` | No | Teammate name from `team_list`. Omit, pass `""`, or pass `"local"` for this machine. |
| `session` | `string` | Yes | Session ID or title (case-insensitive: exact ID, exact title, or unique prefix). |
| `lines` | `integer` | No | Number of lines to read from the end (default `60`, max `400`). |

#### Example `tools/call`

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "tools/call",
  "params": {
    "name": "team_read_session",
    "arguments": {
      "peer": "Benjamin",
      "session": "API Server",
      "lines": 40
    }
  }
}
```

#### Example Output

```json
{
  "content": [
    {
      "type": "text",
      "text": "test result: ok. 42 passed; 0 failed; 0 ignored"
    }
  ],
  "isError": false
}
```

---

## Local Session & Orchestration Tools

### 5. `session_list`

Lists live local Velox sessions on this machine. Sleeping sessions are only counted (`sleepingHidden`), except the caller's own leader and workers.

| Name | Type | Required | Description |
|---|---|---|---|
| `all` | `boolean` | No | Also list every sleeping session (default `false`). |

---

### 6. `session_send`

Sends a direct message to another Velox session on this same machine with no manual inbox approval. Automatically wakes sleeping targets and queues behind confirmation prompts.

| Name | Type | Required | Description |
|---|---|---|---|
| `to` | `string` | Yes | Target local session ID, exact title, or unique prefix (case-insensitive). |
| `text` | `string` | Yes | Message text (non-empty, max `16384` bytes). |
| `from_session` | `string` | No | Fallback caller session title or ID if `X-Velox-Session` header is absent. |

---

### 7. `session_graph`

Shows the local leader/vassal hierarchy tree (marking inferred relationships as `(auto)`) and direct-message traffic summary. Arguments: none (`{}`).

---

### 8. `session_set_leader`

Pins a leader for a local session, pins it as independent (`leader="none"`), or resets it to automatic inference (`leader="auto"`). Omit `leader` to assign the calling session.

| Name | Type | Required | Description |
|---|---|---|---|
| `session` | `string` | Yes | Target vassal session ID, exact title, or unique prefix (case-insensitive). |
| `leader` | `string` | No | Leader query, `"none"`, `"auto"`, or omit to use the calling session. |
| `from_session` | `string` | No | Fallback caller session ID or title when `leader` is omitted and `X-Velox-Session` is absent. |

---

### 9. `session_spawn`

Requests spawning a new worker agent session in a dedicated git worktree with the caller pinned as leader. By default requires human approval in Velox and returns `{ status: "pending", requestId }`.

| Name | Type | Required | Description |
|---|---|---|---|
| `task` | `string` | Yes | Task instructions for the worker (non-empty, max `16384` bytes). |
| `preset` | `string` | No | Agent kind (`claude`, `agy`, `codex`, `opencode`, `shell`) or exact preset ID (e.g. `claude-<profile>`, `claude-default`). |
| `branch` | `string` | No | Git branch name (defaults to `velox/<slug>`). |
| `baseBranch` | `string` | No | Base git branch (defaults to repository's current branch). |
| `title` | `string` | No | Optional tab title. |
| `model` | `string` | No | Optional model as the agent's CLI expects it. |
| `effort` | `string` | No | Reasoning effort: `low`, `medium`, `high`, `xhigh`, or `max` (ignored by `opencode`). |
| `from_session` | `string` | No | Fallback caller session ID or title when `X-Velox-Session` is absent. |

---

### 10. `session_spawn_result`

Checks approval status of a request returned by `session_spawn`: `pending`, `approved` (with `sessionId`), `rejected`, or `expired` (after 30 minutes).

| Name | Type | Required | Description |
|---|---|---|---|
| `requestId` | `string` | Yes | The `requestId` returned by `session_spawn` (also accepts `request_id`). |

---

### 11. `session_sleep`

Puts a worker you spawned to sleep, freeing a worker slot while keeping its branch, worktree, and conversation. Requires `X-Velox-Session`.

| Name | Type | Required | Description |
|---|---|---|---|
| `session` | `string` | Yes | Title or ID of one of your workers. |

---

### 12. `session_remove`

Permanently deletes a worker you spawned (session, worktree folder, and branch if its commits are already in another branch). Refused with uncommitted files unless `discardUncommitted` is `true`. Requires `X-Velox-Session`.

| Name | Type | Required | Description |
|---|---|---|---|
| `session` | `string` | Yes | Title or ID of one of your workers, live or asleep. |
| `discardUncommitted` | `boolean` | No | Also delete uncommitted files (default `false`). |

---

### 13. `session_relay`

Hands the calling session over to a fresh session with empty context (keeping title, role, leader, and workers). Requires `X-Velox-Session`.

| Name | Type | Required | Description |
|---|---|---|---|
| `handoff` | `string` | Yes | Markdown handoff (max `65536` bytes). |

---

### 14. `session_progress`

Shows or clears progress under the calling session's terminal in Velox. Requires `X-Velox-Session`.

| Name | Type | Required | Description |
|---|---|---|---|
| `done` | `integer` | No | Steps finished so far (`>= 0`, `<= total`). |
| `total` | `integer` | No | Total steps (`1..=999`). |
| `label` | `string` | No | Optional short label (max `40` chars). |
| `clear` | `boolean` | No | Remove progress instead of reporting it. |
