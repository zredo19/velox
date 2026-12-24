/**
 * Alive mock HudSignals + HudEvent generator for the hero preview and panel development.
 * Includes Round 2 optional fields (recentTools, cacheHitPct, turnMs, filesTouched, branch,
 * tokensHistory, p50TurnMs, toolCallsPerMin). Pure TypeScript (no DOM/Node dependencies).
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
  type HudToolCall,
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
  branch: string | null;
  cacheHitPct: number | null;
}

const SAMPLE_TOOLS: ReadonlyArray<{ name: string; target: string }> = [
  { name: "Edit", target: "postFx.ts" },
  { name: "Bash", target: "cargo test" },
  { name: "Read", target: "App.tsx" },
  { name: "Edit", target: "director.ts" },
  { name: "Write", target: "loom.ts" },
  { name: "Bash", target: "tsc --noEmit" },
  { name: "Grep", target: "HudSignals" },
  { name: "Read", target: "ART.md" },
  { name: "Edit", target: "panelSprites.ts" },
  { name: "Bash", target: "node --test" },
  { name: "Read", target: "sceneWorker.ts" },
  { name: "Edit", target: "HudMode.tsx" },
  { name: "Edit", target: "camera.ts" },
  { name: "Glob", target: "src/hud/**/*.ts" },
  { name: "Edit", target: "hub.rs" },
];

const SAMPLE_FILES: readonly string[] = [
  "src/hud/hero/engine/director.ts",
  "src/hud/hero/engine/postFx.ts",
  "src/hud/hero/engine/panelSprites.ts",
  "src/hud/hero/engine/camera.ts",
  "src/hud/hero/engine/schedule.ts",
  "src/hud/hero/scenes/loom.ts",
  "src/hud/hero/scenes/loom/shaders.ts",
  "src/hud/hero/scenes/loom/geometry.ts",
  "src/hud/hero/HudHero.tsx",
  "src/hud/data/types.ts",
  "src/hud/HudMode.tsx",
  "src-tauri/src/commands/hud.rs",
  "src-tauri/src/hub.rs",
  "src/App.tsx",
];

const SAMPLE_MESSAGES: readonly string[] = [
  "Preview live on :1520",
  "ctx.panels shipped in engine",
  "Loom 3D glass panels live",
  "MSAA 4x HDR crispness pass",
  "Mouse orbit around focus()",
  "Mock R2 fields populated",
  "Torus glyph atlas ready",
  "Shell density pass complete",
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
    lastAction: "Read round2.md",
    memoryMb: 642,
    model: "claude-opus-4-6",
    contextTokens: 118_400,
    contextWindow: 200_000,
    baseTokensOut: 1580,
    branch: "feat/hud-mode",
    cacheHitPct: 0.87,
  },
  {
    id: "sess-v4",
    title: "velox #4",
    agent: "agy",
    state: "working",
    leaderId: "sess-v2",
    isActive: false,
    taskTitle: "Engine HD + panels + loom",
    lastAction: "Edit panelSprites.ts",
    memoryMb: 518,
    model: "gemini-helium",
    contextTokens: 86_200,
    contextWindow: 200_000,
    baseTokensOut: 1140,
    branch: "feat/hud-mode",
    cacheHitPct: 0.79,
  },
  {
    id: "sess-v5",
    title: "velox #5",
    agent: "agy",
    state: "working",
    leaderId: "sess-v2",
    isActive: false,
    taskTitle: "Torus + pipeline + cascade",
    lastAction: "Edit torus.ts",
    memoryMb: 486,
    model: "gemini-helium",
    contextTokens: 74_800,
    contextWindow: 200_000,
    baseTokensOut: 980,
    branch: "feat/hud-mode",
    cacheHitPct: 0.72,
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
    baseTokensOut: 1240,
    branch: "feat/hud-mode",
    cacheHitPct: 0.83,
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
    branch: "refactor/ipc",
    cacheHitPct: 0.69,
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
    branch: "feat/hud-mode",
    cacheHitPct: null,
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
    branch: "main",
    cacheHitPct: null,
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
    branch: "feat/hud-mode",
    cacheHitPct: null,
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

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) * 0.5);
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
    recentTools: s.recentTools ? s.recentTools.map((t) => ({ ...t })) : undefined,
    turnMs: s.turnMs ? s.turnMs.slice() : undefined,
    filesTouched: s.filesTouched ? s.filesTouched.slice() : undefined,
    tokensHistory: s.tokensHistory ? s.tokensHistory.slice() : undefined,
  };
}

