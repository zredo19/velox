/**
 * Ambient signals shared by the visual and stats features (album colours, music, what the
 * agents are doing). One small main-thread store so features can read each other's signals
 * without importing each other:
 *
 * - Spotify (SpotifyPanel / useSpotify) WRITES `albumPalette` and `musicPlaying`.
 * - App.tsx WRITES `agents` (the same map it keeps for the sidebar).
 * - Backgrounds and the daily stats panel only READ.
 *
 * Writers call `setAmbient` with a partial update; equal values do not notify.
 */
import { useSyncExternalStore } from "react";
import type { AgentActivity } from "./agentActivity";

export interface AmbientState {
  /** Dominant colours of the album art now playing, dominant first, "#rrggbb". null = none. */
  albumPalette: readonly string[] | null;
  /** Some music (Spotify or Flow) is playing right now. */
  musicPlaying: boolean;
  /** sessionId -> current activity, for every open local session. */
  agents: Readonly<Record<string, AgentActivity | null>>;
}

export const EMPTY_AMBIENT: AmbientState = {
  albumPalette: null,
  musicPlaying: false,
  agents: {},
};

let state: AmbientState = EMPTY_AMBIENT;
const listeners = new Set<() => void>();

function samePalette(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((c, i) => c === b[i]);
}

export function getAmbient(): AmbientState {
  return state;
}

export function setAmbient(patch: Partial<AmbientState>): void {
  const next: AmbientState = { ...state, ...patch };
  if (
    samePalette(next.albumPalette, state.albumPalette) &&
    next.musicPlaying === state.musicPlaying &&
    next.agents === state.agents
  ) {
    return;
  }
  state = next;
  for (const l of listeners) l();
}

export function subscribeAmbient(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Counts of agents by activity, from `agents`. */
export function agentCounts(agents: AmbientState["agents"]): {
  working: number;
  blocked: number;
  idle: number;
} {
  let working = 0;
  let blocked = 0;
  let idle = 0;
  for (const a of Object.values(agents)) {
    if (a === "working") working += 1;
    else if (a === "blocked") blocked += 1;
    else idle += 1;
  }
  return { working, blocked, idle };
}

export function useAmbient(): AmbientState {
  return useSyncExternalStore(subscribeAmbient, getAmbient, getAmbient);
}
