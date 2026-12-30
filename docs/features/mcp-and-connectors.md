# MCP and Connectors

Runs shared stdio MCP servers once behind an embedded scale-to-zero HTTP gateway, wraps per-tab Claude Code stdio servers behind the same gateway, and manages one-click connectors (catalog, custom, imported, and official MCP Registry) with secrets kept in the Windows Credential Manager.

## Features

### Embedded Lazy MCP Gateway
- **What it does:** Exposes configured stdio MCP backends and built-in in-process servers (such as `velox-team`) over Streamable HTTP on `127.0.0.1:<port>`. Starts backends on first request, caches discovery responses, and terminates idle child trees to return them to 0 MB RAM.
- **Works like this:** On startup (when `mcpGatewayEnabled` is true), `McpGatewayManager::start` binds `127.0.0.1:<mcpGatewayPort>` (default `43111`). If the port is already bound (`AddrInUse`), it enters read-only `ExternalAttached` mode and does not serve tabs or connectors. Otherwise it enters `Embedded` mode, registers builtins before stdio backends, and starts a reaper ticking every 5 s.
  - Backends are loaded from `backends.json` (`defaultIdleMs` `120000` ms, `defaultTimeoutMs` `120000` ms; `idleMs: 0` disables idle reaping; minimum request timeout `1000` ms; handshake/list cap `120` s).
  - Each process gets one `initialize` handshake (fallback protocol `2024-11-05`). Later client `initialize` calls reuse that response.
  - Cached methods: `initialize`, `tools/list`, `resources/list`, `resources/templates/list`, `prompts/list`, and `server/discover` (first page only; paginated calls with `params.cursor` bypass cache). Cache lives in `%APPDATA%\velox\mcp-schema-cache.json`, keyed by backend name and a short SHA-256 fingerprint of command, args, and cwd. `notifications/*/list_changed` invalidates matching lists and bumps `cache_epoch`.
  - Server-to-client requests (except `ping`) return JSON-RPC `-32601` (Method not found) because one process serves multiple clients.
  - On timeout, the gateway sends `notifications/cancelled` and fails only that request while keeping the shared process alive.
  - Spawned child processes use `CREATE_NO_WINDOW` and a Windows Job Object so sleeping or closing kills the entire process tree.
  - `${secret:<name>}` references in `env` are resolved from the Windows Credential Manager at spawn time only. `${VAR}` in `args` expands from Velox's own environment only, never from `config.env`, keeping secrets out of argv.
  - Emits `mcp-updated` on startup, manual sleep, backend reload, and every 6 s tick only when a display-relevant fingerprint changes (idle countdown bucketed to 10 s).
- **Settings:** `mcpGatewayEnabled` (default `true`), `mcpGatewayPort` (default `43111`), `mcpBackendsPath` (default `D:\Workspace\lazy-mcp-gateway\backends.json` if it exists, else `%APPDATA%\velox\mcp-backends.json`).
- **Code:** `src-tauri/src/mcp/gateway.rs`, `src-tauri/src/mcp/backend.rs`, `src-tauri/src/mcp/config.rs`, `src-tauri/src/mcp/builtin.rs`, `src-tauri/src/commands/mcp.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/domain/config.rs`.
- **Tests:** unit tests in `src-tauri/src/mcp/gateway.rs`, `src-tauri/src/mcp/backend.rs`, `src-tauri/src/mcp/config.rs`.

### Per-Tab Lazy MCP Servers
- **What it does:** Intercepts user-scope stdio MCP servers from a Claude Code config for each Velox tab so they start on first tool call instead of booting with every session, and stop when idle or when the tab sleeps or closes.
- **Works like this:** `McpGatewayManager::begin_session` reads the tab's Claude config without modifying it. If the gateway is serving (waits up to 3 s at startup), it builds a `--mcp-config` JSON file pointing each eligible server at `http://127.0.0.1:<port>/session/<sessionId>/mcp/<name>`.
  - Skips remote servers, names with characters outside `[A-Za-z0-9_-]`, and servers reserved in project/local `.mcp.json` or `disabledMcpServers`.
  - Defaults: `SESSION_IDLE_MS` `300000` ms (5 min), `STATEFUL_IDLE_MS` `1800000` ms (30 min, when `backends.json` keeps the same server at `idleMs: 0`), `SESSION_TIMEOUT_MS` `21600000` ms (6 h).
  - Single-client backends forward `notifications/cancelled` to the running process.
  - Per-session schema caches live in `%APPDATA%\velox\mcp-session-cache/` and files older than 30 days are pruned on gateway start.
  - `end_session` stops and removes all backends for that tab.
