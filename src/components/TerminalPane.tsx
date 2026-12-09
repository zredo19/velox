import { lazy, memo, Suspense, useCallback, useEffect, useRef } from "react";
import { Folder, Moon, Play, Sparkles } from "lucide-react";
import { useT } from "../i18n";
import { getFolderBasename } from "../lib/workspaces";
import type { SessionRecord } from "../types/ipc";
import { AgentIcon } from "./icons/AgentIcons";
import type { AgentTheme } from "../themes/types";
import type { ReportActivity } from "../lib/useAgentActivity";

const LiveTerminalPane = lazy(() => import("./LiveTerminalPane"));

export interface TerminalPaneProps {
  session: SessionRecord;
  /** On screen (the single view, or one of the split panes). */
  isVisible: boolean;
  /** Has the focus: keyboard, paste and file drops go here. Implies visible. */
  isActive: boolean;
  /** Shown as one pane of the split view: the sleeping card gets smaller. */
  compact?: boolean;
  fontFamily: string;
  fontSize: number;
  theme: AgentTheme;
  clearTrigger?: number;
  onActivity: ReportActivity;
  onWake: (id: string, cols: number, rows: number) => void;
}

// Memoized: App re-renders on every telemetry tick, and every pane re-rendering with it is
// wasted work. Props are stable (themes are shared objects, callbacks are memoized).
export const TerminalPane = memo(function TerminalPane({
  session,
  isVisible,
  isActive,
  compact = false,
  fontFamily,
  fontSize,
  theme,
  clearTrigger = 0,
  onActivity,
  onWake,
}: TerminalPaneProps) {
  const t = useT();
  const sleepRootRef = useRef<HTMLDivElement | null>(null);

  const isAsleep = session.status === "sleeping" || session.status === "exited";
  const effectiveKind = session.activeAgent ?? session.agentKind;

  const handleWake = useCallback(() => {
    const el = sleepRootRef.current;
    let cols = 120;
    let rows = 34;
    if (el && el.clientWidth > 120 && el.clientHeight > 120) {
      const approxCellW = Math.max(6, fontSize * 0.62);
      const approxCellH = Math.max(12, fontSize * 1.24);
      cols = Math.max(40, Math.floor((el.clientWidth - 28) / approxCellW));
      rows = Math.max(12, Math.floor((el.clientHeight - 20) / approxCellH));
    }
    onWake(session.id, cols, rows);
  }, [session.id, fontSize, onWake]);

  // Focus the sleeping session card so its advertised "Press Enter" shortcut works immediately
  useEffect(() => {
    if (!isActive || !isAsleep) return;
    const activeEl = document.activeElement;
    const modalOpen = Boolean(document.querySelector('[role="dialog"]'));
    const inTextField =
      activeEl instanceof HTMLInputElement ||
      activeEl instanceof HTMLTextAreaElement;
    if (!modalOpen && !inTextField) {
      sleepRootRef.current?.focus();
    }
  }, [isActive, isAsleep, session.id]);

  if (isAsleep) {
    if (!isVisible) return null;

    return (
      <div
        ref={sleepRootRef}
        className={`relative z-10 h-full w-full bg-[var(--velox-canvas)] flex items-center justify-center outline-none velox-chrome-transition ${
          compact ? "p-3 overflow-auto" : "p-6"
        }`}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            handleWake();
          }
        }}
      >
        {/* Soft ambient radial wash behind sleeping card */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-60"
          style={{
            background:
              "radial-gradient(circle 420px at 50% 45%, color-mix(in srgb, var(--velox-accent) 12%, transparent), transparent 70%)",
          }}
        />

        <div
          className={`relative w-full rounded-2xl bg-[var(--velox-modal-bg)]/95 border border-[var(--velox-border)] text-center shadow-[var(--velox-shadow-modal)] animate-velox-pop-in ${
            compact ? "max-w-[320px] p-5" : "max-w-[400px] p-7"
          }`}
        >
          <div
            className={`relative mx-auto rounded-2xl bg-[var(--velox-canvas)] border border-[var(--velox-border)] flex items-center justify-center shadow-inner ${
              compact ? "w-10 h-10" : "w-13 h-13"
            }`}
          >
            <AgentIcon
              kind={effectiveKind}
              className={compact ? "w-5 h-5" : "w-6 h-6"}
              active={false}
            />
            <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] flex items-center justify-center">
              <Moon className="w-2.5 h-2.5 text-[var(--velox-accent-soft)]" />
            </span>
          </div>

          <h3
            className={`font-medium text-[var(--velox-ink)] truncate ${
              compact ? "mt-3 text-[14.5px]" : "mt-4 text-[16.5px]"
            }`}
          >
            {session.title}
          </h3>
          <p
            title={session.cwd}
            className="mt-1 inline-flex items-center gap-1.5 text-[12px] font-mono text-[var(--velox-ink-soft)] max-w-full"
          >
            <Folder className="w-3 h-3 shrink-0 text-[var(--velox-ink-muted)]" />
            <span className="truncate">{getFolderBasename(session.cwd)}</span>
          </p>

          <div className={`${compact ? "mt-2.5" : "mt-3.5"} inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-subtle)] text-[11.5px] font-mono tabular-nums text-[var(--velox-ink-secondary)]`}>
            <Sparkles className="w-3 h-3 text-[var(--velox-accent-soft)]" />
            <span>{t("terminal.hibernated")}</span>
          </div>

          <button
            type="button"
            onClick={handleWake}
            className={`velox-accent-btn ${compact ? "mt-4 h-9" : "mt-5 h-10"} w-full px-4 rounded-xl bg-[var(--velox-accent)]/18 hover:bg-[var(--velox-accent)]/28 active:scale-[0.985] text-[var(--velox-accent-soft)] border border-[var(--velox-accent)]/35 hover:border-[var(--velox-accent)]/55 text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer shadow-[0_8px_24px_-12px_var(--velox-accent)]`}
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{t("sidebar.menu.wake")}</span>
          </button>

          <p className="mt-3 text-[11.5px] text-[var(--velox-ink-muted)]">
            {session.agentSessionId
              ? t("terminal.wakeHint.resume")
              : t("terminal.wakeHint.launch")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div
          className={isVisible ? "relative z-10 h-full w-full overflow-hidden" : "hidden"}
          style={{ contain: "strict" }}
        />
      }
    >
      <LiveTerminalPane
        session={session}
        isVisible={isVisible}
        isActive={isActive}
        fontFamily={fontFamily}
        fontSize={fontSize}
        theme={theme}
        clearTrigger={clearTrigger}
        onActivity={onActivity}
      />
    </Suspense>
  );
}, (prev, next) =>
  prev.isVisible === next.isVisible &&
  prev.isActive === next.isActive &&
  prev.compact === next.compact &&
  prev.fontFamily === next.fontFamily &&
  prev.fontSize === next.fontSize &&
  prev.theme === next.theme &&
  prev.clearTrigger === next.clearTrigger &&
  prev.onActivity === next.onActivity &&
  prev.onWake === next.onWake &&
  prev.session.id === next.session.id &&
  prev.session.status === next.session.status &&
  prev.session.pid === next.session.pid &&
  prev.session.activeAgent === next.session.activeAgent &&
  prev.session.agentKind === next.session.agentKind &&
  prev.session.title === next.session.title &&
  prev.session.cwd === next.session.cwd &&
  prev.session.agentSessionId === next.session.agentSessionId,
);
