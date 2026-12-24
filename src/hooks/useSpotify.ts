import { useSyncExternalStore } from "react";
import { setAmbient } from "../lib/ambient";
import { getCachedAlbumPalette, loadAlbumPalette } from "../lib/albumArt";
import { interpolatedPositionMs } from "../lib/lyrics";
import {
  EMPTY_SPOTIFY_STATE,
  errorText,
  spotifyApi,
  spotifyAvailable,
  type SpotifyAction,
  type SpotifyState,
} from "../lib/spotify";
import {
  startWebPlayer,
  stopWebPlayer,
  unlockWebAudio,
  webNext,
  webPause,
  webPlay,
  webPlayerReady,
  webPrev,
  webSeek,
  webSetVolume,
  webToggle,
  type WebPlayerState,
} from "../lib/spotifyWeb";
import { getFlowState, registerExternalPlayer, stopFlowMusic, subscribeFlow } from "./useFlow";

/** Last state from the backend (librespot device, login, volume, errors). */
let backend: SpotifyState = EMPTY_SPOTIFY_STATE;
/** App mode: what the Web Playback SDK reports (null until it starts). */
let web: WebPlayerState | null = null;
let webStarting = false;
/** The SDK failed to start: wait for a manual "Conectar" instead of retrying in a loop. */
let webFailed = false;
/** What the UI sees: the backend state, with playback from the SDK in app mode. */
let state: SpotifyState = EMPTY_SPOTIFY_STATE;
/** Spotify was the last thing played: Ctrl+Shift+F and the play button act on it. */
let lastUsed = false;
let started = false;
let ambientWired = false;
let paletteImageUrl: string | null = null;
let paletteSeq = 0;
const listeners = new Set<() => void>();

function syncAmbientMusicPlaying() {
  setAmbient({ musicPlaying: state.playing || getFlowState().playing });
}

function syncAmbientPalette() {
  const imageUrl = state.track?.image ?? null;
  if (!imageUrl) {
    if (paletteImageUrl !== null) {
      paletteImageUrl = null;
      paletteSeq += 1;
    }
    setAmbient({ albumPalette: null });
    return;
  }
  if (imageUrl === paletteImageUrl) return;
  paletteImageUrl = imageUrl;
  const seq = ++paletteSeq;
  const cached = getCachedAlbumPalette(imageUrl);
  if (cached !== undefined) {
    setAmbient({ albumPalette: cached });
    return;
  }
  void loadAlbumPalette(imageUrl).then((palette) => {
    if (seq !== paletteSeq) return;
    setAmbient({ albumPalette: palette });
  });
}

function wireAmbient() {
  if (ambientWired) return;
  ambientWired = true;
  subscribeFlow(syncAmbientMusicPlaying);
  syncAmbientMusicPlaying();
  syncAmbientPalette();
}

function emit() {
  for (const l of listeners) l();
}

function recompute() {
  if (!backend.webMode) {
    state = backend;
  } else {
    const w = web;
    const useSmtcFallback = !w?.track && backend.source === "smtc" && backend.track !== null;
    state = {
      ...backend,
      connected: w?.ready ?? false,
      connecting: !(w?.ready ?? false) && webStarting,
      source: w?.track ? "web" : useSmtcFallback ? "smtc" : w?.ready ? "web" : "none",
      sourceName: useSmtcFallback ? backend.sourceName : null,
      track: w?.track ?? (useSmtcFallback ? backend.track : null),
      playing: w?.track ? w.playing : useSmtcFallback ? backend.playing : false,
      positionMs: w?.track ? w.positionMs : useSmtcFallback ? backend.positionMs : 0,
      positionAt: w?.track ? w.positionAt : useSmtcFallback ? backend.positionAt : 0,
      shuffle: w?.track ? w.shuffle : useSmtcFallback ? backend.shuffle : backend.shuffle,
    };
  }
  syncAmbientMusicPlaying();
  syncAmbientPalette();
  emit();
}

