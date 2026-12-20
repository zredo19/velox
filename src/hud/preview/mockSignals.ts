/**
 * Alive mock HudSignals + HudEvent generator for the hero preview and panel development.
 * Pure TypeScript with no DOM/Node dependencies so panels (velox #6) can reuse it directly.
 */
import {
  HUD_HISTORY_BUCKETS,
  type HudAgentKind,
  type HudCounts,
  type HudEvent,
  type HudLink,
  type HudSession,
  type HudSessionState,
  type HudSignals,
} from "../data/types";

interface SeedSession {
  id: string;
  title: string;
  agent: HudAgentKind;
  state: HudSessionState;
  leaderId: string | null;
  isActive: boolean;
  taskTitle: string;
  lastAction: string;
  memoryMb: number;
  model: string | null;
  contextTokens: number | null;
  contextWindow: number | null;
  baseTokensOut: number;
}

const SAMPLE_ACTIONS: readonly string[] = [
  "Edit hub.rs",
  "Bash: cargo test",
  "Read App.tsx",
  "Edit director.ts",
  "Write loom.ts",
  "Bash: tsc --noEmit",
  "Grep: HudSignals",
  "Read ART.md",
  "Edit postFx.ts",
  "Bash: node --test",
  "Read sceneWorker.ts",
  "Edit HudShell.tsx",
  "Edit SessionRouter.tsx",
  "Read protocol.ts",
  "Bash: git diff --stat",
];

const SAMPLE_MESSAGES: readonly string[] = [
  "Preview live on :1520",
  "Iris timing tuned to 1.1s",
  "Loom waist glow calibrated",
  "T4 shell integration ready",
  "Check anchor callout offset",
  "Mock generator exported",
  "Orbital torus density pass",
  "Panel 4Hz throttle verified",
];

