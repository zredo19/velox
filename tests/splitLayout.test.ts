import assert from "node:assert/strict";
import test from "node:test";
import {
  applySplitDrop,
  clampSplitRatio,
  DEFAULT_SPLIT_LAYOUT,
  getSplitGrid,
  getVisiblePaneIds,
  isSplitShown,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  openInSplit,
  parseSplitLayout,
  pickSplitPartner,
  pruneSplitLayout,
  removeFromSplit,
  replaceSplitSession,
  resolveSplitDropZone,
  serializeSplitLayout,
  toggleSplit,
  type SplitLayout,
} from "../src/lib/splitLayout.ts";

function split(panes: string[], extra: Partial<SplitLayout> = {}): SplitLayout {
  return { ...DEFAULT_SPLIT_LAYOUT, enabled: true, panes, ...extra };
}

test("parseSplitLayout restores a saved layout and rejects junk", () => {
  const saved = split(["a", "b", "c"], { orientation: "rows", ratio: { x: 0.3, y: 0.7 } });
  assert.deepEqual(parseSplitLayout(serializeSplitLayout(saved)), saved);

  assert.deepEqual(parseSplitLayout(null), DEFAULT_SPLIT_LAYOUT);
  assert.deepEqual(parseSplitLayout("{not json"), DEFAULT_SPLIT_LAYOUT);
  assert.deepEqual(parseSplitLayout("42"), DEFAULT_SPLIT_LAYOUT);

  // Duplicates and non-strings drop out; more than four panes are cut; ratios are clamped.
  const messy = parseSplitLayout(
    JSON.stringify({
      enabled: true,
      panes: ["a", "a", 3, "b", "c", "d", "e"],
      orientation: "diagonal",
      ratio: { x: 0.01, y: "half" },
    }),
  );
  assert.deepEqual(messy.panes, ["a", "b", "c", "d"]);
  assert.equal(messy.orientation, "columns");
  assert.deepEqual(messy.ratio, { x: MIN_SPLIT_RATIO, y: 0.5 });

  // A single pane is not a split.
  const lone = parseSplitLayout(JSON.stringify({ enabled: true, panes: ["a"] }));
  assert.equal(lone.enabled, false);
  assert.deepEqual(lone.panes, []);
});

test("a fresh session takes the pane of the one it replaces", () => {
  const layout = split(["a", "old", "c"]);
  assert.deepEqual(replaceSplitSession(layout, "old", "new").panes, ["a", "new", "c"]);
  assert.equal(replaceSplitSession(layout, "other", "new"), layout);
  assert.equal(replaceSplitSession(layout, "old", "c"), layout);
});

test("clampSplitRatio keeps dividers away from the edges", () => {
  assert.equal(clampSplitRatio(0.5), 0.5);
  assert.equal(clampSplitRatio(0), MIN_SPLIT_RATIO);
  assert.equal(clampSplitRatio(1), MAX_SPLIT_RATIO);
  assert.equal(clampSplitRatio(Number.NaN), 0.5);
});

test("pruneSplitLayout removes closed sessions and dissolves a group of one", () => {
  const layout = split(["a", "b", "c"]);
  assert.equal(pruneSplitLayout(layout, new Set(["a", "b", "c", "z"])), layout);
  assert.deepEqual(pruneSplitLayout(layout, new Set(["a", "c"])).panes, ["a", "c"]);
  const dissolved = pruneSplitLayout(layout, new Set(["b"]));
  assert.equal(dissolved.enabled, false);
  assert.deepEqual(dissolved.panes, []);
});

test("the split shows only while enabled and the active session belongs to it", () => {
  const layout = split(["a", "b"]);
  assert.equal(isSplitShown(layout, "a"), true);
  assert.deepEqual(getVisiblePaneIds(layout, "b"), ["a", "b"]);
  // Selecting a session outside the group shows it alone; the group stays.
  assert.equal(isSplitShown(layout, "c"), false);
  assert.deepEqual(getVisiblePaneIds(layout, "c"), ["c"]);
  assert.equal(isSplitShown({ ...layout, enabled: false }, "a"), false);
  assert.deepEqual(getVisiblePaneIds({ ...layout, enabled: false }, "a"), ["a"]);
  assert.deepEqual(getVisiblePaneIds(layout, null), []);
});

