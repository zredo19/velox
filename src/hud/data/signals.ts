/**
 * Pure builder turning Velox state snapshots into the structured-clone-safe
 * `HudSignals` payload consumed by the hero worker and HUD panels.
 */
import type { AgentActivity } from "../../lib/agentActivity.ts";
import { buildHierarchy } from "../../lib/sessionHierarchy.ts";
import type {
  AgentKind,
  HudMetrics,
  HudSessionMetrics,
  McpGatewaySnapshot,
  SessionGraphSnapshot,
  SessionRecord,
  SessionStatus,
  SystemTelemetry,
  TeamSnapshot,
  UsageSnapshot,
} from "../../types/ipc.ts";
import {
  HUD_HISTORY_BUCKETS,
  type HudAgentKind,
  type HudCounts,
  type HudLink,
  type HudSession,
  type HudSessionState,
  type HudSignals,
  type HudToolCall,
  type HudTotals,
} from "./types.ts";

export interface ThroughputSample {
  bytesPerSec: number;
  history: readonly number[];
}

export interface BuildHudSignalsInput {
  now: number;
  sessions: readonly SessionRecord[];
  activeSessionId: string | null;
  activity: Readonly<Record<string, AgentActivity | null>>;
  workingSince: Readonly<Record<string, number>>;
  team: TeamSnapshot | null;
  graph: SessionGraphSnapshot | null;
  usage: UsageSnapshot | null;
  telemetry: SystemTelemetry | null;
  mcp: McpGatewaySnapshot | null;
  music: { playing: boolean; palette: readonly string[] | null };
  throughput: Readonly<Record<string, ThroughputSample>>;
  metrics: HudMetrics | null;
  taskTitles?: Readonly<Record<string, string | null>>;
  turnsToday?: number;
  tokensHistory?: Readonly<Record<string, readonly number[]>>;
}

const KNOWN_AGENT_KINDS: ReadonlySet<string> = new Set([
  "claude",
  "agy",
  "codex",
  "opencode",
  "shell",
]);

const CLAUDE_FAMILIES = ["opus", "sonnet", "haiku", "fable", "mythos"];

export function mapAgentKind(kind: AgentKind | string | null | undefined): HudAgentKind {
  if (kind && KNOWN_AGENT_KINDS.has(kind)) {
    return kind as HudAgentKind;
  }
  return "other";
}

/** Activity takes priority over session status; sleeping/exited apply when activity is null. */
export function resolveSessionState(
  status: SessionStatus,
  activity: AgentActivity | null | undefined,
): HudSessionState {
  if (activity === "working" || activity === "blocked" || activity === "idle") {
    return activity;
  }
  if (status === "sleeping") return "sleeping";
  if (status === "exited") return "exited";
  if (status === "blocked") return "blocked";
  return "idle";
}

/** Best-known context window for a Claude model id; null when unknown so contextPct stays null. */
export function inferContextWindow(model: string | null): number | null {
  if (!model) return null;
  const lower = model.trim().toLowerCase();
  if (!lower || lower.startsWith("<")) return null;
  if (lower.includes("[1m]")) return 1_000_000;
  if (CLAUDE_FAMILIES.some((f) => lower.includes(f))) return 200_000;
  return null;
}

function compareStable(a: SessionRecord, b: SessionRecord): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/**
 * Orders sessions deterministically: leaders first (each followed immediately by its vassals),
 * then standalone sessions. Uses `buildHierarchy` so cycles and dangling leader ids are ignored.
 */
export function orderHudSessions(
  sessions: readonly SessionRecord[],
  graph: SessionGraphSnapshot | null,
): { ordered: SessionRecord[]; leaderOf: ReadonlyMap<string, string> } {
  const byId = new Map<string, SessionRecord>();
  const sortedIds: string[] = [];
  const sorted = [...sessions].sort(compareStable);
  for (const s of sorted) {
    byId.set(s.id, s);
    sortedIds.push(s.id);
  }

  const hierarchy = buildHierarchy(graph, sortedIds);
  const leaderOf = new Map<string, string>();
  for (const [sid, link] of hierarchy.leaderOf) {
    leaderOf.set(sid, link.leaderId);
  }

  const roots = sorted.filter((s) => !leaderOf.has(s.id));
  const leaders = roots.filter((s) => (hierarchy.vassalsOf.get(s.id)?.length ?? 0) > 0);
  const standalone = roots.filter((s) => (hierarchy.vassalsOf.get(s.id)?.length ?? 0) === 0);

  const ordered: SessionRecord[] = [];
  const visited = new Set<string>();

  const appendSubtree = (rec: SessionRecord) => {
    if (visited.has(rec.id)) return;
    visited.add(rec.id);
    ordered.push(rec);
    const vassals = hierarchy.vassalsOf.get(rec.id);
    if (!vassals) return;
    for (const vid of vassals) {
      const child = byId.get(vid);
      if (child) appendSubtree(child);
    }
  };

  for (const leader of leaders) appendSubtree(leader);
  for (const solo of standalone) appendSubtree(solo);
  for (const s of sorted) appendSubtree(s);

  return { ordered, leaderOf };
}

