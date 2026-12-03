import { lazy, memo, Suspense, useCallback, useEffect, useRef } from "react";
import { Folder, Moon, Play, Sparkles } from "lucide-react";
import { getFolderBasename } from "../lib/workspaces";
import type { SessionRecord } from "../types/ipc";
import { AgentIcon } from "./icons/AgentIcons";
import type { AgentTheme } from "../themes/types";
import type { ReportActivity } from "../lib/useAgentActivity";

const LiveTerminalPane = lazy(() => import("./LiveTerminalPane"));

export interface TerminalPaneProps {
  session: SessionRecord;
  isActive: boolean;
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
  isActive,
  fontFamily,
  fontSize,
  theme,
  clearTrigger = 0,
  onActivity,
  onWake,
}: TerminalPaneProps) {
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
    if (!isActive) return null;

    return (
      <div
        ref={sleepRootRef}
        className="relative z-10 h-full w-full bg-[var(--velox-canvas)] flex items-center justify-center p-6 outline-none velox-chrome-transition"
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

        <div className="relative w-full max-w-[400px] rounded-2xl bg-[var(--velox-modal-bg)]/95 border border-[var(--velox-border)] p-7 text-center shadow-[var(--velox-shadow-modal)] animate-velox-pop-in">
          <div className="relative w-13 h-13 mx-auto rounded-2xl bg-[var(--velox-canvas)] border border-[var(--velox-border)] flex items-center justify-center shadow-inner">
            <AgentIcon kind={effectiveKind} className="w-6 h-6" active={false} />
            <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] flex items-center justify-center">
              <Moon className="w-2.5 h-2.5 text-[var(--velox-accent-soft)]" />
            </span>
          </div>

          <h3 className="mt-4 text-[16.5px] font-medium text-[var(--velox-ink)] truncate">
            {session.title}
          </h3>
          <p
            title={session.cwd}
            className="mt-1 inline-flex items-center gap-1.5 text-[12px] font-mono text-[var(--velox-ink-soft)] max-w-full"
          >
            <Folder className="w-3 h-3 shrink-0 text-[var(--velox-ink-muted)]" />
            <span className="truncate">{getFolderBasename(session.cwd)}</span>
          </p>

          <div className="mt-3.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-subtle)] text-[11.5px] font-mono tabular-nums text-[var(--velox-ink-secondary)]">
            <Sparkles className="w-3 h-3 text-[var(--velox-accent-soft)]" />
            <span>Hibernated · 0 MB RAM</span>
          </div>

          <button
            type="button"
            onClick={handleWake}
            className="velox-accent-btn mt-5 w-full h-10 px-4 rounded-xl bg-[var(--velox-accent)]/18 hover:bg-[var(--velox-accent)]/28 active:scale-[0.985] text-[var(--velox-accent-soft)] border border-[var(--velox-accent)]/35 hover:border-[var(--velox-accent)]/55 text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer shadow-[0_8px_24px_-12px_var(--velox-accent)]"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Wake session</span>
          </button>

          <p className="mt-3 text-[11.5px] text-[var(--velox-ink-muted)]">
            {session.agentSessionId
              ? "Resumes previous conversation automatically · Press Enter"
              : "Press Enter to launch agent in this folder"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div
          className={isActive ? "relative z-10 h-full w-full overflow-hidden" : "hidden"}
          style={{ contain: "strict" }}
        />
      }
    >
      <LiveTerminalPane
        session={session}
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
  prev.isActive === next.isActive &&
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
