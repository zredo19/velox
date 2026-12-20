import assert from "node:assert/strict";
import test from "node:test";
import {
  appendHudEvents,
  deriveSessionEvents,
  graphMessageToHudEvent,
  HUD_EVENT_LOG_CAP,
  localMessageToHudEvent,
  spawnTicketToHudEvent,
} from "../src/hud/data/events.ts";
import { startMetricsPoller } from "../src/hud/data/metrics.ts";
import {
  buildHudSignals,
  inferContextWindow,
  mapAgentKind,
  resolveSessionState,
} from "../src/hud/data/signals.ts";
import {
  createThroughputMeter,
  createTokensHistory,
  normalizeBucketBytes,
} from "../src/hud/data/throughput.ts";
import { HUD_HISTORY_BUCKETS, type HudEvent, type HudSignals } from "../src/hud/data/types.ts";
import type {
  HudMetrics,
  LocalMessageEvent,
  McpGatewaySnapshot,
  SessionGraphMessage,
  SessionGraphSnapshot,
  SessionRecord,
  SpawnRequestTicket,
  SystemTelemetry,
  TeamSnapshot,
  UsageSnapshot,
} from "../src/types/ipc.ts";

function makeSession(overrides: Partial<SessionRecord> & { id: string }): SessionRecord {
  return {
    title: overrides.id,
    agentKind: "claude",
    activeAgent: null,
    presetId: "claude-default",
    profile: null,
    cwd: "D:\\Workspace\\velox",
    status: "running",
    agentSessionId: null,
    pid: 1000,
    memoryMb: 120,
    createdAt: "2026-12-20T10:00:00.000Z",
    lastActiveAt: "2026-12-20T10:00:00.000Z",
    exitCode: null,
    shared: false,
    ...overrides,
  };
}

function makeTeam(summaries: Record<string, string | null>): TeamSnapshot {
  return {
    enabled: false,
    displayName: "Dev",
    endpointId: null,
    inviteCode: null,
    endpointReady: false,
    homeRelayUrl: null,
    serverError: null,
    peers: [],
    watchers: [],
    fullControlPeers: [],
    localSessions: Object.entries(summaries).map(([id, summary]) => ({
      id,
      title: id,
      agentKind: "claude",
      activeAgent: null,
      status: "running",
      folder: "velox",
      lastActiveAt: "2026-12-20T10:00:00.000Z",
      summary,
      cols: 120,
      rows: 30,
      shared: false,
    })),
  };
}

test("mapAgentKind and resolveSessionState map values with activity taking priority", () => {
  assert.equal(mapAgentKind("claude"), "claude");
  assert.equal(mapAgentKind("agy"), "agy");
  assert.equal(mapAgentKind("codex"), "codex");
  assert.equal(mapAgentKind("opencode"), "opencode");
  assert.equal(mapAgentKind("shell"), "shell");
  assert.equal(mapAgentKind("unknown-cli"), "other");
  assert.equal(mapAgentKind(null), "other");

  assert.equal(resolveSessionState("sleeping", "working"), "working");
  assert.equal(resolveSessionState("running", "blocked"), "blocked");
  assert.equal(resolveSessionState("running", "idle"), "idle");
  assert.equal(resolveSessionState("sleeping", null), "sleeping");
  assert.equal(resolveSessionState("exited", null), "exited");
  assert.equal(resolveSessionState("blocked", null), "blocked");
  assert.equal(resolveSessionState("running", null), "idle");
});

test("inferContextWindow detects 1M suffix and returns null for unknown models", () => {
  assert.equal(inferContextWindow("claude-opus-5-5"), 200_000);
  assert.equal(inferContextWindow("claude-sonnet-4-6[1m]"), 1_000_000);
  assert.equal(inferContextWindow("<synthetic>"), null);
  assert.equal(inferContextWindow("gpt-5"), null);
  assert.equal(inferContextWindow(null), null);
});

