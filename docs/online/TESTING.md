# Velox Online — End-to-End Testing Checklist

This checklist verifies Velox Online first on a **single PC** (using an isolated `VELOX_CONFIG_DIR` test instance with its own `team.key`) and then across **two PCs over native P2P (`iroh` 1.6)** — no Tailscale, tokens, or forwarded ports required.

---

## Part 1: Single-PC Verification (Main + Isolated `TestB`)

### Prerequisites

- Release or debug `velox.exe` built.
- Register the MCP server once if testing agent-to-agent calls (Velox also auto-registers it on startup):
  ```powershell
  .\scripts\register-velox-team-mcp.ps1
  ```

### Step 1 — Launch Isolated `TestB` & Pair via `velox://`

1. Launch your main `velox.exe`.
2. Launch the second isolated instance:
   ```powershell
   .\scripts\velox-test-instance.ps1 -Exe <path-to-velox.exe> -Name TestB -Reset
   ```
   `TestB` starts with `VELOX_CONFIG_DIR=$env:TEMP\velox-test-b`, MCP gateway on `43211`, `[team].enabled = true`, and its own Ed25519 identity in `team.key`.
3. Open **Settings (`Ctrl+,`) → Team (Velox Online)** in **both** windows.
4. Click **Copy invite** in one window (`velox://<endpointId>?name=<displayName>`), click **Add peer** in the other, and paste it. Repeat in reverse so both instances allowlist each other, then click **Save changes**.
5. **Expected**: Both peers appear **Online** (typically **`Direct`** over LAN mDNS).

### Step 2 — Share a Session & Verify Sidebar Discovery

1. In `TestB`, start a Claude or PowerShell session.
2. Verify it does **not** appear in `Main`'s sidebar yet (sharing is opt-in, off by default).
3. In `TestB`, toggle **Share** (`shared = true`) on that session.
4. **Expected**: Shortly after, `TestB` lists the shared session in `Main`'s sidebar with its title, agent badge, status, folder basename, and latest-action summary.

### Step 3 — Live Read-Only Mirror & Resize

1. In `Main`, click `TestB`'s shared session to open the remote mirror.
2. **Expected**: Existing scrollback loads via `team-pty-snapshot`, and new terminal output in `TestB` streams live to `Main`.
3. Try typing or pasting inside the mirror terminal on `Main`.
4. **Expected**: Input is ignored while mutual **Control total** is off.
5. Resize the `TestB` window / terminal pane so its PTY `cols`/`rows` change.
6. **Expected**: `Main`'s mirror resizes (`team-pty-resize`) to match the source's exact `cols` and `rows`, scaled to fit.

### Step 4 — Send Task from UI (Accept & Reject)

1. From `Main`, use **Send Task** on `TestB`'s shared session with a safe prompt or command (e.g., `echo hello from Main`).
2. **Expected**: Nothing runs automatically on `TestB`. `Main` shows the outgoing ticket as `Pending`; `TestB` shows an incoming **Accept / Reject** card.
3. Click **Reject** on `TestB`.
4. **Expected**: Both instances update the ticket to `Rejected`, and nothing is typed into `TestB`'s terminal.
5. Send another task from `Main` and click **Accept** on `TestB`.
6. **Expected**: Ticket moves to `Accepted` → `Delivered`, and the text is typed as a single bracketed-paste message (or single line for Shell) followed by Enter (`\r`) in `TestB`'s target session.

### Step 5 — Send Task & Read Output via MCP (`velox-team`)

1. Open an agent session (Claude Code or Antigravity) on `Main` with `velox-team` registered.
2. Ask the agent to call `team_list`.
   - **Expected**: Output includes `Main` local sessions (`[shared]` / `[not shared]`) and `TestB`'s shared session.
3. Ask the agent to call `team_read_session` for `peer: "TestB"`.
   - **Expected**: Returns ANSI-stripped tail lines of `TestB`'s shared session.
4. Ask the agent to call `team_send_task` targeting `peer: "TestB"`.
   - **Expected**: Returns `request_id` with state `pending` and a message stating it is waiting for `TestB` to accept in Velox (or auto-delivering if mutual Control total is active).
5. Poll `team_task_status` while pending, then click **Accept** in `TestB`, and poll `team_task_status` again.
   - **Expected**: State transitions from `pending` to `delivered`.

### Step 6 — Unshare Closes Mirror

1. While `Main` has the remote mirror open for `TestB`'s session, toggle **Share** off (`shared = false`) in `TestB`.
2. **Expected**: `Main` receives `team-session-gone`, closes the mirror cleanly, and removes the session from `TestB`'s peer list. Subsequent `team_read_session` or `team_send_task` calls targeting that session fail with an unshared/not-found error.

### Step 7 — Mutual Allowlist & Revocation

1. Remove `Main` from `TestB`'s **Teammate peers** list and save.
2. **Expected**:
   - `TestB` immediately revokes the active inbound QUIC connection (close code `403`).
   - Subsequent reconnect attempts from `Main` are rejected before any stream is accepted (close code `401`).
   - `Main` marks `TestB` as `offline` and exposes zero sessions from `TestB`.

---

## Part 2: Two-PC Verification Over Native P2P (`iroh`)

1. On both PCs (e.g., Rodolfo and Benjamin), open **Settings (`Ctrl+,`) → Team (Velox Online)** and enable team sharing.
2. Exchange `velox://<endpointId>?name=<displayName>` invite links, add each other under **Teammate peers**, and save. Allow UDP access if Windows Firewall prompts.
3. Repeat Steps 2–7 across both physical machines:
   - Verify each peer shows **Online** with **`Direct · X ms`** (or **`Relay · X ms`** behind strict NAT/CGNAT).
   - Share a Claude Code session on PC A; verify PC B sees its live one-line `summary` in the sidebar.
   - Open the mirror on PC B, resize PC A, send a task via MCP from PC B, accept on PC A, unshare, and verify allowlist revocation.
   - Optional: enable **Control total** on **both** PCs and verify interactive keyboard input, auto-delivered tasks, and waking a sleeping shared session; turning it off on either side must cut off remote input immediately.
