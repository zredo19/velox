import type {
  LeaderSource,
  SessionGraphSnapshot,
  SessionRecord,
  WorkspaceConfig,
} from "../types/ipc.ts";
import { groupSessionsByWorkspace } from "./workspaces.ts";

export interface LeaderLink {
  leaderId: string;
  source: LeaderSource;
}

export interface SessionHierarchy {
  /** Effective leader for every session that reports to another session. */
  leaderOf: ReadonlyMap<string, LeaderLink>;
  /** Direct vassals of each leader, in sidebar/session order. */
  vassalsOf: ReadonlyMap<string, readonly string[]>;
  /** Sessions explicitly pinned as independent ("no leader", inference off). */
  independent: ReadonlySet<string>;
}

export const EMPTY_HIERARCHY: SessionHierarchy = {
  leaderOf: new Map(),
  vassalsOf: new Map(),
  independent: new Set(),
};

/**
 * Builds a clean, cycle-free hierarchy view from a backend `SessionGraphSnapshot`
 * aligned to the current sidebar `sessionIds` order.
 */
export function buildHierarchy(
  snapshot: SessionGraphSnapshot | null,
  sessionIds: readonly string[],
): SessionHierarchy {
  if (!snapshot || snapshot.nodes.length === 0 || sessionIds.length === 0) {
    return EMPTY_HIERARCHY;
  }

  const validIds = new Set(sessionIds);
  const leaderOf = new Map<string, LeaderLink>();
  const independent = new Set<string>();

  for (const node of snapshot.nodes) {
    if (!validIds.has(node.sessionId)) continue;
    if (node.independent) {
      independent.add(node.sessionId);
    }
    const leaderId = node.leaderId;
    if (!leaderId || leaderId === node.sessionId || !validIds.has(leaderId)) {
      continue;
    }
    if (wouldIntroduceCycle(leaderOf, node.sessionId, leaderId)) {
      continue;
    }
    leaderOf.set(node.sessionId, {
      leaderId,
      source: node.leaderSource ?? "inferred",
    });
  }

  const vassalsMutable = new Map<string, string[]>();
  for (const sid of sessionIds) {
    const link = leaderOf.get(sid);
    if (!link) continue;
    const list = vassalsMutable.get(link.leaderId);
    if (list) list.push(sid);
    else vassalsMutable.set(link.leaderId, [sid]);
  }

  return {
    leaderOf,
    vassalsOf: vassalsMutable,
    independent,
  };
}

function wouldIntroduceCycle(
  leaderOf: ReadonlyMap<string, LeaderLink>,
  sessionId: string,
  candidateLeaderId: string,
): boolean {
  let cur: string | undefined = candidateLeaderId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    if (cur === sessionId) return true;
    seen.add(cur);
    cur = leaderOf.get(cur)?.leaderId;
  }
  return false;
}

/**
 * Structural equality check so high-frequency graph updates (such as message counts)
 * never re-render the sidebar when the hierarchy itself did not change.
 */
export function hierarchiesEqual(a: SessionHierarchy, b: SessionHierarchy): boolean {
  if (a === b) return true;
  if (a.leaderOf.size !== b.leaderOf.size) return false;
  if (a.independent.size !== b.independent.size) return false;
  if (a.vassalsOf.size !== b.vassalsOf.size) return false;

  for (const id of a.independent) {
    if (!b.independent.has(id)) return false;
  }

  for (const [sid, linkA] of a.leaderOf) {
    const linkB = b.leaderOf.get(sid);
    if (!linkB || linkB.leaderId !== linkA.leaderId || linkB.source !== linkA.source) {
      return false;
    }
  }

  for (const [lid, listA] of a.vassalsOf) {
    const listB = b.vassalsOf.get(lid);
    if (!listB || listB.length !== listA.length) return false;
    for (let i = 0; i < listA.length; i += 1) {
      if (listA[i] !== listB[i]) return false;
    }
  }

  return true;
}

/**
 * Returns true if `potentialAncestorId` is a direct or transitive leader of `sessionId`.
 */
