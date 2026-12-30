import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AppWindow,
  Copy,
  FileDiff,
  Gauge,
  Headphones,
  Keyboard,
  Minus,
  Moon,
  MoreHorizontal,
  Network,
  Palette,
  PanelLeft,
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
import { useSystemTelemetrySnapshot } from "../hooks/useSystemTelemetry";
import { useT } from "../i18n";
import type { ColorMode } from "../themes/types";
import type {
  AgentKind,
  TaskTicket,
  TeamSnapshot,
  UsageConfig,
  UsageSnapshot,
} from "../types/ipc";
import { VeloxLogo } from "./icons/AgentIcons";
import { FlowActiveChip, FlowPanel, SpotifyTitleBarButton, type MusicTab } from "./FlowMusic";
import { UpdateButton } from "./UpdateButton";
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
  blockedCount?: number;
  workingCount?: number;
  completedCount?: number;
  graphOpen?: boolean;
  onToggleGraph?: () => void;
  hudOn?: boolean;
  onToggleHud?: () => void;
  changesOpen?: boolean;
  onToggleChanges?: () => void;
  // == Browser pane ==
  browserOpen?: boolean;
  onToggleBrowser?: () => void;
  onOpenMobileSettings?: () => void;
  onOpenSettings?: () => void;
  team?: TeamSnapshot | null;
  tasks?: TaskTicket[];
  pendingIncomingCount?: number;
  usageConfig?: UsageConfig | null;
  usageSnapshot?: UsageSnapshot | null;
  /** Agents that have a session; the usage of the others is left out while it is at zero. */
  usedAgents: readonly AgentKind[];
  onOpenUsage?: () => void;
  /** Another notice has the corner of the update card, so the update shows here. */
  updateCornerBusy: boolean;
  onRestartForUpdate: () => void;
}

