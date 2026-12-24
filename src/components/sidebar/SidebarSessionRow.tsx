import { memo, useCallback } from "react";
import { Moon, Play, Radio, X } from "lucide-react";
import type { AgentKind, LeaderSource, SessionRecord } from "../../types/ipc";
import type { AgentActivity } from "../../lib/agentActivity";
import { useSessionMemoryMb } from "../../hooks/useSystemTelemetry";
import { useSessionWindowTitle } from "../../hooks/useSessionTaskTitle";
import { useT, type MessageKey } from "../../i18n";
import {
  resolveSessionStatus,
  type DisplaySessionState,
} from "../../lib/sessionStatus";
import { AGENT_DISPLAY_NAMES, cleanAgentTitle, stripCopySuffix } from "../../lib/sessionTitles";
import { getFolderBasename, getWorkspaceRelativeSubpath } from "../../lib/workspaces";
import { AgentIcon } from "../icons/AgentIcons";
import {
  CrossGroupLeaderChip,
  LeaderBadge,
  LeaderHoverButton,
  TreeGutter,
} from "../team/SidebarHierarchyMarks";
// == Lane I ==
import { WorktreeBranchChip } from "../changes/WorktreeBranchChip";
// == Lane T ==
import { stepOnDecorBeat } from "../../lib/decorClock";
import { OverflowMark, ProfileMark } from "./RowMarks";
import { KeepAwakeButton, KeepAwakeIndicator } from "./KeepAwakeButton"; // == Lane S ==

const WORKING_ACCENT: Record<AgentKind, string> = {
  claude: "var(--velox-agent-claude)",
  agy: "var(--velox-agent-agy)",
  codex: "var(--velox-agent-codex)",
  opencode: "var(--velox-agent-opencode)",
  shell: "var(--velox-agent-shell)",
};

