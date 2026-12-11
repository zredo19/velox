import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Moon,
  MoreHorizontal,
  Plus,
  Search,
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
import { useT } from "../i18n";
import {
  getFolderBasename,
  groupSessionsByWorkspace,
} from "../lib/workspaces";
import {
  buildNestedGroupRows,
  EMPTY_HIERARCHY,
  getNestedBlockRange,
  getOrderedVisibleSessionsWithHierarchy,
  reorderNestedGroupIds,
  resolveNestedDropSlot,
  type NestedGroupRow,
  type SessionHierarchy,
} from "../lib/sessionHierarchy";
import { getSessionDropTarget } from "../lib/sessionDrop";
import { AgentCrew } from "./icons/AgentCrew";
import {
  TeamSidebarSection,
  type SelectedRemoteTarget,
} from "./team/TeamSidebarSection";
import { useIconAnimation } from "./sidebar/useIconAnimation";
import { SessionRow } from "./sidebar/SidebarSessionRow";
import {
  SidebarContextMenu,
  type ContextMenuState,
} from "./sidebar/SidebarContextMenu";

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
  /** Shows the session next to the current one (split view). */
  onOpenInSplit?: (session: SessionRecord) => void;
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
  hierarchy?: SessionHierarchy;
  onOpenLeaderPicker?: (leaderId: string, anchor: { x: number; y: number }) => void;
  onStopReporting?: (sessionId: string) => void;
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
  onOpenInSplit,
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
  hierarchy = EMPTY_HIERARCHY,
  onOpenLeaderPicker,
  onStopReporting,
}: SidebarProps) {
  const t = useT();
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
    dragBlockEnd: number;
    insertSlot: number;
    targetWorkspaceId: string | null;
  } | null>(null);

  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameWorkspaceInputRef = useRef<HTMLInputElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const workspaceDropRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const otherDropRef = useRef<HTMLDivElement | null>(null);
  const groupListsRef = useRef<Map<string, SessionRecord[]>>(new Map());
  const groupRowsRef = useRef<Map<string, NestedGroupRow<SessionRecord>[]>>(new Map());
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
  const onSelectSessionRef = useRef(onSelectSession);
  onSelectSessionRef.current = onSelectSession;
  const onRenameSessionRef = useRef(onRenameSession);
  onRenameSessionRef.current = onRenameSession;
  const renamingIdRef = useRef(renamingId);
  renamingIdRef.current = renamingId;
  const renameValueRef = useRef(renameValue);
  renameValueRef.current = renameValue;
  const suppressClickRef = useRef(false);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const pendingSleepSelectRef = useRef<number | undefined>(undefined);

  const cancelPendingSleepSelect = useCallback(() => {
    if (pendingSleepSelectRef.current !== undefined) {
      window.clearTimeout(pendingSleepSelectRef.current);
      pendingSleepSelectRef.current = undefined;
    }
  }, []);

  const workingSignature = useMemo(() => {
    const workingIds: string[] = [];
    for (const s of sessions) {
      if (s.status !== "sleeping" && s.status !== "exited" && activity[s.id] === "working") {
        workingIds.push(`${s.id}:${s.activeAgent ?? s.agentKind}`);
      }
    }
    if (workingIds.length === 0) return "";
    const collapsedKey = Object.keys(collapsedWorkspaces)
      .filter((k) => collapsedWorkspaces[k])
      .sort()
      .join(",");
    return `${workingIds.join("|")}#${collapsedKey}#${filterQuery.trim().toLowerCase()}`;
  }, [sessions, activity, collapsedWorkspaces, filterQuery]);
  const anyWorking = workingSignature.length > 0;
  useIconAnimation(asideRef, anyWorking, workingSignature);

  const hasWorkspaces = workspaces.length > 0;
  const trimmedFilter = filterQuery.trim().toLowerCase();
  const trimmedFilterRef = useRef(trimmedFilter);
  trimmedFilterRef.current = trimmedFilter;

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

  const titleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sessions) map.set(s.id, s.title);
    return map;
  }, [sessions]);

  // Populate nested bucket lookup maps for rendering and block-preserving drag-reorder.
  const nextGroupRows = useMemo(() => {
    const rowsMap = new Map<string, NestedGroupRow<SessionRecord>[]>();
    const add = (key: string, list: SessionRecord[]) => {
      rowsMap.set(key, buildNestedGroupRows(list, hierarchy));
    };
    if (workspaceView) {
      for (const g of workspaceView.workspaceGroups) {
        add(`ws:${g.workspace.id}:awake`, g.awake);
        add(`ws:${g.workspace.id}:sleeping`, g.sleeping);
        add(`ws:${g.workspace.id}:exited`, g.exited);
      }
      add("other:awake", workspaceView.ungrouped.awake);
      add("other:sleeping", workspaceView.ungrouped.sleeping);
      add("other:exited", workspaceView.ungrouped.exited);
    } else {
      add("awake", flatGroups.awake);
      add("sleeping", flatGroups.sleeping);
      add("exited", flatGroups.exited);
    }
    return rowsMap;
  }, [workspaceView, flatGroups, hierarchy]);

  const nextGroupLists = new Map<string, SessionRecord[]>();
  for (const [k, rows] of nextGroupRows) {
    nextGroupLists.set(
      k,
      rows.map((r) => r.item),
    );
  }
  groupRowsRef.current = nextGroupRows;
  groupListsRef.current = nextGroupLists;

  // Map each session to its global 1-9 shortcut index matching top-to-bottom nested sidebar order
  const shortcutIndexById = useMemo(() => {
    const map = new Map<string, number>();
    let visible: SessionRecord[];
    if (!trimmedFilter) {
      visible = [];
      for (const rows of nextGroupRows.values()) {
        for (const r of rows) visible.push(r.item);
      }
    } else {
      visible = getOrderedVisibleSessionsWithHierarchy(sessions, workspaces, hierarchy);
    }
    for (let i = 0; i < Math.min(9, visible.length); i++) {
      map.set(visible[i].id, i + 1);
    }
    return map;
  }, [trimmedFilter, nextGroupRows, sessions, workspaces, hierarchy]);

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

  const registerRow = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else rowRefs.current.delete(id);
  }, []);

  const handleRenameStart = useCallback(
    (session: SessionRecord) => {
      cancelPendingSleepSelect();
      setContextMenu(null);
      setRenamingWorkspaceId(null);
      setRenamingId(session.id);
      setRenameValue(session.title);
    },
    [cancelPendingSleepSelect],
  );

  const handleRenameConfirm = useCallback((id: string) => {
    const trimmed = renameValueRef.current.trim();
    const existing = sessionsRef.current.find((s) => s.id === id);
    if (trimmed && existing && trimmed !== existing.title) {
      onRenameSessionRef.current(id, trimmed);
    }
    setRenamingId(null);
    setRenameValue("");
  }, []);

  const handleRenameCancel = useCallback(() => {
    setRenamingId(null);
    setRenameValue("");
  }, []);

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

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>, sessionId: string) => {
      e.preventDefault();
      e.stopPropagation();
      if (renamingIdRef.current === sessionId) return;
      setContextMenu({ kind: "session", sessionId, x: e.clientX, y: e.clientY });
    },
    [],
  );

  const handleRowSelect = useCallback(
    (session: SessionRecord, clickDetail: number) => {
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
          onSelectSessionRef.current(session.id);
        }, SLEEPING_CLICK_DELAY_MS);
        return;
      }
      cancelPendingSleepSelect();
      onSelectSessionRef.current(session.id);
    },
    [cancelPendingSleepSelect],
  );

  const handleRowPointerDown = useCallback(
    (
      e: React.PointerEvent<HTMLDivElement>,
      session: SessionRecord,
      groupKey: string,
      index: number,
    ) => {
      if (e.detail >= 2) cancelPendingSleepSelect();
      if (trimmedFilterRef.current) return; // Disable drag-reorder while filtered
      if (e.button !== 0 || renamingIdRef.current === session.id) return;
      if ((e.target as HTMLElement).closest("button, input")) return;
      const canMoveBetweenWorkspaces =
        workspacesRef.current.length > 0 && Boolean(onMoveToWorkspaceRef.current);
      const canReorderInGroup = (groupListsRef.current.get(groupKey)?.length ?? 0) > 1;
      const canDropOnTerminals = Boolean(getSessionDropTarget());
      if (!canMoveBetweenWorkspaces && !canReorderInGroup && !canDropOnTerminals) return;

      cleanupDragRef.current?.();

      const sourceWorkspaceId = groupKey.startsWith("ws:") ? groupKey.split(":")[1] : null;
      const startX = e.clientX;
      const startY = e.clientY;
      const pointerId = e.pointerId;
      let dragging = false;
      let lastSlot = index;
      let lastTargetWorkspaceId: string | null = null;
      let lastEmittedDragIdx = -1;
      let lastEmittedInsertSlot = Number.NaN;
      let lastEmittedTargetWs: string | null | undefined = undefined;
      // Over the terminal area, which takes the session into the split view on release.
      let overTerminals = false;
      let lastPointerX = startX;
      let lastPointerY = startY;

      // Snapshot DOMRects once when drag starts (refreshed only on scroll during drag).
      let asideRect: DOMRect | null = null;
      let wsRects: Array<{ id: string; rect: DOMRect }> = [];
      let otherRect: DOMRect | null = null;
      let rowMidYs: number[] = [];

      const captureRects = () => {
        asideRect = asideRef.current?.getBoundingClientRect() ?? null;
        wsRects = [];
        if (canMoveBetweenWorkspaces) {
          for (const [wsId, el] of workspaceDropRefs.current.entries()) {
            if (wsId === sourceWorkspaceId) continue;
            wsRects.push({ id: wsId, rect: el.getBoundingClientRect() });
          }
        }
        otherRect = otherDropRef.current?.getBoundingClientRect() ?? null;
        const list = groupListsRef.current.get(groupKey) ?? [];
        rowMidYs = list.map((item) => {
          const el = rowRefs.current.get(item.id);
          if (!el) return Number.NaN;
          const rect = el.getBoundingClientRect();
          return rect.top + rect.height / 2;
        });
      };

      const onListScroll = () => {
        if (dragging) captureRects();
      };

      const scrollEl = listScrollRef.current;

      const cleanup = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        window.removeEventListener("blur", onBlur);
        scrollEl?.removeEventListener("scroll", onListScroll);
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
          captureRects();
          scrollEl?.addEventListener("scroll", onListScroll, { passive: true });
        }

        lastPointerX = ev.clientX;
        lastPointerY = ev.clientY;
        const dropTarget = getSessionDropTarget();
        const wasOverTerminals = overTerminals;
        overTerminals = Boolean(
          dropTarget &&
            asideRect &&
            ev.clientX > asideRect.right &&
            dropTarget.hover(session.id, ev.clientX, ev.clientY),
        );
        if (wasOverTerminals && !overTerminals) dropTarget?.leave();
        if (overTerminals) {
          // No reorder or workspace move while the terminal area has the pointer.
          lastTargetWorkspaceId = null;
          const rows = groupRowsRef.current.get(groupKey) ?? [];
          const dragIdx = rows.findIndex((r) => r.item.id === session.id);
          const [, dragBlockEnd] = getNestedBlockRange(rows, dragIdx);
          if (
            dragIdx >= 0 &&
            (dragIdx !== lastEmittedDragIdx ||
              lastEmittedInsertSlot !== -1 ||
              lastEmittedTargetWs !== null)
          ) {
            lastEmittedDragIdx = dragIdx;
            lastEmittedInsertSlot = -1;
            lastEmittedTargetWs = null;
            setDragState({
              sessionId: session.id,
              groupKey,
              dragIndex: dragIdx,
              dragBlockEnd,
              insertSlot: -1,
              targetWorkspaceId: null,
            });
          }
          return;
        }

        // Capture Other drop zone lazily if it mounted when dragState activated.
        if (
          canMoveBetweenWorkspaces &&
          sourceWorkspaceId !== null &&
          canMoveToOtherRef.current &&
          onMoveToOtherRef.current &&
          otherRect === null &&
          otherDropRef.current
        ) {
          otherRect = otherDropRef.current.getBoundingClientRect();
        }

        // Check whether the pointer is hovering over a DIFFERENT workspace drop zone or Other.
        let hoveredWorkspaceId: string | null = null;
        if (canMoveBetweenWorkspaces) {
          for (let i = 0; i < wsRects.length; i += 1) {
            const { id: wsId, rect } = wsRects[i];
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
            otherRect
          ) {
            const withinX = asideRect
              ? ev.clientX >= asideRect.left && ev.clientX <= asideRect.right
              : ev.clientX >= otherRect.left && ev.clientX <= otherRect.right;
            if (
              withinX &&
              ev.clientY >= otherRect.top &&
              ev.clientY <= Math.max(otherRect.bottom, otherRect.top + 80)
            ) {
              hoveredWorkspaceId = OTHER_DROP_TARGET;
            }
          }
        }
        lastTargetWorkspaceId = hoveredWorkspaceId;

        const rows = groupRowsRef.current.get(groupKey) ?? [];
        const currentDragIdx = rows.findIndex((r) => r.item.id === session.id);
        if (currentDragIdx < 0) return;
        const [, dragBlockEnd] = getNestedBlockRange(rows, currentDragIdx);
        const slot = hoveredWorkspaceId
          ? rows.length
          : resolveNestedDropSlot(rows, rowMidYs, currentDragIdx, ev.clientY);
        lastSlot = slot;

        const nextInsertSlot = hoveredWorkspaceId ? -1 : slot;
        if (
          currentDragIdx === lastEmittedDragIdx &&
          nextInsertSlot === lastEmittedInsertSlot &&
          hoveredWorkspaceId === lastEmittedTargetWs
        ) {
          return;
        }
        lastEmittedDragIdx = currentDragIdx;
        lastEmittedInsertSlot = nextInsertSlot;
        lastEmittedTargetWs = hoveredWorkspaceId;

        setDragState({
          sessionId: session.id,
          groupKey,
          dragIndex: currentDragIdx,
          dragBlockEnd,
          insertSlot: nextInsertSlot,
          targetWorkspaceId: hoveredWorkspaceId,
        });
      };

      const finishDrag = (commit: boolean) => {
        cleanup();
        if (dragging) {
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
          if (overTerminals) {
            overTerminals = false;
            const dropTarget = getSessionDropTarget();
            if (commit) dropTarget?.drop(session.id, lastPointerX, lastPointerY);
            else dropTarget?.leave();
          } else if (commit) {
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
              const rows = groupRowsRef.current.get(groupKey) ?? [];
              const curIdx = rows.findIndex((r) => r.item.id === session.id);
              const nextBucketIds = reorderNestedGroupIds(rows, curIdx, lastSlot);
              if (nextBucketIds) {
                // Splice the reordered nested bucket back into the full session order in-place.
                const bucketIdSet = new Set(nextBucketIds);
                let bucketCursor = 0;
                const allIds = sessionsRef.current.map((s) =>
                  bucketIdSet.has(s.id) ? nextBucketIds[bucketCursor++] : s.id,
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
    },
    [cancelPendingSleepSelect],
  );

  const renderGroupRows = (
    groupKey: string,
    _list: SessionRecord[],
    workspacePath?: string,
  ) => {
    const rows = nextGroupRows.get(groupKey) ?? [];
    return rows.map((row, index) => {
      const session = row.item;
      const isActiveDragGroup =
        dragState?.groupKey === groupKey && !dragState.targetWorkspaceId;
      const inDraggedBlock =
        isActiveDragGroup &&
        index >= dragState.dragIndex &&
        index < dragState.dragBlockEnd;
      const slotOutsideBlock =
        isActiveDragGroup &&
        dragState.insertSlot >= 0 &&
        (dragState.insertSlot < dragState.dragIndex ||
          dragState.insertSlot > dragState.dragBlockEnd);
      const showBefore = slotOutsideBlock && dragState.insertSlot === index;
      const showAfter =
        slotOutsideBlock &&
        index === rows.length - 1 &&
        dragState.insertSlot === rows.length;
      const dropIndicator = showBefore ? "before" : showAfter ? "after" : null;
      const isRenamingRow = renamingId === session.id;
      const leaderTitle = row.leaderId
        ? (titleById.get(row.leaderId) ?? row.leaderId.slice(0, 8))
        : null;

      return (
        <SessionRow
          key={session.id}
          registerRow={registerRow}
          session={session}
          groupKey={groupKey}
          index={index}
          workspacePath={workspacePath}
          shortcutIndex={shortcutIndexById.get(session.id)}
          activity={activity[session.id] ?? null}
          isCompleted={Boolean(completedSessions[session.id])}
          isActive={activeSessionId === session.id}
          isRenaming={isRenamingRow}
          isDragging={inDraggedBlock}
          dropIndicator={dropIndicator}
          renameValue={isRenamingRow ? renameValue : ""}
          renameInputRef={renameInputRef}
          onPointerDown={handleRowPointerDown}
          onContextMenu={handleRowContextMenu}
          onSelect={handleRowSelect}
          teamEnabled={Boolean(team?.enabled)}
          onToggleShare={onToggleShare}
          onWake={onWakeSession}
          onSleep={onSleepSession}
          onClose={onCloseSession}
          onRenameStart={handleRenameStart}
          onRenameChange={setRenameValue}
          onRenameConfirm={handleRenameConfirm}
          onRenameCancel={handleRenameCancel}
          depth={row.depth}
          ancestorLines={row.ancestorLines}
          isLastChild={row.isLastChild}
          leaderTitle={leaderTitle}
          leaderSource={row.leaderSource}
          crossGroupLeader={row.crossGroupLeader}
          vassalCount={row.vassalCount}
          onOpenLeaderPicker={onOpenLeaderPicker}
        />
      );
    });
  };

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
      <div className="flex items-center justify-between h-11 px-3 border-b border-[var(--velox-border-subtle)]">
        <span className="text-[12.5px] font-medium text-[var(--velox-ink-secondary)]">
          {t("sidebar.sessions")}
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
              title={t("sidebar.filter.tooltip")}
              aria-label={t("sidebar.filter.aria")}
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
              title={t("sidebar.addWorkspace")}
              aria-label={t("sidebar.addWorkspace")}
              className="h-7 w-7 inline-flex items-center justify-center rounded-md text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] active:scale-[0.95] transition-all cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenLauncher}
            title={t("titlebar.new.tooltip")}
            aria-label={t("titlebar.new.aria")}
            className="velox-accent-btn h-7 px-2.5 inline-flex items-center gap-1 rounded-md bg-[var(--velox-accent)]/15 hover:bg-[var(--velox-accent)]/25 active:scale-[0.97] text-[var(--velox-accent-soft)] border border-[var(--velox-accent)]/30 text-[12px] font-medium transition-all duration-150 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t("titlebar.new")}</span>
          </button>
        </div>
      </div>

      {/* Collapsible inline filter input */}
      {filterOpen && (
        <div className="px-2.5 py-2 border-b border-[var(--velox-border-subtle)] animate-velox-toast-in">
          <div className="flex items-center gap-1.5 px-2 h-7 rounded-md bg-[var(--velox-canvas)]/85 border border-[var(--velox-border)] focus-within:border-[var(--velox-accent)]/55 transition-colors">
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
              placeholder={t("sidebar.filter.placeholder")}
              className="flex-1 min-w-0 bg-transparent text-[12px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)] outline-none"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery("")}
                aria-label={t("sidebar.filter.clear")}
                className="text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Session & Workspace list */}
      <div
        ref={listScrollRef}
        style={{ contain: "layout style" }}
        className="flex-1 overflow-y-auto px-2 py-2 space-y-1"
      >
        {workspaceView ? (
          <>
            {/* Workspaces section */}
            <div className="space-y-1.5">
              <div className="px-1.5 pb-0.5 flex items-center justify-between">
                <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                  {t("sidebar.workspaces")}
                </span>
                {onAddWorkspace && (
                  <button
                    type="button"
                    onClick={onAddWorkspace}
                    title={t("sidebar.addWorkspace")}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
                  >
                    <FolderPlus className="w-3 h-3" />
                    <span>{t("common.add")}</span>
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
                              title={t("sidebar.status.waitingTooltip")}
                              className="w-1.5 h-1.5 rounded-full bg-rose-500"
                            />
                          )}
                          {hasWorkingChild && (
                            <span
                              title={t("sidebar.status.workingTooltip")}
                              data-anim-dot
                              className="velox-anim-layer-fade w-1.5 h-1.5 rounded-full bg-[var(--velox-accent)]"
                            />
                          )}
                          {hasDoneChild && (
                            <span
                              title={t("sidebar.status.finishedTooltip")}
                              className="w-1.5 h-1.5 rounded-full bg-[#22C55E]"
                            />
                          )}
                        </span>
                      )}

                      {isDropTarget ? (
                        <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--velox-accent)]/25 text-[var(--velox-accent-soft)]">
                          {t("sidebar.dropHere")}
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
                              title={t("sidebar.workspace.options")}
                              aria-label={t("sidebar.workspace.optionsFor", { name: workspace.name })}
                              className="hidden group-hover:flex h-5 w-5 items-center justify-center rounded text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-tint-strong)] transition-colors cursor-pointer"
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
                              title={t("sidebar.workspace.newSessionIn", { name: workspace.name })}
                              aria-label={t("sidebar.workspace.newSessionIn", { name: workspace.name })}
                              className="h-5 w-5 flex items-center justify-center rounded bg-[var(--velox-tint-subtle)] hover:bg-[var(--velox-accent)]/25 text-[var(--velox-ink-soft)] hover:text-[var(--velox-accent-soft)] border border-[var(--velox-border-subtle)] hover:border-[var(--velox-accent)]/40 active:scale-90 transition-all cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Workspace sessions */}
                    {!isCollapsed && (
                      <div className="ml-2 pl-1.5 border-l border-[var(--velox-border-subtle)] space-y-1">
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
                            <span className="truncate">{t("sidebar.workspace.openSessionIn", { name: workspace.name })}</span>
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
                className={`pt-2.5 mt-2 border-t border-[var(--velox-border-subtle)] space-y-1 rounded-lg transition-all duration-150 ${
                  dragState?.targetWorkspaceId === OTHER_DROP_TARGET
                    ? "ring-1 ring-[var(--velox-accent)] bg-[var(--velox-accent)]/[0.11] p-1.5 -mx-0.5"
                    : ""
                }`}
              >
                <div className="px-1.5 pb-0.5 flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                    {t("sidebar.other")}
                  </span>
                  {dragState?.targetWorkspaceId === OTHER_DROP_TARGET ? (
                    <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--velox-accent)]/25 text-[var(--velox-accent-soft)]">
                      {t("sidebar.dropHere")}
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
                  <div className="px-2 py-2 rounded-md border border-dashed border-[var(--velox-border-strong)] text-center text-[11px] text-[var(--velox-ink-muted)]">
                    {t("sidebar.dropOutOfWorkspace")}
                  </div>
                ) : (
                  <>
                    {renderGroupRows("other:awake", workspaceView.ungrouped.awake)}
                    {workspaceView.ungrouped.sleeping.length > 0 && (
                      <div
                        className={
                          workspaceView.ungrouped.awake.length > 0
                            ? "pt-2 mt-1.5 border-t border-[var(--velox-border-subtle)]"
                            : ""
                        }
                      >
                        <div className="px-2 pb-1 flex items-center justify-between text-[10.5px] text-[var(--velox-ink-muted)]">
                          <span>{t("sidebar.sleeping")}</span>
                          <span className="font-mono text-[10px]">0 MB</span>
                        </div>
                        <div className="space-y-1">
                          {renderGroupRows("other:sleeping", workspaceView.ungrouped.sleeping)}
                        </div>
                      </div>
                    )}
                    {workspaceView.ungrouped.exited.length > 0 && (
                      <div className="pt-2 mt-1.5 border-t border-[var(--velox-border-subtle)]">
                        <div className="px-2 pb-1 text-[10.5px] text-[var(--velox-ink-muted)]">
                          {t("sidebar.exited")}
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
                  flatGroups.awake.length > 0 ? "pt-2.5 mt-2 border-t border-[var(--velox-border-subtle)]" : ""
                }
              >
                <div className="px-2 pb-1.5 flex items-center justify-between text-[11px] text-[var(--velox-ink-muted)]">
                  <span>{t("sidebar.sleeping")}</span>
                  <span className="font-mono text-[10.5px]">0 MB</span>
                </div>
                <div className="space-y-1">
                  {renderGroupRows("sleeping", flatGroups.sleeping)}
                </div>
              </div>
            )}

            {flatGroups.exited.length > 0 && (
              <div className="pt-2.5 mt-2 border-t border-[var(--velox-border-subtle)]">
                <div className="px-2 pb-1.5 text-[11px] text-[var(--velox-ink-muted)]">
                  {t("sidebar.exited")}
                </div>
                <div className="space-y-1">
                  {renderGroupRows("exited", flatGroups.exited)}
                </div>
              </div>
            )}

            {onAddWorkspace && !trimmedFilter && (
              <div className={sessions.length > 0 ? "pt-2.5 mt-2 border-t border-[var(--velox-border-subtle)]" : "pt-2"}>
                <button
                  type="button"
                  onClick={onAddWorkspace}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-dashed border-[var(--velox-border)] hover:border-[var(--velox-accent)]/40 bg-transparent hover:bg-[var(--velox-hover)]/60 text-[11.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] flex items-center gap-2 transition-all cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] shrink-0" />
                  <span className="truncate">{t("sidebar.addWorkspace")}</span>
                </button>
              </div>
            )}
          </>
        )}

        {sessions.length === 0 && !hasWorkspaces && (
          <div className="py-10 px-3 text-center">
            <p className="text-[12.5px] text-[var(--velox-ink-muted)]">{t("sidebar.empty.title")}</p>
            <button
              type="button"
              onClick={onOpenLauncher}
              className="mt-2.5 text-[12px] text-[var(--velox-accent-soft)] hover:underline cursor-pointer"
            >
              {t("sidebar.empty.action")}
            </button>
          </div>
        )}

        {noFilterMatches && (
          <div className="py-10 px-3 text-center">
            <p className="text-[12px] text-[var(--velox-ink-muted)]">
              {t("sidebar.filter.noMatches", { query: filterQuery })}
            </p>
            <button
              type="button"
              onClick={() => setFilterQuery("")}
              className="mt-2 text-[11.5px] text-[var(--velox-accent-soft)] hover:underline cursor-pointer"
            >
              {t("sidebar.filter.clear")}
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
        <SidebarContextMenu
          contextMenu={contextMenu}
          menuRef={menuRef}
          menuPos={menuPos}
          menuSession={menuSession}
          menuWorkspace={menuWorkspace}
          workspaces={workspaces}
          defaultCwd={defaultCwd}
          canMoveToOther={canMoveToOther}
          hierarchy={hierarchy}
          titleById={titleById}
          onCloseMenu={() => setContextMenu(null)}
          onRenameSessionStart={handleRenameStart}
          onWakeSession={onWakeSession}
          onSleepSession={onSleepSession}
          onDuplicateSession={onDuplicateSession}
          onOpenInSplit={onOpenInSplit}
          onCopyPath={onCopyPath}
          onOpenLeaderPicker={onOpenLeaderPicker}
          onStopReporting={onStopReporting}
          onMoveSessionToWorkspace={onMoveSessionToWorkspace}
          onMoveSessionToOther={onMoveSessionToOther}
          onCloseSession={onCloseSession}
          expandWorkspace={expandWorkspace}
          onOpenLauncherForWorkspace={onOpenLauncherForWorkspace}
          onWorkspaceRenameStart={handleWorkspaceRenameStart}
          onRemoveWorkspace={onRemoveWorkspace}
        />
      )}

      {/* Direct local session traffic toast/indicator */}
      {localMessages.length > 0 && (
        <div
          aria-live="polite"
          className="px-2 pt-2 pb-1 space-y-1.5 border-t border-[var(--velox-border-subtle)]"
        >
          {localMessages.map((msg) => {
            const dotClass =
              msg.status === "delivered"
                ? "bg-emerald-500"
                : msg.status === "queued"
                  ? "bg-amber-500 velox-dot-pulse"
                  : "bg-rose-500";
            const statusLabel =
              msg.status === "queued"
                ? msg.wokeUp
                  ? t("sidebar.msg.waking")
                  : t("sidebar.msg.queued")
                : msg.status === "failed"
                  ? t("sidebar.msg.failed")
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
                className="group flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--velox-elevated)] border border-[var(--velox-border)] shadow-sm text-[11.5px] animate-velox-pop-in"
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
                      msg.status === "failed"
                        ? "text-[var(--velox-danger-text)]"
                        : "text-[var(--velox-warning-text)]"
                    }`}
                  >
                    {statusLabel}
                  </span>
                )}
                {onDismissLocalMessage && (
                  <button
                    type="button"
                    onClick={() => onDismissLocalMessage(msg.id)}
                    aria-label={t("sidebar.msg.dismiss")}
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
        <div className="p-2 border-t border-[var(--velox-border-subtle)]">
          <button
            type="button"
            onClick={onSleepIdleSessions}
            className="w-full h-8 px-2.5 rounded-lg inline-flex items-center justify-center gap-1.5 text-[12px] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] active:scale-[0.985] transition-all duration-150 cursor-pointer"
          >
            <Moon className="w-3.5 h-3.5" />
            <span>{t("sidebar.sleepIdle")}</span>
          </button>
        </div>
      )}

      {/* The crew: Claude, Antigravity, OpenCode and Codex, happy to be here */}
      <AgentCrew onCritterClick={onLaunchAgentKind} />
    </aside>
  );
});