export function isAncestor(
  h: SessionHierarchy,
  potentialAncestorId: string,
  sessionId: string,
): boolean {
  if (potentialAncestorId === sessionId) return false;
  let cur = h.leaderOf.get(sessionId)?.leaderId;
  const seen = new Set<string>([sessionId]);
  while (cur && !seen.has(cur)) {
    if (cur === potentialAncestorId) return true;
    seen.add(cur);
    cur = h.leaderOf.get(cur)?.leaderId;
  }
  return false;
}

export type DisabledVassalReason = "self" | "direct-leader" | "ancestor";

/**
 * Explains why `candidateId` cannot be assigned as a vassal of `leaderId`, or null when valid.
 */
export function getDisabledVassalReason(
  h: SessionHierarchy,
  leaderId: string,
  candidateId: string,
): DisabledVassalReason | null {
  if (candidateId === leaderId) return "self";
  if (h.leaderOf.get(leaderId)?.leaderId === candidateId) return "direct-leader";
  if (isAncestor(h, candidateId, leaderId)) return "ancestor";
  return null;
}

/**
 * Returns all session IDs that cannot be selected as vassals of `leaderId` (itself and ancestors).
 */
export function getDisabledVassalIds(
  h: SessionHierarchy,
  leaderId: string,
): Set<string> {
  const disabled = new Set<string>([leaderId]);
  let cur = h.leaderOf.get(leaderId)?.leaderId;
  while (cur && !disabled.has(cur)) {
    disabled.add(cur);
    cur = h.leaderOf.get(cur)?.leaderId;
  }
  return disabled;
}

export type VassalChangeAction =
  | { kind: "set"; sessionId: string; leaderId: string }
  | { kind: "reset-then-pin-if-still-vassal"; sessionId: string; previousLeaderId: string }
  | { kind: "pin-none"; sessionId: string };

/**
 * Plans the minimal backend mutations to make `leaderId`'s direct vassals match `desiredIds`.
 *
 * Removal follows the team contract:
 * - explicit vassal -> resetSessionLeader first; if traffic inference keeps it under the same
 *   leader, follow up with setSessionLeader(id, null).
 * - inferred vassal -> setSessionLeader(id, null) directly so removal always takes effect.
 */
export function planVassalChanges(
  h: SessionHierarchy,
  leaderId: string,
  desiredIds: Iterable<string>,
): VassalChangeAction[] {
  const disabled = getDisabledVassalIds(h, leaderId);
  const desired = new Set<string>();
  for (const id of desiredIds) {
    if (!disabled.has(id)) desired.add(id);
  }

  const currentList = h.vassalsOf.get(leaderId) ?? [];
  const current = new Set(currentList);
  const actions: VassalChangeAction[] = [];

  for (const id of desired) {
    if (!current.has(id)) {
      actions.push({ kind: "set", sessionId: id, leaderId });
    }
  }

  for (const id of currentList) {
    if (desired.has(id)) continue;
    const link = h.leaderOf.get(id);
    if (link?.source === "explicit") {
      actions.push({
        kind: "reset-then-pin-if-still-vassal",
        sessionId: id,
        previousLeaderId: leaderId,
      });
    } else {
      actions.push({ kind: "pin-none", sessionId: id });
    }
  }

  return actions;
}

/**
 * Plans the backend mutation to stop `sessionId` from reporting to its current leader.
 */
export function planStopReporting(
  h: SessionHierarchy,
  sessionId: string,
): VassalChangeAction | null {
  const link = h.leaderOf.get(sessionId);
  if (!link) return null;
  if (link.source === "explicit") {
    return {
      kind: "reset-then-pin-if-still-vassal",
      sessionId,
      previousLeaderId: link.leaderId,
    };
  }
  return { kind: "pin-none", sessionId };
}

export interface NestedGroupRow<T> {
  item: T;
  /** Visual nesting depth (0 = top level in this group, 1+ = nested vassal). */
  depth: number;
  /** Real tree depth before visual clamping (used by drag block calculations). */
  treeDepth: number;
  /** Immediate in-group parent session ID, or null when top-level in this group. */
  inGroupParentId: string | null;
  /** For columns 0..depth-2: true when that ancestor has more siblings below. */
  ancestorLines: boolean[];
  /** True when this row is the last child of its in-group parent. */
  isLastChild: boolean;
  /** Effective leader ID across all sessions (in-group or cross-group). */
  leaderId: string | null;
  leaderSource: LeaderSource | null;
  /** True when the session has a leader that lives in a different sidebar group. */
  crossGroupLeader: boolean;
  /** Total direct vassals across all sessions. */
  vassalCount: number;
  /** Direct vassals nested inside this same group. */
  inGroupVassalCount: number;
}

