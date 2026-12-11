import { memo, useCallback, useId } from "react";
import { Moon, Play, Radio, X } from "lucide-react";
import type { AgentKind, LeaderSource, SessionRecord } from "../../types/ipc";
import type { AgentActivity } from "../../lib/agentActivity";
import { useSessionMemoryMb } from "../../hooks/useSystemTelemetry";
import { useSessionWindowTitle } from "../../hooks/useSessionTaskTitle";
import { useT } from "../../i18n";
import { AGENT_DISPLAY_NAMES, cleanAgentTitle, stripCopySuffix } from "../../lib/sessionTitles";
import { getFolderBasename, getWorkspaceRelativeSubpath } from "../../lib/workspaces";
import { AgentIcon } from "../icons/AgentIcons";
import {
  CrossGroupLeaderChip,
  LeaderBadge,
  LeaderHoverButton,
  TreeGutter,
} from "../team/SidebarHierarchyMarks";

const WORKING_ACCENT: Record<AgentKind, string> = {
  claude: "var(--velox-agent-claude)",
  agy: "var(--velox-agent-agy)",
  codex: "var(--velox-agent-codex)",
  opencode: "var(--velox-agent-opencode)",
  shell: "var(--velox-agent-shell)",
};

const SessionRamLabel = memo(function SessionRamLabel({
  sessionId,
  fallbackMb,
  isSleeping,
  isAsleep,
}: {
  sessionId: string;
  fallbackMb: number;
  isSleeping: boolean;
  isAsleep: boolean;
}) {
  const mb = useSessionMemoryMb(sessionId, fallbackMb, isAsleep);
  return (
    <span
      className={`text-[11px] font-mono tabular-nums ${
        isSleeping ? "text-[var(--velox-ink-faint)]" : "text-[var(--velox-ink-soft)]"
      }`}
    >
      {mb === 0 ? "0 MB" : `${mb} MB`}
    </span>
  );
});

export interface SessionRowProps {
  registerRow: (id: string, el: HTMLDivElement | null) => void;
  session: SessionRecord;
  groupKey: string;
  index: number;
  workspacePath?: string;
  shortcutIndex?: number;
  activity: AgentActivity | null;
  isCompleted: boolean;
  isActive: boolean;
  isRenaming: boolean;
  isDragging: boolean;
  dropIndicator: "before" | "after" | null;
  renameValue: string;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  onPointerDown: (
    e: React.PointerEvent<HTMLDivElement>,
    session: SessionRecord,
    groupKey: string,
    index: number,
  ) => void;
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>, sessionId: string) => void;
  onSelect: (session: SessionRecord, clickDetail: number) => void;
  teamEnabled: boolean;
  onToggleShare?: (id: string, shared: boolean) => void;
  onWake: (id: string) => void;
  onSleep: (id: string) => void;
  onClose: (id: string) => void;
  onRenameStart: (session: SessionRecord) => void;
  onRenameChange: (val: string) => void;
  onRenameConfirm: (id: string) => void;
  onRenameCancel: () => void;
  depth: number;
  ancestorLines: readonly boolean[];
  isLastChild: boolean;
  leaderTitle: string | null;
  leaderSource: LeaderSource | null;
  crossGroupLeader: boolean;
  vassalCount: number;
  onOpenLeaderPicker?: (leaderId: string, anchor: { x: number; y: number }) => void;
}

