import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { AlertCircle, CheckCircle2, Crown, Minus, Plus, RotateCcw, Sparkles, X } from "lucide-react";
import type { GraphPulse } from "../../hooks/useSessionGraph";
import { useT } from "../../i18n";
import type { AgentActivity } from "../../lib/agentActivity";
import {
  computeFitViewport,
  computeNodeEdgePath,
  matchEdgeForMessage,
  WORKSPACE_PALETTES,
  type GraphEdgeModel,
  type GraphModel,
  type GraphNodeModel,
  type ViewportTransform,
} from "../../lib/sessionGraph";
import {
  COMPACT_ZOOM_THRESHOLD,
  computeRecentVolumeByPair,
  easeOutCubic,
  interpolateLayout,
  lastMessageByNode,
  lastMessagesForPair,
  pairKey,
  recentStrokeWidth,
  sameLayout,
  type LayoutFrame,
  type NodeLastMessage,
} from "../../lib/sessionGraphVisual";
import type { ColorMode } from "../../themes/types";
import type { SessionGraphMessage } from "../../types/ipc";
import { ConstellationMinimap } from "./ConstellationMinimap";
import { ConstellationNode } from "./ConstellationNode";
import { formatRelativeTime } from "./relativeTime";

export interface ConstellationCanvasHandle {
  fitView: () => void;
  focusNode: (sessionId: string) => void;
}

