import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Copy,
  Cpu,
  Folder,
  Keyboard,
  Minus,
  Moon,
  Network,
  Palette,
  PanelLeft,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  Square,
  Sun,
  Users,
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
import { FlowMusicButton } from "./FlowMusic";
import { UsageMeters } from "./UsageMeters";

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

const RamPill = memo(function RamPill({
  onToggleMcpDrawer,
}: {
  onToggleMcpDrawer: () => void;
}) {
  const t = useT();
  const telemetry = useSystemTelemetrySnapshot();
  const totalMb = telemetry?.totalMemoryMb ?? 0;
  const ramTooltip = telemetry
    ? t("titlebar.ram.tooltip", {
        total: formatMb(telemetry.totalMemoryMb),
        app: formatMb(telemetry.appMemoryMb),
        agents: formatMb(telemetry.sessionsMemoryMb),
        mcp: formatMb(telemetry.mcpMemoryMb),
      })
    : t("titlebar.ram.empty");

  return (
    <button
      type="button"
      onClick={onToggleMcpDrawer}
      title={ramTooltip}
      style={{ boxShadow: "var(--velox-pill-shadow)" }}
      className="h-6 px-2 flex items-center gap-1.5 rounded-md bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-pill-border)] text-[11.5px] font-mono tabular-nums text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] transition-colors cursor-pointer"
    >
      <Cpu className="w-3 h-3 text-[var(--velox-ink-muted)]" />
      <span>{formatMb(totalMb)}</span>
    </button>
  );
});

