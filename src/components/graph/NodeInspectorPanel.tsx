import { memo, useMemo } from "react";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Crown,
  Play,
  RotateCcw,
  Terminal,
  Unlink2,
  X,
} from "lucide-react";
import { useT, type MessageKey } from "../../i18n";
import type { AgentActivity } from "../../lib/agentActivity";
import type { GraphNodeModel } from "../../lib/sessionGraph";
import type { SessionGraphMessage, SessionRecord, SessionStatus } from "../../types/ipc";
import { AgentIcon } from "../icons/AgentIcons";
import { formatRelativeTime } from "./relativeTime";

export interface NodeInspectorPanelProps {
  node: GraphNodeModel;
  allNodes: readonly GraphNodeModel[];
  sessions: readonly SessionRecord[];
  recentMessages: readonly SessionGraphMessage[];
  activity: AgentActivity | null;
  onSelectNode: (sessionId: string) => void;
  onOpenTerminal: (sessionId: string) => void;
  onWakeSession: (sessionId: string) => void;
  onAssignLeader: (sessionId: string, leaderId: string | null) => Promise<void>;
  onResetLeader: (sessionId: string) => Promise<void>;
  onClose: () => void;
}

const STATUS_KEYS: Record<SessionStatus, MessageKey> = {
  running: "graph.status.running",
  starting: "graph.status.starting",
  idle: "graph.status.idle",
  blocked: "graph.status.blocked",
  sleeping: "graph.status.sleeping",
  exited: "graph.status.exited",
};

