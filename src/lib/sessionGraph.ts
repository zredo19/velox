import type {
  LeaderSource,
  SessionGraphLink,
  SessionGraphNode,
  SessionGraphSnapshot,
  SessionRecord,
} from "../types/ipc";

export const NODE_WIDTH = 248;
export const NODE_HEIGHT = 96;
export const H_GAP = 48;
export const V_GAP = 92;
export const TREE_GAP = 84;
export const STANDALONE_ROW_GAP = 104;
export const STANDALONE_MAX_PER_ROW = 4;

export const SAVED_POSITIONS_STORAGE_KEY = "velox.sessionGraph.positions";

export type GraphNodeRole = "leader" | "subleader" | "vassal" | "standalone";
export type GraphEdgeKind = "hierarchy" | "traffic";

export interface NodePosition {
  x: number;
  y: number;
}

export interface DirectionalTraffic {
  delivered: number;
  failed: number;
  firstAt: string | null;
  lastAt: string | null;
  lastPreview: string;
}

export interface GraphNodeModel {
  id: string;
  session: SessionRecord;
  leaderId: string | null;
  leaderSource: LeaderSource | null;
  independent: boolean;
  vassalIds: string[];
  /** True for any session with at least one vassal (root leader or sub-leader). */
  isLeader: boolean;
  role: GraphNodeRole;
  depth: number;
  /** True when the session has no leader, no vassals, and no message traffic. */
  standalone: boolean;
  sentDelivered: number;
  sentFailed: number;
  receivedDelivered: number;
  receivedFailed: number;
  position: NodePosition;
}

export interface GraphEdgeModel {
  id: string;
  source: string;
  target: string;
  kind: GraphEdgeKind;
  leaderSource: LeaderSource | null;
  /** Aggregated traffic from `source` to `target`. */
  forward: DirectionalTraffic;
  /** Aggregated traffic from `target` to `source`. */
  reverse: DirectionalTraffic;
  totalDelivered: number;
  totalFailed: number;
  totalMessages: number;
  lastAt: string | null;
  lastPreview: string;
  lastDirection: "forward" | "reverse" | null;
  strokeWidth: number;
}

export interface GraphModel {
  nodes: GraphNodeModel[];
  edges: GraphEdgeModel[];
  /** True when there is at least one leader-vassal relation or any traffic edge. */
  hasTeamStructure: boolean;
  leaderCount: number;
  standaloneCount: number;
  totalMessages: number;
}

export interface BuildSessionGraphOptions {
  /** When false, nodes with no hierarchy and no traffic are omitted. Defaults to true. */
  showStandalone?: boolean;
}

function emptyTraffic(): DirectionalTraffic {
  return {
    delivered: 0,
    failed: 0,
    firstAt: null,
    lastAt: null,
    lastPreview: "",
  };
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Log-scaled stroke width based on total messages exchanged across a pair. */
export function computeEdgeStrokeWidth(totalMessages: number, kind: GraphEdgeKind): number {
  const safeCount = Math.max(0, Number.isFinite(totalMessages) ? totalMessages : 0);
  const raw =
    kind === "hierarchy"
      ? 2.0 + Math.log2(1 + safeCount) * 0.65
      : 1.35 + Math.log2(1 + safeCount) * 0.55;
  const clamped = kind === "hierarchy" ? clamp(raw, 2.0, 5.2) : clamp(raw, 1.35, 4.2);
  return Math.round(clamped * 100) / 100;
}

function mergeTraffic(target: DirectionalTraffic, link: SessionGraphLink): void {
  target.delivered += Math.max(0, link.delivered);
  target.failed += Math.max(0, link.failed);
  if (link.firstAt && (!target.firstAt || link.firstAt < target.firstAt)) {
    target.firstAt = link.firstAt;
  }
  if (link.lastAt && (!target.lastAt || link.lastAt >= target.lastAt)) {
    target.lastAt = link.lastAt;
    target.lastPreview = link.lastPreview;
  }
}

function wouldFormCycle(
  parents: ReadonlyMap<string, string>,
  sessionId: string,
  candidateLeaderId: string,
): boolean {
  let cursor: string | undefined = candidateLeaderId;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    if (cursor === sessionId) return true;
    visited.add(cursor);
    cursor = parents.get(cursor);
  }
  return false;
}