test("buildHudSignals orders leaders, then their vassals, then standalone stably", () => {
  const leader = makeSession({ id: "lead", createdAt: "2026-12-20T10:02:00.000Z" });
  const vassalB = makeSession({
    id: "v-b",
    agentKind: "shell",
    activeAgent: "agy",
    createdAt: "2026-12-20T10:03:00.000Z",
  });
  const vassalA = makeSession({
    id: "v-a",
    agentKind: "codex",
    createdAt: "2026-12-20T10:01:00.000Z",
  });
  const solo = makeSession({
    id: "solo",
    status: "sleeping",
    createdAt: "2026-12-20T10:00:00.000Z",
  });

  const graph: SessionGraphSnapshot = {
    nodes: [
      { sessionId: "lead", leaderId: null, leaderSource: null, independent: false },
      { sessionId: "v-a", leaderId: "lead", leaderSource: "explicit", independent: false },
      { sessionId: "v-b", leaderId: "lead", leaderSource: "inferred", independent: false },
      { sessionId: "solo", leaderId: null, leaderSource: null, independent: true },
    ],
    links: [
      {
        fromSessionId: "lead",
        toSessionId: "v-a",
        delivered: 3,
        failed: 1,
        firstAt: "2026-12-20T10:00:00.000Z",
        lastAt: "2026-12-20T10:05:00.000Z",
        lastPreview: "run tests",
      },
    ],
    recent: [],
    updatedAt: "2026-12-20T10:05:00.000Z",
  };

  const usage: UsageSnapshot = {
    refreshedAt: "2026-12-20T10:05:00.000Z",
    accounts: [
      {
        id: "claude:default",
        provider: "claude",
        icon: "claude",
        label: "Claude",
        profile: null,
        account: null,
        index: 1,
        groupSize: 1,
        status: "ok",
        message: null,
        updatedAt: null,
        windows: [
          { label: "5h", scope: "short", usedPercent: 42, resetsAt: null },
          { label: "7d", scope: "long", usedPercent: 78, resetsAt: null },
        ],
      },
    ],
  };

  const telemetry: SystemTelemetry = {
    appMemoryMb: 200,
    sessionsMemoryMb: 600,
    mcpMemoryMb: 100,
    totalMemoryMb: 900,
    activeSessions: 3,
    sleepingSessions: 1,
    sessionRam: { lead: 250, "v-a": 180, "v-b": 170 },
  };

  const mcp: McpGatewaySnapshot = {
    mode: "embedded",
    listenAddr: "127.0.0.1:43111",
    totalBackends: 2,
    activeBackends: 2,
    totalMemoryMb: 100,
    error: null,
    backends: [
      {
        name: "a",
        running: true,
        pid: 1,
        memoryMb: 50,
        idleMs: 0,
        remainingIdleMs: 1000,
        inFlight: 2,
        cachedMethods: 1,
        lastUsedAt: null,
      },
      {
        name: "b",
        running: true,
        pid: 2,
        memoryMb: 50,
        idleMs: 0,
        remainingIdleMs: 1000,
        inFlight: 1,
        cachedMethods: 1,
        lastUsedAt: null,
      },
    ],
  };

  const metrics: HudMetrics = {
    cpuPct: 37.5,
    sessions: [
      {
        sessionId: "lead",
        model: "claude-opus-5-5",
        lastUsage: {
          inputTokens: 100,
          outputTokens: 500,
          cacheReadInputTokens: 900,
          cacheCreationInputTokens: 0,
        },
        contextTokens: 100_000,
        tokensOutPerMin: 240,
        lastTool: "Bash",
        lastToolAt: "2026-12-20T10:05:00.000Z",
        costTodayUsd: 1.25,
        cpuPct: 25,
        recentTools: [{ name: "Edit", target: "signals.ts", at: 1000 }],
        cacheHitPct: 0.9,
        turnMs: [10_000, 20_000],
        filesTouched: ["signals.ts"],
        branch: "feat/hud-mode",
        toolCallsPerMin: 2.5,
      },
      {
        sessionId: "v-a",
        model: null,
        lastUsage: {
          inputTokens: 500,
          outputTokens: 100,
          cacheReadInputTokens: 500,
          cacheCreationInputTokens: 0,
        },
        contextTokens: null,
        tokensOutPerMin: 60,
        lastTool: "Edit",
        lastToolAt: null,
        costTodayUsd: 0.5,
        cpuPct: 12.5,
        recentTools: [],
        cacheHitPct: 0.5,
        turnMs: [30_000],
        filesTouched: [],
        branch: null,
        toolCallsPerMin: 0.5,
      },
    ],
  };

  const base = {
    now: Date.parse("2026-12-20T10:05:10.000Z"),
    activeSessionId: "lead",
    activity: { lead: "working" as const, "v-a": "blocked" as const, "v-b": "idle" as const, solo: null },
    workingSince: { lead: Date.parse("2026-12-20T10:05:00.000Z") },
    team: makeTeam({ lead: "Edit hub.rs", "v-a": null }),
    graph,
    usage,
    telemetry,
    mcp,
    music: { playing: true, palette: ["#112233", "#aabbcc"] },
    throughput: { lead: { bytesPerSec: 1024, history: [0.2, 0.8, 1.5] } },
    metrics,
    taskTitles: { lead: "Wire T5 data" },
    turnsToday: 7,
    tokensHistory: { lead: [120, 240] },
  };

  const first = buildHudSignals({ ...base, sessions: [solo, vassalB, leader, vassalA] });
  const second = buildHudSignals({ ...base, sessions: [vassalA, solo, vassalB, leader] });

  assert.deepEqual(
    first.sessions.map((s) => s.id),
    ["lead", "v-a", "v-b", "solo"],
  );
  assert.deepEqual(
    second.sessions.map((s) => s.id),
    ["lead", "v-a", "v-b", "solo"],
  );

  const [leadOut, vaOut, vbOut, soloOut] = first.sessions;
  assert.equal(leadOut.isActive, true);
  assert.equal(leadOut.workingForMs, 10_000);
  assert.equal(leadOut.lastAction, "Edit hub.rs");
  assert.equal(leadOut.taskTitle, "Wire T5 data");
  assert.equal(leadOut.model, "claude-opus-5-5");
  assert.equal(leadOut.contextTokens, 100_000);
  assert.equal(leadOut.contextPct, 0.5);
  assert.equal(leadOut.memoryMb, 250);
  assert.equal(leadOut.history.length, HUD_HISTORY_BUCKETS);
  assert.equal(leadOut.history[0], 0);
  assert.equal(leadOut.history[HUD_HISTORY_BUCKETS - 3], 0.2);
  assert.equal(leadOut.history[HUD_HISTORY_BUCKETS - 2], 0.8);
  assert.equal(leadOut.history[HUD_HISTORY_BUCKETS - 1], 1);
  assert.deepEqual(leadOut.recentTools, [{ name: "Edit", target: "signals.ts", at: 1000 }]);
  assert.equal(leadOut.cacheHitPct, 0.9);
  assert.deepEqual(leadOut.turnMs, [10_000, 20_000]);
  assert.deepEqual(leadOut.filesTouched, ["signals.ts"]);
  assert.equal(leadOut.branch, "feat/hud-mode");
  assert.equal(leadOut.tokensHistory?.length, HUD_HISTORY_BUCKETS);
  assert.equal(leadOut.tokensHistory?.[HUD_HISTORY_BUCKETS - 2], 120);
  assert.equal(leadOut.tokensHistory?.[HUD_HISTORY_BUCKETS - 1], 240);

  assert.equal(vaOut.leaderId, "lead");
  assert.equal(vaOut.lastAction, "Edit"); // falls back to metrics.lastTool
  assert.equal(vbOut.agent, "agy"); // activeAgent wins over agentKind
  assert.equal(soloOut.state, "sleeping");
  assert.equal(soloOut.memoryMb, 0);

  assert.deepEqual(first.counts, { working: 1, blocked: 1, idle: 1, sleeping: 1, total: 4 });
  assert.equal(first.totals.tokensOutPerMin, 300);
  assert.equal(first.totals.bytesPerSec, 1024);
  assert.equal(first.totals.memoryMb, 900);
  assert.equal(first.totals.cpuPct, 37.5);
  assert.equal(first.totals.mcpInFlight, 3);
  assert.equal(first.totals.quotaPct, 0.78);
  assert.equal(first.totals.costUsd, 1.75);
  assert.equal(first.totals.turnsToday, 7);
  assert.equal(first.totals.p50TurnMs, 20_000); // median of [10k, 20k, 30k]
  assert.equal(first.totals.cacheHitPct, 0.7); // (900 + 500) / (1000 + 1000)
  assert.equal(first.totals.toolCallsPerMin, 3);
  assert.deepEqual(first.music, { playing: true, palette: ["#112233", "#aabbcc"] });
  assert.deepEqual(first.links, [
    {
      from: "lead",
      to: "v-a",
      delivered: 3,
      failed: 1,
      lastAt: Date.parse("2026-12-20T10:05:00.000Z"),
    },
  ]);
});