- **Code:** `src-tauri/src/mcp/session_servers.rs`, `src-tauri/src/mcp/gateway.rs`.
- **Tests:** unit tests in `src-tauri/src/mcp/session_servers.rs`.

### MCP Drawer and Sharing Claude Stdio Servers
- **What it does:** Slide-over drawer showing gateway mode, listen address, total/app/agents/MCP RAM breakdown bar, active vs sleeping sessions and backends, per-backend idle countdown, sleep buttons, and detected Claude Code stdio servers with Share/Restore controls. Open with `Ctrl+Shift+M`.
- **Works like this:** `SharedStdioSection` lists user-scope stdio servers from `~/.claude.json` and every `~/.claude-<profile>/.claude.json`. Local servers show estimated running instance count and tree RAM (matching command lines and excluding gateway PIDs). Sharing requires an explicit two-step confirmation:
  1. Backs up the agent config as `<file>.velox-backup-YYYYMMDD-HHMMSS`.
  2. Records the original entry in `%APPDATA%\velox\mcp-shared.json`.
  3. Adds the backend to `backends.json` (reusing an identical existing backend or suffixing `-2`, `-3`, ...).
  4. Rewrites the agent entry atomically to `{"type":"http","url":"http://127.0.0.1:<port>/mcp/<backend>","timeout":130000}` and reloads backends.
  Restoring reverses the rewrite only if the entry still points at the gateway, and removes Velox-created backends once unused.
- **Code:** `src/components/McpDrawer.tsx`, `src/components/mcp/SharedStdioSection.tsx`, `src/lib/sharedMcp.ts`, `src-tauri/src/mcp/share.rs`, `src-tauri/src/commands/mcp.rs`.
- **Tests:** `tests/sharedMcp.test.ts`; unit tests in `src-tauri/src/mcp/share.rs`.

### Connectors Hub
- **What it does:** Near full-screen hub to browse, search, connect, test, inspect, and manage MCP integrations across detected agents. Open with `Ctrl+Shift+K`, the Command Palette, the title-bar button, or the `velox:open-connectors` window event. Inside the hub, `/` or `Ctrl+F` focuses search and `Escape` steps back one layer at a time.
- **Works like this:** Built-in catalog in `src-tauri/src/connectors/catalog.json` holds 60 connectors (11 featured) across 13 populated categories (`data`, `docs`, `cloud`, `code`, `search`, `web`, `ai`, `projects`, `finance`, `design`, `productivity`, `browser`, `communication`; `custom` is for user-defined/imported/registry entries) and 8 curated packs (`web-dev`, `data`, `product`, `research`, `design`, `devops`, `payments`, `agent-boost`).
  - Built-in connectors use only `npx` or `uvx`; remote ones bridge through `mcp-remote` (`oauth` timeout `300000` ms, default timeout `120000` ms, idle `120000` ms).
  - Enabling a connector validates fields (max 8192 chars, single-line, folder must exist), stores secrets in Windows Credential Manager, writes the backend to `backends.json` using `${secret:...}` references, records every write in `%APPDATA%\velox\connectors.json`, and registers the gateway URL in chosen targets without overwriting existing user entries:
    - `claude` (`~/.claude.json`) and `claude:<profile>` (`~/.claude-<p>/.claude.json`): `mcpServers.<id> = {"type":"http","url":...}`
    - `antigravity` (`~/.gemini/config/mcp_config.json`, `~/.gemini/antigravity-cli/mcp_config.json`, and profile configs): `mcpServers.<id> = {"serverUrl":...}`
    - `codex` (`~/.codex/config.toml`): `[mcp_servers.<id>] url = ...`
    - `opencode` (`~/.config/opencode/opencode.json` or `.jsonc`): v2 `mcp.servers.<id> = {"type":"remote","url":...,"oauth":false}` or v1 `mcp.<id> = {"type":"remote","url":...,"enabled":true}`
  - Connector detail page has four tabs: Overview, Tools (playground), Logs, and Settings.
  - Testing runs `tools/list`: with form `fields` it spawns a throwaway in-memory backend (timeout `config.timeout_ms + 10_000`: 130 s default, 310 s OAuth); without `fields` it calls the running gateway (330 s timeout).
  - Links (`open_connector_link`) only open `https://` URLs from the catalog via `explorer.exe`.
  - Disabling removes only entries that still match what Velox wrote, deletes the backend if unchanged, and optionally deletes stored secrets.
