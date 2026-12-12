import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Crown, Minus, Moon, Plus } from "lucide-react";
import type { GraphPulse } from "../../hooks/useSessionGraph";
import { useT, type MessageKey } from "../../i18n";
import type { AgentActivity } from "../../lib/agentActivity";
import { AGENT_DISPLAY_NAMES } from "../../lib/sessionTitles";
import {
  computeClippedEdgePath,
  computeFitViewport,
  matchEdgeForMessage,
  WORKSPACE_PALETTES,
  type GraphEdgeModel,
  type GraphModel,
  type GraphNodeModel,
  type ViewportTransform,
} from "../../lib/sessionGraph";
import type { ColorMode } from "../../themes/types";
import type { SessionStatus } from "../../types/ipc";
import { AgentIcon } from "../icons/AgentIcons";
import { formatRelativeTime } from "./relativeTime";

export interface ConstellationCanvasHandle {
  fitView: () => void;
  focusNode: (sessionId: string) => void;
}

export interface ConstellationCanvasProps {
  graph: GraphModel;
  activeSessionId: string | null;
  selectedId: string | null;
  activity: Record<string, AgentActivity | null>;
  pulses: readonly GraphPulse[];
  queuedTargets: Record<string, boolean>;
  failedNodes: Record<string, boolean>;
  colorMode: ColorMode;
  dockInset: number;
  onSelectNode: (sessionId: string | null) => void;
  onOpenSession: (sessionId: string) => void;
  onOpenLeaderPicker?: (leaderId: string, anchor: { x: number; y: number }) => void;
}

const MIN_SCALE = 0.34;
const MAX_SCALE = 1.85;
const HOVER_CLOSE_DELAY_MS = 140;

const AGENT_RING_COLOR: Record<string, string> = {
  claude: "var(--velox-agent-claude)",
  agy: "var(--velox-agent-agy)",
  codex: "var(--velox-agent-codex)",
  opencode: "var(--velox-agent-opencode)",
  shell: "var(--velox-agent-shell)",
};

const STATUS_KEYS: Record<SessionStatus, MessageKey> = {
  running: "graph.status.running",
  starting: "graph.status.starting",
  idle: "graph.status.idle",
  blocked: "graph.status.blocked",
  sleeping: "graph.status.sleeping",
  exited: "graph.status.exited",
};