test("buildHudSignals reports costUsd as null when no session has a known price", () => {
  const s = buildHudSignals({
    now: 1000,
    sessions: [makeSession({ id: "a" })],
    activeSessionId: null,
    activity: {},
    workingSince: {},
    team: null,
    graph: null,
    usage: null,
    telemetry: null,
    mcp: null,
    music: { playing: false, palette: null },
    throughput: {},
    metrics: {
      cpuPct: null,
      sessions: [
        {
          sessionId: "a",
          model: "claude-unknown",
          lastUsage: null,
          contextTokens: null,
          tokensOutPerMin: null,
          lastTool: null,
          lastToolAt: null,
          costTodayUsd: null,
          cpuPct: null,
          recentTools: [],
          cacheHitPct: null,
          turnMs: [],
          filesTouched: [],
          branch: null,
          toolCallsPerMin: null,
        },
      ],
    },
  });
  assert.equal(s.totals.costUsd, null);
  assert.equal(s.totals.quotaPct, null);
  assert.equal(s.totals.cpuPct, null);
  assert.equal(s.totals.p50TurnMs, null);
  assert.equal(s.totals.cacheHitPct, null);
  assert.equal(s.totals.toolCallsPerMin, 0);
});

test("createTokensHistory keeps 60 oldest-first buckets and prunes closed sessions", () => {
  const tracker = createTokensHistory(2000);
  tracker.record("s1", 120, 0);
  tracker.record("s1", 240, 1000);
  const first = tracker.sample(1500);
  assert.equal(first.s1.length, HUD_HISTORY_BUCKETS);
  assert.equal(first.s1[HUD_HISTORY_BUCKETS - 1], 240);

  const second = tracker.sample(4500);
  assert.equal(second.s1[HUD_HISTORY_BUCKETS - 3], 240);
  assert.equal(second.s1[HUD_HISTORY_BUCKETS - 2], 0);
  assert.equal(second.s1[HUD_HISTORY_BUCKETS - 1], 0);

  tracker.prune(new Set());
  assert.deepEqual(tracker.sample(5000), {});
});

