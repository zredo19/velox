import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { veloxApi } from "../lib/tauri";
import type { LeaderSource, LocalMessageEvent, SessionGraphSnapshot } from "../types/ipc";

const PULSE_DURATION_MS = 1050;
const FAILED_NODE_FLASH_MS = 1150;
const QUEUED_SAFETY_TIMEOUT_MS = 25_000;

export interface GraphPulse {
  id: string;
  fromSessionId: string;
  toSessionId: string;
  status: "delivered" | "failed";
}

export interface UseSessionGraphOptions {
  /** Called whenever a backend mutation rejects (e.g. cycle detection). */
  onActionError?: (message: string) => void;
}

export interface UseSessionGraphResult {
  snapshot: SessionGraphSnapshot | null;
  loading: boolean;
  error: string | null;
  pulses: GraphPulse[];
  /** Session ids currently waiting for a queued message to be delivered. */
  queuedTargets: Record<string, boolean>;
  /** Session ids briefly flashing red after a failed delivery. */
  failedNodes: Record<string, boolean>;
  clearError: () => void;
  confirmLeader: (sessionId: string, leaderId: string) => Promise<boolean>;
  /** Stops a session from reporting to its current leader (always truly removes it, even if inferred). */
  stopReporting: (sessionId: string, source: LeaderSource | null) => Promise<boolean>;
  clearHistory: () => Promise<boolean>;
}

/**
 * Subscribes to the live session graph snapshot and `team-local-message` events while mounted.
 * All animation states (in-flight pulses, queued rings, failure flashes) are event-driven and
 * auto-expire with one-shot timeouts so idle graphs run zero timers or rAF loops.
 */