export const SessionRow = memo(function SessionRow({
  registerRow,
  session,
  groupKey,
  index,
  workspacePath,
  shortcutIndex,
  activity,
  isCompleted,
  isActive,
  isRenaming,
  isDragging,
  dropIndicator,
  renameValue,
  renameInputRef,
  onPointerDown,
  onContextMenu,
  onSelect,
  teamEnabled,
  onToggleShare,
  onWake,
  onSleep,
  onClose,
  onRenameStart,
  onRenameChange,
  onRenameConfirm,
  onRenameCancel,
  depth,
  ancestorLines,
  isLastChild,
  leaderTitle,
  leaderSource,
  crossGroupLeader,
  vassalCount,
  onOpenLeaderPicker,
}: SessionRowProps) {
  const t = useT();
  const orbitGradId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const setRowRef = useCallback(
    (el: HTMLDivElement | null) => registerRow(session.id, el),
    [registerRow, session.id],
  );
  const handleOpenPicker = useCallback(
    (anchor: { x: number; y: number }) => {
      onOpenLeaderPicker?.(session.id, anchor);
    },
    [onOpenLeaderPicker, session.id],
  );
  const isSleeping = session.status === "sleeping";
  const isAsleep = isSleeping || session.status === "exited";
  const effectiveKind = session.activeAgent ?? session.agentKind;
  const state = isAsleep ? session.status : (activity ?? "idle");
  const isWorking = state === "working";
  const showCompleted =
    isCompleted && !isAsleep && !isWorking && state !== "blocked";
  const animation = isWorking ? (effectiveKind === "claude" ? "spin" : "float") : undefined;
  const workingColor = WORKING_ACCENT[effectiveKind];

  const folderLabel = workspacePath
    ? (getWorkspaceRelativeSubpath(session.cwd, workspacePath) ?? getFolderBasename(session.cwd))
    : getFolderBasename(session.cwd);
  // Second line: what the agent is working on (from its window title), else the folder, else the
  // agent name when the folder only repeats the title ("srdip / srdip").
  const selectTaskTitle = useCallback(
    (raw: string) => cleanAgentTitle(raw, { sessionTitle: session.title, cwd: session.cwd }),
    [session.title, session.cwd],
  );
  const taskTitle = useSessionWindowTitle(session.id, selectTaskTitle);
  const folderRepeatsTitle =
    folderLabel.toLowerCase() === stripCopySuffix(session.title).toLowerCase();
  const subtitle = taskTitle ?? (folderRepeatsTitle ? AGENT_DISPLAY_NAMES[effectiveKind] : folderLabel);
  const subtitleIsPath = !taskTitle && !folderRepeatsTitle;

  const inferredTooltip =
    depth > 0 && leaderTitle && leaderSource === "inferred"
      ? t("team.hierarchy.reportsToInferred", { leader: leaderTitle })
      : undefined;

  const rowCard = (
    <div
      ref={depth > 0 ? undefined : setRowRef}
      role="button"
      tabIndex={0}
      title={inferredTooltip}
      onPointerDown={(e) => onPointerDown(e, session, groupKey, index)}
      onContextMenu={(e) => onContextMenu(e, session.id)}
      onClick={(e) => {
        if (!isRenaming) onSelect(session, e.detail);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onRenameStart(session);
      }}
      onKeyDown={(e) => {
        if (!isRenaming && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect(session, 0);
        }
      }}
      className={`group relative flex items-center gap-2 px-2 py-2 rounded-lg transition-[background-color,border-color,opacity,transform] duration-150 cursor-pointer ${
        depth > 0 ? "flex-1 min-w-0" : ""
      } ${
        isDragging ? "opacity-45 scale-[0.98]" : ""
      } ${
        isActive
          ? "velox-row-active bg-[var(--velox-active)] border border-[var(--velox-border)]"
          : showCompleted
            ? "velox-row bg-[#22C55E]/[0.08] border border-[#22C55E]/28 hover:bg-[#22C55E]/[0.13]"
            : isWorking
              ? "velox-row bg-[var(--velox-accent)]/[0.06] border border-[var(--velox-accent)]/24 hover:bg-[var(--velox-accent)]/[0.11]"
              : "velox-row border border-transparent hover:bg-[var(--velox-elevated)]"
      }`}
    >
      {/* Left vertical status rail: green when finished, agent accent when working, theme accent when active */}
      <span
        aria-hidden="true"
        style={
          !showCompleted && isWorking
            ? { backgroundColor: workingColor, boxShadow: `0 0 8px ${workingColor}` }
            : undefined
        }
        className={`pointer-events-none absolute left-0 top-2 bottom-2 w-[2.5px] rounded-r-full transition-all duration-200 ${
          showCompleted
            ? "bg-[#22C55E] opacity-100 scale-y-100 shadow-[0_0_10px_#22C55E]"
            : isWorking
              ? "opacity-95 scale-y-100"
              : isActive
                ? "bg-[var(--velox-accent)] opacity-100 scale-y-100 shadow-[0_0_8px_var(--velox-accent)]"
                : "bg-[var(--velox-accent)] opacity-0 scale-y-50"
        }`}
      />

      {dropIndicator === "before" && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-1 right-1 -top-[3px] h-[2px] rounded-full bg-[var(--velox-accent)] shadow-[0_0_6px_var(--velox-accent)] z-20"
        />
      )}
      {dropIndicator === "after" && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-1 right-1 -bottom-[3px] h-[2px] rounded-full bg-[var(--velox-accent)] shadow-[0_0_6px_var(--velox-accent)] z-20"
        />
      )}

      {/* Agent icon with smooth GPU-composited tapered orbital activity ring while working */}
      <div
        className="relative w-6 h-6 flex items-center justify-center shrink-0"
        title={
          state === "blocked"
            ? t("sidebar.state.blockedTooltip")
            : state === "working"
              ? t("sidebar.state.working")
              : state === "sleeping"
                ? t("sidebar.state.sleeping")
                : state === "exited"
                  ? t("sidebar.state.exited")
                  : t("sidebar.state.idle")
        }
      >
        {isWorking && (
          <>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              style={{ color: workingColor }}
              className="pointer-events-none absolute inset-0 w-6 h-6"
            >
              <circle
                cx="12"
                cy="12"
                r="10.75"
                fill="none"
                stroke="currentColor"
                strokeOpacity="0.18"
                strokeWidth="1.5"
              />
            </svg>
            <span
              aria-hidden="true"
              data-anim-orbit
              className="velox-anim-layer pointer-events-none absolute inset-0 w-6 h-6"
            >
              <svg
                viewBox="0 0 24 24"
                style={{ color: workingColor }}
                className="w-6 h-6"
              >
                <defs>
                  <linearGradient
                    id={`orbit-${orbitGradId}`}
                    x1="12"
                    y1="1.25"
                    x2="22.75"
                    y2="14"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop offset="0%" stopColor="currentColor" stopOpacity="0.06" />
                    <stop offset="55%" stopColor="currentColor" stopOpacity="0.68" />
                    <stop offset="100%" stopColor="currentColor" stopOpacity="1" />
                  </linearGradient>
                </defs>
                <circle
                  cx="12"
                  cy="12"
                  r="10.75"
                  fill="none"
                  stroke={`url(#orbit-${orbitGradId})`}
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeDasharray="28 40"
                  transform="rotate(-90 12 12)"
                />
              </svg>
            </span>
          </>
        )}
        <span
          // Remounted on every state change, which also drops stale inline animation styles.
          key={state}
          data-anim={animation}
          className={`flex w-[17px] h-[17px] items-center justify-center ${
            animation === "spin"
              ? "velox-anim-layer"
              : animation === "float"
                ? "velox-anim-layer-fade"
                : ""
          }`}
        >
          <AgentIcon
            kind={effectiveKind}
            className="w-[17px] h-[17px]"
            active={!isAsleep}
            blocked={state === "blocked"}
          />
        </span>
        {state === "blocked" && (
          <span
            aria-hidden="true"
            className="absolute top-0 right-0 w-2 h-2 rounded-full bg-rose-500 ring-2 ring-[var(--velox-surface)] animate-pulse"
          />
        )}
      </div>

      {/* Title, profile pill & folder */}
      <div className="flex-1 min-w-0">
        {isRenaming ? (
          <input
            ref={renameInputRef}
            autoFocus
            type="text"
            value={renameValue}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onRenameChange(e.target.value)}
            onBlur={() => onRenameConfirm(session.id)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                onRenameConfirm(session.id);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onRenameCancel();
              }
            }}
            className="w-full bg-[var(--velox-canvas)] border border-[var(--velox-accent)]/55 rounded px-1.5 py-0.5 text-[12.5px] text-[var(--velox-ink)] outline-none"
          />
        ) : (
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`truncate text-[12.5px] font-medium ${
                isSleeping ? "text-[var(--velox-ink-soft)]" : "text-[var(--velox-ink)]"
              }`}
            >
              {session.title}
            </span>
            {session.profile && (
              <span
                className="shrink-0 px-1 py-0.2 rounded text-[10px] font-medium"
                style={{
                  backgroundColor:
                    session.profile === "trabajo"
                      ? "var(--velox-profile-work-bg)"
                      : "var(--velox-profile-other-bg)",
                  color:
                    session.profile === "trabajo"
                      ? "var(--velox-profile-work)"
                      : "var(--velox-profile-other)",
                }}
              >
                {session.profile}
              </span>
            )}
          </div>
        )}
        <div className="flex items-center gap-1.5 min-w-0">
          {vassalCount > 0 && (
            <LeaderBadge
              vassalCount={vassalCount}
              onClick={onOpenLeaderPicker ? handleOpenPicker : undefined}
            />
          )}
          <span
            title={taskTitle ? `${taskTitle}\n${session.cwd}` : session.cwd}
            className={`truncate text-[var(--velox-ink-muted)] ${
              subtitleIsPath ? "text-[11px] font-mono" : "text-[11.5px]"
            }`}
          >
            {subtitle}
          </span>
          {isSleeping && workspacePath && (
            <span className="shrink-0 text-[9.5px] font-medium px-1 rounded bg-[var(--velox-tint)] text-[var(--velox-ink-faint)]">
              {t("sidebar.badge.sleep")}
            </span>
          )}
          {state === "blocked" && (
            <span className="shrink-0 text-[9.5px] font-medium px-1 rounded bg-rose-500/18 text-[var(--velox-danger-text)]">
              {t("sidebar.badge.input")}
            </span>
          )}
          {isWorking && (
            <span
              style={{
                color: workingColor,
                backgroundColor: `color-mix(in srgb, ${workingColor} 14%, transparent)`,
              }}
              className="shrink-0 inline-flex items-center gap-1 text-[9.5px] font-semibold px-1.5 py-[0.5px] rounded"
            >
              <span
                data-anim-dot
                className="velox-anim-layer-fade w-1.5 h-1.5 rounded-full bg-current shrink-0"
              />
              <span>{t("sidebar.badge.working")}</span>
            </span>
          )}
          {showCompleted && (
            <span className="shrink-0 text-[9.5px] font-medium px-1 rounded bg-[#22C55E]/18 text-[var(--velox-success-text)]">
              {t("sidebar.badge.done")}
            </span>
          )}
          {crossGroupLeader && leaderTitle && (
            <CrossGroupLeaderChip leaderTitle={leaderTitle} leaderSource={leaderSource} />
          )}
        </div>
      </div>

      {/* Right slot: RAM pill (default) swapped with action buttons on hover; share pin stays visible while shared */}
      <div className="shrink-0 flex items-center justify-end gap-0.5 h-6">
        {teamEnabled && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleShare?.(session.id, !session.shared);
            }}
            title={session.shared ? t("sidebar.share.stop") : t("sidebar.share.start")}
            aria-label={session.shared ? t("sidebar.share.stop") : t("sidebar.share.start")}
            aria-pressed={session.shared}
            className={`h-6 w-6 items-center justify-center rounded transition-all active:scale-90 cursor-pointer ${
              session.shared
                ? "flex text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/15 hover:bg-[var(--velox-accent)]/25"
                : "hidden group-hover:flex text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-tint-strong)]"
            }`}
          >
            <Radio className="w-3 h-3" />
          </button>
        )}

        <div className="flex items-center gap-1 group-hover:hidden">
          {shortcutIndex !== undefined && (
            <span className="text-[9.5px] font-mono text-[var(--velox-ink-faint)] opacity-0 group-focus-visible:opacity-100">
              ^{shortcutIndex}
            </span>
          )}
          <SessionRamLabel
            sessionId={session.id}
            fallbackMb={session.memoryMb}
            isSleeping={isSleeping}
            isAsleep={isAsleep}
          />
        </div>

        <div className="hidden group-hover:flex items-center gap-0.5">
          {onOpenLeaderPicker && (
            <LeaderHoverButton isLeader={vassalCount > 0} onOpen={handleOpenPicker} />
          )}
          {isSleeping || session.status === "exited" ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onWake(session.id);
              }}
              title={t("sidebar.menu.wake")}
              aria-label={t("sidebar.menu.wake")}
              className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-accent-soft)] hover:bg-[var(--velox-tint-strong)] active:scale-90 transition-all cursor-pointer"
            >
              <Play className="w-3 h-3 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSleep(session.id);
              }}
              title={t("sidebar.row.sleepTooltip")}
              aria-label={t("sidebar.row.sleepAria")}
              className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-tint-strong)] active:scale-90 transition-all cursor-pointer"
            >
              <Moon className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose(session.id);
            }}
            title={t("sidebar.menu.close")}
            aria-label={t("sidebar.menu.close")}
            className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-soft)] hover:text-[#F43F5E] hover:bg-[#F43F5E]/15 active:scale-90 transition-all cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  if (depth <= 0) return rowCard;

  return (
    <div ref={setRowRef} className="flex items-stretch">
      <TreeGutter
        depth={depth}
        ancestorLines={ancestorLines}
        isLastChild={isLastChild}
        leaderTitle={leaderTitle}
        leaderSource={leaderSource}
      />
      {rowCard}
    </div>
  );
});
