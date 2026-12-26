/**
 * Pure rules of the Spotify integration: who plays, what the panel shows, which errors stay.
 * No Tauri, DOM or runtime imports, so it runs under `node --test`.
 *
 * Modes, from least to most setup:
 * - desktop: the Spotify app of this PC, seen and controlled through Windows (no login).
 * - velox: the user's own Spotify app login; sound comes out of Velox (Web Playback SDK).
 * - librespot: legacy 1-click login. Many accounts get no audio keys, so it is a last resort.
 */
import type { SpotifyState } from "./spotify";
import type { WebPlayerState } from "./spotifyPlayer";

export type PlayRoute = "velox" | "desktop" | "librespot";

/** The saved account can be used for playlists, search and playing inside Velox. */
export function accountUsable(s: Pick<SpotifyState, "loggedIn" | "reconnect">): boolean {
  return s.loggedIn && !s.reconnect;
}

/**
 * Players to try for "play this", in order. `veloxFailed`: the player inside Velox failed a
 * moment ago, so the desktop app goes first instead of making the user wait again.
 */
export function playRoutes(
  s: Pick<SpotifyState, "loggedIn" | "reconnect" | "webMode" | "desktopInstalled" | "desktopDetected">,
  veloxFailed = false,
): PlayRoute[] {
  const routes: PlayRoute[] = [];
  const velox = s.webMode && accountUsable(s);
  if (velox && !veloxFailed) routes.push("velox");
  if (s.desktopInstalled || s.desktopDetected) routes.push("desktop");
  if (velox && veloxFailed) routes.push("velox");
  if (!s.webMode && accountUsable(s)) routes.push("librespot");
  return routes;
}

export type DesktopStep = "live" | "open" | "missing";

/** What the panel offers for the Spotify desktop app. */
export function desktopStep(
  s: Pick<SpotifyState, "desktopInstalled" | "desktopDetected">,
): DesktopStep {
  if (s.desktopDetected) return "live";
  return s.desktopInstalled ? "open" : "missing";
}

/** App login: combine the backend state with what the player inside Velox reports. */
export function mergeWebPlayer(
  backend: SpotifyState,
  web: WebPlayerState | null,
  starting: boolean,
): SpotifyState {
  const ready = web?.ready ?? false;
  const base = { ...backend, connected: ready, connecting: starting && !ready };
  const desktop = backend.source === "smtc" && backend.track !== null;
  // Whatever is sounding wins; with both quiet, the player in Velox does.
  if (web?.track && (web.playing || !desktop || !backend.playing)) {
    return {
      ...base,
      source: "web",
      sourceName: null,
      track: web.track,
      playing: web.playing,
      positionMs: web.positionMs,
      positionAt: web.positionAt,
      shuffle: web.shuffle,
    };
  }
  if (desktop) return base;
  return {
    ...base,
    source: ready ? "web" : "none",
    sourceName: null,
    track: null,
    playing: false,
    positionMs: 0,
    positionAt: 0,
  };
}

/* ---- Problems ---- */

export const PROBLEM_CODES = [
  "session_expired",
  "session_rejected",
  "login_failed",
  "login_busy",
  "bad_client_id",
  "app_rejected",
  "app_access",
  "offline",
  "rate_limited",
  "premium",
  "drm",
  "autoplay",
  "playback",
  "player_failed",
  "player_lost",
  "not_found",
  "private_list",
  "track_unavailable",
  "empty_liked",
  "desktop_missing",
  "desktop_closed",
  "desktop_failed",
  "no_player",
  "unknown",
] as const;
export type ProblemCode = (typeof PROBLEM_CODES)[number];

/** Read a `spotify:<code>[:seconds]` error; anything else is "unknown" (never shown raw). */
export function problemOf(raw: string): { code: ProblemCode; seconds?: number } {
  const m = /spotify:([a-z_]+)(?::(\d+))?$/.exec(raw.trim());
  const code = PROBLEM_CODES.find((c) => c === m?.[1]);
  if (!code) return { code: "unknown" };
  return m?.[2] ? { code, seconds: Number(m[2]) } : { code };
}

/** An error goes away when music starts, the song changes, or the account works again. */
export function errorAfterState(
  error: string | null,
  prev: SpotifyState,
  next: SpotifyState,
): string | null {
  if (!error) return null;
  // A refused login shows its own "Reconnect" action instead.
  if (next.reconnect && problemOf(error).code === "session_expired") return null;
  const started = next.playing && (!prev.playing || prev.track?.uri !== next.track?.uri);
  const reconnected = prev.reconnect && !next.reconnect;
  return started || reconnected ? null : error;
}

/* ---- Choosing music without an account ---- */

const KINDS = "track|album|playlist|artist|episode|show";
const URI_RE = new RegExp(`^spotify:(${KINDS}):([A-Za-z0-9]+)$`);
const LINK_RE = new RegExp(
  `^https?://open\\.spotify\\.com/(?:intl-[a-z-]+/)?(${KINDS})/([A-Za-z0-9]+)(?:[/?#].*)?$`,
);

/** A pasted Spotify link or URI as a URI, or null when the text is not one. */
export function parseSpotifyLink(text: string): string | null {
  const s = text.trim();
  const m = URI_RE.exec(s) ?? LINK_RE.exec(s);
  return m ? `spotify:${m[1]}:${m[2]}` : null;
}

/** Opens the results page of the Spotify app. */
export function searchUri(query: string): string | null {
  const q = query.trim().slice(0, 200);
  if (!q) return null;
  // encodeURIComponent leaves !'()* alone; the backend only accepts letters, digits and -_.~%
  const encoded = encodeURIComponent(q).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `spotify:search:${encoded}`;
}
