import { memo, useState } from "react";
import {
  EdgeLabelRenderer,
  getBezierPath,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import { useT } from "../../i18n";
import type { GraphEdgeModel } from "../../lib/sessionGraph";
import { formatRelativeTime } from "./relativeTime";

export interface EdgePulse {
  id: string;
  direction: "forward" | "reverse";
  status: "delivered" | "failed";
}

export interface SessionFlowEdgeData extends Record<string, unknown> {
  model: GraphEdgeModel;
  sourceTitle: string;
  targetTitle: string;
  pulses: EdgePulse[];
}

export type SessionFlowEdge = Edge<SessionFlowEdgeData, "sessionEdge">;

export const SessionEdge = memo(function SessionEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<SessionFlowEdge>) {
  const t = useT();
  const [hovered, setHovered] = useState(false);

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  if (!data) return null;

  const { model, sourceTitle, targetTitle, pulses } = data;
  const isHierarchy = model.kind === "hierarchy";
  const isInferred = isHierarchy && model.leaderSource === "inferred";
  const isTraffic = model.kind === "traffic";
  const hasFailedPulse = pulses.some((p) => p.status === "failed");

  const strokeColor = isHierarchy
    ? isInferred
      ? "color-mix(in srgb, var(--velox-accent-soft) 78%, var(--velox-ink-muted))"
      : "var(--velox-accent)"
    : "var(--velox-ink-muted)";

  const strokeOpacity = hovered ? 1 : isTraffic ? 0.5 : isInferred ? 0.8 : 0.92;
  const strokeDasharray = isInferred ? "6 4" : isTraffic ? "2 3" : undefined;
  const markerEnd = isHierarchy
    ? isInferred
      ? "url(#velox-arrow-inferred)"
      : "url(#velox-arrow-explicit)"
    : "url(#velox-arrow-traffic)";

  const pathId = `velox-edge-path-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  const kindLabel = isHierarchy
    ? isInferred
      ? t("graph.edge.kindInferred")
      : t("graph.edge.kindExplicit")
    : t("graph.edge.kindTraffic");

  const fwdTotal = model.forward.delivered + model.forward.failed;
  const revTotal = model.reverse.delivered + model.reverse.failed;

  return (
    <g
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="cursor-pointer"
    >
      {/* Invisible wide hit target so hovering thin edges feels effortless */}
      <path d={edgePath} fill="none" stroke="transparent" strokeWidth={20} />

      {/* Main styled edge path */}
      <path
        id={pathId}
        d={edgePath}
        fill="none"
        strokeLinecap="round"
        markerEnd={markerEnd}
        className="velox-graph-edge-path"
        style={{
          stroke: strokeColor,
          strokeWidth: hovered ? model.strokeWidth + 0.8 : model.strokeWidth,
          strokeOpacity,
          strokeDasharray,
        }}
      />

      {/* Crimson flash overlay while a failed message pulse is in flight */}
      {hasFailedPulse && (
        <path
          d={edgePath}
          fill="none"
          stroke="#F43F5E"
          strokeWidth={model.strokeWidth + 2}
          strokeLinecap="round"
          className="velox-graph-edge-failed-flash pointer-events-none"
        />
      )}

      {/* Event-driven live message pulses (only mounted during ~1s flight; zero idle timers) */}
      {pulses.map((pulse) => {
        const isFail = pulse.status === "failed";
        const keyPoints = pulse.direction === "forward" ? "0;1" : "1;0";
        const haloColor = isFail ? "#F43F5E" : "var(--velox-accent)";
        const coreColor = isFail ? "#FFE4E6" : "var(--velox-accent-soft)";
        return (
          <g key={pulse.id} className="pointer-events-none">
            <circle r={isFail ? 7 : 8} fill={haloColor} fillOpacity={0.38}>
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
            <circle r={isFail ? 3.5 : 4} fill={coreColor}>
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

      {/* "auto" pill badge on inferred hierarchy edges, and rich hover tooltip */}
      {(isInferred || hovered) && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: "none",
              zIndex: hovered ? 40 : 10,
            }}
          >
            {isInferred && !hovered && (
              <span className="px-1.5 py-0.5 rounded-full bg-[var(--velox-surface)]/95 border border-[var(--velox-border-strong)] text-[9.5px] font-mono uppercase tracking-wide text-[var(--velox-ink-muted)] shadow-sm">
                {t("graph.edge.auto")}
              </span>
            )}

            {hovered && (
              <div className="w-[240px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] p-2.5 text-[11.5px] text-[var(--velox-ink)] space-y-1.5">
                <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--velox-border-subtle)]">
                  <span className="font-semibold text-[11px] text-[var(--velox-ink)] truncate">
                    {kindLabel}
                  </span>
                  {model.totalMessages > 0 && (
                    <span className="font-mono text-[10.5px] tabular-nums text-[var(--velox-accent-soft)] shrink-0">
                      {model.totalMessages}
                    </span>
                  )}
                </div>

                {model.totalMessages === 0 ? (
                  <div className="text-[11px] text-[var(--velox-ink-muted)]">
                    {t("graph.edge.noMessages")}
                  </div>
                ) : (
                  <div className="space-y-1 text-[11px]">
                    {fwdTotal > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--velox-ink-secondary)] truncate">
                          {sourceTitle} → {targetTitle}
                        </span>
                        <span className="font-mono tabular-nums shrink-0 text-[var(--velox-ink)]">
                          {model.forward.delivered}
                          {model.forward.failed > 0 && (
                            <span className="text-[var(--velox-danger-text)] ml-1">
                              ({t("graph.edge.failedCount", { count: model.forward.failed })})
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                    {revTotal > 0 && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--velox-ink-secondary)] truncate">
                          {targetTitle} → {sourceTitle}
                        </span>
                        <span className="font-mono tabular-nums shrink-0 text-[var(--velox-ink)]">
                          {model.reverse.delivered}
                          {model.reverse.failed > 0 && (
                            <span className="text-[var(--velox-danger-text)] ml-1">
                              ({t("graph.edge.failedCount", { count: model.reverse.failed })})
                            </span>
                          )}
                        </span>
                      </div>
                    )}

                    {model.lastPreview && (
                      <div className="pt-1 border-t border-[var(--velox-border-subtle)] space-y-0.5">
                        <div className="text-[10px] text-[var(--velox-ink-muted)]">
                          {t("graph.edge.lastMessage", {
                            time: formatRelativeTime(t, model.lastAt),
                          })}
                        </div>
                        <div className="text-[11px] text-[var(--velox-ink-secondary)] line-clamp-2 break-words">
                          {model.lastPreview}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </g>
  );
});