export interface ConstellationCanvasProps {
  graph: GraphModel;
  recentMessages: readonly SessionGraphMessage[];
  unreadByNode: ReadonlyMap<string, number>;
  activeSessionId: string | null;
  selectedId: string | null;
  activity: Record<string, AgentActivity | null>;
  pulses: readonly GraphPulse[];
  queuedTargets: Record<string, boolean>;
  failedNodes: Record<string, boolean>;
  colorMode: ColorMode;
  dockInset: number;
  minimapVisible: boolean;
  /** Null when no search/filter is active; otherwise the set of matching node ids. */
  matchedNodeIds?: ReadonlySet<string> | null;
  onResetFilters?: () => void;
  onSelectNode: (sessionId: string | null) => void;
  onOpenSession: (sessionId: string) => void;
  onNodeContextMenu?: (sessionId: string, x: number, y: number) => void;
  onOpenLeaderPicker?: (leaderId: string, anchor: { x: number; y: number }) => void;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 1.85;
const HOVER_CLOSE_DELAY_MS = 140;
const LAYOUT_TWEEN_MS = 260;
const ONBOARDING_STORAGE_KEY = "velox.graph.onboardingDismissed.v1";

type ViewportTransition = "none" | "smooth" | "animated";

interface MatchedEdgePulse {
  id: string;
  direction: "forward" | "reverse";
  status: "delivered" | "failed";
}

interface RenderedEdgeEntry {
  edge: GraphEdgeModel;
  geom: ReturnType<typeof computeNodeEdgePath>;
  strokeWidth: number;
  pulses: MatchedEdgePulse[];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function loadOnboardingDismissed(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Memoized world subtree (SVG halos, orbits, beams, comets, and card-planet nodes).
 * Kept completely independent of `viewport` so 60fps drag-to-pan and wheel zoom with 30+
 * sessions touch ZERO node components and ZERO SVG paths — only the stage CSS transform updates.
 */
interface ConstellationWorldLayerProps {
  renderedLayout: LayoutFrame;
  renderedEdges: readonly RenderedEdgeEntry[];
  nodes: readonly GraphNodeModel[];
  titleById: ReadonlyMap<string, string>;
  lastMsgByNode: ReadonlyMap<string, NodeLastMessage>;
  arrivalKeyByNode: ReadonlyMap<string, string>;
  activity: Record<string, AgentActivity | null>;
  selectedId: string | null;
  activeSessionId: string | null;
  hoveredNodeId: string | null;
  hoveredEdgeId: string | null;
  queuedTargets: Record<string, boolean>;
  failedNodes: Record<string, boolean>;
  unreadByNode: ReadonlyMap<string, number>;
  compactCards: boolean;
  matchedNodeIds: ReadonlySet<string> | null;
  isLight: boolean;
  onHoverEdge: (edgeId: string | null) => void;
  onHoverNodeStart: (id: string) => void;
  onHoverNodeEnd: (id: string) => void;
  onSelectNode: (id: string) => void;
  onOpenSession: (id: string) => void;
  onNodeContextMenu?: (id: string, x: number, y: number) => void;
}

const ConstellationWorldLayer = memo(function ConstellationWorldLayer({
  renderedLayout,
  renderedEdges,
  nodes,
  titleById,
  lastMsgByNode,
  arrivalKeyByNode,
  activity,
  selectedId,
  activeSessionId,
  hoveredNodeId,
  hoveredEdgeId,
  queuedTargets,
  failedNodes,
  unreadByNode,
  compactCards,
  matchedNodeIds,
  isLight,
  onHoverEdge,
  onHoverNodeStart,
  onHoverNodeEnd,
  onSelectNode,
  onOpenSession,
  onNodeContextMenu,
}: ConstellationWorldLayerProps) {
  const orbitStroke = isLight ? "rgba(15, 23, 42, 0.12)" : "rgba(255, 255, 255, 0.095)";
  const subOrbitStroke = isLight ? "rgba(15, 23, 42, 0.09)" : "rgba(255, 255, 255, 0.065)";

  return (
    <>
      {/* Unified SVG layer: workspace halos, elliptical orbits, and silhouette-clipped beams */}
      <svg
        width="1"
        height="1"
        style={{ position: "absolute", top: 0, left: 0, overflow: "visible" }}
        className="pointer-events-none"
      >
        <defs>
          {WORKSPACE_PALETTES.map((pal, idx) => (
            <radialGradient key={idx} id={`velox-ws-halo-${idx}`} cx="50%" cy="50%" r="50%">
              <stop
                offset="0%"
                stopColor={isLight ? pal.lightHalo : pal.darkHalo}
                stopOpacity="1"
              />
              <stop
                offset="72%"
                stopColor={isLight ? pal.lightHalo : pal.darkHalo}
                stopOpacity="0.55"
              />
              <stop
                offset="100%"
                stopColor={isLight ? pal.lightHalo : pal.darkHalo}
                stopOpacity="0"
              />
            </radialGradient>
          ))}

          <marker
            id="velox-constellation-arrow-explicit"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerUnits="userSpaceOnUse"
            markerWidth="9"
            markerHeight="9"
            orient="auto-start-reverse"
          >
            <path d="M 1.5 2 L 8.8 5 L 1.5 8 z" fill="var(--velox-accent)" />
          </marker>

          <marker
            id="velox-constellation-arrow-inferred"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerUnits="userSpaceOnUse"
            markerWidth="8.5"
            markerHeight="8.5"
            orient="auto-start-reverse"
          >
            <path
              d="M 1.5 2 L 8.8 5 L 1.5 8 z"
              fill="color-mix(in srgb, var(--velox-accent-soft) 78%, var(--velox-ink-muted))"
            />
          </marker>

          <marker
            id="velox-constellation-arrow-traffic"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerUnits="userSpaceOnUse"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path
              d="M 2 2.2 L 8.4 5 L 2 7.8 z"
              fill="var(--velox-ink-muted)"
              fillOpacity="0.45"
            />
          </marker>
        </defs>

        {/* Layer 1: Workspace Halos */}
        {renderedLayout.halos.map((halo) => {
          const pal = WORKSPACE_PALETTES[halo.colorIndex] ?? WORKSPACE_PALETTES[0];
          const borderColor = isLight ? pal.lightBorder : pal.darkBorder;
          const labelColor = isLight ? pal.lightLabel : pal.darkLabel;
          return (
            <g key={halo.id}>
              <ellipse
                cx={halo.cx}
                cy={halo.cy}
                rx={halo.rx}
                ry={halo.ry}
                fill={`url(#velox-ws-halo-${halo.colorIndex})`}
                stroke={borderColor}
                strokeWidth="1"
                strokeDasharray="3 6"
                strokeOpacity="0.65"
              />
              <text
                x={halo.labelX}
                y={halo.labelY}
                textAnchor="middle"
                fill={labelColor}
                fillOpacity={isLight ? 0.85 : 0.78}
                fontSize="11"
                fontWeight="500"
                letterSpacing="0.08em"
              >
                · {halo.workspaceName} ·
              </text>
            </g>
          );
        })}

        {/* Layer 2: Elliptical Orbital Rings */}
        {renderedLayout.orbits.map((orbit) => (
          <ellipse
            key={`orbit-${orbit.centerId}`}
            cx={orbit.cx}
            cy={orbit.cy}
            rx={orbit.rx}
            ry={orbit.ry}
            fill="none"
            stroke={orbit.isSubOrbit ? subOrbitStroke : orbitStroke}
            strokeWidth={orbit.isSubOrbit ? 1 : 1.15}
            strokeDasharray={orbit.isSubOrbit ? "2 6" : "3 6"}
          />
        ))}

        {/* Layer 3: Silhouette-Clipped Beams */}
        {renderedEdges.map(({ edge, geom, strokeWidth, pulses: edgePulses }) => {
          const isHierarchy = edge.kind === "hierarchy";
          const isInferred = isHierarchy && edge.leaderSource === "inferred";
          const isTraffic = edge.kind === "traffic";
          const isHovered = hoveredEdgeId === edge.id;
          const touchesHoveredNode =
            hoveredNodeId !== null &&
            (edge.source === hoveredNodeId || edge.target === hoveredNodeId);
          const hasFailedPulse = edgePulses.some((p) => p.status === "failed");

          const strokeColor = isHierarchy
            ? isInferred
              ? "color-mix(in srgb, var(--velox-accent-soft) 78%, var(--velox-ink-muted))"
              : "var(--velox-accent)"
            : "var(--velox-ink-muted)";

          const edgeDimmed =
            matchedNodeIds !== null &&
            !matchedNodeIds.has(edge.source) &&
            !matchedNodeIds.has(edge.target);

          const baseOpacity = isHovered
            ? 1
            : touchesHoveredNode
              ? isTraffic
                ? 0.58
                : 0.95
              : isTraffic
                ? 0.3
                : isInferred
                  ? 0.7
                  : 0.86;
          const strokeOpacity = edgeDimmed ? baseOpacity * 0.25 : baseOpacity;
          const strokeDasharray = isInferred ? "5 4" : isTraffic ? "2 4" : undefined;
          const markerEnd = isHierarchy
            ? isInferred
              ? "url(#velox-constellation-arrow-inferred)"
              : "url(#velox-constellation-arrow-explicit)"
            : "url(#velox-constellation-arrow-traffic)";

          return (
            <g
              key={edge.id}
              data-constellation-interactive="edge"
              className="pointer-events-auto cursor-pointer"
              onMouseEnter={() => onHoverEdge(edge.id)}
              onMouseLeave={() => onHoverEdge(null)}
            >
              {/* Wide invisible hit target */}
              <path d={geom.pathD} fill="none" stroke="transparent" strokeWidth={20} />

              {/* Subtle soft glow underlay for solid leader→vassal beams */}
              {isHierarchy && !isInferred && (
                <path
                  d={geom.pathD}
                  fill="none"
                  stroke="var(--velox-accent)"
                  strokeWidth={strokeWidth + 4.5}
                  strokeOpacity={isHovered ? (isLight ? 0.16 : 0.24) : isLight ? 0.1 : 0.14}
                  strokeLinecap="round"
                  className="pointer-events-none"
                />
              )}

              {/* Main beam */}
              <path
                d={geom.pathD}
                fill="none"
                stroke={strokeColor}
                strokeWidth={isHovered ? strokeWidth + 1 : strokeWidth}
                strokeOpacity={strokeOpacity}
                strokeDasharray={strokeDasharray}
                strokeLinecap="round"
                markerEnd={markerEnd}
              />

              {/* Crimson failure flash overlay */}
              {hasFailedPulse && (
                <path
                  d={geom.pathD}
                  fill="none"
                  stroke="var(--velox-danger)"
                  strokeWidth={strokeWidth + 2}
                  strokeLinecap="round"
                  className="velox-beam-failed pointer-events-none"
                />
              )}
            </g>
          );
        })}
      </svg>

      {/* Layer 3.5: CSS motion-path message comets (zero rAF, auto-extinguish on end) */}
      <div className="pointer-events-none absolute top-0 left-0">
        {renderedEdges.map(({ geom, pulses: edgePulses }) =>
          edgePulses.map((pulse) => {
            const isFail = pulse.status === "failed";
            const style = {
              offsetPath: `path("${geom.pathD}")`,
              "--comet-color": isFail ? "var(--velox-danger)" : "var(--velox-accent)",
              "--comet-core": isFail ? "var(--velox-danger-text)" : "#FFFFFF",
            } as CSSProperties;
            return (
              <span
                key={pulse.id}
                className={`velox-message-comet ${pulse.direction === "reverse" ? "velox-message-comet--reverse" : ""}`}
                style={style}
                aria-hidden="true"
              />
            );
          }),
        )}
      </div>

      {/* Layer 4: Card-Planet Nodes */}
      {nodes.map((node) => {
        const pos = renderedLayout.positions.get(node.id) ?? node.position;
        const lastMsg = lastMsgByNode.get(node.id) ?? null;
        const peerTitle = lastMsg ? (titleById.get(lastMsg.otherId) ?? null) : null;
        return (
          <ConstellationNode
            key={node.id}
            node={node}
            x={pos.x}
            y={pos.y}
            activity={activity[node.id] ?? null}
            selected={selectedId === node.id}
            active={activeSessionId === node.id}
            hovered={hoveredNodeId === node.id}
            queued={Boolean(queuedTargets[node.id])}
            failed={Boolean(failedNodes[node.id])}
            unread={unreadByNode.get(node.id) ?? 0}
            compact={compactCards}
            lastMessage={lastMsg}
            lastMessagePeerTitle={peerTitle}
            arrivalKey={arrivalKeyByNode.get(node.id) ?? null}
            filteredOut={matchedNodeIds !== null && !matchedNodeIds.has(node.id)}
            filterMatched={matchedNodeIds !== null && matchedNodeIds.has(node.id)}
            onHoverStart={onHoverNodeStart}
            onHoverEnd={onHoverNodeEnd}
            onSelect={onSelectNode}
            onOpen={onOpenSession}
            onContextMenu={onNodeContextMenu}
          />
        );
      })}
    </>
  );
});

export const ConstellationCanvas = memo(
  forwardRef<ConstellationCanvasHandle, ConstellationCanvasProps>(function ConstellationCanvas(
    {
      graph,
      recentMessages,
      unreadByNode,
      activeSessionId,
      selectedId,
      activity,
      pulses,
      queuedTargets,
      failedNodes,
      colorMode,
      dockInset,
      minimapVisible,
      matchedNodeIds = null,
      onResetFilters,
      onSelectNode,
      onOpenSession,
      onNodeContextMenu,
      onOpenLeaderPicker,
    },
    ref,
  ) {
    const t = useT();
    const isLight = colorMode === "light";
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 480, y: 300, scale: 1 });
    const [viewportMode, setViewportMode] = useState<ViewportTransition>("none");
    const [panning, setPanning] = useState(false);
    const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(loadOnboardingDismissed);

    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
    const hoverCloseTimerRef = useRef<number | undefined>(undefined);
    const animTimerRef = useRef<number | undefined>(undefined);

    const panRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      originX: number;
      originY: number;
      moved: boolean;
    } | null>(null);

    const dismissOnboarding = useCallback(() => {
      setOnboardingDismissed(true);
      try {
        window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
      } catch {
        // Ignore storage errors.
      }
    }, []);

    // Target layout frame from the deterministic layout engine.
    const targetLayout = useMemo<LayoutFrame>(
      () => ({
        positions: new Map(graph.nodes.map((n) => [n.id, n.position])),
        halos: graph.halos,
        orbits: graph.orbits,
      }),
      [graph.nodes, graph.halos, graph.orbits],
    );

    // Smoothly interpolate between layout updates via a short one-shot rAF tween (0 rAF when idle).
    const [renderedLayout, setRenderedLayout] = useState<LayoutFrame>(targetLayout);
    const renderedLayoutRef = useRef<LayoutFrame>(targetLayout);
    const layoutMountedRef = useRef(false);

    useEffect(() => {
      const from = renderedLayoutRef.current;
      if (!layoutMountedRef.current || sameLayout(from, targetLayout) || prefersReducedMotion()) {
        layoutMountedRef.current = true;
        renderedLayoutRef.current = targetLayout;
        setRenderedLayout(targetLayout);
        return;
      }

      let rafId = 0;
      const startTime = performance.now();
      const step = (now: number) => {
        const raw = (now - startTime) / LAYOUT_TWEEN_MS;
        if (raw >= 1) {
          renderedLayoutRef.current = targetLayout;
          setRenderedLayout(targetLayout);
          return;
        }
        const frame = interpolateLayout(from, targetLayout, easeOutCubic(raw));
        renderedLayoutRef.current = frame;
        setRenderedLayout(frame);
        rafId = window.requestAnimationFrame(step);
      };
      rafId = window.requestAnimationFrame(step);
      return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
      };
    }, [targetLayout]);