function computeDepth(id: string, parents: ReadonlyMap<string, string>): number {
  let depth = 0;
  let cursor = parents.get(id);
  const seen = new Set<string>([id]);
  while (cursor && !seen.has(cursor)) {
    depth += 1;
    seen.add(cursor);
    cursor = parents.get(cursor);
  }
  return depth;
}

function layoutNodes(
  nodes: readonly Omit<GraphNodeModel, "position">[],
  childrenByParent: ReadonlyMap<string, string[]>,
): Map<string, NodePosition> {
  const positions = new Map<string, NodePosition>();
  if (nodes.length === 0) return positions;

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const visibleIds = new Set(nodes.map((n) => n.id));

  // Filter children lists to only visible nodes.
  const visibleChildren = new Map<string, string[]>();
  for (const n of nodes) {
    const kids = (childrenByParent.get(n.id) ?? []).filter((cid) => visibleIds.has(cid));
    visibleChildren.set(n.id, kids);
  }

  // Tree roots: top-level nodes that lead at least one visible vassal.
  const treeRoots = nodes.filter(
    (n) => (n.leaderId === null || !visibleIds.has(n.leaderId)) && (visibleChildren.get(n.id)?.length ?? 0) > 0,
  );
  // Top-level unaffiliated nodes (no leader, no vassals): placed cleanly on a row below trees.
  const looseRoots = nodes.filter(
    (n) => (n.leaderId === null || !visibleIds.has(n.leaderId)) && (visibleChildren.get(n.id)?.length ?? 0) === 0,
  );

  const subtreeWidths = new Map<string, number>();
  function measureSubtree(id: string): number {
    const cached = subtreeWidths.get(id);
    if (cached !== undefined) return cached;
    const kids = visibleChildren.get(id) ?? [];
    if (kids.length === 0) {
      subtreeWidths.set(id, NODE_WIDTH);
      return NODE_WIDTH;
    }
    const childrenSpan =
      kids.reduce((sum, cid) => sum + measureSubtree(cid), 0) + (kids.length - 1) * H_GAP;
    const width = Math.max(NODE_WIDTH, childrenSpan);
    subtreeWidths.set(id, width);
    return width;
  }

  for (const root of treeRoots) {
    measureSubtree(root.id);
  }

  let maxTreeBottom = 0;

  function placeSubtree(id: string, leftX: number, depth: number): void {
    const width = subtreeWidths.get(id) ?? NODE_WIDTH;
    const x = Math.round(leftX + (width - NODE_WIDTH) / 2);
    const y = Math.round(depth * (NODE_HEIGHT + V_GAP));
    positions.set(id, { x, y });
    if (y + NODE_HEIGHT > maxTreeBottom) {
      maxTreeBottom = y + NODE_HEIGHT;
    }

    const kids = visibleChildren.get(id) ?? [];
    if (kids.length === 0) return;
    const childrenSpan =
      kids.reduce((sum, cid) => sum + (subtreeWidths.get(cid) ?? NODE_WIDTH), 0) +
      (kids.length - 1) * H_GAP;
    let cursorX = leftX + (width - childrenSpan) / 2;
    for (const cid of kids) {
      const childW = subtreeWidths.get(cid) ?? NODE_WIDTH;
      placeSubtree(cid, cursorX, depth + 1);
      cursorX += childW + H_GAP;
    }
  }

  const totalTreesWidth =
    treeRoots.length > 0
      ? treeRoots.reduce((sum, r) => sum + (subtreeWidths.get(r.id) ?? NODE_WIDTH), 0) +
        (treeRoots.length - 1) * TREE_GAP
      : 0;

  let treeCursorX = -totalTreesWidth / 2;
  for (const root of treeRoots) {
    const w = subtreeWidths.get(root.id) ?? NODE_WIDTH;
    placeSubtree(root.id, treeCursorX, 0);
    treeCursorX += w + TREE_GAP;
  }

  // Place unaffiliated nodes in centered wrapped rows below the trees (or starting at y = 0).
  if (looseRoots.length > 0) {
    const startY = treeRoots.length > 0 ? maxTreeBottom + STANDALONE_ROW_GAP : 0;
    const perRow = Math.max(1, STANDALONE_MAX_PER_ROW);
    for (let rowStart = 0; rowStart < looseRoots.length; rowStart += perRow) {
      const rowNodes = looseRoots.slice(rowStart, rowStart + perRow);
      const rowIndex = Math.floor(rowStart / perRow);
      const rowWidth = rowNodes.length * NODE_WIDTH + (rowNodes.length - 1) * H_GAP;
      const rowLeft = -rowWidth / 2;
      const y = Math.round(startY + rowIndex * (NODE_HEIGHT + V_GAP * 0.7));
      for (let col = 0; col < rowNodes.length; col++) {
        const x = Math.round(rowLeft + col * (NODE_WIDTH + H_GAP));
        positions.set(rowNodes[col].id, { x, y });
      }
    }
  }

  // Defensive fallback: guarantee every visible node gets a position.
  let fallbackIndex = 0;
  for (const n of nodes) {
    if (!positions.has(n.id) && nodeById.has(n.id)) {
      positions.set(n.id, {
        x: fallbackIndex * (NODE_WIDTH + H_GAP),
        y: maxTreeBottom + STANDALONE_ROW_GAP,
      });
      fallbackIndex += 1;
    }
  }

  return positions;
}