test("buildHudSignals falls back to session worktree branch and averages even p50TurnMs", () => {
  const s = buildHudSignals({
    now: 1000,
    sessions: [
      makeSession({
        id: "wt",
        worktree: {
          repoRoot: "D:\\Workspace\\velox",
          path: "D:\\Workspace\\velox-wt\\hud",
          branch: "feat/wt",
          baseBranch: "main",
        },
      }),
    ],
    activeSessionId: null,
    activity: {},
    workingSince: {},
    team: null,
    graph: null,
    usage: null,
    telemetry: null,
    mcp: null,
    music: { playing: false, palette: null },
    throughput: {},
    metrics: {
      cpuPct: null,
      sessions: [
        {
          sessionId: "wt",
          model: null,
          lastUsage: null,
          contextTokens: null,
          tokensOutPerMin: null,
          lastTool: null,
          lastToolAt: null,
          costTodayUsd: null,
          cpuPct: null,
          recentTools: [],
          cacheHitPct: 0.4,
          turnMs: [10_000, 30_000],
          filesTouched: [],
          branch: null,
          toolCallsPerMin: 1.5,
        },
      ],
    },
  });
  assert.equal(s.sessions[0].branch, "feat/wt");
  assert.equal(s.totals.p50TurnMs, 20_000);
  assert.equal(s.totals.cacheHitPct, 0.4);
  assert.equal(s.totals.toolCallsPerMin, 1.5);
});

