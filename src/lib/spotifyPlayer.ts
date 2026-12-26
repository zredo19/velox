/**
 * Lifecycle of the Web Playback SDK player: one start at a time, and a player that fails or
 * never becomes ready is thrown away, so the next attempt starts clean.
 * Dependencies are injected: no runtime imports, runs under `node --test`.
 */
import type { SpotifyNowPlaying } from "./spotify";

/** What the SDK reports, mapped to the panel's fields. */
export interface WebPlayerState {
  ready: boolean;
  track: SpotifyNowPlaying | null;
  playing: boolean;
  positionMs: number;
  positionAt: number;
  shuffle: boolean;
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
export interface SdkPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  addListener(event: string, cb: (arg: never) => void): boolean;
  setVolume(v: number): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  togglePlay(): Promise<void>;
  seek(ms: number): Promise<void>;
  previousTrack(): Promise<void>;
  nextTrack(): Promise<void>;
  activateElement(): Promise<void>;
}
export interface SdkNamespace {
  Player: new (opts: {
    name: string;
    getOAuthToken: (cb: (token: string) => void) => void;
    volume?: number;
  }) => SdkPlayer;
}

export interface PlayerDeps {
  loadSdk: () => Promise<SdkNamespace>;
  getToken: () => Promise<string>;
  /** Tell the backend the Connect device id (null: gone). */
  setDevice: (id: string | null) => Promise<void>;
  onState: (s: WebPlayerState | null) => void;
  /** A problem after the player was ready (`spotify:<code>`). */
  onProblem: (error: string) => void;
  readyTimeoutMs?: number;
}

export interface PlayerManager {
  /** Resolves with a ready player; rejects with `spotify:<code>` and leaves nothing behind. */
  ensure: (volume: number) => Promise<void>;
  ready: () => boolean;
  player: () => SdkPlayer | null;
  stop: () => void;
}

const EMPTY: WebPlayerState = {
  ready: false,
  track: null,
  playing: false,
  positionMs: 0,
  positionAt: 0,
  shuffle: false,
};

/** SDK errors after which the player is useless. */
const FATAL: Record<string, string> = {
  initialization_error: "spotify:drm",
  authentication_error: "spotify:session_rejected",
  account_error: "spotify:premium",
};
const PASSING: Record<string, string> = {
  playback_error: "spotify:playback",
  autoplay_failed: "spotify:autoplay",
};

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

export function createPlayerManager(deps: PlayerDeps): PlayerManager {
  let player: SdkPlayer | null = null;
  let starting: Promise<void> | null = null;
  let current = EMPTY;
  /** Fails the start in progress when `stop` is called. */
  let abort: ((e: unknown) => void) | null = null;

  const setDevice = (id: string | null) => deps.setDevice(id).catch(() => {});

  const dispose = () => {
    const old = player;
    player = null;
    current = EMPTY;
    if (!old) return;
    old.disconnect();
    void setDevice(null);
    deps.onState(null);
  };

  const emit = (patch: Partial<WebPlayerState>) => {
    current = { ...current, ...patch };
    deps.onState(current);
  };

  const start = async (volume: number) => {
    const Spotify = await deps.loadSdk();
    let markReady: () => void = () => {};
    let fail: (e: unknown) => void = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      markReady = resolve;
      fail = reject;
    });
    ready.catch(() => {}); // Awaited below; this only avoids an "unhandled" report.
    abort = fail;

    const p = new Spotify.Player({
      name: "Velox",
      volume: Math.max(0, Math.min(1, volume)),
      getOAuthToken: (give) => {
        deps.getToken().then(give, (e: unknown) => {
          // Without a token the SDK waits forever: end the start here.
          if (!current.ready) fail(e);
          else if (player === p) deps.onProblem(typeof e === "string" ? e : "spotify:unknown");
        });
      },
    });
    player = p;
    // Events of a player already thrown away are ignored.
    const on = (event: string, cb: (arg: unknown) => void) =>
      p.addListener(event, ((arg: unknown) => {
        if (player === p) cb(arg);
      }) as (arg: never) => void);

    for (const [event, error] of Object.entries(FATAL)) {
      on(event, () => {
        if (!current.ready) return fail(error);
        dispose();
        deps.onProblem(error);
      });
    }
    for (const [event, error] of Object.entries(PASSING)) on(event, () => deps.onProblem(error));
    on("ready", (arg) => {
      void setDevice((arg as { device_id: string }).device_id).then(() => {
        if (player !== p) return;
        emit({ ready: true });
        markReady();
      });
    });
    on("not_ready", () => {
      void setDevice(null);
      emit({ ready: false, playing: false });
    });
    on("player_state_changed", (s) => emit(mapState(s as SdkState | null)));

    const timer = setTimeout(() => fail("spotify:player_failed"), deps.readyTimeoutMs ?? 12_000);
    try {
      p.connect().then(
        (ok) => {
          if (!ok) fail("spotify:player_failed");
        },
        () => fail("spotify:player_failed"),
      );
      await ready;
    } catch (e) {
      if (player === p) dispose();
      throw e;
    } finally {
      clearTimeout(timer);
      abort = null;
    }
  };

  return {
    ensure: (volume) => {
      if (starting) return starting;
      if (player && current.ready) return Promise.resolve();
      dispose(); // Built before, but it lost its connection: start over.
      starting = start(volume).finally(() => {
        starting = null;
      });
      return starting;
    },
    ready: () => player !== null && current.ready,
    player: () => player,
    stop: () => {
      abort?.("spotify:player_failed");
      dispose();
    },
  };
}
