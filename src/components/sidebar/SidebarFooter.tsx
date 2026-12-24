import { memo, useMemo, useState } from "react";
import { ArrowRight, ChevronRight, Moon, X } from "lucide-react";
import type { AgentKind, LocalMessageEvent } from "../../types/ipc";
import { useT } from "../../i18n";
import { summarizeLocalMessages } from "../../lib/sidebarFooterState";
import { AgentCrew } from "../icons/AgentCrew";
import { Badge, IconButton } from "../ui";

export interface SidebarFooterProps {
  localMessages: LocalMessageEvent[];
  totalAwakeCount: number;
  showAgentCrew: boolean;
  onSelectSession: (id: string) => void;
  onDismissLocalMessage?: (id: string) => void;
  onSleepIdleSessions: () => void;
  onLaunchAgentKind?: (kind: AgentKind) => void;
}

/**
 * Compact sidebar footer (Lane T):
 * - Inter-session messages collapse to a single summary row by default so they never steal list height.
 * - On short viewports (<= 800px tall), Hibernate folds next to the AgentCrew as a single icon button.
 */
export const SidebarFooter = memo(function SidebarFooter({
  localMessages,
  totalAwakeCount,
  showAgentCrew,
  onSelectSession,
  onDismissLocalMessage,
  onSleepIdleSessions,
  onLaunchAgentKind,
}: SidebarFooterProps) {
  const t = useT();
  const [messagesExpanded, setMessagesExpanded] = useState(false);

  const summary = useMemo(() => summarizeLocalMessages(localMessages), [localMessages]);
  const showHibernate = totalAwakeCount > 1;

  const summaryDotClass =
    summary.tone === "danger"
      ? "bg-[var(--velox-danger)]"
      : summary.tone === "warning"
        ? "bg-[var(--velox-warning)] velox-dot-pulse"
        : "bg-[var(--velox-success)]";

  const summaryLabel =
    summary.failed > 0
      ? t("sidebar.msg.summaryFailedMany", { count: summary.total, failed: summary.failed })
      : summary.queued > 0
        ? summary.total === 1
          ? t("sidebar.msg.summaryQueuedOne")
          : t("sidebar.msg.summaryQueuedMany", { count: summary.total, queued: summary.queued })
        : summary.total === 1
          ? t("sidebar.msg.summaryOne")
          : t("sidebar.msg.summaryMany", { count: summary.total });

  return (
    <div className="velox-sidebar-footer-zone shrink-0">
      {localMessages.length > 0 && (
        <div
          aria-live="polite"
          className="px-2 py-1.5 border-b border-[var(--velox-border-subtle)]"
        >
          <button
            type="button"
            aria-expanded={messagesExpanded}
            aria-label={t("sidebar.msg.toggleAria")}
            onClick={() => setMessagesExpanded((v) => !v)}
            className="w-full h-7 px-2.5 rounded-[9px] bg-[var(--velox-elevated)]/90 hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] flex items-center gap-1.5 text-[length:var(--velox-text-xs)] text-[var(--velox-ink)] transition-[background-color,border-color] duration-[var(--velox-dur-fast)] cursor-pointer"
          >
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${summaryDotClass}`} />
            <span className="flex-1 min-w-0 truncate text-left font-medium">{summaryLabel}</span>
            <ChevronRight
              className={`w-3.5 h-3.5 shrink-0 text-[var(--velox-ink-muted)] transition-transform duration-150 ease-[var(--velox-ease-out)] ${
                messagesExpanded ? "rotate-90" : "rotate-0"
              }`}
            />
          </button>

          {messagesExpanded && (
            <div className="mt-1.5 max-h-[168px] overflow-y-auto space-y-1.5">
              {localMessages.map((msg) => {
                const dotClass =
                  msg.status === "delivered"
                    ? "bg-[var(--velox-success)]"
                    : msg.status === "queued"
                      ? "bg-[var(--velox-warning)] velox-dot-pulse"
                      : "bg-[var(--velox-danger)]";
                const statusLabel =
                  msg.status === "queued"
                    ? msg.wokeUp
                      ? t("sidebar.msg.waking")
                      : t("sidebar.msg.queued")
                    : msg.status === "failed"
                      ? t("sidebar.msg.failed")
                      : null;

                return (
                  <div
                    key={msg.id}
                    role="status"
                    title={
                      msg.preview
                        ? `${msg.fromTitle} → ${msg.toTitle}: ${msg.preview}`
                        : `${msg.fromTitle} → ${msg.toTitle}`
                    }
                    className="group flex items-start gap-1.5 px-2 py-1.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-elevated)] border border-[var(--velox-border)] shadow-sm text-[length:var(--velox-text-xs)] animate-velox-pop-in"
                  >
                    <span className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
                    <button
                      type="button"
                      onClick={() => onSelectSession(msg.toSessionId)}
                      className="flex-1 min-w-0 text-left text-[var(--velox-ink)] hover:text-[var(--velox-accent-text,var(--velox-accent-soft))] transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="truncate font-medium flex-1 min-w-0">{msg.fromTitle}</span>
                        {statusLabel && (
                          <Badge tone={msg.status === "failed" ? "danger" : "warning"} size="xs">
                            {statusLabel}
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-1 min-w-0 text-[var(--velox-ink-secondary)] mt-0.5">
                        <ArrowRight className="w-3 h-3 shrink-0 text-[var(--velox-accent-text,var(--velox-accent-soft))]" />
                        <span className="truncate">{msg.toTitle}</span>
                      </div>
                      {msg.preview && (
                        <div className="truncate text-[10.5px] font-mono text-[var(--velox-ink-muted)] mt-0.5">
                          {msg.preview}
                        </div>
                      )}
                    </button>
                    {onDismissLocalMessage && (
                      <IconButton
                        size="sm"
                        label={t("sidebar.msg.dismiss")}
                        onClick={() => onDismissLocalMessage(msg.id)}
                        className="!h-5 !w-5 opacity-70 group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <X className="w-3 h-3" />
                      </IconButton>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showHibernate && (
        <div
          className={`px-2.5 py-2 ${
            showAgentCrew ? "velox-sidebar-hibernate-full" : ""
          }`}
        >
          <button
            type="button"
            onClick={onSleepIdleSessions}
            title={t("keepAwake.sleepIdle.tooltip")} // == Lane S ==
            className="w-full h-8 px-2.5 rounded-[10px] inline-flex items-center justify-center gap-1.5 text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] bg-[var(--velox-tint-subtle)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border-subtle)] hover:border-[var(--velox-accent)]/35 active:scale-[0.985] transition-[color,background-color,border-color,transform] duration-[var(--velox-dur-fast)] cursor-pointer"
          >
            <Moon className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{t("sidebar.sleepIdle")}</span>
          </button>
        </div>
      )}

      {showAgentCrew && (
        <div
          className={
            showHibernate
              ? "velox-sidebar-crew-row flex items-center"
              : undefined
          }
        >
          <AgentCrew
            onCritterClick={onLaunchAgentKind}
            className={showHibernate ? "flex-1 min-w-0" : undefined}
          />
          {showHibernate && (
            <div className="velox-sidebar-hibernate-compact hidden pr-2 shrink-0">
              <IconButton
                size="md"
                label={t("sidebar.sleepIdle")}
                title={t("keepAwake.sleepIdle.tooltip")} // == Lane S ==
                onClick={onSleepIdleSessions}
              >
                <Moon className="w-3.5 h-3.5" />
              </IconButton>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
