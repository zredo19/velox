import {
  ClipboardCopy,
  Columns2,
  Copy,
  Crown,
  Folder,
  Moon,
  Pencil,
  Play,
  Plus,
  Trash2,
  Unlink,
} from "lucide-react";
import type { SessionRecord, WorkspaceConfig } from "../../types/ipc";
import type { SessionHierarchy } from "../../lib/sessionHierarchy";
import { findMatchingWorkspace, getFolderBasename } from "../../lib/workspaces";
import { useT } from "../../i18n";
import { KeepAwakeMenuItem } from "./KeepAwakeButton"; // == Lane S ==

export type ContextMenuState =
  | { kind: "all"; x: number; y: number }
  | { kind: "session"; sessionId: string; x: number; y: number }
  | { kind: "workspace"; workspaceId: string; x: number; y: number };

export interface SidebarContextMenuProps {
  contextMenu: ContextMenuState;
  menuRef: React.RefObject<HTMLDivElement | null>;
  menuPos: { left: number; top: number } | null;
  menuSession: SessionRecord | null;
  menuWorkspace: WorkspaceConfig | null;
  workspaces: WorkspaceConfig[];
  defaultCwd: string;
  canMoveToOther: boolean;
  hierarchy: SessionHierarchy;
  titleById: Map<string, string>;
  onCloseMenu: () => void;
  onRenameSessionStart: (session: SessionRecord) => void;
  onWakeSession: (id: string) => void;
  onSleepSession: (id: string) => void;
  onDuplicateSession: (session: SessionRecord) => void;
  onOpenInSplit?: (session: SessionRecord) => void;
  onCopyPath: (path: string) => void;
  onOpenLeaderPicker?: (leaderId: string, anchor: { x: number; y: number }) => void;
  onStopReporting?: (sessionId: string) => void;
  onMoveSessionToWorkspace?: (session: SessionRecord, workspace: WorkspaceConfig) => void;
  onMoveSessionToOther?: (session: SessionRecord) => void;
  onCloseSession: (id: string) => void;
  /** Asks for confirmation before closing every session. */
  onCloseAllSessions: () => void;
  expandWorkspace: (id: string) => void;
  onOpenLauncherForWorkspace?: (workspace: WorkspaceConfig) => void;
  onWorkspaceRenameStart: (ws: WorkspaceConfig) => void;
  onRemoveWorkspace?: (id: string) => void;
}