    const nodeById = useMemo(
      () => new Map(graph.nodes.map((n) => [n.id, n])),
      [graph.nodes],
    );

    const titleById = useMemo(
      () => new Map(graph.allNodes.map((n) => [n.id, n.session.title])),
      [graph.allNodes],
    );

    // Measure stage container so fitView, focusNode and minimap stay accurate.
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const update = () => {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          setContainerSize({ width: rect.width, height: rect.height });
        }
      };
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    useEffect(
      () => () => {
        window.clearTimeout(hoverCloseTimerRef.current);
        window.clearTimeout(animTimerRef.current);
      },
      [],
    );

    const applyViewportWithTransition = useCallback(
      (
        next: ViewportTransform | ((prev: ViewportTransform) => ViewportTransform),
        mode: ViewportTransition,
      ) => {
        setViewportMode(mode);
        setViewport(next);
        window.clearTimeout(animTimerRef.current);
        if (mode !== "none") {
          animTimerRef.current = window.setTimeout(
            () => setViewportMode("none"),
            mode === "animated" ? 280 : 140,
          );
        }
      },
      [],
    );

    const fitView = useCallback(() => {
      const next = computeFitViewport(
        graph.bounds,
        containerSize.width,
        containerSize.height,
        { padding: 54, bottomInset: dockInset, minScale: MIN_SCALE, maxScale: 1.05 },
      );
      applyViewportWithTransition(next, "animated");
    }, [
      graph.bounds,
      containerSize.width,
      containerSize.height,
      dockInset,
      applyViewportWithTransition,
    ]);

