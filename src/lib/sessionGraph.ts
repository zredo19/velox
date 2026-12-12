import type {
  LeaderSource,
  SessionGraphLink,
  SessionGraphNode,
  SessionGraphSnapshot,
  SessionRecord,
  WorkspaceConfig,
} from "../types/ipc";
import { findMatchingWorkspace, getFolderBasename } from "./workspaces.ts";

export const LEADER_RADIUS = 38;
export const SUBLEADER_RADIUS = 30;
export const VASSAL_RADIUS = 24;
export const TRAFFIC_NODE_RADIUS = 26;

export const PRIMARY_ORBIT_BASE = 148;
export const SUB_ORBIT_BASE = 108;
export const HALO_PADDING_X = 56;
export const HALO_PADDING_Y = 54;
export const CONSTELLATION_GAP = 72;
export const CONSTELLATION_ROW_GAP = 64;
export const MAX_ROW_WIDTH = 1320;
export const MAX_CONSTELLATIONS_PER_ROW = 3;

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
  workspaceName: string;
  workspaceColorIndex: number;
  leaderId: string | null;
  leaderSource: LeaderSource | null;
  independent: boolean;
  vassalIds: string[];
  /** True for any session with at least one vassal (root leader or sub-leader). */
  isLeader: boolean;
  role: GraphNodeRole;
  depth: number;
  /** True when the session has no leader, no vassals, and no message traffic (lives in dock). */
  standalone: boolean;
  sentDelivered: number;
  sentFailed: number;
  receivedDelivered: number;
  receivedFailed: number;
  /** Circle radius in canvas units. */
  radius: number;
  /** Center coordinates on the constellation canvas (0,0 for dock-only nodes). */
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

export interface ConstellationOrbitRing {
  centerId: string;
  cx: number;
  cy: number;
  radius: number;
  isSubOrbit: boolean;
}

export interface ConstellationHalo {
  id: string;
  rootId: string;
  workspaceName: string;
  colorIndex: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  labelX: number;
  labelY: number;
}

export interface DockWorkspaceGroup {
  workspaceName: string;
  colorIndex: number;
  nodes: GraphNodeModel[];
}

export interface GraphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface GraphModel {
  /** Nodes rendered on the constellation canvas (teams + any traffic-linked nodes). */
  nodes: GraphNodeModel[];
  /** All session nodes (canvas + dock), for inspector lookups. */
  allNodes: GraphNodeModel[];
  /** Unaffiliated sessions with no team or traffic, shown in the bottom dock. */
  dockNodes: GraphNodeModel[];
  /** Dock sessions grouped by workspace. */
  dockGroups: DockWorkspaceGroup[];
  edges: GraphEdgeModel[];
  orbits: ConstellationOrbitRing[];
  halos: ConstellationHalo[];
  bounds: GraphBounds | null;
  /** True when there is at least one team or any traffic link on the canvas. */
  hasTeams: boolean;
  /** Number of root team constellations. */
  teamCount: number;
  /** Number of leaders (root leaders + sub-leaders). */
  leaderCount: number;
  /** Number of unaffiliated sessions in the dock. */
  unaffiliatedCount: number;
  totalMessages: number;
}

export interface BuildSessionGraphOptions {
  workspaces?: readonly WorkspaceConfig[];
}

export interface WorkspaceColorPalette {
  /** Soft halo fill in dark mode. */
  darkHalo: string;
  /** Subtle halo stroke in dark mode. */
  darkBorder: string;
  /** Workspace label text in dark mode. */
  darkLabel: string;
  /** Soft halo fill in light mode. */
  lightHalo: string;
  /** Subtle halo stroke in light mode. */
  lightBorder: string;
  /** Workspace label text in light mode. */
  lightLabel: string;
}

