import assert from "node:assert/strict";
import test from "node:test";
import type { SessionGraphSnapshot, SessionRecord } from "../src/types/ipc.ts";
import { isVeloxGlobalShortcut, TOGGLE_GRAPH_SHORTCUT } from "../src/lib/shortcuts.ts";
import {
  buildSessionGraph,
  computeEdgeStrokeWidth,
  findDropTargetSession,
  getRelativeTimeParts,
  matchEdgeForMessage,
  NODE_HEIGHT,
  NODE_WIDTH,
  parseSavedPositions,
  pruneSavedPositions,
  serializeSavedPositions,
} from "../src/lib/sessionGraph.ts";

function makeSession(id: string, title = id, overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id,
    title,
    agentKind: "claude",
    activeAgent: "claude",
    presetId: "claude-default",
    profile: null,
    cwd: "C:\\proj",
    status: "running",
    agentSessionId: null,
    pid: 1234,
    memoryMb: 64,
    createdAt: "2026-01-01T00:00:00Z",
    lastActiveAt: "2026-01-01T00:00:00Z",
    exitCode: null,
    shared: false,
    ...overrides,
  };
}

function makeSnapshot(partial: Partial<SessionGraphSnapshot> = {}): SessionGraphSnapshot {
  return {
    nodes: [],
    links: [],
    recent: [],
    updatedAt: "2026-01-01T01:00:00Z",
    ...partial,
  };
}

function assertNoOverlaps(nodes: readonly { id: string; position: { x: number; y: number } }[]) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const overlapX =
        Math.min(a.position.x + NODE_WIDTH, b.position.x + NODE_WIDTH) -
        Math.max(a.position.x, b.position.x);
      const overlapY =
        Math.min(a.position.y + NODE_HEIGHT, b.position.y + NODE_HEIGHT) -
        Math.max(a.position.y, b.position.y);
      assert.ok(
        overlapX <= 0 || overlapY <= 0,
        `Nodes "${a.id}" and "${b.id}" overlap (${overlapX}x${overlapY})`,
      );
    }
  }
}

test("buildSessionGraph joins sessions + snapshot, ignores orphan snapshot nodes, marks missing sessions standalone", () => {
  const sessions = [makeSession("a", "Leader"), makeSession("b", "Vassal"), makeSession("c", "Fresh")];
  const snapshot = makeSnapshot({
    nodes: [
      { sessionId: "a", leaderId: null, leaderSource: null, independent: false },
      { sessionId: "b", leaderId: "a", leaderSource: "explicit", independent: false },
      { sessionId: "ghost", leaderId: "a", leaderSource: "inferred", independent: false },
    ],
    links: [
      {
        fromSessionId: "a",
        toSessionId: "ghost",
        delivered: 5,
        failed: 0,
        firstAt: "2026-01-01T00:00:00Z",
        lastAt: "2026-01-01T00:05:00Z",
        lastPreview: "ignored",
      },
    ],
  });

  const graph = buildSessionGraph(sessions, snapshot);
  assert.deepEqual(
    graph.nodes.map((n) => n.id),
    ["a", "b", "c"],
  );
  assert.equal(graph.nodes[0].role, "leader");
  assert.equal(graph.nodes[0].isLeader, true);
  assert.deepEqual(graph.nodes[0].vassalIds, ["b"]);
  assert.equal(graph.nodes[1].role, "vassal");
  assert.equal(graph.nodes[1].leaderId, "a");
  assert.equal(graph.nodes[1].leaderSource, "explicit");
  assert.equal(graph.nodes[2].role, "standalone");
  assert.equal(graph.nodes[2].standalone, true);
  assert.equal(graph.edges.length, 1);
  assert.equal(graph.edges[0].id, "hierarchy:a->b");
});