- **Code:** `src/components/connectors/ConnectorsHost.tsx`, `src/components/connectors/ConnectorsHub.tsx`, `src/components/connectors/ConnectorDetail.tsx`, `src/components/connectors/attentionStore.ts`, `src/lib/connectors.ts`, `src/lib/connectorsApi.ts`, `src/lib/connectorsTypes.ts`, `src-tauri/src/connectors/catalog.rs`, `src-tauri/src/connectors/catalog.json`, `src-tauri/src/connectors/manager.rs`, `src-tauri/src/connectors/targets.rs`, `src-tauri/src/commands/connectors.rs`.
- **Tests:** `tests/connectors.test.ts`, `tests/connectorsCatalog.test.ts`, `tests/connectorsDetail.test.ts`, `tests/connectorsHub.test.ts`; unit tests in `src-tauri/src/connectors/catalog.rs`, `src-tauri/src/connectors/manager.rs`, `src-tauri/src/connectors/targets.rs`.

### Custom Connectors, Claude Import, and MCP Registry
- **What it does:** Add a custom local command or remote `https://` / `http://localhost` MCP server, import existing MCP servers from Claude Code configs, or search and add servers from the official MCP Registry (`https://registry.modelcontextprotocol.io/v0.1`).
- **Works like this:**
  - Custom connectors validate name (<= 60 chars), single-line args (<= 4096 chars), env var names (<= 64 chars, `[A-Za-z_][A-Za-z0-9_]*`), and store entries in `connectors.json` (`custom`) with `origin: "custom"`. Removing requires disconnecting first and deletes stored secrets.
  - Import candidates list user-scope entries from Claude configs (skipping `velox-team` and gateway URLs) without exposing env values. Importing treats `${...}` values as literals and moves all other env values into Credential Manager, leaving the original Claude config untouched.
  - Registry search queries `version=latest` (12 s HTTP timeout, page limit `30`), filters out deprecated/deleted entries, caches up to `500` items in `%APPDATA%\velox\registry-cache.json` for offline browsing, and validates npm/PyPI/OCI/remote URLs strictly. Adding inserts the server disconnected (`origin: "registry"`). While searching in the hub, a 300 ms debounced registry peek shows extra result counts.
- **Code:** `src/components/connectors/CustomConnectorForm.tsx`, `src/components/connectors/ImportFromClaude.tsx`, `src/components/connectors/RegistryView.tsx`, `src-tauri/src/connectors/custom.rs`, `src-tauri/src/connectors/registry.rs`, `src-tauri/src/commands/connectors.rs`.
- **Tests:** `tests/connectorsRegistry.test.ts`; unit tests in `src-tauri/src/connectors/custom.rs`, `src-tauri/src/connectors/registry.rs`.

### Connector Runtime, Logs, Tools Playground, and Secrets
- **What it does:** Tracks live call counts, error counts, last latency, health (`unknown`, `ok`, `degraded`, `down`), and redacted stderr/lifecycle logs per backend; lets users list and invoke tools from the hub.
- **Works like this:**
  - `BackendStats` counts `tools/call` atomically without taking a lock on success. Health uses a rolling window of the last `20` tool calls.
  - Logs keep up to `500` lines per backend (`MAX_LINE_CHARS` `2000`, `MAX_ERROR_CHARS` `500`). Every log line, error, and tool result string is redacted longest-first against the running process's secrets, replaced with `••••`.
  - A single background emitter sleeps on a `Notify` (no polling), coalesces for 1 s, and emits `connector-runtime` only for connectors whose stats version moved.
  - Tools listing follows up to `20` pages (`TOOLS_LIST_TIMEOUT` `330` s) and caches in memory for 30 s. Tool calls use a hard `60` s deadline (`TOOL_CALL_TIMEOUT`). Text and raw outputs are each capped at `200` KiB; binary base64 payloads are replaced with size summaries.
  - Secrets are stored as Windows Credential Manager generic credentials named `velox/connector/<id>/<key>` (`CRED_PERSIST_LOCAL_MACHINE`), validated against that prefix and `< 200` chars.
- **Code:** `src/components/connectors/DetailToolsTab.tsx`, `src/components/connectors/DetailLogsTab.tsx`, `src/components/connectors/DetailOverviewTab.tsx`, `src/components/connectors/DetailSettingsTab.tsx`, `src-tauri/src/connectors/runtime.rs`, `src-tauri/src/connectors/tools.rs`, `src-tauri/src/connectors/secrets.rs`, `src-tauri/src/commands/connectors.rs`.
- **Tests:** unit tests in `src-tauri/src/connectors/runtime.rs`, `src-tauri/src/connectors/tools.rs`, `src-tauri/src/connectors/secrets.rs`, `src-tauri/src/commands/connectors.rs`.

## Commands and events