test("throughput meter smooths bytesPerSec with EMA and keeps a 60-bucket 0..1 history", () => {
  assert.equal(normalizeBucketBytes(0), 0);
  const low = normalizeBucketBytes(512);
  const high = normalizeBucketBytes(16_384);
  assert.ok(low > 0 && low < high);
  assert.equal(normalizeBucketBytes(10_000_000), 1);

  const meter = createThroughputMeter({ bucketMs: 2000, emaTauMs: 2000 });
  meter.record("s1", 4000, 0);
  const first = meter.sample(1000);
  assert.equal(first.s1.history.length, HUD_HISTORY_BUCKETS);
  assert.ok(first.s1.bytesPerSec > 0 && first.s1.bytesPerSec < 4000);
  const peakBps = first.s1.bytesPerSec;
  const liveBucket = first.s1.history[HUD_HISTORY_BUCKETS - 1];
  assert.ok(liveBucket > 0 && liveBucket <= 1);

  // Quiet period decays EMA and rolls previous bucket into history.
  const second = meter.sample(3000);
  assert.ok(second.s1.bytesPerSec < peakBps);
  assert.equal(second.s1.history[HUD_HISTORY_BUCKETS - 2], liveBucket);
  assert.equal(second.s1.history[HUD_HISTORY_BUCKETS - 1], 0);

  // Long silence zeroes all buckets and drops pruned sessions.
  const third = meter.sample(200_000);
  assert.ok(third.s1.history.every((v) => v === 0));
  meter.prune(new Set());
  assert.deepEqual(meter.sample(201_000), {});
});

test("deriveSessionEvents and converters emit every HudEvent kind", () => {
  const sBase = buildHudSignals({
    now: 10_000,
    sessions: [
      makeSession({ id: "w" }),
      makeSession({ id: "b" }),
      makeSession({ id: "d" }),
      makeSession({ id: "a" }),
    ],
    activeSessionId: "w",
    activity: { w: "idle", b: "idle", d: "working", a: "idle" },
    workingSince: { d: 4_000 },
    team: makeTeam({ a: "Read a.ts" }),
    graph: null,
    usage: null,
    telemetry: null,
    mcp: null,
    music: { playing: false, palette: null },
    throughput: {},
    metrics: null,
  });

  // First snapshot never emits spurious transitions.
  assert.deepEqual(deriveSessionEvents(null, sBase), []);

  const sNext: HudSignals = buildHudSignals({
    now: 10_500,
    sessions: [
      makeSession({ id: "w" }),
      makeSession({ id: "b" }),
      makeSession({ id: "d" }),
      makeSession({ id: "a" }),
    ],
    activeSessionId: "w",
    activity: { w: "working", b: "blocked", d: "idle", a: "idle" },
    workingSince: { w: 10_500 },
    team: makeTeam({ a: "Edit b.ts" }),
    graph: null,
    usage: null,
    telemetry: null,
    mcp: null,
    music: { playing: false, palette: null },
    throughput: {},
    metrics: null,
  });

  const derived = deriveSessionEvents(sBase, sNext);
  assert.deepEqual(derived, [
    { kind: "action", sessionId: "a", at: 10_500, text: "Edit b.ts" },
    { kind: "blocked", sessionId: "b", at: 10_500 },
    { kind: "turn-complete", sessionId: "d", at: 10_500, durationMs: 6_500 },
    { kind: "turn-start", sessionId: "w", at: 10_500 },
  ]);

  const queuedMsg: LocalMessageEvent = {
    id: "m1",
    fromSessionId: "lead",
    fromTitle: "Lead",
    toSessionId: "w",
    toTitle: "W",
    status: "queued",
    wokeUp: false,
    preview: "ping",
    timestamp: "2026-12-20T10:05:00.000Z",
  };
  assert.equal(localMessageToHudEvent(queuedMsg), null);
  assert.deepEqual(localMessageToHudEvent({ ...queuedMsg, status: "delivered" }), {
    kind: "message",
    from: "lead",
    to: "w",
    at: Date.parse("2026-12-20T10:05:00.000Z"),
    preview: "ping",
  });

  const graphMsg: SessionGraphMessage = {
    id: "m2",
    fromSessionId: "lead",
    toSessionId: "b",
    status: "delivered",
    preview: "check",
    at: "2026-12-20T10:06:00.000Z",
  };
  assert.deepEqual(graphMessageToHudEvent(graphMsg), {
    kind: "message",
    from: "lead",
    to: "b",
    at: Date.parse("2026-12-20T10:06:00.000Z"),
    preview: "check",
  });

  const spawn: SpawnRequestTicket = {
    requestId: "sp1",
    state: "pending",
    fromSessionId: "lead",
    fromSessionTitle: "Lead",
    presetId: "claude-default",
    presetLabel: "Claude",
    repoRoot: "D:\\Workspace\\velox",
    branch: "feat/x",
    baseBranch: "main",
    title: "Worker X",
    task: "do work",
    createdAt: "2026-12-20T10:07:00.000Z",
    updatedAt: "2026-12-20T10:07:00.000Z",
  };
  assert.deepEqual(spawnTicketToHudEvent(spawn), {
    kind: "spawn",
    from: "lead",
    at: Date.parse("2026-12-20T10:07:00.000Z"),
    label: "Worker X",
  });
});

