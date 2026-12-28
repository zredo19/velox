/**
 * Split view: 2 to 4 sessions on screen at once. Pure layout logic, kept free of React and
 * the DOM so it can be unit tested.
 *
 * The split is a group of sessions. It is on screen while it is enabled and the active
 * session belongs to it; selecting a session outside the group shows that session alone
 * and leaves the group intact, so coming back to one of its sessions brings it back.
 */

export const MAX_SPLIT_PANES = 4;
export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;
export const SPLIT_LAYOUT_STORAGE_KEY = "velox.splitLayout";

/** How two panes sit: side by side or stacked. Three or four panes always use a 2x2 grid. */
export type SplitOrientation = "columns" | "rows";

export interface SplitRatio {
  /** Share of the width taken by the left column. */
  x: number;
  /** Share of the height taken by the top row. */
  y: number;
}

export interface SplitLayout {
  /** Off keeps `panes`, so the toggle can bring the same group back. */
  enabled: boolean;
  /** Session ids in reading order: empty, or 2 to 4 entries. */
  panes: string[];
  orientation: SplitOrientation;
  ratio: SplitRatio;
}

export const DEFAULT_SPLIT_LAYOUT: SplitLayout = {
  enabled: false,
  panes: [],
  orientation: "columns",
  ratio: { x: 0.5, y: 0.5 },
};

/** A layout change plus the session that should take the focus afterwards. */
export interface SplitChange {
  layout: SplitLayout;
  focusId: string | null;
}

/** Where a session dragged from the sidebar would land. */
export type SplitDropZone =
  /** Single view: open beside the current session. */
  | { kind: "right" }
  /** Single view: open below the current session. */
  | { kind: "bottom" }
  /** Split view with a free slot: add as a new pane. */
  | { kind: "add" }
  /** Split view: replace the pane at `index`, or swap with it if already in the split. */
  | { kind: "cell"; index: number };

export function clampSplitRatio(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, value));
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** Reads a stored layout, falling back to the default for anything malformed. */
export function parseSplitLayout(raw: string | null | undefined): SplitLayout {
  if (!raw) return DEFAULT_SPLIT_LAYOUT;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return DEFAULT_SPLIT_LAYOUT;
  }
  if (!data || typeof data !== "object") return DEFAULT_SPLIT_LAYOUT;
  const obj = data as Record<string, unknown>;

  const panes: string[] = [];
  if (Array.isArray(obj.panes)) {
    for (const id of obj.panes) {
      if (typeof id === "string" && id && !panes.includes(id)) panes.push(id);
      if (panes.length === MAX_SPLIT_PANES) break;
    }
  }
  const ratioObj = (obj.ratio ?? {}) as Record<string, unknown>;
  const valid = panes.length >= 2;
  return {
    enabled: valid && obj.enabled === true,
    panes: valid ? panes : [],
    orientation: obj.orientation === "rows" ? "rows" : "columns",
    ratio: {
      x: clampSplitRatio(typeof ratioObj.x === "number" ? ratioObj.x : 0.5),
      y: clampSplitRatio(typeof ratioObj.y === "number" ? ratioObj.y : 0.5),
    },
  };
}

export function serializeSplitLayout(layout: SplitLayout): string {
  return JSON.stringify(layout);
}

/**
 * Drops sessions that no longer exist. A group left with fewer than two sessions dissolves.
 * Returns the same object when nothing changed.
 */
export function pruneSplitLayout(
  layout: SplitLayout,
  existingIds: ReadonlySet<string>,
): SplitLayout {
  const panes = layout.panes.filter((id) => existingIds.has(id));
  if (panes.length === layout.panes.length) return layout;
  if (panes.length < 2) return { ...layout, enabled: false, panes: [] };
  return { ...layout, panes };
}

/**
 * Puts `newId` in the pane of `oldId`, for a session whose work moved to a fresh one. Returns the
 * same object when `oldId` is not in the group.
 */
