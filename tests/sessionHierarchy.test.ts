import assert from "node:assert/strict";
import test from "node:test";
import type { SessionGraphSnapshot } from "../src/types/ipc.ts";
import {
  buildHierarchy,
  buildNestedGroupRows,
  EMPTY_HIERARCHY,
  getDisabledVassalIds,
  getDisabledVassalReason,
  getNestedBlockRange,
  getSiblingDropSlots,
  hierarchiesEqual,
  isAncestor,
  planStopReporting,
  planVassalChanges,
  reorderNestedGroupIds,
  resolveNestedDropSlot,
} from "../src/lib/sessionHierarchy.ts";

function makeSnapshot(
  nodes: Array<{
    sessionId: string;
    leaderId: string | null;
    leaderSource?: "explicit" | "inferred" | null;
    independent?: boolean;
  }>,
): SessionGraphSnapshot {
  return {
    nodes: nodes.map((n) => ({
      sessionId: n.sessionId,
      leaderId: n.leaderId,
      leaderSource: n.leaderId ? (n.leaderSource ?? "explicit") : null,
      independent: Boolean(n.independent),
    })),
    links: [],
    recent: [],
    updatedAt: "2026-12-09T00:00:00Z",
  };
}

test("buildHierarchy aligns vassals to sidebar order, ignores unknown ids, and breaks cycles", () => {
  const snap = makeSnapshot([
    { sessionId: "lead", leaderId: null },
    { sessionId: "v2", leaderId: "lead", leaderSource: "explicit" },
    { sessionId: "v1", leaderId: "lead", leaderSource: "inferred" },
    { sessionId: "solo", leaderId: null, independent: true },
    { sessionId: "ghost", leaderId: "lead" },
    { sessionId: "dangling", leaderId: "missing" },
  ]);

  const h = buildHierarchy(snap, ["lead", "v1", "v2", "solo", "dangling"]);

  assert.deepEqual(h.vassalsOf.get("lead"), ["v1", "v2"]);
  assert.deepEqual(h.leaderOf.get("v1"), { leaderId: "lead", source: "inferred" });
  assert.deepEqual(h.leaderOf.get("v2"), { leaderId: "lead", source: "explicit" });
  assert.equal(h.leaderOf.get("dangling"), undefined);
  assert.equal(h.leaderOf.get("ghost"), undefined);
  assert.ok(h.independent.has("solo"));

  // Corrupted cyclic snapshot never produces a cycle
  const cyclic = makeSnapshot([
    { sessionId: "a", leaderId: "b" },
    { sessionId: "b", leaderId: "a" },
  ]);
  const hc = buildHierarchy(cyclic, ["a", "b"]);
  assert.equal(hc.leaderOf.size, 1);
  assert.equal(isAncestor(hc, "a", "a"), false);
});

test("hierarchiesEqual detects structural identity and changes in order or source", () => {
  const snap = makeSnapshot([
    { sessionId: "L", leaderId: null },
    { sessionId: "A", leaderId: "L", leaderSource: "inferred" },
    { sessionId: "B", leaderId: "L", leaderSource: "explicit" },
  ]);

  const h1 = buildHierarchy(snap, ["L", "A", "B"]);
  const h2 = buildHierarchy({ ...snap, updatedAt: "2026-12-09T01:00:00Z" }, ["L", "A", "B"]);
  assert.equal(hierarchiesEqual(h1, h2), true);

  // Reordering vassals breaks equality
  const hReordered = buildHierarchy(snap, ["L", "B", "A"]);
  assert.equal(hierarchiesEqual(h1, hReordered), false);

  // Changing source breaks equality
  const snapExplicit = makeSnapshot([
    { sessionId: "L", leaderId: null },
    { sessionId: "A", leaderId: "L", leaderSource: "explicit" },
    { sessionId: "B", leaderId: "L", leaderSource: "explicit" },
  ]);
  assert.equal(hierarchiesEqual(h1, buildHierarchy(snapExplicit, ["L", "A", "B"])), false);

  assert.equal(hierarchiesEqual(EMPTY_HIERARCHY, buildHierarchy(null, ["L"])), true);
});