const MAX_VISUAL_DEPTH = 4;

/**
 * Orders a single sidebar group's items into a nested leader -> vassal tree while preserving
 * each sibling set's saved order. Only nests when both leader and vassal belong to `items`;
 * cross-group vassals stay at depth 0 with `crossGroupLeader: true`.
 * Resilient to cycles or malformed hierarchy maps.
 */
export function buildNestedGroupRows<T extends { id: string }>(
  items: readonly T[],
  hierarchy: SessionHierarchy,
): NestedGroupRow<T>[] {
  if (items.length === 0) return [];

  const inGroup = new Set(items.map((it) => it.id));
  const childrenByParent = new Map<string, T[]>();
  const roots: T[] = [];

  for (const item of items) {
    const link = hierarchy.leaderOf.get(item.id);
    if (link && link.leaderId !== item.id && inGroup.has(link.leaderId)) {
      const list = childrenByParent.get(link.leaderId);
      if (list) list.push(item);
      else childrenByParent.set(link.leaderId, [item]);
    } else {
      roots.push(item);
    }
  }

  const out: NestedGroupRow<T>[] = [];
  const visited = new Set<string>();

  const visit = (
    item: T,
    treeDepth: number,
    inGroupParentId: string | null,
    ancestorLines: boolean[],
    isLastChild: boolean,
  ) => {
    if (visited.has(item.id)) return;
    visited.add(item.id);

    const link = hierarchy.leaderOf.get(item.id) ?? null;
    const rawKids = childrenByParent.get(item.id) ?? [];
    const kids = rawKids.filter((c) => !visited.has(c.id));
    const visualDepth = Math.min(treeDepth, MAX_VISUAL_DEPTH);
    const clampedLines =
      visualDepth <= 1 ? [] : ancestorLines.slice(0, visualDepth - 1);

    out.push({
      item,
      depth: visualDepth,
      treeDepth,
      inGroupParentId,
      ancestorLines: clampedLines,
      isLastChild,
      leaderId: link?.leaderId ?? null,
      leaderSource: link?.source ?? null,
      crossGroupLeader: Boolean(link && inGroupParentId === null),
      vassalCount: hierarchy.vassalsOf.get(item.id)?.length ?? 0,
      inGroupVassalCount: kids.length,
    });

    for (let i = 0; i < kids.length; i += 1) {
      const childIsLast = i === kids.length - 1;
      const nextLines =
        treeDepth === 0 ? [] : [...ancestorLines, !isLastChild];
      visit(kids[i], treeDepth + 1, item.id, nextLines, childIsLast);
    }
  };

  for (const root of roots) {
    visit(root, 0, null, [], true);
  }

  // Fallback for any pathological cyclic input: emit unvisited nodes at root level.
  for (const item of items) {
    if (!visited.has(item.id)) {
      visit(item, 0, null, [], true);
    }
  }

  return out;
}

/**
 * Returns the contiguous index range `[start, end)` of `dragIndex` plus all its nested
 * in-group descendants.
 */
export function getNestedBlockRange<T>(
  rows: readonly NestedGroupRow<T>[],
  dragIndex: number,
): [number, number] {
  if (dragIndex < 0 || dragIndex >= rows.length) return [0, 0];
  const baseDepth = rows[dragIndex].treeDepth;
  let end = dragIndex + 1;
  while (end < rows.length && rows[end].treeDepth > baseDepth) {
    end += 1;
  }
  return [dragIndex, end];
}

/**
 * Returns valid insertion slot indices for dragging `rows[dragIndex]` among its siblings
 * under the same in-group parent (never splitting a leader from its vassals).
 */
