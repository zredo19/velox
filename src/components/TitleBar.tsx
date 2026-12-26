import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AppWindow,
  Copy,
  FileDiff,
  Folder,
  Gauge,
  Headphones,
  Keyboard,
  Minus,
  Moon,
  MoreHorizontal,
  Network,
  Palette,
  PanelLeft,
  Plug,
  Plus,
  ScanEye,
  Search,
  Settings,
  ShieldAlert,
  Smartphone,
  Square,
  Sun,
  Users,
  Workflow,
  X,
} from "lucide-react";
import {
  useMcpSnapshot,
  useSystemTelemetrySnapshot,
} from "../hooks/useSystemTelemetry";
import { useSessionWindowTitle } from "../hooks/useSessionTaskTitle";
import { useT } from "../i18n";
import { cleanAgentTitle, stripCopySuffix } from "../lib/sessionTitles";
import { getFolderBasename } from "../lib/workspaces";
import type { ColorMode } from "../themes/types";
import type {
  SessionRecord,
  TaskTicket,
  TeamSnapshot,
  UsageConfig,
  UsageSnapshot,
} from "../types/ipc";
import { AgentIcon, VeloxLogo } from "./icons/AgentIcons";
import { FlowActiveChip, FlowPanel, SpotifyTitleBarButton, type MusicTab } from "./FlowMusic";
import { UsageMeters } from "./UsageMeters";
import { ConnectorsAttentionDot } from "./connectors/ConnectorsAttentionDot"; // == Lane R ==

const TeamTasksPopover = lazy(() =>
  import("./team/TeamTasksPopover").then((m) => ({
    default: m.TeamTasksPopover,
  })),
);

export interface TitleBarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpenLauncher: () => void;
  onOpenPalette: () => void;
  onOpenThemes: () => void;
  colorMode: ColorMode;
  onToggleColorMode: () => void;
  autoOrchestrate?: boolean;
  onToggleAutoOrchestrate?: () => void;
  onOpenShortcuts: () => void;
  onCopyPath?: (path: string) => void;
  activeSession: SessionRecord | null;
  blockedCount?: number;
  workingCount?: number;
  completedCount?: number;
  mcpDrawerOpen: boolean;
  onToggleMcpDrawer: () => void;
  graphOpen?: boolean;
  onToggleGraph?: () => void;
  hudOn?: boolean;
  onToggleHud?: () => void;
  changesOpen?: boolean;
  onToggleChanges?: () => void;
  // == Browser pane ==
  browserOpen?: boolean;
  onToggleBrowser?: () => void;
  onOpenConnectors?: () => void;
  onOpenMobileSettings?: () => void;
  onOpenSettings?: () => void;
  team?: TeamSnapshot | null;
  tasks?: TaskTicket[];
  pendingIncomingCount?: number;
  usageConfig?: UsageConfig | null;
  usageSnapshot?: UsageSnapshot | null;
  onOpenUsage?: () => void;
}