export function useSessionGraph(options: UseSessionGraphOptions = {}): UseSessionGraphResult {
  const [snapshot, setSnapshot] = useState<SessionGraphSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pulses, setPulses] = useState<GraphPulse[]>([]);
  const [queuedTargets, setQueuedTargets] = useState<Record<string, boolean>>({});
  const [failedNodes, setFailedNodes] = useState<Record<string, boolean>>({});

  const onActionErrorRef = useRef(options.onActionError);
  onActionErrorRef.current = options.onActionError;

  // Track active one-shot timers so unmount leaves zero dangling callbacks.
  const timersRef = useRef<Set<number>>(new Set());
  // Map queued message id -> { toSessionId, safetyTimer }.
  const queuedByMessageRef = useRef<Map<string, { toSessionId: string; timer: number }>>(new Map());
  // Latest failure flash timer per target node.
  const failedTimerByNodeRef = useRef<Map<string, number>>(new Map());
  const pulseSeqRef = useRef(0);

  const scheduleTimer = useCallback((fn: () => void, ms: number): number => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  const cancelTimer = useCallback((id: number) => {
    window.clearTimeout(id);
    timersRef.current.delete(id);
  }, []);

  const syncQueuedTargets = useCallback(() => {
    const next: Record<string, boolean> = {};
    for (const entry of queuedByMessageRef.current.values()) {
      next[entry.toSessionId] = true;
    }
    setQueuedTargets(next);
  }, []);

  const handleLocalMessage = useCallback(
    (ev: LocalMessageEvent) => {
      if (ev.status === "queued") {
        const existing = queuedByMessageRef.current.get(ev.id);
        if (existing) cancelTimer(existing.timer);
        const timer = scheduleTimer(() => {
          queuedByMessageRef.current.delete(ev.id);
          syncQueuedTargets();
        }, QUEUED_SAFETY_TIMEOUT_MS);
        queuedByMessageRef.current.set(ev.id, { toSessionId: ev.toSessionId, timer });
        syncQueuedTargets();
        return;
      }

      // Terminal status ("delivered" | "failed"): clear queued state for this message id.
      const queued = queuedByMessageRef.current.get(ev.id);
      if (queued) {
        cancelTimer(queued.timer);
        queuedByMessageRef.current.delete(ev.id);
        syncQueuedTargets();
      }

      // Spawn a luminous (delivered) or crimson (failed) pulse along the connecting edge.
      if (ev.fromSessionId && ev.toSessionId && ev.fromSessionId !== ev.toSessionId) {
        pulseSeqRef.current += 1;
        const pulseId = `${ev.id}:${pulseSeqRef.current}`;
        const pulse: GraphPulse = {
          id: pulseId,
          fromSessionId: ev.fromSessionId,
          toSessionId: ev.toSessionId,
          status: ev.status,
        };
        setPulses((prev) => [...prev.slice(-19), pulse]);
        scheduleTimer(() => {
          setPulses((prev) => prev.filter((p) => p.id !== pulseId));
        }, PULSE_DURATION_MS);
      }

      // Briefly flash the destination node on failure.
      if (ev.status === "failed" && ev.toSessionId) {
        const prevTimer = failedTimerByNodeRef.current.get(ev.toSessionId);
        if (prevTimer !== undefined) cancelTimer(prevTimer);
        setFailedNodes((prev) => (prev[ev.toSessionId] ? prev : { ...prev, [ev.toSessionId]: true }));
        const timer = scheduleTimer(() => {
          failedTimerByNodeRef.current.delete(ev.toSessionId);
          setFailedNodes((prev) => {
            if (!prev[ev.toSessionId]) return prev;
            const copy = { ...prev };
            delete copy[ev.toSessionId];
            return copy;
          });
        }, FAILED_NODE_FLASH_MS);
        failedTimerByNodeRef.current.set(ev.toSessionId, timer);
      }
    },
    [cancelTimer, scheduleTimer, syncQueuedTargets],
  );

  useEffect(() => {
    let disposed = false;
    let unlistenGraph: (() => void) | undefined;
    let unlistenMessages: (() => void) | undefined;

    void veloxApi
      .onSessionGraphUpdated((next) => {
        if (!disposed) {
          setSnapshot(next);
          setLoading(false);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenGraph = fn;
      })
      .catch(() => {});

    void veloxApi
      .onTeamLocalMessage((ev) => {
        if (!disposed) handleLocalMessage(ev);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenMessages = fn;
      })
      .catch(() => {});

    void veloxApi
      .getSessionGraph()
      .then((snap) => {
        if (!disposed) {
          setSnapshot(snap);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!disposed) {
          setError(getErrorMessage(err, "Failed to load session graph"));
          setLoading(false);
        }
      });

    return () => {
      disposed = true;
      unlistenGraph?.();
      unlistenMessages?.();
      for (const timer of timersRef.current) {
        window.clearTimeout(timer);
      }
      timersRef.current.clear();
      queuedByMessageRef.current.clear();
      failedTimerByNodeRef.current.clear();
    };
  }, [handleLocalMessage]);

  const clearError = useCallback(() => setError(null), []);

  const reportError = useCallback((err: unknown, fallback: string) => {
    const msg = getErrorMessage(err, fallback);
    setError(msg);
    onActionErrorRef.current?.(msg);
  }, []);

  const confirmLeader = useCallback(
    async (sessionId: string, leaderId: string): Promise<boolean> => {
      try {
        const next = await veloxApi.setSessionLeader(sessionId, leaderId);
        setSnapshot(next);
        setError(null);
        return true;
      } catch (err) {
        reportError(err, "Could not confirm leader");
        return false;
      }
    },
    [reportError],
  );

  const stopReporting = useCallback(
    async (sessionId: string, source: LeaderSource | null): Promise<boolean> => {
      try {
        if (source === "explicit") {
          const afterReset = await veloxApi.resetSessionLeader(sessionId);
          const updatedNode = afterReset.nodes.find((n) => n.sessionId === sessionId);
          if (updatedNode && updatedNode.leaderId !== null) {
            const afterPinNone = await veloxApi.setSessionLeader(sessionId, null);
            setSnapshot(afterPinNone);
          } else {
            setSnapshot(afterReset);
          }
        } else {
          const next = await veloxApi.setSessionLeader(sessionId, null);
          setSnapshot(next);
        }
        setError(null);
        return true;
      } catch (err) {
        reportError(err, "Could not update team membership");
        return false;
      }
    },
    [reportError],
  );

  const clearHistory = useCallback(async (): Promise<boolean> => {
    try {
      const next = await veloxApi.clearSessionGraphHistory();
      setSnapshot(next);
      setError(null);
      return true;
    } catch (err) {
      reportError(err, "Could not clear session graph history");
      return false;
    }
  }, [reportError]);

  return {
    snapshot,
    loading,
    error,
    pulses,
    queuedTargets,
    failedNodes,
    clearError,
    confirmLeader,
    stopReporting,
    clearHistory,
  };
}
