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
  accountUsable,
  errorAfterState,
  mergeWebPlayer,
  parseSpotifyLink,
  playRoutes,
  problemOf,
  searchUri,
  type PlayRoute,
} from "../lib/spotifyMode";
import type { WebPlayerState } from "../lib/spotifyPlayer";
import {
  ensureWebPlayer,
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
} from "../lib/spotifyWeb";
import { getFlowState, registerExternalPlayer, stopFlowMusic, subscribeFlow } from "./useFlow";

/** Last state from the backend (desktop app, login, volume). */
let backend: SpotifyState = EMPTY_SPOTIFY_STATE;
/** What the player inside Velox reports (null until something plays in it). */
let web: WebPlayerState | null = null;
let webStarting = false;
/** When the player inside Velox last failed: for a while the desktop app goes first. */
let webFailedAt = 0;
const WEB_RETRY_MS = 5 * 60_000;
/** Error of the last action; goes away by itself when things work again. */
let actionError: string | null = null;
/** Backend error the user closed: hidden until it changes. */
let dismissedError: string | null = null;

/** Neutral hints about the desktop app (not errors). */
export type SpotifyNotice = "opening" | "pressPlay" | "searchOpened";
let notice: SpotifyNotice | null = null;
let playSeq = 0;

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
  const prev = state;
  const next = backend.webMode ? mergeWebPlayer(backend, web, webStarting) : backend;
  actionError = errorAfterState(actionError, prev, next);
  if (notice && next.playing && errorAfterState(notice, prev, next) === null) notice = null;
  if (backend.error !== dismissedError) dismissedError = null;
  state = { ...next, error: actionError ?? (dismissedError ? null : backend.error) };
  syncAmbientMusicPlaying();
  syncAmbientPalette();
  emit();
}

function setBackend(next: SpotifyState) {
  backend = next;
  // Logged out: the player inside Velox goes away.
  if (!backend.webMode && web) {
    web = null;
    stopWebPlayer();
  }
  recompute();
}

function setError(e: unknown) {
  const text = errorText(e);
  if (problemOf(text).code === "unknown") console.warn("[spotify]", text);
  actionError = text;
  recompute();
}

function setNotice(next: SpotifyNotice | null) {
  notice = next;
  recompute();
}

/** A new action starts, or the last one worked. */
function clearProblems() {
  if (!actionError && !notice) return;
  actionError = null;
  notice = null;
  recompute();
}

