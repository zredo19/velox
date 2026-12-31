# Session Graph

Visualizes local Velox sessions as an interactive constellation graph of leaders, vassals, and unaffiliated sessions, with live message-delivery pulses, filtering, node inspection, direct messaging, worker spawning, and an activity feed.

## Features

### Hierarchy inference and persistence
- **What it does:** Tracks direct-message traffic between local sessions and computes a cycle-free leader/vassal tree, persisted in `<config_dir>/session-graph.json`.
- **Works like this:** `SessionGraphStore` records terminal direct messages (`Delivered` or `Failed`), ignoring self-messages, empty IDs, and duplicate message IDs. It keeps aggregated directional `links` and the newest `MAX_RECENT_MESSAGES` (`100`) messages in `recent`. Corrupt JSON is backed up to `.bak` and reset to empty. `compute_hierarchy` solves the tree deterministically:
  1. Explicit pinned choices win (`Some(leaderId)` pins a leader; `None` pins the session as independent and blocks inference).
  2. For unpinned sessions, only delivered links (`delivered > 0`) count. Peer `P` is superior to `S` if `degree(P) > degree(S)` (distinct delivered neighbors); on tie, whoever sent the earliest message (`firstAt`) is superior.
  3. Candidate leaders are ranked by higher degree, then more total delivered messages between the pair, then earlier first contact, then lexicographically smaller ID.
  4. Assignments run in sorted session-ID order, rejecting any edge that would introduce a cycle.
- **Code:** `src-tauri/src/team/graph.rs`, `src-tauri/src/commands/graph.rs`, `src/lib/sessionGraph.ts`.
- **Tests:** `src-tauri/src/team/graph.rs`, `tests/sessionGraph.test.ts`.

### Constellation canvas, dock, and minimap
- **What it does:** Renders leader/vassal teams on a pan/zoom canvas (`ConstellationCanvas`), places standalone sessions in a collapsible bottom `UnaffiliatedDock`, and offers a toggleable `ConstellationMinimap` (persisted in `localStorage` under `velox.graph.minimap.v1`, default visible).
- **Works like this:** Subscribes to `session-graph-updated` and `team-local-message` via `useSessionGraph`. Event-driven animations expire automatically with one-shot timers (`PULSE_DURATION_MS` 1550ms, `FAILED_NODE_FLASH_MS` 1150ms, `QUEUED_SAFETY_TIMEOUT_MS` 25s) so idle graphs run zero animation loops. Unread message counts per node are tracked in `useSeenMessages` and cleared when a session is active or selected. Toolbar (`GraphToolbar`) provides Fit View, minimap toggle, feed toggle, dock toggle, Clear History (preserves pinned explicit leaders), and Close.
- **Shortcuts:** `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` navigate spatially across visible nodes; `Enter` opens the selected session's terminal; `M` focuses the message composer; `/` focuses `GraphSearchBar`; `Escape` closes the graph view (when no dialog/menu/input is active).
- **Code:** `src/components/graph/SessionGraphView.tsx`, `src/components/graph/ConstellationCanvas.tsx`, `src/components/graph/ConstellationNode.tsx`, `src/components/graph/ConstellationMinimap.tsx`, `src/components/graph/UnaffiliatedDock.tsx`, `src/components/graph/GraphToolbar.tsx`, `src/components/graph/GraphSearchBar.tsx`, `src/components/graph/useSeenMessages.ts`, `src/components/graph/graph.css`, `src/lib/sessionGraphQuery.ts`, `src/lib/sessionGraphVisual.ts`.
- **Tests:** `tests/sessionGraphQuery.test.ts`, `tests/sessionGraphVisual.test.ts`.

### Node inspector and context menu
- **What it does:** Clicking a node opens `NodeInspectorPanel`; right-clicking opens `NodeContextMenu`.
- **Works like this:** Both expose open terminal, open in split (when supported), send direct message (`send_local_session_message`), spawn worker for leader (`spawn_graph_worker`, using `exact_preset_id` so the selected account is honored), confirm/assign leader (`set_session_leader`), stop reporting (`reset_session_leader` or pin independent), toggle `keepAwake`, sleep/wake, and close session. Optional `onOpenLeaderPicker` hooks into `LeaderPicker` in the sidebar.
- **Code:** `src/components/graph/NodeInspectorPanel.tsx`, `src/components/graph/NodeContextMenu.tsx`, `src/components/team/LeaderPicker.tsx`, `src/components/team/SidebarHierarchyMarks.tsx`, `src/lib/sessionGraphApi.ts`.
- **Tests:** none.

### Activity feed
- **What it does:** Side drawer (`ActivityFeedPanel`) toggled from the toolbar showing recent direct inter-session messages with status (delivered/failed), sender, recipient, preview, and relative timestamp.
- **Works like this:** Displays up to `MAX_FEED_ITEMS` (`60`) entries from `snapshot.recent`. Clicking an item selects and focuses the target (or sender) node on the canvas.
- **Code:** `src/components/graph/ActivityFeedPanel.tsx`, `src/components/graph/relativeTime.ts`.
- **Tests:** none.

## Commands and events

| Name | What it does |
| --- | --- |
| `get_session_graph` | Tauri command: returns `SessionGraphSnapshot` (`nodes`, `links`, `recent`, `updatedAt`). |
| `set_session_leader` | Tauri command: pins `leaderId` (or `null` for independent); rejects cycles and self-leaders. |
| `reset_session_leader` | Tauri command: removes explicit leader pin so inference resumes. |
| `clear_session_graph_history` | Tauri command: clears `links` and `recent` while keeping explicit leader pins. |
| `send_local_session_message` | Tauri command: sends a direct message via `TeamHub`. |
| `spawn_graph_worker` | Tauri command: spawns a worker for `leaderSessionId` using exact account preset. |
| `session-graph-updated` | Event: emits `SessionGraphSnapshot` on hierarchy or message history changes. |
| `team-local-message` | Event: emits `LocalMessageEvent` driving live pulses, queued rings, and failure flashes. |
| `velox graph` | CLI: prints the session graph snapshot. |
| `velox lead` | CLI: pins a leader for one or more sessions. |
| `velox unlead` | CLI: pins independent or resets to `--auto`. |
| `session_graph` | MCP tool: returns the session graph snapshot. |
| `session_set_leader` | MCP tool: pins a leader, `none`, or `auto` for a session. |

## Limits and gotchas
- **History cap:** `SessionGraphStore` retains at most `100` recent messages on disk, and `ActivityFeedPanel` renders at most `60`.
- **Closed sessions pruned:** `prune_to_existing` removes explicit pins, links, and recent messages referencing sessions that no longer exist.
- **Explicit pins survive Clear History:** `clear_session_graph_history` clears `links` and `recent` but deliberately keeps explicit leader/independent pins intact.
- **No React UI tests:** The graph components under `src/components/graph/` rely on backend tests in `src-tauri/src/team/graph.rs`, frontend unit tests for the pure graph modules (`tests/sessionGraph.test.ts`, `tests/sessionGraphQuery.test.ts`, `tests/sessionGraphVisual.test.ts`, `tests/sessionHierarchy.test.ts`), and typechecking; there are no component/UI tests.
- **Dev preview overrides:** `SessionGraphView` checks `?graphStress=36` / `?graphEmpty=1` via `src/lib/sessionGraphMock.ts` in dev builds only (`import.meta.env.DEV`).
