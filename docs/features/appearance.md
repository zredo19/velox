# Appearance

Visual themes, animated canvas backgrounds, light/dark color mode, decorative frame pacing, custom title bar, UI language, and the searchable Settings modal.

## Features

### Themes and light/dark mode
- **What it does:** Lets the user pick one of 16 theme options (`auto` plus 15 named palettes) and switch between dark and light mode. Accessible from the title bar Sun/Moon button (`Ctrl+Shift+L`), the overflow "More" menu, the Theme Picker modal (`Ctrl+Shift+T`), or Settings → Appearance.
- **Works like this:**
  - `auto` maps the active session's agent kind (`claude`, `agy`, `codex`, `opencode`) to its matching theme; unknown agents fall back to `default`.
  - Custom themes: `aurora`, `obsidian`, `alabaster`, `tokyo-night`, `catppuccin`, `synthwave`, `nord`, `dracula`, `gruvbox`, `matrix`, `default`. Agent themes: `claude`, `agy`, `codex`, `opencode`.
  - Theme selection writes `data-agent-theme` and `data-color-mode` (plus `.dark` / `.light` classes) on the document root.
  - The Theme Picker supports filtering by `all`, `dark`, `light`, `animated`, and `favorites`, plus live hover previews that mutate root DOM attributes without triggering React re-renders and roll back on mouse-leave or unmount.
  - Favorites persist in `localStorage` under `velox.favoriteThemes`. Theme preference persists under `velox.themePreference` (default `"auto"`). Color mode persists under `velox.colorMode` (default `"dark"`).
  - Contrast contracts enforce WCAG AA (4.5:1 for body text tokens, 3:1 for faint text on raised cards) across all 15 themes in both modes.
- **Code:** `src/themes/registry.ts`, `src/themes/types.ts`, `src/themes/contrast.ts`, `src/lib/themePickerState.ts`, `src/lib/themePreview.ts`, `src/components/ThemePickerModal.tsx`, `src/App.tsx`.
- **Tests:** `tests/themes.test.ts`, `tests/themeContrast.test.ts`, `tests/themePickerState.test.ts`, `tests/lightChrome.test.ts`.

### Animated backgrounds and frame budget
- **What it does:** Renders a 4-layer animated canvas scene behind both the terminal and the glass sidebar (a thin veil with a sheen and a lit rim, never `backdrop-filter`; dialogs share the recipe over a blurred scrim, and the scene pauses while one is open, see `src/lib/scrim.ts`) for themes with `hasScene: true`. Static themes (`default` and `alabaster`) render no canvas.
- **Works like this:**
  - Uses a Web Worker with `OffscreenCanvas` (`transferControlToOffscreen`) when available so frame rendering never blocks xterm on the main thread; falls back to the main thread if worker creation fails.
  - Theme switches hot-swap inside the existing worker rather than respawning it.
  - DPR is capped at `1.25`. Subsequent resizes are debounced by `80 ms`.
  - Frame pacing modes:
    - `live` (window focused): `requestAnimationFrame` aligned to an integer vsync stride matching the scene's highest layer `fps` (default target `60`, clamped up to `240`, `FRAME_SLACK_MS = 4`).
    - `slow` (window unfocused): `2 fps` (`SLOW_TICK_MS = 500 ms`). Drops to `paused` after `15_000 ms` without focus; hovering the window wakes it back to `slow`.
    - `paused` (hidden/minimized): stops loop completely (0% CPU/GPU).
  - Ignores `prefers-reduced-motion` intentionally; the `animatedBackgrounds` config flag is the single switch.
  - Shared decorative beat clock (`DECOR_FPS = 72`) synchronizes working icons and wallpaper via `decorBeat`, `onDecorBeat`, `decorPhase`, and `sceneBeat`. The browser redraws the whole window for every frame of any animation, so each one asks for as few as it can show: working icons `72` fps, emblem `36`, calm sky and mascot `18` (a crossing meteor gets all `72`), pulsing dots `12` (`--animate-pulse`), music bars about `22` (`velox-eq-bar`).
  - Scene intensity (`subtle`, `balanced`, `vivid`, default `"balanced"`, stored in `velox.sceneIntensity`) sets CSS opacity variables `--velox-scene-opacity` and `--velox-emblem-opacity` (`subtle`: `0.7`/`0.3`, `balanced`: `1`/`0.55`, `vivid`: `1`/`1`).
  - Receives throttled ambient signals (`working`, `blocked`, `idle`, `musicPlaying`, `palette`) via `src/themes/ambientBridge.ts`.
  - Registered scenes in `src/themes/sceneFactories.ts`: `agy`, `claude`, `codex`, `opencode`, `aurora`, `tokyo-night`, `catppuccin`, `synthwave`, `nord`, `dracula`, `gruvbox`, `matrix`, `obsidian`.