/** Player inside Velox: load it on first use and wait until it is ready. */
async function startWeb(): Promise<void> {
  if (webPlayerReady()) return;
  webStarting = true;
  recompute();
  try {
    await ensureWebPlayer(
      backend.volume,
      (s) => {
        web = s;
        recompute();
      },
      setError,
    );
    webFailedAt = 0;
  } catch (e) {
    webFailedAt = Date.now();
    throw e;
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

const getNotice = () => notice;

export function useSpotifyNotice(): SpotifyNotice | null {
  return useSyncExternalStore(subscribe, getNotice, getNotice);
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

/** 1-click login (reuses the saved Spotify app when there is one). Also "Reconnect". */
export async function spotifyQuickLogin(): Promise<void> {
  clearProblems();
  try {
    await spotifyApi.login();
    webFailedAt = 0;
  } catch (e) {
    setError(e);
  }
}

const OPEN_WAIT_MS = 20_000;

/** Resolves true when the desktop app shows up in Windows, false after the wait. */
function desktopAppears(): Promise<boolean> {
  if (state.desktopDetected) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (found: boolean) => {
      window.clearTimeout(timer);
      listeners.delete(check);
      resolve(found);
    };
    const check = () => {
      if (state.desktopDetected) done(true);
    };
    const timer = window.setTimeout(() => done(false), OPEN_WAIT_MS);
    listeners.add(check);
  });
}

/** Open the Spotify app; when it was closed, continue with the last song. */
export async function spotifyOpenApp(): Promise<void> {
  const wasClosed = !state.desktopDetected;
  clearProblems();
  const seq = ++playSeq;
  try {
    await spotifyApi.openApp();
    if (!wasClosed) return;
    setNotice("opening");
    const found = await desktopAppears();
    if (seq !== playSeq) return;
    if (!found) return setNotice("pressPlay");
    if (!state.playing && state.source === "smtc") {
      claimAudio();
      await spotifyApi.control("play", true);
    }
    setNotice(null);
  } catch (e) {
    if (seq !== playSeq) return;
    notice = null;
    setError(e);
  }
}

/** App mode: connect the user's own Spotify app (opens the browser). */
export async function spotifyAppLogin(clientId: string): Promise<void> {
  clearProblems();
  try {
    await spotifyApi.appLogin(clientId);
    webFailedAt = 0;
  } catch (e) {
    setError(e);
  }
}

export function spotifyCancelLogin(): void {
  void spotifyApi.cancelLogin().catch(() => {});
}

export async function spotifyLogout(): Promise<void> {
  lastUsed = false;
  clearProblems();
  await spotifyApi.logout().catch(setError);
}

async function playInVelox(contextUri: string | null, trackUri: string | null, shuffle: boolean) {
  await startWeb();
  unlockWebAudio();
  try {
    await spotifyApi.play(contextUri, trackUri, shuffle);
  } catch (e) {
    if (problemOf(errorText(e)).code !== "player_lost") throw e;
    // Spotify forgot this device: register it again, once.
    stopWebPlayer();
    await startWeb();
    unlockWebAudio();
    await spotifyApi.play(contextUri, trackUri, shuffle);
  }
}

/** Play in the best place available; when one fails, the next one takes over. */
export async function spotifyPlay(
  contextUri: string | null,
  trackUri: string | null,
  shuffle = false,
): Promise<void> {
  claimAudio();
  clearProblems();
  const seq = ++playSeq;
  const run: Record<PlayRoute, () => Promise<SpotifyNotice | null>> = {
    velox: () => playInVelox(contextUri, trackUri, shuffle).then(() => null),
    librespot: () => spotifyApi.play(contextUri, trackUri, shuffle).then(() => null),
    desktop: () =>
      spotifyApi
        .playDesktop(contextUri, trackUri, shuffle)
        .then((r) => (r === "opened" ? "pressPlay" : null)),
  };
  let failure: unknown = "spotify:no_player";
  for (const route of playRoutes(state, Date.now() - webFailedAt < WEB_RETRY_MS)) {
    try {
      const hint = await run[route]();
      if (seq === playSeq) setNotice(hint);
      return;
    } catch (e) {
      failure = e;
      console.warn(`[spotify] ${route}`, errorText(e));
      if (seq !== playSeq) return;
    }
  }
  setError(failure);
}

/** Without an account: play a pasted link, or show the results in the Spotify app. */
export async function spotifyFind(text: string): Promise<void> {
  const link = parseSpotifyLink(text);
  if (link) {
    const single = /^spotify:(track|episode):/.test(link);
    return spotifyPlay(single ? null : link, single ? link : null);
  }
  const uri = searchUri(text);
  if (!uri) return;
  clearProblems();
  const seq = ++playSeq;
  try {
    await spotifyApi.playDesktop(uri, null);
    if (seq === playSeq) setNotice("searchOpened");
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
    } else if (state.webMode) {
      await webControl(action);
    } else {
      await spotifyApi.control(action, false);
    }
    clearProblems();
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
  if (!accountUsable(state)) throw "spotify:session_expired";
  await startWeb();
  unlockWebAudio();
  await spotifyApi.control(action === "toggle" && !local ? "here" : action, false);
}

let volumeTimer: number | undefined;
/** Moves the slider at once; the player gets the last value every 120 ms at most. */
export function spotifySetVolume(volume: number): void {
  backend = { ...backend, volume };
  recompute();
  window.clearTimeout(volumeTimer);
  volumeTimer = window.setTimeout(() => {
    if (state.source === "web") void webSetVolume(volume).catch(setError);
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
  if (state.source === "web") {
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
  if (!state.error) return;
  actionError = null;
  dismissedError = backend.error;
  recompute();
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
