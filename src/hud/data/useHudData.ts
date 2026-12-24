/**
 * Main HUD data hook. Subscribes to graph updates, local messages, spawn requests,
 * PTY byte throughput (length only), and `get_hud_metrics` only while `enabled` is true.
 * Rebuilds `HudSignals` at most 4 Hz (250 ms) and hands out a fresh `events` array per batch.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { getSessionWindowTitle } from "../../hooks/useSessionTaskTitle.ts";
import { useMcpSnapshot, useSystemTelemetrySnapshot } from "../../hooks/useSystemTelemetry.ts";
import type { AgentActivity } from "../../lib/agentActivity.ts";
import { useAmbient } from "../../lib/ambient.ts";
import { cleanAgentTitle } from "../../lib/sessionTitles.ts";
import { veloxApi } from "../../lib/tauri.ts";
import type {
  HudMetrics,
  SessionGraphSnapshot,
  SessionRecord,
  SpawnRequestTicket,
  TeamSnapshot,
  UsageSnapshot,
} from "../../types/ipc.ts";
import {
  appendHudEvents,
  deriveSessionEvents,
  graphMessageToHudEvent,
  localMessageToHudEvent,
  spawnTicketToHudEvent,
} from "./events.ts";
import { startMetricsPoller } from "./metrics.ts";
import { buildHudSignals } from "./signals.ts";
import { createThroughputMeter, createTokensHistory } from "./throughput.ts";
import type { HudEvent, HudSignals } from "./types.ts";

export const HUD_SIGNALS_INTERVAL_MS = 250;
const SEEN_ID_CAP = 500;
const EMPTY_EVENTS: readonly HudEvent[] = [];

export interface HudDataInput {
  sessions: SessionRecord[];
  activeSessionId: string | null;
  activity: Record<string, AgentActivity | null>;
  workingSinceRef: RefObject<Record<string, number>>;
  team: TeamSnapshot | null;
  usageSnapshot: UsageSnapshot | null;
}

export interface HudDataResult {
  signals: HudSignals | null;
  events: readonly HudEvent[];
  log: readonly HudEvent[];
}

function localDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function rememberId(seen: Set<string>, id: string): boolean {
  if (!id || seen.has(id)) return false;
  seen.add(id);
  if (seen.size > SEEN_ID_CAP) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

function readTaskTitles(sessions: readonly SessionRecord[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const s of sessions) {
    const raw = getSessionWindowTitle(s.id);
    out[s.id] = raw ? cleanAgentTitle(raw, { sessionTitle: s.title, cwd: s.cwd }) : null;
  }
  return out;
}

export function useHudData(input: HudDataInput, enabled: boolean): HudDataResult {
  const telemetry = useSystemTelemetrySnapshot();
  const mcp = useMcpSnapshot();
  const ambient = useAmbient();

  const [state, setState] = useState<HudDataResult>({
    signals: null,
    events: EMPTY_EVENTS,
    log: EMPTY_EVENTS,
  });

  const inputRef = useRef(input);
  inputRef.current = input;
  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;
  const mcpRef = useRef(mcp);
  mcpRef.current = mcp;
  const ambientRef = useRef(ambient);
  ambientRef.current = ambient;

  const graphRef = useRef<SessionGraphSnapshot | null>(null);
  const metricsRef = useRef<HudMetrics | null>(null);
  const meterRef = useRef(createThroughputMeter());
  const tokensHistoryRef = useRef(createTokensHistory());
  const prevSignalsRef = useRef<HudSignals | null>(null);
  const pendingEventsRef = useRef<HudEvent[]>([]);
  const logRef = useRef<HudEvent[]>([]);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const seenSpawnIdsRef = useRef<Set<string>>(new Set());
  const turnsTodayRef = useRef({ day: localDateKey(Date.now()), count: 0 });
  const ptyUnsubsRef = useRef<Map<string, () => void>>(new Map());

  const awakeKey = enabled
    ? input.sessions
        .filter((s) => s.status !== "sleeping" && s.status !== "exited")
        .map((s) => s.id)
        .sort()
        .join("\0")
    : "";

  // Main HUD lifecycle: metrics poller, graph/message/spawn subscriptions, and 4 Hz flush loop.
  useEffect(() => {
    if (!enabled) {
      graphRef.current = null;
      metricsRef.current = null;
      prevSignalsRef.current = null;
      pendingEventsRef.current = [];
      logRef.current = [];
      seenMessageIdsRef.current.clear();
      seenSpawnIdsRef.current.clear();
      meterRef.current.clear();
      tokensHistoryRef.current.clear();
      setState({ signals: null, events: EMPTY_EVENTS, log: EMPTY_EVENTS });
      return;
    }

    let disposed = false;
    let graphSeeded = false;
    let spawnSeeded = false;
    let unlistenGraph: (() => void) | undefined;
    let unlistenMessages: (() => void) | undefined;
    let unlistenSpawns: (() => void) | undefined;

    const handleGraph = (snap: SessionGraphSnapshot) => {
      graphRef.current = snap;
      if (!graphSeeded) {
        graphSeeded = true;
        for (const msg of snap.recent) rememberId(seenMessageIdsRef.current, msg.id);
        return;
      }
      // `recent` is newest-first; walk oldest-first so the event log stays chronological.
      for (let i = snap.recent.length - 1; i >= 0; i -= 1) {
        const msg = snap.recent[i];
        if (rememberId(seenMessageIdsRef.current, msg.id)) {
          pendingEventsRef.current.push(graphMessageToHudEvent(msg));
        }
      }
    };

    const handleSpawns = (tickets: SpawnRequestTicket[]) => {
      if (!spawnSeeded) {
        spawnSeeded = true;
        for (const t of tickets) rememberId(seenSpawnIdsRef.current, t.requestId);
        return;
      }
      for (const t of tickets) {
        if (rememberId(seenSpawnIdsRef.current, t.requestId)) {
          pendingEventsRef.current.push(spawnTicketToHudEvent(t));
        }
      }
    };

    void veloxApi
      .onSessionGraphUpdated((snap) => {
        if (!disposed) handleGraph(snap);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenGraph = fn;
      })
      .catch(() => {});

    void veloxApi
      .getSessionGraph()
      .then((snap) => {
        if (!disposed) handleGraph(snap);
      })
      .catch(() => {});

    void veloxApi
      .onTeamLocalMessage((ev) => {
        if (disposed || ev.status === "queued") return;
        const hudEv = localMessageToHudEvent(ev);
        if (hudEv && rememberId(seenMessageIdsRef.current, ev.id)) {
          pendingEventsRef.current.push(hudEv);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenMessages = fn;
      })
      .catch(() => {});

    void veloxApi
      .onSpawnRequestsUpdated((tickets) => {
        if (!disposed) handleSpawns(tickets);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlistenSpawns = fn;
      })
      .catch(() => {});

    void veloxApi
      .listSpawnRequests()
      .then((tickets) => {
        if (!disposed) handleSpawns(tickets);
      })
      .catch(() => {});

    const stopMetrics = startMetricsPoller({
      getSessionIds: () => inputRef.current.sessions.map((s) => s.id),
      onMetrics: (next) => {
        metricsRef.current = next;
      },
    });

    const flush = () => {
      if (disposed) return;
      const now = Date.now();
      const cur = inputRef.current;
      const day = localDateKey(now);
      if (turnsTodayRef.current.day !== day) {
        turnsTodayRef.current = { day, count: 0 };
      }

      const validIds = new Set(cur.sessions.map((s) => s.id));
      meterRef.current.prune(validIds);
      const throughput = meterRef.current.sample(now);

      tokensHistoryRef.current.prune(validIds);
      if (metricsRef.current) {
        for (const m of metricsRef.current.sessions) {
          if (m.tokensOutPerMin !== null && validIds.has(m.sessionId)) {
            tokensHistoryRef.current.record(m.sessionId, m.tokensOutPerMin, now);
          }
        }
      }
      const tokensHistory = tokensHistoryRef.current.sample(now);

      const draft = buildHudSignals({
        now,
        sessions: cur.sessions,
        activeSessionId: cur.activeSessionId,
        activity: cur.activity,
        workingSince: cur.workingSinceRef.current ?? {},
        team: cur.team,
        graph: graphRef.current,
        usage: cur.usageSnapshot,
        telemetry: telemetryRef.current,
        mcp: mcpRef.current,
        music: {
          playing: ambientRef.current.musicPlaying,
          palette: ambientRef.current.albumPalette,
        },
        throughput,
        metrics: metricsRef.current,
        taskTitles: readTaskTitles(cur.sessions),
        turnsToday: turnsTodayRef.current.count,
        tokensHistory,
      });

      const derived = deriveSessionEvents(prevSignalsRef.current, draft);
      const queued = pendingEventsRef.current;
      pendingEventsRef.current = [];
      const batch = derived.length > 0 || queued.length > 0 ? [...derived, ...queued] : [];

      let addedTurns = 0;
      for (const ev of batch) {
        if (ev.kind === "turn-complete") addedTurns += 1;
      }
      if (addedTurns > 0) {
        turnsTodayRef.current.count += addedTurns;
      }
      const nextSignals =
        addedTurns > 0
          ? { ...draft, totals: { ...draft.totals, turnsToday: turnsTodayRef.current.count } }
          : draft;

      prevSignalsRef.current = nextSignals;

      if (batch.length > 0) {
        const nextLog = appendHudEvents(logRef.current, batch);
        logRef.current = nextLog;
        setState({ signals: nextSignals, events: batch, log: nextLog });
      } else {
        setState((prev) => ({
          signals: nextSignals,
          events: prev.events.length === 0 ? prev.events : EMPTY_EVENTS,
          log: prev.log,
        }));
      }
    };

    flush();
    const timer = globalThis.setInterval(flush, HUD_SIGNALS_INTERVAL_MS);

    return () => {
      disposed = true;
      globalThis.clearInterval(timer);
      stopMetrics();
      unlistenGraph?.();
      unlistenMessages?.();
      unlistenSpawns?.();
    };
  }, [enabled]);

  // Diff per-session PTY byte counters without churning subscriptions for unchanged sessions.
  useEffect(() => {
    const subs = ptyUnsubsRef.current;
    if (!enabled) {
      for (const unsub of subs.values()) unsub();
      subs.clear();
      return;
    }

    let disposed = false;
    const desired = new Set(awakeKey ? awakeKey.split("\0") : []);

    for (const [id, unsub] of subs) {
      if (!desired.has(id)) {
        unsub();
        subs.delete(id);
      }
    }

    for (const id of desired) {
      if (subs.has(id)) continue;
      // Reserve slot synchronously so a fast cleanup cancels the pending subscription.
      let cancelled = false;
      let realUnsub: (() => void) | undefined;
      const cancel = () => {
        cancelled = true;
        realUnsub?.();
      };
      subs.set(id, cancel);

      void veloxApi
        .subscribePtyOutput(id, (chunk) => {
          if (!cancelled && !disposed) {
            meterRef.current.record(id, chunk.data.byteLength, Date.now());
          }
        })
        .then((fn) => {
          if (cancelled || disposed) fn();
          else realUnsub = fn;
        })
        .catch(() => {
          if (subs.get(id) === cancel) subs.delete(id);
        });
    }

    return () => {
      disposed = true;
    };
  }, [enabled, awakeKey]);

  // Always tear down any remaining PTY subscriptions on unmount.
  useEffect(
    () => () => {
      for (const unsub of ptyUnsubsRef.current.values()) unsub();
      ptyUnsubsRef.current.clear();
    },
    [],
  );

  if (!enabled) {
    return { signals: null, events: EMPTY_EVENTS, log: EMPTY_EVENTS };
  }
  return state;
}
