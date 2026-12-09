import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Crown, Moon, Unlink2 } from "lucide-react";
import { useT, type MessageKey } from "../../i18n";
import type { AgentActivity } from "../../lib/agentActivity";
import { NODE_HEIGHT, NODE_WIDTH, type GraphNodeModel } from "../../lib/sessionGraph";
import type { SessionStatus } from "../../types/ipc";
import { AgentIcon } from "../icons/AgentIcons";

export interface SessionFlowNodeData extends Record<string, unknown> {
  model: GraphNodeModel;
  activity: AgentActivity | null;
  isActiveSession: boolean;
  isSelected: boolean;
  isQueued: boolean;
  isFailed: boolean;
  isDropTarget: boolean;
}

export type SessionFlowNode = Node<SessionFlowNodeData, "session">;

const STATUS_KEYS: Record<SessionStatus, MessageKey> = {
  running: "graph.status.running",
  starting: "graph.status.starting",
  idle: "graph.status.idle",
  blocked: "graph.status.blocked",
  sleeping: "graph.status.sleeping",
  exited: "graph.status.exited",
};

export const SessionNode = memo(function SessionNode({ data }: NodeProps<SessionFlowNode>) {
  const t = useT();
  const {
    model,
    activity,
    isActiveSession,
    isSelected,
    isQueued,
    isFailed,
    isDropTarget,
  } = data;
  const { session, isLeader, vassalIds, independent } = model;

  const isSleeping = session.status === "sleeping";
  const isExited = session.status === "exited";
  const isAwake = !isSleeping && !isExited;
  const isWorking = isAwake && activity === "working";
  const isBlocked = isAwake && (activity === "blocked" || session.status === "blocked");
  const kind = session.activeAgent ?? session.agentKind;
  const shortId = session.id.slice(0, 8);
  const totalMsgs =
    model.sentDelivered + model.sentFailed + model.receivedDelivered + model.receivedFailed;

  const leaderTooltip =
    vassalIds.length === 1
      ? t("graph.node.leaderTooltipOne")
      : t("graph.node.leaderTooltipMany", { count: vassalIds.length });

  let statusColorClass = "bg-[var(--velox-ink-faint)]";
  let statusTextClass = "text-[var(--velox-ink-muted)]";
  let statusLabel = t(STATUS_KEYS[session.status]);

  if (isBlocked) {
    statusColorClass = "bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.7)]";
    statusTextClass = "text-[var(--velox-danger-text)]";
    statusLabel = t("graph.activity.blocked");
  } else if (isWorking) {
    statusColorClass = "bg-[var(--velox-accent)] shadow-[0_0_6px_var(--velox-accent)]";
    statusTextClass = "text-[var(--velox-accent-soft)]";
    statusLabel = t("graph.activity.working");
  } else if (isAwake) {
    statusColorClass = "bg-emerald-500";
    statusTextClass = "text-[var(--velox-success-text)]";
    statusLabel = activity === "idle" ? t("graph.activity.idle") : t(STATUS_KEYS[session.status]);
  }

  return (
    <div
      style={{ width: NODE_WIDTH, minHeight: NODE_HEIGHT }}
      className={`relative rounded-xl select-none cursor-grab active:cursor-grabbing ${
        isDropTarget ? "scale-[1.03] z-20" : ""
      }`}
    >
      {/* Hidden connection handles on all four sides for clean hierarchy & peer routing */}
      <Handle id="top" type="target" position={Position.Top} />
      <Handle id="bottom" type="source" position={Position.Bottom} />
      <Handle id="left-target" type="target" position={Position.Left} />
      <Handle id="left-source" type="source" position={Position.Left} />
      <Handle id="right-target" type="target" position={Position.Right} />
      <Handle id="right-source" type="source" position={Position.Right} />

      {/* Floating drop-target banner while dragging another session over this node */}
      {isDropTarget && (
        <div className="pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap px-2.5 py-1 rounded-full bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] text-[11px] font-semibold shadow-[var(--velox-shadow-popover)] z-30">
          {t("graph.node.dropHint", { title: session.title })}
        </div>
      )}

      {/* Floating queued / waking pill while a message is waiting to be delivered */}
      {isQueued && !isDropTarget && (
        <div className="pointer-events-none absolute -top-7 right-2 whitespace-nowrap px-2 py-0.5 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-accent)]/50 text-[var(--velox-accent-soft)] text-[10.5px] font-medium shadow-[var(--velox-shadow-popover)] z-20">
          {t("graph.node.queued")}
        </div>
      )}

      <div
        className={`velox-graph-card relative h-full w-full rounded-xl overflow-hidden px-3 py-2.5 flex flex-col justify-between gap-2 ${
          isLeader ? "velox-graph-card-leader" : ""
        } ${isSleeping ? "opacity-60" : isExited ? "opacity-50 grayscale-[35%]" : ""} ${
          isQueued ? "velox-graph-queued-ring" : ""
        } ${isFailed ? "velox-graph-failed-flash" : ""}`}
        style={{
          outline: isDropTarget
            ? "2px dashed var(--velox-accent)"
            : isSelected
              ? "2px solid var(--velox-accent)"
              : isActiveSession
                ? "1.5px solid color-mix(in srgb, var(--velox-accent) 65%, transparent)"
                : undefined,
          outlineOffset: isDropTarget ? 3 : isSelected ? 1 : 0,
        }}
      >
        {/* Top accent stripe on leader cards */}
        {isLeader && (
          <div
            className="pointer-events-none absolute inset-x-0 top-0 h-[2.5px]"
            style={{
              background:
                "linear-gradient(90deg, var(--velox-accent), color-mix(in srgb, var(--velox-accent-soft) 70%, transparent))",
            }}
          />
        )}

        {/* Row 1: Agent icon + title + leader crown / active badge */}
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)] flex items-center justify-center shrink-0">
              <AgentIcon
                kind={kind}
                className="w-4 h-4"
                active={isAwake}
                blocked={isBlocked}
              />
            </div>
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold text-[var(--velox-ink)] truncate leading-tight">
                {session.title}
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-[10.5px] font-mono text-[var(--velox-ink-muted)] leading-none">
                  {shortId}
                </span>
                {session.profile && (
                  <span className="text-[9.5px] px-1 py-0.2 rounded bg-[var(--velox-tint)] text-[var(--velox-ink-soft)] leading-none">
                    {session.profile}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {isLeader && (
              <span
                title={leaderTooltip}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/16 border border-amber-500/35 text-[var(--velox-warning-text)] text-[10.5px] font-semibold tabular-nums"
              >
                <Crown className="w-3 h-3 shrink-0" />
                <span>{vassalIds.length}</span>
              </span>
            )}
            {isActiveSession && (
              <span className="px-1.5 py-0.5 rounded-md bg-[var(--velox-accent)]/16 border border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)] text-[10px] font-medium">
                {t("graph.node.active")}
              </span>
            )}
          </div>
        </div>

        {/* Row 2: Status & live activity + independent marker / message count */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--velox-border-subtle)] text-[11px]">
          <div className="flex items-center gap-1.5 min-w-0">
            {isSleeping ? (
              <Moon className="w-3 h-3 text-[var(--velox-ink-muted)] shrink-0" />
            ) : (
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusColorClass}`} />
            )}
            <span className={`truncate font-medium ${statusTextClass}`}>{statusLabel}</span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 text-[10.5px] font-mono tabular-nums text-[var(--velox-ink-muted)]">
            {independent && !isLeader && (
              <span
                title={t("graph.node.independent")}
                className="inline-flex items-center text-[var(--velox-ink-faint)]"
              >
                <Unlink2 className="w-3 h-3" />
              </span>
            )}
            {totalMsgs > 0 && <span>{totalMsgs}</span>}
          </div>
        </div>
      </div>
    </div>
  );
});
