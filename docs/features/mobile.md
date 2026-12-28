# Mobile

Access Velox sessions from a phone over LAN HTTP/WebSocket or remote peer-to-peer iroh (QUIC + relay), with one-time QR pairing, terminal mirroring, session creation/sleep/wake, attention notifications, and a standalone PWA frontend.

## Features

### Desktop mobile server (LAN) and remote access (iroh)
- **What it does:** Disabled by default (`mobile.enabled = false`). Configured in Settings → Mobile (also reachable via the title bar Smartphone icon). Shows server status, LAN URL, remote iroh status/EndpointId/relay, pairing QR + 8-character code, and paired phones with revoke controls.
- **Works like this:**
  - **LAN server** (`src-tauri/src/mobile/server.rs`, axum): Binds only to the PC's private IPv4 (default) or an explicit `bindHost`; refuses `0.0.0.0` / `::`. Default port `43140`. Retries bind/network detection every `30 s` (`RETRY_DELAY`). Serves only: `GET /` (redirects to `/mobile`), `GET /mobile` (`mobile.html`), `GET /assets/*`, `GET /mobile/*`, `POST /api/mobile/pair` (body limit `4 KiB`), `GET /api/mobile/ws` (auth timeout `5 s`).
  - **Remote endpoint** (`src-tauri/src/mobile/remote.rs`, iroh): Dedicated endpoint with its own secret key at `<config dir>/mobile_key` (separate from `team.key`). ALPN: `b"velox/mobile/1"`. Keep-alive `10 s`, max idle `30 s`, handshake timeout `15 s`, max simultaneous connections `32` (`MAX_REMOTE_CONNECTIONS`). Uses n0 default relays unless `mobile.relayUrl` is set.
  - **Session management** (`src-tauri/src/mobile/session.rs`): Same handler drives WebSocket and iroh. Handshake sends `hello`, `sessions`, `launchOptions`. Ping interval `20 s`, silence timeout `60 s`, outbound channel capacity `256`. Watches session changes every `1 s` while at least one phone is connected.
  - **Attention notifications** (`src-tauri/src/mobile/attention.rs`): Driven by vt100 screen classifier (`detect_screen_activity`). Sends `needsInput` on transition to `Blocked`, and `finished` on `Working` → `Idle` after at least `1500 ms` (`MIN_WORKING`). Per-`(sessionId, kind)` cooldown: `15 s` (`SAME_REASON_COOLDOWN`).
- **Settings:** `[mobile]` table in `config.toml` (`src-tauri/src/domain/config.rs`):
  - `enabled` (bool, default `false`)
  - `port` (u16, default `43140`)
  - `bindHost` (string, default `""` = auto LAN IPv4)
  - `machineName` (string, default `""` = PC name)
  - `remote` (bool, default `true`)
  - `webAppUrl` (string, default `""` = LAN URL served by this PC)
  - `relayUrl` (string, default `""` = n0 public relays)
- **Code:** `src-tauri/src/mobile/{mod,service,server,remote,session,protocol,devices,attention,mirror,backend}.rs`, `src-tauri/src/commands/mobile.rs`, `src/components/mobile/MobileSettingsSection.tsx`, `src/components/mobile/mobileApi.ts`, `src/components/mobile/mobileSettings.ts`.
- **Tests:** `src-tauri/src/mobile/server/tests.rs`, `src-tauri/src/mobile/server/tests/remote.rs`, `tests/mobileSettings.test.ts`.

### Pairing and device security
- **What it does:** One-time 8-character pairing code (no look-alike chars `0/O/1/I/L`) encoded into a QR code SVG. Paired phones receive a 256-bit random token shown once; revoking a device closes its open connections immediately.
- **Works like this:**
  - Persists devices in `%APPDATA%\velox\mobile-devices.json` with lowercase hex SHA-256 `tokenHash` (constant-time comparison) and optional `endpointId` for remote pairings.
  - Pairing code TTL: `5 min` (`PAIRING_CODE_TTL`). Rate limit: `5` attempts per `60 s` per IP (LAN) or EndpointId (iroh). Code invalidated after `10` total failures (`PAIR_MAX_FAILURES_PER_CODE`). Max `32` devices, max `64` chars per device name.
