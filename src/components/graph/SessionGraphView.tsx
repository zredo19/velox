import "@xyflow/react/dist/base.css";
import "./graph.css";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Background,
  BackgroundVariant,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type EdgeTypes,
  type NodeTypes,
  type OnNodeDrag,
  type OnNodesChange,
} from "@xyflow/react";
import { Minus, Network, Plus, Sparkles } from "lucide-react";
import { useSessionGraph } from "../../hooks/useSessionGraph";
import { useT } from "../../i18n";
import type { AgentActivity } from "../../lib/agentActivity";
import {
  buildSessionGraph,
  findDropTargetSession,
  matchEdgeForMessage,
  NODE_HEIGHT,
  NODE_WIDTH,
  parseSavedPositions,
  pruneSavedPositions,
  SAVED_POSITIONS_STORAGE_KEY,
  serializeSavedPositions,
  type NodePosition,
} from "../../lib/sessionGraph";
import type { ColorMode } from "../../themes/types";
import type { SessionRecord } from "../../types/ipc";
import { GraphToolbar } from "./GraphToolbar";
import { NodeInspectorPanel } from "./NodeInspectorPanel";
import { SessionEdge, type EdgePulse, type SessionFlowEdge } from "./SessionEdge";
import { SessionNode, type SessionFlowNode } from "./SessionNode";

export interface SessionGraphViewProps {
  sessions: SessionRecord[];
  activeSessionId: string | null;
  activity: Record<string, AgentActivity | null>;
  colorMode: ColorMode;
  onOpenSession: (sessionId: string) => void;
  onWakeSession: (sessionId: string) => void;
  onClose: () => void;
  onToast: (message: string, durationMs?: number) => void;
}

const NODE_TYPES: NodeTypes = {
  session: SessionNode,
};

const EDGE_TYPES: EdgeTypes = {
  sessionEdge: SessionEdge,
};

const FIT_VIEW_OPTIONS = { padding: 0.24, maxZoom: 1.15, duration: 240 };

function loadInitialPositions(): Record<string, NodePosition> {
  try {
    return parseSavedPositions(localStorage.getItem(SAVED_POSITIONS_STORAGE_KEY));
  } catch {
    return {};
  }
}

function persistPositions(positions: Record<string, NodePosition>): void {
  try {
    localStorage.setItem(SAVED_POSITIONS_STORAGE_KEY, serializeSavedPositions(positions));
  } catch {
    // Ignore storage quota / private mode errors.
  }
}

