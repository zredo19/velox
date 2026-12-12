import { useSyncExternalStore } from "react";

const STORAGE_KEY = "velox.showAgentCrew";
const listeners = new Set<() => void>();

let cached: boolean = readFromStorage();

function readFromStorage(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function getShowAgentCrew(): boolean {
  return cached;
}

export function setShowAgentCrew(next: boolean): void {
  if (cached === next) return;
  cached = next;
  try {
    localStorage.setItem(STORAGE_KEY, next ? "true" : "false");
  } catch {
    // Ignore storage write errors
  }
  for (const cb of listeners) cb();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Reactive preference for showing the pixel AgentCrew footer in the sidebar (on by default). */
export function useShowAgentCrew(): boolean {
  return useSyncExternalStore(subscribe, getShowAgentCrew, () => true);
}