interface MatchedEdgePulse {
  id: string;
  direction: "forward" | "reverse";
  status: "delivered" | "failed";
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export const ConstellationCanvas = memo(
  forwardRef<ConstellationCanvasHandle, ConstellationCanvasProps>(function ConstellationCanvas(
    {
      graph,
      activeSessionId,
      selectedId,
      activity,
      pulses,
      queuedTargets,
      failedNodes,
      colorMode,
      dockInset,
      onSelectNode,
      onOpenSession,
      onOpenLeaderPicker,
    },
    ref,
  ) {
    const t = useT();
    const isLight = colorMode === "light";
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [containerSize, setContainerSize] = useState({ width: 960, height: 640 });
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 480, y: 300, scale: 1 });
    const [animatedViewport, setAnimatedViewport] = useState(false);
    const [panning, setPanning] = useState(false);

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

    const nodeById = useMemo(
      () => new Map(graph.nodes.map((n) => [n.id, n])),
      [graph.nodes],
    );

    const titleById = useMemo(
      () => new Map(graph.allNodes.map((n) => [n.id, n.session.title])),
      [graph.allNodes],
    );

    // Measure stage container so fitView and focusNode stay accurately centered.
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

    const applyAnimatedViewport = useCallback((next: ViewportTransform) => {
      setAnimatedViewport(true);
      setViewport(next);
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = window.setTimeout(() => setAnimatedViewport(false), 280);
    }, []);

    const fitView = useCallback(() => {
      const next = computeFitViewport(
        graph.bounds,
        containerSize.width,
        containerSize.height,
        { padding: 54, bottomInset: dockInset, minScale: MIN_SCALE, maxScale: 1.08 },
      );
      applyAnimatedViewport(next);
    }, [graph.bounds, containerSize.width, containerSize.height, dockInset, applyAnimatedViewport]);

    const focusNode = useCallback(
      (sessionId: string) => {
        const node = nodeById.get(sessionId);
        if (!node) return;
        const targetScale = clamp(Math.max(viewport.scale, 0.95), 0.75, 1.15);
        applyAnimatedViewport({
          scale: targetScale,
          x: Math.round(containerSize.width / 2 - node.position.x * targetScale),
          y: Math.round((containerSize.height - dockInset) / 2 - node.position.y * targetScale),
        });
      },
      [nodeById, viewport.scale, containerSize.width, containerSize.height, dockInset, applyAnimatedViewport],
    );

    useImperativeHandle(ref, () => ({ fitView, focusNode }), [fitView, focusNode]);

    // Auto-fit once when constellation geometry first becomes ready (or team count changes from 0 -> >0).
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
          { padding: 54, bottomInset: dockInset, minScale: MIN_SCALE, maxScale: 1.08 },
        );
        setViewport(next);
      }
    }, [graph.hasTeams, graph.bounds, containerSize.width, containerSize.height, dockInset]);

    // Wheel zoom centered on pointer position.
    const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
      const el = containerRef.current;
      if (!el) return;
      e.preventDefault();
      setAnimatedViewport(false);
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;

      setViewport((prev) => {
        const nextScale = Math.round(clamp(prev.scale * factor, MIN_SCALE, MAX_SCALE) * 1000) / 1000;
        const ratio = nextScale / prev.scale;
        return {
          scale: nextScale,
          x: Math.round(px - (px - prev.x) * ratio),
          y: Math.round(py - (py - prev.y) * ratio),
        };
      });
    }, []);

    const zoomBy = useCallback(
      (factor: number) => {
        const cx = containerSize.width / 2;
        const cy = (containerSize.height - dockInset) / 2;
        setViewport((prev) => {
          const nextScale = Math.round(clamp(prev.scale * factor, MIN_SCALE, MAX_SCALE) * 1000) / 1000;
          const ratio = nextScale / prev.scale;
          return {
            scale: nextScale,
            x: Math.round(cx - (cx - prev.x) * ratio),
            y: Math.round(cy - (cy - prev.y) * ratio),
          };
        });
      },
      [containerSize.width, containerSize.height, dockInset],
    );

    // Background drag-to-pan (no node dragging!).
    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (target.closest("[data-constellation-interactive]")) return;
        setAnimatedViewport(false);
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

    // Precompute clipped edge paths and active pulses.
    const pulsesByEdgeId = useMemo(() => {
      const map = new Map<string, MatchedEdgePulse[]>();
      for (const pulse of pulses) {
        const matched = matchEdgeForMessage(graph.edges, pulse.fromSessionId, pulse.toSessionId);
        if (!matched) continue;
        const entry: MatchedEdgePulse = {
          id: pulse.id,
          direction: matched.direction,
          status: pulse.status,
        };
        const list = map.get(matched.edgeId);
        if (list) list.push(entry);
        else map.set(matched.edgeId, [entry]);
      }
      return map;
    }, [pulses, graph.edges]);

    const renderedEdges = useMemo(() => {
      const out: {
        edge: GraphEdgeModel;
        geom: ReturnType<typeof computeClippedEdgePath>;
        pulses: MatchedEdgePulse[];
      }[] = [];
      for (const edge of graph.edges) {
        const src = nodeById.get(edge.source);
        const tgt = nodeById.get(edge.target);
        if (!src || !tgt) continue;
        const geom = computeClippedEdgePath(
          { x: src.position.x, y: src.position.y, radius: src.radius },
          { x: tgt.position.x, y: tgt.position.y, radius: tgt.radius },
          edge.kind === "traffic",
        );
        out.push({ edge, geom, pulses: pulsesByEdgeId.get(edge.id) ?? [] });
      }
      return out;
    }, [graph.edges, nodeById, pulsesByEdgeId]);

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

    const hoveredNode = hoveredNodeId ? (nodeById.get(hoveredNodeId) ?? null) : null;
    const hoveredEdgeEntry = hoveredEdgeId
      ? (renderedEdges.find((e) => e.edge.id === hoveredEdgeId) ?? null)
      : null;

    // Project a world-space coordinate into container-space pixels for crisp 1:1 tooltips.
    const worldToScreen = (wx: number, wy: number) => ({
      x: wx * viewport.scale + viewport.x,
      y: wy * viewport.scale + viewport.y,
    });

    const getStatusLabel = (node: GraphNodeModel): string => {
      const { session } = node;
      const isSleeping = session.status === "sleeping";
      const isExited = session.status === "exited";
      const isAwake = !isSleeping && !isExited;
      const act = activity[session.id] ?? null;
      if (isAwake && (act === "blocked" || session.status === "blocked")) {
        return t("graph.activity.blocked");
      }
      if (isAwake && act === "working") return t("graph.activity.working");
      if (isAwake && act === "idle") return t("graph.activity.idle");
      return t(STATUS_KEYS[session.status]);
    };

    const orbitStroke = isLight ? "rgba(15, 23, 42, 0.12)" : "rgba(255, 255, 255, 0.095)";
    const subOrbitStroke = isLight ? "rgba(15, 23, 42, 0.09)" : "rgba(255, 255, 255, 0.065)";

    return (
      <div
        ref={containerRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`velox-constellation-stage relative flex-1 min-w-0 h-full overflow-hidden select-none ${
          panning ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        {/* Empty state when no teams exist yet (dock stays visible underneath) */}
        {!graph.hasTeams ? (
          <div
            className="h-full w-full flex flex-col items-center justify-center px-6 text-center pointer-events-none"
            style={{ paddingBottom: dockInset > 0 ? dockInset * 0.65 : 0 }}
          >
            {/* Delicate faint SVG constellation illustration */}
            <svg
              viewBox="0 0 280 180"
              className="w-[260px] h-[168px] mb-2 opacity-80"
              aria-hidden="true"
            >
              <defs>
                <radialGradient id="velox-empty-nebula" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="var(--velox-accent)" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="var(--velox-accent)" stopOpacity="0" />
                </radialGradient>
              </defs>
              <ellipse cx="140" cy="90" rx="110" ry="72" fill="url(#velox-empty-nebula)" />
              <circle
                cx="140"
                cy="90"
                r="62"
                fill="none"
                stroke={orbitStroke}
                strokeWidth="1.2"
                strokeDasharray="3 6"
              />
              <line
                x1="140"
                y1="90"
                x2="86"
                y2="60"
                stroke="var(--velox-accent)"
                strokeOpacity="0.32"
                strokeWidth="1.3"
              />
              <line
                x1="140"
                y1="90"
                x2="196"
                y2="66"
                stroke="var(--velox-accent)"
                strokeOpacity="0.28"
                strokeWidth="1.2"
                strokeDasharray="4 4"
              />
              <line
                x1="140"
                y1="90"
                x2="146"
                y2="152"
                stroke="var(--velox-accent)"
                strokeOpacity="0.24"
                strokeWidth="1.2"
                strokeDasharray="4 4"
              />
              {/* Orbiting dim stars */}
              <circle
                cx="86"
                cy="60"
                r="10"
                fill="var(--velox-surface)"
                stroke="var(--velox-border-strong)"
                strokeWidth="1.2"
              />
              <circle
                cx="196"
                cy="66"
                r="10"
                fill="var(--velox-surface)"
                stroke="var(--velox-border-strong)"
                strokeWidth="1.2"
              />
              <circle
                cx="146"
                cy="152"
                r="10"
                fill="var(--velox-surface)"
                stroke="var(--velox-border-strong)"
                strokeWidth="1.2"
              />
              {/* Center leader star */}
              <circle
                cx="140"
                cy="90"
                r="19"
                fill="var(--velox-surface)"
                stroke="var(--velox-accent)"
                strokeOpacity="0.55"
                strokeWidth="1.6"
              />
              {/* Subtle crown mark above center */}
              <path
                d="M133 65 L135 58 L140 62 L145 58 L147 65 Z"
                fill="var(--velox-warning-text)"
                fillOpacity="0.7"
              />
            </svg>

            <h3 className="text-[14.5px] font-semibold text-[var(--velox-ink)]">
              {t("graph.empty.constellationTitle")}
            </h3>
            <p className="mt-1.5 max-w-[380px] text-[12.5px] leading-relaxed text-[var(--velox-ink-muted)]">
              {graph.allNodes.length === 0
                ? t("graph.empty.noSessions")
                : t("graph.empty.constellationBody")}
            </p>
          </div>
        ) : (
          /* Transformed Constellation Stage */
          <div
            className={`absolute inset-0 origin-top-left ${
              animatedViewport ? "velox-viewport-animated" : ""
            }`}
            style={{
              transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.scale})`,
            }}
          >
            {/* Unified SVG layer: workspace halos, orbital rings, beams, and live pulses */}
            <svg
              width="1"
              height="1"
              style={{ position: "absolute", top: 0, left: 0, overflow: "visible" }}
              className="pointer-events-none"
            >
              <defs>
                {WORKSPACE_PALETTES.map((pal, idx) => (
                  <radialGradient
                    key={idx}
                    id={`velox-ws-halo-${idx}`}
                    cx="50%"
                    cy="50%"
                    r="50%"
                  >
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
              {graph.halos.map((halo) => {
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

              {/* Layer 2: Concentric Orbital Rings */}
              {graph.orbits.map((orbit) => (
                <circle
                  key={`orbit-${orbit.centerId}`}
                  cx={orbit.cx}
                  cy={orbit.cy}
                  r={orbit.radius}
                  fill="none"
                  stroke={orbit.isSubOrbit ? subOrbitStroke : orbitStroke}
                  strokeWidth={orbit.isSubOrbit ? 1 : 1.15}
                  strokeDasharray={orbit.isSubOrbit ? "2 6" : "3 6"}
                />
              ))}

              {/* Layer 3: Clipped Beams & Live Pulses */}
              {renderedEdges.map(({ edge, geom, pulses: edgePulses }) => {
                const isHierarchy = edge.kind === "hierarchy";
                const isInferred = isHierarchy && edge.leaderSource === "inferred";
                const isTraffic = edge.kind === "traffic";
                const isHovered = hoveredEdgeId === edge.id;
                const hasFailedPulse = edgePulses.some((p) => p.status === "failed");

                const strokeColor = isHierarchy
                  ? isInferred
                    ? "color-mix(in srgb, var(--velox-accent-soft) 78%, var(--velox-ink-muted))"
                    : "var(--velox-accent)"
                  : "var(--velox-ink-muted)";

                const strokeOpacity = isHovered
                  ? 1
                  : isTraffic
                    ? 0.28
                    : isInferred
                      ? 0.68
                      : 0.85;
                const strokeDasharray = isInferred ? "5 4" : isTraffic ? "2 4" : undefined;
                const markerEnd = isHierarchy
                  ? isInferred
                    ? "url(#velox-constellation-arrow-inferred)"
                    : "url(#velox-constellation-arrow-explicit)"
                  : "url(#velox-constellation-arrow-traffic)";

                const pathId = `velox-beam-${edge.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

                return (
                  <g
                    key={edge.id}
                    data-constellation-interactive="edge"
                    className="pointer-events-auto cursor-pointer"
                    onMouseEnter={() => setHoveredEdgeId(edge.id)}
                    onMouseLeave={() =>
                      setHoveredEdgeId((prev) => (prev === edge.id ? null : prev))
                    }
                  >
                    {/* Wide invisible hit target */}
                    <path d={geom.pathD} fill="none" stroke="transparent" strokeWidth={18} />

                    {/* Subtle soft glow underlay for explicit leader beams */}
                    {isHierarchy && !isInferred && (
                      <path
                        d={geom.pathD}
                        fill="none"
                        stroke="var(--velox-accent)"
                        strokeWidth={edge.strokeWidth + 4}
                        strokeOpacity={isLight ? 0.1 : 0.14}
                        strokeLinecap="round"
                        className="pointer-events-none"
                      />
                    )}

                    {/* Main beam */}
                    <path
                      id={pathId}
                      d={geom.pathD}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={isHovered ? edge.strokeWidth + 0.9 : edge.strokeWidth}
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
                        stroke="#F43F5E"
                        strokeWidth={edge.strokeWidth + 2}
                        strokeLinecap="round"
                        className="velox-beam-failed pointer-events-none"
                      />
                    )}

                    {/* Live traveling message particles (mounted only during ~950ms flight) */}
                    {edgePulses.map((pulse) => {
                      const isFail = pulse.status === "failed";
                      const keyPoints = pulse.direction === "forward" ? "0;1" : "1;0";
                      const haloColor = isFail ? "#F43F5E" : "var(--velox-accent)";
                      const coreColor = isFail ? "#FFE4E6" : "#FFFFFF";
                      return (
                        <g key={pulse.id} className="pointer-events-none">
                          <circle r={isFail ? 7.5 : 8.5} fill={haloColor} fillOpacity={0.36}>
                            <animateMotion
                              dur="950ms"
                              repeatCount="1"
                              fill="freeze"
                              keyPoints={keyPoints}
                              keyTimes="0;1"
                              calcMode="linear"
                            >
                              <mpath href={`#${pathId}`} />
                            </animateMotion>
                          </circle>
                          <circle r={isFail ? 3.2 : 3.6} fill={coreColor}>
                            <animateMotion
                              dur="950ms"
                              repeatCount="1"
                              fill="freeze"
                              keyPoints={keyPoints}
                              keyTimes="0;1"
                              calcMode="linear"
                            >
                              <mpath href={`#${pathId}`} />
                            </animateMotion>
                          </circle>
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </svg>

            {/* Layer 4: Circular Celestial Nodes */}
            {graph.nodes.map((node) => {
              const { session } = node;
              const isSleeping = session.status === "sleeping";
              const isExited = session.status === "exited";
              const isAwake = !isSleeping && !isExited;
              const act = activity[session.id] ?? null;
              const isWorking = isAwake && act === "working";
              const isBlocked = isAwake && (act === "blocked" || session.status === "blocked");
              const isSelected = selectedId === node.id;
              const isActive = activeSessionId === node.id;
              const isQueued = Boolean(queuedTargets[node.id]);
              const isFailed = Boolean(failedNodes[node.id]);
              const kind = session.activeAgent ?? session.agentKind;
              const diameter = node.radius * 2;
              const iconSize = node.role === "leader" ? "w-8 h-8" : node.role === "subleader" ? "w-6 h-6" : "w-5 h-5";

              const agentColor = AGENT_RING_COLOR[kind] ?? "var(--velox-accent)";
              const ringColor = isBlocked
                ? "#F59E0B"
                : isSleeping || isExited
                  ? "var(--velox-border-strong)"
                  : agentColor;

              return (
                <div
                  key={node.id}
                  data-constellation-node={node.id}
                  data-constellation-interactive="node"
                  onMouseEnter={() => keepNodeHover(node.id)}
                  onMouseLeave={() => scheduleCloseNodeHover(node.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectNode(node.id);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onOpenSession(node.id);
                  }}
                  style={{
                    position: "absolute",
                    left: node.position.x,
                    top: node.position.y,
                    transform: "translate(-50%, -50%)",
                    zIndex: isSelected || hoveredNodeId === node.id ? 20 : node.isLeader ? 12 : 8,
                  }}
                  className="velox-star-node group flex flex-col items-center cursor-pointer"
                >
                  {/* Floating queued indicator above node while waiting */}
                  {isQueued && (
                    <div
                      style={{ top: -(node.radius + 32) }}
                      className="pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-accent)]/50 text-[var(--velox-accent-soft)] text-[10px] font-medium shadow-[var(--velox-shadow-popover)]"
                    >
                      {t("graph.node.queued")}
                    </div>
                  )}

                  {/* Circular avatar orb */}
                  <div className="relative flex items-center justify-center" style={{ width: diameter, height: diameter }}>
                    {/* Working breathing glow ring (CSS only while working) */}
                    {isWorking && (
                      <span
                        className="velox-star-working-ring pointer-events-none absolute -inset-1.5 rounded-full"
                        style={{
                          border: `2px solid ${agentColor}`,
                          boxShadow: `0 0 18px color-mix(in srgb, ${agentColor} 55%, transparent)`,
                        }}
                      />
                    )}

                    {/* Queued pulsing ring (CSS only while queued) */}
                    {isQueued && (
                      <span
                        className="velox-star-queued-ring pointer-events-none absolute -inset-2 rounded-full"
                        style={{
                          border: "2px solid var(--velox-accent)",
                          boxShadow: "0 0 18px color-mix(in srgb, var(--velox-accent) 45%, transparent)",
                        }}
                      />
                    )}

                    {/* Active session outer subtle halo */}
                    {isActive && !isSelected && (
                      <span
                        className="pointer-events-none absolute -inset-[5px] rounded-full"
                        style={{
                          border: "1.5px solid color-mix(in srgb, var(--velox-accent) 62%, transparent)",
                        }}
                      />
                    )}

                    {/* Crown perched above leader & sub-leader circles */}
                    {node.isLeader && (
                      <span
                        className={`pointer-events-none absolute left-1/2 -translate-x-1/2 flex items-center justify-center rounded-full bg-[var(--velox-elevated)] border border-amber-500/45 shadow-sm z-10 ${
                          node.role === "leader"
                            ? "-top-3.5 w-6 h-6"
                            : "-top-2.5 w-5 h-5"
                        }`}
                      >
                        <Crown
                          className={
                            node.role === "leader"
                              ? "w-3.5 h-3.5 text-[var(--velox-warning-text)]"
                              : "w-3 h-3 text-[var(--velox-warning-text)]"
                          }
                        />
                      </span>
                    )}

                    {/* Main circular star body */}
                    <div
                      className={`velox-star-orb w-full h-full rounded-full flex items-center justify-center ${
                        isSleeping
                          ? "opacity-55 grayscale-[50%]"
                          : isExited
                            ? "opacity-45 grayscale-[70%]"
                            : ""
                      } ${isFailed ? "velox-star-failed" : ""}`}
                      style={{
                        border: `${node.role === "leader" ? 2.2 : 1.75}px solid ${
                          isSelected ? "var(--velox-accent)" : ringColor
                        }`,
                        boxShadow: isSelected
                          ? `0 0 0 3px color-mix(in srgb, var(--velox-accent) 32%, transparent), 0 0 24px color-mix(in srgb, ${ringColor} 40%, transparent)`
                          : isBlocked
                            ? "0 0 18px rgba(245, 158, 11, 0.42)"
                            : node.role === "leader" && isAwake
                              ? `0 0 26px -4px color-mix(in srgb, ${agentColor} 48%, transparent), 0 6px 18px -6px rgba(0, 0, 0, 0.45)`
                              : isLight
                                ? "0 4px 12px -4px rgba(15, 23, 42, 0.16)"
                                : "0 6px 16px -6px rgba(0, 0, 0, 0.55)",
                      }}
                    >
                      <AgentIcon
                        kind={kind}
                        className={iconSize}
                        active={isAwake}
                        blocked={isBlocked}
                      />
                    </div>

                    {/* Sleeping moon badge */}
                    {isSleeping && (
                      <span className="pointer-events-none absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] flex items-center justify-center z-10">
                        <Moon className="w-2.5 h-2.5 text-[var(--velox-ink-muted)]" />
                      </span>
                    )}
                  </div>

                  {/* Clean title below circle */}
                  <div
                    style={{ top: diameter + 6 }}
                    className={`pointer-events-none absolute left-1/2 -translate-x-1/2 max-w-[136px] px-2 py-0.5 rounded-full text-center truncate leading-tight ${
                      node.role === "leader"
                        ? "text-[12px] font-semibold text-[var(--velox-ink)]"
                        : "text-[11px] font-medium text-[var(--velox-ink-secondary)]"
                    } ${isSleeping || isExited ? "opacity-65" : ""}`}
                  >
                    <span
                      className="px-1.5 py-0.5 rounded-md"
                      style={{
                        backgroundColor: isLight
                          ? "rgba(255, 255, 255, 0.72)"
                          : "color-mix(in srgb, var(--velox-canvas) 78%, transparent)",
                      }}
                    >
                      {session.title}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Screen-space floating node hover card (always crisp 1:1 size, includes Crown button) */}
        {hoveredNode && !panning && (() => {
          const pt = worldToScreen(hoveredNode.position.x, hoveredNode.position.y);
          const scaledRadius = hoveredNode.radius * viewport.scale;
          const placeBelow = pt.y - scaledRadius < 150;
          const cardX = clamp(pt.x, 140, Math.max(140, containerSize.width - 140));
          const cardY = placeBelow ? pt.y + scaledRadius + 30 : pt.y - scaledRadius - 14;
          const kind = hoveredNode.session.activeAgent ?? hoveredNode.session.agentKind;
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
                zIndex: 45,
              }}
              className="w-[236px] rounded-xl bg-[var(--velox-modal-bg)]/96 border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] p-2.5 backdrop-blur-md animate-velox-fade-in space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[var(--velox-ink)] truncate">
                    {hoveredNode.session.title}
                  </div>
                  <div className="text-[11px] text-[var(--velox-ink-muted)] truncate">
                    {AGENT_DISPLAY_NAMES[kind]} · {getStatusLabel(hoveredNode)}
                  </div>
                </div>

                {activeSessionId === hoveredNode.id && (
                  <span className="px-1.5 py-0.5 rounded bg-[var(--velox-accent)]/16 text-[var(--velox-accent-soft)] text-[10px] font-medium shrink-0">
                    {t("graph.node.active")}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--velox-ink-secondary)]">
                <span>· {hoveredNode.workspaceName}</span>
                {hoveredNode.vassalIds.length > 0 && (
                  <span>
                    ·{" "}
                    {hoveredNode.vassalIds.length === 1
                      ? t("graph.hover.vassalsOne")
                      : t("graph.hover.vassalsMany", { count: hoveredNode.vassalIds.length })}
                  </span>
                )}
                {totalMsgs > 0 && (
                  <span>
                    ·{" "}
                    {totalMsgs === 1
                      ? t("graph.hover.messagesOne")
                      : t("graph.hover.messagesMany", { count: totalMsgs })}
                  </span>
                )}
              </div>

              {onOpenLeaderPicker && (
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
                  className="w-full h-7 px-2.5 rounded-lg bg-amber-500/16 hover:bg-amber-500/28 border border-amber-500/40 text-[var(--velox-warning-text)] text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Crown className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {hoveredNode.isLeader
                      ? t("graph.hover.chooseVassals")
                      : t("graph.hover.makeLeader")}
                  </span>
                </button>
              )}
            </div>
          );
        })()}

        {/* Screen-space edge hover tooltip */}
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

          return (
            <div
              style={{
                position: "absolute",
                left: clamp(pt.x, 130, Math.max(130, containerSize.width - 130)),
                top: clamp(pt.y - 12, 24, Math.max(24, containerSize.height - 140)),
                transform: "translate(-50%, -100%)",
                zIndex: 45,
              }}
              className="pointer-events-none w-[236px] rounded-xl bg-[var(--velox-modal-bg)]/96 border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] p-2.5 text-[11.5px] text-[var(--velox-ink)] space-y-1.5 backdrop-blur-md"
            >
              <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--velox-border-subtle)]">
                <span className="font-semibold text-[11px] truncate">{kindLabel}</span>
                {edge.totalMessages > 0 && (
                  <span className="font-mono text-[10.5px] tabular-nums text-[var(--velox-accent-soft)] shrink-0">
                    {edge.totalMessages}
                  </span>
                )}
              </div>

              {edge.totalMessages === 0 ? (
                <div className="text-[11px] text-[var(--velox-ink-muted)]">
                  {t("graph.edge.noMessages")}
                </div>
              ) : (
                <div className="space-y-1 text-[11px]">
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
                  {edge.lastPreview && (
                    <div className="pt-1 border-t border-[var(--velox-border-subtle)] space-y-0.5">
                      <div className="text-[10px] text-[var(--velox-ink-muted)]">
                        {t("graph.edge.lastMessage", {
                          time: formatRelativeTime(t, edge.lastAt),
                        })}
                      </div>
                      <div className="text-[11px] text-[var(--velox-ink-secondary)] line-clamp-2 break-words">
                        {edge.lastPreview}
                      </div>
                    </div>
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
            className="absolute bottom-3 left-3 flex items-center gap-1 p-1 rounded-lg bg-[var(--velox-surface)]/88 border border-[var(--velox-border)] shadow-[var(--velox-shadow-popover)] backdrop-blur-sm z-20"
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
              onClick={() => zoomBy(1.2)}
              aria-label={t("palette.action.zoomIn")}
              title={t("palette.action.zoomIn")}
              className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  }),
);