const McpPill = memo(function McpPill({
  mcpDrawerOpen,
  onToggleMcpDrawer,
}: {
  mcpDrawerOpen: boolean;
  onToggleMcpDrawer: () => void;
}) {
  const t = useT();
  const mcp = useMcpSnapshot();
  const activeMcps = mcp?.activeBackends ?? 0;
  const totalMcps = mcp?.totalBackends ?? 0;

  return (
    <button
      type="button"
      onClick={onToggleMcpDrawer}
      title={t("titlebar.mcp.tooltip")}
      aria-label={t("titlebar.mcp.aria")}
      style={{ boxShadow: mcpDrawerOpen ? undefined : "var(--velox-pill-shadow)" }}
      className={`h-6 px-2 flex items-center gap-1.5 rounded-md border text-[11.5px] font-mono tabular-nums transition-all duration-150 cursor-pointer ${
        mcpDrawerOpen
          ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/40 text-[var(--velox-ink)]"
          : "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
      }`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full transition-colors ${
          activeMcps > 0
            ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.65)]"
            : "bg-[var(--velox-ink-faint)]"
        }`}
      />
      <span>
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
  const teamBtnRef = useRef<HTMLButtonElement | null>(null);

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

  return (
    <header className="velox-titlebar h-10 shrink-0 bg-[var(--velox-surface)] border-b border-[var(--velox-border)] select-none flex items-center justify-between pl-2.5 pr-0 velox-chrome-transition">
      {/* Left navigation & quick-launch controls */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? t("titlebar.sidebar.hide") : t("titlebar.sidebar.show")}
          aria-label={t("titlebar.sidebar.aria")}
          className={`relative h-7 w-7 flex items-center justify-center rounded-md transition-all duration-150 active:scale-95 cursor-pointer ${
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
                  ? "bg-rose-500 animate-pulse"
                  : completedCount > 0
                    ? "bg-[#22C55E] shadow-[0_0_6px_#22C55E]"
                    : "bg-[var(--velox-accent)]"
              }`}
            />
          )}
        </button>

        <div className="flex items-center gap-1.5 pl-0.5 pr-1">
          <VeloxLogo className="w-[18px] h-[18px]" />
          <span className="text-[13px] font-medium tracking-[-0.01em] text-[var(--velox-ink)]">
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
            className="velox-accent-btn h-6 px-2 flex items-center gap-1 rounded-md text-[12px] font-medium text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/14 hover:bg-[var(--velox-accent)]/24 active:scale-[0.97] border border-[var(--velox-accent)]/28 transition-all duration-150 cursor-pointer"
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
          className="hidden lg:inline-flex h-6 px-2 items-center gap-1.5 rounded-md bg-[var(--velox-pill-bg)] hover:bg-[var(--velox-hover)] border border-[var(--velox-pill-border)] text-[11.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink-secondary)] transition-colors cursor-pointer"
        >
          <Search className="w-3 h-3" />
          <span>{t("titlebar.search")}</span>
          <span className="text-[10px] font-mono text-[var(--velox-ink-faint)] pl-1">Ctrl K</span>
        </button>
      </div>

      {/* Center draggable region with active session breadcrumb */}
      <div
        data-tauri-drag-region
        onDoubleClick={handleToggleMaximize}
        className="flex-1 h-full flex items-center justify-center gap-2 px-4 min-w-0 cursor-default"
      >
        {activeSession ? (
          <div
            data-tauri-drag-region
            className="flex items-center gap-2 min-w-0 max-w-xl"
          >
            <AgentIcon
              kind={activeSession.activeAgent ?? activeSession.agentKind}
              className="w-3.5 h-3.5 shrink-0 pointer-events-none"
              active={activeSession.status !== "sleeping"}
            />
            <span
              data-tauri-drag-region
              className="text-[12.5px] font-medium text-[var(--velox-ink)] truncate"
            >
              {activeSession.title}
            </span>
            {activeSession.profile && (
              <span
                className="text-[10.5px] px-1.5 py-0.2 rounded font-medium shrink-0 pointer-events-none"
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
                className="min-w-0 shrink-[3] text-[12px] text-[var(--velox-ink-muted)] truncate hidden md:inline"
              >
                · {activeTaskTitle}
              </span>
            )}
            <button
              type="button"
              onClick={() => onCopyPath?.(activeSession.cwd)}
              title={t("titlebar.copyPath", { path: activeSession.cwd })}
              aria-label={t("titlebar.copyPath", { path: activeSession.cwd })}
              className="shrink-0 text-[11.5px] font-mono text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink-secondary)] truncate hidden md:inline-flex items-center px-1.5 py-0.5 rounded hover:bg-[var(--velox-tint)] transition-colors cursor-pointer"
            >
              {/* The folder name only repeats the title for most sessions: show an icon then. */}
              {cwdRepeatsTitle ? <Folder className="w-3 h-3" /> : cwdBasename}
            </button>
          </div>
        ) : (
          <span
            data-tauri-drag-region
            className="text-[12px] text-[var(--velox-ink-muted)] pointer-events-none"
          >
            {t("titlebar.ready")}
          </span>
        )}
      </div>

      {/* Right telemetry pills & native Windows window controls */}
      <div className="flex items-center h-full">
        <div className="flex items-center gap-1.5 pr-2">
          {fullControlLabel && (
            <button
              type="button"
              onClick={onOpenSettings}
              title={t("titlebar.fullControl.tooltip", { label: fullControlLabel })}
              aria-label={fullControlLabel}
              className="h-6 px-2 flex items-center gap-1.5 rounded-md bg-amber-500/18 hover:bg-amber-500/28 border border-amber-500/40 text-[11.5px] font-medium text-[var(--velox-warning-text-strong)] transition-colors cursor-pointer shrink-0"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
              <ShieldAlert className="w-3 h-3 text-[var(--velox-warning-text)] shrink-0" />
              <span className="max-w-[220px] truncate">{fullControlLabel}</span>
            </button>
          )}

          <FlowMusicButton />

          {usageConfig?.enabled && onOpenUsage && (
            <UsageMeters
              snapshot={usageSnapshot}
              config={usageConfig}
              onOpen={onOpenUsage}
            />
          )}

          <RamPill onToggleMcpDrawer={onToggleMcpDrawer} />

          <McpPill
            mcpDrawerOpen={mcpDrawerOpen}
            onToggleMcpDrawer={onToggleMcpDrawer}
          />

          {onToggleGraph && (
            <button
              type="button"
              onClick={onToggleGraph}
              title={t("titlebar.graph.tooltip")}
              aria-label={t("titlebar.graph.aria")}
              aria-pressed={graphOpen}
              style={{ boxShadow: graphOpen ? undefined : "var(--velox-pill-shadow)" }}
              className={`h-6 w-6 flex items-center justify-center rounded-md border transition-all duration-150 cursor-pointer ${
                graphOpen
                  ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/45 text-[var(--velox-accent-soft)]"
                  : "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              <Network className="w-3.5 h-3.5" />
            </button>
          )}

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
                className={`h-6 px-2 flex items-center gap-1.5 rounded-md border text-[11.5px] font-mono tabular-nums transition-colors cursor-pointer ${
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
                  <span className="text-[var(--velox-ink-muted)]">
                    {t("titlebar.team.watching", { count: team.watchers.length })}
                  </span>
                )}
                {pendingIncomingCount > 0 && (
                  <span className="px-1.5 py-0 rounded-full bg-amber-500/20 border border-amber-500/35 text-[var(--velox-warning-text)] text-[10.5px] leading-[15px]">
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

          <button
            type="button"
            onClick={onOpenThemes}
            title={t("titlebar.themes.tooltip")}
            aria-label={t("titlebar.themes.aria")}
            className="h-6 w-6 flex items-center justify-center rounded-md text-[var(--velox-accent-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            <Palette className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onToggleColorMode}
            title={
              colorMode === "dark" ? t("titlebar.toLight.tooltip") : t("titlebar.toDark.tooltip")
            }
            aria-label={colorMode === "dark" ? t("titlebar.toLight.aria") : t("titlebar.toDark.aria")}
            aria-pressed={colorMode === "light"}
            className="h-6 w-6 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-accent-soft)] hover:bg-[var(--velox-hover)] active:scale-95 transition-all cursor-pointer"
          >
            {colorMode === "dark" ? (
              <Sun className="w-3.5 h-3.5" />
            ) : (
              <Moon className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onOpenShortcuts}
            title={t("titlebar.shortcuts.tooltip")}
            aria-label={t("titlebar.shortcuts.aria")}
            className="h-6 w-6 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            <Keyboard className="w-3.5 h-3.5" />
          </button>

          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              title={t("titlebar.settings.tooltip")}
              aria-label={t("titlebar.settings.aria")}
              className="h-6 w-6 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Native Windows caption buttons */}
        <div className="flex items-center h-full border-l border-[var(--velox-border-subtle)]">
          <button
            type="button"
            onClick={handleMinimize}
            aria-label={t("titlebar.window.minimize")}
            className="h-full w-11 flex items-center justify-center text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-tint)] hover:text-[var(--velox-ink)] transition-colors"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleToggleMaximize}
            aria-label={maximized ? t("titlebar.window.restore") : t("titlebar.window.maximize")}
            className="h-full w-11 flex items-center justify-center text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-tint)] hover:text-[var(--velox-ink)] transition-colors"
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
            className="h-full w-11 flex items-center justify-center text-[var(--velox-ink-secondary)] hover:bg-[#E11D48] hover:text-white transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
});
