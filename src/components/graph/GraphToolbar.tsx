import { memo, useEffect, useState } from "react";
import {
  Eye,
  EyeOff,
  LayoutGrid,
  Maximize2,
  Network,
  Trash2,
  X,
} from "lucide-react";
import { useT } from "../../i18n";

export interface GraphToolbarProps {
  sessionCount: number;
  leaderCount: number;
  standaloneCount: number;
  totalMessages: number;
  showStandalone: boolean;
  hasCustomPositions: boolean;
  hasHistory: boolean;
  onToggleStandalone: () => void;
  onFitView: () => void;
  onResetLayout: () => void;
  onClearHistory: () => Promise<boolean>;
  onClose: () => void;
}

const CONFIRM_RESET_MS = 4000;

export const GraphToolbar = memo(function GraphToolbar({
  sessionCount,
  leaderCount,
  standaloneCount,
  totalMessages,
  showStandalone,
  hasCustomPositions,
  hasHistory,
  onToggleStandalone,
  onFitView,
  onResetLayout,
  onClearHistory,
  onClose,
}: GraphToolbarProps) {
  const t = useT();
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), CONFIRM_RESET_MS);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const handleClearClick = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    void onClearHistory();
  };

  return (
    <div className="shrink-0 h-11 px-3.5 bg-[var(--velox-surface)]/95 border-b border-[var(--velox-border)] flex items-center justify-between gap-3 select-none z-20">
      {/* Left: Title, counts, and edge legend */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <Network className="w-4 h-4 text-[var(--velox-accent-soft)]" />
          <span className="text-[13px] font-semibold text-[var(--velox-ink)]">
            {t("graph.title")}
          </span>
        </div>

        <span className="hidden md:inline text-[11.5px] font-mono tabular-nums text-[var(--velox-ink-muted)] truncate">
          {t("graph.summary", {
            sessions: sessionCount,
            leaders: leaderCount,
            messages: totalMessages,
          })}
        </span>

        {/* Edge legend */}
        <div className="hidden xl:flex items-center gap-3 pl-3 ml-1 border-l border-[var(--velox-border-subtle)] text-[11px] text-[var(--velox-ink-muted)] shrink-0">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-[2px] rounded-full bg-[var(--velox-accent)]" />
            <span>{t("graph.legend.explicit")}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 border-t-2 border-dashed border-[var(--velox-accent-soft)]" />
            <span>{t("graph.legend.inferred")}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 border-t border-dotted border-[var(--velox-ink-muted)]" />
            <span>{t("graph.legend.traffic")}</span>
          </span>
        </div>
      </div>

      {/* Right: Graph controls */}
      <div className="flex items-center gap-1.5 shrink-0">
        {standaloneCount > 0 && (
          <button
            type="button"
            onClick={onToggleStandalone}
            title={t("graph.action.showStandalone.tooltip")}
            aria-pressed={showStandalone}
            className={`h-7 px-2.5 flex items-center gap-1.5 rounded-md border text-[11.5px] font-medium transition-colors cursor-pointer ${
              showStandalone
                ? "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)]"
                : "bg-[var(--velox-active)] border-[var(--velox-accent)]/40 text-[var(--velox-ink)]"
            }`}
          >
            {showStandalone ? (
              <Eye className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            ) : (
              <EyeOff className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
            )}
            <span className="hidden sm:inline">
              {t("graph.action.showStandalone", { count: standaloneCount })}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={onFitView}
          title={t("graph.action.fitView")}
          className="h-7 px-2.5 flex items-center gap-1.5 rounded-md bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-pill-border)] text-[11.5px] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] transition-colors cursor-pointer"
        >
          <Maximize2 className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
          <span className="hidden sm:inline">{t("graph.action.fitView")}</span>
        </button>

        <button
          type="button"
          onClick={onResetLayout}
          title={t("graph.action.autoLayout.tooltip")}
          className={`h-7 px-2.5 flex items-center gap-1.5 rounded-md border text-[11.5px] font-medium transition-colors cursor-pointer ${
            hasCustomPositions
              ? "bg-[var(--velox-accent)]/14 hover:bg-[var(--velox-accent)]/24 border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)]"
              : "bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)]"
          }`}
        >
          <LayoutGrid className="w-3.5 h-3.5" />
          <span className="hidden md:inline">{t("graph.action.autoLayout")}</span>
        </button>

        <button
          type="button"
          onClick={handleClearClick}
          disabled={!hasHistory && !confirmClear}
          title={t("graph.action.clearHistory.tooltip")}
          className={`h-7 px-2.5 flex items-center gap-1.5 rounded-md border text-[11.5px] font-medium transition-colors ${
            confirmClear
              ? "bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/45 text-[var(--velox-danger-text)] cursor-pointer"
              : hasHistory
                ? "bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] cursor-pointer"
                : "bg-transparent border-[var(--velox-border-subtle)] text-[var(--velox-ink-faint)] opacity-55 cursor-not-allowed"
          }`}
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">
            {confirmClear ? t("graph.action.clearHistoryConfirm") : t("graph.action.clearHistory")}
          </span>
        </button>

        <div className="w-px h-4 bg-[var(--velox-border-subtle)] mx-0.5" />

        <button
          type="button"
          onClick={onClose}
          title={t("graph.action.close")}
          aria-label={t("graph.action.close")}
          className="h-7 px-2 flex items-center gap-1.5 rounded-md hover:bg-[var(--velox-hover)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] text-[11.5px] transition-colors cursor-pointer"
        >
          <span className="velox-kbd hidden sm:inline-flex">Esc</span>
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});
