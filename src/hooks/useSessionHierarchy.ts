import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionGraphSnapshot, SessionRecord } from "../types/ipc";
import { veloxApi } from "../lib/tauri";
import {
  buildHierarchy,
  EMPTY_HIERARCHY,
  hierarchiesEqual,
  planStopReporting,
  planVassalChanges,
  type SessionHierarchy,
  type VassalChangeAction,
} from "../lib/sessionHierarchy";
import { useT } from "../i18n";

export interface UseSessionHierarchyOptions {
  sessions: SessionRecord[];
  onError?: (message: string) => void;
}

export interface UseSessionHierarchyResult {
  hierarchy: SessionHierarchy;
  applyVassals: (leaderId: string, desiredIds: readonly string[]) => Promise<boolean>;
  stopReporting: (sessionId: string) => Promise<boolean>;
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

async function runAction(action: VassalChangeAction): Promise<SessionGraphSnapshot> {
  if (action.kind === "set") {
    return veloxApi.setSessionLeader(action.sessionId, action.leaderId);
  }
  if (action.kind === "pin-none") {
    return veloxApi.setSessionLeader(action.sessionId, null);
  }
  const afterReset = await veloxApi.resetSessionLeader(action.sessionId);
  const node = afterReset.nodes.find((n) => n.sessionId === action.sessionId);
  if (node?.leaderId === action.previousLeaderId) {
    return veloxApi.setSessionLeader(action.sessionId, null);
  }
  return afterReset;
}

/**
 * App-level session hierarchy hook.
 * Loads the graph snapshot, listens to `session-graph-updated`, and keeps a structurally
 * stable `hierarchy` reference so high-frequency traffic events never trigger needless
 * sidebar re-renders.
 */
export function useSessionHierarchy({
  sessions,
  onError,
}: UseSessionHierarchyOptions): UseSessionHierarchyResult {
  const t = useT();
  const [hierarchy, setHierarchy] = useState<SessionHierarchy>(EMPTY_HIERARCHY);

  const sessionIdsKey = useMemo(() => sessions.map((s) => s.id).join("\0"), [sessions]);
  const sessionIds = useMemo(
    () => (sessionIdsKey ? sessionIdsKey.split("\0") : []),
    [sessionIdsKey],
  );

  const sessionIdsRef = useRef<readonly string[]>(sessionIds);
  sessionIdsRef.current = sessionIds;
  const snapshotRef = useRef<SessionGraphSnapshot | null>(null);
  const hierarchyRef = useRef<SessionHierarchy>(hierarchy);
  hierarchyRef.current = hierarchy;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const tRef = useRef(t);
  tRef.current = t;

  const commitSnapshot = useCallback((nextSnap: SessionGraphSnapshot | null) => {
    snapshotRef.current = nextSnap;
    const next = buildHierarchy(nextSnap, sessionIdsRef.current);
    setHierarchy((prev) => (hierarchiesEqual(prev, next) ? prev : next));
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void veloxApi
      .onSessionGraphUpdated((snap) => {
        if (active) commitSnapshot(snap);
      })
      .then((fn) => {
        if (!active) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    void veloxApi
      .getSessionGraph()
      .then((snap) => {
        if (active) commitSnapshot(snap);
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, [commitSnapshot]);

  // Re-align vassal ordering and prune removed sessions whenever the session list changes.
  useEffect(() => {
    if (!snapshotRef.current) return;
    const next = buildHierarchy(snapshotRef.current, sessionIds);
    setHierarchy((prev) => (hierarchiesEqual(prev, next) ? prev : next));
  }, [sessionIds]);

  const applyVassals = useCallback(
    async (leaderId: string, desiredIds: readonly string[]): Promise<boolean> => {
      const actions = planVassalChanges(hierarchyRef.current, leaderId, desiredIds);
      if (actions.length === 0) return true;

      let lastSnap: SessionGraphSnapshot | null = null;
      try {
        for (const action of actions) {
          lastSnap = await runAction(action);
        }
        if (lastSnap) commitSnapshot(lastSnap);
        return true;
      } catch (err) {
        if (lastSnap) {
          commitSnapshot(lastSnap);
        } else {
          void veloxApi
            .getSessionGraph()
            .then((snap) => commitSnapshot(snap))
            .catch(() => {});
        }
        onErrorRef.current?.(tRef.current("team.toast.error", { detail: formatError(err) }));
        return false;
      }
    },
    [commitSnapshot],
  );

  const stopReporting = useCallback(
    async (sessionId: string): Promise<boolean> => {
      const action = planStopReporting(hierarchyRef.current, sessionId);
      if (!action) return true;
      try {
        const snap = await runAction(action);
        commitSnapshot(snap);
        return true;
      } catch (err) {
        onErrorRef.current?.(tRef.current("team.toast.error", { detail: formatError(err) }));
        return false;
      }
    },
    [commitSnapshot],
  );

  return { hierarchy, applyVassals, stopReporting };
}