test("pickSplitPartner prefers the previous session, then an awake one", () => {
  const candidates = [
    { id: "a", awake: true },
    { id: "b", awake: false },
    { id: "c", awake: true },
  ];
  assert.equal(pickSplitPartner(candidates, ["a"], "b"), "b");
  assert.equal(pickSplitPartner(candidates, ["a"], null), "c");
  assert.equal(pickSplitPartner(candidates, ["a"], "gone"), "c");
  assert.equal(pickSplitPartner(candidates, ["a", "c"], null), "b");
  assert.equal(pickSplitPartner(candidates, ["a", "b", "c"], null), null);
});

test("openInSplit starts a split from the single view and grows it up to four panes", () => {
  const start = openInSplit(DEFAULT_SPLIT_LAYOUT, "b", "a", "c");
  assert.ok(start);
  assert.deepEqual(start.layout.panes, ["a", "b"]);
  assert.equal(start.layout.enabled, true);
  assert.equal(start.focusId, "b");

  // Opening the current session pairs it with the partner.
  const self = openInSplit(DEFAULT_SPLIT_LAYOUT, "a", "a", "c");
  assert.deepEqual(self?.layout.panes, ["c", "a"]);
  assert.equal(openInSplit(DEFAULT_SPLIT_LAYOUT, "a", "a", null), null);

  const three = openInSplit(start.layout, "c", "b", null);
  assert.deepEqual(three?.layout.panes, ["a", "b", "c"]);
  const four = openInSplit(three!.layout, "d", "b", null);
  assert.deepEqual(four?.layout.panes, ["a", "b", "c", "d"]);

  // Full: the last pane that does not have the focus is replaced.
  assert.deepEqual(openInSplit(four!.layout, "e", "b", null)?.layout.panes, ["a", "b", "c", "e"]);
  assert.deepEqual(openInSplit(four!.layout, "e", "d", null)?.layout.panes, ["a", "b", "e", "d"]);

  // Already in the split: just focus it.
  const again = openInSplit(four!.layout, "c", "b", null);
  assert.equal(again?.layout, four!.layout);
  assert.equal(again?.focusId, "c");

  // A session outside a shown group starts a new group with it.
  const fresh = openInSplit(split(["a", "b"]), "d", "c", null);
  assert.deepEqual(fresh?.layout.panes, ["c", "d"]);
});

test("toggleSplit switches views and keeps the group for later", () => {
  const on = split(["a", "b"]);
  const off = toggleSplit(on, "a", null);
  assert.equal(off?.layout.enabled, false);
  assert.deepEqual(off?.layout.panes, ["a", "b"]);
  assert.equal(off?.focusId, "a");

  const back = toggleSplit(off!.layout, "b", null);
  assert.equal(back?.layout.enabled, true);
  assert.deepEqual(back?.layout.panes, ["a", "b"]);

  // From a session outside the group, it joins the group.
  assert.deepEqual(toggleSplit(off!.layout, "c", null)?.layout.panes, ["a", "b", "c"]);
  assert.deepEqual(
    toggleSplit(split(["a", "b", "c", "d"], { enabled: false }), "e", null)?.layout.panes,
    ["a", "b", "c", "e"],
  );

  // No group yet: pair with the partner, or report there is nothing to split.
  assert.deepEqual(toggleSplit(DEFAULT_SPLIT_LAYOUT, "a", "b")?.layout.panes, ["a", "b"]);
  assert.equal(toggleSplit(DEFAULT_SPLIT_LAYOUT, "a", null), null);
  assert.equal(toggleSplit(DEFAULT_SPLIT_LAYOUT, null, "b"), null);
});

test("removeFromSplit moves the focus and dissolves the last pair", () => {
  const three = split(["a", "b", "c"]);
  const removed = removeFromSplit(three, "b", "b");
  assert.deepEqual(removed?.layout.panes, ["a", "c"]);
  assert.equal(removed?.focusId, "a");

  const keepFocus = removeFromSplit(three, "c", "a");
  assert.equal(keepFocus?.focusId, "a");

  const single = removeFromSplit(split(["a", "b"]), "a", "a");
  assert.equal(single?.layout.enabled, false);
  assert.deepEqual(single?.layout.panes, []);
  assert.equal(single?.focusId, "b");

  assert.equal(removeFromSplit(three, "z", "a"), null);
});

