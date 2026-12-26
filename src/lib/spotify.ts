/**
 * Spotify IPC. By default Velox shows and controls the Spotify desktop app of this PC; with an
 * account it can also play by itself (Web Playback SDK, see spotifyWeb.ts). The backend does
 * every Web API call and reports errors as `spotify:<code>` (see spotifyMode.ts).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface SpotifyNowPlaying {
  uri: string;
  name: string;
  artists: string;
  album: string;
  image: string | null;
  durationMs: number;
}

export type SpotifySource = "none" | "smtc" | "librespot" | "web";

export interface SpotifyState {
  loggedIn: boolean;
  connected: boolean;
  connecting: boolean;
  loggingIn: boolean;
  user: string | null;
  track: SpotifyNowPlaying | null;
  playing: boolean;
  positionMs: number;
  /** Epoch ms when positionMs was measured. */
  positionAt: number;
  shuffle: boolean;
  /** 0..1 */
  volume: number;
  error: string | null;
  /** App mode: the user's own Spotify app is connected; audio plays through the Web Playback SDK. */
  webMode: boolean;
  /** Active playback source driving track & transport controls. */
  source: SpotifySource;
  /** Friendly label when synced via Windows SMTC (e.g. "Spotify Desktop"). */
  sourceName: string | null;
  /** True when Windows SMTC currently detects a Spotify session. */
  desktopDetected: boolean;
  /** The Spotify desktop app is installed on this PC. */
  desktopInstalled: boolean;
  /** Spotify refused the saved login: everything works in desktop mode until a new login. */
  reconnect: boolean;
}

/** What happened after asking the desktop app to play: it sounds, or it only opened the page. */
export type DesktopPlayResult = "playing" | "opened";

export interface SpotifyTrack {
  uri: string;
  name: string;
  artists: string;
  album: string;
  image: string | null;
  durationMs: number;
}

export interface SpotifyCollection {
  id: string;
  uri: string;
  name: string;
  subtitle: string;
  image: string | null;
  total: number;
  kind: "playlist" | "album";
}

export interface SpotifyPage<T> {
  items: T[];
  total: number;
  nextOffset: number | null;
}

export interface SpotifySearchResults {
  tracks: SpotifyTrack[];
  playlists: SpotifyCollection[];
  albums: SpotifyCollection[];
}

export interface SpotifyLyrics {
  found: boolean;
  instrumental: boolean;
  syncedLyrics: string | null;
  plainLyrics: string | null;
}

export type SpotifyListKind = "liked" | "playlist" | "album";
export type SpotifyAction =
  | "toggle"
  | "play"
  | "pause"
  | "next"
  | "prev"
  | "shuffle_on"
  | "shuffle_off"
  | "here";

export const EMPTY_SPOTIFY_STATE: SpotifyState = {
  loggedIn: false,
  connected: false,
  connecting: false,
  loggingIn: false,
  user: null,
  track: null,
  playing: false,
  positionMs: 0,
  positionAt: 0,
  shuffle: false,
  volume: 0.5,
  error: null,
  webMode: false,
  source: "none",
  sourceName: null,
  desktopDetected: false,
  desktopInstalled: false,
  reconnect: false,
};

export const spotifyAvailable = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!spotifyAvailable) return Promise.reject(new Error("spotify:unknown"));
  return invoke<T>(cmd, args);
}

export const spotifyApi = {
  state: () => call<SpotifyState>("spotify_state"),
  login: () => call<void>("spotify_login"),
  cancelLogin: () => call<void>("spotify_cancel_login"),
  logout: () => call<void>("spotify_logout"),
  play: (contextUri: string | null, trackUri: string | null, shuffle = false) =>
    call<void>("spotify_play", { contextUri, trackUri, shuffle }),
  playDesktop: (contextUri: string | null, trackUri: string | null, shuffle = false) =>
    call<DesktopPlayResult>("spotify_play_desktop", { contextUri, trackUri, shuffle }),
  control: (action: SpotifyAction, targetSmtc?: boolean) =>
    call<void>("spotify_control", targetSmtc === undefined ? { action } : { action, targetSmtc }),
  setVolume: (volume: number) => call<void>("spotify_set_volume", { volume }),
  seek: (positionMs: number, targetSmtc?: boolean) =>
    call<void>(
      "spotify_seek",
      targetSmtc === undefined
        ? { positionMs: Math.round(positionMs) }
        : { positionMs: Math.round(positionMs), targetSmtc },
    ),
  playlists: (offset = 0) => call<SpotifyPage<SpotifyCollection>>("spotify_playlists", { offset }),
  tracks: (kind: SpotifyListKind, id: string | null, offset = 0) =>
    call<SpotifyPage<SpotifyTrack>>("spotify_tracks", { kind, id, offset }),
  search: (query: string) => call<SpotifySearchResults>("spotify_search", { query }),
  appLogin: (clientId: string) => call<void>("spotify_app_login", { clientId }),
  appClientId: () => call<string | null>("spotify_app_client_id"),
  webToken: () => call<string>("spotify_web_token"),
  webDevice: (deviceId: string | null) => call<void>("spotify_web_device", { deviceId }),
  openDashboard: () => call<void>("spotify_open_dashboard"),
  openApp: () => call<void>("spotify_open_app"),
  lyrics: (artist: string, track: string, album: string, durationMs: number) =>
    call<SpotifyLyrics>("spotify_lyrics", {
      artist,
      track,
      album,
      durationMs: Math.max(0, Math.round(durationMs)),
    }),
  coverDataUrl: (url: string) => call<string>("spotify_cover_data_url", { url }),
  onState: (cb: (s: SpotifyState) => void): Promise<UnlistenFn> =>
    spotifyAvailable
      ? listen<SpotifyState>("spotify-state", (e) => cb(e.payload))
      : Promise.resolve(() => {}),
};

/** Error text from a rejected invoke (VeloxError serializes to a string). */
export function errorText(e: unknown): string {
  if (typeof e === "string") return e.replace(/^Invalid input: /, "");
  if (e instanceof Error) return e.message;
  return "spotify:unknown";
}

/** "3:07" */
export function formatMs(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