/** Curated celestial nebula hues assigned deterministically per workspace name. */
export const WORKSPACE_PALETTES: readonly WorkspaceColorPalette[] = [
  {
    darkHalo: "rgba(96, 165, 250, 0.08)",
    darkBorder: "rgba(96, 165, 250, 0.24)",
    darkLabel: "#93C5FD",
    lightHalo: "rgba(37, 99, 235, 0.07)",
    lightBorder: "rgba(37, 99, 235, 0.24)",
    lightLabel: "#1D4ED8",
  },
  {
    darkHalo: "rgba(240, 143, 105, 0.085)",
    darkBorder: "rgba(240, 143, 105, 0.25)",
    darkLabel: "#FDBA9A",
    lightHalo: "rgba(194, 65, 12, 0.07)",
    lightBorder: "rgba(194, 65, 12, 0.22)",
    lightLabel: "#B45309",
  },
  {
    darkHalo: "rgba(52, 211, 153, 0.08)",
    darkBorder: "rgba(52, 211, 153, 0.24)",
    darkLabel: "#6EE7B7",
    lightHalo: "rgba(5, 150, 105, 0.07)",
    lightBorder: "rgba(5, 150, 105, 0.22)",
    lightLabel: "#047857",
  },
  {
    darkHalo: "rgba(192, 132, 252, 0.085)",
    darkBorder: "rgba(192, 132, 252, 0.25)",
    darkLabel: "#D8B4FE",
    lightHalo: "rgba(124, 58, 237, 0.07)",
    lightBorder: "rgba(124, 58, 237, 0.22)",
    lightLabel: "#6D28D9",
  },
  {
    darkHalo: "rgba(56, 189, 248, 0.08)",
    darkBorder: "rgba(56, 189, 248, 0.24)",
    darkLabel: "#7DD3FC",
    lightHalo: "rgba(2, 132, 199, 0.07)",
    lightBorder: "rgba(2, 132, 199, 0.22)",
    lightLabel: "#0369A1",
  },
  {
    darkHalo: "rgba(251, 191, 36, 0.08)",
    darkBorder: "rgba(251, 191, 36, 0.24)",
    darkLabel: "#FDE68A",
    lightHalo: "rgba(180, 83, 9, 0.065)",
    lightBorder: "rgba(180, 83, 9, 0.22)",
    lightLabel: "#A16207",
  },
  {
    darkHalo: "rgba(244, 114, 182, 0.08)",
    darkBorder: "rgba(244, 114, 182, 0.24)",
    darkLabel: "#F9A8D4",
    lightHalo: "rgba(190, 24, 93, 0.065)",
    lightBorder: "rgba(190, 24, 93, 0.22)",
    lightLabel: "#BE185D",
  },
  {
    darkHalo: "rgba(45, 212, 191, 0.08)",
    darkBorder: "rgba(45, 212, 191, 0.24)",
    darkLabel: "#5EEAD4",
    lightHalo: "rgba(13, 148, 136, 0.07)",
    lightBorder: "rgba(13, 148, 136, 0.22)",
    lightLabel: "#0F766E",
  },
];

/** Stable FNV-1a hash mapping a workspace name to a palette index. */
export function getWorkspaceColorIndex(workspaceName: string): number {
  const norm = workspaceName.trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % WORKSPACE_PALETTES.length;
}

export function resolveSessionWorkspaceName(
  session: Pick<SessionRecord, "cwd">,
  workspaces?: readonly WorkspaceConfig[],
): string {
  if (workspaces && workspaces.length > 0) {
    const matched = findMatchingWorkspace(session.cwd, workspaces as WorkspaceConfig[]);
    if (matched) return matched.name;
  }
  const base = getFolderBasename(session.cwd);
  return base || "Velox";
}

