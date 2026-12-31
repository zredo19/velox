import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { useSessions } from "./hooks/useSessions";
import { useSessionHierarchy } from "./hooks/useSessionHierarchy";
import { useTelemetryStoreLifecycle } from "./hooks/useSystemTelemetry";
import { useTeam } from "./hooks/useTeam";
// == Lane I ==
import { useSpawnRequests } from "./hooks/useSpawnRequests";
import {
  findMatchingWorkspace,
  getFolderBasename,
  normalizeWorkspacePath,
} from "./lib/workspaces";
import { getOrderedVisibleSessionsWithHierarchy } from "./lib/sessionHierarchy";
import { TitleBar } from "./components/TitleBar";
import { DEFAULT_ORCHESTRATION_CONFIG } from "./components/changes/OrchestrationSettingsSection";
import { Sidebar } from "./components/Sidebar";
import { SplitView } from "./components/SplitView";
import { useSplitLayout } from "./hooks/useSplitLayout";
import { EmptyState } from "./components/EmptyState";
import type { SelectedRemoteTarget } from "./components/team/TeamSidebarSection";
import { ThemeBackground } from "./themes/ThemeBackground";
import {
  getAgentTheme,
  loadColorMode,
  loadThemePreference,
  saveColorMode,
  saveThemePreference,
  THEME_OPTIONS,
} from "./themes/registry";
import type { ColorMode, ThemePreference } from "./themes/types";
import {
  loadSceneIntensity,
  saveSceneIntensity,
  type SceneIntensity,
} from "./themes/sceneIntensity";
import { closeAllSessions, summarizeCloseAll } from "./lib/closeAllSessions";
import type { AgentActivity } from "./lib/agentActivity";
import { setSessionWorking } from "./lib/sessionProgressStore";
import {
  configureCompletionSound,
  playCompletionSound,
  shouldMarkSessionCompleted,
  shouldPlayCompletionSound,
  unlockCompletionSound,
} from "./lib/completionSound";
import { useUsage } from "./hooks/useUsage";
import { useAttentionNotifications } from "./hooks/useAttentionNotifications";
import {
  externalPlayer,
  getFlowState,
  onFocusComplete,
  sourceName,
  toggleFlowMusic,
  toggleFocus,
} from "./hooks/useFlow";
import { useT } from "./i18n";
import { getErrorMessage } from "./lib/errors";
import { DEFAULT_USAGE_CONFIG, veloxApi } from "./lib/tauri";
import {
  isUpdateCardOpen,
  onRestartRequested,
  onUpdateDownloaded,
  startUpdateNotices,
} from "./lib/updateNotice";
import { restartForUpdate } from "./lib/updater";
import { UpdateNoticeCard } from "./components/UpdateNoticeCard";
import { ignoreClicksOn } from "./lib/clickGuard";
import { useAgentInstall } from "./lib/useAgentInstall";
import { isFindInTerminalShortcut } from "./lib/shortcuts";
import { setAmbient } from "./lib/ambient";
import { DailyStatsHost } from "./components/DailyStatsModal";
import { ConnectorsHost } from "./components/connectors/ConnectorsHost"; // == Lane K ==
import { useOpenAccounts } from "./hooks/useAgentsInUse";
import type { SettingsSectionId } from "./components/SettingsModal"; // == Lane J ==
import { REMOTE_TERMINAL_SEARCH_ID, requestTerminalSearch } from "./lib/terminalSearch";
import type {
  AgentKind,
  LocalMessageEvent,
  RemoveWorktreeMode,
  SessionRecord,
  UsageConfig,
  VeloxConfig,
  WorkspaceConfig,
} from "./types/ipc";
// == Lane V2 ==
import { OnboardingHost } from "./components/onboarding/OnboardingHost";
import { AgentInstallHost } from "./components/onboarding/AgentInstallHost";
import { loadHudMode, saveHudMode } from "./hud/hudPref";

