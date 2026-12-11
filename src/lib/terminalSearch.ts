/**
 * Find-in-terminal helpers: colour handling for the search highlights, the result counter
 * text, and a tiny request bus so the shortcut handler and the Command Palette can open the
 * search bar of whichever terminal is focused without threading props through the app.
 */

/** Matches drawn at most; past this the counter shows "1000+". Mirrors the addon default. */
export const SEARCH_HIGHLIGHT_LIMIT = 1000;

/** Request id used by the remote (team) terminal mirror, which has no local session id. */
export const REMOTE_TERMINAL_SEARCH_ID = "__remote__";

type RGB = [number, number, number];

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function toHex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((v) => clampByte(v).toString(16).padStart(2, "0")).join("")}`;
}

function parseRgb(value: string): RGB | null {
  const v = value.trim().toLowerCase();

  const hex = /^#([0-9a-f]{3,8})$/.exec(v);
  if (hex) {
    const h = hex[1];
    if (h.length === 3 || h.length === 4) {
      return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16)) as RGB;
    }
    if (h.length === 6 || h.length === 8) {
      return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
    }
    return null;
  }

  // rgb(1, 2, 3) / rgba(1, 2, 3, 0.5) / rgb(1 2 3 / 50%)
  const rgb = /^rgba?\(([^)]*)\)$/.exec(v);
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3);
    if (parts.length < 3) return null;
    const channels = parts.map((p) =>
      p.endsWith("%") ? (parseFloat(p) / 100) * 255 : parseFloat(p),
    );
    return channels.some((c) => Number.isNaN(c)) ? null : (channels.map(clampByte) as RGB);
  }

  // Chromium serializes color-mix() results as color(srgb r g b [/ a]) with 0..1 channels.
  const srgb = /^color\(srgb\s+([^)]*)\)$/.exec(v);
  if (srgb) {
    const parts = srgb[1].split(/[\s/]+/).filter(Boolean).slice(0, 3);
    if (parts.length < 3) return null;
    const channels = parts.map((p) =>
      p.endsWith("%") ? (parseFloat(p) / 100) * 255 : parseFloat(p) * 255,
    );
    return channels.some((c) => Number.isNaN(c)) ? null : (channels.map(clampByte) as RGB);
  }

  return null;
}

/** Converts a computed CSS colour to `#rrggbb` (alpha is dropped), or null if unknown. */
export function cssColorToHex(value: string | null | undefined): string | null {
  if (!value) return null;
  const rgb = parseRgb(value);
  return rgb ? toHex(rgb) : null;
}

/** Mixes two `#rrggbb` colours; `weight` is the share of `a` (0..1). */
export function mixHex(a: string, b: string, weight: number): string {
  const ca = parseRgb(a);
  const cb = parseRgb(b);
  if (!ca || !cb) return a;
  const w = Math.max(0, Math.min(1, weight));
  return toHex([0, 1, 2].map((i) => ca[i] * w + cb[i] * (1 - w)) as RGB);
}

/** Shape of `ISearchDecorationOptions` from `@xterm/addon-search`. */
export interface SearchHighlightColors {
  matchBackground: string;
  matchOverviewRuler: string;
  activeMatchBackground: string;
  activeMatchBorder: string;
  activeMatchColorOverviewRuler: string;
}

/**
 * Highlight colours derived from the theme accent and the colour behind the text. xterm only
 * accepts opaque `#RRGGBB` here, so the translucency is baked in by mixing with the background.
 */
export function buildSearchHighlightColors(
  accent: string,
  background: string,
  mode: "dark" | "light",
): SearchHighlightColors {
  const matchWeight = mode === "light" ? 0.22 : 0.3;
  const activeWeight = mode === "light" ? 0.45 : 0.6;
  return {
    matchBackground: mixHex(accent, background, matchWeight),
    matchOverviewRuler: accent,
    activeMatchBackground: mixHex(accent, background, activeWeight),
    activeMatchBorder: accent,
    activeMatchColorOverviewRuler: accent,
  };
}

/** Whether `pattern` compiles as a JavaScript regular expression. */
export function isValidSearchRegex(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export type SearchCounterState =
  | { kind: "empty" }
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "position"; current: number; total: number }
  | { kind: "count"; total: number; overLimit: boolean };

/**
 * What the counter next to the search field shows. `resultIndex` is -1 when no match is
 * selected or when there are more matches than the highlight limit.
 */
export function getSearchCounterState(
  query: string,
  invalid: boolean,
  results: { resultIndex: number; resultCount: number } | null,
  limit = SEARCH_HIGHLIGHT_LIMIT,
): SearchCounterState {
  if (!query) return { kind: "empty" };
  if (invalid) return { kind: "invalid" };
  if (!results || results.resultCount === 0) return { kind: "none" };
  if (results.resultIndex >= 0) {
    return { kind: "position", current: results.resultIndex + 1, total: results.resultCount };
  }
  return {
    kind: "count",
    total: results.resultCount,
    overLimit: results.resultCount >= limit,
  };
}

// ---- Request bus --------------------------------------------------------------------------

type SearchRequestListener = () => void;
const searchListeners = new Map<string, Set<SearchRequestListener>>();

/** Asks the terminal identified by `targetId` (a session id) to open and focus its search bar. */
export function requestTerminalSearch(targetId: string): boolean {
  const listeners = searchListeners.get(targetId);
  if (!listeners || listeners.size === 0) return false;
  for (const listener of [...listeners]) listener();
  return true;
}

/** Registers a terminal for search requests; returns the unsubscribe function. */
export function onTerminalSearchRequest(
  targetId: string,
  listener: SearchRequestListener,
): () => void {
  let listeners = searchListeners.get(targetId);
  if (!listeners) {
    listeners = new Set();
    searchListeners.set(targetId, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = searchListeners.get(targetId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) searchListeners.delete(targetId);
  };
}
