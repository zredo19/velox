/* Dev-only browser preview data for the session graph (used by createDevMockApi in tauri.ts).
 * Simulates a small team: pinned and inferred leaders, message history, and live traffic
 * (a fake message every few seconds while something listens), so the graph view can be
 * built and checked in `pnpm dev` without the Rust backend. */
import type {
  LocalMessageEvent,
  SessionGraphLink,
  SessionGraphMessage,
  SessionGraphNode,
  SessionGraphSnapshot,
} from "../types/ipc";

interface MockSessionRef {
  id: string;
  title: string;
}

type Unlisten = () => void;

const TRAFFIC_INTERVAL_MS = 3500;
const DELIVERY_DELAY_MS = 700;
const MAX_RECENT = 100;

const SAMPLE_TEXTS = [
  "Lee tu brief y arranca con la rama nueva",
  "Listo: build verde, 3 commits, reporte escrito",
  "¿Puedes revisar el diff de hub.rs?",
  "Tests de layout pasando (12/12)",
  "Bloqueado: necesito decidir el nombre del comando",
  "Mergeado en integrate, sigue con la parte 2",
];

function minutesAgo(min: number): string {
  return new Date(Date.now() - min * 60_000).toISOString();
}

export function createMockSessionGraph(getSessions: () => MockSessionRef[]) {
  // Pinned choices: sessionId -> leaderId (null = pinned "no leader").
  const explicit = new Map<string, string | null>([["demo-agy", "demo-claude"]]);
  // What the backend would infer from traffic in this demo.
  const inferred: Record<string, string> = {
    "demo-codex": "demo-claude",
    "demo-opencode": "demo-agy",
  };

  let links: SessionGraphLink[] = [
    link("demo-claude", "demo-agy", 6, 0, 95, 4, "Integra la rama de UI cuando pase el build"),
    link("demo-agy", "demo-claude", 4, 0, 90, 6, "Listo: build verde, reporte en REPORTE-F.md"),
    link("demo-claude", "demo-codex", 3, 1, 80, 12, "Revisa el clippy de pty/manager.rs"),
    link("demo-codex", "demo-claude", 2, 0, 75, 15, "Clippy limpio, sin warnings nuevos"),
    link("demo-agy", "demo-opencode", 5, 0, 60, 2, "Ajusta los tokens del badge de líder"),
    link("demo-opencode", "demo-agy", 3, 0, 58, 3, "Tokens listos, mira el screenshot"),
  ];
  let recent: SessionGraphMessage[] = links
    .map((l, i) => ({
      id: `mock-recent-${i}`,
      fromSessionId: l.fromSessionId,
      toSessionId: l.toSessionId,
      status: l.failed > 0 && i % 2 === 0 ? ("failed" as const) : ("delivered" as const),
      preview: l.lastPreview,
      at: l.lastAt,
    }))
    .sort((a, b) => b.at.localeCompare(a.at));

  const graphListeners = new Set<(s: SessionGraphSnapshot) => void>();
  const messageListeners = new Set<(e: LocalMessageEvent) => void>();
  let trafficTimer: ReturnType<typeof setInterval> | undefined;

  function link(
    from: string,
    to: string,
    delivered: number,
    failed: number,
    firstMin: number,
    lastMin: number,
    lastPreview: string,
  ): SessionGraphLink {
    return {
      fromSessionId: from,
      toSessionId: to,
      delivered,
      failed,
      firstAt: minutesAgo(firstMin),
      lastAt: minutesAgo(lastMin),
      lastPreview,
    };
  }

  function sessionIds(): Set<string> {
    return new Set(getSessions().map((s) => s.id));
  }

  function effectiveLeaders(): Map<string, { leaderId: string; source: "explicit" | "inferred" }> {
    const ids = sessionIds();
    const out = new Map<string, { leaderId: string; source: "explicit" | "inferred" }>();
    for (const [id, leader] of explicit) {
      if (leader && ids.has(id) && ids.has(leader)) out.set(id, { leaderId: leader, source: "explicit" });
    }
    for (const [id, leader] of Object.entries(inferred)) {
      if (explicit.has(id) || !ids.has(id) || !ids.has(leader)) continue;
      if (wouldCycle(out, id, leader)) continue;
      out.set(id, { leaderId: leader, source: "inferred" });
    }
    return out;
  }

  function wouldCycle(
    parents: Map<string, { leaderId: string }>,
    sessionId: string,
    leaderId: string,
  ): boolean {
    let cur: string | undefined = leaderId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (cur === sessionId) return true;
      seen.add(cur);
      cur = parents.get(cur)?.leaderId;
    }
    return false;
  }

  function snapshot(): SessionGraphSnapshot {
    const ids = sessionIds();
    const leaders = effectiveLeaders();
    const nodes: SessionGraphNode[] = getSessions().map((s) => {
      const eff = leaders.get(s.id);
      return {
        sessionId: s.id,
        leaderId: eff?.leaderId ?? null,
        leaderSource: eff?.source ?? null,
        independent: explicit.has(s.id) && explicit.get(s.id) === null,
      };
    });
    return {
      nodes,
      links: links.filter((l) => ids.has(l.fromSessionId) && ids.has(l.toSessionId)),
      recent: recent.filter((m) => ids.has(m.fromSessionId) && ids.has(m.toSessionId)),
      updatedAt: new Date().toISOString(),
    };
  }

  function emitGraph(): void {
    const snap = snapshot();
    for (const cb of graphListeners) cb(snap);
  }

  function titleOf(id: string): string {
    return getSessions().find((s) => s.id === id)?.title ?? id.slice(0, 8);
  }

  function simulateMessage(): void {
    const ids = sessionIds();
    const candidates = links.filter((l) => ids.has(l.fromSessionId) && ids.has(l.toSessionId));
    if (candidates.length === 0) return;
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    const id = `mock-msg-${Date.now()}`;
    const preview = SAMPLE_TEXTS[Math.floor(Math.random() * SAMPLE_TEXTS.length)];
    const failed = Math.random() < 0.08;
    const base: LocalMessageEvent = {
      id,
      fromSessionId: pick.fromSessionId,
      fromTitle: titleOf(pick.fromSessionId),
      toSessionId: pick.toSessionId,
      toTitle: titleOf(pick.toSessionId),
      status: "queued",
      wokeUp: false,
      preview,
      timestamp: new Date().toISOString(),
    };
    for (const cb of messageListeners) cb(base);
    setTimeout(() => {
      const at = new Date().toISOString();
      const status: SessionGraphMessage["status"] = failed ? "failed" : "delivered";
      for (const cb of messageListeners) cb({ ...base, status, timestamp: at });
      links = links.map((l) =>
        l === pick
          ? {
              ...l,
              delivered: l.delivered + (failed ? 0 : 1),
              failed: l.failed + (failed ? 1 : 0),
              lastAt: at,
              lastPreview: preview,
            }
          : l,
      );
      recent = [
        { id, fromSessionId: pick.fromSessionId, toSessionId: pick.toSessionId, status, preview, at },
        ...recent,
      ].slice(0, MAX_RECENT);
      emitGraph();
    }, DELIVERY_DELAY_MS);
  }

  // Fake traffic only while the graph view listens, so the rest of the dev UI stays quiet.
  function syncTrafficTimer(): void {
    const listening = graphListeners.size > 0;
    if (listening && trafficTimer === undefined) {
      trafficTimer = setInterval(simulateMessage, TRAFFIC_INTERVAL_MS);
    } else if (!listening && trafficTimer !== undefined) {
      clearInterval(trafficTimer);
      trafficTimer = undefined;
    }
  }

  return {
    getSessionGraph: async (): Promise<SessionGraphSnapshot> => snapshot(),
    setSessionLeader: async (
      sessionId: string,
      leaderId: string | null,
    ): Promise<SessionGraphSnapshot> => {
      const ids = sessionIds();
      if (!ids.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
      if (leaderId !== null) {
        if (!ids.has(leaderId)) throw new Error(`Unknown session: ${leaderId}`);
        if (leaderId === sessionId) throw new Error("A session cannot lead itself");
        const pinned = new Map<string, { leaderId: string }>();
        for (const [id, l] of explicit) if (l) pinned.set(id, { leaderId: l });
        pinned.delete(sessionId);
        if (wouldCycle(pinned, sessionId, leaderId)) {
          throw new Error(`"${titleOf(leaderId)}" already reports to "${titleOf(sessionId)}"`);
        }
      }
      explicit.set(sessionId, leaderId);
      emitGraph();
      return snapshot();
    },
    resetSessionLeader: async (sessionId: string): Promise<SessionGraphSnapshot> => {
      explicit.delete(sessionId);
      emitGraph();
      return snapshot();
    },
    clearSessionGraphHistory: async (): Promise<SessionGraphSnapshot> => {
      links = [];
      recent = [];
      emitGraph();
      return snapshot();
    },
    onSessionGraphUpdated: async (cb: (s: SessionGraphSnapshot) => void): Promise<Unlisten> => {
      graphListeners.add(cb);
      syncTrafficTimer();
      return () => {
        graphListeners.delete(cb);
        syncTrafficTimer();
      };
    },
    onTeamLocalMessage: async (cb: (e: LocalMessageEvent) => void): Promise<Unlisten> => {
      messageListeners.add(cb);
      syncTrafficTimer();
      return () => {
        messageListeners.delete(cb);
        syncTrafficTimer();
      };
    },
  };
}