function SessionGraphCanvas({
  sessions,
  activeSessionId,
  activity,
  colorMode,
  onOpenSession,
  onWakeSession,
  onClose,
  onToast,
}: SessionGraphViewProps) {
  const t = useT();
  const { fitView, setCenter, zoomIn, zoomOut } = useReactFlow<SessionFlowNode, SessionFlowEdge>();

  const [showStandalone, setShowStandalone] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [savedPositions, setSavedPositions] = useState<Record<string, NodePosition>>(() =>
    loadInitialPositions(),
  );
  const [liveDragPos, setLiveDragPos] = useState<{ id: string; position: NodePosition } | null>(
    null,
  );
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const handleActionError = useCallback(
    (msg: string) => onToast(msg, 4200),
    [onToast],
  );

  const {
    snapshot,
    loading,
    pulses,
    queuedTargets,
    failedNodes,
    setLeader,
    resetLeader,
    clearHistory,
  } = useSessionGraph({ onActionError: handleActionError });

  // Prune saved positions when sessions are closed.
  useEffect(() => {
    const validIds = new Set(sessions.map((s) => s.id));
    setSavedPositions((prev) => {
      const pruned = pruneSavedPositions(prev, validIds);
      if (pruned !== prev) persistPositions(pruned);
      return pruned;
    });
  }, [sessions]);

  const graph = useMemo(
    () => buildSessionGraph(sessions, snapshot, { showStandalone }),
    [sessions, snapshot, showStandalone],
  );

  // Clear selection if the selected session disappears or gets hidden.
  useEffect(() => {
    if (selectedId && !graph.nodes.some((n) => n.id === selectedId)) {
      setSelectedId(null);
    }
  }, [selectedId, graph.nodes]);

  // Fit view automatically once initial graph data loads.
  const hasFittedOnceRef = useRef(false);
  useEffect(() => {
    if (!loading && graph.nodes.length > 0 && !hasFittedOnceRef.current) {
      hasFittedOnceRef.current = true;
      const timer = window.setTimeout(() => {
        void fitView(FIT_VIEW_OPTIONS);
      }, 40);
      return () => window.clearTimeout(timer);
    }
  }, [loading, graph.nodes.length, fitView]);

  // Esc closes the graph view and returns to terminals (unless a modal dialog is open).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector('[role="dialog"]')) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const titleById = useMemo(
    () => new Map(sessions.map((s) => [s.id, s.title])),
    [sessions],
  );

  // Build effective node positions (live drag > saved custom position > auto tree layout).
  const flowNodes = useMemo<SessionFlowNode[]>(() => {
    return graph.nodes.map((model) => {
      const position =
        liveDragPos && liveDragPos.id === model.id
          ? liveDragPos.position
          : (savedPositions[model.id] ?? model.position);
      return {
        id: model.id,
        type: "session",
        position,
        selected: selectedId === model.id,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        zIndex:
          dropTargetId === model.id
            ? 30
            : Boolean(queuedTargets[model.id]) || selectedId === model.id
              ? 20
              : 10,
        data: {
          model,
          activity: activity[model.id] ?? null,
          isActiveSession: activeSessionId === model.id,
          isSelected: selectedId === model.id,
          isQueued: Boolean(queuedTargets[model.id]),
          isFailed: Boolean(failedNodes[model.id]),
          isDropTarget: dropTargetId === model.id,
        },
      };
    });
  }, [
    graph.nodes,
    liveDragPos,
    savedPositions,
    selectedId,
    activity,
    activeSessionId,
    queuedTargets,
    failedNodes,
    dropTargetId,
  ]);

  const nodePosMap = useMemo(
    () => new Map(flowNodes.map((n) => [n.id, n.position])),
    [flowNodes],
  );

  // Match active live pulses to their connecting edges.
  const pulsesByEdgeId = useMemo(() => {
    const map = new Map<string, EdgePulse[]>();
    for (const pulse of pulses) {
      const matched = matchEdgeForMessage(graph.edges, pulse.fromSessionId, pulse.toSessionId);
      if (!matched) continue;
      const list = map.get(matched.edgeId);
      const entry: EdgePulse = {
        id: pulse.id,
        direction: matched.direction,
        status: pulse.status,
      };
      if (list) list.push(entry);
      else map.set(matched.edgeId, [entry]);
    }
    return map;
  }, [pulses, graph.edges]);

  // Build styled edges with smart handle routing (vertical for hierarchy, horizontal for same-row traffic).
  const flowEdges = useMemo<SessionFlowEdge[]>(() => {
    return graph.edges.map((model) => {
      const srcPos = nodePosMap.get(model.source);
      const tgtPos = nodePosMap.get(model.target);
      let sourceHandle = "bottom";
      let targetHandle = "top";

      if (model.kind === "traffic" && srcPos && tgtPos) {
        const dx = tgtPos.x - srcPos.x;
        const dy = tgtPos.y - srcPos.y;
        if (Math.abs(dx) >= Math.abs(dy)) {
          sourceHandle = dx >= 0 ? "right-source" : "left-source";
          targetHandle = dx >= 0 ? "left-target" : "right-target";
        } else if (dy < 0) {
          // Target sits above source: route from side to avoid tight vertical U-turn.
          sourceHandle = dx >= 0 ? "right-source" : "left-source";
          targetHandle = dx >= 0 ? "left-target" : "right-target";
        }
      }

      return {
        id: model.id,
        source: model.source,
        target: model.target,
        sourceHandle,
        targetHandle,
        type: "sessionEdge",
        zIndex: model.kind === "hierarchy" ? 5 : 2,
        data: {
          model,
          sourceTitle: titleById.get(model.source) ?? model.source.slice(0, 8),
          targetTitle: titleById.get(model.target) ?? model.target.slice(0, 8),
          pulses: pulsesByEdgeId.get(model.id) ?? [],
        },
      };
    });
  }, [graph.edges, nodePosMap, titleById, pulsesByEdgeId]);

  const onNodesChange: OnNodesChange<SessionFlowNode> = useCallback((changes) => {
    for (const change of changes) {
      if (change.type === "position") {
        if (change.dragging && change.position) {
          setLiveDragPos({
            id: change.id,
            position: { x: Math.round(change.position.x), y: Math.round(change.position.y) },
          });
        } else if (change.dragging === false) {
          setLiveDragPos((prev) => (prev && prev.id === change.id ? null : prev));
        }
      }
    }
  }, []);

  const flowNodesRef = useRef(flowNodes);
  flowNodesRef.current = flowNodes;

  const onNodeDrag: OnNodeDrag<SessionFlowNode> = useCallback((_ev, draggedNode) => {
    const pos = { x: Math.round(draggedNode.position.x), y: Math.round(draggedNode.position.y) };
    setLiveDragPos({ id: draggedNode.id, position: pos });
    const target = findDropTargetSession(draggedNode.id, pos, flowNodesRef.current);
    setDropTargetId(target);
  }, []);

  const onNodeDragStop: OnNodeDrag<SessionFlowNode> = useCallback(
    (_ev, draggedNode) => {
      const pos = { x: Math.round(draggedNode.position.x), y: Math.round(draggedNode.position.y) };
      const target = findDropTargetSession(draggedNode.id, pos, flowNodesRef.current);
      setLiveDragPos(null);
      setDropTargetId(null);

      if (target) {
        const draggedTitle = titleById.get(draggedNode.id) ?? draggedNode.id.slice(0, 8);
        const targetTitle = titleById.get(target) ?? target.slice(0, 8);
        void setLeader(draggedNode.id, target).then((ok) => {
          if (ok) {
            // Clear custom override on the reassigned node so it moves into the leader's subtree.
            setSavedPositions((prev) => {
              if (!(draggedNode.id in prev)) return prev;
              const next = { ...prev };
              delete next[draggedNode.id];
              persistPositions(next);
              return next;
            });
            onToast(t("graph.toast.leaderAssigned", { vassal: draggedTitle, leader: targetTitle }), 2600);
          }
        });
        return;
      }

      // Regular drag: remember node position in localStorage.
      setSavedPositions((prev) => {
        const next = { ...prev, [draggedNode.id]: pos };
        persistPositions(next);
        return next;
      });
    },
    [setLeader, titleById, onToast, t],
  );

  const handleAssignLeader = useCallback(
    async (sessionId: string, leaderId: string | null) => {
      const ok = await setLeader(sessionId, leaderId);
      if (!ok) return;
      const name = titleById.get(sessionId) ?? sessionId.slice(0, 8);
      if (leaderId === null) {
        onToast(t("graph.toast.leaderCleared", { session: name }), 2400);
      } else {
        const leaderName = titleById.get(leaderId) ?? leaderId.slice(0, 8);
        onToast(t("graph.toast.leaderAssigned", { vassal: name, leader: leaderName }), 2400);
      }
    },
    [setLeader, titleById, onToast, t],
  );

  const handleResetLeader = useCallback(
    async (sessionId: string) => {
      const ok = await resetLeader(sessionId);
      if (!ok) return;
      const name = titleById.get(sessionId) ?? sessionId.slice(0, 8);
      onToast(t("graph.toast.leaderReset", { session: name }), 2400);
    },
    [resetLeader, titleById, onToast, t],
  );

  const handleClearHistory = useCallback(async (): Promise<boolean> => {
    const ok = await clearHistory();
    if (ok) onToast(t("graph.toast.historyCleared"), 2200);
    return ok;
  }, [clearHistory, onToast, t]);

  const handleFitView = useCallback(() => {
    void fitView(FIT_VIEW_OPTIONS);
  }, [fitView]);

  const handleResetLayout = useCallback(() => {
    setSavedPositions({});
    persistPositions({});
    onToast(t("graph.toast.layoutReset"), 2000);
    window.setTimeout(() => {
      void fitView(FIT_VIEW_OPTIONS);
    }, 30);
  }, [fitView, onToast, t]);

  const handleNavigateNode = useCallback(
    (sessionId: string) => {
      setSelectedId(sessionId);
      const pos = nodePosMap.get(sessionId);
      if (pos) {
        void setCenter(pos.x + NODE_WIDTH / 2, pos.y + NODE_HEIGHT / 2, {
          zoom: 1,
          duration: 240,
        });
      }
    },
    [nodePosMap, setCenter],
  );

  const selectedNode = useMemo(
    () => (selectedId ? (graph.nodes.find((n) => n.id === selectedId) ?? null) : null),
    [selectedId, graph.nodes],
  );

  const hasCustomPositions = Object.keys(savedPositions).length > 0;
  const hasHistory =
    (snapshot?.links.length ?? 0) > 0 || (snapshot?.recent.length ?? 0) > 0;

  return (
    <div className="velox-graph-root relative z-10 h-full w-full flex flex-col bg-[var(--velox-canvas)] overflow-hidden">
      <GraphToolbar
        sessionCount={sessions.length}
        leaderCount={graph.leaderCount}
        standaloneCount={graph.standaloneCount}
        totalMessages={graph.totalMessages}
        showStandalone={showStandalone}
        hasCustomPositions={hasCustomPositions}
        hasHistory={hasHistory}
        onToggleStandalone={() => setShowStandalone((v) => !v)}
        onFitView={handleFitView}
        onResetLayout={handleResetLayout}
        onClearHistory={handleClearHistory}
        onClose={onClose}
      />

      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        <div className="flex-1 relative min-w-0 h-full">
          {/* Shared SVG arrowhead markers inheriting live Velox theme CSS variables */}
          <svg
            aria-hidden="true"
            style={{ position: "absolute", width: 0, height: 0, pointerEvents: "none" }}
          >
            <defs>
              <marker
                id="velox-arrow-explicit"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerUnits="userSpaceOnUse"
                markerWidth="11"
                markerHeight="11"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="var(--velox-accent)" />
              </marker>
              <marker
                id="velox-arrow-inferred"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerUnits="userSpaceOnUse"
                markerWidth="10"
                markerHeight="10"
                orient="auto-start-reverse"
              >
                <path
                  d="M 1 1.5 L 9 5 L 1 8.5 z"
                  fill="color-mix(in srgb, var(--velox-accent-soft) 78%, var(--velox-ink-muted))"
                />
              </marker>
              <marker
                id="velox-arrow-traffic"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerUnits="userSpaceOnUse"
                markerWidth="8.5"
                markerHeight="8.5"
                orient="auto-start-reverse"
              >
                <path
                  d="M 1.5 2 L 8.5 5 L 1.5 8 z"
                  fill="var(--velox-ink-muted)"
                  fillOpacity="0.65"
                />
              </marker>
            </defs>
          </svg>

          {loading && !snapshot ? (
            <div className="h-full w-full flex flex-col items-center justify-center gap-2.5 text-[13px] text-[var(--velox-ink-muted)]">
              <div className="w-5 h-5 rounded-full border-2 border-[var(--velox-accent)]/30 border-t-[var(--velox-accent)] animate-spin" />
              <span>{t("graph.loading")}</span>
            </div>
          ) : sessions.length === 0 ? (
            <div className="h-full w-full flex items-center justify-center p-6">
              <div className="w-full max-w-[400px] rounded-2xl bg-[var(--velox-surface)] border border-[var(--velox-border)] p-6 text-center shadow-[var(--velox-shadow-popover)] space-y-2.5">
                <div className="w-10 h-10 mx-auto rounded-xl bg-[var(--velox-accent)]/14 border border-[var(--velox-accent)]/30 flex items-center justify-center">
                  <Network className="w-5 h-5 text-[var(--velox-accent-soft)]" />
                </div>
                <h3 className="text-[14.5px] font-semibold text-[var(--velox-ink)]">
                  {t("graph.empty.title")}
                </h3>
                <p className="text-[12.5px] text-[var(--velox-ink-muted)]">
                  {t("graph.empty.noSessions")}
                </p>
              </div>
            </div>
          ) : (
            <ReactFlow<SessionFlowNode, SessionFlowEdge>
              nodes={flowNodes}
              edges={flowEdges}
              nodeTypes={NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              className={colorMode}
              onNodesChange={onNodesChange}
              onNodeDrag={onNodeDrag}
              onNodeDragStop={onNodeDragStop}
              onNodeClick={(_ev, node) => setSelectedId(node.id)}
              onNodeDoubleClick={(_ev, node) => onOpenSession(node.id)}
              onPaneClick={() => setSelectedId(null)}
              minZoom={0.35}
              maxZoom={1.75}
              nodesConnectable={false}
              elementsSelectable
              panOnDrag
              zoomOnScroll
              zoomOnDoubleClick={false}
              proOptions={{ hideAttribution: true }}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={22}
                size={1.2}
                color={colorMode === "light" ? "rgba(15, 23, 42, 0.14)" : "rgba(255, 255, 255, 0.09)"}
              />
            </ReactFlow>
          )}

          {/* Empty-team guidance card (shown non-blockingly while sessions are still draggable) */}
          {!loading && sessions.length > 0 && !graph.hasTeamStructure && (
            <div className="pointer-events-none absolute bottom-14 left-1/2 -translate-x-1/2 z-20 max-w-[460px] w-[calc(100%-2rem)]">
              <div className="pointer-events-auto rounded-xl bg-[var(--velox-elevated)]/95 border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] px-4 py-3 space-y-2 backdrop-blur-sm">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[var(--velox-accent-soft)] shrink-0" />
                  <span className="text-[12.5px] font-semibold text-[var(--velox-ink)]">
                    {t("graph.empty.title")}
                  </span>
                </div>
                <p className="text-[11.5px] text-[var(--velox-ink-muted)]">
                  {t("graph.empty.subtitle")}
                </p>
                <ul className="space-y-1 text-[11.5px] text-[var(--velox-ink-secondary)] list-disc pl-4">
                  <li>{t("graph.empty.tipMsg", { cmd: 'velox msg "<id>" "..."' })}</li>
                  <li>{t("graph.empty.tipLead", { cmd: 'velox lead "<session>"' })}</li>
                  <li>{t("graph.empty.tipDrag")}</li>
                </ul>
              </div>
            </div>
          )}

          {/* Bottom-left zoom controls & interaction hint */}
          {sessions.length > 0 && (
            <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex items-end justify-between gap-3 z-10">
              <div className="pointer-events-auto flex items-center gap-1 p-1 rounded-lg bg-[var(--velox-surface)]/92 border border-[var(--velox-border)] shadow-[var(--velox-shadow-popover)]">
                <button
                  type="button"
                  onClick={() => void zoomOut({ duration: 150 })}
                  aria-label={t("palette.action.zoomOut")}
                  title={t("palette.action.zoomOut")}
                  className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void zoomIn({ duration: 150 })}
                  aria-label={t("palette.action.zoomIn")}
                  title={t("palette.action.zoomIn")}
                  className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="hidden md:block px-2.5 py-1 rounded-lg bg-[var(--velox-surface)]/85 border border-[var(--velox-border-subtle)] text-[11px] text-[var(--velox-ink-muted)]">
                {t("graph.hint.doubleClick")}
              </div>
            </div>
          )}
        </div>

        {/* Right inspector panel on node click */}
        {selectedNode && (
          <NodeInspectorPanel
            node={selectedNode}
            allNodes={graph.nodes}
            sessions={sessions}
            recentMessages={snapshot?.recent ?? []}
            activity={activity[selectedNode.id] ?? null}
            onSelectNode={handleNavigateNode}
            onOpenTerminal={onOpenSession}
            onWakeSession={onWakeSession}
            onAssignLeader={handleAssignLeader}
            onResetLeader={handleResetLeader}
            onClose={() => setSelectedId(null)}
          />
        )}
      </div>
    </div>
  );
}

export function SessionGraphView(props: SessionGraphViewProps) {
  return (
    <ReactFlowProvider>
      <SessionGraphCanvas {...props} />
    </ReactFlowProvider>
  );
}
