import type {
  GhFailedCheckLog,
  GhIssueDetail,
  GhIssueList,
  GhPrCheck,
  GhPrStatus,
  PrWatchEntry,
} from "../types/github";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { asciiJson } from "./asciiJson.ts";
import { decodePtyFrame, type PtyChunk } from "./ptyFrame.ts";
import type {
  CiRef,
  CiRun,
  OutputChunk,
  SessionProgressEvent,
  TaskProgress,
} from "./sessionProgress.ts";
import { createMockSessionGraph } from "./sessionGraphMock.ts";
// == Lane T == (dev-only `?stress=1` mock data)
import {
  isStressMode,
  stressSessions,
  stressSpawnRequests,
  STRESS_WORKSPACES,
} from "./devStressMock.ts";
// == Lane K ==
import { connectorsTauriApi, createConnectorsMock } from "./connectorsApi.ts";
import type {
  AgentPreset,
  CreateSessionRequest,
  DetectedMcpServer,
  HudMetrics,
  LocalMessageEvent,
  McpGatewaySnapshot,
  PtyOutputEvent,
  SessionGraphSnapshot,
  SessionRecord,
  SessionClosedEvent,
  SessionSpawnFailedEvent,
  SessionUpdatedEvent,
  SystemTelemetry,
  TaskTicket,
  TeamPtyOutputEvent,
  TeamPtyResizeEvent,
  TeamPtySnapshotEvent,
  TeamSessionGoneEvent,
  TeamSnapshot,
  UsageCommandTest,
  UsageConfig,
  UsageSnapshot,
  VeloxConfig,
  // == Lane I ==
  CreateWorktreeSessionRequest,
  GitChangesSnapshot,
  GitCommitResult,
  GitFileDiff,
  GitMergeResult,
  GitPrInfo,
  GitPrResult,
  GitRepoInfo,
  RemoveWorktreeMode,
  RemoveWorktreeResult,
  AccountRelayBlockedEvent,
  SessionRelayedEvent,
  SpawnRequestTicket,
  WorktreeRemovalPreview,
} from "../types/ipc";

export const DEFAULT_USAGE_CONFIG: UsageConfig = {
  enabled: true,
  refreshMinutes: 5,
  display: "max",
  warnPercent: 70,
  criticalPercent: 90,
  showPercent: true,
  hidden: [],
  order: [],
  labels: {},
  sources: [],
};

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/* ---- Multiplexed PTY output dispatcher --------------------------------------------------
 * Instead of attaching one global Tauri `pty-output` listener per open TerminalPane (O(N)
 * fan-out on every chunk), share a single IPC listener and route in O(1) by sessionId.
 *
 * Live output stays a base64 JSON event on purpose: on WebView2, a binary Tauri Channel sends
 * every message of 1 KiB or more through its own fetch round trip, which measured 1.5-10x
 * slower than this event for the 1-32 KiB chunks agents usually emit (see REPORTE-C.md).
 */
type PtyListener = (chunk: PtyChunk) => void;
const ptySubscribers = new Map<string, Set<PtyListener>>();
let sharedPtyUnlisten: UnlistenFn | null = null;
let sharedPtyInitPromise: Promise<void> | null = null;

async function ensureSharedPtyListener(): Promise<void> {
  if (sharedPtyUnlisten) return;
  if (!sharedPtyInitPromise) {
    sharedPtyInitPromise = listen<PtyOutputEvent>("pty-output", (e) => {
      const listeners = ptySubscribers.get(e.payload.sessionId);
      if (!listeners) return;
      const chunk: PtyChunk = {
        generation: e.payload.generation,
        endOffset: e.payload.endOffset,
        data: decodeBase64ToBytes(e.payload.dataB64),
      };
      for (const cb of listeners) cb(chunk);
    })
      .then((unlisten) => {
        if (ptySubscribers.size === 0) {
          unlisten();
        } else {
          sharedPtyUnlisten = unlisten;
        }
      })
      .finally(() => {
        sharedPtyInitPromise = null;
      });
  }
  await sharedPtyInitPromise;
}

function teardownSharedPtyListenerIfEmpty(): void {
  if (ptySubscribers.size === 0 && sharedPtyUnlisten) {
    const fn = sharedPtyUnlisten;
    sharedPtyUnlisten = null;
    fn();
  }
}