export function replaceSplitSession(
  layout: SplitLayout,
  oldId: string,
  newId: string,
): SplitLayout {
  if (!layout.panes.includes(oldId) || layout.panes.includes(newId)) return layout;
  return { ...layout, panes: layout.panes.map((id) => (id === oldId ? newId : id)) };
}

/** Whether the split is what the terminal area shows right now. */
export function isSplitShown(layout: SplitLayout, activeId: string | null): boolean {
  return (
    layout.enabled &&
    layout.panes.length >= 2 &&
    activeId !== null &&
    layout.panes.includes(activeId)
  );
}

/** Session ids on screen, in layout order. */
export function getVisiblePaneIds(layout: SplitLayout, activeId: string | null): string[] {
  if (isSplitShown(layout, activeId)) return layout.panes;
  return activeId ? [activeId] : [];
}

/**
 * Picks the session to pair with `activeId` when a split starts from the single view: the
 * previously viewed session if there is one, else the first awake one, else any other.
 */
export function pickSplitPartner(
  candidates: ReadonlyArray<{ id: string; awake: boolean }>,
  exclude: ReadonlyArray<string | null>,
  preferredId: string | null,
): string | null {
  const allowed = (id: string) => !exclude.includes(id);
  if (preferredId && allowed(preferredId) && candidates.some((c) => c.id === preferredId)) {
    return preferredId;
  }
  return (
    candidates.find((c) => c.awake && allowed(c.id))?.id ??
    candidates.find((c) => allowed(c.id))?.id ??
    null
  );
}

/**
 * "Open in split" for `sessionId`. With the split on screen the session joins it (taking the
 * place of the last pane other than the focused one when all four are used); from the single
 * view it starts a new split next to the current session, or next to `partnerId` when the
 * session is itself the current one. Returns null when there is nothing to pair with.
 */
export function openInSplit(
  layout: SplitLayout,
  sessionId: string,
  activeId: string | null,
  partnerId: string | null,
): SplitChange | null {
  if (isSplitShown(layout, activeId)) {
    if (layout.panes.includes(sessionId)) return { layout, focusId: sessionId };
    let panes: string[];
    if (layout.panes.length < MAX_SPLIT_PANES) {
      panes = [...layout.panes, sessionId];
    } else {
      const last = layout.panes.length - 1;
      const index = layout.panes[last] === activeId ? last - 1 : last;
      panes = layout.panes.map((id, i) => (i === index ? sessionId : id));
    }
    return { layout: { ...layout, panes }, focusId: sessionId };
  }

  const base = activeId && activeId !== sessionId ? activeId : partnerId;
  if (!base || base === sessionId) return null;
  return {
    layout: { ...layout, enabled: true, panes: [base, sessionId] },
    focusId: sessionId,
  };
}

/**
 * Switches between the single view and the split. Turning it on shows the existing group
 * (adding the current session to it when it is not part of it yet) or, without a group,
 * pairs the current session with `partnerId`.
 */
export function toggleSplit(
  layout: SplitLayout,
  activeId: string | null,
  partnerId: string | null,
): SplitChange | null {
  if (!activeId) return null;
  if (isSplitShown(layout, activeId)) {
    return { layout: { ...layout, enabled: false }, focusId: activeId };
  }
  if (layout.panes.length >= 2) {
    let panes = layout.panes;
    if (!panes.includes(activeId)) {
      panes =
        panes.length < MAX_SPLIT_PANES
          ? [...panes, activeId]
          : [...panes.slice(0, MAX_SPLIT_PANES - 1), activeId];
    }
    return { layout: { ...layout, enabled: true, panes }, focusId: activeId };
  }
  if (!partnerId || partnerId === activeId) return null;
  return {
    layout: { ...layout, enabled: true, panes: [activeId, partnerId] },
    focusId: activeId,
  };
}

/**
 * Takes a session out of the split. With one session left the group dissolves and that
 * session stays on screen if the removed one had the focus.
 */
