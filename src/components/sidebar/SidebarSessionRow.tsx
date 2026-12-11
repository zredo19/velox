import { memo, useCallback, useId } from "react";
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
  const animation = isWorking ? (effectiveKind === "claude" ? "spin" : "float") : undefined;
  const workingColor = WORKING_ACCENT[effectiveKind];

  // RAM stays off the row body to preserve horizontal space for titles, and lives in the tooltip.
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

  const railStyle =
    !showDone && !isWaiting && !isError && isWorking
      ? { backgroundColor: workingColor }
      : undefined;

  const railClass = isWaiting || isError
    ? "bg-[var(--velox-danger)] opacity-100 scale-y-100"
    : showDone
      ? "bg-[var(--velox-success)] opacity-100 scale-y-100"
      : isWorking
        ? "opacity-90 scale-y-100"
        : isActive
          ? "bg-[var(--velox-accent)] opacity-100 scale-y-100"
          : "bg-[var(--velox-accent)] opacity-0 scale-y-50";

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
      className={`group relative flex items-center gap-2 px-2 py-1.5 rounded-[var(--velox-radius-md)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
        depth > 0 ? "flex-1 min-w-0" : ""
      } ${
        isDragging ? "opacity-45 scale-[0.98]" : ""
      } ${
        isActive
          ? "velox-row-active bg-[var(--velox-active)] border border-[var(--velox-border)]"
          : isWaiting
            ? "velox-row bg-[var(--velox-danger-bg)]/55 border border-[var(--velox-danger-border)] hover:bg-[var(--velox-danger-bg)]"
            : "velox-row border border-transparent hover:bg-[var(--velox-elevated)]"
      }`}
    >
      {/* Single left status rail */}
      <span
        aria-hidden="true"
        style={railStyle}
        className={`pointer-events-none absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r-full transition-all duration-[var(--velox-dur-base)] ${railClass}`}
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

      {/* Agent icon + single clear status indicator */}
      <div className="relative w-6 h-6 flex items-center justify-center shrink-0">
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
                strokeOpacity="0.16"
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
          key={displayState}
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
            blocked={isWaiting}
          />
        </span>
        {isWaiting && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--velox-danger)] ring-2 ring-[var(--velox-surface)] animate-pulse"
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
            className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--velox-success)] ring-2 ring-[var(--velox-surface)]"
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
              className={`truncate text-[length:var(--velox-text-md)] font-medium leading-[1.3] flex-1 min-w-0 ${
                isAsleep ? "text-[var(--velox-ink-soft)]" : "text-[var(--velox-ink)]"
              }`}
            >
              {session.title}
            </span>
            {session.profile && (
              <span
                className="shrink-0 px-1.5 py-[1px] rounded-[var(--velox-radius-sm)] text-[10px] font-medium leading-[1.2]"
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
            className={`truncate text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)] flex-1 min-w-0 ${
              subtitleIsPath ? "font-mono" : ""
            }`}
          >
            {subtitle}
          </span>

          {/* Surface only urgent / non-obvious states compactly on line 2 */}
          {isWaiting && (
            <span className="shrink-0 text-[10px] font-medium px-1.5 py-[1px] rounded-[var(--velox-radius-sm)] bg-[var(--velox-danger-bg)] text-[var(--velox-danger-text)]">
              {statusLabel}
            </span>
          )}
          {isError && (
            <span className="shrink-0 text-[10px] font-medium px-1.5 py-[1px] rounded-[var(--velox-radius-sm)] bg-[var(--velox-danger-bg)] text-[var(--velox-danger-text)]">
              {statusLabel}
            </span>
          )}
          {isSleeping && workspacePath && (
            <span className="shrink-0 text-[10px] font-medium text-[var(--velox-ink-faint)]">
              {statusLabel}
            </span>
          )}

          {crossGroupLeader && leaderTitle && (
            <CrossGroupLeaderChip leaderTitle={leaderTitle} leaderSource={leaderSource} />
          )}

          {/* == Lane I: extra session badges (e.g. worktree branch chip) == */}
          {session.worktree && <WorktreeBranchChip worktree={session.worktree} />}
        </div>
      </div>

      {/* Persistent shared indicator or keyboard shortcut hint when focused */}
      {((teamEnabled && session.shared) || shortcutIndex !== undefined) && (
        <div className="shrink-0 flex items-center gap-1 group-hover:hidden group-focus-within:hidden">
          {shortcutIndex !== undefined && (
            <span className="text-[10px] font-mono text-[var(--velox-ink-faint)] opacity-0 group-focus-visible:opacity-100">
              ^{shortcutIndex}
            </span>
          )}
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

      {/* Zero-layout-shift hover & focus-within secondary actions overlay */}
      <div
        className={`hidden group-hover:flex group-focus-within:flex items-center gap-0.5 absolute right-1.5 top-1/2 -translate-y-1/2 pl-1.5 pr-0.5 py-0.5 rounded-[var(--velox-radius-sm)] border border-[var(--velox-border)] shadow-sm ${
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
