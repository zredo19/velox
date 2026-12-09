import { useCallback, useSyncExternalStore } from "react";

/**
 * Latest raw window title (OSC 0/2) each terminal reported, kept outside React state so a
 * title change only re-renders the rows that show that session, never the whole app.
 * Agents animate a spinner glyph in their title several times a second; listeners are only
 * notified when the raw title actually changes, and consumers clean it with `cleanAgentTitle`.
 */
const titles = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

export function setSessionWindowTitle(sessionId: string, title: string): void {
  if (titles.get(sessionId) === title) return;
  titles.set(sessionId, title);
  const subs = listeners.get(sessionId);
  if (subs) for (const cb of subs) cb();
}

export function getSessionWindowTitle(sessionId: string): string {
  return titles.get(sessionId) ?? "";
}

function subscribe(sessionId: string, cb: () => void): () => void {
  let subs = listeners.get(sessionId);
  if (!subs) {
    subs = new Set();
    listeners.set(sessionId, subs);
  }
  subs.add(cb);
  return () => {
    subs?.delete(cb);
    if (subs?.size === 0) listeners.delete(sessionId);
  };
}

/**
 * Subscribes to one session's window title, run through `select` (for example
 * `cleanAgentTitle`). Re-renders only when the selected value changes, so spinner frames that
 * clean to the same task label cost nothing.
 */
export function useSessionWindowTitle<T>(
  sessionId: string | null | undefined,
  select: (raw: string) => T,
): T {
  const sub = useCallback(
    (cb: () => void) => (sessionId ? subscribe(sessionId, cb) : () => {}),
    [sessionId],
  );
  const getSnapshot = useCallback(
    () => select(sessionId ? getSessionWindowTitle(sessionId) : ""),
    [sessionId, select],
  );
  return useSyncExternalStore(sub, getSnapshot, getSnapshot);
}