export function getNodeRadius(role: GraphNodeRole): number {
  switch (role) {
    case "leader":
      return LEADER_RADIUS;
    case "subleader":
      return SUBLEADER_RADIUS;
    case "vassal":
      return VASSAL_RADIUS;
    case "standalone":
      return TRAFFIC_NODE_RADIUS;
  }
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

/** Log-scaled stroke width for luminous constellation beams. */
export function computeEdgeStrokeWidth(totalMessages: number, kind: GraphEdgeKind): number {
  const safeCount = Math.max(0, Number.isFinite(totalMessages) ? totalMessages : 0);
  const raw =
    kind === "hierarchy"
      ? 1.55 + Math.log2(1 + safeCount) * 0.42
      : 1.15 + Math.log2(1 + safeCount) * 0.32;
  const clamped = kind === "hierarchy" ? clamp(raw, 1.55, 3.6) : clamp(raw, 1.15, 2.7);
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

interface PlacedConstellation {
  rootId: string;
  workspaceName: string;
  colorIndex: number;
  positions: Map<string, NodePosition>;
  orbits: ConstellationOrbitRing[];
  halo: ConstellationHalo;
  /** Local bounding box of the halo for row packing. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  nodeCount: number;
}

interface SubtreeFootprint {
  /** Radius of this node's own child orbit (0 if leaf). */
  orbitRadius: number;
  /** Angular arc span (radians) occupied by its outward fan (for sub-leaders). */
  fanSpan: number;
  /** Tangential half-width needed around the parent orbit so siblings never collide. */
  tangentialHalf: number;
}

/**
 * Places a single team constellation in local coordinates (root leader at 0,0),
 * with vassals evenly spaced on a concentric orbit and sub-leaders fanning outward.
 */
function layoutSingleConstellation(
  rootId: string,
  nodeById: ReadonlyMap<string, Omit<GraphNodeModel, "position">>,
  childrenByParent: ReadonlyMap<string, string[]>,
): PlacedConstellation {
  const root = nodeById.get(rootId)!;
  const positions = new Map<string, NodePosition>();
  const orbits: ConstellationOrbitRing[] = [];
  const footprints = new Map<string, SubtreeFootprint>();

  // Bottom-up pass: estimate tangential clearance & mini-orbit radius for sub-leaders.
  function measure(id: string, depth: number): SubtreeFootprint {
    const cached = footprints.get(id);
    if (cached) return cached;

    const node = nodeById.get(id)!;
    const kids = childrenByParent.get(id) ?? [];
    const ownHalf = node.radius + 32; // circle + title width clearance

    if (kids.length === 0) {
      const fp: SubtreeFootprint = { orbitRadius: 0, fanSpan: 0, tangentialHalf: ownHalf };
      footprints.set(id, fp);
      return fp;
    }

    const childFps = kids.map((cid) => measure(cid, depth + 1));

    if (depth === 0) {
      // Full 360° orbit around the root leader.
      const totalArcNeeded = childFps.reduce((sum, fp) => sum + fp.tangentialHalf * 2 + 24, 0);
      const minRadiusForCircumference = totalArcNeeded / (2 * Math.PI);
      const orbitRadius = Math.round(
        Math.max(
          kids.length === 1 ? 140 : PRIMARY_ORBIT_BASE,
          minRadiusForCircumference,
        ),
      );
      const fp: SubtreeFootprint = {
        orbitRadius,
        fanSpan: Math.PI * 2,
        tangentialHalf: orbitRadius + VASSAL_RADIUS + 36,
      };
      footprints.set(id, fp);
      return fp;
    }

    // Sub-leader: fan children outward along an arc centered on the parent->subleader ray.
    const fanSpan =
      kids.length === 1
        ? 0
        : Math.min(Math.PI * 0.84, Math.max(0.68, (kids.length - 1) * 0.54));
    const childArcNeed = childFps.reduce((sum, fp) => sum + fp.tangentialHalf * 2 + 16, 0);
    const orbitRadius = Math.round(
      Math.max(
        SUB_ORBIT_BASE,
        fanSpan > 0 ? childArcNeed / Math.max(0.85, fanSpan) : SUB_ORBIT_BASE,
      ),
    );
    const maxChildHalf = Math.max(...childFps.map((fp) => fp.tangentialHalf));
    const tangentialHalf = Math.max(
      ownHalf,
      kids.length === 1
        ? maxChildHalf
        : orbitRadius * Math.sin(fanSpan / 2) + maxChildHalf,
    );

    const fp: SubtreeFootprint = { orbitRadius, fanSpan, tangentialHalf };
    footprints.set(id, fp);
    return fp;
  }

  const rootFp = measure(rootId, 0);
  positions.set(rootId, { x: 0, y: 0 });

  // Place direct children around root on its primary orbital ring.
  const rootKids = childrenByParent.get(rootId) ?? [];
  if (rootKids.length > 0) {
    const r = rootFp.orbitRadius;
    orbits.push({ centerId: rootId, cx: 0, cy: 0, radius: r, isSubOrbit: false });

    const weights = rootKids.map((cid) => (footprints.get(cid)?.tangentialHalf ?? 52) * 2 + 24);
    const totalWeight = weights.reduce((a, b) => a + b, 0);

    // Choose a clean start angle so nodes don't sit directly on top of crown/title for small N.
    let startAngle = -Math.PI / 2;
    if (rootKids.length === 1) startAngle = 0;
    else if (rootKids.length === 2) startAngle = -Math.PI * 0.14;
    else if (rootKids.length === 4) startAngle = -Math.PI / 4;

    let accAngle = startAngle;
    for (let i = 0; i < rootKids.length; i++) {
      const cid = rootKids[i];
      const wedge = (weights[i] / totalWeight) * Math.PI * 2;
      const angle = rootKids.length <= 2 ? startAngle + i * Math.PI : accAngle + wedge / 2;
      const cx = Math.round(Math.cos(angle) * r);
      const cy = Math.round(Math.sin(angle) * r);
      positions.set(cid, { x: cx, y: cy });
      placeSubOrbit(cid, cx, cy, angle);
      accAngle += wedge;
    }
  }

  function placeSubOrbit(parentId: string, px: number, py: number, outwardAngle: number): void {
    const kids = childrenByParent.get(parentId) ?? [];
    if (kids.length === 0) return;

    const fp = footprints.get(parentId)!;
    const r = fp.orbitRadius;
    orbits.push({ centerId: parentId, cx: px, cy: py, radius: r, isSubOrbit: true });

    if (kids.length === 1) {
      const cid = kids[0];
      const cx = Math.round(px + Math.cos(outwardAngle) * r);
      const cy = Math.round(py + Math.sin(outwardAngle) * r);
      positions.set(cid, { x: cx, y: cy });
      placeSubOrbit(cid, cx, cy, outwardAngle);
      return;
    }

    const span = fp.fanSpan;
    const start = outwardAngle - span / 2;
    const step = span / (kids.length - 1);
    for (let i = 0; i < kids.length; i++) {
      const cid = kids[i];
      const angle = start + i * step;
      const cx = Math.round(px + Math.cos(angle) * r);
      const cy = Math.round(py + Math.sin(angle) * r);
      positions.set(cid, { x: cx, y: cy });
      placeSubOrbit(cid, cx, cy, angle);
    }
  }

  // Compute tight bounding box across all placed nodes + orbital rings.
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [id, pos] of positions) {
    const n = nodeById.get(id)!;
    const extraTop = n.isLeader ? 24 : 10;
    const extraBottom = 34; // title below circle
    const extraSide = 22; // title width clearance
    minX = Math.min(minX, pos.x - n.radius - extraSide);
    maxX = Math.max(maxX, pos.x + n.radius + extraSide);
    minY = Math.min(minY, pos.y - n.radius - extraTop);
    maxY = Math.max(maxY, pos.y + n.radius + extraBottom);
  }

  for (const orbit of orbits) {
    if (!orbit.isSubOrbit) {
      minX = Math.min(minX, orbit.cx - orbit.radius - 14);
      maxX = Math.max(maxX, orbit.cx + orbit.radius + 14);
      minY = Math.min(minY, orbit.cy - orbit.radius - 14);
      maxY = Math.max(maxY, orbit.cy + orbit.radius + 14);
    }
  }

  const cx = Math.round((minX + maxX) / 2);
  const cy = Math.round((minY + maxY) / 2);
  const rx = Math.round((maxX - minX) / 2 + HALO_PADDING_X);
  const ry = Math.round((maxY - minY) / 2 + HALO_PADDING_Y);

  const halo: ConstellationHalo = {
    id: `halo:${rootId}`,
    rootId,
    workspaceName: root.workspaceName,
    colorIndex: root.workspaceColorIndex,
    cx,
    cy,
    rx,
    ry,
    labelX: cx,
    labelY: cy - ry + 20,
  };

  return {
    rootId,
    workspaceName: root.workspaceName,
    colorIndex: root.workspaceColorIndex,
    positions,
    orbits,
    halo,
    minX: cx - rx,
    minY: cy - ry,
    maxX: cx + rx,
    maxY: cy + ry,
    nodeCount: positions.size,
  };
}

/**
 * Packs multiple constellations into centered rows without overlap and returns
 * global node positions, translated orbits, translated halos, and overall bounds.
 */
function packConstellations(constellations: PlacedConstellation[]): {
  positions: Map<string, NodePosition>;
  orbits: ConstellationOrbitRing[];
  halos: ConstellationHalo[];
  bounds: GraphBounds | null;
} {
  const positions = new Map<string, NodePosition>();
  const orbits: ConstellationOrbitRing[] = [];
  const halos: ConstellationHalo[] = [];

  if (constellations.length === 0) {
    return { positions, orbits, halos, bounds: null };
  }

  // Group constellations into rows obeying MAX_CONSTELLATIONS_PER_ROW and MAX_ROW_WIDTH.
  const rows: PlacedConstellation[][] = [];
  let currentRow: PlacedConstellation[] = [];
  let currentWidth = 0;

  for (const c of constellations) {
    const w = c.maxX - c.minX;
    const nextWidth = currentRow.length === 0 ? w : currentWidth + CONSTELLATION_GAP + w;
    if (
      currentRow.length > 0 &&
      (currentRow.length >= MAX_CONSTELLATIONS_PER_ROW || nextWidth > MAX_ROW_WIDTH)
    ) {
      rows.push(currentRow);
      currentRow = [c];
      currentWidth = w;
    } else {
      currentRow.push(c);
      currentWidth = nextWidth;
    }
  }
  if (currentRow.length > 0) rows.push(currentRow);

  // Measure row widths and heights.
  const rowMetrics = rows.map((row) => {
    const width =
      row.reduce((sum, c) => sum + (c.maxX - c.minX), 0) +
      Math.max(0, row.length - 1) * CONSTELLATION_GAP;
    const height = Math.max(...row.map((c) => c.maxY - c.minY));
    return { width, height };
  });

  const totalHeight =
    rowMetrics.reduce((sum, m) => sum + m.height, 0) +
    Math.max(0, rows.length - 1) * CONSTELLATION_ROW_GAP;

  let cursorY = -totalHeight / 2;

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    const { width, height } = rowMetrics[rIdx];
    let cursorX = -width / 2;

    for (const c of row) {
      const cw = c.maxX - c.minX;
      const ch = c.maxY - c.minY;
      // Translate local constellation coordinates so its halo box sits at (cursorX, rowCenterY).
      const dx = Math.round(cursorX - c.minX);
      const dy = Math.round(cursorY + (height - ch) / 2 - c.minY);

      for (const [id, pos] of c.positions) {
        positions.set(id, { x: pos.x + dx, y: pos.y + dy });
      }
      for (const o of c.orbits) {
        orbits.push({ ...o, cx: o.cx + dx, cy: o.cy + dy });
      }
      halos.push({
        ...c.halo,
        cx: c.halo.cx + dx,
        cy: c.halo.cy + dy,
        labelX: c.halo.labelX + dx,
        labelY: c.halo.labelY + dy,
      });

      cursorX += cw + CONSTELLATION_GAP;
    }

    cursorY += height + CONSTELLATION_ROW_GAP;
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const h of halos) {
    minX = Math.min(minX, h.cx - h.rx);
    maxX = Math.max(maxX, h.cx + h.rx);
    minY = Math.min(minY, h.cy - h.ry);
    maxY = Math.max(maxY, h.cy + h.ry);
  }

  return {
    positions,
    orbits,
    halos,
    bounds: Number.isFinite(minX)
      ? { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
      : null,
  };
}

/**
 * Joins live Velox sessions with the backend session-graph snapshot into a deterministic,
 * overlap-free Constellation model (radial teams + workspace halos on canvas, unaffiliated dock below).
 */
export function buildSessionGraph(
  sessions: readonly SessionRecord[],
  snapshot: SessionGraphSnapshot | null,
  options: BuildSessionGraphOptions = {},
): GraphModel {
  const workspaces = options.workspaces;
  const sessionById = new Map<string, SessionRecord>();
  const sessionOrder = new Map<string, number>();
  sessions.forEach((s, idx) => {
    sessionById.set(s.id, s);
    sessionOrder.set(s.id, idx);
  });

  const snapNodeById = new Map<string, SessionGraphNode>();
  if (snapshot) {
    for (const node of snapshot.nodes) {
      if (sessionById.has(node.sessionId)) {
        snapNodeById.set(node.sessionId, node);
      }
    }
  }

  // Sanitized parent map: explicit first, then inferred; rejects invalid refs & cycles.
  const parents = new Map<string, string>();
  const leaderSourceById = new Map<string, LeaderSource>();
  const independentById = new Map<string, boolean>();

  for (const session of sessions) {
    const sn = snapNodeById.get(session.id);
    independentById.set(session.id, Boolean(sn?.independent));
  }

  for (const session of sessions) {
    const sn = snapNodeById.get(session.id);
    if (!sn || !sn.leaderId || sn.leaderSource !== "explicit") continue;
    if (sn.leaderId === session.id || !sessionById.has(sn.leaderId)) continue;
    if (wouldFormCycle(parents, session.id, sn.leaderId)) continue;
    parents.set(session.id, sn.leaderId);
    leaderSourceById.set(session.id, "explicit");
  }

  for (const session of sessions) {
    if (parents.has(session.id)) continue;
    const sn = snapNodeById.get(session.id);
    if (!sn || !sn.leaderId || sn.leaderSource === "explicit") continue;
    if (sn.leaderId === session.id || !sessionById.has(sn.leaderId)) continue;
    if (wouldFormCycle(parents, session.id, sn.leaderId)) continue;
    parents.set(session.id, sn.leaderId);
    leaderSourceById.set(session.id, sn.leaderSource ?? "inferred");
  }

  const childrenByParent = new Map<string, string[]>();
  for (const session of sessions) {
    const leaderId = parents.get(session.id);
    if (!leaderId) continue;
    const list = childrenByParent.get(leaderId);
    if (list) list.push(session.id);
    else childrenByParent.set(leaderId, [session.id]);
  }

  // Aggregate directed links between valid sessions.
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

  const consumedPairs = new Set<string>();
  const edges: GraphEdgeModel[] = [];

  for (const session of sessions) {
    const leaderId = parents.get(session.id);
    if (!leaderId) continue;
    consumedPairs.add(pairKey(leaderId, session.id));
    edges.push(
      buildEdge(leaderId, session.id, "hierarchy", leaderSourceById.get(session.id) ?? "inferred"),
    );
  }

  for (const [pKey, [a, b]] of unorderedPairs) {
    if (consumedPairs.has(pKey)) continue;
    const ab = getDirTraffic(a, b);
    const ba = getDirTraffic(b, a);
    let source = a;
    let target = b;
    if (ab.firstAt && ba.firstAt) {
      if (ba.firstAt < ab.firstAt) {
        source = b;
        target = a;
      } else if (ba.firstAt === ab.firstAt) {
        const abTotal = ab.delivered + ab.failed;
        const baTotal = ba.delivered + ba.failed;
        if (
          baTotal > abTotal ||
          (baTotal === abTotal && (sessionOrder.get(b) ?? 0) < (sessionOrder.get(a) ?? 0))
        ) {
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

  // Assemble pre-layout node models.
  const preNodes: Omit<GraphNodeModel, "position">[] = sessions.map((session) => {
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
    const workspaceName = resolveSessionWorkspaceName(session, workspaces);
    const counts = nodeTrafficCounts.get(session.id);

    return {
      id: session.id,
      session,
      workspaceName,
      workspaceColorIndex: getWorkspaceColorIndex(workspaceName),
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
      radius: getNodeRadius(role),
    };
  });

  const preById = new Map(preNodes.map((n) => [n.id, n]));

  // Root leaders with >= 1 vassal form primary constellations.
  const rootLeaders = preNodes.filter((n) => n.leaderId === null && n.vassalIds.length > 0);
  // Non-hierarchical nodes that still have traffic stay on canvas in their own compact cluster.
  const trafficOnlyRoots = preNodes.filter(
    (n) => n.leaderId === null && n.vassalIds.length === 0 && !n.standalone,
  );

  const placedTeams = rootLeaders
    .map((root) => layoutSingleConstellation(root.id, preById, childrenByParent))
    .sort((a, b) => {
      if (b.nodeCount !== a.nodeCount) return b.nodeCount - a.nodeCount;
      return (sessionOrder.get(a.rootId) ?? 0) - (sessionOrder.get(b.rootId) ?? 0);
    });

  // Pack traffic-only nodes as individual small halos so they never overlap constellations.
  const placedTrafficNodes: PlacedConstellation[] = trafficOnlyRoots.map((n) => {
    const r = n.radius + 54;
    return {
      rootId: n.id,
      workspaceName: n.workspaceName,
      colorIndex: n.workspaceColorIndex,
      positions: new Map([[n.id, { x: 0, y: 0 }]]),
      orbits: [],
      halo: {
        id: `halo:${n.id}`,
        rootId: n.id,
        workspaceName: n.workspaceName,
        colorIndex: n.workspaceColorIndex,
        cx: 0,
        cy: 0,
        rx: r,
        ry: r,
        labelX: 0,
        labelY: -r + 18,
      },
      minX: -r,
      minY: -r,
      maxX: r,
      maxY: r,
      nodeCount: 1,
    };
  });

  const packed = packConstellations([...placedTeams, ...placedTrafficNodes]);

  const allNodes: GraphNodeModel[] = preNodes.map((n) => ({
    ...n,
    position: packed.positions.get(n.id) ?? { x: 0, y: 0 },
  }));

  const canvasNodes = allNodes.filter((n) => !n.standalone);
  const dockNodes = allNodes.filter((n) => n.standalone);

  // Group dock sessions by workspace (preserving first-seen workspace order).
  const dockGroupMap = new Map<string, DockWorkspaceGroup>();
  for (const node of dockNodes) {
    const existing = dockGroupMap.get(node.workspaceName);
    if (existing) {
      existing.nodes.push(node);
    } else {
      dockGroupMap.set(node.workspaceName, {
        workspaceName: node.workspaceName,
        colorIndex: node.workspaceColorIndex,
        nodes: [node],
      });
    }
  }
  const dockGroups = Array.from(dockGroupMap.values());

  const leaderCount = allNodes.filter((n) => n.isLeader).length;
  const totalMessages = edges.reduce((sum, e) => sum + e.totalMessages, 0);

  return {
    nodes: canvasNodes,
    allNodes,
    dockNodes,
    dockGroups,
    edges,
    orbits: packed.orbits,
    halos: packed.halos,
    bounds: packed.bounds,
    hasTeams: placedTeams.length > 0 || edges.length > 0,
    teamCount: placedTeams.length,
    leaderCount,
    unaffiliatedCount: dockNodes.length,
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

export interface ClippedEdgePath {
  pathD: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  midX: number;
  midY: number;
}

/**
 * Builds a center-to-center SVG path clipped cleanly at each circular node's radius.
 * Hierarchy edges are crisp straight rays; non-hierarchical traffic edges gently arc.
 */
export function computeClippedEdgePath(
  source: { x: number; y: number; radius: number },
  target: { x: number; y: number; radius: number },
  curved: boolean,
): ClippedEdgePath {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const dist = Math.hypot(dx, dy);

  if (dist < 1) {
    return {
      pathD: `M ${source.x} ${source.y} L ${target.x} ${target.y}`,
      startX: source.x,
      startY: source.y,
      endX: target.x,
      endY: target.y,
      midX: source.x,
      midY: source.y,
    };
  }

  const ux = dx / dist;
  const uy = dy / dist;
  const startPad = Math.min(source.radius + 6, dist * 0.42);
  const endPad = Math.min(target.radius + 9, dist * 0.42);

  const startX = Math.round((source.x + ux * startPad) * 10) / 10;
  const startY = Math.round((source.y + uy * startPad) * 10) / 10;
  const endX = Math.round((target.x - ux * endPad) * 10) / 10;
  const endY = Math.round((target.y - uy * endPad) * 10) / 10;

  if (!curved) {
    const midX = Math.round(((startX + endX) / 2) * 10) / 10;
    const midY = Math.round(((startY + endY) / 2) * 10) / 10;
    return {
      pathD: `M ${startX} ${startY} L ${endX} ${endY}`,
      startX,
      startY,
      endX,
      endY,
      midX,
      midY,
    };
  }

  // Gentle perpendicular bow for non-hierarchical traffic curves.
  const nx = -uy;
  const ny = ux;
  const bow = Math.min(54, Math.max(22, dist * 0.16));
  const ctrlX = Math.round(((startX + endX) / 2 + nx * bow) * 10) / 10;
  const ctrlY = Math.round(((startY + endY) / 2 + ny * bow) * 10) / 10;
  // Exact quadratic bezier midpoint at t = 0.5.
  const midX = Math.round((0.25 * startX + 0.5 * ctrlX + 0.25 * endX) * 10) / 10;
  const midY = Math.round((0.25 * startY + 0.5 * ctrlY + 0.25 * endY) * 10) / 10;

  return {
    pathD: `M ${startX} ${startY} Q ${ctrlX} ${ctrlY} ${endX} ${endY}`,
    startX,
    startY,
    endX,
    endY,
    midX,
    midY,
  };
}

export interface ViewportTransform {
  x: number;
  y: number;
  scale: number;
}

/** Computes a centered pan+zoom viewport that fits `bounds` comfortably inside `container`. */
export function computeFitViewport(
  bounds: GraphBounds | null,
  containerWidth: number,
  containerHeight: number,
  options: { padding?: number; bottomInset?: number; minScale?: number; maxScale?: number } = {},
): ViewportTransform {
  const padding = options.padding ?? 48;
  const bottomInset = options.bottomInset ?? 0;
  const minScale = options.minScale ?? 0.35;
  const maxScale = options.maxScale ?? 1.1;

  const availW = Math.max(120, containerWidth - padding * 2);
  const availH = Math.max(120, containerHeight - bottomInset - padding * 2);

  if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
    return {
      x: Math.round(containerWidth / 2),
      y: Math.round((containerHeight - bottomInset) / 2),
      scale: 1,
    };
  }

  const rawScale = Math.min(availW / bounds.width, availH / bounds.height);
  const scale = Math.round(clamp(rawScale, minScale, maxScale) * 1000) / 1000;
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;

  return {
    x: Math.round(containerWidth / 2 - centerX * scale),
    y: Math.round((containerHeight - bottomInset) / 2 - centerY * scale),
    scale,
  };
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