test("isAncestor and disabled vassal reasons prevent self and cycle selections", () => {
  const snap = makeSnapshot([
    { sessionId: "root", leaderId: null },
    { sessionId: "mid", leaderId: "root" },
    { sessionId: "leaf", leaderId: "mid" },
    { sessionId: "other", leaderId: null },
  ]);
  const h = buildHierarchy(snap, ["root", "mid", "leaf", "other"]);

  assert.equal(isAncestor(h, "root", "leaf"), true);
  assert.equal(isAncestor(h, "mid", "leaf"), true);
  assert.equal(isAncestor(h, "leaf", "root"), false);
  assert.equal(isAncestor(h, "root", "root"), false);

  assert.equal(getDisabledVassalReason(h, "leaf", "leaf"), "self");
  assert.equal(getDisabledVassalReason(h, "leaf", "mid"), "direct-leader");
  assert.equal(getDisabledVassalReason(h, "leaf", "root"), "ancestor");
  assert.equal(getDisabledVassalReason(h, "leaf", "other"), null);

  assert.deepEqual([...getDisabledVassalIds(h, "leaf")].sort(), ["leaf", "mid", "root"]);
});

test("planVassalChanges handles additions, explicit removals, inferred removals, and cycle guards", () => {
  const snap = makeSnapshot([
    { sessionId: "boss", leaderId: null },
    { sessionId: "lead", leaderId: "boss", leaderSource: "explicit" },
    { sessionId: "vExp", leaderId: "lead", leaderSource: "explicit" },
    { sessionId: "vInf", leaderId: "lead", leaderSource: "inferred" },
    { sessionId: "vKeep", leaderId: "lead", leaderSource: "inferred" },
    { sessionId: "free", leaderId: null },
  ]);
  const h = buildHierarchy(snap, ["boss", "lead", "vExp", "vInf", "vKeep", "free"]);

  // Keep vKeep, add free, remove vExp (explicit) and vInf (inferred), attempt boss (ignored cycle)
  const actions = planVassalChanges(h, "lead", ["vKeep", "free", "boss", "lead"]);

  assert.deepEqual(actions, [
    { kind: "set", sessionId: "free", leaderId: "lead" },
    { kind: "reset-then-pin-if-still-vassal", sessionId: "vExp", previousLeaderId: "lead" },
    { kind: "pin-none", sessionId: "vInf" },
  ]);

  assert.deepEqual(planStopReporting(h, "vExp"), {
    kind: "reset-then-pin-if-still-vassal",
    sessionId: "vExp",
    previousLeaderId: "lead",
  });
  assert.deepEqual(planStopReporting(h, "vInf"), {
    kind: "pin-none",
    sessionId: "vInf",
  });
  assert.equal(planStopReporting(h, "free"), null);
});