| Name | What it does |
| --- | --- |
| `get_mcp_status` | Tauri command returning `McpGatewaySnapshot`. |
| `sleep_mcp_backend` | Tauri command stopping one backend by label and emitting `mcp-updated`. |
| `sleep_all_mcps` | Tauri command stopping all shared and per-session backends and emitting `mcp-updated`. |
| `list_stdio_mcp_servers` | Tauri command listing local and shared stdio servers across Claude configs with RAM estimates. |
| `share_stdio_mcp_server` | Tauri command backing up a Claude config, adding the backend, rewriting the entry to HTTP, and reloading. |
| `restore_stdio_mcp_server` | Tauri command restoring the original Claude config entry and cleaning up unused Velox-created backends. |
| `list_connectors` | Tauri command returning catalog, custom entries, targets, packs, and runtime state; starts `connector-runtime` emitter. |
| `enable_connector` | Tauri command storing secrets, writing backend and agent config entries, and reloading the gateway. |
| `disable_connector` | Tauri command undoing `enable_connector` writes and optionally deleting stored secrets. |
| `test_connector` | Tauri command running `tools/list` via a throwaway backend (with `fields`) or via the gateway (without). |
| `open_connector_link` | Tauri command opening a catalog `https://` docs or field help URL in the default browser. |
| `add_custom_connector` | Tauri command adding a disconnected custom connector definition to `connectors.json`. |
| `remove_custom_connector` | Tauri command deleting a disconnected custom connector and its saved secrets. |
| `list_import_candidates` | Tauri command listing Claude Code MCP servers eligible for import (no env values). |
| `import_claude_mcp` | Tauri command importing a Claude Code MCP entry as a connector (`origin: "imported"`). |
| `list_connector_tools` | Tauri command fetching all `tools/list` pages (max 20, cached 30 s) for a connected connector. |
| `call_connector_tool` | Tauri command invoking one tool through the gateway playground (60 s deadline, 200 KiB cap). |
| `connector_logs` | Tauri command returning up to 500 redacted stderr/lifecycle log lines for a connector. |
| `restart_connector` | Tauri command sleeping a backend and waking it again in the background. |
| `search_connector_registry` | Tauri command searching the official MCP Registry with disk cache fallback. |
| `add_registry_connector` | Tauri command adding a registry server as a disconnected connector (`origin: "registry"`). |
| `mcp-updated` | Tauri event emitted with `McpGatewaySnapshot` on startup, sleep, reload, or 6 s fingerprint change. |
| `connector-runtime` | Tauri event emitted when a connector's stats version moves (throttled to 1 s). |
| `velox:open-connectors` | Window event opening the Connectors hub. |
| `GET /health` | Gateway HTTP route returning `{ ok: true, mode }`. |
| `GET /status` | Gateway HTTP route returning `McpGatewaySnapshot`. |
| `POST /mcp/{name}` | Gateway HTTP JSON-RPC route for builtins and shared backends (reads `x-velox-session` header). |
| `DELETE /mcp/{name}` | Gateway HTTP route returning `204 No Content`. |
| `POST /session/{session}/mcp/{name}` | Gateway HTTP JSON-RPC route for per-tab lazy MCP backends. |
| `DELETE /session/{session}/mcp/{name}` | Gateway HTTP route returning `204 No Content`. |
| `POST /hooks/{agent}` | Gateway HTTP route forwarding agent lifecycle hooks to `velox-team`. |
| `POST /admin/sleep/{name}` | Gateway HTTP route putting one backend to sleep. |
| `POST /admin/sleep-all` | Gateway HTTP route putting all backends to sleep. |
| `mcpGatewayEnabled` | Config key enabling the embedded gateway (default `true`). |
| `mcpGatewayPort` | Config key setting the gateway localhost port (default `43111`). |
| `mcpBackendsPath` | Config key setting the path to `backends.json`. |

## Limits and gotchas
- Connector operations (`enable_connector`, `share_stdio_mcp_server`, `list_connector_tools`, `call_connector_tool`, `restart_connector`) require `Embedded` gateway mode; they fail if another process already bound `mcpGatewayPort` (`ExternalAttached`).
- OpenCode configs containing JSONC comments cannot be edited automatically by `targets.rs` (`read_json_with_newline` rejects comments).
- `McpDrawer` is only synced with `velox-team`/gateway snapshots on the 6 s tick; per-tick idle countdown drift is bucketed to 10 s so React does not re-render every tick.
- Non-Windows builds fall back to an in-memory `MemorySecretStore` for connector secrets.
- `backends.json` changes in place are only picked up by `reload_backends` (called by share/restore/enable/disable), not by a filesystem watcher.
- Registry `search_connector_registry` runs as a 300 ms debounced peek whenever the hub search box is non-empty outside the Skills section, even if the user is browsing local catalog entries.
- `default_mcp_backends_path` hardcodes `D:\Workspace\lazy-mcp-gateway\backends.json` if that file exists on disk.
