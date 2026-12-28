# HUD / CINEMA mode

Optional full-window telemetry overlay ("show-off mode") with a 3D WebGL2 hero stage, live Claude transcript metrics, process-tree CPU %, event log, ticker, and a cinema toggle that hides surrounding chrome.

## Features

### HUD overlay and lazy loading
- **What it does:** Wraps the live terminal (`SplitView`) without re-parenting it; CSS under `[data-hud-mode]` moves the terminal into the HUD frame slot. Toggle from the title bar ScanEye button or `Ctrl+Shift+E`. Includes a `FOCUS` button to expand the terminal frame and a `CINEMA` button in the top strip to drop side framing.
- **Works like this:**
  - Off by default. Preference persists in `localStorage` under `velox.hudMode` (`"1"` / `"0"`).
  - Lazy-loaded by `src/App.tsx` only while enabled. Exiting keeps it mounted for a `400 ms` fade (`HUD_EXIT_MS`).
  - Automatically collapses the sidebar while on and restores the prior sidebar state when turned off.
  - Boot sequence lasts `850 ms` (`BOOT_MS`). `TURN COMPLETE` banners display for `1600 ms` (`BANNER_MS`). Panel border flicker pulses last `380 ms` (`PULSE_MS`).
  - Panels throttle incoming updates to `4 Hz` (`PANEL_THROTTLE_MS = 250 ms`).
  - Panels: `TopStrip`, `LeftStatColumn`, `KpiRow`, `SessionRouter`, `QuotaGauges`, `EvidenceMatrix`, `Handoffs`, `Throughput`, `ToolCodePanel`, `EventLog`, `Ticker`, and `CalloutLayer`.
- **Code:** `src/hud/HudMode.tsx`, `src/hud/hudPref.ts`, `src/hud/hud.css`, `src/hud/hudChrome.css`, `src/hud/panels/*.tsx`, `src/hud/shell/Callouts.tsx`.
- **Tests:** `tests/hudMode.test.ts`, `tests/hudPanels.test.ts`.

### 3D hero WebGL2 stage and director
- **What it does:** Full-bleed WebGL2 canvas driven by a dedicated worker (`OffscreenCanvas`) displaying 9 rotating 3D scenes with post-FX (ACES Filmic tone mapping, FXAA), interactive orbit/pan/zoom (6 s idle ease-back), ~3 s camera shot impulses, projected 2D callout anchors, and iris/glitch/zoom transitions.
- **Works like this:**
  - Scenes in `src/hud/hero/scenes/index.ts`: `loom`, `constellation`, `orbital`, `mono`, `cascade`, `torus`, `pipeline`, `city`, `sphere`.
  - Auto-rotates every `9_000–12_000 ms` when unpinned without repeating the previous scene.
  - Transition durations: `iris` `600 ms`, `glitch` `280 ms`, `zoom` `460 ms`.
  - Adaptive quality starts at tier `3`, DPR capped at `2.0` (`DPR_STEPS`: `0.75, 1.0, 1.25, 1.5, 1.75, 2.0`). Steps down if frame EMA exceeds `1.25 × 16.67 ms` for `2000 ms`; steps up if below `0.6 × 16.67 ms` for `5000 ms`.
  - Mode from `useHeroMode`: `live` (focused), `slow` (unfocused, capped to `30 fps`), `paused` (hidden).
  - Resize debounced `80 ms`; signals throttled to `<= 10 Hz` (`100 ms`); callouts posted every `50 ms`; stats posted every `500 ms`.
  - Event punches last `250 ms` (exposure/chroma/FOV boost); blips last `140 ms`.
- **Code:** `src/hud/hero/HudHero.tsx`, `src/hud/hero/worker.ts`, `src/hud/hero/engine/director.ts`, `src/hud/hero/engine/schedule.ts`, `src/hud/hero/engine/camera.ts`, `src/hud/hero/engine/postFx.ts`, `src/hud/hero/scenes/index.ts`, `src/hud/shell/useHeroMode.ts`, `src/hud/shell/frameLoop.ts`.
- **Tests:** `tests/hudCamera.test.ts`, `tests/hudDirector.test.ts`.

### Live transcript metrics and API-equivalent cost
- **What it does:** Polls backend metrics every `2000 ms` while HUD is open, computing per-session Claude model, last-turn token usage, context size, output tokens/min, tool calls/min, cache hit ratio, recent tool calls, turn durations, touched files, git branch, API-equivalent USD cost today, and process-tree CPU %.
- **Works like this:**
  - `src-tauri/src/hud/mod.rs` reads only the last `256 KiB` (`TAIL_BYTES`) of each Claude transcript for live figures, deduplicating repeated `message.id` and `tool_use.id` entries and skipping sidechains for rates/tools.
  - Rate window: `5 minutes` (`RATE_WINDOW_SECS = 300`). Caps: `24` recent tools, `12` turn durations, `40` unique touched files (basenames only), `40` chars per sanitized tool target.
  - `CostAccumulator` incrementally reads up to `8 MiB` (`COST_CHUNK_BYTES`) of appended complete lines per poll (including sidechains, since subagent turns are billed). Resets at local midnight.
  - `src-tauri/src/hud/pricing.rs` prices known Claude model families (`fable`/`mythos`, `opus`, `sonnet`, `haiku`), handling 5m vs 1h cache writes and Haiku 5.5's 100k prompt threshold. Unknown models return `None`.
  - Process-tree CPU % refreshes all processes once per poll via `sysinfo` and sums each awake session's descendant tree divided by CPU core count (`0..100`).
  - `useHudData` also subscribes to `session-graph-updated`, `team-local-message`, `spawn-requests-updated`, and PTY byte lengths (no content), rebuilding `HudSignals` every `250 ms`.
- **Code:** `src-tauri/src/hud/mod.rs`, `src-tauri/src/hud/pricing.rs`, `src-tauri/src/commands/hud.rs`, `src/hud/data/useHudData.ts`, `src/hud/data/metrics.ts`, `src/hud/data/signals.ts`, `src/hud/data/events.ts`, `src/hud/data/throughput.ts`.
- **Tests:** `tests/hudSignals.test.ts`, Rust unit tests in `src-tauri/src/hud/mod.rs` and `src-tauri/src/hud/pricing.rs` (using `tests/fixtures/hud/claude-transcript.jsonl`).

## Commands and events

| Name | Description |
|---|---|
| `get_hud_metrics` | Tauri command returning `HudMetrics` (per-session transcript stats + process-tree CPU %) for the requested `sessionIds`. |
| `useHudData` | React hook managing metrics polling, graph/message/spawn subscriptions, PTY byte metering, and 4 Hz signal flushing. |
| `useHeroMode` | React hook returning `"live" \| "slow" \| "paused"` from document visibility and focus. |

## Limits and gotchas
- Transcript metrics (tokens, model, tools, cost, branch, files) are implemented only for Claude sessions (`is_claude`). Other agents still report process-tree CPU % when awake.
- `pricing.rs` is a static table verified `2026-12-20`; new model versions return `None` until added.
- `turnsToday` in `useHudData` is an in-memory counter from observed `turn-complete` transitions during the current HUD session (not persisted across reload or toggle off/on).
- `HudHero` requires `OffscreenCanvas.transferControlToOffscreen()`. If transfer fails, it logs to console and renders no 3D canvas.
- MSAA is disabled (`maxMsaaSamples = 0`) in favor of final-pass FXAA to keep additive-curve scenes at or above 60 fps.
- Shortcut `Ctrl+Shift+E` is reserved in `src/lib/shortcuts.ts` so xterm does not forward it to the agent.