test("buildNestedGroupRows nests in-group vassals with tree connectors and marks cross-group leaders", () => {
  const snap = makeSnapshot([
    { sessionId: "L", leaderId: null },
    { sessionId: "A", leaderId: "L", leaderSource: "explicit" },
    { sessionId: "A1", leaderId: "A", leaderSource: "inferred" },
    { sessionId: "B", leaderId: "L", leaderSource: "inferred" },
    { sessionId: "extLead", leaderId: null },
    { sessionId: "X", leaderId: "extLead", leaderSource: "explicit" },
  ]);
  const h = buildHierarchy(snap, ["extLead", "L", "B", "A", "A1", "X"]);

  // Group contains L, A, B, A1, X (extLead is in a different group)
  const rows = buildNestedGroupRows(
    [{ id: "L" }, { id: "A" }, { id: "B" }, { id: "A1" }, { id: "X" }],
    h,
  );

  assert.deepEqual(
    rows.map((r) => ({
      id: r.item.id,
      depth: r.depth,
      ancestorLines: r.ancestorLines,
      isLastChild: r.isLastChild,
      crossGroupLeader: r.crossGroupLeader,
      vassalCount: r.vassalCount,
    })),
    [
      {
        id: "L",
        depth: 0,
        ancestorLines: [],
        isLastChild: true,
        crossGroupLeader: false,
        vassalCount: 2,
      },
      {
        id: "A",
        depth: 1,
        ancestorLines: [],
        isLastChild: false,
        crossGroupLeader: false,
        vassalCount: 1,
      },
      {
        id: "A1",
        depth: 2,
        ancestorLines: [true],
        isLastChild: true,
        crossGroupLeader: false,
        vassalCount: 0,
      },
      {
        id: "B",
        depth: 1,
        ancestorLines: [],
        isLastChild: true,
        crossGroupLeader: false,
        vassalCount: 0,
      },
      {
        id: "X",
        depth: 0,
        ancestorLines: [],
        isLastChild: true,
        crossGroupLeader: true,
        vassalCount: 0,
      },
    ],
  );
});

test("nested drag-reorder moves a leader with its vassals as a block and reorders sibling vassals", () => {
  const snap = makeSnapshot([
    { sessionId: "L1", leaderId: null },
    { sessionId: "V1a", leaderId: "L1" },
    { sessionId: "V1b", leaderId: "L1" },
    { sessionId: "S2", leaderId: null },
    { sessionId: "L3", leaderId: null },
    { sessionId: "V3a", leaderId: "L3" },
  ]);
  const h = buildHierarchy(snap, ["L1", "V1a", "V1b", "S2", "L3", "V3a"]);
  const rows = buildNestedGroupRows(
    [{ id: "L1" }, { id: "V1a" }, { id: "V1b" }, { id: "S2" }, { id: "L3" }, { id: "V3a" }],
    h,
  );

  // Leader L1 spans indices [0, 3)
  assert.deepEqual(getNestedBlockRange(rows, 0), [0, 3]);
  // Root sibling drop slots never land inside L3's subtree (slot 5)
  assert.deepEqual(getSiblingDropSlots(rows, 0), [0, 3, 4, 6]);

  // Moving L1 after S2 (slot 4) moves [L1, V1a, V1b] as a block
  assert.deepEqual(reorderNestedGroupIds(rows, 0, 4), [
    "S2",
    "L1",
    "V1a",
    "V1b",
    "L3",
    "V3a",
  ]);

  // Moving L1 to the end (slot 6)
  assert.deepEqual(reorderNestedGroupIds(rows, 0, 6), [
    "S2",
    "L3",
    "V3a",
    "L1",
    "V1a",
    "V1b",
  ]);

  // Dragging vassal V1a (index 1) has sibling slots [1, 2, 3]
  assert.deepEqual(getSiblingDropSlots(rows, 1), [1, 2, 3]);
  assert.deepEqual(reorderNestedGroupIds(rows, 1, 3), [
    "L1",
    "V1b",
    "V1a",
    "S2",
    "L3",
    "V3a",
  ]);

  // Dropping onto self / own block is a no-op
  assert.equal(reorderNestedGroupIds(rows, 0, 0), null);
  assert.equal(reorderNestedGroupIds(rows, 0, 2), null);
  assert.equal(reorderNestedGroupIds(rows, 0, 3), null);

  // Pointer resolution snaps to valid sibling boundaries
  const midYs = [10, 30, 50, 70, 90, 110];
  assert.equal(resolveNestedDropSlot(rows, midYs, 0, 100), 4);
  assert.equal(resolveNestedDropSlot(rows, midYs, 0, 130), 6);
  assert.equal(resolveNestedDropSlot(rows, midYs, 1, 60), 3);
});