const MAX_RECENT_TOOLS = 24;
const MAX_TURN_DURATIONS = 12;
const MAX_FILES_TOUCHED = 40;

function normalizeHistory(raw: readonly number[] | undefined): number[] {
  const out = new Array<number>(HUD_HISTORY_BUCKETS).fill(0);
  if (!raw || raw.length === 0) return out;
  const take = Math.min(raw.length, HUD_HISTORY_BUCKETS);
  const srcStart = raw.length - take;
  const dstStart = HUD_HISTORY_BUCKETS - take;
  for (let i = 0; i < take; i += 1) {
    const v = raw[srcStart + i];
    out[dstStart + i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
  }
  return out;
}

function normalizeTokensHistory(raw: readonly number[] | undefined): number[] {
  const out = new Array<number>(HUD_HISTORY_BUCKETS).fill(0);
  if (!raw || raw.length === 0) return out;
  const take = Math.min(raw.length, HUD_HISTORY_BUCKETS);
  const srcStart = raw.length - take;
  const dstStart = HUD_HISTORY_BUCKETS - take;
  for (let i = 0; i < take; i += 1) {
    const v = raw[srcStart + i];
    out[dstStart + i] = Number.isFinite(v) ? Math.max(0, v) : 0;
  }
  return out;
}

function medianMs(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function highestQuotaPct(usage: UsageSnapshot | null): number | null {
  if (!usage) return null;
  let maxPct: number | null = null;
  for (const account of usage.accounts) {
    for (const win of account.windows) {
      if (!Number.isFinite(win.usedPercent)) continue;
      if (maxPct === null || win.usedPercent > maxPct) {
        maxPct = win.usedPercent;
      }
    }
  }
  if (maxPct === null) return null;
  return Math.max(0, Math.min(1, maxPct / 100));
}

function sumMcpInFlight(mcp: McpGatewaySnapshot | null): number {
  if (!mcp) return 0;
  let total = 0;
  for (const b of mcp.backends) total += Math.max(0, b.inFlight);
  return total;
}

export function buildHudSignals(input: BuildHudSignalsInput): HudSignals {
  const { ordered, leaderOf } = orderHudSessions(input.sessions, input.graph);

  const summaryById = new Map<string, string>();
  if (input.team) {
    for (const ls of input.team.localSessions) {
      if (ls.summary && ls.summary.trim().length > 0) {
        summaryById.set(ls.id, ls.summary.trim());
      }
    }
  }

  const metricsById = new Map<string, HudSessionMetrics>();
  let costSum = 0;
  let hasCost = false;
  if (input.metrics) {
    for (const m of input.metrics.sessions) {
      metricsById.set(m.sessionId, m);
      if (m.costTodayUsd !== null && Number.isFinite(m.costTodayUsd)) {
        costSum += m.costTodayUsd;
        hasCost = true;
      }
    }
  }

  const counts: HudCounts = { working: 0, blocked: 0, idle: 0, sleeping: 0, total: ordered.length };
  let totalTokensOutPerMin = 0;
  let totalBytesPerSec = 0;
  let fallbackMemoryMb = 0;
  let totalToolCallsPerMin = 0;
  const allTurnMs: number[] = [];
  let cacheReadSum = 0;
  let cacheDenomSum = 0;
  let cacheHitSum = 0;
  let cacheHitCount = 0;

  const sessions: HudSession[] = ordered.map((rec) => {
    const state = resolveSessionState(rec.status, input.activity[rec.id]);
    if (state === "working") counts.working += 1;
    else if (state === "blocked") counts.blocked += 1;
    else if (state === "idle") counts.idle += 1;
    else if (state === "sleeping") counts.sleeping += 1;

    const startedAt = input.workingSince[rec.id];
    const workingForMs =
      state === "working" && typeof startedAt === "number" && startedAt > 0
        ? Math.max(0, input.now - startedAt)
        : 0;

    const sample = input.throughput[rec.id];
    const bytesPerSec = sample && Number.isFinite(sample.bytesPerSec) ? Math.max(0, sample.bytesPerSec) : 0;
    totalBytesPerSec += bytesPerSec;

    const sm = metricsById.get(rec.id) ?? null;
    const model = sm?.model ?? null;
    const contextTokens = sm?.contextTokens ?? null;
    const contextWindow = inferContextWindow(model);
    const contextPct =
      contextTokens !== null && contextWindow !== null
        ? Math.max(0, Math.min(1, contextTokens / contextWindow))
        : null;
    const tokensOutPerMin =
      sm?.tokensOutPerMin !== null && sm?.tokensOutPerMin !== undefined && Number.isFinite(sm.tokensOutPerMin)
        ? Math.max(0, sm.tokensOutPerMin)
        : null;
    if (tokensOutPerMin !== null) totalTokensOutPerMin += tokensOutPerMin;

    let memoryMb: number | null;
    if (state === "sleeping" || state === "exited") {
      memoryMb = 0;
    } else if (input.telemetry && rec.id in input.telemetry.sessionRam) {
      memoryMb = input.telemetry.sessionRam[rec.id];
    } else {
      memoryMb = Number.isFinite(rec.memoryMb) ? rec.memoryMb : null;
    }
    if (memoryMb !== null) fallbackMemoryMb += memoryMb;

    const lastAction = summaryById.get(rec.id) ?? sm?.lastTool ?? null;
    const taskTitle = input.taskTitles?.[rec.id] ?? null;

    const recentTools: HudToolCall[] = (sm?.recentTools ?? [])
      .slice(-MAX_RECENT_TOOLS)
      .map((t) => ({ name: t.name, target: t.target, at: t.at }));
    const cacheHitPct =
      sm?.cacheHitPct !== null && sm?.cacheHitPct !== undefined && Number.isFinite(sm.cacheHitPct)
        ? Math.max(0, Math.min(1, sm.cacheHitPct))
        : null;
    if (sm?.lastUsage) {
      const u = sm.lastUsage;
      const denom = u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens;
      if (denom > 0) {
        cacheReadSum += u.cacheReadInputTokens;
        cacheDenomSum += denom;
      }
    }
    if (cacheHitPct !== null) {
      cacheHitSum += cacheHitPct;
      cacheHitCount += 1;
    }
    const turnMs = (sm?.turnMs ?? [])
      .filter((ms) => Number.isFinite(ms) && ms >= 0)
      .slice(-MAX_TURN_DURATIONS);
    for (const ms of turnMs) allTurnMs.push(ms);
    const filesTouched = (sm?.filesTouched ?? []).slice(-MAX_FILES_TOUCHED);
    const branch = sm?.branch ?? rec.worktree?.branch ?? null;
    const tokensHistory = normalizeTokensHistory(input.tokensHistory?.[rec.id]);
    if (
      sm?.toolCallsPerMin !== null &&
      sm?.toolCallsPerMin !== undefined &&
      Number.isFinite(sm.toolCallsPerMin)
    ) {
      totalToolCallsPerMin += Math.max(0, sm.toolCallsPerMin);
    }

    return {
      id: rec.id,
      title: rec.title,
      agent: mapAgentKind(rec.activeAgent ?? rec.agentKind),
      state,
      leaderId: leaderOf.get(rec.id) ?? null,
      isActive: rec.id === input.activeSessionId,
      workingForMs,
      lastAction,
      taskTitle,
      bytesPerSec,
      memoryMb,
      model,
      contextTokens,
      contextPct,
      tokensOutPerMin,
      history: normalizeHistory(sample?.history),
      recentTools,
      cacheHitPct,
      turnMs,
      filesTouched,
      branch,
      tokensHistory,
    };
  });

  const links: HudLink[] = (input.graph?.links ?? []).map((l) => {
    const parsed = Date.parse(l.lastAt);
    return {
      from: l.fromSessionId,
      to: l.toSessionId,
      delivered: l.delivered,
      failed: l.failed,
      lastAt: Number.isFinite(parsed) ? parsed : 0,
    };
  });

  const totals: HudTotals = {
    tokensOutPerMin: totalTokensOutPerMin,
    bytesPerSec: totalBytesPerSec,
    memoryMb: input.telemetry ? input.telemetry.totalMemoryMb : fallbackMemoryMb,
    cpuPct:
      input.metrics?.cpuPct !== null && input.metrics?.cpuPct !== undefined && Number.isFinite(input.metrics.cpuPct)
        ? Math.max(0, Math.min(100, input.metrics.cpuPct))
        : null,
    mcpInFlight: sumMcpInFlight(input.mcp),
    quotaPct: highestQuotaPct(input.usage),
    costUsd: hasCost ? costSum : null,
    turnsToday: Math.max(0, Math.floor(input.turnsToday ?? 0)),
    p50TurnMs: medianMs(allTurnMs),
    cacheHitPct:
      cacheDenomSum > 0
        ? Math.max(0, Math.min(1, cacheReadSum / cacheDenomSum))
        : cacheHitCount > 0
          ? cacheHitSum / cacheHitCount
          : null,
    toolCallsPerMin: totalToolCallsPerMin,
  };

  return {
    at: input.now,
    sessions,
    links,
    counts,
    totals,
    music: {
      playing: input.music.playing,
      palette: input.music.palette ? [...input.music.palette] : null,
    },
  };
}