test("appendHudEvents caps the ring buffer at the newest 200 events", () => {
  const initial: HudEvent[] = Array.from({ length: 150 }, (_, i) => ({
    kind: "action" as const,
    sessionId: "s",
    at: i,
    text: `e${i}`,
  }));
  const incoming: HudEvent[] = Array.from({ length: 80 }, (_, i) => ({
    kind: "action" as const,
    sessionId: "s",
    at: 150 + i,
    text: `e${150 + i}`,
  }));

  const capped = appendHudEvents(initial, incoming);
  assert.equal(capped.length, HUD_EVENT_LOG_CAP);
  assert.equal(capped[0].at, 30);
  assert.equal(capped[capped.length - 1].at, 229);
});

test("startMetricsPoller skips empty session lists and stops cleanly", async () => {
  let calls = 0;
  let received: HudMetrics | null = null;
  let ids: string[] = [];

  const stopEmpty = startMetricsPoller({
    getSessionIds: () => ids,
    onMetrics: (m) => {
      received = m;
    },
    fetchMetrics: async (sessionIds) => {
      calls += 1;
      return { sessions: sessionIds.map((sessionId) => ({ sessionId, model: null, lastUsage: null, contextTokens: null, tokensOutPerMin: null, lastTool: null, lastToolAt: null, costTodayUsd: null, cpuPct: null, recentTools: [], cacheHitPct: null, turnMs: [], filesTouched: [], branch: null, toolCallsPerMin: null })), cpuPct: null };
    },
    intervalMs: 60_000,
  });
  assert.equal(calls, 0);
  stopEmpty();

  ids = ["s1"];
  const stop = startMetricsPoller({
    getSessionIds: () => ids,
    onMetrics: (m) => {
      received = m;
    },
    fetchMetrics: async (sessionIds) => {
      calls += 1;
      return { sessions: sessionIds.map((sessionId) => ({ sessionId, model: "claude-opus-5-5", lastUsage: null, contextTokens: null, tokensOutPerMin: null, lastTool: null, lastToolAt: null, costTodayUsd: null, cpuPct: null, recentTools: [], cacheHitPct: null, turnMs: [], filesTouched: [], branch: null, toolCallsPerMin: null })), cpuPct: 12 };
    },
    intervalMs: 60_000,
  });
  await new Promise((r) => setTimeout(r, 10));
  stop();
  assert.equal(calls, 1);
  assert.equal(received?.cpuPct, 12);
});