function setBackend(next: SpotifyState) {
  backend = next;
  if (backend.webMode) {
    if (!webFailed) void startWeb();
  } else if (web) {
    web = null;
    webFailed = false;
    stopWebPlayer();
  }
  recompute();
}

function setError(e: unknown) {
  backend = { ...backend, error: errorText(e) };
  recompute();
}

/** App mode: start the SDK player (once). */
async function startWeb(): Promise<void> {
  if (webStarting || webPlayerReady()) return;
  webStarting = true;
  recompute();
  try {
    await startWebPlayer(
      {
        onState: (s) => {
          web = s;
          recompute();
        },
        onError: (message) => setError(message),
      },
      backend.volume,
    );
    webFailed = false;
  } catch (e) {
    webFailed = true;
    setError(e);
  } finally {
    webStarting = false;
    recompute();
  }
}

/** One event listener for the whole app; the backend only emits while Spotify is in use. */
function start() {
  if (started || !spotifyAvailable) return;
  started = true;
  void spotifyApi.state().then(setBackend, () => {});
  void spotifyApi.onState(setBackend);
}

function subscribe(l: () => void) {
  wireAmbient();
  start();
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

const getState = () => state;

export function useSpotify(): SpotifyState {
  return useSyncExternalStore(subscribe, getState, getState);
}

/** Current position, advanced locally while playing (no position events from the backend). */
export function spotifyPosition(s: SpotifyState, now = Date.now()): number {
  return interpolatedPositionMs(
    {
      playing: s.playing,
      positionMs: s.positionMs,
      positionAt: s.positionAt,
      durationMs: s.track?.durationMs,
    },
    now,
  );
}

function claimAudio() {
  lastUsed = true;
  stopFlowMusic();
  // Inside the click: lets the SDK's audio element start (WebView autoplay policy).
  if (state.webMode) unlockWebAudio();
}

export async function spotifyLogin(): Promise<void> {
  try {
    await spotifyApi.login();
  } catch (e) {
    setError(e);
  }
}

/**
 * 1-click Spotify login: reuses a saved custom app Client ID when present (zero 429s),
 * otherwise launches the built-in 1-click OAuth browser flow directly.
 */
export async function spotifyQuickLogin(): Promise<void> {
  try {
    const savedId = await spotifyApi.appClientId().catch(() => null);
    if (savedId && /^[0-9a-fA-F]{32}$/.test(savedId.trim())) {
      await spotifyApi.appLogin(savedId.trim());
    } else {
      await spotifyApi.login();
    }
  } catch (e) {
    setError(e);
  }
}

/** Launch the local Spotify desktop application via `spotify:` URI. */
export async function spotifyOpenApp(): Promise<void> {
  try {
    await spotifyApi.openApp();
  } catch (e) {
    setError(e);
  }
}

/** App mode: connect the user's own Spotify app (opens the browser). */
export async function spotifyAppLogin(clientId: string): Promise<void> {
  try {
    await spotifyApi.appLogin(clientId);
  } catch (e) {
    setError(e);
  }
}

export function spotifyCancelLogin(): void {
  void spotifyApi.cancelLogin().catch(() => {});
}

/** Connect the player; `manual` retries an app-mode player that failed to start. */
export async function spotifyConnect(manual = false): Promise<void> {
  if (state.webMode) {
    if (manual) webFailed = false;
    if (!webFailed) await startWeb();
    return;
  }
  if (state.connected || state.connecting || !state.loggedIn) return;
  try {
    await spotifyApi.connect();
  } catch (e) {
    setError(e);
  }
}

export async function spotifyLogout(): Promise<void> {
  lastUsed = false;
  await spotifyApi.logout().catch(setError);
}

/** App mode: make sure the SDK device exists before the backend points playback at it. */
async function webReady(): Promise<boolean> {
  if (webPlayerReady()) return true;
  webFailed = false;
  await startWeb();
  if (webPlayerReady()) return true;
  // The device id reaches Spotify a moment after `ready`.
  for (let i = 0; i < 20 && !webPlayerReady(); i++) {
    await new Promise((r) => setTimeout(r, 250));
  }
  return webPlayerReady();
}

export async function spotifyPlay(
  contextUri: string | null,
  trackUri: string | null,
  shuffle = false,
): Promise<void> {
  claimAudio();
  try {
    if (state.webMode && !(await webReady())) {
      throw new Error("El reproductor de Velox todavía está cargando; prueba en unos segundos");
    }
    await spotifyApi.play(contextUri, trackUri, shuffle);
  } catch (e) {
    setError(e);
  }
}

export async function spotifyControl(action: SpotifyAction): Promise<void> {
  if (action === "toggle" || action === "play" || action === "here") {
    if (!state.playing || action !== "toggle") claimAudio();
  }
  try {
    if (state.source === "smtc" && action !== "here") {
      await spotifyApi.control(action, true);
      return;
    }
    if (state.webMode) {
      await webControl(action);
      return;
    }
    await spotifyApi.control(action, false);
  } catch (e) {
    setError(e);
  }
}

/** App mode: player commands go straight to the SDK; the rest through the Web API. */
async function webControl(action: SpotifyAction): Promise<void> {
  const local = webPlayerReady() && state.track !== null;
  switch (action) {
    case "toggle":
      if (local) return webToggle();
      break;
    case "play":
      if (local) return webPlay();
      break;
    case "pause":
      if (local) return webPause();
      return;
    case "next":
      if (local) return webNext();
      break;
    case "prev":
      if (local) return webPrev();
      break;
    default:
      break;
  }
  if (!(await webReady())) {
    throw new Error("El reproductor de Velox todavía está cargando; prueba en unos segundos");
  }
  await spotifyApi.control(action === "toggle" && !local ? "here" : action, false);
}

let volumeTimer: number | undefined;
/** Moves the slider at once; the player gets the last value every 120 ms at most. */
export function spotifySetVolume(volume: number): void {
  backend = { ...backend, volume };
  recompute();
  window.clearTimeout(volumeTimer);
  volumeTimer = window.setTimeout(() => {
    if (state.webMode) void webSetVolume(volume).catch(setError);
    else void spotifyApi.setVolume(volume).catch(setError);
  }, 120);
}

export function spotifySeek(positionMs: number): void {
  if (state.source === "smtc") {
    const prevPos = backend.positionMs;
    const prevAt = backend.positionAt;
    backend = { ...backend, positionMs, positionAt: Date.now() };
    recompute();
    void spotifyApi.seek(positionMs, true).catch((e) => {
      backend = { ...backend, positionMs: prevPos, positionAt: prevAt };
      setError(e);
    });
    return;
  }
  if (state.webMode) {
    if (web) web = { ...web, positionMs, positionAt: Date.now() };
    recompute();
    void webSeek(positionMs).catch(setError);
    return;
  }
  backend = { ...backend, positionMs, positionAt: Date.now() };
  recompute();
  void spotifyApi.seek(positionMs, false).catch(setError);
}

export function clearSpotifyError(): void {
  if (state.error) {
    backend = { ...backend, error: null };
    recompute();
  }
}

/** Decide whether shared play/pause controls (Ctrl+Shift+F / Flow play) should act on Spotify. */
export function shouldSpotifyHandleToggle(
  sp: Pick<SpotifyState, "playing" | "track">,
  wasLastUsed: boolean,
): boolean {
  return sp.playing || (wasLastUsed && sp.track !== null);
}

// Flow music and Spotify never play at once; the shared shortcut acts on the last one used.
registerExternalPlayer({
  onFlowStart: () => {
    lastUsed = false;
    if (state.playing) void spotifyControl("pause");
  },
  handlesToggle: () => shouldSpotifyHandleToggle(state, lastUsed),
  toggle: () => void spotifyControl("toggle"),
  pause: () => void spotifyControl("pause"),
  isPlaying: () => state.playing,
  label: () => (state.track ? `${state.track.name} · ${state.track.artists}` : null),
});