export function removeFromSplit(
  layout: SplitLayout,
  sessionId: string,
  activeId: string | null,
): SplitChange | null {
  if (!layout.panes.includes(sessionId)) return null;
  const panes = layout.panes.filter((id) => id !== sessionId);
  const next: SplitLayout =
    panes.length < 2 ? { ...layout, enabled: false, panes: [] } : { ...layout, panes };
  const focusId = activeId === sessionId ? (panes[0] ?? null) : activeId;
  return { layout: next, focusId };
}

/**
 * Drop zone for a dragged session. `rx`/`ry` is the pointer position inside the terminal
 * area (0..1); `cellIndex` is the pane under the pointer in split view, if any.
 */
export function resolveSplitDropZone(
  layout: SplitLayout,
  activeId: string | null,
  sessionId: string,
  rx: number,
  ry: number,
  cellIndex: number | null,
): SplitDropZone | null {
  if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;
  if (isSplitShown(layout, activeId)) {
    const ownIndex = layout.panes.indexOf(sessionId);
    if (ownIndex < 0 && layout.panes.length < MAX_SPLIT_PANES) return { kind: "add" };
    if (cellIndex === null || cellIndex === ownIndex) return null;
    return { kind: "cell", index: cellIndex };
  }
  if (!activeId || activeId === sessionId) return null;
  const dx = rx - 0.5;
  const dy = ry - 0.5;
  if (dx < 0 && dy < 0) return null;
  return dx >= dy ? { kind: "right" } : { kind: "bottom" };
}

/** Applies a drop resolved by `resolveSplitDropZone`. */
export function applySplitDrop(
  layout: SplitLayout,
  sessionId: string,
  activeId: string | null,
  zone: SplitDropZone,
): SplitChange | null {
  switch (zone.kind) {
    case "right":
    case "bottom": {
      if (!activeId || activeId === sessionId) return null;
      return {
        layout: {
          ...layout,
          enabled: true,
          panes: [activeId, sessionId],
          orientation: zone.kind === "right" ? "columns" : "rows",
        },
        focusId: sessionId,
      };
    }
    case "add": {
      if (layout.panes.includes(sessionId) || layout.panes.length >= MAX_SPLIT_PANES) return null;
      return {
        layout: { ...layout, enabled: true, panes: [...layout.panes, sessionId] },
        focusId: sessionId,
      };
    }
    case "cell": {
      const { index } = zone;
      if (index < 0 || index >= layout.panes.length) return null;
      const ownIndex = layout.panes.indexOf(sessionId);
      if (ownIndex === index) return null;
      const panes = [...layout.panes];
      if (ownIndex >= 0) {
        panes[ownIndex] = panes[index];
      }
      panes[index] = sessionId;
      if (sameIds(panes, layout.panes)) return null;
      return { layout: { ...layout, enabled: true, panes }, focusId: sessionId };
    }
  }
}

/** CSS grid placement of one pane (1-based lines, as `grid-row` / `grid-column` values). */
export interface SplitPaneArea {
  row: string;
  column: string;
}

export interface SplitGrid {
  columns: 1 | 2;
  rows: 1 | 2;
  areas: SplitPaneArea[];
}

/** Grid for `count` panes: 1, 2 side by side or stacked, or 2x2 (three panes: wide bottom). */
export function getSplitGrid(count: number, orientation: SplitOrientation): SplitGrid {
  if (count <= 1) {
    return { columns: 1, rows: 1, areas: [{ row: "1", column: "1" }] };
  }
  if (count === 2) {
    return orientation === "rows"
      ? {
          columns: 1,
          rows: 2,
          areas: [
            { row: "1", column: "1" },
            { row: "2", column: "1" },
          ],
        }
      : {
          columns: 2,
          rows: 1,
          areas: [
            { row: "1", column: "1" },
            { row: "1", column: "2" },
          ],
        };
  }
  const areas: SplitPaneArea[] = [
    { row: "1", column: "1" },
    { row: "1", column: "2" },
    count === 3 ? { row: "2", column: "1 / span 2" } : { row: "2", column: "1" },
  ];
  if (count >= 4) areas.push({ row: "2", column: "2" });
  return { columns: 2, rows: 2, areas };
}