test("buildSessionGraph assigns roles (leader, subleader, vassal, standalone) and depths", () => {
  const sessions = [
    makeSession("root"),
    makeSession("sub"),
    makeSession("leaf"),
    makeSession("lone"),
  ];
  const snapshot = makeSnapshot({
    nodes: [
      { sessionId: "root", leaderId: null, leaderSource: null, independent: false },
      { sessionId: "sub", leaderId: "root", leaderSource: "explicit", independent: false },
      { sessionId: "leaf", leaderId: "sub", leaderSource: "inferred", independent: false },
      { sessionId: "lone", leaderId: null, leaderSource: null, independent: true },
    ],
  });

  const graph = buildSessionGraph(sessions, snapshot);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  assert.equal(byId.get("root")?.role, "leader");
  assert.equal(byId.get("root")?.depth, 0);
  assert.equal(byId.get("root")?.isLeader, true);

  assert.equal(byId.get("sub")?.role, "subleader");
  assert.equal(byId.get("sub")?.depth, 1);
  assert.equal(byId.get("sub")?.isLeader, true);

  assert.equal(byId.get("leaf")?.role, "vassal");
  assert.equal(byId.get("leaf")?.depth, 2);
  assert.equal(byId.get("leaf")?.isLeader, false);

  assert.equal(byId.get("lone")?.role, "standalone");
  assert.equal(byId.get("lone")?.independent, true);
  assert.equal(byId.get("lone")?.standalone, true);

  assert.equal(graph.leaderCount, 2);
  assert.equal(graph.standaloneCount, 1);
  assert.equal(graph.hasTeamStructure, true);
});

test("buildSessionGraph breaks defensive cycles and ignores self-leaders without infinite loops", () => {
  const sessions = [makeSession("a"), makeSession("b"), makeSession("c")];
  const snapshot = makeSnapshot({
    nodes: [
      { sessionId: "a", leaderId: "b", leaderSource: "inferred", independent: false },
      { sessionId: "b", leaderId: "a", leaderSource: "explicit", independent: false },
      { sessionId: "c", leaderId: "c", leaderSource: "explicit", independent: false },
    ],
  });

  const graph = buildSessionGraph(sessions, snapshot);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  // Explicit edge b->a wins; inferred edge a->b would cycle and is dropped.
  assert.equal(byId.get("b")?.leaderId, "a");
  assert.equal(byId.get("a")?.leaderId, null);
  assert.equal(byId.get("c")?.leaderId, null);
  assertNoOverlaps(graph.nodes);
});

test("buildSessionGraph produces deterministic non-overlapping tree layout for multi-root + deep + standalone", () => {
  const sessions = [
    makeSession("r1"),
    makeSession("r1a"),
    makeSession("r1b"),
    makeSession("r1b1"),
    makeSession("r1b2"),
    makeSession("r2"),
    makeSession("r2a"),
    makeSession("s1"),
    makeSession("s2"),
    makeSession("s3"),
    makeSession("s4"),
    makeSession("s5"),
  ];
  const snapshot = makeSnapshot({
    nodes: [
      { sessionId: "r1", leaderId: null, leaderSource: null, independent: false },
      { sessionId: "r1a", leaderId: "r1", leaderSource: "explicit", independent: false },
      { sessionId: "r1b", leaderId: "r1", leaderSource: "explicit", independent: false },
      { sessionId: "r1b1", leaderId: "r1b", leaderSource: "inferred", independent: false },
      { sessionId: "r1b2", leaderId: "r1b", leaderSource: "inferred", independent: false },
      { sessionId: "r2", leaderId: null, leaderSource: null, independent: false },
      { sessionId: "r2a", leaderId: "r2", leaderSource: "inferred", independent: false },
    ],
  });

  const graph1 = buildSessionGraph(sessions, snapshot);
  const graph2 = buildSessionGraph(sessions, snapshot);

  assert.deepEqual(
    graph1.nodes.map((n) => ({ id: n.id, pos: n.position })),
    graph2.nodes.map((n) => ({ id: n.id, pos: n.position })),
  );
  assertNoOverlaps(graph1.nodes);

  const byId = new Map(graph1.nodes.map((n) => [n.id, n]));
  // Roots sit on row 0; children below; grandchildren further below; standalones below trees.
  assert.equal(byId.get("r1")!.position.y, 0);
  assert.equal(byId.get("r2")!.position.y, 0);
  assert.ok(byId.get("r1a")!.position.y > byId.get("r1")!.position.y);
  assert.ok(byId.get("r1b1")!.position.y > byId.get("r1b")!.position.y);
  assert.ok(byId.get("s1")!.position.y > byId.get("r1b1")!.position.y);
  // Wrapping: 5th standalone sits on a second standalone row.
  assert.ok(byId.get("s5")!.position.y > byId.get("s1")!.position.y);
});