const STATE_LABEL_KEYS: Record<DisplaySessionState, MessageKey> = {
  working: "session.state.working",
  waiting: "session.state.waiting",
  idle: "session.state.idle",
  sleeping: "session.state.sleeping",
  error: "session.state.error",
  exited: "session.state.exited",
};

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
  const resolved = resolveSessionStatus({
    status: session.status,
    exitCode: session.exitCode,
    activity,
    isCompleted,
  });
  const displayState = resolved.state;
  const isWorking = displayState === "working";
  const isWaiting = displayState === "waiting";
  const isError = displayState === "error";
  const showDone = resolved.hasUnreadDone;
  const animation = isWorking ? (effectiveKind === "claude" ? "turn" : "float") : undefined;
  const workingColor = WORKING_ACCENT[effectiveKind];

  const memoryMb = useSessionMemoryMb(session.id, session.memoryMb, isAsleep);
  const ramText = memoryMb === 0 ? "0 MB" : `${memoryMb} MB`;
  const statusLabel = t(STATE_LABEL_KEYS[displayState]);

  const folderLabel = workspacePath
    ? (getWorkspaceRelativeSubpath(session.cwd, workspacePath) ?? getFolderBasename(session.cwd))
    : getFolderBasename(session.cwd);

  const selectTaskTitle = useCallback(
    (raw: string) => cleanAgentTitle(raw, { sessionTitle: session.title, cwd: session.cwd }),
    [session.title, session.cwd],
  );
  const taskTitle = useSessionWindowTitle(session.id, selectTaskTitle);
  const folderRepeatsTitle =
    folderLabel.toLowerCase() === stripCopySuffix(session.title).toLowerCase();
  const subtitle = taskTitle ?? (folderRepeatsTitle ? AGENT_DISPLAY_NAMES[effectiveKind] : folderLabel);
  const subtitleIsPath = !taskTitle && !folderRepeatsTitle;

  const tooltipLines = [
    t("sidebar.row.tooltip", { title: session.title, status: statusLabel, ram: ramText }),
    taskTitle ? taskTitle : null,
    session.cwd,
    depth > 0 && leaderTitle && leaderSource === "inferred"
      ? t("team.hierarchy.reportsToInferred", { leader: leaderTitle })
      : null,
  ].filter(Boolean);
  const rowTooltip = tooltipLines.join("\n");

  // Line 2, right: what the session costs right now, or why it costs nothing.
  const showMemory = !isAsleep && memoryMb > 0;
  const needsAttention = isWaiting || isError;

  const rowCard = (
    <div
      ref={depth > 0 ? undefined : setRowRef}
      role="button"
      tabIndex={0}
      title={rowTooltip}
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
      className={`velox-row group relative flex items-center gap-2.5 px-2 py-[7px] rounded-[12px] transition-[background-color,box-shadow,transform,opacity] duration-[var(--velox-dur-fast)] cursor-pointer ${
        depth > 0 ? "flex-1 min-w-0" : ""
      } ${
        isDragging ? "opacity-45 scale-[0.98]" : isAsleep && !isActive ? "velox-row-asleep opacity-65 hover:opacity-100 active:scale-[0.99]" : "active:scale-[0.99]"
      } ${isActive ? "velox-row-active" : ""} ${isWaiting ? "velox-row-waiting" : ""}`}
    >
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

      {/* Agent mark in its tile; a comet runs around the edge while it works */}
      <div
        className="velox-icon-well relative w-8 h-8 rounded-[10px] flex items-center justify-center shrink-0"
        style={isWorking ? ({ "--comet": workingColor } as React.CSSProperties) : undefined}
      >
        {isWorking && (
          <span aria-hidden="true" className="velox-comet">
            <span data-anim="orbit" className="velox-comet-head" />
          </span>
        )}
        <span
          // Remounted on every state change, which also drops stale inline animation styles.
          key={displayState}
          data-anim={animation}
          className={`flex w-[17px] h-[17px] items-center justify-center ${
            animation ? "velox-anim-layer" : ""
          }`}
        >
          <AgentIcon
            kind={effectiveKind}
            className="w-[17px] h-[17px]"
            active={!isAsleep}
            blocked={isWaiting}
          />
        </span>
        {isWaiting && (
          <span
            ref={stepOnDecorBeat}
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--velox-danger)] ring-2 ring-[var(--velox-surface)] animate-pulse motion-reduce:animate-none"
          />
        )}
        {isError && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--velox-danger)] ring-2 ring-[var(--velox-surface)]"
          />
        )}
        {showDone && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--velox-success)] ring-2 ring-[var(--velox-surface)] shadow-[0_0_6px_var(--velox-success)]"
          />
        )}
      </div>

      {/* Main text stack: full horizontal width at rest (no RAM pill stealing space) */}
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
            className="w-full bg-[var(--velox-canvas)] border border-[var(--velox-accent)]/55 rounded-[var(--velox-radius-sm)] px-1.5 py-0.5 text-[length:var(--velox-text-md)] text-[var(--velox-ink)] outline-none"
          />
        ) : (
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`truncate text-[length:var(--velox-text-md)] leading-[1.3] flex-1 min-w-0 ${
                isActive
                  ? "font-semibold text-[var(--velox-ink)]"
                  : isAsleep
                    ? "font-medium text-[var(--velox-ink-soft)]"
                    : "font-medium text-[var(--velox-ink)]"
              }`}
            >
              {session.title}
            </span>
            {/* == Lane T: compact marks, the name owns line 1 == */}
            {session.profile && <ProfileMark profile={session.profile} />}
            {vassalCount > 0 && (
              <LeaderBadge
                vassalCount={vassalCount}
                onClick={onOpenLeaderPicker ? handleOpenPicker : undefined}
              />
            )}
          </div>
        )}

        <div className="flex items-center gap-1.5 min-w-0 mt-0.5">
          <span
            className={`truncate text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)] flex-1 min-w-[3.5rem] ${
              subtitleIsPath && !needsAttention ? "font-mono" : ""
            }`}
          >
            {needsAttention && (
              <span className="font-medium text-[var(--velox-danger-text)]">{statusLabel}</span>
            )}
            {needsAttention ? (taskTitle ? ` · ${taskTitle}` : "") : subtitle}
          </span>

          {/* == Lane T: at most one meta chip on line 2; the rest collapse into "+N" == */}
          {(() => {
            const showLeader = crossGroupLeader && !!leaderTitle;
            const wt = session.worktree;
            if (wt) {
              return (
                <>
                  {/* == Lane I: extra session badges (e.g. worktree branch chip) == */}
                  <WorktreeBranchChip worktree={wt} compact />
                  {showLeader && (
                    <OverflowMark
                      count={1}
                      title={
                        leaderSource === "inferred"
                          ? t("team.hierarchy.reportsToInferred", { leader: leaderTitle! })
                          : t("team.hierarchy.reportsTo", { leader: leaderTitle! })
                      }
                    />
                  )}
                </>
              );
            }
            return showLeader ? (
              <CrossGroupLeaderChip leaderTitle={leaderTitle!} leaderSource={leaderSource} />
            ) : null;
          })()}

          {showMemory ? (
            <span
              title={t("sidebar.row.tooltip", { title: session.title, status: statusLabel, ram: ramText })}
              className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--velox-ink-muted)]"
            >
              {ramText}
            </span>
          ) : (
            isSleeping &&
            workspacePath && (
              <span className="shrink-0 text-[10.5px] text-[var(--velox-ink-muted)]">{statusLabel}</span>
            )
          )}
        </div>
      </div>

      {/* Keyboard shortcut hint when focused: overlaid, so it never reserves row width. */}
      {shortcutIndex !== undefined && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-1.5 top-1 text-[10px] font-mono text-[var(--velox-ink-faint)] opacity-0 group-focus-visible:opacity-100"
        >
          ^{shortcutIndex}
        </span>
      )}

      {/* == Lane T: persistent indicator slot (fixed 20px column, only when something is on).
          Lane S: the KeepAwakeButton's "pinned awake" indicator goes here too. == */}
      {((teamEnabled && session.shared) || session.keepAwake) && (
        <div className="shrink-0 w-5 flex flex-col items-center justify-center gap-0.5 group-hover:hidden group-focus-within:hidden">
          <KeepAwakeIndicator session={session} /> {/* == Lane S == */}
          {teamEnabled && session.shared && (
            <span
              title={t("sidebar.share.stop")}
              className="h-5 w-5 flex items-center justify-center rounded-[var(--velox-radius-sm)] text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/14"
            >
              <Radio className="w-3 h-3" />
            </span>
          )}
        </div>
      )}

      {/* Smooth 144fps GPU-composited hover & focus-within secondary actions dock (invisible at rest so Shift+Tab never lands on hidden Close/Sleep) */}
      {!isRenaming && (
        <div
          className={`velox-row-actions flex items-center gap-0.5 absolute right-1.5 top-1/2 -translate-y-1/2 pl-1.5 pr-1 py-0.5 rounded-[8px] border border-[var(--velox-border)] shadow-[var(--velox-shadow-popover)] invisible opacity-0 translate-x-1.5 pointer-events-none group-hover:visible group-hover:opacity-100 group-hover:translate-x-0 group-hover:pointer-events-auto group-focus-within:visible group-focus-within:opacity-100 group-focus-within:translate-x-0 group-focus-within:pointer-events-auto transition-[opacity,transform,visibility] duration-150 ease-[var(--velox-ease-out)] ${
            isActive ? "bg-[var(--velox-active)]" : "bg-[var(--velox-elevated)]"
          }`}
        >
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
            className={`h-6 w-6 flex items-center justify-center rounded-[var(--velox-radius-sm)] transition-colors duration-[var(--velox-dur-fast)] active:scale-90 cursor-pointer ${
              session.shared
                ? "text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/15 hover:bg-[var(--velox-accent)]/25"
                : "text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-tint-strong)]"
            }`}
          >
            <Radio className="w-3 h-3" />
          </button>
        )}

        {onOpenLeaderPicker && (
          <LeaderHoverButton isLeader={vassalCount > 0} onOpen={handleOpenPicker} />
        )}

        {/* == Lane T: hover actions are an overlay (no layout cost); Lane S's
            KeepAwakeButton fits here as one more 24px button, before sleep/wake. == */}
        <KeepAwakeButton session={session} />
        {isSleeping || session.status === "exited" ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onWake(session.id);
            }}
            title={t("sidebar.menu.wake")}
            aria-label={t("sidebar.menu.wake")}
            className="h-6 w-6 flex items-center justify-center rounded-[var(--velox-radius-sm)] text-[var(--velox-accent-soft)] hover:bg-[var(--velox-tint-strong)] active:scale-90 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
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
            className="h-6 w-6 flex items-center justify-center rounded-[var(--velox-radius-sm)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-tint-strong)] active:scale-90 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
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
          className="h-6 w-6 flex items-center justify-center rounded-[var(--velox-radius-sm)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-danger-text)] hover:bg-[var(--velox-danger-bg)] active:scale-90 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      )}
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