const INITIAL_SEEDS: readonly SeedSession[] = [
  {
    id: "sess-v2",
    title: "velox #2",
    agent: "claude",
    state: "working",
    leaderId: null,
    isActive: true,
    taskTitle: "HUD coordinator",
    lastAction: "Read hud-mode.md",
    memoryMb: 642,
    model: "claude-opus-4-6",
    contextTokens: 118_400,
    contextWindow: 200_000,
    baseTokensOut: 1420,
  },
  {
    id: "sess-v4",
    title: "velox #4",
    agent: "agy",
    state: "working",
    leaderId: "sess-v2",
    isActive: false,
    taskTitle: "Hero engine + loom",
    lastAction: "Edit director.ts",
    memoryMb: 518,
    model: null,
    contextTokens: null,
    contextWindow: null,
    baseTokensOut: 980,
  },
  {
    id: "sess-v5",
    title: "velox #5",
    agent: "agy",
    state: "working",
    leaderId: "sess-v2",
    isActive: false,
    taskTitle: "Orbital + mono + swarm",
    lastAction: "Edit orbital.ts",
    memoryMb: 486,
    model: null,
    contextTokens: null,
    contextWindow: null,
    baseTokensOut: 860,
  },
  {
    id: "sess-v6",
    title: "velox #6",
    agent: "claude",
    state: "working",
    leaderId: "sess-v2",
    isActive: false,
    taskTitle: "Shell + metrics + panels",
    lastAction: "Edit hub.rs",
    memoryMb: 590,
    model: "claude-sonnet-4-6",
    contextTokens: 94_200,
    contextWindow: 200_000,
    baseTokensOut: 1180,
  },
  {
    id: "sess-api",
    title: "api-refactor",
    agent: "claude",
    state: "idle",
    leaderId: null,
    isActive: false,
    taskTitle: "IPC framing cleanup",
    lastAction: "Bash: cargo test",
    memoryMb: 412,
    model: "claude-sonnet-4-6",
    contextTokens: 61_500,
    contextWindow: 200_000,
    baseTokensOut: 640,
  },
  {
    id: "sess-codex",
    title: "schema-audit",
    agent: "codex",
    state: "blocked",
    leaderId: null,
    isActive: false,
    taskTitle: "Contract diff review",
    lastAction: "Read types.ts",
    memoryMb: 356,
    model: null,
    contextTokens: null,
    contextWindow: null,
    baseTokensOut: 320,
  },
  {
    id: "sess-oc",
    title: "docs-sync",
    agent: "opencode",
    state: "sleeping",
    leaderId: null,
    isActive: false,
    taskTitle: "Update README",
    lastAction: "Read App.tsx",
    memoryMb: 184,
    model: null,
    contextTokens: null,
    contextWindow: null,
    baseTokensOut: 0,
  },
  {
    id: "sess-sh",
    title: "dev-shell",
    agent: "shell",
    state: "idle",
    leaderId: null,
    isActive: false,
    taskTitle: "Vite preview :1520",
    lastAction: "Bash: tsc --noEmit",
    memoryMb: 92,
    model: null,
    contextTokens: null,
    contextWindow: null,
    baseTokensOut: 0,
  },
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

interface SessionRuntime {
  data: HudSession;
  contextWindow: number | null;
  baseTokensOut: number;
  targetBps: number;
  nextStateChangeMs: number;
  nextActionMs: number;
}

export interface MockSignalsGenerator {
  next(dtMs?: number): { signals: HudSignals; events: HudEvent[] };
  snapshot(): HudSignals;
  makeEvent(kind: HudEvent["kind"]): HudEvent;
}

function buildCounts(sessions: readonly HudSession[]): HudCounts {
  let working = 0;
  let blocked = 0;
  let idle = 0;
  let sleeping = 0;
  for (const s of sessions) {
    if (s.state === "working") working++;
    else if (s.state === "blocked") blocked++;
    else if (s.state === "idle") idle++;
    else if (s.state === "sleeping") sleeping++;
  }
  return { working, blocked, idle, sleeping, total: sessions.length };
}

function cloneSession(s: HudSession): HudSession {
  return {
    ...s,
    history: s.history.slice(),
  };
}

export function createMockSignalsGenerator(seed = 20261220): MockSignalsGenerator {
  const rng = mulberry32(seed);
  let nowMs = Date.now();
  let bucketAccumMs = 0;
  let turnsToday = 42;
  let costUsd = 6.84;

  const runtimes: SessionRuntime[] = INITIAL_SEEDS.map((s) => {
    const history: number[] = [];
    for (let i = 0; i < HUD_HISTORY_BUCKETS; i++) {
      const wave = 0.5 + 0.5 * Math.sin(i * 0.25 + rng() * 1.4);
      const base =
        s.state === "working"
          ? 0.45 + wave * 0.5
          : s.state === "blocked"
            ? 0.12 + rng() * 0.18
            : s.state === "idle"
              ? 0.05 + rng() * 0.15
              : rng() * 0.04;
      history.push(Number(Math.min(1, base).toFixed(3)));
    }
    const startBps = s.state === "working" ? 5400 + rng() * 14000 : s.state === "idle" ? 180 : 0;
    return {
      data: {
        id: s.id,
        title: s.title,
        agent: s.agent,
        state: s.state,
        leaderId: s.leaderId,
        isActive: s.isActive,
        workingForMs: s.state === "working" ? Math.round(12_000 + rng() * 140_000) : 0,
        lastAction: s.lastAction,
        taskTitle: s.taskTitle,
        bytesPerSec: Math.round(startBps),
        memoryMb: s.memoryMb,
        model: s.model,
        contextTokens: s.contextTokens,
        contextPct:
          s.contextTokens !== null && s.contextWindow !== null
            ? Number((s.contextTokens / s.contextWindow).toFixed(3))
            : null,
        tokensOutPerMin: s.state === "working" ? Math.round(s.baseTokensOut * (0.7 + rng() * 0.6)) : 0,
        history,
      },
      contextWindow: s.contextWindow,
      baseTokensOut: s.baseTokensOut,
      targetBps: startBps,
      nextStateChangeMs: nowMs + 2800 + rng() * 5200,
      nextActionMs: nowMs + 1400 + rng() * 3400,
    };
  });

  const links: HudLink[] = [
    { from: "sess-v2", to: "sess-v4", delivered: 14, failed: 0, lastAt: nowMs - 2200 },
    { from: "sess-v2", to: "sess-v5", delivered: 11, failed: 0, lastAt: nowMs - 4100 },
    { from: "sess-v2", to: "sess-v6", delivered: 19, failed: 1, lastAt: nowMs - 1500 },
    { from: "sess-v4", to: "sess-v5", delivered: 3, failed: 0, lastAt: nowMs - 8400 },
    { from: "sess-v2", to: "sess-api", delivered: 2, failed: 0, lastAt: nowMs - 19000 },
  ];

  const pickItem = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];

  const snapshot = (): HudSignals => {
    const sessions = runtimes.map((rt) => cloneSession(rt.data));
    const counts = buildCounts(sessions);
    let tokensOutPerMin = 0;
    let bytesPerSec = 0;
    let memoryMb = 0;
    for (const s of sessions) {
      tokensOutPerMin += s.tokensOutPerMin ?? 0;
      bytesPerSec += s.bytesPerSec;
      memoryMb += s.memoryMb ?? 0;
    }
    const loadRatio = counts.working / Math.max(1, counts.total);
    const cpuPct = Number((12 + loadRatio * 48 + Math.sin(nowMs * 0.0017) * 6).toFixed(1));
    const quotaPct = Number(Math.min(0.96, 0.41 + turnsToday * 0.0042).toFixed(3));
    return {
      at: nowMs,
      sessions,
      links: links.map((l) => ({ ...l })),
      counts,
      totals: {
        tokensOutPerMin: Math.round(tokensOutPerMin),
        bytesPerSec: Math.round(bytesPerSec),
        memoryMb: Math.round(memoryMb),
        cpuPct,
        mcpInFlight: Math.max(0, Math.round(counts.working * 0.7 + (rng() - 0.3))),
        quotaPct,
        costUsd: Number(costUsd.toFixed(2)),
        turnsToday,
      },
      music: {
        playing: true,
        palette: ["#f2c7a0", "#c8743f", "#8e4a8f", "#2ad4c5"],
      },
    };
  };

  const makeEvent = (kind: HudEvent["kind"]): HudEvent => {
    const ts = nowMs;
    const workers = runtimes.filter((r) => r.data.state === "working");
    const target = (workers.length > 0 ? pickItem(workers) : pickItem(runtimes)).data;
    switch (kind) {
      case "turn-start":
        return { kind: "turn-start", sessionId: target.id, at: ts };
      case "turn-complete":
        turnsToday++;
        costUsd += 0.04 + rng() * 0.14;
        return {
          kind: "turn-complete",
          sessionId: target.id,
          at: ts,
          durationMs: Math.round(2800 + rng() * 14000),
        };
      case "blocked":
        return { kind: "blocked", sessionId: target.id, at: ts };
      case "message": {
        const link = pickItem(links);
        const reverse = rng() > 0.55;
        link.delivered++;
        link.lastAt = ts;
        return {
          kind: "message",
          from: reverse ? link.to : link.from,
          to: reverse ? link.from : link.to,
          at: ts,
          preview: pickItem(SAMPLE_MESSAGES),
        };
      }
      case "spawn":
        return {
          kind: "spawn",
          from: "sess-v2",
          at: ts,
          label: `worker-${Math.floor(10 + rng() * 89)}`,
        };
      case "action": {
        const text = pickItem(SAMPLE_ACTIONS);
        target.lastAction = text;
        return { kind: "action", sessionId: target.id, at: ts, text };
      }
    }
  };

  const next = (dtMs = 250): { signals: HudSignals; events: HudEvent[] } => {
    const step = Math.max(16, Math.min(2000, dtMs));
    nowMs += step;
    bucketAccumMs += step;
    const pushBucket = bucketAccumMs >= 650;
    if (pushBucket) bucketAccumMs = 0;

    const events: HudEvent[] = [];

    for (const rt of runtimes) {
      const s = rt.data;

      // Occasional state transitions every few seconds.
      if (nowMs >= rt.nextStateChangeMs) {
        rt.nextStateChangeMs = nowMs + 3200 + rng() * 5800;
        const r = rng();
        const prev = s.state;
        // Keep the core team mostly active so the HUD stays energetic.
        if (s.leaderId !== null || s.id === "sess-v2") {
          s.state = r < 0.72 ? "working" : r < 0.88 ? "idle" : "blocked";
        } else {
          s.state = r < 0.34 ? "working" : r < 0.64 ? "idle" : r < 0.8 ? "blocked" : "sleeping";
        }

        if (s.state === "working" && prev !== "working") {
          s.workingForMs = 0;
          events.push({ kind: "turn-start", sessionId: s.id, at: nowMs });
        } else if (prev === "working" && s.state !== "working") {
          const dur = Math.max(1200, s.workingForMs);
          s.workingForMs = 0;
          turnsToday++;
          costUsd += 0.03 + rng() * 0.12;
          events.push({ kind: "turn-complete", sessionId: s.id, at: nowMs, durationMs: dur });
        } else if (s.state === "blocked" && prev !== "blocked") {
          events.push({ kind: "blocked", sessionId: s.id, at: nowMs });
        }
      }

      if (s.state === "working") {
        s.workingForMs += step;
        // Spiky throughput bursts while working.
        if (rng() < 0.35) {
          rt.targetBps = 2800 + Math.pow(rng(), 0.75) * 32000;
        }
        s.tokensOutPerMin = Math.round(
          Math.max(120, rt.baseTokensOut * (0.65 + rng() * 0.85)),
        );
        if (rt.contextWindow !== null && s.contextTokens !== null) {
          s.contextTokens = Math.min(
            rt.contextWindow - 4000,
            s.contextTokens + Math.round(rng() * 420),
          );
          s.contextPct = Number((s.contextTokens / rt.contextWindow).toFixed(3));
        }
      } else {
        rt.targetBps = s.state === "idle" ? 80 + rng() * 260 : 0;
        s.tokensOutPerMin = 0;
      }

      // Smooth bytesPerSec toward target burst level.
      s.bytesPerSec = Math.round(s.bytesPerSec + (rt.targetBps - s.bytesPerSec) * 0.32);

      // Update lastAction periodically.
      if (s.state === "working" && nowMs >= rt.nextActionMs) {
        rt.nextActionMs = nowMs + 1800 + rng() * 3600;
        const text = pickItem(SAMPLE_ACTIONS);
        s.lastAction = text;
        if (rng() < 0.45) {
          events.push({ kind: "action", sessionId: s.id, at: nowMs, text });
        }
      }

      if (pushBucket) {
        const level =
          s.state === "working"
            ? Math.min(1, 0.3 + s.bytesPerSec / 28000)
            : s.state === "blocked"
              ? 0.14 + rng() * 0.1
              : s.state === "idle"
                ? 0.04 + rng() * 0.08
                : rng() * 0.03;
        s.history.shift();
        s.history.push(Number(level.toFixed(3)));
      }
    }

    // Random inter-session messages and occasional turn pulses.
    const msgChance = Math.min(0.45, step / 2600);
    if (rng() < msgChance) {
      events.push(makeEvent("message"));
    }
    if (rng() < step / 9500) {
      events.push(makeEvent("turn-complete"));
    }
    if (rng() < step / 11000) {
      events.push(makeEvent("turn-start"));
    }

    return { signals: snapshot(), events };
  };

  return { next, snapshot, makeEvent };
}

export function createInitialMockSignals(seed = 20261220): HudSignals {
  return createMockSignalsGenerator(seed).snapshot();
}