test("buildSessionGraph aggregates bidirectional traffic on hierarchy and traffic-only edges", () => {
  const sessions = [makeSession("a"), makeSession("b"), makeSession("c")];
  const snapshot = makeSnapshot({
    nodes: [
      { sessionId: "a", leaderId: null, leaderSource: null, independent: false },
      { sessionId: "b", leaderId: "a", leaderSource: "explicit", independent: false },
      { sessionId: "c", leaderId: null, leaderSource: null, independent: true },
    ],
    links: [
      {
        fromSessionId: "a",
        toSessionId: "b",
        delivered: 6,
        failed: 1,
        firstAt: "2026-01-01T00:00:00Z",
        lastAt: "2026-01-01T00:10:00Z",
        lastPreview: "from a",
      },
      {
        fromSessionId: "b",
        toSessionId: "a",
        delivered: 4,
        failed: 0,
        firstAt: "2026-01-01T00:02:00Z",
        lastAt: "2026-01-01T00:12:00Z",
        lastPreview: "reply from b",
      },
      {
        fromSessionId: "c",
        toSessionId: "b",
        delivered: 2,
        failed: 0,
        firstAt: "2026-01-01T00:05:00Z",
        lastAt: "2026-01-01T00:06:00Z",
        lastPreview: "peer ping",
      },
    ],
  });

  const graph = buildSessionGraph(sessions, snapshot);
  assert.equal(graph.edges.length, 2);

  const hierarchyEdge = graph.edges.find((e) => e.kind === "hierarchy");
  assert.ok(hierarchyEdge);
  assert.equal(hierarchyEdge.source, "a");
  assert.equal(hierarchyEdge.target, "b");
  assert.equal(hierarchyEdge.forward.delivered, 6);
  assert.equal(hierarchyEdge.forward.failed, 1);
  assert.equal(hierarchyEdge.reverse.delivered, 4);
  assert.equal(hierarchyEdge.totalDelivered, 10);
  assert.equal(hierarchyEdge.totalFailed, 1);
  assert.equal(hierarchyEdge.totalMessages, 11);
  assert.equal(hierarchyEdge.lastPreview, "reply from b");
  assert.equal(hierarchyEdge.lastDirection, "reverse");

  const trafficEdge = graph.edges.find((e) => e.kind === "traffic");
  assert.ok(trafficEdge);
  assert.equal(trafficEdge.source, "c");
  assert.equal(trafficEdge.target, "b");
  assert.equal(trafficEdge.totalMessages, 2);

  // Node c has traffic, so it is NOT standalone and remains visible when showStandalone=false.
  const filtered = buildSessionGraph(sessions, snapshot, { showStandalone: false });
  assert.deepEqual(
    filtered.nodes.map((n) => n.id),
    ["a", "b", "c"],
  );
});

test("showStandalone=false hides only sessions without hierarchy or traffic", () => {
  const sessions = [makeSession("a"), makeSession("b"), makeSession("idle")];
  const snapshot = makeSnapshot({
    nodes: [
      { sessionId: "a", leaderId: null, leaderSource: null, independent: false },
      { sessionId: "b", leaderId: "a", leaderSource: "inferred", independent: false },
      { sessionId: "idle", leaderId: null, leaderSource: null, independent: false },
    ],
  });

  const shown = buildSessionGraph(sessions, snapshot, { showStandalone: true });
  const hidden = buildSessionGraph(sessions, snapshot, { showStandalone: false });

  assert.equal(shown.nodes.length, 3);
  assert.equal(hidden.nodes.length, 2);
  assert.equal(hidden.standaloneCount, 1);
  assert.deepEqual(
    hidden.nodes.map((n) => n.id),
    ["a", "b"],
  );
});

test("empty team state reports hasTeamStructure=false when no leaders and no traffic exist", () => {
  const graph = buildSessionGraph([makeSession("a"), makeSession("b")], makeSnapshot());
  assert.equal(graph.hasTeamStructure, false);
  assert.equal(graph.standaloneCount, 2);
  assert.equal(graph.edges.length, 0);
});