- **Settings:** `animatedBackgrounds` (bool, default `true`), `fontFamily` (string, default `"'JetBrains Mono', 'Cascadia Code', 'Cascadia Mono', Consolas, monospace"`), `fontSize` (u16, default `13`).
- **Code:** `src/themes/ThemeBackground.tsx`, `src/themes/sceneWorker.ts`, `src/themes/sceneWorkerProtocol.ts`, `src/themes/sceneFactories.ts`, `src/themes/sceneIntensity.ts`, `src/themes/shared/sceneLoop.ts`, `src/themes/ambientBridge.ts`, `src/lib/decorClock.ts`.
- **Tests:** `tests/aurora.test.ts`, `tests/daySky.test.ts`, `tests/decorClock.test.ts`, `tests/skyDrift.test.ts`, `tests/quietMascots.test.ts`, `tests/visualOverhaul.test.ts`.

### Title bar
- **What it does:** Frameless custom window chrome (`decorations: false` in `src-tauri/tauri.conf.json`) with drag region, double-click maximize, active session breadcrumb (with copy-path button and task title), RAM+MCP pill, usage meters, Flow/Spotify triggers, Changes/Browser/Connectors/Mobile slots (collapsing into the "More" menu below `1024px`), Team status badge when enabled, Auto orchestrator toggle, Light/Dark toggle, HUD toggle, Settings button, and native minimize/maximize/close buttons.
- **Works like this:** Tracks maximized state via `getCurrentWindow().isMaximized()` and debounces resize updates by `100 ms`. Shows a warning pill whenever any peer has mutual `fullControlPeers` enabled; short of room, it shrinks to its icon before anything is clipped.
- **Code:** `src/components/TitleBar.tsx`, `src/components/Sidebar.tsx`.
- **Tests:** `tests/sidebarFooterState.test.ts`, `tests/sidebarRowLayout.test.ts`.

### Language and i18n
- **What it does:** Switches UI language between `auto`, `en` (English), and `es` (Español) instantly from Settings → General (`LanguagePicker`).
- **Works like this:** English (`src/i18n/en.ts`) is the key source; Spanish (`src/i18n/es.ts`) must cover every key at compile time. `auto` maps any system language starting with `es` to Spanish, everything else to English. Persists under `velox.locale` and updates `document.documentElement.lang`. Formats `{name}` placeholders without external libraries.
- **Code:** `src/i18n/index.ts`, `src/i18n/core.ts`, `src/i18n/en.ts`, `src/i18n/es.ts`, `src/components/LanguagePicker.tsx`.
- **Tests:** `tests/i18n.test.ts`.