/**
 * Joins live Velox sessions with the backend session-graph snapshot into a deterministic,
 * non-overlapping graph model (nodes, roles, depths, positions, and aggregated pair edges).
 */
export function buildSessionGraph(
  sessions: readonly SessionRecord[],
  snapshot: SessionGraphSnapshot | null,
  options: BuildSessionGraphOptions = {},
): GraphModel {
  const showStandalone = options.showStandalone ?? true;
  const sessionById = new Map<string, SessionRecord>();
  const sessionOrder = new Map<string, number>();
  sessions.forEach((s, idx) => {
    sessionById.set(s.id, s);
    sessionOrder.set(s.id, idx);
  });

  // Map snapshot nodes that correspond to existing sessions.
  const snapNodeById = new Map<string, SessionGraphNode>();
  if (snapshot) {
    for (const node of snapshot.nodes) {
      if (sessionById.has(node.sessionId)) {
        snapNodeById.set(node.sessionId, node);
      }
    }
  }

  // Build sanitized parent map (explicit first, then inferred; breaks invalid refs or cycles).
  const parents = new Map<string, string>();
  const leaderSourceById = new Map<string, LeaderSource>();
  const independentById = new Map<string, boolean>();

  for (const session of sessions) {
    const sn = snapNodeById.get(session.id);
    independentById.set(session.id, Boolean(sn?.independent));
  }

  // Pass 1: explicit leaders first so they always take precedence if malformed data has a cycle.
  for (const session of sessions) {
    const sn = snapNodeById.get(session.id);
    if (!sn || !sn.leaderId || sn.leaderSource !== "explicit") continue;
    if (sn.leaderId === session.id || !sessionById.has(sn.leaderId)) continue;
    if (wouldFormCycle(parents, session.id, sn.leaderId)) continue;
    parents.set(session.id, sn.leaderId);
    leaderSourceById.set(session.id, "explicit");
  }

  // Pass 2: inferred (or unspecified source) leaders.
  for (const session of sessions) {
    if (parents.has(session.id)) continue;
    const sn = snapNodeById.get(session.id);
    if (!sn || !sn.leaderId || sn.leaderSource === "explicit") continue;
    if (sn.leaderId === session.id || !sessionById.has(sn.leaderId)) continue;
    if (wouldFormCycle(parents, session.id, sn.leaderId)) continue;
    parents.set(session.id, sn.leaderId);
    leaderSourceById.set(session.id, sn.leaderSource ?? "inferred");
  }

  // Build children list in deterministic session order.
  const childrenByParent = new Map<string, string[]>();
  for (const session of sessions) {
    const leaderId = parents.get(session.id);
    if (!leaderId) continue;
    const list = childrenByParent.get(leaderId);
    if (list) list.push(session.id);
    else childrenByParent.set(leaderId, [session.id]);
  }

  // Aggregate directed links (only between existing sessions, ignoring self-links).
  const directedTraffic = new Map<string, DirectionalTraffic>();
  const unorderedPairs = new Map<string, [string, string]>();
  const hasTrafficSet = new Set<string>();
  const nodeTrafficCounts = new Map<
    string,
    { sentDelivered: number; sentFailed: number; receivedDelivered: number; receivedFailed: number }
  >();

  const ensureCounts = (id: string) => {
    let entry = nodeTrafficCounts.get(id);
    if (!entry) {
      entry = { sentDelivered: 0, sentFailed: 0, receivedDelivered: 0, receivedFailed: 0 };
      nodeTrafficCounts.set(id, entry);
    }
    return entry;
  };

  if (snapshot) {
    for (const link of snapshot.links) {
      if (
        link.fromSessionId === link.toSessionId ||
        !sessionById.has(link.fromSessionId) ||
        !sessionById.has(link.toSessionId)
      ) {
        continue;
      }
      const total = Math.max(0, link.delivered) + Math.max(0, link.failed);
      if (total === 0) continue;

      const dirKey = `${link.fromSessionId}\0${link.toSessionId}`;
      let entry = directedTraffic.get(dirKey);
      if (!entry) {
        entry = emptyTraffic();
        directedTraffic.set(dirKey, entry);
      }
      mergeTraffic(entry, link);

      const pKey = pairKey(link.fromSessionId, link.toSessionId);
      if (!unorderedPairs.has(pKey)) {
        unorderedPairs.set(pKey, [link.fromSessionId, link.toSessionId]);
      }
      hasTrafficSet.add(link.fromSessionId);
      hasTrafficSet.add(link.toSessionId);

      const fromCounts = ensureCounts(link.fromSessionId);
      fromCounts.sentDelivered += Math.max(0, link.delivered);
      fromCounts.sentFailed += Math.max(0, link.failed);

      const toCounts = ensureCounts(link.toSessionId);
      toCounts.receivedDelivered += Math.max(0, link.delivered);
      toCounts.receivedFailed += Math.max(0, link.failed);
    }
  }

  const getDirTraffic = (from: string, to: string): DirectionalTraffic =>
    directedTraffic.get(`${from}\0${to}`) ?? emptyTraffic();

  const buildEdge = (
    source: string,
    target: string,
    kind: GraphEdgeKind,
    leaderSource: LeaderSource | null,
  ): GraphEdgeModel => {
    const forward = getDirTraffic(source, target);
    const reverse = getDirTraffic(target, source);
    const totalDelivered = forward.delivered + reverse.delivered;
    const totalFailed = forward.failed + reverse.failed;
    const totalMessages = totalDelivered + totalFailed;

    let lastAt: string | null = null;
    let lastPreview = "";
    let lastDirection: "forward" | "reverse" | null = null;

    if (forward.lastAt && (!reverse.lastAt || forward.lastAt >= reverse.lastAt)) {
      lastAt = forward.lastAt;
      lastPreview = forward.lastPreview;
      lastDirection = "forward";
    } else if (reverse.lastAt) {
      lastAt = reverse.lastAt;
      lastPreview = reverse.lastPreview;
      lastDirection = "reverse";
    }

    return {
      id: `${kind}:${source}->${target}`,
      source,
      target,
      kind,
      leaderSource,
      forward,
      reverse,
      totalDelivered,
      totalFailed,
      totalMessages,
      lastAt,
      lastPreview,
      lastDirection,
      strokeWidth: computeEdgeStrokeWidth(totalMessages, kind),
    };
  };

  // Build hierarchy edges first, then non-hierarchical traffic edges.
  const consumedPairs = new Set<string>();
  const edges: GraphEdgeModel[] = [];

  for (const session of sessions) {
    const leaderId = parents.get(session.id);
    if (!leaderId) continue;
    const pKey = pairKey(leaderId, session.id);
    consumedPairs.add(pKey);
    edges.push(buildEdge(leaderId, session.id, "hierarchy", leaderSourceById.get(session.id) ?? "inferred"));
  }

  for (const [pKey, [a, b]] of unorderedPairs) {
    if (consumedPairs.has(pKey)) continue;
    const ab = getDirTraffic(a, b);
    const ba = getDirTraffic(b, a);
    // Orient traffic edge deterministically: earliest initiator first, then higher sent count, then session order.
    let source = a;
    let target = b;
    if (ab.firstAt && ba.firstAt) {
      if (ba.firstAt < ab.firstAt) {
        source = b;
        target = a;
      } else if (ba.firstAt === ab.firstAt) {
        const abTotal = ab.delivered + ab.failed;
        const baTotal = ba.delivered + ba.failed;
        if (baTotal > abTotal || (baTotal === abTotal && (sessionOrder.get(b) ?? 0) < (sessionOrder.get(a) ?? 0))) {
          source = b;
          target = a;
        }
      }
    } else if (!ab.firstAt && ba.firstAt) {
      source = b;
      target = a;
    }
    edges.push(buildEdge(source, target, "traffic", null));
  }

  // Assemble node models (pre-layout).
  const allNodes: Omit<GraphNodeModel, "position">[] = sessions.map((session) => {
    const leaderId = parents.get(session.id) ?? null;
    const leaderSource = leaderId ? (leaderSourceById.get(session.id) ?? null) : null;
    const independent = Boolean(independentById.get(session.id));
    const vassalIds = childrenByParent.get(session.id) ?? [];
    const isLeader = vassalIds.length > 0;
    const hasTraffic = hasTrafficSet.has(session.id);
    const standalone = leaderId === null && vassalIds.length === 0 && !hasTraffic;
    const role: GraphNodeRole =
      isLeader && leaderId !== null
        ? "subleader"
        : isLeader
          ? "leader"
          : leaderId !== null
            ? "vassal"
            : "standalone";
    const counts = nodeTrafficCounts.get(session.id);

    return {
      id: session.id,
      session,
      leaderId,
      leaderSource,
      independent,
      vassalIds,
      isLeader,
      role,
      depth: computeDepth(session.id, parents),
      standalone,
      sentDelivered: counts?.sentDelivered ?? 0,
      sentFailed: counts?.sentFailed ?? 0,
      receivedDelivered: counts?.receivedDelivered ?? 0,
      receivedFailed: counts?.receivedFailed ?? 0,
    };
  });

  const leaderCount = allNodes.filter((n) => n.isLeader).length;
  const standaloneCount = allNodes.filter((n) => n.standalone).length;
  const totalMessages = edges.reduce((sum, e) => sum + e.totalMessages, 0);
  const hasTeamStructure = leaderCount > 0 || edges.length > 0;

  const visibleNodes = showStandalone ? allNodes : allNodes.filter((n) => !n.standalone);
  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  const visibleEdges = edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target));

  const positions = layoutNodes(visibleNodes, childrenByParent);
  const positionedNodes: GraphNodeModel[] = visibleNodes.map((node) => ({
    ...node,
    position: positions.get(node.id) ?? { x: 0, y: 0 },
  }));

  return {
    nodes: positionedNodes,
    edges: visibleEdges,
    hasTeamStructure,
    leaderCount,
    standaloneCount,
    totalMessages,
  };
}

