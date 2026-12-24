/**
 * App mode player: Spotify's official Web Playback SDK inside the WebView (Widevine), so the
 * audio comes out of Velox even on accounts where librespot gets no audio keys. It registers
 * the Connect device "Velox"; the backend points Web API playback at its device id.
 *
 * Nothing loads until app mode is on and the Spotify panel (or a shortcut) needs the player.
 */
import { spotifyApi, type SpotifyNowPlaying } from "./spotify";

const SDK_URL = "https://sdk.scdn.co/spotify-player.js";

/** What the SDK reports, mapped to the panel's fields. */
export interface WebPlayerState {
  ready: boolean;
  track: SpotifyNowPlaying | null;
  playing: boolean;
  positionMs: number;
  positionAt: number;
  shuffle: boolean;
}

export interface WebPlayerCallbacks {
  onState: (s: WebPlayerState) => void;
  onError: (message: string) => void;
}

/* Minimal typings of the parts of the SDK Velox uses. */
interface SdkImage {
  url: string;
  width?: number | null;
}
interface SdkTrack {
  uri: string;
  name: string;
  duration_ms: number;
  artists: { name: string }[];
  album: { name: string; images: SdkImage[] };
}
interface SdkState {
  paused: boolean;
  position: number;
  duration: number;
  shuffle: boolean;
  track_window: { current_track: SdkTrack | null };
}
interface SdkPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  addListener(event: string, cb: (arg: never) => void): boolean;
  getCurrentState(): Promise<SdkState | null>;
  setVolume(v: number): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  togglePlay(): Promise<void>;
  seek(ms: number): Promise<void>;
  previousTrack(): Promise<void>;
  nextTrack(): Promise<void>;
  activateElement(): Promise<void>;
}
interface SdkNamespace {
  Player: new (opts: {
    name: string;
    getOAuthToken: (cb: (token: string) => void) => void;
    volume?: number;
  }) => SdkPlayer;
}
declare global {
  interface Window {
    Spotify?: SdkNamespace;
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

const EMPTY: WebPlayerState = {
  ready: false,
  track: null,
  playing: false,
  positionMs: 0,
  positionAt: 0,
  shuffle: false,
};

let sdkPromise: Promise<SdkNamespace> | null = null;
let player: SdkPlayer | null = null;
let starting: Promise<void> | null = null;
let current: WebPlayerState = EMPTY;
let callbacks: WebPlayerCallbacks | null = null;

function loadSdk(): Promise<SdkNamespace> {
  if (window.Spotify) return Promise.resolve(window.Spotify);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<SdkNamespace>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      sdkPromise = null;
      reject(new Error("No se pudo cargar el reproductor de Spotify (sin conexión)"));
    }, 20000);
    window.onSpotifyWebPlaybackSDKReady = () => {
      window.clearTimeout(timer);
      if (window.Spotify) resolve(window.Spotify);
    };
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => {
      window.clearTimeout(timer);
      sdkPromise = null;
      script.remove();
      reject(new Error("No se pudo cargar el reproductor de Spotify (sin conexión)"));
    };
    document.head.appendChild(script);
  });
  return sdkPromise;
}

function emit(patch: Partial<WebPlayerState>) {
  current = { ...current, ...patch };
  callbacks?.onState(current);
}

function preferredCover(images: SdkImage[]): string | null {
  if (!images.length) return null;
  const sorted = [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  return (sorted.find((i) => (i.width ?? 0) >= 300) ?? sorted[sorted.length - 1]).url;
}

function mapState(s: SdkState | null): Partial<WebPlayerState> {
  // null: Velox is no longer the active device (playback moved elsewhere).
  if (!s) return { playing: false, track: null };
  const t = s.track_window.current_track;
  return {
    track: t
      ? {
          uri: t.uri,
          name: t.name,
          artists: t.artists.map((a) => a.name).join(", "),
          album: t.album.name,
          image: preferredCover(t.album.images),
          durationMs: t.duration_ms || s.duration,
        }
      : null,
    playing: !s.paused,
    positionMs: s.position,
    positionAt: Date.now(),
    shuffle: s.shuffle,
  };
}

const ERRORS: Record<string, string> = {
  initialization_error: "Este equipo no puede reproducir Spotify dentro de Velox (DRM)",
  authentication_error: "Spotify rechazó la sesión de tu app: vuelve a conectarla",
  account_error: "Spotify Premium es necesario para escuchar en Velox",
  playback_error: "Spotify no pudo reproducir esa canción",
};

/** Start the SDK player once; later calls just update the callbacks. */
export function startWebPlayer(cb: WebPlayerCallbacks, volume: number): Promise<void> {
  callbacks = cb;
  if (player) {
    cb.onState(current);
    return Promise.resolve();
  }
  if (starting) return starting;
  starting = (async () => {
    const Spotify = await loadSdk();
    const p = new Spotify.Player({
      name: "Velox",
      volume: Math.max(0, Math.min(1, volume)),
      getOAuthToken: (give) => {
        spotifyApi.webToken().then(give, (e: unknown) =>
          callbacks?.onError(typeof e === "string" ? e : "Spotify no entregó un token"),
        );
      },
    });
    for (const [event, message] of Object.entries(ERRORS)) {
      p.addListener(event, ((e: { message?: string }) => {
        console.warn(`[spotify] ${event}`, e?.message);
        callbacks?.onError(message);
      }) as (arg: never) => void);
    }
    p.addListener("ready", (({ device_id }: { device_id: string }) => {
      void spotifyApi.webDevice(device_id).finally(() => emit({ ready: true }));
    }) as (arg: never) => void);
    p.addListener("not_ready", (() => {
      void spotifyApi.webDevice(null);
      emit({ ready: false, playing: false });
    }) as (arg: never) => void);
    p.addListener("player_state_changed", ((s: SdkState | null) => {
      emit(mapState(s));
    }) as (arg: never) => void);
    player = p;
    const ok = await p.connect();
    if (!ok) {
      player = null;
      throw new Error("No se pudo iniciar el reproductor de Spotify en Velox");
    }
  })().finally(() => {
    starting = null;
  });
  return starting;
}

export function webPlayerReady(): boolean {
  return player !== null && current.ready;
}

/**
 * Unlocks audio in the WebView; must run inside a click/keypress (autoplay policy).
 * Safe to call any time.
 */
export function unlockWebAudio(): void {
  void player?.activateElement().catch(() => {});
}

export async function webToggle(): Promise<void> {
  await player?.togglePlay();
}
export async function webPlay(): Promise<void> {
  await player?.resume();
}
export async function webPause(): Promise<void> {
  await player?.pause();
}
export async function webNext(): Promise<void> {
  await player?.nextTrack();
}
export async function webPrev(): Promise<void> {
  await player?.previousTrack();
}
export async function webSeek(ms: number): Promise<void> {
  await player?.seek(Math.max(0, Math.round(ms)));
}
export async function webSetVolume(v: number): Promise<void> {
  await player?.setVolume(Math.max(0, Math.min(1, v)));
}

/** Logout: drop the player so the "Velox" web device disappears. */
export function stopWebPlayer(): void {
  player?.disconnect();
  player = null;
  current = EMPTY;
  callbacks?.onState(current);
}