export function getSiblingDropSlots<T>(
  rows: readonly NestedGroupRow<T>[],
  dragIndex: number,
): number[] {
  if (dragIndex < 0 || dragIndex >= rows.length) return [];
  const parentId = rows[dragIndex].inGroupParentId;
  const slots: number[] = [];

  for (let i = 0; i < rows.length; ) {
    if (rows[i].inGroupParentId === parentId) {
      const [, blockEnd] = getNestedBlockRange(rows, i);
      if (slots.length === 0) slots.push(i);
      slots.push(blockEnd);
      i = blockEnd;
    } else {
      i += 1;
    }
  }

  return slots;
}

/**
 * Picks the nearest sibling insertion slot for a pointer Y coordinate, given row midpoints.
 */
export function resolveNestedDropSlot<T>(
  rows: readonly NestedGroupRow<T>[],
  rowMidYs: readonly number[],
  dragIndex: number,
  clientY: number,
): number {
  const slots = getSiblingDropSlots(rows, dragIndex);
  if (slots.length === 0) return dragIndex;

  let rawSlot = rows.length;
  for (let i = 0; i < rowMidYs.length; i += 1) {
    const midY = rowMidYs[i];
    if (Number.isNaN(midY)) continue;
    if (clientY < midY) {
      rawSlot = i;
      break;
    }
  }

  // Clamp to the sibling span first, then pick the closest valid sibling boundary.
  const firstSlot = slots[0];
  const lastSlot = slots[slots.length - 1];
  if (rawSlot <= firstSlot) return firstSlot;
  if (rawSlot >= lastSlot) return lastSlot;

  let best = slots[0];
  let bestDist = Math.abs(rawSlot - best);
  for (let i = 1; i < slots.length; i += 1) {
    const dist = Math.abs(rawSlot - slots[i]);
    if (dist < bestDist) {
      best = slots[i];
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Moves the nested block rooted at `dragIndex` (leader + all in-group descendants) to
 * `insertSlot`, returning the new ordered session IDs for the group, or null if no-op.
 */
export function reorderNestedGroupIds<T extends { id: string }>(
  rows: readonly NestedGroupRow<T>[],
  dragIndex: number,
  insertSlot: number,
): string[] | null {
  if (dragIndex < 0 || dragIndex >= rows.length) return null;
  const [blockStart, blockEnd] = getNestedBlockRange(rows, dragIndex);
  if (insertSlot >= blockStart && insertSlot <= blockEnd) return null;

  const ids = rows.map((r) => r.item.id);
  const block = ids.splice(blockStart, blockEnd - blockStart);
  const target = insertSlot > blockStart ? insertSlot - block.length : insertSlot;
  const clamped = Math.max(0, Math.min(ids.length, target));
  ids.splice(clamped, 0, ...block);
  return ids;
}

/**
 * Top-to-bottom visible session order matching the nested sidebar groups (for Ctrl+1..9 and Ctrl+Tab).
 */
export function getOrderedVisibleSessionsWithHierarchy(
  sessions: readonly SessionRecord[],
  workspaces: WorkspaceConfig[],
  hierarchy: SessionHierarchy,
): SessionRecord[] {
  const nest = (list: readonly SessionRecord[]) =>
    buildNestedGroupRows(list, hierarchy).map((r) => r.item);

  if (workspaces.length === 0) {
    const awake: SessionRecord[] = [];
    const sleeping: SessionRecord[] = [];
    const exited: SessionRecord[] = [];
    for (const s of sessions) {
      if (s.status === "sleeping") sleeping.push(s);
      else if (s.status === "exited") exited.push(s);
      else awake.push(s);
    }
    return [...nest(awake), ...nest(sleeping), ...nest(exited)];
  }

  const { workspaceGroups, ungrouped } = groupSessionsByWorkspace(
    [...sessions],
    workspaces,
  );
  const ordered: SessionRecord[] = [];
  for (const g of workspaceGroups) {
    ordered.push(...nest(g.awake), ...nest(g.sleeping), ...nest(g.exited));
  }
  const otherAwake: SessionRecord[] = [];
  const otherSleeping: SessionRecord[] = [];
  const otherExited: SessionRecord[] = [];
  for (const s of ungrouped) {
    if (s.status === "sleeping") otherSleeping.push(s);
    else if (s.status === "exited") otherExited.push(s);
    else otherAwake.push(s);
  }
  ordered.push(...nest(otherAwake), ...nest(otherSleeping), ...nest(otherExited));
  return ordered;
}
