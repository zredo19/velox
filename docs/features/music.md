# Music

Built-in music panel with Spotify integration (zero-login Windows SMTC desktop sync, user-app Web Playback SDK mode, and legacy librespot), synchronized LRCLIB lyrics, album-art reactive backgrounds, and Flow generative focus music + internet radio.

## Features

### Spotify modes and playback routing
- **What it does:** Always-visible Spotify button in the title bar opens the Music popover (`FlowPanel`) with Spotify and Flow tabs. Shows live Now Playing, cover art, progress bar, transport controls, seek, volume, shuffle, playlists, tracks, search, and paste-a-link playback.
- **Works like this:**
  - Three modes from least to most setup:
    1. **Desktop (SMTC, default, zero login):** Background Windows SMTC worker thread watches Spotify Desktop (and browser music sessions with both artist and album metadata, excluding embedded WebViews) via WinRT events. Priority ranks: Spotify playing (`0`), Spotify paused (`1`), browser playing (`2`), browser paused (`3`). Safety resync every `30 s`, manager retry `5 s`, cover retry `900 ms` (up to `4` times), event settle `60 ms`, position drift emit threshold `1200 ms`, thumbnail cap `2 MiB`. Launches `spotify:` URIs via `spotify_open_app` / `spotify_play_desktop`.
    2. **App mode (user's own Spotify Developer Client ID):** OAuth loopback on `http://127.0.0.1:8898/login`. Plays inside the WebView via Spotify's Web Playback SDK (Widevine) using short-lived tokens from `spotify_web_token`. Stores `app_client_id` and `app_refresh_token` under `<config dir>/spotify/`. Retries newly registered device up to `3` times (`700 ms` wait). Sets `reconnect: true` if Spotify refuses the saved login, keeping desktop mode working.
    3. **librespot (legacy 1-click OAuth, Premium):** Connects as a Connect device named `"Velox"` at `160 kbps` using `softvol` mixer. Disconnects after `20 min` idle (`IDLE_DISCONNECT`). Login listener times out after `5 min` (`LOGIN_TIMEOUT`). Auto-restore runs `5 s` after startup (`RESTORE_DELAY`).
  - `playRoutes` orders playback targets: `velox` (when web mode & usable & not recently failed) → `desktop` (when installed or detected) → `velox` (fallback if it failed) → `librespot` (when not web mode & usable).
  - Rate limiting: Spotify `429` responses block Web API calls until `Retry-After`; waits automatically only up to `8 s` (`MAX_AUTO_WAIT`).
  - Link parsing (`parseSpotifyLink`) supports `spotify:<kind>:<id>` and `https://open.spotify.com/[intl-xx/]<kind>/<id>` for `track`, `album`, `playlist`, `artist`, `episode`, `show`. Search URI truncates queries to `200` chars.
- **Code:** `src-tauri/src/spotify/mod.rs`, `src-tauri/src/spotify/smtc.rs`, `src-tauri/src/spotify/web.rs`, `src-tauri/src/spotify/api.rs`, `src-tauri/src/spotify/desktop.rs`, `src-tauri/src/spotify/problem.rs`, `src-tauri/src/commands/spotify.rs`, `src/hooks/useSpotify.ts`, `src/lib/spotify.ts`, `src/lib/spotifyMode.ts`, `src/lib/spotifyPlayer.ts`, `src/lib/spotifyWeb.ts`, `src/components/SpotifyPanel.tsx`.
- **Tests:** `tests/spotifyMode.test.ts`, `tests/spotifySync.test.ts`.

### Synchronized lyrics (LRCLIB)
- **What it does:** Fetches and displays time-synced or plain lyrics for the current Spotify track, auto-scrolling to center the active line.
- **Works like this:**
  - Backend calls `https://lrclib.net/api/get` then falls back to `https://lrclib.net/api/search` (and retries with only the primary artist when Spotify joins multiple artists with `", "`).
  - HTTP timeout `8 s`, search duration tolerance `3.0 s`. Prefers synced > plain > instrumental.
  - In-memory cache holds up to `256` entries (`CACHE_MAX_ENTRIES`); confirmed misses expire after `30 min` (`NOT_FOUND_TTL`).
  - Frontend `parseLrc` parses `[mm:ss.xx]`, `[mm:ss.xxx]`, `[mm:ss:xx]`, `[mm:ss]`, multiple timestamps per line, inline `<mm:ss.xx>` stripping, and `[offset:+/-ms]`. Binary search (`activeLineIndex`) and clock extrapolation (`interpolatedPositionMs`) select the active line; `computeCenteredScrollTop` centers it using bounding rects.
- **Code:** `src-tauri/src/spotify/lyrics.rs`, `src/lib/lyrics.ts`, `src/components/SpotifyPanel.tsx`.
- **Tests:** `tests/lyrics.test.ts`, Rust unit tests in `src-tauri/src/spotify/lyrics.rs`.

### Reactive album-art background
- **What it does:** Extracts a 3–5 color palette from the current album cover and publishes it (plus `musicPlaying`) into the shared `ambient` store so reactive themes like `aurora` and the HUD respond to the music.
- **Works like this:**
  - `extractAlbumPalette` runs median-cut quantization on RGBA pixels, filtering near-black/near-white/desaturated pixels when enough chromatic pixels exist (`>= 2%`, min 8), then pads minimal covers to at least 3 tonal variants.
  - `readableAccent` binary-searches HSL lightness to guarantee `>= 5:1` WCAG contrast on dark (`#1e2230`) or light (`#c3d2e5`) surfaces.
  - `spotify_cover_data_url` downloads covers as base64 data URLs when WebView canvas extraction hits CORS taint. Strictly allows only `https://` URLs under `scdn.co` or `spotifycdn.com` (no userinfo, `8 s` timeout, `2 MiB` max, JPEG/PNG/WebP/GIF).
- **Code:** `src/lib/albumArt.ts`, `src/lib/albumPalette.ts`, `src/lib/ambient.ts`, `src/themes/ambientBridge.ts`, `src/themes/custom/auroraScene.ts`, `src-tauri/src/spotify/lyrics.rs`.
- **Tests:** `tests/albumPalette.test.ts`, `tests/aurora.test.ts`.

### Flow generative music and internet radio
- **What it does:** Zero-network synthesized focus soundscapes and ad-free SomaFM radio streams, plus custom radio URLs and a focus countdown timer (`25`, `50`, or `90` min). Accessible from the Flow tab, the active chip in the title bar, the overflow "More" menu, or `Ctrl+Shift+F`.
- **Works like this:**
  - Generative Web Audio scenes (`src/lib/flowMusic.ts`): `lofi` (jazz chords, bass, drums, vinyl crackle, 72–81 BPM with swing), `ambient` (evolving sawtooth pads and bells), `rain` (filtered pink/brown noise + LFO swell + random drops), `brown` (low-passed brown noise).
  - Default radio stations: SomaFM `Groove Salad`, `Drone Zone`, `DEF CON Radio`, `Fluid`, `Deep Space One`.
  - One lazy `AudioContext`, created on first play and suspended `3.5 s` after fade-out (`FADE_SEC = 1.5 s`). Perceptual volume curve: `v^2 * 0.9` (default `0.6`).
  - Persists `selected`, `volume`, `focusMinutes`, and `customStations` in `localStorage` under `velox.flow.v1`.
  - Coordinates with Spotify via `registerExternalPlayer`: starting Flow pauses Spotify, and the global toggle shortcut acts on Spotify when it handles toggle.
- **Code:** `src/lib/flowMusic.ts`, `src/hooks/useFlow.ts`, `src/components/FlowMusic.tsx`.
- **Tests:** none.

## Commands and events

| Name | Description |
|---|---|
| `spotify_state` | Returns the current `SpotifyState` snapshot. |
| `spotify_login` | Runs browser OAuth login (app mode if client id saved, else legacy librespot). |
| `spotify_cancel_login` | Cancels an in-progress browser login and wakes the loopback listener. |
| `spotify_connect` | Connects legacy librespot with saved credentials (no-op in web mode). |
| `spotify_logout` | Disconnects, clears tokens, removes credentials, and falls back to SMTC. |
| `spotify_play` | Starts playback of `contextUri` / `trackUri` with optional `shuffle`. |
| `spotify_play_desktop` | Opens a `spotify:` URI in the local Spotify desktop app. |
| `spotify_control` | Sends transport control (`action`, optional `targetSmtc`). |
| `spotify_set_volume` | Sets playback volume (`0.0..1.0`). |
| `spotify_seek` | Seeks to `positionMs` (optional `targetSmtc`). |
| `spotify_playlists` | Fetches a page of user playlists (`offset`). |
| `spotify_tracks` | Fetches a page of tracks for `kind` / `id` / `offset`. |
| `spotify_search` | Searches Spotify catalog (`query`). |
| `spotify_app_login` | Saves a 32-hex Spotify client id and runs app-mode OAuth login. |
| `spotify_app_client_id` | Returns the saved app-mode client id, if any. |
| `spotify_web_token` | Returns a short-lived access token for the Web Playback SDK. |
| `spotify_web_device` | Registers or clears the Web Playback SDK `deviceId`. |
| `spotify_open_dashboard` | Opens `https://developer.spotify.com/dashboard` in the default browser. |
| `spotify_open_app` | Launches the local Spotify desktop app (`spotify:`). |
| `spotify_lyrics` | Fetches synced/plain lyrics from LRCLIB (cached in memory). |
| `spotify_cover_data_url` | Downloads a Spotify CDN cover as a base64 data URL. |
| `spotify-state` | Event pushed whenever `SpotifyState` changes. |
| `useSpotify` | React hook bridging `spotify-state` and Web Playback SDK state. |
| `useFlow` | React hook for Flow generative music, radio, and focus timer. |

## Limits and gotchas
- Legacy librespot login often lacks audio keys and hits HTTP 429 on its shared client id; desktop SMTC or user-app mode are preferred.
- SMTC only picks up browser music sessions that report **both** artist and album metadata, and ignores embedded WebViews (including Velox itself).
- `spotify_cover_data_url` rejects non-HTTPS URLs and hosts outside `scdn.co` / `spotifycdn.com`.
- `src-tauri/src/spotify/lyrics.rs` stores its LRCLIB cache only in memory; restarting Velox clears it.
- `Ctrl+Shift+F` is reserved in `src/lib/shortcuts.ts` for Flow music.