export function createMockSignalsGenerator(seed = 20261220): MockSignalsGenerator {
  const rng = mulberry32(seed);
  const pickItem = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
  let nowMs = Date.now();
  let bucketAccumMs = 0;
  let turnsToday = 46;
  let costUsd = 7.18;
  let toolCallRate = 18.4;

  const runtimes: SessionRuntime[] = INITIAL_SEEDS.map((s) => {
    const history: number[] = [];
    const tokensHistory: number[] = [];
    for (let i = 0; i < HUD_HISTORY_BUCKETS; i++) {
      const wave = 0.5 + 0.5 * Math.sin(i * 0.28 + rng() * 1.4);
      const base =
        s.state === "working"
          ? 0.45 + wave * 0.5
          : s.state === "blocked"
            ? 0.12 + rng() * 0.18
            : s.state === "idle"
              ? 0.05 + rng() * 0.15
              : rng() * 0.04;
      history.push(Number(Math.min(1, base).toFixed(3)));
      tokensHistory.push(Math.round(s.baseTokensOut * (0.4 + base * 0.9)));
    }
    const recentTools: HudToolCall[] = [];
    const toolCount = s.state === "working" ? 10 : 4;
    for (let i = 0; i < toolCount; i++) {
      const pick = pickItem(SAMPLE_TOOLS);
      recentTools.push({
        name: pick.name,
        target: pick.target,
        at: nowMs - (toolCount - i) * 3200,
      });
    }
    const turnMs: number[] = [];
    for (let i = 0; i < 6; i++) {
      turnMs.push(Math.round(3200 + rng() * 14500));
    }
    const filesTouched: string[] = [];
    const fileCount = 5 + Math.floor(rng() * 5);
    for (let i = 0; i < fileCount; i++) {
      const f = pickItem(SAMPLE_FILES);
      if (!filesTouched.includes(f)) filesTouched.push(f);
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
        recentTools,
        cacheHitPct: s.cacheHitPct,
        turnMs,
        filesTouched,
        branch: s.branch,
        tokensHistory,
      },
      contextWindow: s.contextWindow,
      baseTokensOut: s.baseTokensOut,
      targetBps: startBps,
      nextStateChangeMs: nowMs + 2800 + rng() * 5200,
      nextActionMs: nowMs + 950 + rng() * 2400,
    };
  });

  const links: HudLink[] = [
    { from: "sess-v2", to: "sess-v4", delivered: 16, failed: 0, lastAt: nowMs - 1800 },
    { from: "sess-v2", to: "sess-v5", delivered: 14, failed: 0, lastAt: nowMs - 3400 },
    { from: "sess-v2", to: "sess-v6", delivered: 21, failed: 1, lastAt: nowMs - 1200 },
    { from: "sess-v4", to: "sess-v5", delivered: 5, failed: 0, lastAt: nowMs - 6800 },
    { from: "sess-v2", to: "sess-api", delivered: 3, failed: 0, lastAt: nowMs - 16000 },
  ];

  const snapshot = (): HudSignals => {
    const sessions = runtimes.map((rt) => cloneSession(rt.data));
    const counts = buildCounts(sessions);
    let tokensOutPerMin = 0;
    let bytesPerSec = 0;
    let memoryMb = 0;
    const allTurnMs: number[] = [];
    let cacheSum = 0;
    let cacheCount = 0;

    for (const s of sessions) {
      tokensOutPerMin += s.tokensOutPerMin ?? 0;
      bytesPerSec += s.bytesPerSec;
      memoryMb += s.memoryMb ?? 0;
      if (s.turnMs) {
        for (const ms of s.turnMs) allTurnMs.push(ms);
      }
      if (typeof s.cacheHitPct === "number") {
        cacheSum += s.cacheHitPct;
        cacheCount++;
      }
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
        mcpInFlight: Math.max(0, Math.round(counts.working * 0.75 + (rng() - 0.3))),
        quotaPct,
        costUsd: Number(costUsd.toFixed(2)),
        turnsToday,
        p50TurnMs: median(allTurnMs),
        cacheHitPct: cacheCount > 0 ? Number((cacheSum / cacheCount).toFixed(3)) : null,
        toolCallsPerMin: Number(toolCallRate.toFixed(1)),
      },
      music: {
        playing: true,
        palette: ["#f2c7a0", "#c8743f", "#8e4a8f", "#2ad4c5"],
      },
    };
  };

  const pushToolCall = (rt: SessionRuntime, tool: { name: string; target: string }) => {
    const s = rt.data;
    const text = tool.name === "Bash" ? `Bash: ${tool.target}` : `${tool.name} ${tool.target}`;
    s.lastAction = text;
    if (!s.recentTools) s.recentTools = [];
    s.recentTools.push({ name: tool.name, target: tool.target, at: nowMs });
    if (s.recentTools.length > 24) s.recentTools.shift();
    if (tool.name === "Edit" || tool.name === "Write" || tool.name === "Read") {
      if (!s.filesTouched) s.filesTouched = [];
      const match = SAMPLE_FILES.find((f) => f.endsWith(tool.target)) ?? tool.target;
      if (!s.filesTouched.includes(match)) {
        s.filesTouched.push(match);
        if (s.filesTouched.length > 40) s.filesTouched.shift();
      }
    }
    toolCallRate = Math.min(48, toolCallRate * 0.88 + 3.2);
    return text;
  };

  const makeEvent = (kind: HudEvent["kind"]): HudEvent => {
    const ts = nowMs;
    const workers = runtimes.filter((r) => r.data.state === "working");
    const targetRt = workers.length > 0 ? pickItem(workers) : pickItem(runtimes);
    const target = targetRt.data;
    switch (kind) {
      case "turn-start":
        return { kind: "turn-start", sessionId: target.id, at: ts };
      case "turn-complete": {
        const durationMs = Math.round(2800 + rng() * 14000);
        turnsToday++;
        costUsd += 0.04 + rng() * 0.14;
        if (!target.turnMs) target.turnMs = [];
        target.turnMs.push(durationMs);
        if (target.turnMs.length > 12) target.turnMs.shift();
        return {
          kind: "turn-complete",
          sessionId: target.id,
          at: ts,
          durationMs,
        };
      }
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
        const text = pushToolCall(targetRt, pickItem(SAMPLE_TOOLS));
        return { kind: "action", sessionId: target.id, at: ts, text };
      }
    }
  };

  const next = (dtMs = 250): { signals: HudSignals; events: HudEvent[] } => {
    const step = Math.max(16, Math.min(2000, dtMs));
    nowMs += step;
    bucketAccumMs += step;
    const pushBucket = bucketAccumMs >= 500;
    if (pushBucket) bucketAccumMs = 0;

    toolCallRate = Math.max(4, toolCallRate * 0.992);
    const events: HudEvent[] = [];

    for (const rt of runtimes) {
      const s = rt.data;

      if (nowMs >= rt.nextStateChangeMs) {
        rt.nextStateChangeMs = nowMs + 2800 + rng() * 5200;
        const r = rng();
        const prev = s.state;
        if (s.leaderId !== null || s.id === "sess-v2") {
          s.state = r < 0.72 ? "working" : r < 0.88 ? "idle" : "blocked";
        } else {
          s.state = r < 0.36 ? "working" : r < 0.66 ? "idle" : r < 0.82 ? "blocked" : "sleeping";
        }

        if (s.state === "working" && prev !== "working") {
          s.workingForMs = 0;
          events.push({ kind: "turn-start", sessionId: s.id, at: nowMs });
        } else if (prev === "working" && s.state !== "working") {
          const dur = Math.max(1200, s.workingForMs);
          s.workingForMs = 0;
          turnsToday++;
          costUsd += 0.03 + rng() * 0.12;
          if (!s.turnMs) s.turnMs = [];
          s.turnMs.push(dur);
          if (s.turnMs.length > 12) s.turnMs.shift();
          events.push({ kind: "turn-complete", sessionId: s.id, at: nowMs, durationMs: dur });
        } else if (s.state === "blocked" && prev !== "blocked") {
          events.push({ kind: "blocked", sessionId: s.id, at: nowMs });
        }
      }

      if (s.state === "working") {
        s.workingForMs += step;
        if (rng() < 0.38) {
          rt.targetBps = 2800 + Math.pow(rng(), 0.72) * 34000;
        }
        s.tokensOutPerMin = Math.round(
          Math.max(120, rt.baseTokensOut * (0.65 + rng() * 0.85)),
        );
        if (rt.contextWindow !== null && s.contextTokens !== null) {
          s.contextTokens = Math.min(
            rt.contextWindow - 4000,
            s.contextTokens + Math.round(rng() * 480),
          );
          s.contextPct = Number((s.contextTokens / rt.contextWindow).toFixed(3));
        }
        if (typeof s.cacheHitPct === "number") {
          s.cacheHitPct = Number(
            Math.max(0.45, Math.min(0.96, s.cacheHitPct + (rng() - 0.5) * 0.025)).toFixed(3),
          );
        }
      } else {
        rt.targetBps = s.state === "idle" ? 80 + rng() * 260 : 0;
        s.tokensOutPerMin = 0;
      }

      s.bytesPerSec = Math.round(s.bytesPerSec + (rt.targetBps - s.bytesPerSec) * 0.35);

      if (s.state === "working" && nowMs >= rt.nextActionMs) {
        rt.nextActionMs = nowMs + 1100 + rng() * 2500;
        const text = pushToolCall(rt, pickItem(SAMPLE_TOOLS));
        if (rng() < 0.5) {
          events.push({ kind: "action", sessionId: s.id, at: nowMs, text });
        }
      }

      if (pushBucket) {
        const level =
          s.state === "working"
            ? Math.min(1, 0.32 + s.bytesPerSec / 26000)
            : s.state === "blocked"
              ? 0.14 + rng() * 0.1
              : s.state === "idle"
                ? 0.04 + rng() * 0.08
                : rng() * 0.03;
        s.history.shift();
        s.history.push(Number(level.toFixed(3)));
        if (s.tokensHistory) {
          s.tokensHistory.shift();
          s.tokensHistory.push(s.tokensOutPerMin ?? 0);
        }
      }
    }

    const msgChance = Math.min(0.45, step / 2200);
    if (rng() < msgChance) {
      events.push(makeEvent("message"));
    }
    if (rng() < step / 8500) {
      events.push(makeEvent("turn-complete"));
    }
    if (rng() < step / 9500) {
      events.push(makeEvent("turn-start"));
    }

    return { signals: snapshot(), events };
  };

  return { next, snapshot, makeEvent };
}

export function createInitialMockSignals(seed = 20261220): HudSignals {
  return createMockSignalsGenerator(seed).snapshot();
}
