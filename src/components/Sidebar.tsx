import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  Moon,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Radio,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type {
  AgentKind,
  LocalMessageEvent,
  SessionRecord,
  TeamSnapshot,
  WorkspaceConfig,
} from "../types/ipc";
import type { AgentActivity } from "../lib/agentActivity";
import { partitionSessions } from "../hooks/useSessions";
import {
  findMatchingWorkspace,
  getFolderBasename,
  getOrderedVisibleSessions,
  getWorkspaceRelativeSubpath,
  groupSessionsByWorkspace,
} from "../lib/workspaces";
import { AgentIcon } from "./icons/AgentIcons";
import { AgentCrew } from "./icons/AgentCrew";
import {
  TeamSidebarSection,
  type SelectedRemoteTarget,
} from "./team/TeamSidebarSection";

const DRAG_THRESHOLD_PX = 5;
const SLEEPING_CLICK_DELAY_MS = 220;
const COLLAPSED_WORKSPACES_KEY = "velox.collapsedWorkspaces";
const OTHER_DROP_TARGET = "__other__";

export interface SidebarProps {
  sessions: SessionRecord[];
  /** Saved project workspace folders pinned in the sidebar. */
  workspaces?: WorkspaceConfig[];
  /** Default workspace directory used when moving a session out of a workspace into Other. */
  defaultCwd?: string;
  /** Whether moving a session into Other (defaultCwd) places it outside all configured workspaces. */
  canMoveToOther?: boolean;
  /** What each awake agent is doing, read from its screen. */
  activity: Record<string, AgentActivity | null>;
  /** Awake sessions that finished a work turn and haven't been viewed yet. */
  completedSessions?: Record<string, boolean>;
  activeSessionId: string | null;
  team?: TeamSnapshot | null;
  localMessages?: LocalMessageEvent[];
  selectedRemote?: SelectedRemoteTarget | null;
  onSelectSession: (id: string) => void;
  onDismissLocalMessage?: (id: string) => void;
  onSelectRemote?: (target: SelectedRemoteTarget) => void;
  onToggleShare?: (id: string, shared: boolean) => void;
  onWakeSession: (id: string) => void;
  onSleepSession: (id: string) => void;
  onCloseSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onMoveSessionToWorkspace?: (session: SessionRecord, workspace: WorkspaceConfig) => void;
  onMoveSessionToOther?: (session: SessionRecord) => void;
  onDuplicateSession: (session: SessionRecord) => void;
  onCopyPath: (path: string) => void;
  onReorderSessions: (sessionIds: string[]) => void;
  onSleepIdleSessions: () => void;
  onOpenLauncher: () => void;
  onOpenLauncherForWorkspace?: (workspace: WorkspaceConfig) => void;
  onAddWorkspace?: () => void;
  onRemoveWorkspace?: (id: string) => void;
  onRenameWorkspace?: (id: string, name: string) => void;
  onLaunchAgentKind?: (kind: AgentKind) => void;
  onOpenSettings?: () => void;
}

const ANIMATION_STEP_MS = 100;
const PULSE_PERIOD_MS = 1100;

const WORKING_ACCENT: Record<AgentKind, string> = {
  claude: "#F08F69",
  agy: "#60A5FA",
  codex: "#19C37D",
  opencode: "#F4F2F0",
  shell: "#94A3B8",
};

/**
 * Animates working agent icons, orbital rings, and status dots from a single low-frequency
 * timer (10 Hz) that pauses when hidden and stops completely when idle. Intentionally does
 * NOT bail out on `prefers-reduced-motion: reduce` because Windows "Best performance" mode
 * sets that media query globally and would freeze the working indicator completely.
 */
function useIconAnimation(rootRef: React.RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;

    let step = 0;
    const tick = () => {
      if (document.hidden) return;
      const root = rootRef.current;
      if (!root) return;

      step = (step + 1) % 24;
      const now = performance.now();
      const phase = ((now % PULSE_PERIOD_MS) / PULSE_PERIOD_MS) * Math.PI * 2;
      const sinP = Math.sin(phase);
      const cosP = Math.cos(phase);

      // Half-spoke 15° steps break Claude's 12-fold symmetry so every tick clearly reads as spin.
      const claudeDeg = step * 15;
      const claudeScale = (1 + 0.06 * sinP).toFixed(3);
      const floatY = (sinP * 2.2).toFixed(1);
      const floatScale = (1 + 0.055 * cosP).toFixed(3);
      const floatOpacity = (0.76 + 0.24 * cosP).toFixed(2);
      const orbitDeg = (step % 12) * 30;
      const dotOpacity = (0.3 + 0.7 * (0.5 + 0.5 * cosP)).toFixed(2);
      const dotScale = (0.78 + 0.36 * (0.5 + 0.5 * cosP)).toFixed(2);

      root.querySelectorAll<HTMLElement>("[data-anim]").forEach((icon) => {
        if (icon.dataset.anim === "spin") {
          icon.style.transform = `rotate(${claudeDeg}deg) scale(${claudeScale})`;
        } else {
          icon.style.transform = `translateY(${floatY}px) scale(${floatScale})`;
          icon.style.opacity = floatOpacity;
        }
      });

      root.querySelectorAll<HTMLElement>("[data-anim-orbit]").forEach((ring) => {
        ring.style.transform = `rotate(${orbitDeg}deg)`;
      });

      root.querySelectorAll<HTMLElement>("[data-anim-dot]").forEach((dot) => {
        dot.style.opacity = dotOpacity;
        dot.style.transform = `scale(${dotScale})`;
      });
    };

    tick();
    const timer = window.setInterval(tick, ANIMATION_STEP_MS);
    return () => window.clearInterval(timer);
  }, [rootRef, active]);
}

function loadCollapsedWorkspaces(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_WORKSPACES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, boolean>;
    }
  } catch {
    // Ignore storage read failures
  }
  return {};
}

