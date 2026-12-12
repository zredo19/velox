/**
 * Pure adapter between the main-thread `ambient` store and the scene worker protocol:
 * derives agent counts, suppresses no-op duplicates, and caps dispatches to ~4 Hz.
 */
import { agentCounts, type AmbientState } from "../lib/ambient";
import type { SceneAmbientSignals } from "./types";

/** Maximum ~4 updates per second to the scene worker. */
export const AMBIENT_MIN_INTERVAL_MS = 250;

export function toSceneAmbientSignals(ambient: AmbientState): SceneAmbientSignals {
  const { working, blocked, idle } = agentCounts(ambient.agents);
  return {
    working,
    blocked,
    idle,
    musicPlaying: ambient.musicPlaying,
    palette: ambient.albumPalette ? [...ambient.albumPalette] : null,
  };
}

function samePalette(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function sameSceneAmbientSignals(
  a: SceneAmbientSignals | null,
  b: SceneAmbientSignals,
): boolean {
  if (!a) return false;
  return (
    a.working === b.working &&
    a.blocked === b.blocked &&
    a.idle === b.idle &&
    a.musicPlaying === b.musicPlaying &&
    samePalette(a.palette, b.palette)
  );
}

export interface ThrottledAmbientSender {
  /** Submit the latest ambient state; sends immediately if due and changed, otherwise coalesces. */
  push(ambient: AmbientState): void;
  /** Cancel any pending trailing dispatch. */
  dispose(): void;
}

export interface ThrottleClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
}

const DEFAULT_CLOCK: ThrottleClock = {
  now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

/**
 * Leading + trailing throttled dispatcher that only forwards `SceneAmbientSignals` when
 * counts, playback state, or album palette actually change, at most once per `minIntervalMs`.
 */
export function createThrottledAmbientSender(
  send: (signals: SceneAmbientSignals) => void,
  minIntervalMs = AMBIENT_MIN_INTERVAL_MS,
  clock: ThrottleClock = DEFAULT_CLOCK,
): ThrottledAmbientSender {
  let lastSent: SceneAmbientSignals | null = null;
  let lastQueued: SceneAmbientSignals | null = null;
  let lastSentAt = -Infinity;
  let pending: SceneAmbientSignals | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const emit = (signals: SceneAmbientSignals, now: number) => {
    lastSent = signals;
    lastQueued = signals;
    lastSentAt = now;
    pending = null;
    send(signals);
  };

  return {
    push(ambient) {
      if (disposed) return;
      const next = toSceneAmbientSignals(ambient);
      if (sameSceneAmbientSignals(lastQueued, next)) return;
      lastQueued = next;

      const now = clock.now();
      const elapsed = now - lastSentAt;
      if (elapsed >= minIntervalMs) {
        if (timer !== undefined) {
          clock.clearTimeout(timer);
          timer = undefined;
        }
        emit(next, now);
        return;
      }

      pending = next;
      if (timer === undefined) {
        const wait = Math.max(0, minIntervalMs - elapsed);
        timer = clock.setTimeout(() => {
          timer = undefined;
          if (disposed || !pending) return;
          const queued = pending;
          pending = null;
          if (!sameSceneAmbientSignals(lastSent, queued)) {
            emit(queued, clock.now());
          }
        }, wait);
      }
    },

    dispose() {
      disposed = true;
      pending = null;
      if (timer !== undefined) {
        clock.clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}