/**
 * Matches a live directed message (`fromSessionId -> toSessionId`) to its visual edge,
 * returning whether the pulse travels forward (`source -> target`) or reverse (`target -> source`).
 */
export function matchEdgeForMessage(
  edges: readonly Pick<GraphEdgeModel, "id" | "source" | "target">[],
  fromSessionId: string,
  toSessionId: string,
): { edgeId: string; direction: "forward" | "reverse" } | null {
  for (const edge of edges) {
    if (edge.source === fromSessionId && edge.target === toSessionId) {
      return { edgeId: edge.id, direction: "forward" };
    }
    if (edge.source === toSessionId && edge.target === fromSessionId) {
      return { edgeId: edge.id, direction: "reverse" };
    }
  }
  return null;
}

export interface PositionedBox {
  id: string;
  position: NodePosition;
  width?: number;
  height?: number;
}

/**
 * Detects whether a dragged node is dropped over another node (to assign the target as its leader).
 * Requires at least 18% overlap of the dragged card area (or center inside target) and picks
 * the target with the largest overlap area.
 */
export function findDropTargetSession(
  draggedId: string,
  draggedPos: NodePosition,
  nodes: readonly PositionedBox[],
  draggedSize: { width: number; height: number } = { width: NODE_WIDTH, height: NODE_HEIGHT },
): string | null {
  const ax1 = draggedPos.x;
  const ay1 = draggedPos.y;
  const ax2 = ax1 + draggedSize.width;
  const ay2 = ay1 + draggedSize.height;
  const acx = ax1 + draggedSize.width / 2;
  const acy = ay1 + draggedSize.height / 2;
  const draggedArea = Math.max(1, draggedSize.width * draggedSize.height);

  let bestId: string | null = null;
  let bestArea = 0;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (const candidate of nodes) {
    if (candidate.id === draggedId) continue;
    const w = candidate.width ?? NODE_WIDTH;
    const h = candidate.height ?? NODE_HEIGHT;
    const bx1 = candidate.position.x;
    const by1 = candidate.position.y;
    const bx2 = bx1 + w;
    const by2 = by1 + h;

    const overlapW = Math.min(ax2, bx2) - Math.max(ax1, bx1);
    const overlapH = Math.min(ay2, by2) - Math.max(ay1, by1);
    if (overlapW <= 0 || overlapH <= 0) continue;

    const overlapArea = overlapW * overlapH;
    const centerInside = acx >= bx1 && acx <= bx2 && acy >= by1 && acy <= by2;
    if (!centerInside && overlapArea / draggedArea < 0.18) continue;

    const bcx = bx1 + w / 2;
    const bcy = by1 + h / 2;
    const distSq = (acx - bcx) ** 2 + (acy - bcy) ** 2;

    if (overlapArea > bestArea || (overlapArea === bestArea && distSq < bestDistSq)) {
      bestArea = overlapArea;
      bestDistSq = distSq;
      bestId = candidate.id;
    }
  }

  return bestId;
}