function saveCollapsedWorkspaces(map: Record<string, boolean>) {
  try {
    localStorage.setItem(COLLAPSED_WORKSPACES_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage write failures
  }
}

function formatMemory(mb: number): string {
  if (mb < 0.5) return "0 MB";
  return `${Math.round(mb)} MB`;
}

type ContextMenuState =
  | { kind: "session"; sessionId: string; x: number; y: number }
  | { kind: "workspace"; workspaceId: string; x: number; y: number };

export const Sidebar = memo(function Sidebar({
  sessions,
  workspaces = [],
  defaultCwd = "",
  canMoveToOther = false,
  activity,
  completedSessions = {},
  activeSessionId,
  team = null,
  localMessages = [],
  selectedRemote = null,
  onSelectSession,
  onDismissLocalMessage,
  onSelectRemote,
  onToggleShare,
  onWakeSession,
  onSleepSession,
  onCloseSession,
  onRenameSession,
  onMoveSessionToWorkspace,
  onMoveSessionToOther,
  onDuplicateSession,
  onCopyPath,
  onReorderSessions,
  onSleepIdleSessions,
  onOpenLauncher,
  onOpenLauncherForWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
  onRenameWorkspace,
  onLaunchAgentKind,
  onOpenSettings,
}: SidebarProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renamingWorkspaceId, setRenamingWorkspaceId] = useState<string | null>(null);
  const [renameWorkspaceValue, setRenameWorkspaceValue] = useState("");
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>(() =>
    loadCollapsedWorkspaces(),
  );
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [dragState, setDragState] = useState<{
    sessionId: string;
    groupKey: string;
    dragIndex: number;
    insertSlot: number;
    targetWorkspaceId: string | null;
  } | null>(null);

  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameWorkspaceInputRef = useRef<HTMLInputElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const workspaceDropRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const otherDropRef = useRef<HTMLDivElement | null>(null);
  const groupListsRef = useRef<Map<string, SessionRecord[]>>(new Map());
  const sessionsRef = useRef<SessionRecord[]>(sessions);
  sessionsRef.current = sessions;
  const workspacesRef = useRef<WorkspaceConfig[]>(workspaces);
  workspacesRef.current = workspaces;
  const onMoveToWorkspaceRef = useRef(onMoveSessionToWorkspace);
  onMoveToWorkspaceRef.current = onMoveSessionToWorkspace;
  const onMoveToOtherRef = useRef(onMoveSessionToOther);
  onMoveToOtherRef.current = onMoveSessionToOther;
  const canMoveToOtherRef = useRef(canMoveToOther);
  canMoveToOtherRef.current = canMoveToOther;
  const suppressClickRef = useRef(false);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const pendingSleepSelectRef = useRef<number | undefined>(undefined);

  const cancelPendingSleepSelect = () => {
    if (pendingSleepSelectRef.current !== undefined) {
      window.clearTimeout(pendingSleepSelectRef.current);
      pendingSleepSelectRef.current = undefined;
    }
  };

  const anyWorking = useMemo(
    () => sessions.some((s) => activity[s.id] === "working"),
    [sessions, activity],
  );
  useIconAnimation(asideRef, anyWorking);

  const hasWorkspaces = workspaces.length > 0;
  const trimmedFilter = filterQuery.trim().toLowerCase();

  const filteredSessions = useMemo(() => {
    if (!trimmedFilter) return sessions;
    return sessions.filter((s) => {
      const kind = s.activeAgent ?? s.agentKind;
      return (
        s.title.toLowerCase().includes(trimmedFilter) ||
        s.cwd.toLowerCase().includes(trimmedFilter) ||
        kind.toLowerCase().includes(trimmedFilter) ||
        (s.profile && s.profile.toLowerCase().includes(trimmedFilter))
      );
    });
  }, [sessions, trimmedFilter]);

  const totalAwakeCount = useMemo(
    () => sessions.filter((s) => s.status !== "sleeping" && s.status !== "exited").length,
    [sessions],
  );

  const flatGroups = useMemo(() => partitionSessions(filteredSessions), [filteredSessions]);

  const workspaceView = useMemo(() => {
    if (!hasWorkspaces) return null;
    const grouped = groupSessionsByWorkspace(filteredSessions, workspaces);
    const visibleWorkspaceGroups = trimmedFilter
      ? grouped.workspaceGroups.filter(
          (g) =>
            g.sessions.length > 0 ||
            g.workspace.name.toLowerCase().includes(trimmedFilter) ||
            g.workspace.path.toLowerCase().includes(trimmedFilter),
        )
      : grouped.workspaceGroups;
    const ungroupedPartition = partitionSessions(grouped.ungrouped);
    return {
      workspaceGroups: visibleWorkspaceGroups,
      ungrouped: ungroupedPartition,
    };
  }, [hasWorkspaces, filteredSessions, workspaces, trimmedFilter]);

  // Populate bucket lookup map for drag-reorder before render handlers fire.
  const nextGroupLists = new Map<string, SessionRecord[]>();
  if (workspaceView) {
    for (const g of workspaceView.workspaceGroups) {
      nextGroupLists.set(`ws:${g.workspace.id}:awake`, g.awake);
      nextGroupLists.set(`ws:${g.workspace.id}:sleeping`, g.sleeping);
      nextGroupLists.set(`ws:${g.workspace.id}:exited`, g.exited);
    }
    nextGroupLists.set("other:awake", workspaceView.ungrouped.awake);
    nextGroupLists.set("other:sleeping", workspaceView.ungrouped.sleeping);
    nextGroupLists.set("other:exited", workspaceView.ungrouped.exited);
  } else {
    nextGroupLists.set("awake", flatGroups.awake);
    nextGroupLists.set("sleeping", flatGroups.sleeping);
    nextGroupLists.set("exited", flatGroups.exited);
  }
  groupListsRef.current = nextGroupLists;

  // Map each session to its global 1-9 shortcut index matching top-to-bottom sidebar order
  const shortcutIndexById = useMemo(() => {
    const map = new Map<string, number>();
    let visible: SessionRecord[];
    if (!trimmedFilter) {
      if (workspaceView) {
        visible = [
          ...workspaceView.workspaceGroups.flatMap((g) => g.sessions),
          ...workspaceView.ungrouped.visible,
        ];
      } else {
        visible = flatGroups.visible;
      }
    } else {
      visible = getOrderedVisibleSessions(sessions, workspaces);
    }
    for (let i = 0; i < Math.min(9, visible.length); i++) {
      map.set(visible[i].id, i + 1);
    }
    return map;
  }, [trimmedFilter, workspaceView, flatGroups, sessions, workspaces]);

  const onReorderRef = useRef(onReorderSessions);
  onReorderRef.current = onReorderSessions;

  useEffect(
    () => () => {
      cleanupDragRef.current?.();
      cancelPendingSleepSelect();
    },
    [],
  );

  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  useEffect(() => {
    if (renamingWorkspaceId && renameWorkspaceInputRef.current) {
      renameWorkspaceInputRef.current.focus();
      renameWorkspaceInputRef.current.select();
    }
  }, [renamingWorkspaceId]);

  useEffect(() => {
    if (filterOpen) {
      filterInputRef.current?.focus();
    } else {
      setFilterQuery("");
    }
  }, [filterOpen]);

  useLayoutEffect(() => {
    if (!contextMenu) {
      setMenuPos(null);
      return;
    }
    const menu = menuRef.current;
    if (!menu) return;
    const rect = menu.getBoundingClientRect();
    const margin = 8;
    setMenuPos({
      left: Math.max(margin, Math.min(contextMenu.x, window.innerWidth - rect.width - margin)),
      top: Math.max(margin, Math.min(contextMenu.y, window.innerHeight - rect.height - margin)),
    });
  }, [contextMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      close();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("wheel", close, { capture: true, passive: true });
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("wheel", close, true);
      window.removeEventListener("blur", close);
    };
  }, [contextMenu]);

  const toggleWorkspaceCollapsed = (id: string) => {
    setCollapsedWorkspaces((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      if (!next[id]) delete next[id];
      saveCollapsedWorkspaces(next);
      return next;
    });
  };

  const expandWorkspace = (id: string) => {
    setCollapsedWorkspaces((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      saveCollapsedWorkspaces(next);
      return next;
    });
  };

  const handleRenameStart = (session: SessionRecord) => {
    cancelPendingSleepSelect();
    setContextMenu(null);
    setRenamingWorkspaceId(null);
    setRenamingId(session.id);
    setRenameValue(session.title);
  };

  const handleRenameConfirm = (id: string) => {
    const trimmed = renameValue.trim();
    const existing = sessions.find((s) => s.id === id);
    if (trimmed && existing && trimmed !== existing.title) {
      onRenameSession(id, trimmed);
    }
    setRenamingId(null);
    setRenameValue("");
  };

  const handleRenameCancel = () => {
    setRenamingId(null);
    setRenameValue("");
  };

  const handleWorkspaceRenameStart = (ws: WorkspaceConfig) => {
    setContextMenu(null);
    setRenamingId(null);
    setRenamingWorkspaceId(ws.id);
    setRenameWorkspaceValue(ws.name);
  };

  const handleWorkspaceRenameConfirm = (id: string) => {
    const trimmed = renameWorkspaceValue.trim();
    const existing = workspaces.find((w) => w.id === id);
    if (trimmed && existing && trimmed !== existing.name) {
      onRenameWorkspace?.(id, trimmed);
    }
    setRenamingWorkspaceId(null);
    setRenameWorkspaceValue("");
  };

  const handleWorkspaceRenameCancel = () => {
    setRenamingWorkspaceId(null);
    setRenameWorkspaceValue("");
  };

  const handleRowPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    session: SessionRecord,
    groupKey: string,
    index: number,
  ) => {
    if (trimmedFilter) return; // Disable drag-reorder while filtered
    if (e.button !== 0 || renamingId === session.id) return;
    if ((e.target as HTMLElement).closest("button, input")) return;
    const canMoveBetweenWorkspaces =
      workspacesRef.current.length > 0 && Boolean(onMoveToWorkspaceRef.current);
    const canReorderInGroup = (groupListsRef.current.get(groupKey)?.length ?? 0) > 1;
    if (!canMoveBetweenWorkspaces && !canReorderInGroup) return;

    cleanupDragRef.current?.();

    const sourceWorkspaceId = groupKey.startsWith("ws:") ? groupKey.split(":")[1] : null;
    const startX = e.clientX;
    const startY = e.clientY;
    const pointerId = e.pointerId;
    let dragging = false;
    let lastSlot = index;
    let lastTargetWorkspaceId: string | null = null;

    const cleanup = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", onBlur);
      document.body.style.cursor = "";
      cleanupDragRef.current = null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        dragging = true;
        suppressClickRef.current = true;
        setContextMenu(null);
        document.body.style.cursor = "grabbing";
      }

      // Check whether the pointer is hovering over a DIFFERENT workspace drop zone or Other.
      let hoveredWorkspaceId: string | null = null;
      if (canMoveBetweenWorkspaces) {
        for (const [wsId, el] of workspaceDropRefs.current.entries()) {
          if (wsId === sourceWorkspaceId) continue;
          const rect = el.getBoundingClientRect();
          if (
            ev.clientX >= rect.left &&
            ev.clientX <= rect.right &&
            ev.clientY >= rect.top &&
            ev.clientY <= rect.bottom
          ) {
            hoveredWorkspaceId = wsId;
            break;
          }
        }
        if (
          !hoveredWorkspaceId &&
          sourceWorkspaceId !== null &&
          canMoveToOtherRef.current &&
          onMoveToOtherRef.current &&
          otherDropRef.current
        ) {
          const otherRect = otherDropRef.current.getBoundingClientRect();
          const asideRect = asideRef.current?.getBoundingClientRect();
          const withinX = asideRect
            ? ev.clientX >= asideRect.left && ev.clientX <= asideRect.right
            : ev.clientX >= otherRect.left && ev.clientX <= otherRect.right;
          if (withinX && ev.clientY >= otherRect.top && ev.clientY <= Math.max(otherRect.bottom, otherRect.top + 80)) {
            hoveredWorkspaceId = OTHER_DROP_TARGET;
          }
        }
      }
      lastTargetWorkspaceId = hoveredWorkspaceId;

      const list = groupListsRef.current.get(groupKey) ?? [];
      let slot = list.length;
      if (!hoveredWorkspaceId) {
        for (let i = 0; i < list.length; i += 1) {
          const el = rowRefs.current.get(list[i].id);
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (ev.clientY < rect.top + rect.height / 2) {
            slot = i;
            break;
          }
        }
      }
      lastSlot = slot;
      const currentDragIdx = list.findIndex((s) => s.id === session.id);
      if (currentDragIdx < 0) return;
      setDragState({
        sessionId: session.id,
        groupKey,
        dragIndex: currentDragIdx,
        insertSlot: hoveredWorkspaceId ? -1 : slot,
        targetWorkspaceId: hoveredWorkspaceId,
      });
    };

    const finishDrag = (commit: boolean) => {
      cleanup();
      if (dragging) {
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        if (commit) {
          if (lastTargetWorkspaceId === OTHER_DROP_TARGET && onMoveToOtherRef.current) {
            onMoveToOtherRef.current(session);
          } else if (lastTargetWorkspaceId && onMoveToWorkspaceRef.current) {
            const targetWs = workspacesRef.current.find(
              (w) => w.id === lastTargetWorkspaceId,
            );
            if (targetWs) {
              expandWorkspace(targetWs.id);
              onMoveToWorkspaceRef.current(session, targetWs);
            }
          } else {
            const list = groupListsRef.current.get(groupKey) ?? [];
            const curIdx = list.findIndex((s) => s.id === session.id);
            if (curIdx >= 0 && lastSlot !== curIdx && lastSlot !== curIdx + 1) {
              const nextBucket = [...list];
              const [moved] = nextBucket.splice(curIdx, 1);
              const targetIdx = lastSlot > curIdx ? lastSlot - 1 : lastSlot;
              nextBucket.splice(targetIdx, 0, moved);

              // Splice the reordered bucket back into the full session order in-place.
              const bucketIdSet = new Set(list.map((s) => s.id));
              let bucketCursor = 0;
              const allIds = sessionsRef.current.map((s) =>
                bucketIdSet.has(s.id) ? nextBucket[bucketCursor++].id : s.id,
              );
              onReorderRef.current(allIds);
            }
          }
        }
      }
      setDragState(null);
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      finishDrag(ev.type === "pointerup");
    };

    const onBlur = () => finishDrag(false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", onBlur);
    cleanupDragRef.current = cleanup;
  };

  const renderGroupRows = (
    groupKey: string,
    list: SessionRecord[],
    workspacePath?: string,
  ) =>
    list.map((session, index) => {
      const isActiveDragGroup =
        dragState?.groupKey === groupKey && !dragState.targetWorkspaceId;
      const showBefore =
        isActiveDragGroup &&
        dragState.insertSlot === index &&
        dragState.insertSlot !== dragState.dragIndex &&
        dragState.insertSlot !== dragState.dragIndex + 1;
      const showAfter =
        isActiveDragGroup &&
        index === list.length - 1 &&
        dragState.insertSlot === list.length &&
        dragState.dragIndex !== list.length - 1;
      const dropIndicator = showBefore ? "before" : showAfter ? "after" : null;

      return (
        <SessionRow
          key={session.id}
          rowRef={(el) => {
            if (el) rowRefs.current.set(session.id, el);
            else rowRefs.current.delete(session.id);
          }}
          session={session}
          workspacePath={workspacePath}
          shortcutIndex={shortcutIndexById.get(session.id)}
          activity={activity[session.id] ?? null}
          isCompleted={Boolean(completedSessions[session.id])}
          isActive={activeSessionId === session.id}
          isRenaming={renamingId === session.id}
          isDragging={dragState?.sessionId === session.id}
          dropIndicator={dropIndicator}
          renameValue={renameValue}
          renameInputRef={renameInputRef}
          onPointerDown={(e) => {
            if (e.detail >= 2) cancelPendingSleepSelect();
            handleRowPointerDown(e, session, groupKey, index);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (renamingId === session.id) return;
            setContextMenu({ kind: "session", sessionId: session.id, x: e.clientX, y: e.clientY });
          }}
          onSelect={(id, clickDetail) => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            if (session.status === "sleeping") {
              cancelPendingSleepSelect();
              // A double-click renames the sleeping tab; defer waking briefly so click 1
              // doesn't wake and move the row out from under click 2.
              if (clickDetail >= 2) return;
              pendingSleepSelectRef.current = window.setTimeout(() => {
                pendingSleepSelectRef.current = undefined;
                onSelectSession(id);
              }, SLEEPING_CLICK_DELAY_MS);
              return;
            }
            cancelPendingSleepSelect();
            onSelectSession(id);
          }}
          teamEnabled={Boolean(team?.enabled)}
          onToggleShare={onToggleShare}
          onWake={onWakeSession}
          onSleep={onSleepSession}
          onClose={onCloseSession}
          onRenameStart={handleRenameStart}
          onRenameChange={setRenameValue}
          onRenameConfirm={handleRenameConfirm}
          onRenameCancel={handleRenameCancel}
        />
      );
    });

  const menuSession =
    contextMenu?.kind === "session"
      ? (sessions.find((s) => s.id === contextMenu.sessionId) ?? null)
      : null;

  const menuWorkspace =
    contextMenu?.kind === "workspace"
      ? (workspaces.find((w) => w.id === contextMenu.workspaceId) ?? null)
      : null;

  const noFilterMatches =
    Boolean(trimmedFilter) &&
    filteredSessions.length === 0 &&
    (!workspaceView || workspaceView.workspaceGroups.length === 0);

  return (
    <aside
      ref={asideRef}
      className="velox-sidebar w-[256px] shrink-0 flex flex-col h-full select-none overflow-hidden"
    >
      {/* Header with filter toggle, Add Workspace & "+ New" launcher button */}
      <div className="flex items-center justify-between h-11 px-3 border-b border-white/[0.06]">
        <span className="text-[12.5px] font-medium text-[var(--velox-ink-secondary)]">
          Sessions
          {sessions.length > 0 && (
            <span className="ml-1.5 font-mono text-[11px] text-[var(--velox-ink-muted)] tabular-nums">
              {totalAwakeCount}/{sessions.length}
            </span>
          )}
        </span>
        <div className="flex items-center gap-1">
          {(sessions.length > 1 || hasWorkspaces) && (
            <button
              type="button"
              onClick={() => setFilterOpen((v) => !v)}
              title="Filter sessions & workspaces"
              aria-label="Filter sessions"
              className={`h-7 w-7 inline-flex items-center justify-center rounded-md transition-colors cursor-pointer ${
                filterOpen || filterQuery
                  ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                  : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}
          {onAddWorkspace && (
            <button
              type="button"
              onClick={onAddWorkspace}
              title="Add workspace folder"
              aria-label="Add workspace folder"
              className="h-7 w-7 inline-flex items-center justify-center rounded-md text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] active:scale-[0.95] transition-all cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenLauncher}
            title="New agent session (Ctrl+N)"
            aria-label="New agent session"
            className="h-7 px-2.5 inline-flex items-center gap-1 rounded-md bg-[var(--velox-accent)]/15 hover:bg-[var(--velox-accent)]/25 active:scale-[0.97] text-[var(--velox-accent-soft)] border border-[var(--velox-accent)]/30 text-[12px] font-medium transition-all duration-150 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
        </div>
      </div>

      {/* Collapsible inline filter input */}
      {filterOpen && (
        <div className="px-2.5 py-2 border-b border-white/[0.06] animate-velox-toast-in">
          <div className="flex items-center gap-1.5 px-2 h-7 rounded-md bg-[var(--velox-canvas)]/75 border border-white/[0.09] focus-within:border-[var(--velox-accent)]/55 transition-colors">
            <Search className="w-3 h-3 text-[var(--velox-ink-muted)] shrink-0" />
            <input
              ref={filterInputRef}
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setFilterOpen(false);
                }
              }}
              placeholder="Filter sessions..."
              className="flex-1 min-w-0 bg-transparent text-[12px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)] outline-none"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery("")}
                aria-label="Clear filter"
                className="text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Session & Workspace list */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
        {workspaceView ? (
          <>
            {/* Workspaces section */}
            <div className="space-y-1.5">
              <div className="px-1.5 pb-0.5 flex items-center justify-between">
                <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                  Workspaces
                </span>
                {onAddWorkspace && (
                  <button
                    type="button"
                    onClick={onAddWorkspace}
                    title="Add workspace folder"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
                  >
                    <FolderPlus className="w-3 h-3" />
                    <span>Add</span>
                  </button>
                )}
              </div>

              {workspaceView.workspaceGroups.map((group) => {
                const { workspace } = group;
                const isCollapsed = !trimmedFilter && Boolean(collapsedWorkspaces[workspace.id]);
                const hasActiveChild = group.sessions.some((s) => s.id === activeSessionId);
                const hasBlockedChild = group.awake.some((s) => activity[s.id] === "blocked");
                const hasWorkingChild = group.awake.some((s) => activity[s.id] === "working");
                const hasDoneChild = group.awake.some(
                  (s) =>
                    completedSessions[s.id] &&
                    activity[s.id] !== "working" &&
                    activity[s.id] !== "blocked",
                );
                const isRenamingWs = renamingWorkspaceId === workspace.id;
                const isDropTarget = dragState?.targetWorkspaceId === workspace.id;

                return (
                  <div
                    key={workspace.id}
                    ref={(el) => {
                      if (el) workspaceDropRefs.current.set(workspace.id, el);
                      else workspaceDropRefs.current.delete(workspace.id);
                    }}
                    className={`space-y-1 rounded-lg transition-all duration-150 ${
                      isDropTarget
                        ? "ring-1 ring-[var(--velox-accent)] bg-[var(--velox-accent)]/[0.11] p-0.5 -m-0.5"
                        : ""
                    }`}
                  >
                    {/* Workspace folder header */}
                    <div
                      role="button"
                      tabIndex={0}
                      title={`${workspace.name} — ${workspace.path}`}
                      onClick={() => {
                        if (!isRenamingWs) toggleWorkspaceCollapsed(workspace.id);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({
                          kind: "workspace",
                          workspaceId: workspace.id,
                          x: e.clientX,
                          y: e.clientY,
                        });
                      }}
                      onKeyDown={(e) => {
                        if (!isRenamingWs && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          toggleWorkspaceCollapsed(workspace.id);
                        }
                      }}
                      className={`group flex items-center gap-1.5 px-1.5 py-1 rounded-lg transition-colors cursor-pointer ${
                        isDropTarget
                          ? "bg-[var(--velox-accent)]/20 text-[var(--velox-ink)]"
                          : hasActiveChild && isCollapsed
                            ? "bg-[var(--velox-active)]/75 text-[var(--velox-ink)]"
                            : "hover:bg-[var(--velox-hover)]/75 text-[var(--velox-ink-secondary)]"
                      }`}
                    >
                      <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0 text-[var(--velox-ink-muted)]">
                        {isCollapsed ? (
                          <ChevronRight className="w-3 h-3" />
                        ) : (
                          <ChevronDown className="w-3 h-3" />
                        )}
                      </span>

                      {isCollapsed ? (
                        <Folder
                          className={`w-3.5 h-3.5 shrink-0 ${
                            hasActiveChild
                              ? "text-[var(--velox-accent-soft)]"
                              : "text-[var(--velox-ink-muted)]"
                          }`}
                        />
                      ) : (
                        <FolderOpen
                          className={`w-3.5 h-3.5 shrink-0 ${
                            hasActiveChild
                              ? "text-[var(--velox-accent-soft)]"
                              : "text-[var(--velox-ink-soft)]"
                          }`}
                        />
                      )}

                      {isRenamingWs ? (
                        <input
                          ref={renameWorkspaceInputRef}
                          autoFocus
                          type="text"
                          value={renameWorkspaceValue}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameWorkspaceValue(e.target.value)}
                          onBlur={() => handleWorkspaceRenameConfirm(workspace.id)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.preventDefault();
                              handleWorkspaceRenameConfirm(workspace.id);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              handleWorkspaceRenameCancel();
                            }
                          }}
                          className="flex-1 min-w-0 bg-[var(--velox-canvas)] border border-[var(--velox-accent)]/55 rounded px-1.5 py-0.5 text-[12px] text-[var(--velox-ink)] outline-none"
                        />
                      ) : (
                        <span
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            handleWorkspaceRenameStart(workspace);
                          }}
                          className="flex-1 min-w-0 truncate text-[12px] font-medium text-[var(--velox-ink)]"
                        >
                          {workspace.name}
                        </span>
                      )}

                      {/* Compact status dots when collapsed so finished/working/blocked agents never hide */}
                      {isCollapsed && (hasBlockedChild || hasWorkingChild || hasDoneChild) && (
                        <span className="flex items-center gap-1 shrink-0">
                          {hasBlockedChild && (
                            <span
                              title="Session waiting for input"
                              className="w-1.5 h-1.5 rounded-full bg-rose-500"
                            />
                          )}
                          {hasWorkingChild && (
                            <span
                              title="Session working"
                              data-anim-dot
                              className="w-1.5 h-1.5 rounded-full bg-[var(--velox-accent-soft)]"
                            />
                          )}
                          {hasDoneChild && (
                            <span
                              title="Session finished"
                              className="w-1.5 h-1.5 rounded-full bg-[#22C55E]"
                            />
                          )}
                        </span>
                      )}

                      {isDropTarget ? (
                        <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--velox-accent)]/25 text-[var(--velox-accent-soft)]">
                          Drop here
                        </span>
                      ) : (
                        <>
                          {group.sessions.length > 0 && (
                            <span className="shrink-0 font-mono text-[10px] text-[var(--velox-ink-muted)] tabular-nums group-hover:hidden">
                              {group.sessions.length}
                            </span>
                          )}

                          {/* Hover menu button + always-visible "+" launch button for this workspace */}
                          <div className="shrink-0 flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setContextMenu({
                                  kind: "workspace",
                                  workspaceId: workspace.id,
                                  x: rect.right,
                                  y: rect.bottom + 4,
                                });
                              }}
                              title="Workspace options"
                              aria-label={`Workspace options for ${workspace.name}`}
                              className="hidden group-hover:flex h-5 w-5 items-center justify-center rounded text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-white/[0.08] transition-colors cursor-pointer"
                            >
                              <MoreHorizontal className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                expandWorkspace(workspace.id);
                                onOpenLauncherForWorkspace?.(workspace);
                              }}
                              title={`New session in ${workspace.name}`}
                              aria-label={`New session in ${workspace.name}`}
                              className="h-5 w-5 flex items-center justify-center rounded bg-white/[0.04] hover:bg-[var(--velox-accent)]/25 text-[var(--velox-ink-soft)] hover:text-[var(--velox-accent-soft)] border border-white/[0.06] hover:border-[var(--velox-accent)]/40 active:scale-90 transition-all cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Workspace sessions */}
                    {!isCollapsed && (
                      <div className="ml-2 pl-1.5 border-l border-white/[0.06] space-y-1">
                        {group.sessions.length > 0 ? (
                          <>
                            {renderGroupRows(
                              `ws:${workspace.id}:awake`,
                              group.awake,
                              workspace.path,
                            )}
                            {renderGroupRows(
                              `ws:${workspace.id}:sleeping`,
                              group.sleeping,
                              workspace.path,
                            )}
                            {renderGroupRows(
                              `ws:${workspace.id}:exited`,
                              group.exited,
                              workspace.path,
                            )}
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOpenLauncherForWorkspace?.(workspace)}
                            className="w-full px-2 py-1 rounded-md text-left text-[11px] text-[var(--velox-ink-faint)] hover:text-[var(--velox-accent-soft)] hover:bg-[var(--velox-hover)]/60 flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Plus className="w-3 h-3 shrink-0" />
                            <span className="truncate">Open session in {workspace.name}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Ungrouped ("Other") sessions outside configured workspaces — also acts as a drop target */}
            {(workspaceView.ungrouped.visible.length > 0 ||
              (dragState !== null &&
                dragState.groupKey.startsWith("ws:") &&
                canMoveToOther &&
                Boolean(onMoveSessionToOther))) && (
              <div
                ref={otherDropRef}
                className={`pt-2.5 mt-2 border-t border-white/[0.06] space-y-1 rounded-lg transition-all duration-150 ${
                  dragState?.targetWorkspaceId === OTHER_DROP_TARGET
                    ? "ring-1 ring-[var(--velox-accent)] bg-[var(--velox-accent)]/[0.11] p-1.5 -mx-0.5"
                    : ""
                }`}
              >
                <div className="px-1.5 pb-0.5 flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                    Other
                  </span>
                  {dragState?.targetWorkspaceId === OTHER_DROP_TARGET ? (
                    <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--velox-accent)]/25 text-[var(--velox-accent-soft)]">
                      Drop here
                    </span>
                  ) : (
                    defaultCwd &&
                    dragState !== null &&
                    dragState.groupKey.startsWith("ws:") &&
                    canMoveToOther && (
                      <span className="truncate text-[10px] font-mono text-[var(--velox-ink-faint)]">
                        {getFolderBasename(defaultCwd)}
                      </span>
                    )
                  )}
                </div>
                {workspaceView.ungrouped.visible.length === 0 ? (
                  <div className="px-2 py-2 rounded-md border border-dashed border-white/[0.12] text-center text-[11px] text-[var(--velox-ink-muted)]">
                    Drop here to move out of workspace
                  </div>
                ) : (
                  <>
                    {renderGroupRows("other:awake", workspaceView.ungrouped.awake)}
                    {workspaceView.ungrouped.sleeping.length > 0 && (
                      <div
                        className={
                          workspaceView.ungrouped.awake.length > 0
                            ? "pt-2 mt-1.5 border-t border-white/[0.05]"
                            : ""
                        }
                      >
                        <div className="px-2 pb-1 flex items-center justify-between text-[10.5px] text-[var(--velox-ink-muted)]">
                          <span>Sleeping</span>
                          <span className="font-mono text-[10px]">0 MB</span>
                        </div>
                        <div className="space-y-1">
                          {renderGroupRows("other:sleeping", workspaceView.ungrouped.sleeping)}
                        </div>
                      </div>
                    )}
                    {workspaceView.ungrouped.exited.length > 0 && (
                      <div className="pt-2 mt-1.5 border-t border-white/[0.05]">
                        <div className="px-2 pb-1 text-[10.5px] text-[var(--velox-ink-muted)]">
                          Exited
                        </div>
                        <div className="space-y-1">
                          {renderGroupRows("other:exited", workspaceView.ungrouped.exited)}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            {renderGroupRows("awake", flatGroups.awake)}

            {flatGroups.sleeping.length > 0 && (
              <div
                className={
                  flatGroups.awake.length > 0 ? "pt-2.5 mt-2 border-t border-white/[0.06]" : ""
                }
              >
                <div className="px-2 pb-1.5 flex items-center justify-between text-[11px] text-[var(--velox-ink-muted)]">
                  <span>Sleeping</span>
                  <span className="font-mono text-[10.5px]">0 MB</span>
                </div>
                <div className="space-y-1">
                  {renderGroupRows("sleeping", flatGroups.sleeping)}
                </div>
              </div>
            )}

            {flatGroups.exited.length > 0 && (
              <div className="pt-2.5 mt-2 border-t border-white/[0.06]">
                <div className="px-2 pb-1.5 text-[11px] text-[var(--velox-ink-muted)]">
                  Exited
                </div>
                <div className="space-y-1">
                  {renderGroupRows("exited", flatGroups.exited)}
                </div>
              </div>
            )}

            {onAddWorkspace && !trimmedFilter && (
              <div className={sessions.length > 0 ? "pt-2.5 mt-2 border-t border-white/[0.06]" : "pt-2"}>
                <button
                  type="button"
                  onClick={onAddWorkspace}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-dashed border-white/[0.1] hover:border-[var(--velox-accent)]/40 bg-transparent hover:bg-[var(--velox-hover)]/60 text-[11.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] flex items-center gap-2 transition-all cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] shrink-0" />
                  <span className="truncate">Add workspace folder</span>
                </button>
              </div>
            )}
          </>
        )}

        {sessions.length === 0 && !hasWorkspaces && (
          <div className="py-10 px-3 text-center">
            <p className="text-[12.5px] text-[var(--velox-ink-muted)]">No active sessions</p>
            <button
              type="button"
              onClick={onOpenLauncher}
              className="mt-2.5 text-[12px] text-[var(--velox-accent-soft)] hover:underline cursor-pointer"
            >
              Launch your first agent
            </button>
          </div>
        )}

        {noFilterMatches && (
          <div className="py-10 px-3 text-center">
            <p className="text-[12px] text-[var(--velox-ink-muted)]">
              No sessions match &ldquo;{filterQuery}&rdquo;
            </p>
            <button
              type="button"
              onClick={() => setFilterQuery("")}
              className="mt-2 text-[11.5px] text-[var(--velox-accent-soft)] hover:underline cursor-pointer"
            >
              Clear filter
            </button>
          </div>
        )}

        <TeamSidebarSection
          team={team}
          selectedRemote={selectedRemote}
          onSelectRemote={(target) => onSelectRemote?.(target)}
          onOpenSettings={onOpenSettings}
        />
      </div>

      {/* Rich context menu (session or workspace) */}
      {contextMenu && (menuSession || menuWorkspace) && (
        <div
          ref={menuRef}
          role="menu"
          className="fixed z-50 min-w-[180px] py-1 rounded-xl bg-[var(--velox-elevated)] border border-white/[0.11] shadow-[0_18px_40px_-12px_rgba(0,0,0,0.8)] animate-velox-pop-in"
          style={{
            left: menuPos?.left ?? contextMenu.x,
            top: menuPos?.top ?? contextMenu.y,
            visibility: menuPos ? "visible" : "hidden",
          }}
        >
          {menuSession && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => handleRenameStart(menuSession)}
                className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
                <span>Rename</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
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
                    <span>Wake session</span>
                  </>
                ) : (
                  <>
                    <Moon className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
                    <span>Sleep (free RAM)</span>
                  </>
                )}
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onDuplicateSession(menuSession);
                }}
                className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
                <span>Duplicate session</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onCopyPath(menuSession.cwd);
                }}
                className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
              >
                <ClipboardCopy className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
                <span>Copy folder path</span>
              </button>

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
                      <div className="my-1 border-t border-white/[0.07]" />
                      <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                        Move to workspace
                      </div>
                      {targets.map((ws) => (
                        <button
                          key={ws.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setContextMenu(null);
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
                            setContextMenu(null);
                            onMoveSessionToOther?.(menuSession);
                          }}
                          className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
                        >
                          <Folder className="w-3.5 h-3.5 text-[var(--velox-ink-muted)] shrink-0" />
                          <span className="truncate">
                            Other{defaultCwd ? ` (${getFolderBasename(defaultCwd)})` : ""}
                          </span>
                        </button>
                      )}
                    </>
                  );
                })()}

              <div className="my-1 border-t border-white/[0.07]" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onCloseSession(menuSession.id);
                }}
                className="w-full px-3 py-1.5 text-left text-[12px] text-rose-300 hover:bg-rose-500/15 flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Close session</span>
              </button>
            </>
          )}

          {menuWorkspace && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  expandWorkspace(menuWorkspace.id);
                  onOpenLauncherForWorkspace?.(menuWorkspace);
                }}
                className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
                <span className="truncate">New session here</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => handleWorkspaceRenameStart(menuWorkspace)}
                className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
                <span>Rename workspace</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onCopyPath(menuWorkspace.path);
                }}
                className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
              >
                <ClipboardCopy className="w-3.5 h-3.5 text-[var(--velox-ink-muted)]" />
                <span>Copy folder path</span>
              </button>

              <div className="my-1 border-t border-white/[0.07]" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  onRemoveWorkspace?.(menuWorkspace.id);
                }}
                className="w-full px-3 py-1.5 text-left text-[12px] text-rose-300 hover:bg-rose-500/15 flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove workspace</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Direct local session traffic toast/indicator */}
      {localMessages.length > 0 && (
        <div
          aria-live="polite"
          className="px-2 pt-2 pb-1 space-y-1.5 border-t border-white/[0.06]"
        >
          {localMessages.map((msg) => {
            const dotClass =
              msg.status === "delivered"
                ? "bg-emerald-400"
                : msg.status === "queued"
                  ? "bg-amber-400 velox-dot-pulse"
                  : "bg-rose-400";
            const statusLabel =
              msg.status === "queued"
                ? msg.wokeUp
                  ? "waking"
                  : "queued"
                : msg.status === "failed"
                  ? "failed"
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
                className="group flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--velox-elevated)] border border-white/[0.1] shadow-md text-[11.5px] animate-velox-pop-in"
              >
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
                <button
                  type="button"
                  onClick={() => onSelectSession(msg.toSessionId)}
                  className="flex-1 min-w-0 text-left text-[var(--velox-ink)] hover:text-[var(--velox-accent-soft)] transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-1 min-w-0">
                    <span className="truncate font-medium">{msg.fromTitle}</span>
                    <ArrowRight className="w-3 h-3 shrink-0 text-[var(--velox-accent-soft)]" />
                    <span className="truncate font-medium">{msg.toTitle}</span>
                  </div>
                  {msg.isRemote && msg.preview && (
                    <div className="truncate text-[10.5px] font-mono text-[var(--velox-ink-muted)] mt-0.5">
                      {msg.preview}
                    </div>
                  )}
                </button>
                {statusLabel && (
                  <span
                    className={`shrink-0 text-[10px] font-mono ${
                      msg.status === "failed" ? "text-rose-300" : "text-amber-300"
                    }`}
                  >
                    {statusLabel}
                  </span>
                )}
                {onDismissLocalMessage && (
                  <button
                    type="button"
                    onClick={() => onDismissLocalMessage(msg.id)}
                    aria-label="Dismiss message indicator"
                    className="opacity-0 group-hover:opacity-100 h-4 w-4 flex items-center justify-center rounded text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] transition-opacity cursor-pointer shrink-0"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Footer quick hibernate action */}
      {totalAwakeCount > 1 && (
        <div className="p-2 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={onSleepIdleSessions}
            className="w-full h-8 px-2.5 rounded-lg inline-flex items-center justify-center gap-1.5 text-[12px] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] active:scale-[0.985] transition-all duration-150 cursor-pointer"
          >
            <Moon className="w-3.5 h-3.5" />
            <span>Sleep idle sessions</span>
          </button>
        </div>
      )}

      {/* The crew: Claude, Antigravity, OpenCode and Codex, happy to be here */}
      <AgentCrew onCritterClick={onLaunchAgentKind} />
    </aside>
  );
});

interface SessionRowProps {
  rowRef: (el: HTMLDivElement | null) => void;
  session: SessionRecord;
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
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void;
  onSelect: (id: string, clickDetail: number) => void;
  teamEnabled: boolean;
  onToggleShare?: (id: string, shared: boolean) => void;
  onWake: (id: string) => void;
  onSleep: (id: string) => void;
  onClose: (id: string) => void;
  onRenameStart: (session: SessionRecord) => void;
  onRenameChange: (val: string) => void;
  onRenameConfirm: (id: string) => void;
  onRenameCancel: () => void;
}

const SessionRow = memo(function SessionRow({
  rowRef,
  session,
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
}: SessionRowProps) {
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

  return (
    <div
      ref={rowRef}
      role="button"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onContextMenu={onContextMenu}
      onClick={(e) => {
        if (!isRenaming) onSelect(session.id, e.detail);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onRenameStart(session);
      }}
      onKeyDown={(e) => {
        if (!isRenaming && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelect(session.id, 0);
        }
      }}
      className={`group relative flex items-center gap-2 px-2 py-2 rounded-lg transition-all duration-150 cursor-pointer ${
        isDragging ? "opacity-45 scale-[0.98]" : ""
      } ${
        isActive
          ? "velox-row-active bg-[var(--velox-active)] border border-white/[0.1]"
          : showCompleted
            ? "velox-row bg-[#22C55E]/[0.07] border border-[#22C55E]/25 hover:bg-[#22C55E]/[0.12]"
            : isWorking
              ? "velox-row bg-[var(--velox-accent)]/[0.05] border border-[var(--velox-accent)]/20 hover:bg-[var(--velox-accent)]/[0.1]"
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

      {/* Agent icon with lightweight orbital activity ring while working */}
      <div
        className="relative w-6 h-6 flex items-center justify-center shrink-0"
        title={state === "blocked" ? "Waiting for your input" : state}
      >
        {isWorking && (
          <>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="pointer-events-none absolute inset-0 w-6 h-6"
            >
              <circle
                cx="12"
                cy="12"
                r="10.75"
                fill="none"
                stroke={workingColor}
                strokeOpacity="0.22"
                strokeWidth="1.5"
              />
            </svg>
            <span
              aria-hidden="true"
              data-anim-orbit
              className="pointer-events-none absolute inset-0 w-6 h-6"
            >
              <svg viewBox="0 0 24 24" className="w-6 h-6">
                <circle
                  cx="12"
                  cy="12"
                  r="10.75"
                  fill="none"
                  stroke={workingColor}
                  strokeWidth="1.85"
                  strokeLinecap="round"
                  strokeDasharray="22 46"
                />
              </svg>
            </span>
          </>
        )}
        <span
          // Remounted on every state change, which also drops stale inline animation styles.
          key={state}
          data-anim={animation}
          className="flex w-[17px] h-[17px] items-center justify-center"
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
                className="shrink-0 px-1 py-0.2 rounded text-[10px] font-medium bg-white/[0.06]"
                style={{
                  color:
                    session.profile === "trabajo" ? "#7DD3C8" : "#E8B4D9",
                }}
              >
                {session.profile}
              </span>
            )}
          </div>
        )}
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            title={session.cwd}
            className="truncate text-[11px] font-mono text-[var(--velox-ink-muted)]"
          >
            {folderLabel}
          </span>
          {isSleeping && workspacePath && (
            <span className="shrink-0 text-[9.5px] font-medium px-1 rounded bg-white/[0.05] text-[var(--velox-ink-faint)]">
              sleep
            </span>
          )}
          {state === "blocked" && (
            <span className="shrink-0 text-[9.5px] font-medium px-1 rounded bg-rose-500/18 text-rose-300">
              input
            </span>
          )}
          {isWorking && (
            <span
              style={{
                color: workingColor,
                backgroundColor: `color-mix(in srgb, ${workingColor} 16%, transparent)`,
              }}
              className="shrink-0 inline-flex items-center gap-1 text-[9.5px] font-semibold px-1.5 py-[0.5px] rounded"
            >
              <span
                data-anim-dot
                className="w-1.5 h-1.5 rounded-full bg-current shrink-0"
              />
              <span>working</span>
            </span>
          )}
          {showCompleted && (
            <span className="shrink-0 text-[9.5px] font-medium px-1 rounded bg-[#22C55E]/18 text-[#4ADE80]">
              done
            </span>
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
            title={session.shared ? "Stop sharing" : "Share with team"}
            aria-label={session.shared ? "Stop sharing" : "Share with team"}
            aria-pressed={session.shared}
            className={`h-6 w-6 items-center justify-center rounded transition-all active:scale-90 cursor-pointer ${
              session.shared
                ? "flex text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/15 hover:bg-[var(--velox-accent)]/25"
                : "hidden group-hover:flex text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-white/[0.1]"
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
          <span
            className={`text-[11px] font-mono tabular-nums ${
              isSleeping ? "text-[var(--velox-ink-faint)]" : "text-[var(--velox-ink-soft)]"
            }`}
          >
            {formatMemory(session.memoryMb)}
          </span>
        </div>

        <div className="hidden group-hover:flex items-center gap-0.5">
          {isSleeping || session.status === "exited" ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onWake(session.id);
              }}
              title="Wake session"
              aria-label="Wake session"
              className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-accent-soft)] hover:bg-white/[0.1] active:scale-90 transition-all cursor-pointer"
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
              title="Sleep session (free RAM)"
              aria-label="Sleep session"
              className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-white/[0.1] active:scale-90 transition-all cursor-pointer"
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
            title="Close session"
            aria-label="Close session"
            className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-soft)] hover:text-[#F43F5E] hover:bg-[#F43F5E]/15 active:scale-90 transition-all cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
});