    const focusNode = useCallback(
      (sessionId: string) => {
        const node = nodeById.get(sessionId);
        if (!node) return;
        const pos = renderedLayoutRef.current.positions.get(sessionId) ?? node.position;
        const targetScale = clamp(Math.max(viewport.scale, 0.92), 0.78, 1.12);
        applyViewportWithTransition(
          {
            scale: targetScale,
            x: Math.round(containerSize.width / 2 - pos.x * targetScale),
            y: Math.round((containerSize.height - dockInset) / 2 - pos.y * targetScale),
          },
          "animated",
        );
      },
      [
        nodeById,
        viewport.scale,
        containerSize.width,
        containerSize.height,
        dockInset,
        applyViewportWithTransition,
      ],
    );

    useImperativeHandle(ref, () => ({ fitView, focusNode }), [fitView, focusNode]);

    // Auto-fit once when constellation geometry first becomes ready (or teams appear from 0 -> >0).
    const fittedForTeamsRef = useRef(false);
    useEffect(() => {
      if (!graph.hasTeams) {
        fittedForTeamsRef.current = false;
        return;
      }
      if (!fittedForTeamsRef.current && containerSize.width > 100) {
        fittedForTeamsRef.current = true;
        const next = computeFitViewport(
          graph.bounds,
          containerSize.width,
          containerSize.height,
          { padding: 54, bottomInset: dockInset, minScale: MIN_SCALE, maxScale: 1.05 },
        );
        setViewport(next);
      }
    }, [graph.hasTeams, graph.bounds, containerSize.width, containerSize.height, dockInset]);

    // Smooth wheel zoom centered on pointer position.
    const handleWheel = useCallback(
      (e: React.WheelEvent<HTMLDivElement>) => {
        const el = containerRef.current;
        if (!el) return;
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;

        applyViewportWithTransition((prev) => {
          const nextScale =
            Math.round(clamp(prev.scale * factor, MIN_SCALE, MAX_SCALE) * 1000) / 1000;
          const ratio = nextScale / prev.scale;
          return {
            scale: nextScale,
            x: Math.round(px - (px - prev.x) * ratio),
            y: Math.round(py - (py - prev.y) * ratio),
          };
        }, "smooth");
      },
      [applyViewportWithTransition],
    );

    const zoomBy = useCallback(
      (factor: number) => {
        const cx = containerSize.width / 2;
        const cy = (containerSize.height - dockInset) / 2;
        applyViewportWithTransition((prev) => {
          const nextScale =
            Math.round(clamp(prev.scale * factor, MIN_SCALE, MAX_SCALE) * 1000) / 1000;
          const ratio = nextScale / prev.scale;
          return {
            scale: nextScale,
            x: Math.round(cx - (cx - prev.x) * ratio),
            y: Math.round(cy - (cy - prev.y) * ratio),
          };
        }, "smooth");
      },
      [containerSize.width, containerSize.height, dockInset, applyViewportWithTransition],
    );

    const resetZoom = useCallback(() => {
      const cx = containerSize.width / 2;
      const cy = (containerSize.height - dockInset) / 2;
      applyViewportWithTransition((prev) => {
        const ratio = 1 / prev.scale;
        return {
          scale: 1,
          x: Math.round(cx - (cx - prev.x) * ratio),
          y: Math.round(cy - (cy - prev.y) * ratio),
        };
      }, "animated");
    }, [containerSize.width, containerSize.height, dockInset, applyViewportWithTransition]);

    const handlePanToWorld = useCallback(
      (wx: number, wy: number) => {
        setViewportMode("none");
        setViewport((prev) => ({
          ...prev,
          x: Math.round(containerSize.width / 2 - wx * prev.scale),
          y: Math.round((containerSize.height - dockInset) / 2 - wy * prev.scale),
        }));
      },
      [containerSize.width, containerSize.height, dockInset],
    );

