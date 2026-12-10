import { memo, useEffect, useRef, useState } from "react";
import {
  Maximize2,
  MoreHorizontal,
  Network,
  PanelBottom,
  PanelBottomClose,
  Trash2,
  X,
} from "lucide-react";
import { useT } from "../../i18n";

export interface GraphToolbarProps {
  teamCount: number;
  unaffiliatedCount: number;
  totalMessages: number;
  dockVisible: boolean;
  hasHistory: boolean;
  onFitView: () => void;
  onToggleDock: () => void;
  onClearHistory: () => Promise<boolean>;
  onClose: () => void;
}

const CONFIRM_RESET_MS = 4000;

export const GraphToolbar = memo(function GraphToolbar({
  teamCount,
  unaffiliatedCount,
  totalMessages,
  dockVisible,
  hasHistory,
  onFitView,
  onToggleDock,
  onClearHistory,
  onClose,
}: GraphToolbarProps) {
  const t = useT();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), CONFIRM_RESET_MS);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  useEffect(() => {
    if (!menuOpen) {
      setConfirmClear(false);
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  const handleClearClick = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    setMenuOpen(false);
    void onClearHistory();
  };

  const summaryText =
    teamCount === 1
      ? t("graph.summary.constellationOneTeam", {
          unaffiliated: unaffiliatedCount,
          messages: totalMessages,
        })
      : t("graph.summary.constellation", {
          teams: teamCount,
          unaffiliated: unaffiliatedCount,
          messages: totalMessages,
        });

  return (
    <div className="shrink-0 h-11 px-4 bg-[var(--velox-surface)]/92 border-b border-[var(--velox-border)] flex items-center justify-between gap-3 select-none z-30">
      {/* Left: Title & concise summary */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <Network className="w-4 h-4 text-[var(--velox-accent-soft)]" />
          <span className="text-[13px] font-semibold text-[var(--velox-ink)]">
            {t("graph.title")}
          </span>
        </div>

        <span className="hidden sm:inline text-[11.5px] text-[var(--velox-ink-muted)] truncate tabular-nums">
          {summaryText}
        </span>
      </div>

      {/* Right: Fit, dock toggle, overflow menu, close */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onFitView}
          title={t("graph.action.fitView")}
          className="h-7 px-2.5 flex items-center gap-1.5 rounded-md bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-pill-border)] text-[11.5px] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] transition-colors cursor-pointer"
        >
          <Maximize2 className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
          <span className="hidden sm:inline">{t("graph.action.fitView")}</span>
        </button>

        {unaffiliatedCount > 0 && (
          <button
            type="button"
            onClick={onToggleDock}
            title={dockVisible ? t("graph.action.hideDock") : t("graph.action.showDock")}
            aria-pressed={dockVisible}
            className={`h-7 px-2.5 flex items-center gap-1.5 rounded-md border text-[11.5px] font-medium transition-colors cursor-pointer ${
              dockVisible
                ? "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)]"
                : "bg-[var(--velox-active)] border-[var(--velox-accent)]/40 text-[var(--velox-ink)]"
            }`}
          >
            {dockVisible ? (
              <PanelBottomClose className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            ) : (
              <PanelBottom className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
            )}
            <span className="hidden md:inline">
              {dockVisible ? t("graph.action.hideDock") : t("graph.action.showDock")}
            </span>
          </button>
        )}

        {/* Overflow "⋯" menu */}
        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={t("graph.action.moreMenu")}
            aria-expanded={menuOpen}
            title={t("graph.action.moreMenu")}
            className={`h-7 w-7 flex items-center justify-center rounded-md border transition-colors cursor-pointer ${
              menuOpen
                ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/45 text-[var(--velox-ink)]"
                : "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)]"
            }`}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>

          {menuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-full mt-1.5 w-52 rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] p-1.5 z-50 animate-velox-pop-in"
            >
              <button
                type="button"
                onClick={handleClearClick}
                disabled={!hasHistory && !confirmClear}
                title={t("graph.action.clearHistory.tooltip")}
                className={`w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 text-left text-[12px] font-medium transition-colors ${
                  confirmClear
                    ? "bg-rose-500/20 hover:bg-rose-500/30 text-[var(--velox-danger-text)] cursor-pointer"
                    : hasHistory
                      ? "text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)] cursor-pointer"
                      : "text-[var(--velox-ink-faint)] opacity-55 cursor-not-allowed"
                }`}
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {confirmClear
                    ? t("graph.action.clearHistoryConfirm")
                    : t("graph.action.clearHistory")}
                </span>
              </button>
            </div>
          )}
        </div>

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