/* ---- Dev-only browser preview mock (tree-shaken in production builds) ------------------- */
function createDevMockApi() {
  const now = new Date().toISOString();
  const encoder = new TextEncoder();

  const presets: AgentPreset[] = [
    {
      id: "claude-default",
      kind: "claude",
      label: "Claude Code",
      profile: "personal",
      description: "Anthropic Claude coding agent",
      accentColor: "#D97757",
      command: "claude",
      args: [],
      env: {},
      installed: true,
    },
    {
      id: "agy-default",
      kind: "agy",
      label: "Antigravity",
      profile: "trabajo",
      description: "Google DeepMind agentic CLI",
      accentColor: "#4285F4",
      command: "agy",
      args: [],
      env: {},
      installed: true,
    },
    {
      id: "codex-default",
      kind: "codex",
      label: "Codex",
      profile: null,
      description: "OpenAI Codex terminal agent",
      accentColor: "#19C37D",
      command: "codex",
      args: [],
      env: {},
      installed: true,
    },
    {
      id: "opencode-default",
      kind: "opencode",
      label: "OpenCode",
      profile: null,
      description: "Open-source terminal coding agent",
      accentColor: "#F4F2F0",
      command: "opencode",
      args: [],
      env: {},
      installed: true,
    },
    {
      id: "shell-pwsh",
      kind: "shell",
      label: "PowerShell",
      profile: null,
      description: "Native Windows PowerShell",
      accentColor: "#94A3B8",
      command: "pwsh",
      args: [],
      env: {},
      installed: true,
    },
  ];

  let config: VeloxConfig = {
    scrollbackBytes: 2 * 1024 * 1024,
    autoHibernateMinutes: 20,
    lazyRestoreOnStartup: true,
    mcpGatewayEnabled: true,
    mcpGatewayPort: 43111,
    mcpBackendsPath: "C:\\Users\\dev\\.velox\\backends.json",
    defaultCwd: "C:\\Users\\dev\\Projects\\velox",
    fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
    fontSize: 13,
    animatedBackgrounds: true,
    completionSound: true,
    completionSoundId: "soft-chime",
    completionSoundVolume: 70,
    customCompletionSoundName: null,
    notifications: true,
    recentDirs: [
      "C:\\Users\\dev\\Projects\\velox",
      "C:\\Users\\dev\\Projects\\api-gateway",
      "C:\\Users\\dev\\Projects\\design-system",
    ],
    workspaces: [
      { id: "ws-velox", name: "velox", path: "C:\\Users\\dev\\Projects\\velox" },
      { id: "ws-api", name: "api-gateway", path: "C:\\Users\\dev\\Projects\\api-gateway" },
    ],
    usage: { ...DEFAULT_USAGE_CONFIG },
    team: {
      enabled: false,
      displayName: "Dev",
      autoApproveLocal: true,
      relayUrl: "",
      peers: [],
    },
    // TODO(integration): drop the cast once Lane N updates MobileConfig in src/types/ipc.ts.
    mobile: {
      enabled: false,
      port: 43140,
      bindHost: "",
      machineName: "",
      remote: true,
      webAppUrl: "",
      relayUrl: "",
    } as unknown as VeloxConfig["mobile"], // Lane P
    // == Lane I ==
    git: {
      worktreeRoot: "",
    },
    orchestration: {
      maxSpawned: 6,
      autoApproveSpawn: false,
      autoOrchestrate: false,
      maxWorkersPerTask: 3,
      relayTokens: 200_000,
      relayUsagePercent: 90,
      relayExcludedPresets: [],
      balanceAccounts: true,
    },
  };

  let sessions: SessionRecord[] = [
    {
      id: "demo-claude",
      title: "velox-ui",
      agentKind: "claude",
      activeAgent: "claude",
      presetId: "claude-default",
      profile: "personal",
      cwd: "C:\\Users\\dev\\Projects\\velox",
      status: "running",
      agentSessionId: "sess_claude_01",
      pid: 14210,
      memoryMb: 142,
      createdAt: now,
      lastActiveAt: now,
      exitCode: null,
      shared: false,
    },
    {
      id: "demo-agy",
      title: "api-gateway",
      agentKind: "agy",
      activeAgent: "agy",
      presetId: "agy-default",
      profile: "trabajo",
      cwd: "C:\\Users\\dev\\Projects\\api-gateway",
      status: "running",
      agentSessionId: "sess_agy_02",
      pid: 18442,
      memoryMb: 118,
      createdAt: now,
      lastActiveAt: now,
      exitCode: null,
      shared: false,
    },
    {
      id: "demo-codex",
      title: "rust-pty-core",
      agentKind: "codex",
      activeAgent: "codex",
      presetId: "codex-default",
      profile: null,
      cwd: "C:\\Users\\dev\\Projects\\velox",
      status: "running",
      agentSessionId: "sess_codex_03",
      pid: 22190,
      memoryMb: 96,
      createdAt: now,
      lastActiveAt: now,
      exitCode: null,
      shared: false,
    },
    {
      id: "demo-opencode",
      title: "design-system",
      agentKind: "opencode",
      activeAgent: "opencode",
      presetId: "opencode-default",
      profile: null,
      cwd: "C:\\Users\\dev\\Projects\\design-system",
      status: "running",
      agentSessionId: null,
      pid: 24901,
      memoryMb: 84,
      createdAt: now,
      lastActiveAt: now,
      exitCode: null,
      shared: false,
    },
    {
      id: "demo-sleep-1",
      title: "billing-refactor",
      agentKind: "claude",
      activeAgent: "claude",
      presetId: "claude-default",
      profile: "trabajo",
      cwd: "C:\\Users\\dev\\Projects\\billing",
      status: "sleeping",
      agentSessionId: "sess_claude_old",
      pid: null,
      memoryMb: 0,
      createdAt: now,
      lastActiveAt: now,
      exitCode: null,
      shared: false,
    },
  ];

  // == Lane T ==
  const stress = isStressMode();
  if (stress) {
    sessions = stressSessions(sessions, now);
    config = { ...config, workspaces: STRESS_WORKSPACES };
  }

  const sessionGraph = createMockSessionGraph(() => sessions);

  let mcp: McpGatewaySnapshot = {
    mode: "embedded",
    listenAddr: "127.0.0.1:43111",
    totalBackends: 4,
    activeBackends: 2,
    totalMemoryMb: 64,
    error: null,
    backends: [
      {
        name: "github",
        running: true,
        pid: 9120,
        memoryMb: 38,
        idleMs: 12000,
        remainingIdleMs: 168000,
        inFlight: 0,
        cachedMethods: 18,
        lastUsedAt: now,
      },
      {
        name: "postgres-dev",
        running: true,
        pid: 9412,
        memoryMb: 26,
        idleMs: 42000,
        remainingIdleMs: 138000,
        inFlight: 0,
        cachedMethods: 9,
        lastUsedAt: now,
      },
      {
        name: "playwright",
        running: false,
        pid: null,
        memoryMb: 0,
        idleMs: 0,
        remainingIdleMs: null,
        inFlight: 0,
        cachedMethods: 22,
        lastUsedAt: null,
      },
      {
        name: "linear",
        running: false,
        pid: null,
        memoryMb: 0,
        idleMs: 0,
        remainingIdleMs: null,
        inFlight: 0,
        cachedMethods: 11,
        lastUsedAt: null,
      },
    ],
  };

  // Stdio MCP servers as the agent configs declare them (see SharedStdioSection).
  let stdioServers: DetectedMcpServer[] = [
    {
      name: "winhands",
      configPath: "C:\\Users\\dev\\.claude.json",
      profile: null,
      command: "C:\\Users\\dev\\scoop\\persist\\uv\\tools\\winhands\\Scripts\\python.exe",
      args: ["-m", "winhands"],
      state: "local",
      backend: null,
      runningInstances: 3,
      memoryMb: 1257,
    },
    {
      name: "winhands",
      configPath: "C:\\Users\\dev\\.claude-trabajo\\.claude.json",
      profile: "trabajo",
      command: "C:\\Users\\dev\\scoop\\persist\\uv\\tools\\winhands\\Scripts\\python.exe",
      args: ["-m", "winhands"],
      state: "local",
      backend: null,
      runningInstances: 3,
      memoryMb: 1257,
    },
    {
      name: "github",
      configPath: "C:\\Users\\dev\\.claude.json",
      profile: null,
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      state: "local",
      backend: null,
      runningInstances: 1,
      memoryMb: 110,
    },
    {
      name: "sqlite",
      configPath: "C:\\Users\\dev\\.claude.json",
      profile: null,
      command: "uvx",
      args: ["mcp-server-sqlite", "--db-path", "C:\\data\\dev.db"],
      state: "local",
      backend: null,
      runningInstances: 0,
      memoryMb: 0,
    },
    {
      name: "playwright",
      configPath: "C:\\Users\\dev\\.claude.json",
      profile: null,
      command: "npx",
      args: ["@playwright/mcp@latest"],
      state: "shared",
      backend: "playwright",
      runningInstances: 0,
      memoryMb: 0,
    },
  ];

  const ptyStreams = new Map<string, { gen: number; offset: number }>();

  const makeBanner = (s: SessionRecord) => {
    const color =
      s.agentKind === "claude"
        ? "\x1b[38;2;217;119;87m"
        : s.agentKind === "agy"
          ? "\x1b[38;2;110;168;252m"
          : s.agentKind === "codex"
            ? "\x1b[38;2;31;195;152m"
            : s.agentKind === "opencode"
              ? "\x1b[38;2;196;181;253m"
              : "\x1b[38;2;148;163;184m";
    // Claude Code reports its task as the window title ("✳ <summary>"); mimic it so the
    // sidebar / title bar task labels show up in the browser preview.
    const osc = s.agentKind === "claude" ? "\x1b]0;✳ Polish the title bar and sidebar\x07" : "";
    // == Lane T: keep the mock banner box aligned even with long session titles ==
    const boxWidth = 59;
    const rawHeader = `  Velox Preview · ${s.title} (${s.agentKind})`;
    const headerChars = Array.from(rawHeader);
    const headerLine =
      headerChars.length > boxWidth - 1
        ? `${headerChars.slice(0, boxWidth - 2).join("")}… `
        : rawHeader.padEnd(boxWidth);
    return (
      osc +
      `${color}╭${"─".repeat(boxWidth)}╮\r\n` +
      `│${headerLine}│\r\n` +
      `╰${"─".repeat(boxWidth)}╯\x1b[0m\r\n\r\n` +
      `\x1b[90m  cwd:\x1b[0m ${s.cwd}\r\n` +
      `\x1b[90m  tip:\x1b[0m Press \x1b[1mCtrl+K\x1b[0m for Command Palette · \x1b[1mCtrl+/\x1b[0m for Shortcuts\r\n\r\n` +
      (s.agentKind === "claude"
        ? // Its input box and status line, which the progress is written after.
          `\x1b[90m${"─".repeat(boxWidth)}\x1b[0m\r\n❯ \r\n\x1b[90m${"─".repeat(boxWidth)}\x1b[0m\r\n` +
          `  \x1b[38;2;255;107;128m⏵⏵ bypass permissions on\x1b[0m · \x1b[36m1 shell\x1b[0m\x1b[2A\r\x1b[2C`
        : `${color}❯\x1b[0m `)
    );
  };

  const getTelemetry = (): SystemTelemetry => {
    const awake = sessions.filter((s) => s.status !== "sleeping" && s.status !== "exited");
    const sleeping = sessions.filter((s) => s.status === "sleeping");
    const sessionsMemoryMb = awake.reduce((sum, s) => sum + s.memoryMb, 0);
    const appMemoryMb = 48;
    const mcpMemoryMb = mcp.backends.reduce((sum, b) => sum + (b.running ? b.memoryMb : 0), 0);
    const sessionRam: Record<string, number> = {};
    for (const s of sessions) sessionRam[s.id] = s.memoryMb;
    return {
      appMemoryMb,
      sessionsMemoryMb,
      mcpMemoryMb,
      totalMemoryMb: appMemoryMb + sessionsMemoryMb + mcpMemoryMb,
      activeSessions: awake.length,
      sleepingSessions: sleeping.length,
      sessionRam,
    };
  };

  return {
    listSessions: async () => [...sessions],
    createSession: async (req: CreateSessionRequest) => {
      const preset = presets.find((p) => p.id === req.presetId) ?? presets[0];
      const cwd = req.cwd || config.defaultCwd;
      const parts = cwd.split(/[\\/]/).filter(Boolean);
      const created: SessionRecord = {
        id: `demo-${Date.now().toString(36)}`,
        title: req.title || parts[parts.length - 1] || preset.label,
        agentKind: preset.kind,
        activeAgent: preset.kind,
        presetId: preset.id,
        profile: preset.profile,
        cwd,
        status: "running",
        agentSessionId: null,
        pid: Math.floor(10000 + Math.random() * 20000),
        memoryMb: 92,
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        exitCode: null,
        shared: false,
      };
      sessions = [...sessions, created];
      return created;
    },
    wakeSession: async (sessionId: string) => {
      sessions = sessions.map((s) =>
        s.id === sessionId ? { ...s, status: "running", pid: 29110, memoryMb: 112 } : s,
      );
      return sessions.find((s) => s.id === sessionId)!;
    },
    sleepSession: async (sessionId: string) => {
      sessions = sessions.map((s) =>
        s.id === sessionId ? { ...s, status: "sleeping", pid: null, memoryMb: 0 } : s,
      );
      return sessions.find((s) => s.id === sessionId)!;
    },
    sleepIdleSessions: async (excludeSessionId?: string | null) => {
      sessions = sessions.map((s) =>
        s.id === excludeSessionId || s.status !== "running" || s.keepAwake
          ? s
          : { ...s, status: "sleeping", pid: null, memoryMb: 0 },
      );
      return [...sessions];
    },
    // == Round 5 contract (lane S implements set_session_keep_awake in Rust) ==
    setSessionKeepAwake: async (sessionId: string, keepAwake: boolean) => {
      sessions = sessions.map((s) => (s.id === sessionId ? { ...s, keepAwake } : s));
      return sessions.find((s) => s.id === sessionId)!;
    },
    closeSession: async (sessionId: string) => {
      sessions = sessions.filter((s) => s.id !== sessionId);
    },
    renameSession: async (sessionId: string, title: string) => {
      sessions = sessions.map((s) => (s.id === sessionId ? { ...s, title } : s));
      return sessions.find((s) => s.id === sessionId)!;
    },
    moveSessionCwd: async (sessionId: string, cwd: string) => {
      sessions = sessions.map((s) => (s.id === sessionId ? { ...s, cwd } : s));
      return sessions.find((s) => s.id === sessionId)!;
    },
    reorderSessions: async (sessionIds: string[]) => {
      const map = new Map(sessions.map((s) => [s.id, s]));
      const next: SessionRecord[] = [];
      for (const id of sessionIds) {
        const s = map.get(id);
        if (s) next.push(s);
      }
      for (const s of sessions) {
        if (!sessionIds.includes(s.id)) next.push(s);
      }
      sessions = next;
      return [...sessions];
    },
    writePty: async (sessionId: string, data: string) => {
      const state = ptyStreams.get(sessionId) ?? { gen: 1, offset: 0 };
      const echoed = data === "\r" ? "\r\n\x1b[90m❯\x1b[0m " : data;
      const bytes = encoder.encode(echoed);
      state.offset += bytes.length;
      ptyStreams.set(sessionId, state);
      const listeners = ptySubscribers.get(sessionId);
      if (listeners) {
        const chunk: PtyChunk = { generation: state.gen, endOffset: state.offset, data: bytes };
        for (const cb of listeners) cb(chunk);
      }
    },
    resizePty: async () => {},
    getScrollback: async (sessionId: string): Promise<PtyChunk> => {
      const session = sessions.find((s) => s.id === sessionId);
      const bytes = encoder.encode(session ? makeBanner(session) : "");
      ptyStreams.set(sessionId, { gen: 1, offset: bytes.length });
      return { generation: 1, endOffset: bytes.length, data: bytes };
    },
    pasteImage: async () => "[image-pasted.png]",
    pasteFiles: async (_sessionId: string, paths: string[]) => paths.join(" "),
    listAgentPresets: async () => presets,
    listRecentDirs: async () => config.recentDirs,
    pickDirectory: async (defaultPath?: string) => defaultPath ?? config.defaultCwd,
    getMcpStatus: async () => mcp,
    sleepMcpBackend: async (name: string) => {
      mcp = {
        ...mcp,
        backends: mcp.backends.map((b) =>
          b.name === name ? { ...b, running: false, pid: null, memoryMb: 0, remainingIdleMs: null } : b,
        ),
      };
      mcp.activeBackends = mcp.backends.filter((b) => b.running).length;
      mcp.totalMemoryMb = mcp.backends.reduce((sum, b) => sum + b.memoryMb, 0);
      return mcp;
    },
    sleepAllMcps: async () => {
      mcp = {
        ...mcp,
        activeBackends: 0,
        totalMemoryMb: 0,
        backends: mcp.backends.map((b) => ({
          ...b,
          running: false,
          pid: null,
          memoryMb: 0,
          remainingIdleMs: null,
        })),
      };
      return mcp;
    },
    listStdioMcpServers: async () => {
      await new Promise((r) => setTimeout(r, 250));
      return stdioServers.map((s) => ({ ...s }));
    },
    shareStdioMcpServer: async (configPath: string, name: string) => {
      await new Promise((r) => setTimeout(r, 400));
      stdioServers = stdioServers.map((s) =>
        s.configPath === configPath && s.name === name
          ? { ...s, state: "shared", backend: name, runningInstances: 0, memoryMb: 0 }
          : s,
      );
      if (!mcp.backends.some((b) => b.name === name)) {
        mcp = {
          ...mcp,
          totalBackends: mcp.totalBackends + 1,
          backends: [
            ...mcp.backends,
            {
              name,
              running: false,
              pid: null,
              memoryMb: 0,
              idleMs: 120000,
              remainingIdleMs: null,
              inFlight: 0,
              cachedMethods: 0,
              lastUsedAt: null,
            },
          ],
        };
      }
      return stdioServers.map((s) => ({ ...s }));
    },
    restoreStdioMcpServer: async (configPath: string, name: string) => {
      await new Promise((r) => setTimeout(r, 400));
      stdioServers = stdioServers.map((s) =>
        s.configPath === configPath && s.name === name
          ? { ...s, state: "local", backend: null, runningInstances: 0, memoryMb: 0 }
          : s,
      );
      return stdioServers.map((s) => ({ ...s }));
    },
    getTelemetry: async () => getTelemetry(),
    getHudMetrics: async (sessionIds: string[]): Promise<HudMetrics> => ({
      sessions: sessionIds.map((sessionId) => ({
        sessionId,
        model: null,
        lastUsage: null,
        contextTokens: null,
        tokensOutPerMin: null,
        lastTool: null,
        lastToolAt: null,
        costTodayUsd: null,
        cpuPct: null,
        recentTools: [],
        cacheHitPct: null,
        turnMs: [],
        filesTouched: [],
        branch: null,
        toolCallsPerMin: null,
      })),
      cpuPct: null,
    }),
    getConfig: async () => ({ ...config }),
    updateConfig: async (next: VeloxConfig) => {
      config = { ...next };
      return { ...config };
    },
    saveCustomCompletionSound: async (filename: string, _bytes: ArrayBuffer) => {
      return filename.split(/[/\\]/).pop() || filename;
    },
    readCustomCompletionSound: async (): Promise<ArrayBuffer | null> => null,
    deleteCustomCompletionSound: async () => {},
    getTeamStatus: async (): Promise<TeamSnapshot> => {
      const mockId = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
      const dn = config.team.displayName.trim();
      return {
        enabled: config.team.enabled,
        displayName: config.team.displayName,
        endpointId: mockId,
        inviteCode: dn
          ? `velox://${mockId}?name=${encodeURIComponent(dn)}`
          : `velox://${mockId}`,
        endpointReady: config.team.enabled,
        homeRelayUrl: config.team.enabled ? "https://use1-1.relay.n0.iroh.link." : null,
        serverError: null,
        peers: [],
        localSessions: [],
        watchers: [],
        fullControlPeers: [],
      };
    },
    setSessionShared: async (sessionId: string, shared: boolean) => {
      sessions = sessions.map((s) => (s.id === sessionId ? { ...s, shared } : s));
      return sessions.find((s) => s.id === sessionId)!;
    },
    teamSubscribe: async () => {},
    teamUnsubscribe: async () => {},
    sendTeamInput: async () => {},
    setPeerFullControl: async (peer: string, enabled: boolean) => {
      config = {
        ...config,
        team: {
          ...config.team,
          peers: config.team.peers.map((p) =>
            p.name.toLowerCase() === peer.toLowerCase() ? { ...p, fullControl: enabled } : p,
          ),
        },
      };
      return { ...config };
    },
    sendTeamTask: async (peer: string | null, sessionId: string, text: string): Promise<TaskTicket> => ({
      requestId: `mock-${Date.now()}`,
      direction: "outgoing",
      peer,
      sessionId,
      sessionTitle: sessions.find((s) => s.id === sessionId)?.title ?? null,
      fromName: config.team.displayName,
      fromSession: null,
      text,
      state: "delivered",
      message: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    listTeamTasks: async (): Promise<TaskTicket[]> => [],
    respondTeamTask: async (requestId: string, accept: boolean): Promise<TaskTicket> => ({
      requestId,
      direction: "incoming",
      peer: null,
      sessionId: "",
      sessionTitle: null,
      fromName: "",
      fromSession: null,
      text: "",
      state: accept ? "delivered" : "rejected",
      message: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    getUsage: async (): Promise<UsageSnapshot> => {
      const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
      const base = {
        profile: null,
        account: "pro",
        status: "ok" as const,
        message: null,
        updatedAt: new Date().toISOString(),
      };
      return {
        refreshedAt: new Date().toISOString(),
        accounts: [
          {
            ...base,
            id: "claude:default",
            provider: "claude",
            icon: "claude",
            label: "Claude",
            index: 1,
            groupSize: 2,
            windows: [
              { label: "5h", scope: "short", usedPercent: 34, resetsAt: inHours(2) },
              { label: "7d", scope: "long", usedPercent: 58, resetsAt: inHours(70) },
            ],
          },
          {
            ...base,
            id: "claude:trabajo",
            provider: "claude",
            icon: "claude",
            label: "Claude",
            profile: "trabajo",
            account: "max",
            index: 2,
            groupSize: 2,
            windows: [
              { label: "5h", scope: "short", usedPercent: 92, resetsAt: inHours(1) },
              { label: "7d", scope: "long", usedPercent: 47, resetsAt: inHours(100) },
            ],
          },
          {
            ...base,
            id: "codex:default",
            provider: "codex",
            icon: "codex",
            label: "Codex",
            index: 1,
            groupSize: 1,
            windows: [{ label: "5h", scope: "short", usedPercent: 12, resetsAt: inHours(3) }],
          },
          {
            ...base,
            id: "agy:default",
            provider: "agy",
            icon: "agy",
            label: "Antigravity",
            account: null,
            index: 1,
            groupSize: 1,
            windows: [
              { label: "5h Gemini", scope: "short", usedPercent: 0, resetsAt: inHours(4) },
              { label: "7d Gemini", scope: "long", usedPercent: 32, resetsAt: inHours(98) },
            ],
          },
        ],
      };
    },
    testUsageCommand: async (): Promise<UsageCommandTest> => ({
      windows: [{ label: "uso", scope: "other", usedPercent: 42, resetsAt: null }],
      account: null,
    }),
    subscribePtyOutput: async (sessionId: string, cb: PtyListener): Promise<UnlistenFn> => {
      let set = ptySubscribers.get(sessionId);
      if (!set) {
        set = new Set();
        ptySubscribers.set(sessionId, set);
      }
      set.add(cb);
      return () => {
        set?.delete(cb);
        if (set?.size === 0) ptySubscribers.delete(sessionId);
      };
    },
    onTeamUpdated: async (): Promise<UnlistenFn> => () => {},
    onTeamTasksUpdated: async (): Promise<UnlistenFn> => () => {},
    onTeamPtyOutput: async (): Promise<UnlistenFn> => () => {},
    onTeamPtySnapshot: async (): Promise<UnlistenFn> => () => {},
    onTeamPtyResize: async (): Promise<UnlistenFn> => () => {},
    onTeamSessionGone: async (): Promise<UnlistenFn> => () => {},
    onTeamLocalMessage: sessionGraph.onTeamLocalMessage,
    getSessionGraph: sessionGraph.getSessionGraph,
    setSessionLeader: sessionGraph.setSessionLeader,
    resetSessionLeader: sessionGraph.resetSessionLeader,
    clearSessionGraphHistory: sessionGraph.clearSessionGraphHistory,
    onSessionGraphUpdated: sessionGraph.onSessionGraphUpdated,
    onSessionUpdated: async (): Promise<UnlistenFn> => () => {},
    onSessionSpawnFailed: async (): Promise<UnlistenFn> => () => {},
    onSessionClosed: async (): Promise<UnlistenFn> => () => {},
    onTelemetryUpdated: async (): Promise<UnlistenFn> => () => {},
    onMcpUpdated: async (): Promise<UnlistenFn> => () => {},
    // == Lane I ==
    gitRepoInfo: async (path: string): Promise<GitRepoInfo> => ({
      isRepo: Boolean(path.trim()),
      repoRoot: path || config.defaultCwd,
      currentBranch: "main",
      branches: ["main", "develop"],
      dirtyFiles: 2,
    }),
    createWorktreeSession: async (req: CreateWorktreeSessionRequest): Promise<SessionRecord> => {
      const preset = presets.find((p) => p.id === req.presetId) ?? presets[0];
      const slug = req.branchName.replace(/^velox\//, "").replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "task";
      const wtPath = `C:\\Users\\dev\\.velox\\worktrees\\velox\\${slug}`;
      const created: SessionRecord = {
        id: `demo-wt-${Date.now().toString(36)}`,
        title: req.title || slug,
        agentKind: preset.kind,
        activeAgent: preset.kind,
        presetId: preset.id,
        profile: preset.profile,
        cwd: wtPath,
        status: "running",
        agentSessionId: null,
        pid: Math.floor(10000 + Math.random() * 20000),
        memoryMb: 96,
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        exitCode: null,
        shared: false,
        worktree: {
          repoRoot: req.repoPath,
          path: wtPath,
          branch: req.branchName,
          baseBranch: req.baseBranch,
        },
      };
      sessions = [...sessions, created];
      return created;
    },
    gitChanges: async (path: string): Promise<GitChangesSnapshot> => ({
      isRepo: Boolean(path.trim()),
      repoRoot: path,
      branch: "velox/demo-changes",
      files: [
        {
          path: "src/lib/auth.ts",
          status: "M",
          additions: 4,
          deletions: 1,
          untracked: false,
          isBinary: false,
        },
        {
          path: "src/components/Banner.tsx",
          status: "A",
          additions: 6,
          deletions: 0,
          untracked: true,
          isBinary: false,
        },
      ],
      totalAdditions: 10,
      totalDeletions: 1,
    }),
    gitFileDiff: async (_path: string, file: string): Promise<GitFileDiff> => ({
      path: file,
      isBinary: false,
      truncated: false,
      additions: 4,
      deletions: 1,
      hunks: [
        {
          header: "@@ -10,4 +10,7 @@ export function validateToken(token: string) {",
          oldStart: 10,
          oldLines: 4,
          newStart: 10,
          newLines: 7,
          lines: [
            { kind: "context", oldLine: 10, newLine: 10, content: "export function validateToken(token: string) {" },
            { kind: "delete", oldLine: 11, newLine: null, content: "  return token.length > 0;" },
            { kind: "add", oldLine: null, newLine: 11, content: "  const trimmed = token.trim();" },
            { kind: "add", oldLine: null, newLine: 12, content: "  if (!trimmed) return false;" },
            { kind: "add", oldLine: null, newLine: 13, content: "  return /^[a-f0-9]{64}$/i.test(trimmed);" },
            { kind: "context", oldLine: 12, newLine: 14, content: "}" },
          ],
        },
      ],
    }),
    gitCommit: async (_path: string, message: string): Promise<GitCommitResult> => ({
      commitHash: "a1b2c3d",
      summary: `[velox/demo-changes a1b2c3d] ${message}`,
      stdout: `[velox/demo-changes a1b2c3d] ${message}\n 2 files changed, 10 insertions(+), 1 deletion(-)`,
    }),
    gitWorktreeRemovalPreview: async (sessionId: string): Promise<WorktreeRemovalPreview> => {
      const target = sessions.find((s) => s.id === sessionId);
      return {
        dirtyFiles: 2,
        unmergedCommits: 1,
        branch: target?.worktree?.branch ?? "velox/demo",
        baseBranch: target?.worktree?.baseBranch ?? "main",
        worktreeExists: true,
      };
    },
    removeSessionWorktree: async (
      sessionId: string,
      mode: RemoveWorktreeMode,
      _discardUncommitted?: boolean,
      deleteUnmergedBranch?: boolean,
    ): Promise<RemoveWorktreeResult> => {
      sessions = sessions.filter((s) => s.id !== sessionId);
      return {
        removedWorktree: mode === "delete",
        deletedBranch: mode === "delete" && Boolean(deleteUnmergedBranch),
        branchDeleteNote:
          mode === "delete" && !deleteUnmergedBranch
            ? "Branch kept because it has unmerged commits."
            : undefined,
      };
    },
    sendReviewToSession: async (sessionId: string, text: string): Promise<void> => {
      const state = ptyStreams.get(sessionId) ?? { gen: 1, offset: 0 };
      const bytes = encoder.encode(`\r\n${text}\r\n`);
      state.offset += bytes.length;
      ptyStreams.set(sessionId, state);
      const listeners = ptySubscribers.get(sessionId);
      if (listeners) {
        const chunk: PtyChunk = { generation: state.gen, endOffset: state.offset, data: bytes };
        for (const cb of listeners) cb(chunk);
      }
    },
    gitMergeIntoBase: async (
      _repoRoot: string,
      branch: string,
      baseBranch: string,
    ): Promise<GitMergeResult> => ({
      merged: true,
      branch,
      baseBranch,
      stdout: `Merge made by the 'ort' strategy.`,
    }),
    gitPrInfo: async (): Promise<GitPrInfo> => ({
      hasGh: true,
      hasGithubRemote: true,
      remoteName: "origin",
      remoteUrl: "https://github.com/velox/demo.git",
      currentBranch: "velox/demo-changes",
    }),
    gitPrStatus: async (): Promise<GhPrStatus> => ({
      state: "ok",
      message: null,
      number: 42,
      url: "https://github.com/velox/demo/pull/42",
      headSha: "deadbeef",
      passed: 3,
      failed: 1,
      running: 0,
      failedChecks: [
        { name: "CI / test", url: "https://github.com/velox/demo/actions/runs/1/job/2", outcome: "failed" },
      ],
      threads: [],
      unresolved: 0,
      moreThreads: false,
      threadsError: null,
    }),
    prWatchList: async (): Promise<PrWatchEntry[]> => [],
    prWatchRefresh: async (): Promise<PrWatchEntry | null> => null,
    subscribePrWatchUpdated: async (
      _cb: (entries: PrWatchEntry[]) => void,
    ): Promise<UnlistenFn> => () => {},
    gitPrFailedLogs: async (): Promise<GhFailedCheckLog[]> => [
      { name: "CI / test", url: "https://github.com/velox/demo/actions/runs/1/job/2", log: "1 test failed", note: null },
    ],
    ghIssueList: async (): Promise<GhIssueList> => ({
      state: "ok",
      message: null,
      issues: [{ number: 12, title: "Login fails with an empty password", labels: ["bug"] }],
    }),
    ghIssueDetail: async (_path: string, number: number): Promise<GhIssueDetail> => ({
      number,
      title: "Login fails with an empty password",
      url: `https://github.com/velox/demo/issues/${number}`,
      body: "Steps to reproduce…",
      bodyTruncated: false,
    }),
    sendExternalPromptToSession: async (): Promise<void> => {},
    queueFirstPrompt: async (): Promise<void> => {},
    gitCreatePr: async (): Promise<GitPrResult> => ({
      url: "https://github.com/velox/demo/pull/42",
      stdout: "https://github.com/velox/demo/pull/42",
    }),
    progressOutputs: async (
      _sessionId: string,
      cursors: Record<string, number>,
    ): Promise<OutputChunk[]> => {
      const log = `running 495 tests\n${"test demo ... ok\n".repeat(320)}`;
      const offset = cursors["demo.output"] ?? 0;
      return [
        { id: "demo.output", offset, endOffset: log.length, text: log.slice(offset), ageMs: 0 },
      ];
    },
    progressCi: async (): Promise<CiRun[]> => {
      const run = (id: number, name: string, elapsedMin: number, job: string): CiRun => ({
        id,
        name,
        status: "in_progress",
        conclusion: null,
        startedAt: new Date(Date.now() - elapsedMin * 60_000).toISOString(),
        updatedAt: now,
        typicalMs: 12 * 60_000,
        jobs: [{ name: job, status: "in_progress", conclusion: null, step: "Build" }],
      });
      return [run(1, "CI", 8.4, "Build velox.exe")];
    },
    progressTasks: async (): Promise<Record<string, TaskProgress>> =>
      Object.fromEntries(
        sessions.map((s) => [s.id, { done: 3, total: 5, label: null, updatedAt: Date.now() }]),
      ),
    onSessionProgress: async (): Promise<UnlistenFn> => () => {},
    listSpawnRequests: async (): Promise<SpawnRequestTicket[]> =>
      stress ? stressSpawnRequests(now) : [], // == Lane T ==
    respondSpawnRequest: async (
      requestId: string,
      accept: boolean,
    ): Promise<SpawnRequestTicket> => ({
      requestId,
      state: accept ? "approved" : "rejected",
      fromSessionId: "demo-claude",
      fromSessionTitle: "velox-ui",
      presetId: "claude-default",
      presetLabel: "Claude Code",
      repoRoot: config.defaultCwd,
      branch: "velox/mock",
      baseBranch: "main",
      title: "mock",
      task: "",
      sessionId: accept ? `demo-wt-${Date.now().toString(36)}` : undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    respondSpawnRequestsBatch: async (
      requestIds: string[],
      accept: boolean,
    ): Promise<SpawnRequestTicket[]> =>
      requestIds.map((requestId) => ({
        requestId,
        state: accept ? "approved" : "rejected",
        fromSessionId: "demo-claude",
        fromSessionTitle: "velox-ui",
        presetId: "claude-default",
        presetLabel: "Claude Code",
        repoRoot: config.defaultCwd,
        branch: "velox/mock",
        baseBranch: "main",
        title: "mock",
        task: "",
        sessionId: accept ? `demo-wt-${Date.now().toString(36)}` : undefined,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })),
    onSpawnRequestsUpdated: async (): Promise<UnlistenFn> => () => {},
    onSessionRelayed: async (): Promise<UnlistenFn> => () => {},
    onAccountRelayBlocked: async (): Promise<UnlistenFn> => () => {},
    // == Lane K ==
    ...createConnectorsMock(),
  };
}

const tauriApi = {
  // Sessions
  listSessions: () => invoke<SessionRecord[]>("list_sessions"),
  createSession: (req: CreateSessionRequest) =>
    invoke<SessionRecord>("create_session", {
      presetId: req.presetId,
      cwd: req.cwd ?? null,
      title: req.title ?? null,
      cols: req.cols,
      rows: req.rows,
    }),
  wakeSession: (sessionId: string, cols: number, rows: number) =>
    invoke<SessionRecord>("wake_session", { sessionId, cols, rows }),
  sleepSession: (sessionId: string) =>
    invoke<SessionRecord>("sleep_session", { sessionId }),
  // == Round 5 contract (lane S) ==
  /** Pins a session awake: auto-hibernate and "Sleep idle sessions" skip it; it wakes on startup. */
  setSessionKeepAwake: (sessionId: string, keepAwake: boolean) =>
    invoke<SessionRecord>("set_session_keep_awake", { sessionId, keepAwake }),
  sleepIdleSessions: (excludeSessionId?: string | null) =>
    invoke<SessionRecord[]>("sleep_idle_sessions", {
      excludeSessionId: excludeSessionId ?? null,
    }),
  closeSession: (sessionId: string) =>
    invoke<void>("close_session", { sessionId }),
  renameSession: (sessionId: string, title: string) =>
    invoke<SessionRecord>("rename_session", { sessionId, title }),
  moveSessionCwd: (sessionId: string, cwd: string) =>
    invoke<SessionRecord>("move_session_cwd", { sessionId, cwd }),
  reorderSessions: (sessionIds: string[]) =>
    invoke<SessionRecord[]>("reorder_sessions", { sessionIds }),
  writePty: (sessionId: string, data: string) =>
    invoke<void>("write_pty", { sessionId, data }),
  resizePty: (sessionId: string, cols: number, rows: number) =>
    invoke<void>("resize_pty", { sessionId, cols, rows }),
  /** Scrollback snapshot, sent by the backend as one raw binary frame (see ptyFrame.ts). */
  getScrollback: async (sessionId: string): Promise<PtyChunk> =>
    decodePtyFrame(await invoke<ArrayBuffer>("get_scrollback", { sessionId })),

  // Paste & drop: both resolve to the text that should be pasted into the terminal
  pasteImage: (sessionId: string, extension: string, dataB64: string) =>
    invoke<string>("paste_image", { sessionId, extension, dataB64 }),
  pasteFiles: (sessionId: string, paths: string[]) =>
    invoke<string>("paste_files", { sessionId, paths }),

  // Agents & directories
  listAgentPresets: () => invoke<AgentPreset[]>("list_agent_presets"),
  listRecentDirs: () => invoke<string[]>("list_recent_dirs"),
  pickDirectory: (defaultPath?: string): Promise<string | null> =>
    invoke<string | null>("pick_directory", {
      defaultPath: defaultPath ?? null,
    }),

  // Lazy MCP Gateway
  getMcpStatus: () => invoke<McpGatewaySnapshot>("get_mcp_status"),
  sleepMcpBackend: (name: string) =>
    invoke<McpGatewaySnapshot>("sleep_mcp_backend", { name }),
  sleepAllMcps: () => invoke<McpGatewaySnapshot>("sleep_all_mcps"),
  /** Stdio MCP servers in the Claude Code configs, with an estimate of their RAM. */
  listStdioMcpServers: () => invoke<DetectedMcpServer[]>("list_stdio_mcp_servers"),
  /** Rewrites the agent config entry to the gateway (backup first); returns the fresh list. */
  shareStdioMcpServer: (configPath: string, name: string) =>
    invoke<DetectedMcpServer[]>("share_stdio_mcp_server", { configPath, name }),
  /** Puts the original agent config entry back; returns the fresh list. */
  restoreStdioMcpServer: (configPath: string, name: string) =>
    invoke<DetectedMcpServer[]>("restore_stdio_mcp_server", { configPath, name }),

  // Telemetry & config
  getTelemetry: () => invoke<SystemTelemetry>("get_telemetry"),
  getHudMetrics: (sessionIds: string[]) =>
    invoke<HudMetrics>("get_hud_metrics", { sessionIds }),
  getConfig: () => invoke<VeloxConfig>("get_config"),
  updateConfig: (config: VeloxConfig) =>
    invoke<VeloxConfig>("update_config", { config }),
  /** The audio travels as the raw body, so the name goes in a header (see `asciiJson`). */
  saveCustomCompletionSound: (filename: string, bytes: ArrayBuffer) =>
    invoke<string>("save_custom_completion_sound", bytes, {
      headers: { "x-velox-filename": asciiJson(filename) },
    }),
  readCustomCompletionSound: async (): Promise<ArrayBuffer | null> => {
    const raw = await invoke<ArrayBuffer>("read_custom_completion_sound");
    return raw.byteLength > 0 ? raw : null;
  },
  deleteCustomCompletionSound: () =>
    invoke<void>("delete_custom_completion_sound"),

  // Velox Online (team)
  getTeamStatus: () => invoke<TeamSnapshot>("get_team_status"),
  setSessionShared: (sessionId: string, shared: boolean) =>
    invoke<SessionRecord>("set_session_shared", { sessionId, shared }),
  /** Start mirroring a teammate's session; a `team-pty-snapshot` event follows. */
  teamSubscribe: (peer: string, sessionId: string) =>
    invoke<void>("team_subscribe", { peer, sessionId }),
  teamUnsubscribe: (peer: string, sessionId: string) =>
    invoke<void>("team_unsubscribe", { peer, sessionId }),
  /** Raw keyboard input to a teammate's shared session (only accepted under mutual Control total). */
  sendTeamInput: (peer: string, sessionId: string, data: string) =>
    invoke<void>("team_send_input", { peer, sessionId, data }),
  /** Hot-toggle mutual "Control total" for a configured peer without disconnecting. */
  setPeerFullControl: (peer: string, enabled: boolean) =>
    invoke<VeloxConfig>("set_peer_full_control", { peer, enabled }),
  /** `peer` null = a session on this machine. */
  sendTeamTask: (peer: string | null, sessionId: string, text: string) =>
    invoke<TaskTicket>("send_team_task", { peer, sessionId, text }),
  listTeamTasks: () => invoke<TaskTicket[]>("list_team_tasks"),
  respondTeamTask: (requestId: string, accept: boolean) =>
    invoke<TaskTicket>("respond_team_task", { requestId, accept }),

  // Session graph (leader / vassals)
  getSessionGraph: () => invoke<SessionGraphSnapshot>("get_session_graph"),
  /** Pins `leaderId` as the session's leader; `null` pins "no leader". Rejects cycles. */
  setSessionLeader: (sessionId: string, leaderId: string | null) =>
    invoke<SessionGraphSnapshot>("set_session_leader", { sessionId, leaderId }),
  /** Drops the pinned choice: the leader is inferred from message traffic again. */
  resetSessionLeader: (sessionId: string) =>
    invoke<SessionGraphSnapshot>("reset_session_leader", { sessionId }),
  /** Forgets recorded message traffic (links + recent); pinned leaders stay. */
  clearSessionGraphHistory: () =>
    invoke<SessionGraphSnapshot>("clear_session_graph_history"),

  // Usage meters
  /** `force` refreshes now (the backend allows it at most every 30 s). */
  getUsage: (force = false) => invoke<UsageSnapshot>("get_usage", { force }),
  testUsageCommand: (command: string) =>
    invoke<UsageCommandTest>("test_usage_command", { command }),

  // Events
  subscribePtyOutput: async (sessionId: string, cb: PtyListener): Promise<UnlistenFn> => {
    let set = ptySubscribers.get(sessionId);
    if (!set) {
      set = new Set();
      ptySubscribers.set(sessionId, set);
    }
    set.add(cb);
    await ensureSharedPtyListener();
    return () => {
      set?.delete(cb);
      if (set?.size === 0) ptySubscribers.delete(sessionId);
      teardownSharedPtyListenerIfEmpty();
    };
  },
  onTeamUpdated: (cb: (ev: TeamSnapshot) => void): Promise<UnlistenFn> =>
    listen<TeamSnapshot>("team-updated", (e) => cb(e.payload)),
  onTeamTasksUpdated: (cb: (ev: TaskTicket[]) => void): Promise<UnlistenFn> =>
    listen<TaskTicket[]>("team-tasks-updated", (e) => cb(e.payload)),
  onTeamPtyOutput: (cb: (ev: TeamPtyOutputEvent) => void): Promise<UnlistenFn> =>
    listen<TeamPtyOutputEvent>("team-pty-output", (e) => cb(e.payload)),
  onTeamPtySnapshot: (cb: (ev: TeamPtySnapshotEvent) => void): Promise<UnlistenFn> =>
    listen<TeamPtySnapshotEvent>("team-pty-snapshot", (e) => cb(e.payload)),
  onTeamPtyResize: (cb: (ev: TeamPtyResizeEvent) => void): Promise<UnlistenFn> =>
    listen<TeamPtyResizeEvent>("team-pty-resize", (e) => cb(e.payload)),
  onTeamSessionGone: (cb: (ev: TeamSessionGoneEvent) => void): Promise<UnlistenFn> =>
    listen<TeamSessionGoneEvent>("team-session-gone", (e) => cb(e.payload)),
  onTeamLocalMessage: (cb: (ev: LocalMessageEvent) => void): Promise<UnlistenFn> =>
    listen<LocalMessageEvent>("team-local-message", (e) => cb(e.payload)),
  onSessionGraphUpdated: (cb: (ev: SessionGraphSnapshot) => void): Promise<UnlistenFn> =>
    listen<SessionGraphSnapshot>("session-graph-updated", (e) => cb(e.payload)),
  onSessionUpdated: (
    cb: (ev: SessionUpdatedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<SessionUpdatedEvent>("session-updated", (e) => cb(e.payload)),
  onSessionSpawnFailed: (
    cb: (ev: SessionSpawnFailedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<SessionSpawnFailedEvent>("session-spawn-failed", (e) => cb(e.payload)),
  onSessionClosed: (cb: (ev: SessionClosedEvent) => void): Promise<UnlistenFn> =>
    listen<SessionClosedEvent>("session-closed", (e) => cb(e.payload)),
  onTelemetryUpdated: (
    cb: (ev: SystemTelemetry) => void,
  ): Promise<UnlistenFn> =>
    listen<SystemTelemetry>("telemetry-updated", (e) => cb(e.payload)),
  onMcpUpdated: (
    cb: (ev: McpGatewaySnapshot) => void,
  ): Promise<UnlistenFn> =>
    listen<McpGatewaySnapshot>("mcp-updated", (e) => cb(e.payload)),

  // == Lane I ==
  // Git worktrees, Changes panel, review comments, merge & PR.
  gitRepoInfo: (path: string) =>
    invoke<GitRepoInfo>("git_repo_info", { path }),
  createWorktreeSession: (req: CreateWorktreeSessionRequest) =>
    invoke<SessionRecord>("create_worktree_session", {
      presetId: req.presetId,
      repoPath: req.repoPath,
      branchName: req.branchName,
      baseBranch: req.baseBranch,
      title: req.title ?? null,
      cols: req.cols,
      rows: req.rows,
    }),
  gitChanges: (path: string) =>
    invoke<GitChangesSnapshot>("git_changes", { path }),
  gitFileDiff: (path: string, file: string) =>
    invoke<GitFileDiff>("git_file_diff", { path, file }),
  gitCommit: (path: string, message: string, files?: string[]) =>
    invoke<GitCommitResult>("git_commit", {
      path,
      message,
      files: files ?? null,
    }),
  gitWorktreeRemovalPreview: (sessionId: string) =>
    invoke<WorktreeRemovalPreview>("git_worktree_removal_preview", { sessionId }),
  removeSessionWorktree: (
    sessionId: string,
    mode: RemoveWorktreeMode,
    discardUncommitted = false,
    deleteUnmergedBranch = false,
  ) =>
    invoke<RemoveWorktreeResult>("remove_session_worktree", {
      sessionId,
      mode,
      discardUncommitted,
      deleteUnmergedBranch,
    }),
  sendReviewToSession: (sessionId: string, text: string) =>
    invoke<void>("send_review_to_session", { sessionId, text }),
  gitMergeIntoBase: (repoRoot: string, branch: string, baseBranch: string) =>
    invoke<GitMergeResult>("git_merge_into_base", {
      repoRoot,
      branch,
      baseBranch,
    }),
  gitPrInfo: (path: string) =>
    invoke<GitPrInfo>("git_pr_info", { path }),
  gitPrStatus: (path: string) => invoke<GhPrStatus>("git_pr_status", { path }),
  prWatchList: () => invoke<PrWatchEntry[]>("pr_watch_list"),
  prWatchRefresh: (path: string) =>
    invoke<PrWatchEntry | null>("pr_watch_refresh", { path }),
  subscribePrWatchUpdated: (cb: (entries: PrWatchEntry[]) => void) =>
    listen<PrWatchEntry[]>("pr-watch-updated", (e) => cb(e.payload)),
  gitPrFailedLogs: (path: string, checks: GhPrCheck[]) =>
    invoke<GhFailedCheckLog[]>("git_pr_failed_logs", { path, checks }),
  ghIssueList: (path: string, assignedToMe: boolean) =>
    invoke<GhIssueList>("gh_issue_list", { path, assignedToMe }),
  ghIssueDetail: (path: string, number: number) =>
    invoke<GhIssueDetail>("gh_issue_detail", { path, number }),
  sendExternalPromptToSession: (sessionId: string, text: string) =>
    invoke<void>("send_external_prompt_to_session", { sessionId, text }),
  queueFirstPrompt: (sessionId: string, text: string, source: string) =>
    invoke<void>("queue_first_prompt", { sessionId, text, source }),
  gitCreatePr: (
    path: string,
    baseBranch?: string | null,
    title?: string | null,
    body?: string | null,
  ) =>
    invoke<GitPrResult>("git_create_pr", {
      path,
      baseBranch: baseBranch ?? null,
      title: title ?? null,
      body: body ?? null,
    }),
  listSpawnRequests: () => invoke<SpawnRequestTicket[]>("list_spawn_requests"),
  respondSpawnRequest: (requestId: string, accept: boolean) =>
    invoke<SpawnRequestTicket>("respond_spawn_request", { requestId, accept }),
  respondSpawnRequestsBatch: (requestIds: string[], accept: boolean) =>
    invoke<SpawnRequestTicket[]>("respond_spawn_requests_batch", {
      requestIds,
      accept,
    }),
  onSpawnRequestsUpdated: (
    cb: (tickets: SpawnRequestTicket[]) => void,
  ): Promise<UnlistenFn> =>
    listen<SpawnRequestTicket[]>("orchestration-spawns-updated", (e) => cb(e.payload)),
  onSessionRelayed: (cb: (event: SessionRelayedEvent) => void): Promise<UnlistenFn> =>
    listen<SessionRelayedEvent>("session-relayed", (e) => cb(e.payload)),
  onAccountRelayBlocked: (cb: (event: AccountRelayBlockedEvent) => void): Promise<UnlistenFn> =>
    listen<AccountRelayBlockedEvent>("account-relay-blocked", (e) => cb(e.payload)),
  progressOutputs: (sessionId: string, cursors: Record<string, number>) =>
    invoke<OutputChunk[]>("progress_outputs", { sessionId, cursors }),
  progressCi: (sessionId: string, refs: CiRef[]) =>
    invoke<CiRun[]>("progress_ci", { sessionId, refs }),
  progressTasks: () => invoke<Record<string, TaskProgress>>("progress_tasks"),
  onSessionProgress: (cb: (event: SessionProgressEvent) => void): Promise<UnlistenFn> =>
    listen<SessionProgressEvent>("session-progress", (e) => cb(e.payload)),
  // == Lane K ==
  ...connectorsTauriApi,
};

export const veloxApi =
  typeof import.meta.env !== "undefined" && import.meta.env.DEV && !isTauriRuntime()
    ? createDevMockApi()
    : tauriApi;

const nativeFromBase64 = (
  Uint8Array as unknown as { fromBase64?: (b64: string) => Uint8Array }
).fromBase64;

export function decodeBase64ToBytes(b64: string): Uint8Array {
  if (nativeFromBase64) {
    return nativeFromBase64.call(Uint8Array, b64);
  }
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  // Chunked so a multi-megabyte image does not overflow the argument list.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