function formatMb(mb: number): string {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(mb)} MB`;
}

/** Unified lightweight identity chip: total RAM + shared MCP status; opens MCP drawer. */
const RamMcpPill = memo(function RamMcpPill({
  mcpDrawerOpen,
  onToggleMcpDrawer,
}: {
  mcpDrawerOpen: boolean;
  onToggleMcpDrawer: () => void;
}) {
  const t = useT();
  const telemetry = useSystemTelemetrySnapshot();
  const mcp = useMcpSnapshot();
  const totalMb = telemetry?.totalMemoryMb ?? 0;
  const activeMcps = mcp?.activeBackends ?? 0;
  const totalMcps = mcp?.totalBackends ?? 0;

  const tooltip = telemetry
    ? t("titlebar.ramMcp.tooltip", {
        total: formatMb(telemetry.totalMemoryMb),
        app: formatMb(telemetry.appMemoryMb),
        agents: formatMb(telemetry.sessionsMemoryMb),
        mcp: formatMb(telemetry.mcpMemoryMb),
        active: activeMcps,
        backends: totalMcps,
      })
    : t("titlebar.mcp.tooltip");

  return (
    <button
      type="button"
      onClick={onToggleMcpDrawer}
      title={tooltip}
      aria-label={t("titlebar.ramMcp.aria")}
      aria-pressed={mcpDrawerOpen}
      style={{ boxShadow: mcpDrawerOpen ? undefined : "var(--velox-pill-shadow)" }}
      className={`h-6 px-2 flex items-center gap-1.5 rounded-[var(--velox-radius-sm)] border text-[length:var(--velox-text-xs)] font-mono tabular-nums transition-colors duration-[var(--velox-dur-fast)] cursor-pointer shrink-0 ${
        mcpDrawerOpen
          ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/45 text-[var(--velox-ink)]"
          : "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
      }`}
    >
      <span
        aria-hidden="true"
        className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors ${
          activeMcps > 0
            ? "bg-[var(--velox-success)] shadow-[0_0_5px_var(--velox-success)]"
            : "bg-[var(--velox-ink-faint)]"
        }`}
      />
      <span>{formatMb(totalMb)}</span>
      <span className="text-[var(--velox-ink-faint)]" aria-hidden="true">
        ·
      </span>
      <span className="text-[var(--velox-ink-soft)]">
        MCP {activeMcps}/{totalMcps}
      </span>
    </button>
  );
});