test("computeEdgeStrokeWidth scales monotonically on a log curve within bounds", () => {
  const w0 = computeEdgeStrokeWidth(0, "hierarchy");
  const w5 = computeEdgeStrokeWidth(5, "hierarchy");
  const w500 = computeEdgeStrokeWidth(500, "hierarchy");
  assert.ok(w0 < w5 && w5 < w500);
  assert.ok(w500 <= 5.2);

  const t0 = computeEdgeStrokeWidth(0, "traffic");
  const t20 = computeEdgeStrokeWidth(20, "traffic");
  assert.ok(t0 < w0);
  assert.ok(t0 < t20);
});

test("matchEdgeForMessage identifies forward and reverse pulses across undirected pairs", () => {
  const edges = [{ id: "hierarchy:a->b", source: "a", target: "b" }];
  assert.deepEqual(matchEdgeForMessage(edges, "a", "b"), {
    edgeId: "hierarchy:a->b",
    direction: "forward",
  });
  assert.deepEqual(matchEdgeForMessage(edges, "b", "a"), {
    edgeId: "hierarchy:a->b",
    direction: "reverse",
  });
  assert.equal(matchEdgeForMessage(edges, "a", "c"), null);
});

test("findDropTargetSession selects the overlapping target node and ignores self or weak overlaps", () => {
  const nodes = [
    { id: "a", position: { x: 0, y: 0 } },
    { id: "b", position: { x: 300, y: 0 } },
  ];
  // Dropped squarely on b
  assert.equal(findDropTargetSession("a", { x: 310, y: 10 }, nodes), "b");
  // Barely touching corner of b (<18% area, center outside)
  assert.equal(findDropTargetSession("a", { x: 300 - NODE_WIDTH + 10, y: 0 }, nodes), null);
  // Self position ignored
  assert.equal(findDropTargetSession("a", { x: 0, y: 0 }, nodes), null);
});

test("parseSavedPositions and pruneSavedPositions round-trip cleanly and reject invalid entries", () => {
  const raw = serializeSavedPositions({ a: { x: 10, y: -25 }, b: { x: 120, y: 40 } });
  const parsed = parseSavedPositions(raw);
  assert.deepEqual(parsed, { a: { x: 10, y: -25 }, b: { x: 120, y: 40 } });

  const pruned = pruneSavedPositions(parsed, new Set(["a"]));
  assert.deepEqual(pruned, { a: { x: 10, y: -25 } });

  assert.deepEqual(parseSavedPositions(null), {});
  assert.deepEqual(parseSavedPositions("{broken"), {});
  assert.deepEqual(
    parseSavedPositions(JSON.stringify({ ok: { x: 12.6, y: 3.2 }, bad: { x: "no", y: 1 }, arr: [] })),
    { ok: { x: 13, y: 3 } },
  );
});

test("getRelativeTimeParts buckets elapsed times accurately", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  assert.deepEqual(getRelativeTimeParts("2026-01-01T11:59:55Z", now), { unit: "now", value: 0 });
  assert.deepEqual(getRelativeTimeParts("2026-01-01T11:59:30Z", now), { unit: "seconds", value: 30 });
  assert.deepEqual(getRelativeTimeParts("2026-01-01T11:45:00Z", now), { unit: "minutes", value: 15 });
  assert.deepEqual(getRelativeTimeParts("2026-01-01T09:00:00Z", now), { unit: "hours", value: 3 });
  assert.deepEqual(getRelativeTimeParts("2025-12-30T12:00:00Z", now), { unit: "days", value: 2 });
});

test("Ctrl+Shift+G is treated as a Velox global shortcut while plain Ctrl+G stays with the terminal", () => {
  assert.equal(TOGGLE_GRAPH_SHORTCUT, "Ctrl+Shift+G");
  const makeKey = (opts: Partial<KeyboardEvent>) =>
    ({ ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, key: "", ...opts }) as KeyboardEvent;
  assert.equal(isVeloxGlobalShortcut(makeKey({ ctrlKey: true, shiftKey: true, key: "G" })), true);
  assert.equal(isVeloxGlobalShortcut(makeKey({ ctrlKey: true, shiftKey: false, key: "g" })), false);
});