test("resolveSplitDropZone: right or bottom half in the single view", () => {
  const layout = DEFAULT_SPLIT_LAYOUT;
  assert.deepEqual(resolveSplitDropZone(layout, "a", "b", 0.8, 0.5, null), { kind: "right" });
  assert.deepEqual(resolveSplitDropZone(layout, "a", "b", 0.5, 0.9, null), { kind: "bottom" });
  assert.deepEqual(resolveSplitDropZone(layout, "a", "b", 0.9, 0.7, null), { kind: "right" });
  assert.deepEqual(resolveSplitDropZone(layout, "a", "b", 0.6, 0.95, null), { kind: "bottom" });
  // Top-left quadrant, the session itself, nothing on screen, outside the area: no drop.
  assert.equal(resolveSplitDropZone(layout, "a", "b", 0.2, 0.2, null), null);
  assert.equal(resolveSplitDropZone(layout, "a", "a", 0.9, 0.5, null), null);
  assert.equal(resolveSplitDropZone(layout, null, "b", 0.9, 0.5, null), null);
  assert.equal(resolveSplitDropZone(layout, "a", "b", 1.2, 0.5, null), null);
});

test("resolveSplitDropZone: add, replace or swap in the split view", () => {
  const two = split(["a", "b"]);
  assert.deepEqual(resolveSplitDropZone(two, "a", "c", 0.2, 0.2, 0), { kind: "add" });
  assert.deepEqual(resolveSplitDropZone(two, "a", "b", 0.2, 0.2, 0), { kind: "cell", index: 0 });
  assert.equal(resolveSplitDropZone(two, "a", "b", 0.8, 0.2, 1), null);

  const four = split(["a", "b", "c", "d"]);
  assert.deepEqual(resolveSplitDropZone(four, "a", "e", 0.8, 0.8, 3), { kind: "cell", index: 3 });
  assert.equal(resolveSplitDropZone(four, "a", "e", 0.5, 0.5, null), null);
});

test("applySplitDrop builds the layouts the drop zones promise", () => {
  const right = applySplitDrop(DEFAULT_SPLIT_LAYOUT, "b", "a", { kind: "right" });
  assert.deepEqual(right?.layout.panes, ["a", "b"]);
  assert.equal(right?.layout.orientation, "columns");
  assert.equal(right?.focusId, "b");

  const bottom = applySplitDrop(DEFAULT_SPLIT_LAYOUT, "b", "a", { kind: "bottom" });
  assert.equal(bottom?.layout.orientation, "rows");
  assert.equal(applySplitDrop(DEFAULT_SPLIT_LAYOUT, "a", "a", { kind: "right" }), null);

  const added = applySplitDrop(split(["a", "b"]), "c", "a", { kind: "add" });
  assert.deepEqual(added?.layout.panes, ["a", "b", "c"]);
  assert.equal(applySplitDrop(split(["a", "b"]), "b", "a", { kind: "add" }), null);

  const replaced = applySplitDrop(split(["a", "b", "c", "d"]), "e", "a", { kind: "cell", index: 2 });
  assert.deepEqual(replaced?.layout.panes, ["a", "b", "e", "d"]);

  const swapped = applySplitDrop(split(["a", "b", "c"]), "c", "a", { kind: "cell", index: 0 });
  assert.deepEqual(swapped?.layout.panes, ["c", "b", "a"]);
  assert.equal(applySplitDrop(split(["a", "b"]), "a", "a", { kind: "cell", index: 0 }), null);
  assert.equal(applySplitDrop(split(["a", "b"]), "c", "a", { kind: "cell", index: 5 }), null);
});

test("getSplitGrid places 1, 2, 3 and 4 panes", () => {
  assert.deepEqual(getSplitGrid(1, "columns"), {
    columns: 1,
    rows: 1,
    areas: [{ row: "1", column: "1" }],
  });
  assert.deepEqual(getSplitGrid(2, "columns").areas, [
    { row: "1", column: "1" },
    { row: "1", column: "2" },
  ]);
  const stacked = getSplitGrid(2, "rows");
  assert.equal(stacked.columns, 1);
  assert.equal(stacked.rows, 2);
  // Three panes: two on top, the third spans the bottom row.
  assert.deepEqual(getSplitGrid(3, "rows").areas[2], { row: "2", column: "1 / span 2" });
  const four = getSplitGrid(4, "columns");
  assert.equal(four.areas.length, 4);
  assert.deepEqual(four.areas[3], { row: "2", column: "2" });
});