    // Background drag-to-pan (no node dragging).
    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (target.closest("[data-constellation-interactive]")) return;
        setViewportMode("none");
        setHoveredEdgeId(null);
        panRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          originX: viewport.x,
          originY: viewport.y,
          moved: false,
        };
        setPanning(true);
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      [viewport.x, viewport.y],
    );

    const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
      const drag = panRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
      setViewport((prev) => ({
        ...prev,
        x: Math.round(drag.originX + dx),
        y: Math.round(drag.originY + dy),
      }));
    }, []);

    const handlePointerUp = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const drag = panRef.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        panRef.current = null;
        setPanning(false);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (!drag.moved) {
          onSelectNode(null);
        }
      },
      [onSelectNode],
    );

    const handleDoubleClickStage = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        const target = e.target as HTMLElement;
        if (target.closest("[data-constellation-interactive]")) return;
        if (graph.hasTeams) fitView();
      },
      [graph.hasTeams, fitView],
    );

    // Recent volume per pair (recomputed only when `recentMessages` changes; zero timers).
    const recentVolumeByPair = useMemo(
      () => computeRecentVolumeByPair(recentMessages, Date.now()),
      [recentMessages],
    );

    const lastMsgByNode = useMemo(() => lastMessageByNode(recentMessages), [recentMessages]);

    // Map live pulses to edges and landing nodes (arrival ripple).
    const { pulsesByEdgeId, arrivalKeyByNode } = useMemo(() => {
      const edgeMap = new Map<string, MatchedEdgePulse[]>();
      const arrivalMap = new Map<string, string>();
      for (const pulse of pulses) {
        const matched = matchEdgeForMessage(graph.edges, pulse.fromSessionId, pulse.toSessionId);
        if (matched) {
          const entry: MatchedEdgePulse = {
            id: pulse.id,
            direction: matched.direction,
            status: pulse.status,
          };
          const list = edgeMap.get(matched.edgeId);
          if (list) list.push(entry);
          else edgeMap.set(matched.edgeId, [entry]);
        }
        if (pulse.status === "delivered") {
          arrivalMap.set(pulse.toSessionId, pulse.id);
        }
      }
      return { pulsesByEdgeId: edgeMap, arrivalKeyByNode: arrivalMap };
    }, [pulses, graph.edges]);

    // Precompute silhouette-clipped edge paths and volume-scaled stroke widths.
    const renderedEdges = useMemo<RenderedEdgeEntry[]>(() => {
      const out: RenderedEdgeEntry[] = [];
      for (const edge of graph.edges) {
        const src = nodeById.get(edge.source);
        const tgt = nodeById.get(edge.target);
        if (!src || !tgt) continue;
        const srcPos = renderedLayout.positions.get(src.id) ?? src.position;
        const tgtPos = renderedLayout.positions.get(tgt.id) ?? tgt.position;
        const geom = computeNodeEdgePath(
          { x: srcPos.x, y: srcPos.y, radius: src.radius, card: src.card },
          { x: tgtPos.x, y: tgtPos.y, radius: tgt.radius, card: tgt.card },
          edge.kind === "traffic",
        );
        const vol = recentVolumeByPair.get(pairKey(edge.source, edge.target)) ?? 0;
        const strokeWidth = recentStrokeWidth(edge.kind, vol);
        out.push({ edge, geom, strokeWidth, pulses: pulsesByEdgeId.get(edge.id) ?? [] });
      }
      return out;
    }, [graph.edges, nodeById, renderedLayout.positions, recentVolumeByPair, pulsesByEdgeId]);

    const scheduleCloseNodeHover = useCallback((id: string) => {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = window.setTimeout(() => {
        setHoveredNodeId((prev) => (prev === id ? null : prev));
      }, HOVER_CLOSE_DELAY_MS);
    }, []);

    const keepNodeHover = useCallback((id: string) => {
      window.clearTimeout(hoverCloseTimerRef.current);
      setHoveredNodeId(id);
    }, []);

    const handleHoverEdge = useCallback((edgeId: string | null) => {
      setHoveredEdgeId(edgeId);
    }, []);

    const hoveredNode = hoveredNodeId ? (nodeById.get(hoveredNodeId) ?? null) : null;
    const hoveredEdgeEntry = hoveredEdgeId
      ? (renderedEdges.find((e) => e.edge.id === hoveredEdgeId) ?? null)
      : null;

    const hoveredEdgeMessages = useMemo(() => {
      if (!hoveredEdgeEntry) return [];
      return lastMessagesForPair(
        recentMessages,
        hoveredEdgeEntry.edge.source,
        hoveredEdgeEntry.edge.target,
        3,
      );
    }, [hoveredEdgeEntry, recentMessages]);

    // Project a world-space coordinate into container-space pixels for crisp 1:1 tooltips.
    const worldToScreen = (wx: number, wy: number) => ({
      x: wx * viewport.scale + viewport.x,
      y: wy * viewport.scale + viewport.y,
    });

    const compactCards = viewport.scale < COMPACT_ZOOM_THRESHOLD;
    const orbitStroke = isLight ? "rgba(15, 23, 42, 0.12)" : "rgba(255, 255, 255, 0.095)";

    const stageTransitionClass =
      viewportMode === "animated"
        ? "velox-viewport-animated"
        : viewportMode === "smooth"
          ? "velox-viewport-smooth"
          : "";

    const firstLeaderCandidateId = activeSessionId ?? graph.allNodes[0]?.id ?? null;
    const hasFilterZeroMatches =
      graph.hasTeams && matchedNodeIds !== null && matchedNodeIds.size === 0;

    return (
      <div
        ref={containerRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClickStage}
        className={`velox-constellation-stage relative flex-1 min-w-0 h-full overflow-hidden select-none ${
          panning ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        {/* Empty state when no teams exist yet (dock stays visible underneath) */}
        {!graph.hasTeams ? (
          <div
            className="h-full w-full flex flex-col items-center justify-center px-6 text-center"
            style={{ paddingBottom: dockInset > 0 ? dockInset * 0.65 : 0 }}
          >
            <svg
              viewBox="0 0 280 180"
              className="w-[260px] h-[168px] mb-2 opacity-85 pointer-events-none"
              aria-hidden="true"
            >
              <defs>
                <radialGradient id="velox-empty-nebula" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="var(--velox-accent)" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="var(--velox-accent)" stopOpacity="0" />
                </radialGradient>
              </defs>
              <ellipse cx="140" cy="90" rx="110" ry="72" fill="url(#velox-empty-nebula)" />
              <ellipse
                cx="140"
                cy="90"
                rx="76"
                ry="52"
                fill="none"
                stroke={orbitStroke}
                strokeWidth="1.2"
                strokeDasharray="3 6"
              />
              <line
                x1="140"
                y1="90"
                x2="78"
                y2="62"
                stroke="var(--velox-accent)"
                strokeOpacity="0.35"
                strokeWidth="1.4"
              />
              <line
                x1="140"
                y1="90"
                x2="202"
                y2="68"
                stroke="var(--velox-accent)"
                strokeOpacity="0.3"
                strokeWidth="1.3"
                strokeDasharray="4 4"
              />
              <line
                x1="140"
                y1="90"
                x2="146"
                y2="142"
                stroke="var(--velox-accent)"
                strokeOpacity="0.26"
                strokeWidth="1.2"
                strokeDasharray="4 4"
              />
              <circle
                cx="78"
                cy="62"
                r="10"
                fill="var(--velox-surface)"
                stroke="var(--velox-border-strong)"
                strokeWidth="1.2"
              />
              <circle
                cx="202"
                cy="68"
                r="10"
                fill="var(--velox-surface)"
                stroke="var(--velox-border-strong)"
                strokeWidth="1.2"
              />
              <circle
                cx="146"
                cy="142"
                r="10"
                fill="var(--velox-surface)"
                stroke="var(--velox-border-strong)"
                strokeWidth="1.2"
              />
              <circle
                cx="140"
                cy="90"
                r="19"
                fill="var(--velox-surface)"
                stroke="var(--velox-accent)"
                strokeOpacity="0.55"
                strokeWidth="1.6"
              />
              <path
                d="M133 65 L135 58 L140 62 L145 58 L147 65 Z"
                fill="var(--velox-warning-text)"
                fillOpacity="0.8"
              />
            </svg>

            <h3 className="text-[15px] font-semibold text-[var(--velox-ink)]">
              {t("graph.u.empty.title")}
            </h3>
            <p className="mt-1.5 max-w-[420px] text-[12.5px] leading-relaxed text-[var(--velox-ink-muted)]">
              {graph.allNodes.length === 0
                ? t("graph.empty.noSessions")
                : t("graph.u.empty.body")}
            </p>

            {firstLeaderCandidateId && onOpenLeaderPicker && (
              <button
                type="button"
                data-constellation-interactive="empty-cta"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  onOpenLeaderPicker(firstLeaderCandidateId, {
                    x: Math.round(r.left + r.width / 2),
                    y: Math.round(r.bottom + 8),
                  });
                }}
                className="mt-4 h-8 px-3.5 rounded-lg bg-[var(--velox-warning-bg)] hover:brightness-110 border border-[var(--velox-warning-border)] text-[var(--velox-warning-text)] text-[12px] font-medium inline-flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
              >
                <Crown className="w-3.5 h-3.5 shrink-0" />
                <span>{t("graph.u.empty.pickFirstLeader")}</span>
              </button>
            )}
          </div>
        ) : (
          /* Transformed Constellation Stage */
          <div
            className={`absolute inset-0 origin-top-left ${stageTransitionClass}`}
            style={{
              transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.scale})`,
              willChange: panning ? "transform" : undefined,
            }}
          >
            <ConstellationWorldLayer
              renderedLayout={renderedLayout}
              renderedEdges={renderedEdges}
              nodes={graph.nodes}
              titleById={titleById}
              lastMsgByNode={lastMsgByNode}
              arrivalKeyByNode={arrivalKeyByNode}
              activity={activity}
              selectedId={selectedId}
              activeSessionId={activeSessionId}
              hoveredNodeId={hoveredNodeId}
              hoveredEdgeId={hoveredEdgeId}
              queuedTargets={queuedTargets}
              failedNodes={failedNodes}
              unreadByNode={unreadByNode}
              compactCards={compactCards}
              matchedNodeIds={matchedNodeIds}
              isLight={isLight}
              onHoverEdge={handleHoverEdge}
              onHoverNodeStart={keepNodeHover}
              onHoverNodeEnd={scheduleCloseNodeHover}
              onSelectNode={onSelectNode}
              onOpenSession={onOpenSession}
              onNodeContextMenu={onNodeContextMenu}
            />
          </div>
        )}

        {/* Dismissible 1-line onboarding tip */}
        {graph.hasTeams && !onboardingDismissed && !hasFilterZeroMatches && (
          <div
            data-constellation-interactive="onboarding"
            className="absolute top-3 left-1/2 -translate-x-1/2 max-w-[calc(100%-2rem)] z-[var(--velox-z-raised)] flex items-center gap-2 pl-3 pr-1.5 py-1 rounded-full bg-[var(--velox-surface)]/92 border border-[var(--velox-border)] shadow-[var(--velox-shadow-popover)] backdrop-blur-md text-[11.5px] text-[var(--velox-ink-secondary)]"
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] shrink-0" />
            <span className="truncate">{t("graph.u.onboarding.tip")}</span>
            <button
              type="button"
              onClick={dismissOnboarding}
              aria-label={t("graph.u.onboarding.dismiss")}
              title={t("graph.u.onboarding.dismiss")}
              className="h-5 w-5 rounded-full flex items-center justify-center text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* Floating zero-matches banner when active filters match nothing */}
        {hasFilterZeroMatches && (
          <div
            data-constellation-interactive="filter-empty"
            className="absolute top-4 left-1/2 -translate-x-1/2 z-[var(--velox-z-raised)] flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[var(--velox-modal-bg)]/95 border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] backdrop-blur-md text-[12px] text-[var(--velox-ink-secondary)]"
          >
            <span>{t("graph.u.empty.filterTitle")}</span>
            {onResetFilters && (
              <button
                type="button"
                onClick={onResetFilters}
                className="h-6 px-2.5 rounded-md bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[11px] font-semibold inline-flex items-center gap-1 transition-all cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{t("graph.u.filter.reset")}</span>
              </button>
            )}
          </div>
        )}

        {/* Screen-space floating node quick-action pill (crown + team/message count) */}
        {hoveredNode && !panning && onOpenLeaderPicker && (() => {
          const pos = renderedLayout.positions.get(hoveredNode.id) ?? hoveredNode.position;
          const pt = worldToScreen(pos.x, pos.y);
          const topEdge = pt.y + hoveredNode.card.top * viewport.scale;
          const bottomEdge = pt.y + hoveredNode.card.bottom * viewport.scale;
          const placeBelow = topEdge < 64;
          const cardX = clamp(pt.x, 120, Math.max(120, containerSize.width - 120));
          const cardY = placeBelow ? bottomEdge + 10 : topEdge - 10;
          const totalMsgs =
            hoveredNode.sentDelivered +
            hoveredNode.sentFailed +
            hoveredNode.receivedDelivered +
            hoveredNode.receivedFailed;

          return (
            <div
              data-constellation-interactive="hover-card"
              onMouseEnter={() => keepNodeHover(hoveredNode.id)}
              onMouseLeave={() => scheduleCloseNodeHover(hoveredNode.id)}
              style={{
                position: "absolute",
                left: cardX,
                top: cardY,
                transform: placeBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
              }}
              className="z-[var(--velox-z-popover)] flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--velox-modal-bg)]/96 border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] backdrop-blur-md animate-velox-fade-in whitespace-nowrap"
            >
              {(hoveredNode.vassalIds.length > 0 || totalMsgs > 0) && (
                <span className="text-[11px] text-[var(--velox-ink-secondary)] tabular-nums">
                  {hoveredNode.vassalIds.length > 0 &&
                    (hoveredNode.vassalIds.length === 1
                      ? t("graph.hover.vassalsOne")
                      : t("graph.hover.vassalsMany", { count: hoveredNode.vassalIds.length }))}
                  {hoveredNode.vassalIds.length > 0 && totalMsgs > 0 && " · "}
                  {totalMsgs > 0 &&
                    (totalMsgs === 1
                      ? t("graph.hover.messagesOne")
                      : t("graph.hover.messagesMany", { count: totalMsgs }))}
                </span>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  setHoveredNodeId(null);
                  onOpenLeaderPicker(hoveredNode.id, {
                    x: Math.round(r.left + r.width / 2),
                    y: Math.round(r.bottom + 6),
                  });
                }}
                aria-label={t("graph.hover.crownAria", { title: hoveredNode.session.title })}
                className="h-6 px-2.5 rounded-lg bg-[var(--velox-warning-bg)] hover:brightness-110 border border-[var(--velox-warning-border)] text-[var(--velox-warning-text)] text-[11px] font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Crown className="w-3 h-3 shrink-0" />
                <span>
                  {hoveredNode.isLeader
                    ? t("graph.hover.chooseVassals")
                    : t("graph.hover.makeLeader")}
                </span>
              </button>
            </div>
          );
        })()}

        {/* Screen-space edge hover tooltip with latest messages */}
        {hoveredEdgeEntry && !hoveredNode && !panning && (() => {
          const { edge, geom } = hoveredEdgeEntry;
          const pt = worldToScreen(geom.midX, geom.midY);
          const srcTitle = titleById.get(edge.source) ?? edge.source.slice(0, 8);
          const tgtTitle = titleById.get(edge.target) ?? edge.target.slice(0, 8);
          const fwdTotal = edge.forward.delivered + edge.forward.failed;
          const revTotal = edge.reverse.delivered + edge.reverse.failed;
          const kindLabel =
            edge.kind === "hierarchy"
              ? edge.leaderSource === "inferred"
                ? t("graph.edge.kindInferred")
                : t("graph.edge.kindExplicit")
              : t("graph.edge.kindTraffic");
          const placeBelow = pt.y < 300;

          return (
            <div
              style={{
                position: "absolute",
                left: clamp(pt.x, 152, Math.max(152, containerSize.width - 152)),
                top: placeBelow
                  ? clamp(pt.y + 14, 16, Math.max(16, containerSize.height - 280))
                  : clamp(pt.y - 14, 280, Math.max(280, containerSize.height - 24)),
                transform: placeBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)",
              }}
              className="pointer-events-none z-[var(--velox-z-popover)] w-[284px] max-h-[calc(100%-32px)] overflow-hidden rounded-xl bg-[var(--velox-modal-bg)]/96 border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] p-2.5 text-[11.5px] text-[var(--velox-ink)] space-y-2 backdrop-blur-md"
            >
              <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--velox-border-subtle)]">
                <span className="font-semibold text-[11px] truncate">{kindLabel}</span>
                {edge.totalMessages > 0 && (
                  <span className="font-mono text-[10.5px] tabular-nums text-[var(--velox-accent-soft)] shrink-0">
                    {edge.totalMessages === 1
                      ? t("graph.hover.messagesOne")
                      : t("graph.hover.messagesMany", { count: edge.totalMessages })}
                  </span>
                )}
              </div>

              {edge.totalMessages === 0 ? (
                <div className="text-[11px] text-[var(--velox-ink-muted)]">
                  {t("graph.edge.noMessages")}
                </div>
              ) : (
                <div className="space-y-1.5 text-[11px]">
                  {(fwdTotal > 0 || revTotal > 0) && (
                    <div className="space-y-0.5">
                      {fwdTotal > 0 && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--velox-ink-secondary)] truncate">
                            {srcTitle} → {tgtTitle}
                          </span>
                          <span className="font-mono tabular-nums shrink-0">
                            {edge.forward.delivered}
                            {edge.forward.failed > 0 && (
                              <span className="text-[var(--velox-danger-text)] ml-1">
                                ({t("graph.edge.failedCount", { count: edge.forward.failed })})
                              </span>
                            )}
                          </span>
                        </div>
                      )}
                      {revTotal > 0 && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[var(--velox-ink-secondary)] truncate">
                            {tgtTitle} → {srcTitle}
                          </span>
                          <span className="font-mono tabular-nums shrink-0">
                            {edge.reverse.delivered}
                            {edge.reverse.failed > 0 && (
                              <span className="text-[var(--velox-danger-text)] ml-1">
                                ({t("graph.edge.failedCount", { count: edge.reverse.failed })})
                              </span>
                            )}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {hoveredEdgeMessages.length > 0 ? (
                    <div className="pt-1.5 border-t border-[var(--velox-border-subtle)] space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--velox-ink-muted)]">
                        {t("graph.u.edge.recentTitle")}
                      </div>
                      <div className="space-y-1.5">
                        {hoveredEdgeMessages.map((msg) => {
                          const fromTitle =
                            titleById.get(msg.fromSessionId) ?? msg.fromSessionId.slice(0, 8);
                          const toTitle =
                            titleById.get(msg.toSessionId) ?? msg.toSessionId.slice(0, 8);
                          const isFail = msg.status === "failed";
                          return (
                            <div
                              key={msg.id}
                              className="rounded-lg bg-[var(--velox-card-bg)] border border-[var(--velox-border-subtle)] px-2 py-1.5 space-y-0.5"
                            >
                              <div className="flex items-center justify-between gap-1.5 text-[10px] text-[var(--velox-ink-muted)]">
                                <span className="truncate font-medium text-[var(--velox-ink-secondary)]">
                                  {fromTitle} → {toTitle}
                                </span>
                                <span className="inline-flex items-center gap-1 shrink-0 tabular-nums">
                                  {isFail ? (
                                    <AlertCircle className="w-2.5 h-2.5 text-[var(--velox-danger-text)]" />
                                  ) : (
                                    <CheckCircle2 className="w-2.5 h-2.5 text-[var(--velox-success-text)]" />
                                  )}
                                  {formatRelativeTime(t, msg.at)}
                                </span>
                              </div>
                              {msg.preview && (
                                <div className="text-[11px] text-[var(--velox-ink)] leading-snug line-clamp-2 break-words">
                                  {msg.preview}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    edge.lastPreview && (
                      <div className="pt-1.5 border-t border-[var(--velox-border-subtle)] space-y-0.5">
                        <div className="text-[10px] text-[var(--velox-ink-muted)]">
                          {t("graph.edge.lastMessage", {
                            time: formatRelativeTime(t, edge.lastAt),
                          })}
                        </div>
                        <div className="text-[11px] text-[var(--velox-ink-secondary)] line-clamp-2 break-words">
                          {edge.lastPreview}
                        </div>
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* Subtle bottom-left zoom controls */}
        {graph.hasTeams && (
          <div
            data-constellation-interactive="controls"
            className="absolute bottom-3 left-3 flex items-center gap-0.5 p-1 rounded-lg bg-[var(--velox-surface)]/90 border border-[var(--velox-border)] shadow-[var(--velox-shadow-popover)] backdrop-blur-sm z-[var(--velox-z-raised)]"
          >
            <button
              type="button"
              onClick={() => zoomBy(1 / 1.2)}
              aria-label={t("palette.action.zoomOut")}
              title={t("palette.action.zoomOut")}
              className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={resetZoom}
              title={t("graph.u.zoomReset")}
              className="h-6 min-w-[42px] px-1.5 rounded text-[11px] font-medium tabular-nums text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              {Math.round(viewport.scale * 100)}%
            </button>
            <button
              type="button"
              onClick={() => zoomBy(1.2)}
              aria-label={t("palette.action.zoomIn")}
              title={t("palette.action.zoomIn")}
              className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Optional interactive minimap */}
        {minimapVisible && graph.hasTeams && graph.bounds && (
          <ConstellationMinimap
            bounds={graph.bounds}
            nodes={graph.nodes}
            positions={renderedLayout.positions}
            edges={graph.edges}
            halos={renderedLayout.halos}
            selectedId={selectedId}
            viewport={viewport}
            containerSize={containerSize}
            colorMode={colorMode}
            onPanToWorld={handlePanToWorld}
          />
        )}
      </div>
    );
  }),
);
