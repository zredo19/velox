import { memo, useMemo } from "react";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Crown,
  Moon,
  Play,
  Terminal,
  Unlink2,
  X,
} from "lucide-react";
import { useT, type MessageKey } from "../../i18n";
import type { AgentActivity } from "../../lib/agentActivity";
import type { GraphNodeModel } from "../../lib/sessionGraph";
import type { LeaderSource, SessionGraphMessage, SessionRecord, SessionStatus } from "../../types/ipc";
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
  onConfirmLeader: (sessionId: string, leaderId: string) => Promise<void>;
  onStopReporting: (sessionId: string, source: LeaderSource | null) => Promise<void>;
  onOpenLeaderPicker?: (leaderId: string, anchor: { x: number; y: number }) => void;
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

const AGENT_RING_COLOR: Record<string, string> = {
  claude: "var(--velox-agent-claude)",
  agy: "var(--velox-agent-agy)",
  codex: "var(--velox-agent-codex)",
  opencode: "var(--velox-agent-opencode)",
  shell: "var(--velox-agent-shell)",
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
  onConfirmLeader,
  onStopReporting,
  onOpenLeaderPicker,
  onClose,
}: NodeInspectorPanelProps) {
  const t = useT();
  const { session } = node;
  const isSleeping = session.status === "sleeping";
  const isExited = session.status === "exited";
  const isAwake = !isSleeping && !isExited;
  const isWorking = isAwake && activity === "working";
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

  const relatedMessages = useMemo(
    () =>
      recentMessages
        .filter((m) => m.fromSessionId === session.id || m.toSessionId === session.id)
        .slice(0, 25),
    [recentMessages, session.id],
  );

  const statusText = isBlocked
    ? t("graph.activity.blocked")
    : isWorking
      ? t("graph.activity.working")
      : isAwake && activity === "idle"
        ? t("graph.activity.idle")
        : t(STATUS_KEYS[session.status]);

  const ringColor = isBlocked
    ? "#F59E0B"
    : isSleeping || isExited
      ? "var(--velox-border-strong)"
      : (AGENT_RING_COLOR[kind] ?? "var(--velox-accent)");

  const handleOpenPickerFromButton = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!onOpenLeaderPicker) return;
    const rect = e.currentTarget.getBoundingClientRect();
    onOpenLeaderPicker(session.id, {
      x: Math.round(rect.left),
      y: Math.round(rect.bottom + 6),
    });
  };

  return (
    <aside className="w-[312px] shrink-0 h-full bg-[var(--velox-surface)] border-l border-[var(--velox-border)] flex flex-col overflow-hidden animate-velox-slide-in z-20">
      {/* Header with large circular avatar */}
      <div className="px-4 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-start justify-between gap-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative shrink-0">
            <div
              className={`w-12 h-12 rounded-full bg-[var(--velox-card-bg)] flex items-center justify-center ${
                isSleeping || isExited ? "opacity-60 grayscale-[45%]" : ""
              }`}
              style={{
                border: `2px solid ${ringColor}`,
                boxShadow: isAwake
                  ? `0 0 14px color-mix(in srgb, ${ringColor} 32%, transparent)`
                  : undefined,
              }}
            >
              <AgentIcon kind={kind} className="w-6 h-6" active={isAwake} blocked={isBlocked} />
            </div>
            {node.isLeader && (
              <span className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-5 h-5 rounded-full bg-[var(--velox-elevated)] border border-amber-500/45 flex items-center justify-center shadow-sm">
                <Crown className="w-3 h-3 text-[var(--velox-warning-text)]" />
              </span>
            )}
            {isSleeping && (
              <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] flex items-center justify-center">
                <Moon className="w-2.5 h-2.5 text-[var(--velox-ink-muted)]" />
              </span>
            )}
          </div>

          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold text-[var(--velox-ink)] truncate leading-tight">
              {session.title}
            </h3>
            <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[var(--velox-ink-muted)]">
              <span className="truncate">{node.workspaceName}</span>
              <span>·</span>
              <span className="shrink-0">{statusText}</span>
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

      {/* Primary actions */}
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
      <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4">
        {/* Human-language Team section */}
        <section className="space-y-3">
          <h4 className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--velox-ink-muted)]">
            {t("graph.panel.team")}
          </h4>

          {/* Reports to leader (for vassals and sub-leaders) */}
          {leaderSession && (
            <div className="rounded-xl bg-[var(--velox-card-bg)] border border-[var(--velox-border-subtle)] p-2.5 space-y-2">
              <button
                type="button"
                onClick={() => onSelectNode(leaderSession.id)}
                className="w-full flex items-center gap-2 text-left group cursor-pointer"
              >
                <AgentIcon
                  kind={leaderSession.activeAgent ?? leaderSession.agentKind}
                  className="w-4 h-4 shrink-0"
                  active={leaderSession.status !== "sleeping" && leaderSession.status !== "exited"}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-medium text-[var(--velox-ink)] group-hover:text-[var(--velox-accent-soft)] truncate transition-colors">
                    {t("graph.panel.reportsTo", { leader: leaderSession.title })}
                  </div>
                  {node.leaderSource === "inferred" && (
                    <div className="text-[10.5px] text-[var(--velox-ink-muted)]">
                      {t("graph.panel.detectedFromMessages")}
                    </div>
                  )}
                </div>
              </button>

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {node.leaderSource === "inferred" && (
                  <button
                    type="button"
                    onClick={() => void onConfirmLeader(session.id, leaderSession.id)}
                    className="flex-1 min-w-[100px] min-h-7 py-1 px-2.5 rounded-md bg-[var(--velox-accent)]/16 hover:bg-[var(--velox-accent)]/26 border border-[var(--velox-accent)]/35 text-[11.5px] font-medium text-[var(--velox-accent-soft)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
                  >
                    <Check className="w-3 h-3 shrink-0" />
                    <span>{t("graph.panel.confirmLeader")}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void onStopReporting(session.id, node.leaderSource)}
                  className="flex-1 min-w-[126px] min-h-7 py-1 px-2.5 rounded-md bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-pill-border)] text-[11.5px] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
                >
                  <Unlink2 className="w-3 h-3 shrink-0" />
                  <span>{t("graph.panel.stopReporting")}</span>
                </button>
              </div>
            </div>
          )}

          {/* Leads vassals (for leaders and sub-leaders) */}
          {vassalNodes.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--velox-ink)]">
                  {vassalNodes.length === 1
                    ? t("graph.panel.leadsCountOne")
                    : t("graph.panel.leadsCountMany", { count: vassalNodes.length })}
                </span>
              </div>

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
                    {v.leaderSource === "inferred" && (
                      <span className="text-[10px] text-[var(--velox-ink-muted)] shrink-0">
                        {t("graph.panel.detectedFromMessages")}
                      </span>
                    )}
                  </button>
                ))}
              </div>

              {onOpenLeaderPicker && (
                <button
                  type="button"
                  onClick={handleOpenPickerFromButton}
                  className="w-full h-8 px-3 rounded-lg bg-amber-500/14 hover:bg-amber-500/24 border border-amber-500/35 text-[var(--velox-warning-text)] text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Crown className="w-3.5 h-3.5" />
                  <span>{t("graph.panel.chooseVassals")}</span>
                </button>
              )}
            </div>
          )}

          {/* No team yet (neither leader nor vassal) */}
          {!leaderSession && vassalNodes.length === 0 && (
            <div className="space-y-2.5">
              <div className="px-3 py-2 rounded-lg bg-[var(--velox-card-bg)] border border-[var(--velox-border-subtle)] text-[12px] text-[var(--velox-ink-muted)]">
                {t("graph.panel.noTeam")}
              </div>

              {onOpenLeaderPicker && (
                <button
                  type="button"
                  onClick={handleOpenPickerFromButton}
                  className="w-full h-8 px-3 rounded-lg bg-amber-500/14 hover:bg-amber-500/24 border border-amber-500/35 text-[var(--velox-warning-text)] text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Crown className="w-3.5 h-3.5" />
                  <span>{t("graph.panel.makeLeader")}</span>
                </button>
              )}
            </div>
          )}

          {/* Vassal that is not yet a sub-leader can still pick its own vassals via crown */}
          {leaderSession && vassalNodes.length === 0 && onOpenLeaderPicker && (
            <button
              type="button"
              onClick={handleOpenPickerFromButton}
              className="w-full h-8 px-3 rounded-lg bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Crown className="w-3.5 h-3.5 text-[var(--velox-warning-text)]" />
              <span>{t("graph.panel.chooseVassals")}</span>
            </button>
          )}
        </section>

        {/* Recent messages */}
        <section className="space-y-2 pt-2.5 border-t border-[var(--velox-border-subtle)]">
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