export const TitleBar = memo(function TitleBar({
  sidebarOpen,
  onToggleSidebar,
  onOpenLauncher,
  onOpenPalette,
  onOpenThemes,
  colorMode,
  onToggleColorMode,
  autoOrchestrate = false,
  onToggleAutoOrchestrate,
  onOpenShortcuts,
  onCopyPath,
  activeSession,
  blockedCount = 0,
  workingCount = 0,
  completedCount = 0,
  mcpDrawerOpen,
  onToggleMcpDrawer,
  graphOpen = false,
  onToggleGraph,
  hudOn = false,
  onToggleHud,
  changesOpen = false,
  onToggleChanges,
  browserOpen = false,
  onToggleBrowser,
  onOpenConnectors,
  onOpenMobileSettings,
  onOpenSettings,
  team = null,
  tasks = [],
  pendingIncomingCount = 0,
  usageConfig = null,
  usageSnapshot = null,
  onOpenUsage,
}: TitleBarProps) {
  const t = useT();
  const [maximized, setMaximized] = useState(false);
  const [teamPopoverOpen, setTeamPopoverOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [musicPanel, setMusicPanel] = useState<{ open: boolean; tab: MusicTab }>({
    open: false,
    tab: "spotify",
  });
  const teamBtnRef = useRef<HTMLButtonElement | null>(null);
  const spotifyBtnRef = useRef<HTMLButtonElement | null>(null);
  const flowChipRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const musicIgnoreRefs = useMemo(() => [spotifyBtnRef, flowChipRef, moreBtnRef], []);

  const toggleMusicPanel = useCallback((tab: MusicTab) => {
    setMoreOpen(false);
    setMusicPanel((cur) =>
      cur.open && cur.tab === tab ? { ...cur, open: false } : { open: true, tab },
    );
  }, []);

  const closeMusicPanel = useCallback(() => {
    setMusicPanel((cur) => (cur.open ? { ...cur, open: false } : cur));
  }, []);

  const handleCloseTeamPopover = useCallback(() => {
    setTeamPopoverOpen(false);
  }, []);

  const refreshMaximized = useCallback(async () => {
    try {
      const isMax = await getCurrentWindow().isMaximized();
      setMaximized(isMax);
    } catch {
      // Running outside Tauri window context
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let resizeTimer: number | undefined;
    void refreshMaximized();
    try {
      void getCurrentWindow()
        .onResized(() => {
          if (disposed) return;
          window.clearTimeout(resizeTimer);
          resizeTimer = window.setTimeout(() => {
            if (!disposed) void refreshMaximized();
          }, 100);
        })
        .then((fn) => {
          if (disposed) fn();
          else unlisten = fn;
        })
        .catch(() => {
          // Running outside Tauri window context
        });
    } catch {
      // Running outside Tauri window context
    }
    return () => {
      disposed = true;
      window.clearTimeout(resizeTimer);
      unlisten?.();
    };
  }, [refreshMaximized]);

  useEffect(() => {
    if (!moreOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMoreOpen(false);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (moreMenuRef.current?.contains(target) || moreBtnRef.current?.contains(target)) return;
      setMoreOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [moreOpen]);

  const handleMinimize = useCallback(() => {
    try {
      void getCurrentWindow().minimize();
    } catch {
      // Ignore outside Tauri
    }
  }, []);

  const handleToggleMaximize = useCallback(() => {
    try {
      void getCurrentWindow().toggleMaximize();
    } catch {
      // Ignore outside Tauri
    }
  }, []);

  const handleClose = useCallback(() => {
    try {
      void getCurrentWindow().close();
    } catch {
      window.close();
    }
  }, []);

  const cwdBasename = activeSession ? getFolderBasename(activeSession.cwd) : "";
  const cwdRepeatsTitle =
    !!activeSession &&
    cwdBasename.toLowerCase() === stripCopySuffix(activeSession.title).toLowerCase();
  const activeTitle = activeSession?.title;
  const activeCwd = activeSession?.cwd;
  const selectTaskTitle = useCallback(
    (raw: string) => cleanAgentTitle(raw, { sessionTitle: activeTitle, cwd: activeCwd }),
    [activeTitle, activeCwd],
  );
  const activeTaskTitle = useSessionWindowTitle(activeSession?.id, selectTaskTitle);
  const fullControlPeers = team?.fullControlPeers ?? [];
  const fullControlLabel =
    fullControlPeers.length === 1
      ? t("titlebar.fullControl.one", { peer: fullControlPeers[0] })
      : fullControlPeers.length > 1
        ? t("titlebar.fullControl.many", { peers: fullControlPeers.join(", ") })
        : null;

  const runMoreAction = useCallback((fn: () => void) => {
    setMoreOpen(false);
    fn();
  }, []);

  return (
    <header className="velox-titlebar h-10 shrink-0 bg-[var(--velox-surface)] border-b border-[var(--velox-border)] select-none whitespace-nowrap flex items-center justify-between pl-2.5 pr-0 velox-chrome-transition">
      {/* Left navigation & quick-launch controls */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? t("titlebar.sidebar.hide") : t("titlebar.sidebar.show")}
          aria-label={t("titlebar.sidebar.aria")}
          className={`relative h-7 w-7 flex items-center justify-center rounded-[var(--velox-radius-sm)] transition-[color,background-color,transform] duration-[var(--velox-dur-fast)] active:scale-95 cursor-pointer ${
            sidebarOpen
              ? "text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
              : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
          }`}
        >
          <PanelLeft className="w-3.5 h-3.5" />
          {/* Surface background tab alerts when the sidebar is collapsed */}
          {!sidebarOpen && (blockedCount > 0 || completedCount > 0 || workingCount > 0) && (
            <span
              className={`absolute top-1 right-1 w-1.5 h-1.5 rounded-full ${
                blockedCount > 0
                  ? "bg-[var(--velox-danger)] animate-pulse motion-reduce:animate-none"
                  : completedCount > 0
                    ? "bg-[var(--velox-success)] shadow-[0_0_6px_var(--velox-success)]"
                    : "bg-[var(--velox-accent)]"
              }`}
            />
          )}
        </button>

        <div className="flex items-center gap-1.5 pl-0.5 pr-1">
          <VeloxLogo className="w-[18px] h-[18px]" />
          <span className="text-[length:var(--velox-text-md)] font-semibold tracking-[-0.015em] text-[var(--velox-ink)]">
            Velox
          </span>
        </div>

        {/* The sidebar has its own "+ New"; only offer this one while the sidebar is hidden. */}
        {!sidebarOpen && (
          <button
            type="button"
            onClick={onOpenLauncher}
            title={t("titlebar.new.tooltip")}
            aria-label={t("titlebar.new.aria")}
            className="velox-accent-btn h-6 px-2 flex items-center gap-1 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/14 hover:bg-[var(--velox-accent)]/24 active:scale-[0.97] border border-[var(--velox-accent)]/28 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t("titlebar.new")}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenPalette}
          title={t("titlebar.palette.tooltip")}
          aria-label={t("titlebar.palette.aria")}
          style={{ boxShadow: "var(--velox-pill-shadow)" }}
          className="h-6 px-2 inline-flex items-center gap-1.5 rounded-[var(--velox-radius-sm)] bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-pill-border)] text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink-secondary)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
        >
          <Search className="w-3 h-3 shrink-0" />
          <span className="hidden md:inline">{t("titlebar.search")}</span>
          <span className="hidden lg:inline text-[10px] font-mono text-[var(--velox-ink-faint)] pl-0.5">
            Ctrl K
          </span>
        </button>
      </div>

      {/* Center draggable region with protected active session breadcrumb */}
      <div
        data-tauri-drag-region
        onDoubleClick={handleToggleMaximize}
        className="flex-1 h-full flex items-center justify-center gap-2 px-3 min-w-0 overflow-hidden cursor-default"
      >
        {activeSession ? (
          <div
            data-tauri-drag-region
            className="velox-titlebar-crumb flex items-center gap-2 min-w-0 max-w-xl h-7 px-2.5 rounded-full border border-[var(--velox-border-subtle)] bg-[var(--velox-pill-bg)]/70"
          >
            <AgentIcon
              kind={activeSession.activeAgent ?? activeSession.agentKind}
              className="w-3.5 h-3.5 shrink-0 pointer-events-none"
              active={activeSession.status !== "sleeping"}
            />
            <span
              data-tauri-drag-region
              title={activeSession.title}
              className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)] truncate min-w-0 max-w-[220px]"
            >
              {activeSession.title}
            </span>
            {activeSession.profile && (
              <span
                className="hidden lg:inline text-[length:var(--velox-text-xs)] px-1.5 py-0.2 rounded-[var(--velox-radius-sm)] font-medium shrink-0 pointer-events-none"
                style={{
                  backgroundColor:
                    activeSession.profile === "trabajo"
                      ? "var(--velox-profile-work-bg)"
                      : "var(--velox-profile-other-bg)",
                  color:
                    activeSession.profile === "trabajo"
                      ? "var(--velox-profile-work)"
                      : "var(--velox-profile-other)",
                }}
              >
                {activeSession.profile}
              </span>
            )}
            {activeTaskTitle && (
              <span
                data-tauri-drag-region
                title={activeTaskTitle}
                className="min-w-0 shrink text-[length:var(--velox-text-sm)] text-[var(--velox-ink-muted)] truncate hidden xl:inline"
              >
                · {activeTaskTitle}
              </span>
            )}
            <button
              type="button"
              onClick={() => onCopyPath?.(activeSession.cwd)}
              title={t("titlebar.copyPath", { path: activeSession.cwd })}
              aria-label={t("titlebar.copyPath", { path: activeSession.cwd })}
              className="shrink-0 text-[length:var(--velox-text-xs)] font-mono text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink-secondary)] truncate hidden lg:inline-flex items-center px-1.5 py-0.5 rounded-[var(--velox-radius-sm)] hover:bg-[var(--velox-tint)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              {cwdRepeatsTitle ? <Folder className="w-3 h-3" /> : cwdBasename}
            </button>
          </div>
        ) : (
          <span
            data-tauri-drag-region
            className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-muted)] pointer-events-none"
          >
            {t("titlebar.ready")}
          </span>
        )}
      </div>

      {/* Right essential pills, Ronda 3 slots, overflow menu & native Windows controls */}
      <div className="flex items-center h-full shrink-0">
        <div className="flex items-center gap-1.5 pr-2">
          {fullControlLabel && (
            <button
              type="button"
              onClick={onOpenSettings}
              title={t("titlebar.fullControl.tooltip", { label: fullControlLabel })}
              aria-label={fullControlLabel}
              className="h-6 px-2 flex items-center gap-1.5 rounded-[var(--velox-radius-sm)] bg-[var(--velox-warning-bg)] hover:brightness-110 border border-[var(--velox-warning-border)] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-warning-text-strong)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer shrink-0"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--velox-warning)] animate-pulse motion-reduce:animate-none shrink-0" />
              <ShieldAlert className="w-3 h-3 text-[var(--velox-warning-text)] shrink-0" />
              <span className="max-w-[180px] truncate">{fullControlLabel}</span>
            </button>
          )}

          {/* Flow active chip surfaces only while Flow focus/lofi is running */}
          <FlowActiveChip
            buttonRef={flowChipRef}
            open={musicPanel.open && musicPanel.tab === "flow"}
            onClick={() => toggleMusicPanel("flow")}
          />

          {/* Always-visible Spotify trigger (compact icon when idle, live Now Playing pill when playing) */}
          <SpotifyTitleBarButton
            buttonRef={spotifyBtnRef}
            open={musicPanel.open && musicPanel.tab === "spotify"}
            onClick={() => toggleMusicPanel("spotify")}
          />

          {/* Unified RAM + MCP identity pill (always visible, opens MCP drawer) */}
          <RamMcpPill
            mcpDrawerOpen={mcpDrawerOpen}
            onToggleMcpDrawer={onToggleMcpDrawer}
          />

          {/* Compact Usage chip (highest-usage account; hover shows all, click customizes) */}
          {usageConfig?.enabled && onOpenUsage && (
            <UsageMeters
              snapshot={usageSnapshot}
              config={usageConfig}
              onOpen={onOpenUsage}
            />
          )}

          {/* == Ronda 3 integration slots == */}
          {onToggleChanges && (
            <button
              type="button"
              onClick={onToggleChanges}
              title={t("titlebar.changes.tooltip")}
              aria-label={t("titlebar.changes.aria")}
              aria-pressed={changesOpen}
              className={`h-6 w-6 hidden lg:flex items-center justify-center rounded-[var(--velox-radius-sm)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                changesOpen
                  ? "bg-[var(--velox-active)] text-[var(--velox-accent-soft)]"
                  : "text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              <FileDiff className="w-3.5 h-3.5" />
            </button>
          )}
          {/* == Browser pane == */}
          {onToggleBrowser && (
            <button
              type="button"
              onClick={onToggleBrowser}
              title={t("titlebar.browser.tooltip")}
              aria-label={t("titlebar.browser.aria")}
              aria-pressed={browserOpen}
              className={`h-6 w-6 hidden lg:flex items-center justify-center rounded-[var(--velox-radius-sm)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                browserOpen
                  ? "bg-[var(--velox-active)] text-[var(--velox-accent-soft)]"
                  : "text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              <AppWindow className="w-3.5 h-3.5" />
            </button>
          )}
          {onOpenConnectors && (
            <button
              type="button"
              onClick={onOpenConnectors}
              title={t("titlebar.connectors.tooltip")}
              aria-label={t("titlebar.connectors.aria")}
              className="relative h-6 w-6 hidden lg:flex items-center justify-center rounded-[var(--velox-radius-sm)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              <Plug className="w-3.5 h-3.5" />
              <ConnectorsAttentionDot /> {/* == Lane R == */}
            </button>
          )}
          {onOpenMobileSettings && (
            <button
              type="button"
              onClick={onOpenMobileSettings}
              title={t("titlebar.mobile.tooltip")}
              aria-label={t("titlebar.mobile.aria")}
              className="h-6 w-6 hidden lg:flex items-center justify-center rounded-[var(--velox-radius-sm)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              <Smartphone className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Team status indicator (shown when Velox Online team mode is enabled) */}
          {team?.enabled && (
            <>
              <button
                ref={teamBtnRef}
                type="button"
                onClick={() => setTeamPopoverOpen((v) => !v)}
                title={
                  team.watchers.length > 0
                    ? t("titlebar.team.tooltipWatching", {
                        count: team.watchers.length,
                        names: team.watchers.join(", "),
                      })
                    : t("titlebar.team.tooltip")
                }
                aria-label={t("titlebar.team.aria")}
                aria-expanded={teamPopoverOpen}
                style={{ boxShadow: teamPopoverOpen ? undefined : "var(--velox-pill-shadow)" }}
                className={`h-6 px-2 flex items-center gap-1.5 rounded-[var(--velox-radius-sm)] border text-[length:var(--velox-text-xs)] font-mono tabular-nums transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                  teamPopoverOpen
                    ? "bg-[var(--velox-active)] border-[var(--velox-border-strong)] text-[var(--velox-ink)]"
                    : "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
                }`}
              >
                <Users className="w-3 h-3 text-[var(--velox-ink-muted)]" />
                <span>
                  {team.peers.filter((p) => p.online).length}/{team.peers.length}
                </span>
                {team.watchers.length > 0 && (
                  <span className="hidden 2xl:inline text-[var(--velox-ink-muted)]">
                    {t("titlebar.team.watching", { count: team.watchers.length })}
                  </span>
                )}
                {pendingIncomingCount > 0 && (
                  <span className="px-1.5 py-0 rounded-full bg-[var(--velox-warning-bg)] border border-[var(--velox-warning-border)] text-[var(--velox-warning-text)] text-[10px] leading-[15px]">
                    {pendingIncomingCount}
                  </span>
                )}
              </button>

              {teamPopoverOpen && (
                <Suspense fallback={null}>
                  <TeamTasksPopover
                    open={teamPopoverOpen}
                    onClose={handleCloseTeamPopover}
                    team={team}
                    tasks={tasks}
                    anchorRef={teamBtnRef}
                  />
                </Suspense>
              )}
            </>
          )}

          {onToggleAutoOrchestrate && (
            <button
              type="button"
              onClick={onToggleAutoOrchestrate}
              title={autoOrchestrate ? t("titlebar.auto.on") : t("titlebar.auto.off")}
              aria-label={t("titlebar.auto.aria")}
              aria-pressed={autoOrchestrate}
              className={`h-6 px-1.5 flex items-center gap-1 rounded-[var(--velox-radius-sm)] border text-[length:var(--velox-text-xs)] font-medium active:scale-95 transition-[color,background-color,border-color,transform] duration-[var(--velox-dur-fast)] cursor-pointer ${
                autoOrchestrate
                  ? "text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/14 border-[var(--velox-accent)]/45"
                  : "text-[var(--velox-ink-soft)] border-transparent hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              <Workflow className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Auto</span>
            </button>
          )}

          {/* Always-visible Light / Dark mode toggle (restored top-bar quick switch) */}
          <button
            type="button"
            onClick={onToggleColorMode}
            title={
              colorMode === "dark" ? t("titlebar.toLight.tooltip") : t("titlebar.toDark.tooltip")
            }
            aria-label={
              colorMode === "dark" ? t("titlebar.toLight.aria") : t("titlebar.toDark.aria")
            }
            aria-pressed={colorMode === "light"}
            className="velox-mode-toggle relative h-6 w-6 flex items-center justify-center rounded-[7px] border border-[var(--velox-border-subtle)] bg-[var(--velox-tint-subtle)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-accent-soft)] hover:border-[var(--velox-accent)]/40 hover:bg-[var(--velox-hover)] active:scale-90 transition-[color,background-color,border-color,transform] duration-[var(--velox-dur-fast)] cursor-pointer overflow-hidden"
          >
            <Sun
              aria-hidden="true"
              className={`w-3.5 h-3.5 absolute transition-[transform,opacity] duration-200 ease-[var(--velox-ease-spring)] motion-reduce:transition-none ${
                colorMode === "dark"
                  ? "opacity-100 rotate-0 scale-100"
                  : "opacity-0 -rotate-90 scale-50 pointer-events-none"
              }`}
            />
            <Moon
              aria-hidden="true"
              className={`w-3.5 h-3.5 absolute transition-[transform,opacity] duration-200 ease-[var(--velox-ease-spring)] motion-reduce:transition-none ${
                colorMode === "light"
                  ? "opacity-100 rotate-0 scale-100"
                  : "opacity-0 rotate-90 scale-50 pointer-events-none"
              }`}
            />
          </button>

          {onToggleHud && (
            <button
              type="button"
              onClick={onToggleHud}
              title={hudOn ? t("titlebar.hud.off.tooltip") : t("titlebar.hud.on.tooltip")}
              aria-label={t("titlebar.hud.aria")}
              aria-pressed={hudOn}
              className={`relative h-6 w-6 flex items-center justify-center rounded-[var(--velox-radius-sm)] hover:text-[var(--velox-accent-soft)] hover:bg-[var(--velox-hover)] active:scale-90 transition-[color,background-color,transform] duration-[var(--velox-dur-fast)] cursor-pointer ${
                hudOn ? "text-[var(--velox-accent-soft)] bg-[var(--velox-hover)]" : "text-[var(--velox-ink-soft)]"
              }`}
            >
              <ScanEye aria-hidden="true" className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Primary Settings button */}
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              title={t("titlebar.settings.tooltip")}
              aria-label={t("titlebar.settings.aria")}
              className="h-6 w-6 flex items-center justify-center rounded-[var(--velox-radius-sm)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] active:scale-90 transition-[color,background-color,transform] duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Overflow "More" menu holding secondary tools & appearance shortcuts */}
          <div className="relative flex items-center">
            <button
              ref={moreBtnRef}
              type="button"
              onClick={() => {
                closeMusicPanel();
                setMoreOpen((v) => !v);
              }}
              title={t("titlebar.more.tooltip")}
              aria-label={t("titlebar.more.aria")}
              aria-expanded={moreOpen}
              aria-haspopup="menu"
              className={`h-6 w-6 flex items-center justify-center rounded-[var(--velox-radius-sm)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                moreOpen || graphOpen
                  ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                  : "text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>

            {moreOpen && (
              <div
                ref={moreMenuRef}
                role="menu"
                aria-label={t("titlebar.more.aria")}
                className="fixed right-3 top-11 z-[var(--velox-z-popover)] w-[268px] py-1.5 rounded-[var(--velox-radius-lg)] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] animate-velox-pop-in"
              >
                <div className="px-3 pt-1 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                  {t("titlebar.more.section.views")}
                </div>

                {onToggleGraph && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onToggleGraph)}
                    className={`w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                      graphOpen
                        ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                        : "text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
                    }`}
                  >
                    <Network className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] shrink-0" />
                    <span className="flex-1 truncate">{t("titlebar.more.graph")}</span>
                    <span className="velox-kbd shrink-0">Ctrl+Shift+G</span>
                  </button>
                )}

                {/* == Lane T: title-bar icons that collapse below 1024px live here instead == */}
                {onToggleChanges && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onToggleChanges)}
                    className="lg:hidden w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                  >
                    <FileDiff className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                    <span className="flex-1 truncate">{t("titlebar.changes.aria")}</span>
                    <span className="velox-kbd shrink-0">Ctrl+Shift+D</span>
                  </button>
                )}
                {/* == Browser pane == */}
                {onToggleBrowser && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onToggleBrowser)}
                    className="lg:hidden w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                  >
                    <AppWindow className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                    <span className="flex-1 truncate">{t("titlebar.browser.aria")}</span>
                    <span className="velox-kbd shrink-0">Ctrl+Shift+O</span>
                  </button>
                )}
                {onOpenConnectors && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onOpenConnectors)}
                    className="lg:hidden w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                  >
                    <Plug className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                    <span className="flex-1 truncate">{t("titlebar.connectors.aria")}</span>
                    <span className="velox-kbd shrink-0">Ctrl+Shift+K</span>
                  </button>
                )}
                {onOpenMobileSettings && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onOpenMobileSettings)}
                    className="lg:hidden w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                  >
                    <Smartphone className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                    <span className="flex-1 truncate">{t("titlebar.mobile.tooltip")}</span>
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => runMoreAction(() => setMusicPanel({ open: true, tab: "flow" }))}
                  className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                >
                  <Headphones className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                  <span className="flex-1 truncate">{t("titlebar.more.flow")}</span>
                  <span className="velox-kbd shrink-0">Ctrl+Shift+F</span>
                </button>

                {onOpenUsage && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(onOpenUsage)}
                    className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                  >
                    <Gauge className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                    <span className="flex-1 truncate">{t("titlebar.more.usage")}</span>
                  </button>
                )}

                <div className="my-1.5 border-t border-[var(--velox-border-subtle)]" />

                <div className="px-3 pt-0.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                  {t("titlebar.more.section.appearance")}
                </div>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => runMoreAction(onOpenThemes)}
                  className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                >
                  <Palette className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] shrink-0" />
                  <span className="flex-1 truncate">{t("titlebar.more.themes")}</span>
                  <span className="velox-kbd shrink-0">Ctrl+Shift+T</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => runMoreAction(onToggleColorMode)}
                  className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                >
                  {colorMode === "dark" ? (
                    <Sun className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                  ) : (
                    <Moon className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                  )}
                  <span className="flex-1 truncate">
                    {colorMode === "dark" ? t("titlebar.more.toLight") : t("titlebar.more.toDark")}
                  </span>
                  <span className="velox-kbd shrink-0">Ctrl+Shift+L</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => runMoreAction(onOpenShortcuts)}
                  className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                >
                  <Keyboard className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                  <span className="flex-1 truncate">{t("titlebar.shortcuts.aria")}</span>
                  <span className="velox-kbd shrink-0">Ctrl+/</span>
                </button>
              </div>
            )}

            {musicPanel.open && (
              <FlowPanel
                onClose={closeMusicPanel}
                anchorRef={
                  musicPanel.tab === "spotify"
                    ? spotifyBtnRef
                    : flowChipRef.current
                      ? flowChipRef
                      : moreBtnRef
                }
                ignoreRefs={musicIgnoreRefs}
                initialTab={musicPanel.tab}
                onTabChange={(nextTab) =>
                  setMusicPanel((cur) => (cur.open ? { ...cur, tab: nextTab } : cur))
                }
              />
            )}
          </div>
        </div>

        {/* Native Windows caption buttons */}
        <div className="flex items-center h-full shrink-0 border-l border-[var(--velox-border-subtle)]">
          <button
            type="button"
            onClick={handleMinimize}
            aria-label={t("titlebar.window.minimize")}
            className="h-full w-11 flex items-center justify-center text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-tint)] hover:text-[var(--velox-ink)] transition-colors duration-[var(--velox-dur-fast)]"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleToggleMaximize}
            aria-label={maximized ? t("titlebar.window.restore") : t("titlebar.window.maximize")}
            className="h-full w-11 flex items-center justify-center text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-tint)] hover:text-[var(--velox-ink)] transition-colors duration-[var(--velox-dur-fast)]"
          >
            {maximized ? (
              <Copy className="w-3 h-3" />
            ) : (
              <Square className="w-3 h-3" />
            )}
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t("titlebar.window.close")}
            className="h-full w-11 flex items-center justify-center text-[var(--velox-ink-secondary)] hover:bg-[#E11D48] hover:text-white transition-colors duration-[var(--velox-dur-fast)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
});