### Settings window, search, and portable backup
- **What it does:** Modal (`Ctrl+,`) with 9 sections: `general`, `appearance`, `sessions`, `mcp`, `team`, `mobile`, `usage`, `shortcuts`, `about`. Includes live cross-section search, keyboard navigation, and secret-free JSON export/import.
- **Works like this:**
  - `SETTINGS_INDEX` indexes every setting with i18n title/description keys and bilingual keywords. `filterSettings` normalizes diacritics (NFD), requires all whitespace-separated tokens to match, and ranks title exact (`+100`), prefix (`+70`), substring (`+45`), token in title (`+20`), section (`+10`), description (`+8`), keywords (`+4`).
  - Also hosts the Agent Crew pixel-art sidebar footer toggle (`velox.showAgentCrew`, default `true`), terminal font presets (`JetBrains Mono`, `Cascadia Code`, `Fira Code`, `Consolas`) and size (`10`–`20`), scrollback presets (`1`/`2`/`4`/`8 MB`), and `KeepAwakeSettings`.
  - Export produces `velox-settings.json` (`format: "velox-settings"`, `version: 1`), deliberately omitting secrets, device keys, `usage.sources`, `team.peers`, mobile pairing data, `recentDirs`, `workspaces`, and `mcpBackendsPath`.
  - Import validates every field type and numeric range (`scrollbackBytes` 256 KB–32 MB, `autoHibernateMinutes` 0–1440, `mcpGatewayPort` 1024–65535, `fontSize` 10–20, `usage.refreshMinutes` 1–120, `warnPercent` 10–99, `criticalPercent` 10–100, `orchestration.maxSpawned` 1–20, `maxWorkersPerTask` 1–20, `relayTokens` 0–2,000,000).
- **Code:** `src/components/SettingsModal.tsx`, `src/components/settings/SettingsSearchResults.tsx`, `src/components/settings/AboutSettingsSection.tsx`, `src/components/settings/KeepAwakeSettings.tsx`, `src/components/settings/SettingRow.tsx`, `src/lib/settingsSearch.ts`, `src/lib/agentCrewPref.ts`, `src-tauri/src/commands/system.rs`.
- **Tests:** `tests/settingsSearch.test.ts`, `tests/keepAwake.test.ts`.

## Commands and events

| Name | Description |
|---|---|
| `get_config` | Returns the current `VeloxConfig` loaded from `%APPDATA%/velox/config.toml`. |
| `update_config` | Persists `VeloxConfig` atomically and live-applies `team` and `mobile` config changes. |
| `get_telemetry` | Samples RAM for app, sessions, and MCP backends and updates session RAM telemetry. |
| `telemetry-updated` | Emitted every 6 s when rounded RAM or session counts change. |
| `mcp-updated` | Emitted on gateway start, after MCP/connector mutations, and every 6 s when MCP status or 10 s countdown bucket changes. |
| `setLocalePreference` | Hook/store helper updating `velox.locale` and re-rendering `useT()` subscribers. |
| `useT` | React hook returning `t(key, vars)` subscribed to locale changes. |
| `useLocalePreference` | React hook returning `"auto" \| "en" \| "es"`. |
| `useShowAgentCrew` | React hook returning whether the sidebar AgentCrew footer is enabled. |

## Limits and gotchas
- Animated backgrounds deliberately ignore OS `prefers-reduced-motion` because Windows reports it when visual effects are turned off for performance.
- In `ThemePickerModal`, `auto` previews using whatever resolved theme is currently on the root element (falling back to `claude`).
- `SettingsModal` only lists 9 sections; there is a placeholder comment for a Connectors nav item, which is not mounted there.
- `update_config` persists TOML atomically via a temp file and rename; corrupt `config.toml` files return in-memory defaults without overwriting the file on disk.
- Config keys for appearance and general settings in `VeloxConfig` (`src-tauri/src/domain/config.rs`): `animatedBackgrounds`, `fontFamily`, `fontSize`, `completionSound`, `completionSoundId`, `completionSoundVolume`, `customCompletionSoundName`, `notifications`, `defaultCwd`. Theme, color mode, scene intensity, locale, favorite themes, and Agent Crew live in `localStorage` instead of `config.toml`.