- **Code:** `src-tauri/src/mobile/devices.rs`.

### Wire protocol
- **What it does:** JSON frames over WebSocket or length-prefixed (4-byte big-endian) iroh streams. Protocol version `1`.
- **Works like this:**
  - Frame limits: max server frame `4 MiB`, max client frame `64 KiB`, max `sendPrompt.text` `16 KiB`, max decoded `input` `16 KiB`.
  - Server → phone messages: `hello`, `sessions`, `launchOptions`, `snapshot`, `output`, `resize`, `sessionGone`, `attention`, `result`, `error`.
  - Phone → server messages: `auth`, `subscribe`, `unsubscribe`, `input`, `sendPrompt`, `wake`, `sleep`, `createSession`.
  - iroh first frames: `pair` (replies `paired` or `pairError` with `badCode` / `expired` / `rateLimited` / `noPairing`, then closes) or `auth`.
  - `MobileSession` exposes cwd basename (`folder`) only—never full path, env, or pid.
- **Code:** `src-tauri/src/mobile/protocol.rs`, `src/mobile/protocol.ts`.
- **Tests:** `tests/mobile.test.ts`, Rust contract tests in `src-tauri/src/mobile/protocol.rs`.

### Phone PWA client and transport selection
- **What it does:** Mobile web UI with pairing view, sessions list, live terminal/reader view, new-session sheet, attention banner, settings sheet, and bilingual strings.
- **Works like this:**
  - Built in two modes: LAN-hosted (primary `local` WebSocket, optional `remote` iroh fallback when `pcEndpointId` is present) and hosted (`VITE_MOBILE_HOSTED === "1"`, `remote` iroh only).
  - Persistent phone iroh secret key is stored in `localStorage` under `velox.mobile.irohKey`.
  - WASM bindings live in `src/mobile/iroh/pkg` (generated, skipped here) and are built from `mobile-iroh/` via `scripts/build-mobile-iroh.ps1`.
- **Code:** `src/mobile/MobileApp.tsx`, `src/mobile/main.tsx`, `src/mobile/connection.ts`, `src/mobile/irohTransport.ts`, `src/mobile/readerMode.ts`, `src/mobile/helpers.ts`, `src/mobile/i18n.ts`, `src/mobile/i18nStrings.ts`, `src/mobile/mockServer.ts`, `src/mobile/components/*.tsx`, `scripts/build-mobile-iroh.ps1`.
- **Tests:** `tests/mobile.test.ts`, `tests/mobileIroh.test.ts`.

## Commands and events

| Name | Description |
|---|---|
| `get_mobile_status` | Returns `MobileStatus` (running state, LAN URL, remote iroh status, devices, connected IDs, `pairingExpired`). |
| `start_mobile_pairing` | Generates a new 8-char pairing code, URL, QR SVG, and expiry timestamp. |
| `revoke_mobile_device` | Deletes a paired device and disconnects its active sessions immediately. |
| `mobile-updated` | Emitted whenever `MobileStatus` changes. |

## Limits and gotchas
- `.github/workflows/deploy-mobile.yml` is currently **incomplete**: even though `src/mobile/` exists, its `Build mobile app` step intentionally exits `1` with `Mobile build command not defined yet (TODO Iturra).`
- `src/components/mobile/MobileSettingsSection.tsx` still has a `TODO(integration)` cast (`config?.mobile as Partial<MobileConfigV2>`) indicating `src/types/ipc.ts` lags behind `MobileConfigV2`.
- Legacy `[mobile]` keys from the removed Tailscale Serve integration (`tailscaleServe`, `serveHttpsPort`) are silently ignored on load.
- Local dev builds may report `assetsAvailable: false` when `dist/mobile.html` has not been built.
- Remote iroh mode requires the WASM client built by `scripts/build-mobile-iroh.ps1` (LLVM `clang`/`llvm-ar` + `wasm-bindgen-cli`).
