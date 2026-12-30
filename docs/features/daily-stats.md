# Daily stats

Tracks per-day agent working time, peak concurrent working agents, unique sessions opened, Flow focus time, music time, and blocked (waiting-on-user) transitions, presented in the "Your day" modal.

## Features

### Your day modal and live recorder
- **What it does:** Displays today's totals and a recent-days bar chart switchable between `agentWorkingMs`, `flowFocusMs`, and `musicMs`. Opened with `Ctrl+Shift+Y` (reserved in `src/lib/shortcuts.ts`) or from the Usage modal button.
- **Works like this:**
  - `DailyStatsHost` mounts at app root, starts the recorder, and forwards Flow focus and playback state via `syncFlowSignals`.
  - The recorder subscribes to `src/lib/ambient.ts` for `agents` (activity map) and `musicPlaying`.
  - Tracks per local calendar day (`YYYY-MM-DD`):
    - `agentWorkingMs`: summed across all working sessions (e.g. 2 agents × 10 min = 20 min).
    - `peakConcurrent`: highest simultaneous working count.
    - `sessionsOpened`: unique active session IDs seen that day (`seenSessionIds` prevents double-counting across restarts).
    - `flowFocusMs`: time with an active Flow focus timer.
    - `musicMs`: time with Spotify or Flow music playing.
    - `blockedCount`: transitions into `"blocked"` (waiting on user).
  - Persists to `localStorage` under `velox.dailyStats.v1` (`version: 1`) every `30 s` (`PERSIST_INTERVAL_MS`) and on unload; while open and visible, `DailyStatsModal` refreshes projected live counters every `15 s`.
  - Retention: `30` days (`DAILY_STATS_RETENTION_DAYS`).
  - Crash/sleep recovery: saves an `open` checkpoint (`at`, `workingCount`, `focusActive`, `musicPlaying`) while signals are active and clears it on clean close. Unclosed gaps are capped at `5 min` (`MAX_RECOVERY_GAP_MS`).
  - Bar chart Y-axis uses nice ceiling steps: `10m`, `30m`, `1h`, `2h`, `4h`, `6h`, `8h`, `12h`, `16h`, `24h` (then multiples of `4h`).
- **Code:** `src/lib/dailyStats.ts`, `src/lib/dailyStatsRecorder.ts`, `src/components/DailyStatsModal.tsx`.
- **Tests:** `tests/dailyStats.test.ts`.

## Commands and events

| Name | Description |
|---|---|
| `useDailyStatsOpen` | React hook tracking whether the Daily Stats modal is open. |
| `useDailyStatsState` | React hook subscribed to the live `DailyStatsState`. |
| `syncFlowSignals` | Recorder entry point called by `DailyStatsHost` when Flow focus or playback changes. |
| `startDailyStatsRecorder` | Initializes storage hydration, ambient subscription, periodic persist, and unload handler. |
| `toggleDailyStats` / `closeDailyStats` | Shared visibility toggles used by `Ctrl+Shift+Y` and the Usage modal. |

No Tauri commands, backend events, CLI commands, MCP tools, or `config.toml` keys belong to this area.

## Limits and gotchas
- All data lives in `localStorage` (`velox.dailyStats.v1`), so clearing WebView storage or switching machines does not carry history over.
- No server-side or transcript-based backfill exists: only time observed while Velox is running is recorded, and recovery after sleep/crash caps at `5 minutes`.
- There is no export/import path for daily stats; the portable JSON backup in Settings → About does not include them.