export function SidebarContextMenu({
  contextMenu,
  menuRef,
  menuPos,
  menuSession,
  menuWorkspace,
  workspaces,
  defaultCwd,
  canMoveToOther,
  hierarchy,
  titleById,
  onCloseMenu,
  onRenameSessionStart,
  onWakeSession,
  onSleepSession,
  onDuplicateSession,
  onOpenInSplit,
  onCopyPath,
  onOpenLeaderPicker,
  onStopReporting,
  onMoveSessionToWorkspace,
  onMoveSessionToOther,
  onCloseSession,
  onCloseAllSessions,
  expandWorkspace,
  onOpenLauncherForWorkspace,
  onWorkspaceRenameStart,
  onRemoveWorkspace,
}: SidebarContextMenuProps) {
  const t = useT();

  if (!menuSession && !menuWorkspace && contextMenu.kind !== "all") return null;

  const closeAllItem = (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        onCloseMenu();
        onCloseAllSessions();
      }}
      className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-danger-text)] hover:bg-[var(--velox-danger-bg)] flex items-center gap-2 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
    >
      <Trash2 className="w-3.5 h-3.5" />
      <span>{t("sidebar.menu.closeAll")}</span>
    </button>
  );

  return (
    <div
      ref={menuRef}
      role="menu"
      className="fixed z-50 min-w-[188px] py-1 rounded-[var(--velox-radius-lg)] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] animate-velox-pop-in"
      style={{
        left: menuPos?.left ?? contextMenu.x,
        top: menuPos?.top ?? contextMenu.y,
        visibility: menuPos ? "visible" : "hidden",
      }}
    >
      {contextMenu.kind === "all" && closeAllItem}

      {menuSession && (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => onRenameSessionStart(menuSession)}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            <span>{t("sidebar.menu.rename")}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              if (menuSession.status === "sleeping" || menuSession.status === "exited") {
                onWakeSession(menuSession.id);
              } else {
                onSleepSession(menuSession.id);
              }
            }}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
          >
            {menuSession.status === "sleeping" || menuSession.status === "exited" ? (
              <>
                <Play className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
                <span>{t("sidebar.menu.wake")}</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
                <span>{t("sidebar.menu.sleep")}</span>
              </>
            )}
          </button>

          {/* == Lane S == */}
          <KeepAwakeMenuItem session={menuSession} onDone={onCloseMenu} />

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onDuplicateSession(menuSession);
            }}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            <span>{t("sidebar.menu.duplicate")}</span>
          </button>

          {onOpenInSplit && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onCloseMenu();
                onOpenInSplit(menuSession);
              }}
              className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Columns2 className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
              <span>{t("sidebar.menu.openInSplit")}</span>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onCopyPath(menuSession.cwd);
            }}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
          >
            <ClipboardCopy className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            <span>{t("sidebar.menu.copyPath")}</span>
          </button>

          {(onOpenLeaderPicker ||
            (onStopReporting && hierarchy.leaderOf.has(menuSession.id))) && (
            <>
              <div className="my-1 border-t border-[var(--velox-border-subtle)]" />
              {onOpenLeaderPicker && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const anchor = { x: contextMenu.x, y: contextMenu.y };
                    onCloseMenu();
                    onOpenLeaderPicker(menuSession.id, anchor);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Crown className="w-3.5 h-3.5 text-[var(--velox-warning-text)]" />
                  <span>{t("team.action.chooseVassals")}</span>
                </button>
              )}
              {onStopReporting &&
                hierarchy.leaderOf.has(menuSession.id) &&
                (() => {
                  const link = hierarchy.leaderOf.get(menuSession.id);
                  const lTitle = link
                    ? (titleById.get(link.leaderId) ?? link.leaderId.slice(0, 8))
                    : "";
                  return (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onCloseMenu();
                        onStopReporting(menuSession.id);
                      }}
                      className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <Unlink className="w-3.5 h-3.5 text-[var(--velox-ink-muted)] shrink-0" />
                      <span className="truncate">
                        {t("team.action.stopReportingTo", { leader: lTitle })}
                      </span>
                    </button>
                  );
                })()}
            </>
          )}

          {onMoveSessionToWorkspace &&
            workspaces.length > 0 &&
            (() => {
              const currentWs = findMatchingWorkspace(menuSession.cwd, workspaces);
              const targets = workspaces.filter((w) => w.id !== currentWs?.id);
              const showMoveToOther =
                Boolean(currentWs) && canMoveToOther && Boolean(onMoveSessionToOther);
              if (targets.length === 0 && !showMoveToOther) return null;
              return (
                <>
                  <div className="my-1 border-t border-[var(--velox-border-subtle)]" />
                  <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                    {t("sidebar.menu.moveToWorkspace")}
                  </div>
                  {targets.map((ws) => (
                    <button
                      key={ws.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onCloseMenu();
                        expandWorkspace(ws.id);
                        onMoveSessionToWorkspace(menuSession, ws);
                      }}
                      className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <Folder className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] shrink-0" />
                      <span className="truncate">{ws.name}</span>
                    </button>
                  ))}
                  {showMoveToOther && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onCloseMenu();
                        onMoveSessionToOther?.(menuSession);
                      }}
                      className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <Folder className="w-3.5 h-3.5 text-[var(--velox-ink-muted)] shrink-0" />
                      <span className="truncate">
                        {defaultCwd
                          ? t("sidebar.otherWithFolder", { folder: getFolderBasename(defaultCwd) })
                          : t("sidebar.other")}
                      </span>
                    </button>
                  )}
                </>
              );
            })()}

          <div className="my-1 border-t border-[var(--velox-border-subtle)]" />

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onCloseSession(menuSession.id);
            }}
            className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-danger-text)] hover:bg-[var(--velox-danger-bg)] flex items-center gap-2 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t("sidebar.menu.close")}</span>
          </button>
          {closeAllItem}
        </>
      )}

      {menuWorkspace && (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              expandWorkspace(menuWorkspace.id);
              onOpenLauncherForWorkspace?.(menuWorkspace);
            }}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
            <span className="truncate">{t("sidebar.workspace.newHere")}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => onWorkspaceRenameStart(menuWorkspace)}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            <span>{t("sidebar.workspace.rename")}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onCopyPath(menuWorkspace.path);
            }}
            className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
          >
            <ClipboardCopy className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
            <span>{t("sidebar.menu.copyPath")}</span>
          </button>

          <div className="my-1 border-t border-[var(--velox-border-subtle)]" />

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCloseMenu();
              onRemoveWorkspace?.(menuWorkspace.id);
            }}
            className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-danger-text)] hover:bg-[var(--velox-danger-bg)] flex items-center gap-2 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t("sidebar.workspace.remove")}</span>
          </button>
        </>
      )}
    </div>
  );
}