/** Parses saved node positions from localStorage safely, ignoring malformed entries. */
export function parseSavedPositions(raw: string | null): Record<string, NodePosition> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, NodePosition> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        value &&
        typeof value === "object" &&
        "x" in value &&
        "y" in value &&
        typeof (value as { x: unknown }).x === "number" &&
        typeof (value as { y: unknown }).y === "number" &&
        Number.isFinite((value as { x: number }).x) &&
        Number.isFinite((value as { y: number }).y)
      ) {
        out[id] = {
          x: Math.round((value as { x: number }).x),
          y: Math.round((value as { y: number }).y),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeSavedPositions(positions: Record<string, NodePosition>): string {
  return JSON.stringify(positions);
}

/** Removes saved positions for sessions that no longer exist. */
export function pruneSavedPositions(
  positions: Record<string, NodePosition>,
  validSessionIds: ReadonlySet<string>,
): Record<string, NodePosition> {
  const out: Record<string, NodePosition> = {};
  let changed = false;
  for (const [id, pos] of Object.entries(positions)) {
    if (validSessionIds.has(id)) {
      out[id] = pos;
    } else {
      changed = true;
    }
  }
  return changed ? out : positions;
}

export interface RelativeTimeParts {
  unit: "now" | "seconds" | "minutes" | "hours" | "days";
  value: number;
}

/** Converts an RFC 3339 timestamp into a relative time bucket for localized display. */
export function getRelativeTimeParts(iso: string, nowMs = Date.now()): RelativeTimeParts {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return { unit: "now", value: 0 };
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 10) return { unit: "now", value: 0 };
  if (diffSec < 60) return { unit: "seconds", value: diffSec };
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return { unit: "minutes", value: diffMin };
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return { unit: "hours", value: diffHr };
  return { unit: "days", value: Math.floor(diffHr / 24) };
}
