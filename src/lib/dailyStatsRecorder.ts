/**
 * Live collector and throttled persistence layer for Velox daily stats.
 * Subscribes to `ambient` for agent activity and music, receives Flow focus state
 * from `DailyStatsHost`, and persists to localStorage every 30s and on unload.
 */
import { useSyncExternalStore } from "react";
import { getAmbient, subscribeAmbient, type AmbientState } from "./ambient";
import {
  createEmptyDailyStatsState,
  DAILY_STATS_STORAGE_KEY,
  deserializeDailyStats,
  MAX_RECOVERY_GAP_MS,
  reduceDailyStats,
  serializeDailyStats,
  type DailyStatsEvent,
  type DailyStatsState,
} from "./dailyStats";

const PERSIST_INTERVAL_MS = 30_000;

let state: DailyStatsState = createEmptyDailyStatsState();
let started = false;
let dirty = false;
let lastPersistAt = 0;
let lastAgentsRef: AmbientState["agents"] | null = null;
let ambientMusicPlaying = false;
let flowMusicPlaying = false;
let flowFocusActive = false;

const stateListeners = new Set<() => void>();

// Lightweight modal visibility store shared by Ctrl+Shift+Y host and UsageModal button.
let modalOpen = false;
const modalListeners = new Set<() => void>();

function notifyState(): void {
  for (const l of stateListeners) l();
}

function notifyModal(): void {
  for (const l of modalListeners) l();
}

function hasActiveSignals(s: DailyStatsState): boolean {
  if (s.live.focusActive || s.live.musicPlaying) return true;
  for (const activity of Object.values(s.live.agents)) {
    if (activity === "working") return true;
  }
  return false;
}

function readStorage(): string | null {
  try {
    return globalThis.localStorage?.getItem(DAILY_STATS_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(s: DailyStatsState, now: number): void {
  try {
    globalThis.localStorage?.setItem(DAILY_STATS_STORAGE_KEY, serializeDailyStats(s));
    dirty = false;
    lastPersistAt = now;
  } catch {
    // Storage full or unavailable
  }
}

function dispatch(event: DailyStatsEvent): void {
  state = reduceDailyStats(state, event);
  dirty = true;
  notifyState();
}

function syncCombinedMusic(now: number): void {
  const combined = ambientMusicPlaying || flowMusicPlaying;
  if (combined !== state.live.musicPlaying) {
    dispatch({
      type: "music",
      playing: combined,
      now,
      maxElapsedMs: MAX_RECOVERY_GAP_MS,
    });
  }
}

function syncFromAmbient(now: number): void {
  const ambient = getAmbient();
  if (ambient.agents !== lastAgentsRef) {
    lastAgentsRef = ambient.agents;
    dispatch({
      type: "agents",
      agents: ambient.agents,
      now,
      maxElapsedMs: MAX_RECOVERY_GAP_MS,
    });
  }
  if (ambient.musicPlaying !== ambientMusicPlaying) {
    ambientMusicPlaying = ambient.musicPlaying;
    syncCombinedMusic(now);
  }
}

/** Called by DailyStatsHost whenever `useFlow()` transitions focus or playback state. */
export function syncFlowSignals(focusActive: boolean, flowPlaying: boolean): void {
  if (!started) startDailyStatsRecorder();
  const now = Date.now();
  if (focusActive !== flowFocusActive) {
    flowFocusActive = focusActive;
    dispatch({
      type: "focus",
      active: focusActive,
      now,
      maxElapsedMs: MAX_RECOVERY_GAP_MS,
    });
  }
  if (flowPlaying !== flowMusicPlaying) {
    flowMusicPlaying = flowPlaying;
    syncCombinedMusic(now);
  }
}

function handlePeriodicFlush(): void {
  const now = Date.now();
  const active = hasActiveSignals(state);
  if (!active && !dirty) return;
  if (active) {
    dispatch({ type: "tick", now, maxElapsedMs: MAX_RECOVERY_GAP_MS });
  }
  if (dirty && now - lastPersistAt >= PERSIST_INTERVAL_MS - 1_000) {
    writeStorage(state, now);
  }
}

function handleUnload(): void {
  if (!started) return;
  const now = Date.now();
  state = reduceDailyStats(state, {
    type: "close",
    now,
    maxElapsedMs: MAX_RECOVERY_GAP_MS,
  });
  lastAgentsRef = null;
  ambientMusicPlaying = false;
  flowMusicPlaying = false;
  flowFocusActive = false;
  writeStorage(state, now);
}

/**
 * Starts the daily stats collector once per window lifecycle.
 * Safe to invoke multiple times (e.g. under React StrictMode).
 */
export function startDailyStatsRecorder(): void {
  if (started) return;
  started = true;

  const now = Date.now();
  state = deserializeDailyStats(readStorage(), now, MAX_RECOVERY_GAP_MS);
  lastPersistAt = now;

  // Persist immediately if crash recovery settled an open span or pruned old days.
  writeStorage(state, now);

  syncFromAmbient(now);
  subscribeAmbient(() => {
    syncFromAmbient(Date.now());
  });

  if (typeof window !== "undefined") {
    window.setInterval(handlePeriodicFlush, PERSIST_INTERVAL_MS);
    window.addEventListener("beforeunload", handleUnload);
    window.addEventListener("pagehide", handleUnload);
  }

  notifyState();
}

export function getDailyStatsState(): DailyStatsState {
  return state;
}

export function subscribeDailyStats(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export function useDailyStatsState(): DailyStatsState {
  return useSyncExternalStore(subscribeDailyStats, getDailyStatsState, getDailyStatsState);
}

export function openDailyStats(): void {
  if (modalOpen) return;
  modalOpen = true;
  notifyModal();
}

export function closeDailyStats(): void {
  if (!modalOpen) return;
  modalOpen = false;
  notifyModal();
}

export function toggleDailyStats(): void {
  modalOpen = !modalOpen;
  notifyModal();
}

function getDailyStatsOpen(): boolean {
  return modalOpen;
}

function subscribeDailyStatsOpen(listener: () => void): () => void {
  modalListeners.add(listener);
  return () => {
    modalListeners.delete(listener);
  };
}

export function useDailyStatsOpen(): boolean {
  return useSyncExternalStore(
    subscribeDailyStatsOpen,
    getDailyStatsOpen,
    getDailyStatsOpen,
  );
}