export const NodeInspectorPanel = memo(function NodeInspectorPanel({
  node,
  allNodes,
  sessions,
  recentMessages,
  activity,
  onSelectNode,
  onOpenTerminal,
  onWakeSession,
  onAssignLeader,
  onResetLeader,
  onClose,
}: NodeInspectorPanelProps) {
  const t = useT();
  const { session } = node;
  const isSleeping = session.status === "sleeping";
  const isExited = session.status === "exited";
  const isAwake = !isSleeping && !isExited;
  const isBlocked = isAwake && (activity === "blocked" || session.status === "blocked");
  const kind = session.activeAgent ?? session.agentKind;

  const sessionById = useMemo(
    () => new Map(sessions.map((s) => [s.id, s])),
    [sessions],
  );
  const nodeById = useMemo(
    () => new Map(allNodes.map((n) => [n.id, n])),
    [allNodes],
  );

  const leaderSession = node.leaderId ? (sessionById.get(node.leaderId) ?? null) : null;
  const vassalNodes = useMemo(
    () =>
      node.vassalIds
        .map((vid) => nodeById.get(vid))
        .filter((n): n is GraphNodeModel => n !== undefined),
    [node.vassalIds, nodeById],
  );

  const otherSessions = useMemo(
    () => sessions.filter((s) => s.id !== session.id),
    [sessions, session.id],
  );

  const relatedMessages = useMemo(
    () =>
      recentMessages
        .filter((m) => m.fromSessionId === session.id || m.toSessionId === session.id)
        .slice(0, 25),
    [recentMessages, session.id],
  );

  const isExplicitChoice = node.leaderSource === "explicit" || node.independent;

  return (
    <aside className="w-[320px] shrink-0 h-full bg-[var(--velox-surface)] border-l border-[var(--velox-border)] flex flex-col overflow-hidden animate-velox-slide-in z-20">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[var(--velox-border-subtle)] flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] flex items-center justify-center shrink-0">
            <AgentIcon kind={kind} className="w-4 h-4" active={isAwake} blocked={isBlocked} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <h3 className="text-[13.5px] font-semibold text-[var(--velox-ink)] truncate">
                {session.title}
              </h3>
              {node.isLeader && (
                <Crown className="w-3.5 h-3.5 text-[var(--velox-warning-text)] shrink-0" />
              )}
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-[var(--velox-ink-muted)]">
              <span className="font-mono">{session.id.slice(0, 8)}</span>
              <span>·</span>
              <span>
                {isBlocked
                  ? t("graph.activity.blocked")
                  : isAwake && activity === "working"
                    ? t("graph.activity.working")
                    : t(STATUS_KEYS[session.status])}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label={t("graph.panel.close")}
          className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Primary action buttons */}
      <div className="px-4 py-2.5 border-b border-[var(--velox-border-subtle)] flex items-center gap-2">
        <button
          type="button"
          onClick={() => onOpenTerminal(session.id)}
          className="flex-1 h-8 px-3 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[12px] font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
        >
          <Terminal className="w-3.5 h-3.5" />
          <span>{t("graph.panel.openTerminal")}</span>
        </button>

        {isSleeping && (
          <button
            type="button"
            onClick={() => onWakeSession(session.id)}
            className="h-8 px-3 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border-strong)] text-[var(--velox-ink)] text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
            <span>{t("graph.panel.wake")}</span>
          </button>
        )}
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
        {/* Hierarchy section */}
        <section className="space-y-2.5">
          <h4 className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--velox-ink-muted)]">
            {t("graph.panel.hierarchy")}
          </h4>

          {/* Current leader */}
          <div className="space-y-1">
            <div className="text-[11px] text-[var(--velox-ink-muted)]">
              {t("graph.panel.leader")}
            </div>
            {leaderSession ? (
              <button
                type="button"
                onClick={() => onSelectNode(leaderSession.id)}
                className="w-full px-2.5 py-2 rounded-lg bg-[var(--velox-card-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border-subtle)] flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <AgentIcon
                    kind={leaderSession.activeAgent ?? leaderSession.agentKind}
                    className="w-3.5 h-3.5 shrink-0"
                    active={leaderSession.status !== "sleeping" && leaderSession.status !== "exited"}
                  />
                  <span className="text-[12px] font-medium text-[var(--velox-ink)] truncate">
                    {leaderSession.title}
                  </span>
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--velox-tint)] text-[var(--velox-ink-soft)] shrink-0">
                  {node.leaderSource === "explicit"
                    ? t("graph.panel.sourceExplicit")
                    : t("graph.panel.sourceInferred")}
                </span>
              </button>
            ) : (
              <div className="px-2.5 py-2 rounded-lg bg-[var(--velox-canvas)]/50 border border-[var(--velox-border-subtle)] text-[12px] text-[var(--velox-ink-muted)]">
                {node.independent ? t("graph.panel.independent") : t("graph.panel.topLevel")}
              </div>
            )}
          </div>

          {/* Leader assignment controls */}
          <div className="space-y-1.5">
            {otherSessions.length > 0 && (
              <select
                aria-label={t("graph.panel.assignLeader")}
                value={node.leaderId ?? ""}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val) void onAssignLeader(session.id, val);
                }}
                className="w-full h-8 px-2.5 rounded-lg bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] text-[12px] text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)] cursor-pointer"
              >
                <option value="" disabled>
                  {t("graph.panel.assignLeader")}
                </option>
                {otherSessions.map((other) => (
                  <option key={other.id} value={other.id}>
                    {other.title} ({other.id.slice(0, 8)})
                  </option>
                ))}
              </select>
            )}

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={node.independent}
                onClick={() => void onAssignLeader(session.id, null)}
                className={`flex-1 h-7 px-2.5 rounded-md border text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
                  node.independent
                    ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/35 text-[var(--velox-ink-muted)] cursor-default"
                    : "bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] cursor-pointer"
                }`}
              >
                <Unlink2 className="w-3 h-3" />
                <span>{t("graph.panel.noLeader")}</span>
              </button>

              {isExplicitChoice && (
                <button
                  type="button"
                  onClick={() => void onResetLeader(session.id)}
                  className="flex-1 h-7 px-2.5 rounded-md bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-pill-border)] text-[11.5px] font-medium text-[var(--velox-accent-soft)] hover:text-[var(--velox-ink)] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{t("graph.panel.automatic")}</span>
                </button>
              )}
            </div>
          </div>

          {/* Vassals */}
          <div className="space-y-1 pt-1">
            <div className="text-[11px] text-[var(--velox-ink-muted)]">
              {t("graph.panel.vassals", { count: vassalNodes.length })}
            </div>
            {vassalNodes.length === 0 ? (
              <div className="text-[11.5px] text-[var(--velox-ink-faint)]">
                {t("graph.panel.noVassals")}
              </div>
            ) : (
              <div className="space-y-1">
                {vassalNodes.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => onSelectNode(v.id)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--velox-card-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border-subtle)] flex items-center justify-between gap-2 text-left cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <AgentIcon
                        kind={v.session.activeAgent ?? v.session.agentKind}
                        className="w-3.5 h-3.5 shrink-0"
                        active={v.session.status !== "sleeping" && v.session.status !== "exited"}
                      />
                      <span className="text-[12px] text-[var(--velox-ink)] truncate">
                        {v.session.title}
                      </span>
                    </span>
                    <span className="text-[10px] font-mono text-[var(--velox-ink-muted)] shrink-0">
                      {v.leaderSource === "explicit"
                        ? t("graph.panel.sourceExplicit")
                        : t("graph.panel.sourceInferred")}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Message traffic summary */}
        <section className="space-y-2 pt-2 border-t border-[var(--velox-border-subtle)]">
          <h4 className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--velox-ink-muted)]">
            {t("graph.panel.traffic")}
          </h4>
          <div className="grid grid-cols-2 gap-2">
            <div className="px-2.5 py-2 rounded-lg bg-[var(--velox-card-bg)] border border-[var(--velox-border-subtle)]">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--velox-ink-muted)]">
                <ArrowUpRight className="w-3 h-3" />
                <span>{t("graph.panel.sent")}</span>
              </div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-[14px] font-semibold font-mono tabular-nums text-[var(--velox-ink)]">
                  {node.sentDelivered}
                </span>
                {node.sentFailed > 0 && (
                  <span className="text-[10.5px] text-[var(--velox-danger-text)]">
                    {t("graph.panel.failedShort", { count: node.sentFailed })}
                  </span>
                )}
              </div>
            </div>
            <div className="px-2.5 py-2 rounded-lg bg-[var(--velox-card-bg)] border border-[var(--velox-border-subtle)]">
              <div className="flex items-center gap-1 text-[10.5px] text-[var(--velox-ink-muted)]">
                <ArrowDownLeft className="w-3 h-3" />
                <span>{t("graph.panel.received")}</span>
              </div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-[14px] font-semibold font-mono tabular-nums text-[var(--velox-ink)]">
                  {node.receivedDelivered}
                </span>
                {node.receivedFailed > 0 && (
                  <span className="text-[10.5px] text-[var(--velox-danger-text)]">
                    {t("graph.panel.failedShort", { count: node.receivedFailed })}
                  </span>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Recent messages */}
        <section className="space-y-2 pt-2 border-t border-[var(--velox-border-subtle)]">
          <h4 className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--velox-ink-muted)]">
            {t("graph.panel.recent")}
          </h4>
          {relatedMessages.length === 0 ? (
            <div className="text-[11.5px] text-[var(--velox-ink-faint)]">
              {t("graph.panel.noRecent")}
            </div>
          ) : (
            <div className="space-y-1.5">
              {relatedMessages.map((msg) => {
                const outgoing = msg.fromSessionId === session.id;
                const peerId = outgoing ? msg.toSessionId : msg.fromSessionId;
                const peerTitle = sessionById.get(peerId)?.title ?? peerId.slice(0, 8);
                const failed = msg.status === "failed";
                return (
                  <div
                    key={msg.id}
                    className="px-2.5 py-2 rounded-lg bg-[var(--velox-card-bg)] border border-[var(--velox-border-subtle)] space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          if (nodeById.has(peerId)) onSelectNode(peerId);
                        }}
                        className="flex items-center gap-1 font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] truncate cursor-pointer"
                      >
                        {outgoing ? (
                          <ArrowUpRight className="w-3 h-3 text-[var(--velox-accent-soft)] shrink-0" />
                        ) : (
                          <ArrowDownLeft className="w-3 h-3 text-[var(--velox-success-text)] shrink-0" />
                        )}
                        <span className="truncate">{peerTitle}</span>
                      </button>

                      <div className="flex items-center gap-1 shrink-0 text-[10px] text-[var(--velox-ink-muted)]">
                        {failed ? (
                          <span
                            title={t("graph.panel.msgStatusFailed")}
                            className="text-[var(--velox-danger-text)]"
                          >
                            <AlertCircle className="w-3 h-3" />
                          </span>
                        ) : (
                          <span
                            title={t("graph.panel.msgStatusDelivered")}
                            className="text-[var(--velox-success-text)]"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                          </span>
                        )}
                        <span>{formatRelativeTime(t, msg.at)}</span>
                      </div>
                    </div>
                    {msg.preview && (
                      <p className="text-[11.5px] text-[var(--velox-ink)] leading-snug line-clamp-2 break-words">
                        {msg.preview}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
});