function formatMb(mb: number): string {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(mb)} MB`;
}

/** Total RAM, with its breakdown on hover. Not a control: the window can be dragged by it. */
const RamLabel = memo(function RamLabel() {
  const t = useT();
  const telemetry = useSystemTelemetrySnapshot();
  const tooltip = telemetry
    ? t("titlebar.ram.tooltip", {
        total: formatMb(telemetry.totalMemoryMb),
        app: formatMb(telemetry.appMemoryMb),
        agents: formatMb(telemetry.sessionsMemoryMb),
        mcp: formatMb(telemetry.mcpMemoryMb),
      })
    : t("titlebar.ram.empty");

  return (
    <span
      data-tauri-drag-region
      title={tooltip}
      className="h-7 px-2.5 flex items-center text-[length:var(--velox-text-xs)] font-mono tabular-nums text-[var(--velox-ink-secondary)] cursor-default shrink-0"
    >
      {formatMb(telemetry?.totalMemoryMb ?? 0)}
    </span>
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
  blockedCount = 0,
  workingCount = 0,
  completedCount = 0,
  graphOpen = false,
  onToggleGraph,
  hudOn = false,
  onToggleHud,
  changesOpen = false,
  onToggleChanges,
  browserOpen = false,
  onToggleBrowser,
  onOpenMobileSettings,
  onOpenSettings,
  team = null,
  tasks = [],
  pendingIncomingCount = 0,
  usageConfig = null,
  usageSnapshot = null,
  usedAgents,
  onOpenUsage,
  updateCornerBusy,
  onRestartForUpdate,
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

  const onlinePeers = team?.peers.filter((p) => p.online).length ?? 0;
  // Nobody online and nothing to answer: no room for it. An open list never closes on its own.
  const showTeam =
    !!team?.enabled && (onlinePeers > 0 || pendingIncomingCount > 0 || teamPopoverOpen);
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
    <header
      data-tauri-drag-region
      className="velox-titlebar h-12 shrink-0 select-none whitespace-nowrap flex items-center justify-between pl-2.5 pr-0 velox-chrome-transition"
    >
      {/* Left navigation & quick-launch controls */}
      <div data-tauri-drag-region className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? t("titlebar.sidebar.hide") : t("titlebar.sidebar.show")}
          aria-label={t("titlebar.sidebar.aria")}
          className="velox-round relative h-8 w-8 flex items-center justify-center rounded-full active:scale-90 cursor-pointer"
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

        <div data-tauri-drag-region className="flex items-center gap-1.5 pl-0.5 pr-1">
          <VeloxLogo className="w-[18px] h-[18px] pointer-events-none" />
          <span className="pointer-events-none text-[length:var(--velox-text-md)] font-semibold tracking-[-0.015em] text-[var(--velox-ink)]">
            Velox
          </span>
        </div>

        {/* The sidebar has its own "+ New"; only offer this one while the sidebar is hidden. */}
        {!sidebarOpen && (
          <button
            type="button"
            data-tour="new-session-titlebar"
            onClick={onOpenLauncher}
            title={t("titlebar.new.tooltip")}
            aria-label={t("titlebar.new.aria")}
            className="velox-primary-pill h-8 pl-2.5 pr-3.5 flex items-center gap-1 rounded-full text-[length:var(--velox-text-sm)] font-semibold active:scale-[0.97] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t("titlebar.new")}</span>
          </button>
        )}

        <button
          type="button"
          data-tour="command-palette"
          onClick={onOpenPalette}
          title={t("titlebar.palette.tooltip")}
          aria-label={t("titlebar.palette.aria")}
          className="velox-capsule velox-round h-8 px-3 inline-flex items-center gap-2 rounded-full text-[length:var(--velox-text-sm)] cursor-pointer"
        >
          <Search className="w-3 h-3 shrink-0" />
          <span className="hidden lg:inline">{t("titlebar.search")}</span>
          <span className="hidden lg:inline text-[10px] font-mono text-[var(--velox-ink-faint)] pl-0.5">
            Ctrl K
          </span>
        </button>

        {onToggleChanges && (
          <button
            type="button"
            onClick={onToggleChanges}
            title={t("titlebar.changes.tooltip")}
            aria-label={t("titlebar.changes.aria")}
            aria-pressed={changesOpen}
            className="velox-capsule velox-round h-8 w-8 hidden lg:flex items-center justify-center rounded-full active:scale-90 cursor-pointer"
          >
            <FileDiff className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Free room to grab the window, however full the bar is */}
      <div
        data-tauri-drag-region
        onDoubleClick={handleToggleMaximize}
        className="flex-1 h-full min-w-[96px] cursor-default"
      />

      {/* Right essential pills, Ronda 3 slots, overflow menu & native Windows controls */}
      <div data-tauri-drag-region className="flex items-center h-full min-w-0">
        <UpdateButton cornerBusy={updateCornerBusy} onRestart={onRestartForUpdate} />

        {/* Short of room, the first controls are clipped: never the window's own buttons. */}
        <div
          data-tauri-drag-region
          className="flex items-center justify-end gap-1.5 pr-2 h-full min-w-0 overflow-hidden *:shrink-0"
        >
          {fullControlLabel && (
            <button
              type="button"
              onClick={onOpenSettings}
              title={t("titlebar.fullControl.tooltip", { label: fullControlLabel })}
              aria-label={fullControlLabel}
              className="h-8 px-3 flex items-center gap-1.5 rounded-full bg-[var(--velox-warning-bg)] hover:brightness-110 border border-[var(--velox-warning-border)] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-warning-text-strong)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer shrink-0"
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

          <div className="velox-capsule h-8 px-0.5 flex items-center rounded-full">
          <RamLabel />

          {/* Compact Usage chip (highest-usage account; hover shows all, click customizes) */}
          {usageConfig?.enabled && onOpenUsage && (
            <UsageMeters
              snapshot={usageSnapshot}
              config={usageConfig}
              usedAgents={usedAgents}
              onOpen={onOpenUsage}
            />
          )}

          </div>

          {/* == Ronda 3 integration slots == */}
          <div className="velox-capsule h-8 px-0.5 hidden lg:flex items-center rounded-full">
          {/* == Browser pane == */}
          {onToggleBrowser && (
            <button
              type="button"
              onClick={onToggleBrowser}
              title={t("titlebar.browser.tooltip")}
              aria-label={t("titlebar.browser.aria")}
              aria-pressed={browserOpen}
              className="velox-round h-7 w-7 flex items-center justify-center rounded-full active:scale-90 cursor-pointer"
            >
              <AppWindow className="w-3.5 h-3.5" />
            </button>
          )}
          {onOpenMobileSettings && (
            <button
              type="button"
              onClick={onOpenMobileSettings}
              title={t("titlebar.mobile.tooltip")}
              aria-label={t("titlebar.mobile.aria")}
              className="velox-round h-7 w-7 flex items-center justify-center rounded-full active:scale-90 cursor-pointer"
            >
              <Smartphone className="w-3.5 h-3.5" />
            </button>
          )}

          </div>

          {/* Teammates online and their tasks */}
          {showTeam && team && (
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
                className="velox-capsule velox-round h-8 px-3 flex items-center gap-1.5 rounded-full text-[length:var(--velox-text-xs)] font-mono tabular-nums cursor-pointer"
              >
                <Users className="w-3.5 h-3.5" />
                <span>
                  {onlinePeers}/{team.peers.length}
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
              className="velox-round h-8 px-3 flex items-center gap-1.5 rounded-full text-[length:var(--velox-text-sm)] font-medium active:scale-95 cursor-pointer"
            >
              <Workflow className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden lg:inline">{t("titlebar.auto.label")}</span>
            </button>
          )}

          {/* Always-visible Light / Dark mode toggle (restored top-bar quick switch) */}
          <button
            type="button"
            data-tour="themes"
            onClick={onToggleColorMode}
            title={
              colorMode === "dark" ? t("titlebar.toLight.tooltip") : t("titlebar.toDark.tooltip")
            }
            aria-label={
              colorMode === "dark" ? t("titlebar.toLight.aria") : t("titlebar.toDark.aria")
            }
            aria-pressed={colorMode === "light"}
            className="velox-mode-toggle velox-round relative h-8 w-8 flex items-center justify-center rounded-full active:scale-90 cursor-pointer overflow-hidden"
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
              className="velox-round relative h-8 w-8 flex items-center justify-center rounded-full active:scale-90 cursor-pointer"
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
              className="velox-round relative h-8 w-8 flex items-center justify-center rounded-full active:scale-90 cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <ConnectorsAttentionDot /> {/* Settings → Connectors */}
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
              data-on={graphOpen || undefined}
              className="velox-round h-8 w-8 flex items-center justify-center rounded-full active:scale-90 cursor-pointer"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>

            {moreOpen && (
              <div
                ref={moreMenuRef}
                role="menu"
                aria-label={t("titlebar.more.aria")}
                className="fixed right-3 top-12 z-[var(--velox-z-popover)] w-[268px] py-1.5 rounded-[var(--velox-radius-lg)] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] animate-velox-pop-in"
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

                {team?.enabled && !showTeam && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => runMoreAction(() => setTeamPopoverOpen(true))}
                    className="w-full px-3 py-1.5 text-left text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)] shrink-0" />
                    <span className="flex-1 truncate">{t("titlebar.team.tooltip")}</span>
                  </button>
                )}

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
        <div className="flex items-center h-full shrink-0">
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
