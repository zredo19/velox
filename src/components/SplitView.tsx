import { memo, useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { SessionRecord } from "../types/ipc";
import type { ColorMode, ThemePreference } from "../themes/types";
import { getAgentTheme } from "../themes/registry";
import type { ReportActivity } from "../lib/useAgentActivity";
import {
  clampSplitRatio,
  getSplitGrid,
  resolveSplitDropZone,
  type SplitDropZone,
  type SplitLayout,
  type SplitRatio,
} from "../lib/splitLayout";
import { registerSessionDropTarget } from "../lib/sessionDrop";
import { t as translate, useT } from "../i18n";
import { TerminalPane } from "./TerminalPane";
import { hasInlineProgress, SessionProgressStrip } from "./SessionProgressStrip";
import { AgentIcon } from "./icons/AgentIcons";

/** Outer padding and gap between panes in split view, in px. */
const GAP = 6;

export interface SplitViewProps {
  sessions: SessionRecord[];
  layout: SplitLayout;
  /** Sessions on screen, in layout order (one in the single view). */
  visibleIds: string[];
  splitShown: boolean;
  activeSessionId: string | null;
  /** A remote terminal is on screen: every local pane is hidden. */
  hidden: boolean;
  fontFamily: string;
  fontSize: number;
  animated: boolean;
  themePreference: ThemePreference;
  colorMode: ColorMode;
  clearRequest: { sessionId: string; seq: number } | null;
  onActivity: ReportActivity;
  onWake: (id: string, cols: number, rows: number) => void;
  onFocusPane: (id: string) => void;
  onRemovePane: (id: string) => void;
  onDropSession: (sessionId: string, zone: SplitDropZone) => void;
  onRatioChange: (ratio: SplitRatio) => void;
}

interface DropPreview {
  key: string;
  label: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

function ratioVars(ratio: SplitRatio): Record<string, string> {
  return {
    "--velox-split-x": String(ratio.x),
    "--velox-split-y": String(ratio.y),
    "--velox-split-col-a": `${ratio.x}fr`,
    "--velox-split-col-b": `${1 - ratio.x}fr`,
    "--velox-split-row-a": `${ratio.y}fr`,
    "--velox-split-row-b": `${1 - ratio.y}fr`,
  };
}

function cellIndexAt(area: HTMLElement, x: number, y: number): number | null {
  for (const el of area.querySelectorAll<HTMLElement>("[data-split-cell]")) {
    const r = el.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      return Number(el.dataset.splitCell);
    }
  }
  return null;
}

function dropLabel(zone: SplitDropZone, swapping: boolean): string {
  switch (zone.kind) {
    case "right":
      return translate("split.drop.right");
    case "bottom":
      return translate("split.drop.bottom");
    case "add":
      return translate("split.drop.add");
    case "cell":
      return swapping ? translate("split.drop.swap") : translate("split.drop.replace");
  }
}

const SplitPaneHeader = memo(function SplitPaneHeader({
  session,
  focused,
  onRemove,
}: {
  session: SessionRecord;
  focused: boolean;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  const kind = session.activeAgent ?? session.agentKind;
  const asleep = session.status === "sleeping" || session.status === "exited";
  return (
    <div
      className={`h-7 shrink-0 pl-2.5 pr-1 flex items-center gap-2 border-b transition-colors ${
        focused
          ? "bg-[var(--velox-accent)]/[0.09] border-[var(--velox-accent)]/30"
          : "bg-[var(--velox-surface)]/70 border-[var(--velox-border-subtle)]"
      }`}
    >
      <AgentIcon kind={kind} className="w-3.5 h-3.5 shrink-0" active={!asleep} />
      <span
        title={session.cwd}
        className={`min-w-0 truncate text-[11.5px] font-medium ${
          focused ? "text-[var(--velox-ink)]" : "text-[var(--velox-ink-secondary)]"
        }`}
      >
        {session.title}
      </span>
      {asleep && (
        <span className="shrink-0 text-[10.5px] font-mono text-[var(--velox-ink-muted)]">
          {session.status === "exited" ? t("split.status.exited") : t("split.status.sleeping")}
        </span>
      )}
      <button
        type="button"
        data-split-remove=""
        onClick={() => onRemove(session.id)}
        aria-label={t("split.remove.aria", { title: session.title })}
        title={t("split.remove.tooltip")}
        className="ml-auto h-5 w-5 shrink-0 flex items-center justify-center rounded text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
});

/**
 * The terminal area: every session's pane, placed on a CSS grid. Panes keep their position in
 * the DOM whatever the layout, so switching layouts never remounts a terminal.
 */
export const SplitView = memo(function SplitView({
  sessions,
  layout,
  visibleIds,
  splitShown,
  activeSessionId,
  hidden,
  fontFamily,
  fontSize,
  animated,
  themePreference,
  colorMode,
  clearRequest,
  onActivity,
  onWake,
  onFocusPane,
  onRemovePane,
  onDropSession,
  onRatioChange,
}: SplitViewProps) {
  const t = useT();
  const areaRef = useRef<HTMLDivElement | null>(null);
  const dragRatioRef = useRef<SplitRatio | null>(null);
  const [preview, setPreview] = useState<DropPreview | null>(null);

  const stateRef = useRef({ layout, activeSessionId, hidden });
  stateRef.current = { layout, activeSessionId, hidden };
  const onDropRef = useRef(onDropSession);
  onDropRef.current = onDropSession;

  // Sessions dragged from the sidebar: right / bottom half in the single view, a pane in split.
  useEffect(() => {
    const locate = (sessionId: string, x: number, y: number) => {
      const area = areaRef.current;
      const { layout: current, activeSessionId: activeId, hidden: isHidden } = stateRef.current;
      if (!area || isHidden) return null;
      const rect = area.getBoundingClientRect();
      if (
        rect.width < 40 ||
        rect.height < 40 ||
        x < rect.left ||
        x > rect.right ||
        y < rect.top ||
        y > rect.bottom
      ) {
        return null;
      }
      const cellIndex = cellIndexAt(area, x, y);
      const zone = resolveSplitDropZone(
        current,
        activeId,
        sessionId,
        (x - rect.left) / rect.width,
        (y - rect.top) / rect.height,
        cellIndex,
      );
      return { area, rect, zone, swapping: current.panes.includes(sessionId) };
    };

    return registerSessionDropTarget({
      hover(sessionId, x, y) {
        const hit = locate(sessionId, x, y);
        if (!hit) {
          setPreview(null);
          return false;
        }
        const { area, rect, zone, swapping } = hit;
        if (!zone) {
          setPreview(null);
          // Still over the terminal area: the sidebar must not treat this as a reorder.
          return true;
        }
        let box = { left: 0, top: 0, width: rect.width, height: rect.height };
        if (zone.kind === "right") box = { ...box, left: rect.width / 2, width: rect.width / 2 };
        else if (zone.kind === "bottom") box = { ...box, top: rect.height / 2, height: rect.height / 2 };
        else if (zone.kind === "cell") {
          const cell = area.querySelector<HTMLElement>(`[data-split-cell="${zone.index}"]`);
          const r = cell?.getBoundingClientRect();
          if (r) {
            box = { left: r.left - rect.left, top: r.top - rect.top, width: r.width, height: r.height };
          }
        }
        const key = zone.kind === "cell" ? `cell:${zone.index}` : zone.kind;
        const label = dropLabel(zone, swapping);
        setPreview((prev) =>
          prev &&
          prev.key === key &&
          prev.left === box.left &&
          prev.top === box.top &&
          prev.width === box.width &&
          prev.height === box.height
            ? prev
            : { key, label, ...box },
        );
        return true;
      },
      leave() {
        setPreview(null);
      },
      drop(sessionId, x, y) {
        setPreview(null);
        const hit = locate(sessionId, x, y);
        if (hit?.zone) onDropRef.current(sessionId, hit.zone);
      },
    });
  }, []);

  // Draggable dividers: the grid follows the pointer through CSS variables, and the new
  // ratio is committed (and saved) on release.
  const startResize = useCallback(
    (axis: "x" | "y", e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const area = areaRef.current;
      if (!area) return;
      e.preventDefault();
      const handle = e.currentTarget;
      const pointerId = e.pointerId;
      handle.setPointerCapture(pointerId);
      const rect = area.getBoundingClientRect();
      let ratio: SplitRatio = { ...layout.ratio };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const value =
          axis === "x"
            ? (ev.clientX - rect.left - GAP * 1.5) / Math.max(1, rect.width - GAP * 3)
            : (ev.clientY - rect.top - GAP * 1.5) / Math.max(1, rect.height - GAP * 3);
        ratio = { ...ratio, [axis]: clampSplitRatio(value) };
        dragRatioRef.current = ratio;
        for (const [name, v] of Object.entries(ratioVars(ratio))) {
          area.style.setProperty(name, v);
        }
      };
      const onEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onEnd);
        handle.removeEventListener("pointercancel", onEnd);
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
        document.body.style.cursor = "";
        dragRatioRef.current = null;
        onRatioChange(ratio);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onEnd);
      handle.addEventListener("pointercancel", onEnd);
      document.body.style.cursor = axis === "x" ? "col-resize" : "row-resize";
    },
    [layout.ratio, onRatioChange],
  );

  const resetRatio = useCallback(
    (axis: "x" | "y") => onRatioChange({ ...layout.ratio, [axis]: 0.5 }),
    [layout.ratio, onRatioChange],
  );

  const count = hidden ? 0 : visibleIds.length;
  const grid = getSplitGrid(count, layout.orientation);
  const ratio = dragRatioRef.current ?? layout.ratio;

  const areaStyle = (
    splitShown
      ? {
          padding: GAP,
          gap: GAP,
          gridTemplateColumns:
            grid.columns === 2
              ? "minmax(0, var(--velox-split-col-a)) minmax(0, var(--velox-split-col-b))"
              : "minmax(0, 1fr)",
          gridTemplateRows:
            grid.rows === 2
              ? "minmax(0, var(--velox-split-row-a)) minmax(0, var(--velox-split-row-b))"
              : "minmax(0, 1fr)",
          ...ratioVars(ratio),
        }
      : { gridTemplateColumns: "minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr)" }
  ) as React.CSSProperties;

  // Divider centres, from the grid geometry: padding + share of the tracks + half the gap.
  const trackSpan = `(100% - ${GAP * 3}px)`;
  const xCentre = `calc(${GAP * 1.5}px + var(--velox-split-x) * ${trackSpan})`;
  const yCentre = `calc(${GAP * 1.5}px + var(--velox-split-y) * ${trackSpan})`;

  return (
    <div
      ref={areaRef}
      data-velox-split=""
      className={count === 0 ? "hidden" : "relative z-10 h-full w-full grid"}
      style={areaStyle}
    >
      {sessions.map((session) => {
        const index = hidden ? -1 : visibleIds.indexOf(session.id);
        const visible = index >= 0;
        const area = visible ? grid.areas[index] : undefined;
        const focused = !hidden && activeSessionId === session.id;
        const inSplit = splitShown && visible;
        return (
          <div
            key={session.id}
            data-split-cell={inSplit ? index : undefined}
            className={
              !visible
                ? "hidden"
                : inSplit
                  ? `relative min-w-0 min-h-0 flex flex-col overflow-hidden rounded-[10px] border transition-[border-color,box-shadow] duration-150 ${
                      focused
                        ? "border-[var(--velox-accent)]/60 shadow-[0_0_0_1px_color-mix(in_srgb,var(--velox-accent)_22%,transparent),0_8px_26px_-14px_var(--velox-accent)]"
                        : "border-[var(--velox-border)]"
                    }`
                  : "relative min-w-0 min-h-0 flex flex-col"
            }
            style={area ? { gridRow: area.row, gridColumn: area.column } : undefined}
            onPointerDownCapture={
              inSplit && !focused
                ? (e) => {
                    // Removing a pane must not move the focus to it first.
                    if ((e.target as HTMLElement).closest("[data-split-remove]")) return;
                    onFocusPane(session.id);
                  }
                : undefined
            }
          >
            {inSplit && (
              <SplitPaneHeader session={session} focused={focused} onRemove={onRemovePane} />
            )}
            <div className="relative flex-1 min-h-0">
              <div className="absolute inset-0">
                <TerminalPane
                  session={session}
                  isVisible={visible}
                  isActive={focused}
                  compact={inSplit}
                  fontFamily={fontFamily}
                  fontSize={fontSize}
                  theme={getAgentTheme(
                    session.activeAgent ?? session.agentKind,
                    animated,
                    themePreference,
                    colorMode,
                  )}
                  clearTrigger={clearRequest?.sessionId === session.id ? clearRequest.seq : 0}
                  onActivity={onActivity}
                  onWake={onWake}
                />
              </div>
            </div>
            {!hasInlineProgress(session) && (
              <SessionProgressStrip session={session} visible={visible} fontSize={fontSize} />
            )}
          </div>
        );
      })}

      {splitShown && grid.columns === 2 && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t("split.resizeColumns")}
          title={t("split.resizeHint")}
          onPointerDown={(e) => startResize("x", e)}
          onDoubleClick={() => resetRatio("x")}
          className="group absolute z-20 w-2.5 -translate-x-1/2 cursor-col-resize touch-none"
          style={{
            left: xCentre,
            top: GAP,
            height:
              count === 3
                ? `calc(var(--velox-split-y) * ${trackSpan})`
                : `calc(100% - ${GAP * 2}px)`,
          }}
        >
          <div className="mx-auto h-full w-[2px] rounded-full bg-transparent group-hover:bg-[var(--velox-accent)]/55 group-active:bg-[var(--velox-accent)] transition-colors" />
        </div>
      )}
      {splitShown && grid.rows === 2 && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t("split.resizeRows")}
          title={t("split.resizeHint")}
          onPointerDown={(e) => startResize("y", e)}
          onDoubleClick={() => resetRatio("y")}
          className="group absolute z-20 h-2.5 -translate-y-1/2 cursor-row-resize touch-none flex items-center"
          style={{ top: yCentre, left: GAP, width: `calc(100% - ${GAP * 2}px)` }}
        >
          <div className="h-[2px] w-full rounded-full bg-transparent group-hover:bg-[var(--velox-accent)]/55 group-active:bg-[var(--velox-accent)] transition-colors" />
        </div>
      )}

      {preview && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-[var(--velox-accent)]/70 bg-[var(--velox-accent)]/[0.12] transition-[opacity,transform] duration-[var(--velox-dur-fast)]"
          style={{
            left: preview.left + 3,
            top: preview.top + 3,
            width: Math.max(0, preview.width - 6),
            height: Math.max(0, preview.height - 6),
          }}
        >
          <span className="px-3 py-1.5 rounded-lg bg-[var(--velox-elevated)]/95 border border-[var(--velox-border-strong)] text-[12px] font-medium text-[var(--velox-ink)] shadow-[var(--velox-shadow-toast)]">
            {preview.label}
          </span>
        </div>
      )}
    </div>
  );
});