// Lazily code-split overlay modals & drawers to keep initial startup bundle lean
const AgentLauncherModal = lazy(() =>
  import("./components/AgentLauncherModal").then((m) => ({ default: m.AgentLauncherModal })),
);
const McpDrawer = lazy(() =>
  import("./components/McpDrawer").then((m) => ({ default: m.McpDrawer })),
);
const SettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })),
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
const ShortcutsModal = lazy(() =>
  import("./components/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })),
);
const ThemePickerModal = lazy(() =>
  import("./components/ThemePickerModal").then((m) => ({ default: m.ThemePickerModal })),
);
const UsageModal = lazy(() =>
  import("./components/UsageModal").then((m) => ({ default: m.UsageModal })),
);
const RemoteTerminalPane = lazy(() =>
  import("./components/team/RemoteTerminalPane").then((m) => ({
    default: m.RemoteTerminalPane,
  })),
);
const TaskInbox = lazy(() =>
  import("./components/team/TaskInbox").then((m) => ({
    default: m.TaskInbox,
  })),
);
const SessionGraphView = lazy(() =>
  import("./components/graph/SessionGraphView").then((m) => ({
    default: m.SessionGraphView,
  })),
);
const LeaderPicker = lazy(() =>
  import("./components/team/LeaderPicker").then((m) => ({
    default: m.LeaderPicker,
  })),
);
// == Lane I ==
const ChangesPanel = lazy(() =>
  import("./components/changes/ChangesPanel").then((m) => ({
    default: m.ChangesPanel,
  })),
);
// == Browser pane ==
const BrowserPane = lazy(() =>
  import("./components/browser/BrowserPane").then((m) => ({ default: m.BrowserPane })),
);
const CloseWorktreeDialog = lazy(() =>
  import("./components/changes/CloseWorktreeDialog").then((m) => ({
    default: m.CloseWorktreeDialog,
  })),
);
const CloseAllDialog = lazy(() =>
  import("./components/sidebar/CloseAllDialog").then((m) => ({ default: m.CloseAllDialog })),
);
// HUD show-off mode: its code and CSS load only when it is turned on.
const HudMode = lazy(() => import("./hud/HudMode"));
/** Matches the HUD exit fade (400 ms) in the HUD stylesheet. */
const HUD_EXIT_MS = 400;
const SpawnInbox = lazy(() =>
  import("./components/changes/SpawnInbox").then((m) => ({
    default: m.SpawnInbox,
  })),
);

const DEFAULT_FONT_SIZE = 13;
const RESTART_TOAST_MS = 7000;

interface ToastAction {
  label: string;
  run: () => void;
}

interface ToastState {
  message: string;
  action?: ToastAction;
}

export function App() {
  const t = useT();
  const {
    sessions,
    presets,
    recentDirs,
    config,
    activeSessionId,
    activeSession,
    loading,
    error,
    clearError,
    createSession,
    adoptSession,
    setPresets,
    // == Lane I ==
    createWorktreeSession,
    closeWorktreeSession,
    selectSession,
    focusSession,
    wakeSession,
    sleepSession,
    sleepIdleSessions,
    closeSession,
    renameSession,
    moveSessionCwd,
    reorderSessions,
    updateConfig,
    applyLoadedConfig,
  } = useSessions();

  useTelemetryStoreLifecycle();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [launcherKind, setLauncherKind] = useState<AgentKind | null>(null);
  const [launcherTarget, setLauncherTarget] = useState<{
    cwd: string;
    workspaceName: string;
  } | null>(null);
  const [mcpDrawerOpen, setMcpDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>("general");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [themesOpen, setThemesOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  // "closing" keeps the HUD mounted for its exit fade.
  const [hudState, setHudState] = useState<"off" | "on" | "closing">(() =>
    loadHudMode() ? "on" : "off",
  );
  const hudOn = hudState !== "off";
  const hudStateRef = useRef(hudState);
  hudStateRef.current = hudState;
  /** Sidebar state from before the HUD collapsed it; null while the HUD is off. */
  const sidebarBeforeHudRef = useRef<boolean | null>(null);
  // == Lane I ==
  const [changesOpen, setChangesOpen] = useState(false);
  // == Browser pane == Session the open browser belongs to; null while it is closed.
  const [browserOwnerId, setBrowserOwnerId] = useState<string | null>(null);
  const [closingWorktreeSession, setClosingWorktreeSession] =
    useState<SessionRecord | null>(null);
  const [leaderPicker, setLeaderPicker] = useState<{
    leaderId: string;
    anchor: { x: number; y: number };
  } | null>(null);
  const [themePreference, setThemePreference] = useState<ThemePreference>(() =>
    loadThemePreference(),
  );
  const [colorMode, setColorMode] = useState<ColorMode>(() => loadColorMode());
  const [sceneIntensity, setSceneIntensity] = useState<SceneIntensity>(() => loadSceneIntensity());
  const handleChangeSceneIntensity = useCallback((value: SceneIntensity) => {
    setSceneIntensity(value);
    saveSceneIntensity(value);
  }, []);
  const [clearRequest, setClearRequest] = useState<{
    sessionId: string;
    seq: number;
  } | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [selectedRemote, setSelectedRemote] =
    useState<SelectedRemoteTarget | null>(null);
  const [activity, setActivity] = useState<Record<string, AgentActivity | null>>({});
  // Backgrounds and the daily stats panel read agent activity from the ambient store.
  useEffect(() => {
    setAmbient({ agents: activity });
  }, [activity]);
  const [completedSessions, setCompletedSessions] = useState<Record<string, boolean>>({});
  const toastTimerRef = useRef<number | undefined>(undefined);

  const showToast = useCallback(
    (message: string, durationMs = 2000, action?: ToastAction) => {
      window.clearTimeout(toastTimerRef.current);
      setToast({ message, action });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, durationMs);
    },
    [],
  );

  const runToastAction = useCallback((action: ToastAction) => {
    window.clearTimeout(toastTimerRef.current);
    setToast(null);
    action.run();
  }, []);

  const handleRemoteAutoMessage = useCallback(
    (ev: LocalMessageEvent) => {
      if (ev.status === "delivered") {
        const suffix = ev.preview ? `: ${ev.preview}` : "";
        showToast(`${ev.fromTitle} → ${ev.toTitle}${suffix}`, 4500);
      }
    },
    [showToast],
  );

  const {
    team,
    tasks,
    pendingIncoming,
    localMessages,
    error: teamError,
    clearError: clearTeamError,
    dismissLocalMessage,
    setShared,
    sendTask,
    respond,
    refresh: refreshTeam,
  } = useTeam({ onRemoteAutoMessage: handleRemoteAutoMessage });
  // == Lane I ==
  const { pendingSpawnRequests, respondSpawnRequest, respondSpawnRequestsBatch } =
    useSpawnRequests();

  const handleHierarchyError = useCallback(
    (msg: string) => showToast(msg, 3500),
    [showToast],
  );
  const { hierarchy, applyVassals, stopReporting } = useSessionHierarchy({
    sessions,
    onError: handleHierarchyError,
  });
  const openLeaderPicker = useCallback(
    (leaderId: string, anchor: { x: number; y: number }) => {
      setLeaderPicker({ leaderId, anchor });
    },
    [],
  );
  const closeLeaderPicker = useCallback(() => setLeaderPicker(null), []);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  useEffect(() => startUpdateNotices(), []);

  const activityRef = useRef<Record<string, AgentActivity | null>>({});
  const sessionsLatestRef = useRef(sessions);
  sessionsLatestRef.current = sessions;
  const closeArmedRef = useRef<{ id: string; at: number } | null>(null);

  // Closing kills the agent process. The sidebar's close button sits right next to "sleep",
  // so a busy agent (working, or waiting on the user) needs a second confirmation: the same
  // close again within a few seconds (e.g. Ctrl+W twice), or the toast's button.
  const guardedCloseSession = useCallback(
    (id: string) => {
      // == Lane I == Ask Keep vs Delete when closing a session with a Velox worktree.
      const target = sessionsLatestRef.current.find((s) => s.id === id);
      if (target?.worktree) {
        setClosingWorktreeSession(target);
        return;
      }
      const state = activityRef.current[id];
      const busy = state === "working" || state === "blocked";
      const armed = closeArmedRef.current;
      if (!busy || (armed && armed.id === id && Date.now() - armed.at < RESTART_TOAST_MS)) {
        closeArmedRef.current = null;
        void closeSession(id);
        return;
      }
      closeArmedRef.current = { id, at: Date.now() };
      const title = sessionsLatestRef.current.find((s) => s.id === id)?.title ?? t("app.thisSession");
      showToast(
        state === "blocked"
          ? t("app.toast.closeBlocked", { title })
          : t("app.toast.closeWorking", { title }),
        RESTART_TOAST_MS,
        {
          label: t("app.toast.closeAnyway"),
          run: () => {
            closeArmedRef.current = null;
            void closeSession(id);
          },
        },
      );
    },
    [closeSession, showToast, t],
  );

  /** Sessions the "close all" dialog was opened for; ones created later are left alone. */
  const [closeAllIds, setCloseAllIds] = useState<ReadonlySet<string> | null>(null);
  const handleAskCloseAll = useCallback(
    () => setCloseAllIds(new Set(sessionsLatestRef.current.map((s) => s.id))),
    [],
  );
  const handleCancelCloseAll = useCallback(() => setCloseAllIds(null), []);
  const handleConfirmCloseAll = async () => {
    if (!closeAllIds) return;
    const failed = await closeAllSessions(
      sessionsLatestRef.current.filter((s) => closeAllIds.has(s.id)),
      activeSessionId,
      // Worktree folders and branches are always kept here: deleting them has its own dialog.
      (s) => (s.worktree ? closeWorktreeSession(s.id, "keep") : closeSession(s.id)),
    );
    setCloseAllIds(null);
    if (failed > 0) showToast(t("sidebar.closeAll.failed", { count: failed }), 6000);
  };
  const workingSinceRef = useRef<Record<string, number>>({});
  const completionSoundEnabledRef = useRef(true);
  completionSoundEnabledRef.current = config?.completionSound ?? true;
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const selectedRemoteRef = useRef<SelectedRemoteTarget | null>(selectedRemote);
  selectedRemoteRef.current = selectedRemote;
  // Panes on screen; filled in below by useSplitLayout, read by notifications at fire time.
  const paneIdsRef = useRef<readonly string[]>([]);

  const notifyAttention = useAttentionNotifications({
    sessions,
    activeSessionId,
    remoteSelected: selectedRemote !== null,
    getVisibleSessionIds: () => paneIdsRef.current,
    enabled: config?.notifications ?? true,
    onOpenSession: (id) => {
      setSelectedRemote(null);
      void selectSession(id);
    },
  });

  useEffect(() => unlockCompletionSound(), []);

  useEffect(() => {
    configureCompletionSound({
      soundId: config?.completionSoundId,
      volume: config?.completionSoundVolume,
      loadCustomBytes: veloxApi.readCustomCompletionSound,
    });
  }, [config?.completionSoundId, config?.completionSoundVolume]);

  // A session whose context filled up now continues in a fresh one: follow it if it was on screen.
  const relayStateRef = useRef({ activeSessionId, sessions, selectSession });
  relayStateRef.current = { activeSessionId, sessions, selectSession };
  // Filled in below by useSplitLayout.
  const replaceInSplitRef = useRef<(oldId: string, newId: string) => void>(() => {});
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void veloxApi
      .onSessionRelayed(({ oldSessionId, newSessionId, account }) => {
        if (disposed) return;
        const current = relayStateRef.current;
        const title = current.sessions.find((s) => s.id === newSessionId)?.title ?? "";
        replaceInSplitRef.current(oldSessionId, newSessionId);
        if (current.activeSessionId === oldSessionId) void current.selectSession(newSessionId);
        showToast(
          account
            ? t("app.toast.relayedAccount", { title, account })
            : t("app.toast.relayed", { title }),
        );
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Running outside Tauri
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [showToast, t]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void veloxApi
      .onAccountRelayBlocked(({ sessionId, resetsAt }) => {
        if (disposed) return;
        const title = relayStateRef.current.sessions.find((s) => s.id === sessionId)?.title ?? "";
        const at = resetsAt ? new Date(resetsAt) : null;
        const time = at?.toLocaleString(undefined, {
          weekday: "short",
          hour: "2-digit",
          minute: "2-digit",
        });
        showToast(
          time
            ? t("app.toast.accountRelayBlockedUntil", { title, time })
            : t("app.toast.accountRelayBlocked", { title }),
        );
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Running outside Tauri
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [showToast, t]);

  // Clear a tab's green "finished" indicator as soon as the user views it.
  useEffect(() => {
    if (!activeSessionId || selectedRemote !== null) return;
    setCompletedSessions((prev) => {
      if (!prev[activeSessionId]) return prev;
      const next = { ...prev };
      delete next[activeSessionId];
      return next;
    });
  }, [activeSessionId, selectedRemote]);

  // If the active tab finished while Velox wasn't focused, clear its green rail on next user interaction.
  useEffect(() => {
    const clearActiveOnInteract = () => {
      const id = activeSessionIdRef.current;
      if (!id || selectedRemoteRef.current !== null) return;
      setCompletedSessions((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    };
    window.addEventListener("pointerdown", clearActiveOnInteract, true);
    window.addEventListener("keydown", clearActiveOnInteract, true);
    return () => {
      window.removeEventListener("pointerdown", clearActiveOnInteract, true);
      window.removeEventListener("keydown", clearActiveOnInteract, true);
    };
  }, []);

  // Prune completed flags for sessions that went to sleep, exited, or were closed.
  useEffect(() => {
    const awakeIds = new Set(
      sessions
        .filter((s) => s.status !== "sleeping" && s.status !== "exited")
        .map((s) => s.id),
    );
    setCompletedSessions((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const [id, val] of Object.entries(prev)) {
        if (val && awakeIds.has(id)) {
          next[id] = true;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [sessions]);

  const reportActivity = useCallback((id: string, next: AgentActivity | null) => {
    const prev = activityRef.current[id] ?? null;
    if (prev === next) return;

    if (next === "working") {
      workingSinceRef.current[id] = Date.now();
      notifyAttention(id, prev, next, 0);
      setCompletedSessions((map) => {
        if (!map[id]) return map;
        const copy = { ...map };
        delete copy[id];
        return copy;
      });
    } else {
      const startedAt = workingSinceRef.current[id];
      delete workingSinceRef.current[id];
      const workedMs = startedAt != null ? Date.now() - startedAt : 0;
      notifyAttention(id, prev, next, workedMs);
      if (
        completionSoundEnabledRef.current &&
        shouldPlayCompletionSound(prev, next, workedMs)
      ) {
        playCompletionSound();
      }
      if (shouldMarkSessionCompleted(prev, next, workedMs)) {
        const viewingNow =
          activeSessionIdRef.current === id &&
          selectedRemoteRef.current === null &&
          document.hasFocus();
        if (!viewingNow) {
          setCompletedSessions((map) => (map[id] ? map : { ...map, [id]: true }));
        }
      } else if (next === "blocked" || next === null) {
        setCompletedSessions((map) => {
          if (!map[id]) return map;
          const copy = { ...map };
          delete copy[id];
          return copy;
        });
      }
    }

    activityRef.current[id] = next;
    setSessionWorking(id, next === "working");
    setActivity((map) => (map[id] === next ? map : { ...map, [id]: next }));
  }, [notifyAttention]);

  const selectedPeerObj = selectedRemote
    ? (team?.peers.find((p) => p.name === selectedRemote.peer) ?? null)
    : null;
  const selectedRemoteSession =
    selectedRemote && selectedPeerObj
      ? (selectedPeerObj.sessions.find((s) => s.id === selectedRemote.sessionId) ??
        null)
      : null;
  const remoteSessionMissing =
    selectedRemote !== null &&
    team !== null &&
    (!team.enabled ||
      !selectedPeerObj ||
      (selectedPeerObj.online && !selectedRemoteSession));

  const defaultCwd = config?.defaultCwd ?? "";
  const workspaces = useMemo(() => config?.workspaces ?? [], [config?.workspaces]);
  const fontFamily =
    config?.fontFamily ??
    "'JetBrains Mono', 'Cascadia Code', Consolas, monospace";
  const fontSize = config?.fontSize ?? DEFAULT_FONT_SIZE;
  const animated = config?.animatedBackgrounds ?? true;
  const activeTheme = getAgentTheme(
    selectedRemote
      ? (selectedRemoteSession?.activeAgent ?? selectedRemoteSession?.agentKind)
      : activeSession
        ? (activeSession.activeAgent ?? activeSession.agentKind)
        : undefined,
    animated && !selectedRemote,
    themePreference,
    colorMode,
  );

  // Keep root <html> classes and attributes synced so scrollbars, portals, and native inputs match.
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-color-mode", colorMode);
    root.setAttribute("data-agent-theme", activeTheme.id);
    root.classList.toggle("dark", colorMode === "dark");
    root.classList.toggle("light", colorMode === "light");
  }, [colorMode, activeTheme.id]);

  const visibleSessions = useMemo(
    () => getOrderedVisibleSessionsWithHierarchy(sessions, workspaces, hierarchy),
    [sessions, workspaces, hierarchy],
  );

  const handleNothingToSplit = useCallback(
    () => showToast(t("app.toast.nothingToSplit"), 2600),
    [showToast, t],
  );
  const {
    layout: splitLayout,
    visibleIds: paneIds,
    splitShown,
    openInSplit,
    toggleSplit,
    removeFromSplit,
    dropSession: handleDropSessionInSplit,
    replaceSession: replaceInSplit,
    setRatio: handleSplitRatioChange,
  } = useSplitLayout({
    sessions,
    orderedSessions: visibleSessions,
    loading,
    activeSessionId,
    focusSession,
    onNothingToSplit: handleNothingToSplit,
  });
  paneIdsRef.current = paneIds;
  replaceInSplitRef.current = replaceInSplit;

  const { blockedCount, workingCount, completedCount } = useMemo(() => {
    let blocked = 0;
    let working = 0;
    let completed = 0;
    for (const s of sessions) {
      if (s.status === "sleeping" || s.status === "exited") continue;
      const a = activity[s.id];
      if (a === "blocked") blocked += 1;
      else if (a === "working") working += 1;
      else if (completedSessions[s.id]) completed += 1;
    }
    return { blockedCount: blocked, workingCount: working, completedCount: completed };
  }, [sessions, activity, completedSessions]);

  // Restarting stops every agent: with some mid-task (at work or waiting for an answer), it takes
  // a second yes.
  const busyCountRef = useRef(0);
  busyCountRef.current = workingCount + blockedCount;
  const handleRestartForUpdate = useCallback(() => {
    const count = busyCountRef.current;
    if (count === 0) {
      void restartForUpdate();
      return;
    }
    // The toast can open over the button just pressed: a double click is not the second yes.
    ignoreClicksOn(".velox-toast");
    showToast(t("app.toast.restartWhileWorking", { count }), 12_000, {
      label: t("app.toast.restartAnyway"),
      run: () => void restartForUpdate(),
    });
  }, [showToast, t]);

  useEffect(() => onRestartRequested(handleRestartForUpdate), [handleRestartForUpdate]);

  // Requests that wait for an answer and installs go first in the corner of the update card.
  const { jobs: installJobs } = useAgentInstall();
  const cornerTaken =
    pendingIncoming.length > 0 || pendingSpawnRequests.length > 0 || installJobs.length > 0;
  // The card waits a little before coming back: a double click that answers the last request must
  // not land on its restart button.
  const [cornerSettling, setCornerSettling] = useState(false);
  useEffect(() => {
    if (cornerTaken) {
      setCornerSettling(true);
      return;
    }
    const id = window.setTimeout(() => setCornerSettling(false), 1500);
    return () => window.clearTimeout(id);
  }, [cornerTaken]);
  const cornerBusy = cornerTaken || cornerSettling;
  const cornerBusyRef = useRef(cornerBusy);
  cornerBusyRef.current = cornerBusy;

  useEffect(
    () =>
      onUpdateDownloaded((version) => {
        // The card already says it, unless a dialog covers it.
        const covered = document.querySelector('[aria-modal="true"]') !== null;
        if (isUpdateCardOpen() && !cornerBusyRef.current && !covered) return;
        showToast(t("app.toast.updateReady", { version }), 60_000, {
          label: t("updater.action.restart"),
          run: handleRestartForUpdate,
        });
      }),
    [handleRestartForUpdate, showToast, t],
  );

  // One shared canvas, only while an awake local terminal is on screen.
  const showBackground =
    !loading &&
    !selectedRemote &&
    !graphOpen &&
    paneIds.some((id) => {
      const pane = sessions.find((s) => s.id === id);
      return pane !== undefined && pane.status !== "sleeping";
    });

  const openLauncher = useCallback(
    (
      kind: AgentKind | null = null,
      target: { cwd: string; workspaceName: string } | null = null,
    ) => {
      setLauncherKind(kind);
      setLauncherTarget(target);
      setLauncherOpen(true);
    },
    [],
  );

  const handleOpenDefaultLauncher = useCallback(() => openLauncher(null, null), [openLauncher]);

  const handleOpenLauncherForWorkspace = useCallback(
    (workspace: WorkspaceConfig) => {
      openLauncher(null, { cwd: workspace.path, workspaceName: workspace.name });
    },
    [openLauncher],
  );

  const handleAddWorkspace = useCallback(async () => {
    if (!config) return;
    try {
      const picked = await veloxApi.pickDirectory(defaultCwd || undefined);
      if (!picked) return;
      const normalized = normalizeWorkspacePath(picked);
      const existing = workspaces.find(
        (w) => normalizeWorkspacePath(w.path) === normalized,
      );
      if (existing) {
        showToast(t("app.toast.workspaceExists", { name: existing.name }));
        return;
      }
      const name = getFolderBasename(picked);
      const id = crypto.randomUUID();
      const nextWorkspaces: WorkspaceConfig[] = [
        ...workspaces,
        { id, name, path: picked },
      ];
      await updateConfig({ ...config, recentDirs, workspaces: nextWorkspaces });
      showToast(t("app.toast.workspaceAdded", { name }));
    } catch {
      showToast(t("app.toast.workspaceAddFailed"));
    }
  }, [config, defaultCwd, recentDirs, workspaces, updateConfig, showToast, t]);

  const handleRemoveWorkspace = useCallback(
    (id: string) => {
      if (!config) return;
      const target = workspaces.find((w) => w.id === id);
      if (!target) return;
      const nextWorkspaces = workspaces.filter((w) => w.id !== id);
      void updateConfig({ ...config, recentDirs, workspaces: nextWorkspaces }).then(() => {
        showToast(t("app.toast.workspaceRemoved", { name: target.name }));
      });
    },
    [config, recentDirs, workspaces, updateConfig, showToast, t],
  );

  const handleRenameWorkspace = useCallback(
    (id: string, name: string) => {
      if (!config) return;
      const trimmed = name.trim();
      if (!trimmed) return;
      const nextWorkspaces = workspaces.map((w) =>
        w.id === id ? { ...w, name: trimmed } : w,
      );
      void updateConfig({ ...config, recentDirs, workspaces: nextWorkspaces });
    },
    [config, recentDirs, workspaces, updateConfig],
  );

  const closeLauncher = useCallback(() => {
    setLauncherOpen(false);
    setLauncherKind(null);
    setLauncherTarget(null);
  }, []);

  const handleToggleSidebar = useCallback(() => setSidebarOpen((v) => !v), []);
  const handleToggleMcpDrawer = useCallback(() => setMcpDrawerOpen((v) => !v), []);
  const handleOpenSettings = useCallback(() => {
    setSettingsSection("general");
    setSettingsOpen(true);
  }, []);
  const handleOpenMobileSettings = useCallback(() => {
    setSettingsSection("mobile");
    setSettingsOpen(true);
  }, []);
  const handleOpenPalette = useCallback(() => setPaletteOpen(true), []);
  const handleOpenShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const handleOpenThemes = useCallback(() => setThemesOpen(true), []);
  const handleCloseMcpDrawer = useCallback(() => setMcpDrawerOpen(false), []);
  const handleCloseSettings = useCallback(() => setSettingsOpen(false), []);
  const handleClosePalette = useCallback(() => setPaletteOpen(false), []);
  const handleCloseShortcuts = useCallback(() => setShortcutsOpen(false), []);
  const handleCloseThemes = useCallback(() => setThemesOpen(false), []);
  const handleClearSelectedRemote = useCallback(() => setSelectedRemote(null), []);
  const handleToggleHud = useCallback(() => {
    const next = hudStateRef.current === "on" ? "closing" : "on";
    saveHudMode(next === "on");
    if (next === "on") {
      setGraphOpen(false);
      setSelectedRemote(null);
    }
    setHudState(next);
  }, []);
  // Opening the graph leaves any remote terminal; selecting a remote target closes the graph,
  // so the remote is already null whenever the graph is open.
  const handleToggleGraph = useCallback(() => {
    setSelectedRemote(null);
    if (!graphOpen && hudStateRef.current === "on") handleToggleHud();
    setGraphOpen((v) => !v);
  }, [graphOpen, handleToggleHud]);
  const handleCloseGraph = useCallback(() => setGraphOpen(false), []);
  useEffect(() => {
    if (hudState !== "closing") return;
    const timer = window.setTimeout(() => setHudState("off"), HUD_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [hudState]);
  // The HUD takes the whole window: collapse the sidebar while it is on, then restore it.
  useEffect(() => {
    if (hudState === "on" && sidebarBeforeHudRef.current === null) {
      sidebarBeforeHudRef.current = sidebarOpen;
      setSidebarOpen(false);
    } else if (hudState === "off" && sidebarBeforeHudRef.current !== null) {
      setSidebarOpen(sidebarBeforeHudRef.current);
      sidebarBeforeHudRef.current = null;
    }
  }, [hudState, sidebarOpen]);
  // == Lane I ==
  const handleToggleChanges = useCallback(() => setChangesOpen((v) => !v), []);
  const handleCloseChanges = useCallback(() => setChangesOpen(false), []);
  // == Browser pane == It shows only next to its own session; elsewhere it waits, suspended.
  const browserSession = sessions.find((s) => s.id === browserOwnerId) ?? null;
  const browserShown =
    browserSession !== null &&
    paneIds.includes(browserSession.id) &&
    !selectedRemote &&
    !graphOpen &&
    !hudOn &&
    !changesOpen;
  const handleCloseBrowser = useCallback(() => setBrowserOwnerId(null), []);
  const handleToggleBrowser = useCallback(() => {
    if (browserShown) {
      setBrowserOwnerId(null);
      return;
    }
    if (!activeSessionId) return;
    if (hudStateRef.current === "on") handleToggleHud();
    setSelectedRemote(null);
    setGraphOpen(false);
    setChangesOpen(false);
    setBrowserOwnerId(activeSessionId);
  }, [activeSessionId, browserShown, handleToggleHud]);
  const handleCancelCloseWorktree = useCallback(() => setClosingWorktreeSession(null), []);
  const handleConfirmCloseWorktree = useCallback(
    async (
      sessionId: string,
      mode: RemoveWorktreeMode,
      discardUncommitted: boolean,
      deleteUnmergedBranch: boolean,
    ) => {
      const target = sessionsLatestRef.current.find((s) => s.id === sessionId);
      const res = await closeWorktreeSession(
        sessionId,
        mode,
        discardUncommitted,
        deleteUnmergedBranch,
      );
      setClosingWorktreeSession(null);
      if (mode === "delete" && res.removedWorktree) {
        if (!res.deletedBranch && res.branchDeleteNote) {
          showToast(t("worktree.close.keptBranchNote"), 4500);
        } else if (target?.worktree) {
          showToast(t("worktree.close.deletedToast", { branch: target.worktree.branch }), 3000);
        }
      }
      return res;
    },
    [closeWorktreeSession, showToast, t],
  );
  const handleSelectRemoteTarget = useCallback(
    (target: SelectedRemoteTarget | null) => {
      if (target) {
        setGraphOpen(false);
        if (hudStateRef.current === "on") handleToggleHud();
      }
      setSelectedRemote(target);
    },
    [handleToggleHud],
  );

  const handleSelectTheme = useCallback(
    (pref: ThemePreference) => {
      setThemePreference(pref);
      saveThemePreference(pref);
      const meta = THEME_OPTIONS.find((item) => item.id === pref);
      const label =
        pref === "auto"
          ? t("themes.label.auto")
          : colorMode === "light"
            ? (meta?.lightLabel ?? meta?.label ?? pref)
            : (meta?.label ?? pref);
      showToast(t("app.toast.theme", { name: label }));
    },
    [colorMode, showToast, t],
  );

  const handleChangeColorMode = useCallback(
    (next: ColorMode) => {
      setColorMode((prev) => {
        if (prev === next) return prev;
        saveColorMode(next);
        showToast(next === "light" ? t("app.toast.lightMode") : t("app.toast.darkMode"));
        return next;
      });
    },
    [showToast, t],
  );

  const handleToggleColorMode = useCallback(() => {
    setColorMode((prev) => {
      const next: ColorMode = prev === "dark" ? "light" : "dark";
      saveColorMode(next);
      showToast(next === "light" ? t("app.toast.lightMode") : t("app.toast.darkMode"));
      return next;
    });
  }, [showToast, t]);

  const handleLaunch = useCallback(
    (
      presetId: string,
      cwd: string,
      title?: string,
      worktree?: {
        repoRoot: string;
        branchName: string;
        baseBranch: string;
        firstPrompt?: string;
        promptSource?: string;
      },
    ) => {
      closeLauncher();
      setSelectedRemote(null);
      setGraphOpen(false);
      if (worktree) {
        void createWorktreeSession(
          presetId,
          worktree.repoRoot,
          worktree.branchName,
          worktree.baseBranch,
          title,
        )
          .then(async (session) => {
            if (!worktree.firstPrompt) return;
            await veloxApi
              .queueFirstPrompt(session.id, worktree.firstPrompt, worktree.promptSource ?? "GitHub")
              .catch((err) => showToast(getErrorMessage(err, t("github.issues.promptFailed")), 6000));
          })
          .catch(() => {});
      } else {
        void createSession(presetId, cwd, title);
      }
    },
    [closeLauncher, createSession, createWorktreeSession, showToast, t],
  );

  // A running agent keeps its original working directory; sleeping and waking it relaunches
  // (and resumes) it in the session's new folder.
  const restartSession = useCallback(
    (id: string) => {
      void sleepSession(id)
        .then(() => wakeSession(id))
        .catch(() => {});
    },
    [sleepSession, wakeSession],
  );

  const handleMoveSessionToWorkspace = useCallback(
    (session: SessionRecord, workspace: WorkspaceConfig) => {
      void moveSessionCwd(session.id, workspace.path)
        .then((updated) => {
          const isAsleep = updated.status === "sleeping" || updated.status === "exited";
          const effective = updated.activeAgent ?? updated.agentKind;
          if (isAsleep) {
            showToast(t("app.toast.movedTo", { name: workspace.name }), 2400);
          } else if (effective === "shell") {
            showToast(t("app.toast.movedToSwitched", { name: workspace.name }), 2600);
          } else {
            showToast(t("app.toast.movedToOldFolder", { name: workspace.name }), RESTART_TOAST_MS, {
              label: t("app.toast.restartHere"),
              run: () => restartSession(updated.id),
            });
          }
        })
        .catch(() => {});
    },
    [moveSessionCwd, showToast, restartSession, t],
  );

  const canMoveToOther = useMemo(
    () => Boolean(defaultCwd) && !findMatchingWorkspace(defaultCwd, workspaces),
    [defaultCwd, workspaces],
  );

  const handleMoveSessionToOther = useCallback(
    (session: SessionRecord) => {
      if (!defaultCwd) return;
      const folderLabel = getFolderBasename(defaultCwd);
      void moveSessionCwd(session.id, defaultCwd)
        .then((updated) => {
          const isAsleep = updated.status === "sleeping" || updated.status === "exited";
          const effective = updated.activeAgent ?? updated.agentKind;
          if (isAsleep) {
            showToast(t("app.toast.movedToOther", { folder: folderLabel }), 2400);
          } else if (effective === "shell") {
            showToast(t("app.toast.movedToOtherSwitched", { folder: folderLabel }), 2600);
          } else {
            showToast(
              t("app.toast.movedToOtherOldFolder", { folder: folderLabel }),
              RESTART_TOAST_MS,
              { label: t("app.toast.restartHere"), run: () => restartSession(updated.id) },
            );
          }
        })
        .catch(() => {});
    },
    [defaultCwd, moveSessionCwd, showToast, restartSession, t],
  );

  const handleDuplicateSession = useCallback(
    (session: SessionRecord) => {
      setSelectedRemote(null);
      setGraphOpen(false);
      // createSession numbers the copy ("api #2", "api #3"…) instead of stacking "(2) (2)".
      void createSession(session.presetId, session.cwd, session.title);
      showToast(t("app.toast.duplicated", { title: session.title }));
    },
    [createSession, showToast, t],
  );

  const handleCopyPath = useCallback(
    (path: string) => {
      void navigator.clipboard
        .writeText(path)
        .then(() => showToast(t("app.toast.pathCopied")))
        .catch(() => {});
    },
    [showToast, t],
  );

  const handleSleepIdleSessions = useCallback(() => {
    void sleepIdleSessions().then(() => showToast(t("app.toast.idleHibernated")));
  }, [sleepIdleSessions, showToast, t]);

  const handleQuickLaunch = useCallback(
    (presetId: string) => {
      setSelectedRemote(null);
      setGraphOpen(false);
      void createSession(presetId, defaultCwd || undefined);
    },
    [createSession, defaultCwd],
  );

  const handleInstallTabStarted = useCallback(
    (session: SessionRecord) => {
      setSelectedRemote(null);
      setGraphOpen(false);
      adoptSession(session);
    },
    [adoptSession],
  );

  const handleLaunchAgentKind = useCallback(
    (kind: AgentKind) => {
      openLauncher(kind);
    },
    [openLauncher],
  );

  const adjustFontSize = useCallback(
    (nextSize: number) => {
      if (!config) return;
      const clamped = Math.max(10, Math.min(20, nextSize));
      if (clamped === config.fontSize) {
        showToast(t("app.toast.fontSize", { size: clamped }));
        return;
      }
      void updateConfig({ ...config, recentDirs, fontSize: clamped });
      showToast(t("app.toast.fontSize", { size: clamped }));
    },
    [config, recentDirs, updateConfig, showToast, t],
  );

  const handleZoomIn = useCallback(
    () => adjustFontSize(fontSize + 1),
    [adjustFontSize, fontSize],
  );
  const handleZoomOut = useCallback(
    () => adjustFontSize(fontSize - 1),
    [adjustFontSize, fontSize],
  );
  const handleZoomReset = useCallback(
    () => adjustFontSize(DEFAULT_FONT_SIZE),
    [adjustFontSize],
  );

  const handleToggleAnimated = useCallback(() => {
    if (!config) return;
    const next = !config.animatedBackgrounds;
    void updateConfig({ ...config, recentDirs, animatedBackgrounds: next });
    showToast(next ? t("app.toast.animatedOn") : t("app.toast.animatedOff"));
  }, [config, recentDirs, updateConfig, showToast, t]);

  const handleToggleAutoOrchestrate = useCallback(() => {
    if (!config) return;
    const current = { ...DEFAULT_ORCHESTRATION_CONFIG, ...config.orchestration };
    const next = !current.autoOrchestrate;
    void updateConfig({
      ...config,
      recentDirs,
      orchestration: { ...current, autoOrchestrate: next },
    });
    showToast(next ? t("app.toast.autoOn") : t("app.toast.autoOff"));
  }, [config, recentDirs, updateConfig, showToast, t]);

  const handleSetCompletionSound = useCallback(
    async (enabled: boolean) => {
      if (!config) return;
      await updateConfig({ ...config, recentDirs, completionSound: enabled });
      showToast(enabled ? t("app.toast.soundOn") : t("app.toast.soundOff"));
    },
    [config, recentDirs, updateConfig, showToast, t],
  );

  const handleToggleCompletionSound = useCallback(() => {
    const current = config?.completionSound ?? true;
    void handleSetCompletionSound(!current);
  }, [config?.completionSound, handleSetCompletionSound]);

  const handleClearTerminal = useCallback(() => {
    if (!activeSessionId || selectedRemote) return;
    setClearRequest((prev) => ({
      sessionId: activeSessionId,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, [activeSessionId, selectedRemote]);

  const canFindInTerminal = selectedRemote
    ? !remoteSessionMissing
    : Boolean(
        activeSession &&
          activeSession.status !== "sleeping" &&
          activeSession.status !== "exited",
      );

  const handleFindInTerminal = useCallback(() => {
    if (selectedRemote) requestTerminalSearch(REMOTE_TERMINAL_SEARCH_ID);
    else if (activeSessionId) requestTerminalSearch(activeSessionId);
  }, [activeSessionId, selectedRemote]);

  const handleSleepActive = useCallback(() => {
    if (activeSessionId && !selectedRemote) {
      void sleepSession(activeSessionId);
      showToast(t("app.toast.hibernated"));
    }
  }, [activeSessionId, selectedRemote, sleepSession, showToast, t]);

  const handleSelectLocalSession = useCallback(
    (id: string) => {
      setSelectedRemote(null);
      setGraphOpen(false);
      void selectSession(id);
    },
    [selectSession],
  );

  const handleOpenInSplit = useCallback(
    (session: SessionRecord) => {
      setSelectedRemote(null);
      setGraphOpen(false);
      openInSplit(session.id);
    },
    [openInSplit],
  );

  const handleWakeLocalSession = useCallback(
    (id: string) => {
      setSelectedRemote(null);
      setGraphOpen(false);
      void wakeSession(id);
    },
    [wakeSession],
  );

  const handleSaveConfig = useCallback(
    async (next: VeloxConfig) => {
      await updateConfig(next);
      void refreshTeam();
    },
    [updateConfig, refreshTeam],
  );

  // Plan usage meters (title bar) and their customization menu.
  const usageConfig: UsageConfig = useMemo(
    () => ({ ...DEFAULT_USAGE_CONFIG, ...config?.usage }),
    [config?.usage],
  );
  const usageSourcesKey = useMemo(
    () => JSON.stringify(usageConfig.sources),
    [usageConfig.sources],
  );
  const {
    snapshot: usageSnapshot,
    loading: usageLoading,
    error: usageError,
    refresh: refreshUsage,
  } = useUsage(Boolean(config) && (usageConfig.enabled || usageOpen), usageSourcesKey);
  const handleOpenUsage = useCallback(() => setUsageOpen(true), []);
  const handleCloseUsage = useCallback(() => setUsageOpen(false), []);
  const handleForceRefreshUsage = useCallback(() => void refreshUsage(true), [refreshUsage]);
  const handleSaveUsage = useCallback(
    async (usage: UsageConfig) => {
      if (!config) return;
      await updateConfig({ ...config, recentDirs, usage });
      void refreshUsage();
      showToast(t("usage.saved"));
    },
    [config, recentDirs, updateConfig, refreshUsage, showToast, t],
  );

  useEffect(
    () => onFocusComplete(() => showToast(t("flow.focusDone"), 6000)),
    [showToast, t],
  );

  // == Lane T: visual feedback when toggling Flow music via Ctrl+Shift+F or palette ==
  const handleToggleFlowMusic = useCallback(() => {
    const flow = getFlowState();
    const ext = externalPlayer();
    const wasPlaying =
      flow.playing || flow.loading || Boolean(ext?.handlesToggle() && ext.isPlaying());
    const label =
      !flow.playing && !flow.loading && ext?.handlesToggle()
        ? (ext.label() ?? "Spotify")
        : sourceName(flow.selected);
    toggleFlowMusic();
    showToast(
      wasPlaying ? t("flow.toast.paused") : t("flow.toast.playing", { name: label }),
      2200,
    );
  }, [showToast, t]);

  const handleTogglePeerFullControl = useCallback(
    async (peerName: string, enabled: boolean) => {
      const saved = await veloxApi.setPeerFullControl(peerName, enabled);
      applyLoadedConfig(saved);
      void refreshTeam();
      showToast(
        enabled
          ? t("app.toast.fullControlRequested", { peer: peerName })
          : t("app.toast.fullControlDisabled", { peer: peerName }),
        3000,
      );
    },
    [applyLoadedConfig, refreshTeam, showToast, t],
  );
  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // xterm reads keys through a hidden textarea; it is not a form field.
      const inTerminal =
        e.target instanceof HTMLElement && e.target.classList.contains("xterm-helper-textarea");
      const inInput =
        !inTerminal &&
        (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement);

      if (
        !inInput &&
        isFindInTerminalShortcut(e) &&
        !document.querySelector('[role="dialog"]')
      ) {
        e.preventDefault();
        handleFindInTerminal();
        return;
      }

      if (inInput || !e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      // Ctrl+Tab / Ctrl+Shift+Tab: next / previous session, in sidebar order (wraps around).
      const cycleSession = (delta: number) => {
        const count = visibleSessions.length;
        if (count === 0) return;
        const index = visibleSessions.findIndex((s) => s.id === activeSessionId);
        const target = visibleSessions[(index + delta + count) % count];
        if (!target) return;
        setSelectedRemote(null);
        setGraphOpen(false);
        void selectSession(target.id);
      };
      const run = (action: () => void) => {
        e.preventDefault();
        action();
      };

      if (e.shiftKey) {
        if (key === "n") run(() => { setLauncherTarget(null); setLauncherOpen((v) => !v); });
        else if (key === "b") run(() => setSidebarOpen((v) => !v));
        else if (key === "m") run(() => setMcpDrawerOpen((v) => !v));
        else if (key === "p") run(() => setPaletteOpen((v) => !v));
        else if (key === "t") run(() => setThemesOpen((v) => !v));
        else if (key === "l") run(handleToggleColorMode);
        else if (key === "f") run(handleToggleFlowMusic);
        else if (key === "g") run(handleToggleGraph);
        else if (key === "e") run(handleToggleHud);
        // == Lane I ==
        else if (key === "d") run(handleToggleChanges);
        else if (key === "o") run(handleToggleBrowser); // == Browser pane ==
        else if (key === "tab") run(() => cycleSession(-1));
        else if (key === "s" && !selectedRemote && !graphOpen) run(toggleSplit);
        else if (key === "h" && activeSessionId && !selectedRemote) run(handleSleepActive);
        return;
      }

      // Plain Ctrl+N opens launcher, Ctrl+K opens Command Palette, Ctrl+/ opens Shortcuts
      if (key === "tab") run(() => cycleSession(1));
      else if (key === "n") run(() => { setLauncherTarget(null); setLauncherOpen((v) => !v); });
      else if (key === "k") run(() => setPaletteOpen((v) => !v));
      else if (key === "/") run(() => setShortcutsOpen((v) => !v));
      else if (key === ",") run(() => setSettingsOpen((v) => !v));
      else if (key === "=" || key === "+") run(handleZoomIn);
      else if (key === "-") run(handleZoomOut);
      else if (key === "0") run(handleZoomReset);
      // Ctrl+W deletes a word inside the terminal, so it only closes from outside it.
      else if (key === "w" && activeSessionId && !selectedRemote && !inTerminal) {
        run(() => guardedCloseSession(activeSessionId));
      } else if (/^[1-9]$/.test(key)) {
        const target = visibleSessions[Number(key) - 1];
        if (target) {
          run(() => {
            setSelectedRemote(null);
            setGraphOpen(false);
            void selectSession(target.id);
          });
        }
      }
    };

    // Capture phase: runs before any element below can swallow the shortcut.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    activeSessionId,
    selectedRemote,
    visibleSessions,
    selectSession,
    guardedCloseSession,
    handleSleepActive,
    handleToggleColorMode,
    handleToggleFlowMusic,
    handleZoomIn,
    handleZoomOut,
    handleZoomReset,
    handleFindInTerminal,
    handleToggleGraph,
    handleToggleHud,
    handleToggleChanges,
    handleToggleBrowser,
    graphOpen,
    toggleSplit,
  ]);

  const bannerError = error ?? teamError;
  const openAccounts = useOpenAccounts(sessions);

  return (
    <div
      data-agent-theme={activeTheme.id}
      data-color-mode={colorMode}
      data-hud-on={hudOn ? "" : undefined}
      className="h-screen w-screen bg-[var(--velox-canvas)] text-[var(--velox-ink)] flex flex-col overflow-hidden velox-chrome-transition"
    >
      <TitleBar
        sidebarOpen={sidebarOpen}
        onToggleSidebar={handleToggleSidebar}
        onOpenLauncher={handleOpenDefaultLauncher}
        onOpenPalette={handleOpenPalette}
        onOpenThemes={handleOpenThemes}
        colorMode={colorMode}
        onToggleColorMode={handleToggleColorMode}
        autoOrchestrate={config?.orchestration?.autoOrchestrate ?? false}
        onToggleAutoOrchestrate={handleToggleAutoOrchestrate}
        onOpenShortcuts={handleOpenShortcuts}
        blockedCount={blockedCount}
        workingCount={workingCount}
        completedCount={completedCount}
        graphOpen={graphOpen}
        onToggleGraph={handleToggleGraph}
        hudOn={hudState === "on"}
        onToggleHud={handleToggleHud}
        changesOpen={changesOpen}
        onToggleChanges={handleToggleChanges}
        browserOpen={browserShown}
        onToggleBrowser={activeSessionId ? handleToggleBrowser : undefined}
        onOpenMobileSettings={handleOpenMobileSettings}
        onOpenSettings={handleOpenSettings}
        team={team}
        tasks={tasks}
        pendingIncomingCount={pendingIncoming.length}
        usageConfig={usageConfig}
        usageSnapshot={usageSnapshot}
        openAccounts={openAccounts}
        onOpenUsage={handleOpenUsage}
        updateCornerBusy={cornerBusy}
        onRestartForUpdate={handleRestartForUpdate}
      />

      {bannerError && (
        <div className="px-4 py-1.5 bg-rose-500/12 border-b border-rose-500/25 text-[12px] text-[var(--velox-danger-text)] flex items-center justify-between gap-3 animate-velox-toast-in">
          <span className="truncate">{bannerError}</span>
          <button
            type="button"
            onClick={() => {
              clearError();
              clearTeamError();
            }}
            aria-label={t("app.dismissError")}
            className="shrink-0 p-0.5 rounded hover:bg-rose-500/20 text-[var(--velox-danger-text)] transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex-1 flex min-h-0 overflow-hidden bg-[var(--velox-canvas)]">
        <div
          className="velox-sidebar-shell"
          style={{
            width: sidebarOpen ? 284 : 0,
            opacity: sidebarOpen ? 1 : 0,
            pointerEvents: sidebarOpen ? "auto" : "none",
          }}
          aria-hidden={!sidebarOpen}
        >
          <Sidebar
            sessions={sessions}
            workspaces={workspaces}
            defaultCwd={defaultCwd}
            canMoveToOther={canMoveToOther}
            activity={activity}
            completedSessions={completedSessions}
            activeSessionId={selectedRemote ? null : activeSessionId}
            team={team}
            localMessages={localMessages}
            selectedRemote={selectedRemote}
            onSelectSession={handleSelectLocalSession}
            onDismissLocalMessage={dismissLocalMessage}
            onSelectRemote={handleSelectRemoteTarget}
            onToggleShare={setShared}
            onWakeSession={handleWakeLocalSession}
            onSleepSession={sleepSession}
            onCloseSession={guardedCloseSession}
            onCloseAllSessions={handleAskCloseAll}
            onRenameSession={renameSession}
            onMoveSessionToWorkspace={handleMoveSessionToWorkspace}
            onMoveSessionToOther={handleMoveSessionToOther}
            onDuplicateSession={handleDuplicateSession}
            onOpenInSplit={handleOpenInSplit}
            onCopyPath={handleCopyPath}
            onReorderSessions={reorderSessions}
            onSleepIdleSessions={handleSleepIdleSessions}
            onOpenLauncher={handleOpenDefaultLauncher}
            onOpenLauncherForWorkspace={handleOpenLauncherForWorkspace}
            onAddWorkspace={handleAddWorkspace}
            onRemoveWorkspace={handleRemoveWorkspace}
            onRenameWorkspace={handleRenameWorkspace}
            onLaunchAgentKind={handleLaunchAgentKind}
            onOpenSettings={handleOpenSettings}
            hierarchy={hierarchy}
            onOpenLeaderPicker={openLeaderPicker}
            onStopReporting={stopReporting}
          />
        </div>

        <main
          className="flex-1 min-w-0 h-full bg-[var(--velox-canvas)] relative overflow-hidden velox-chrome-transition"
          data-hud-mode={hudOn ? "" : undefined}
          data-hud-closing={hudState === "closing" ? "" : undefined}
        >
          {showBackground && !hudOn && <ThemeBackground theme={activeTheme} intensity={sceneIntensity} />}
          {hudOn && (
            <Suspense fallback={null}>
              <HudMode
                closing={hudState === "closing"}
                sessions={sessions}
                activeSessionId={selectedRemote ? null : activeSessionId}
                activity={activity}
                workingSinceRef={workingSinceRef}
                team={team}
                usageSnapshot={usageSnapshot}
                onExit={handleToggleHud}
              />
            </Suspense>
          )}
          {loading ? (
            <div className="h-full w-full flex flex-col items-center justify-center gap-2.5 text-[13px] text-[var(--velox-ink-muted)]">
              <div className="w-5 h-5 rounded-full border-2 border-[var(--velox-accent)]/30 border-t-[var(--velox-accent)] animate-spin" />
              <span>{t("app.loading")}</span>
            </div>
          ) : (
            <>
              {sessions.length === 0 && !selectedRemote && !graphOpen && (
                <EmptyState
                  presets={presets}
                  defaultCwd={defaultCwd}
                  onQuickLaunch={handleQuickLaunch}
                  onOpenLauncher={handleOpenDefaultLauncher}
                  onOpenPalette={handleOpenPalette}
                />
              )}

              <SplitView
                sessions={sessions}
                layout={splitLayout}
                visibleIds={paneIds}
                splitShown={splitShown}
                activeSessionId={activeSessionId}
                hidden={selectedRemote !== null || graphOpen}
                fontFamily={fontFamily}
                fontSize={fontSize}
                animated={animated}
                themePreference={themePreference}
                colorMode={colorMode}
                clearRequest={clearRequest}
                onActivity={reportActivity}
                onWake={wakeSession}
                onFocusPane={focusSession}
                onRemovePane={removeFromSplit}
                onDropSession={handleDropSessionInSplit}
                onRatioChange={handleSplitRatioChange}
              />

              {graphOpen && (
                <Suspense fallback={null}>
                  <SessionGraphView
                    sessions={sessions}
                    activeSessionId={activeSessionId}
                    activity={activity}
                    colorMode={colorMode}
                    onOpenSession={handleSelectLocalSession}
                    onWakeSession={wakeSession}
                    onClose={handleCloseGraph}
                    onToast={showToast}
                    workspaces={workspaces}
                    onOpenLeaderPicker={openLeaderPicker}
                    // == Lane U ==
                    presets={presets}
                    onOpenInSplit={handleOpenInSplit}
                    onSleepSession={sleepSession}
                    onCloseSession={guardedCloseSession}
                  />
                </Suspense>
              )}

              {selectedRemote &&
                (remoteSessionMissing ? (
                  <div className="relative z-10 h-full w-full bg-[var(--velox-canvas)] flex items-center justify-center p-6">
                    <div className="w-full max-w-[360px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] p-6 text-center shadow-[var(--velox-shadow-popover)] space-y-3">
                      <div className="text-[14px] font-medium text-[var(--velox-ink)]">
                        {t("app.remoteMissing.title")}
                      </div>
                      <p className="text-[12px] text-[var(--velox-ink-muted)]">
                        {t("app.remoteMissing.body", { peer: selectedRemote.peer })}
                      </p>
                      <button
                        type="button"
                        onClick={() => setSelectedRemote(null)}
                        className="h-8 px-4 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[12px] font-semibold cursor-pointer"
                      >
                        {t("app.remoteMissing.back")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <Suspense fallback={null}>
                    <RemoteTerminalPane
                      peer={selectedRemote.peer}
                      sessionId={selectedRemote.sessionId}
                      remoteSession={selectedRemoteSession}
                      peerOnline={selectedPeerObj?.online ?? true}
                      fullControlActive={Boolean(selectedPeerObj?.fullControlActive)}
                      tasks={tasks}
                      fontFamily={fontFamily}
                      fontSize={fontSize}
                      themePreference={themePreference}
                      colorMode={colorMode}
                      onSendTask={sendTask}
                      onBack={handleClearSelectedRemote}
                    />
                  </Suspense>
                ))}
            </>
          )}
        </main>

        {/* == Browser pane == Stays mounted (hidden) while its session is off screen. */}
        {browserSession && (
          <Suspense fallback={null}>
            <BrowserPane
              // Page, picks and notes belong to one session: never carry them to another agent.
              key={browserSession.id}
              session={browserSession}
              hidden={!browserShown}
              onClose={handleCloseBrowser}
              onToast={showToast}
            />
          </Suspense>
        )}

        {/* == Lane I == Right-hand Git Changes & review panel */}
        {changesOpen && (
          <Suspense fallback={null}>
            <ChangesPanel
              open={changesOpen}
              session={selectedRemote ? null : activeSession}
              sessionActivity={
                !selectedRemote && activeSession ? (activity[activeSession.id] ?? null) : null
              }
              fontFamily={fontFamily}
              onClose={handleCloseChanges}
              onToast={showToast}
            />
          </Suspense>
        )}
      </div>

      {/* Subtle floating action toast (Lane T: centered at bottom so SpawnInbox/TaskInbox never cover it) */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          // Centred on what a docked right panel leaves free: the browser page covers any HTML.
          style={{ left: "calc(50% - var(--velox-right-dock, 0px) / 2)" }}
          className="velox-toast pointer-events-none fixed bottom-5 -translate-x-1/2 z-[var(--velox-z-popover)] flex items-center gap-3 px-3.5 py-2 rounded-[var(--velox-radius-lg)] bg-[var(--velox-elevated)]/95 border border-[var(--velox-border-strong)] text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink)] shadow-[var(--velox-shadow-toast)] animate-velox-toast-in max-w-[calc(100vw-2rem)]"
        >
          <span>{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              onClick={() => toast.action && runToastAction(toast.action)}
              className="pointer-events-auto shrink-0 h-6 px-2.5 rounded-md bg-[var(--velox-accent)]/18 hover:bg-[var(--velox-accent)]/30 border border-[var(--velox-accent)]/40 text-[11.5px] font-semibold text-[var(--velox-accent-soft)] transition-colors cursor-pointer"
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}

      <Suspense fallback={null}>
        {launcherOpen && (
          <AgentLauncherModal
            open={launcherOpen}
            onClose={closeLauncher}
            presets={presets}
            recentDirs={recentDirs}
            workspaces={workspaces}
            defaultCwd={launcherTarget?.cwd ?? defaultCwd}
            workspaceName={launcherTarget?.workspaceName ?? null}
            initialKind={launcherKind}
            onLaunch={handleLaunch}
          />
        )}

        {/* == Lane K == */}
        <ConnectorsHost />

        {mcpDrawerOpen && (
          <McpDrawer
            open={mcpDrawerOpen}
            onClose={handleCloseMcpDrawer}
            onSleepIdleSessions={sleepIdleSessions}
          />
        )}

        {settingsOpen && (
          <SettingsModal
            open={settingsOpen}
            onClose={handleCloseSettings}
            config={config}
            team={team}
            themePreference={themePreference}
            colorMode={colorMode}
            onSelectTheme={handleSelectTheme}
            onChangeColorMode={handleChangeColorMode}
            onTogglePeerFullControl={handleTogglePeerFullControl}
            onToggleCompletionSound={handleSetCompletionSound}
            onSave={handleSaveConfig}
            // == Lane J ==
            sceneIntensity={sceneIntensity}
            onChangeSceneIntensity={handleChangeSceneIntensity}
            onOpenMcpDrawer={handleToggleMcpDrawer}
            onOpenUsage={handleOpenUsage}
            initialSection={settingsSection}
            sessions={sessions} // == Lane S ==
          />
        )}

        {paletteOpen && (
          <CommandPalette
            open={paletteOpen}
            onClose={handleClosePalette}
            sessions={sessions}
            presets={presets}
            activeSession={selectedRemote ? null : activeSession}
            animatedBackgrounds={animated}
            completionSound={config?.completionSound ?? true}
            themePreference={themePreference}
            colorMode={colorMode}
            onSelectSession={handleSelectLocalSession}
            onQuickLaunch={handleQuickLaunch}
            onOpenLauncher={handleOpenDefaultLauncher}
            onOpenThemes={handleOpenThemes}
            onSelectTheme={handleSelectTheme}
            onToggleColorMode={handleToggleColorMode}
            onToggleSidebar={handleToggleSidebar}
            onToggleMcpDrawer={handleToggleMcpDrawer}
            onOpenSettings={handleOpenSettings}
            onOpenShortcuts={handleOpenShortcuts}
            onOpenUsage={handleOpenUsage}
            onToggleMusic={handleToggleFlowMusic}
            onToggleFocus={toggleFocus}
            onSleepActive={handleSleepActive}
            onSleepIdle={handleSleepIdleSessions}
            onToggleAnimated={handleToggleAnimated}
            onToggleCompletionSound={handleToggleCompletionSound}
            onClearTerminal={handleClearTerminal}
            onFindInTerminal={canFindInTerminal ? handleFindInTerminal : undefined}
            splitShown={splitShown}
            onToggleSplit={selectedRemote ? undefined : toggleSplit}
            graphOpen={graphOpen}
            onToggleGraph={handleToggleGraph}
            hudOn={hudState === "on"}
            onToggleHud={handleToggleHud}
            changesOpen={changesOpen}
            onToggleChanges={handleToggleChanges}
            browserOpen={browserShown}
            onToggleBrowser={activeSessionId ? handleToggleBrowser : undefined}
            onZoomIn={handleZoomIn}
            onZoomOut={handleZoomOut}
            onZoomReset={handleZoomReset}
          />
        )}

        {themesOpen && (
          <ThemePickerModal
            open={themesOpen}
            onClose={handleCloseThemes}
            selected={themePreference}
            colorMode={colorMode}
            animatedBackgrounds={animated}
            onSelectTheme={handleSelectTheme}
            onChangeColorMode={handleChangeColorMode}
            onToggleAnimated={handleToggleAnimated}
            sceneIntensity={sceneIntensity}
            onChangeSceneIntensity={handleChangeSceneIntensity}
          />
        )}

        {usageOpen && (
          <UsageModal
            open={usageOpen}
            onClose={handleCloseUsage}
            config={usageConfig}
            snapshot={usageSnapshot}
            loading={usageLoading}
            error={usageError}
            onRefresh={handleForceRefreshUsage}
            onSave={handleSaveUsage}
          />
        )}

        {shortcutsOpen && (
          <ShortcutsModal open={shortcutsOpen} onClose={handleCloseShortcuts} />
        )}

        {leaderPicker && (
          <LeaderPicker
            leaderId={leaderPicker.leaderId}
            anchor={leaderPicker.anchor}
            sessions={sessions}
            workspaces={workspaces}
            hierarchy={hierarchy}
            onApply={applyVassals}
            onClose={closeLeaderPicker}
          />
        )}

        {closeAllIds && (
          <CloseAllDialog
            summary={summarizeCloseAll(
              sessions.filter((s) => closeAllIds.has(s.id)),
              activity,
            )}
            onCancel={handleCancelCloseAll}
            onConfirm={handleConfirmCloseAll}
          />
        )}

        {/* == Lane I == */}
        {closingWorktreeSession && (
          <CloseWorktreeDialog
            session={closingWorktreeSession}
            onCancel={handleCancelCloseWorktree}
            onConfirm={handleConfirmCloseWorktree}
          />
        )}
      </Suspense>

      {pendingIncoming.length > 0 && (
        <Suspense fallback={null}>
          <TaskInbox pendingIncoming={pendingIncoming} onRespond={respond} />
        </Suspense>
      )}

      <UpdateNoticeCard cornerBusy={cornerBusy} onRestart={handleRestartForUpdate} />

      <DailyStatsHost />
      {/* == Lane V2 == */}
      <OnboardingHost
        loading={loading}
        sessionCount={sessions.length}
        presets={presets}
        themePreference={themePreference}
        colorMode={colorMode}
        animatedBackgrounds={animated}
        onSelectTheme={handleSelectTheme}
        onChangeColorMode={handleChangeColorMode}
        onToggleAnimated={handleToggleAnimated}
        onLaunchPreset={handleQuickLaunch}
      />
      <AgentInstallHost
        presets={presets}
        onPresets={setPresets}
        onSessionStarted={handleInstallTabStarted}
        onLaunchPreset={handleQuickLaunch}
      />
      {/* == Lane I == */}
      {pendingSpawnRequests.length > 0 && (
        <Suspense fallback={null}>
          <SpawnInbox
            pendingRequests={pendingSpawnRequests}
            offsetForTasks={pendingIncoming.length > 0}
            onRespond={respondSpawnRequest}
            onRespondBatch={respondSpawnRequestsBatch}
          />
        </Suspense>
      )}
    </div>
  );
}
