import type { ModuleCardSpec, SectionId } from "../engine/contracts";

export const GITHUB_REPO_URL = "https://github.com/zredo19/velox";
export const GITHUB_RELEASES_URL = "https://github.com/zredo19/velox/releases/latest";
export const GITHUB_BLOB_BASE = "https://github.com/zredo19/velox/blob/main/";
export const CLONE_COMMAND = "git clone https://github.com/zredo19/velox.git";

export const BUILD_LOCAL_SNIPPET = `git clone https://github.com/zredo19/velox.git
cd velox
pnpm install
pnpm tauri build`;

export type AgentBrandId = "claude" | "agy" | "codex" | "opencode" | "shell";

export interface NavItem {
  label: string;
  sectionId: SectionId;
  targetSelector: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { label: "Home", sectionId: "hero", targetSelector: "#velox-hero" },
  { label: "Showcase", sectionId: "reel", targetSelector: "#velox-reel" },
  { label: "Modules", sectionId: "modules", targetSelector: "#velox-modules" },
  { label: "Architecture", sectionId: "portal", targetSelector: "#velox-portal" },
  { label: "Download", sectionId: "end", targetSelector: "#velox-end" },
];

export interface ModuleSpecRow {
  label: string;
  value: string;
}

export interface ModuleRepoFile {
  path: string;
  role: string;
}

export interface ModuleDetailSpec extends ModuleCardSpec {
  summary: string;
  shortcut: string;
  specs: readonly ModuleSpecRow[];
  repoFiles: readonly ModuleRepoFile[];
}

export const VELOX_MODULES: readonly ModuleDetailSpec[] = [
  {
    id: "hibernation",
    title: "Lazy Session Hibernation",
    tags: "CONPTY · SLEEP / WAKE · 0 MB",
    accentHex: "#1A2FFB",
    bgHex: "#0D1322",
    textHex: "#F0F1FA",
    visualKind: "hibernation",
    shortcut: "Ctrl+Shift+H",
    summary:
      "Persisted agent tabs appear in the sidebar on startup at 0 MB RAM and wake in place on click via each CLI's native resume flag. Idle sessions auto-hibernate cleanly with atomic .bak persistence and Windows shutdown capture.",
    specs: [
      { label: "Idle Footprint", value: "0 MB RAM per sleeping tab" },
      { label: "Resume Flags", value: "--resume · --conversation · --session" },
      { label: "Hooks", value: "Claude SessionStart & AGY PreInvocation" },
      { label: "Shutdown Capture", value: "WM_QUERYENDSESSION / WM_ENDSESSION" },
    ],
    repoFiles: [
      { path: "src-tauri/src/session/manager.rs", role: "Lazy-restore, sleep/wake lifecycle & idle timer" },
      { path: "src-tauri/src/lib.rs", role: "Windows shutdown hook & startup restore wiring" },
      { path: "docs/ARCHITECTURE.md", role: "Session persistence & hibernation design contract" },
    ],
  },
  {
    id: "job-objects",
    title: "Zero-Orphan Job Isolation",
    tags: "WIN32 JOB OBJECTS · CONPTY · 2 MB RING",
    accentHex: "#3886FB",
    bgHex: "#0B111C",
    textHex: "#F0F1FA",
    visualKind: "job-objects",
    shortcut: "Ctrl+W",
    summary:
      "Every ConPTY agent session and on-demand stdio MCP backend runs inside a dedicated Windows ProcessJobObject. Closing or sleeping a tab reaps its entire process tree immediately, while a fixed ring buffer caps scrollback memory.",
    specs: [
      { label: "Kernel Guarantee", value: "JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE" },
      { label: "PTY Backend", value: "portable-pty 0.9 ConPTY" },
      { label: "Scrollback Cap", value: "2 MB fixed ring buffer per pane" },
      { label: "Env Hygiene", value: "Strips stale parent agent env markers" },
    ],
    repoFiles: [
      { path: "src-tauri/src/pty/job_object.rs", role: "RAII Windows Job Object handle & process reaping" },
      { path: "src-tauri/src/pty/scrollback.rs", role: "Fixed-capacity RingScrollback implementation" },
      { path: "src-tauri/src/pty/manager.rs", role: "ConPTY spawn, write, resize & kill orchestration" },
    ],
  },
  {
    id: "mcp-gateway",
    title: "Scale-to-Zero MCP Gateway",
    tags: "AXUM HTTP · 127.0.0.1:43111 · SCHEMA CACHE",
    accentHex: "#19C37D",
    bgHex: "#091512",
    textHex: "#F0F1FA",
    visualKind: "mcp-gateway",
    shortcut: "Ctrl+Shift+M",
    summary:
      "Embedded Rust Streamable HTTP MCP gateway listening on 127.0.0.1:43111. Caches initialize, tools/list, resources/list, and prompts/list so sleeping MCP backends stay at 0 MB, spawning stdio children only when invoked.",
    specs: [
      { label: "Listen Address", value: "http://127.0.0.1:43111" },
      { label: "HTTP Stack", value: "Rust Axum 0.8 + Tokio runtime" },
      { label: "Cached Methods", value: "initialize · tools · resources · prompts" },
      { label: "Teardown", value: "Per-backend idleMs scale-to-zero" },
    ],
    repoFiles: [
      { path: "src-tauri/src/mcp/gateway.rs", role: "Axum gateway & on-demand stdio backend router" },
      { path: "src-tauri/src/lib.rs", role: "Gateway boot & built-in MCP registration" },
      { path: "docs/ARCHITECTURE.md", role: "backends.json compatibility & schema caching" },
    ],
  },
  {
    id: "velox-online",
    title: "Velox Online & Local Mesh",
    tags: "TAILSCALE · VELOX-TEAM MCP · CONTROL TOTAL",
    accentHex: "#D97757",
    bgHex: "#17110E",
    textHex: "#F0F1FA",
    visualKind: "velox-online",
    shortcut: "Ctrl+K",
    summary:
      "Auto-registers the built-in velox-team MCP server and injects the velox CLI into every tab's PATH for direct agent-to-agent messaging. Share live tabs with teammates over Tailscale with read-only mirroring or mutual opt-in Control total.",
    specs: [
      { label: "CLI Surface", value: "velox list · velox msg · velox read" },
      { label: "MCP Tools", value: "session_list · session_send · team_send_task" },
      { label: "Remote Security", value: "Read-only default; backend-enforced opt-in" },
      { label: "Transport", value: "Tailscale mesh + WebSocket mirror" },
    ],
    repoFiles: [
      { path: "src-tauri/src/team/hub.rs", role: "Tailscale team hub & mutual full-control enforcement" },
      { path: "src-tauri/src/team/mcp.rs", role: "Built-in velox-team MCP server implementation" },
      { path: "docs/online/SETUP.md", role: "Team pairing & Control total setup guide" },
    ],
  },
  {
    id: "webgl-themes",
    title: "WebGL Terminals & Themes",
    tags: "XTERM.JS WEBGL · 12 PALETTES · DARK / LIGHT",
    accentHex: "#4E8DF5",
    bgHex: "#0E1320",
    textHex: "#F0F1FA",
    visualKind: "webgl-themes",
    shortcut: "Ctrl+Shift+T",
    summary:
      "GPU-accelerated xterm.js WebGL panes paired with automatic per-agent themes (Claude, Antigravity, Codex, OpenCode) plus 7 animated custom themes in dark and light color modes, live font zoom, and code-split overlays.",
    specs: [
      { label: "Renderer", value: "@xterm/addon-webgl + Unicode 11" },
      { label: "Built-In Themes", value: "4 agent palettes + 7 animated themes + Slate" },
      { label: "Color Modes", value: "Matched Dark & Light ANSI palettes" },
      { label: "Font Controls", value: "Ctrl+= / Ctrl+- / Ctrl+0 live zoom" },
    ],
    repoFiles: [
      { path: "src/themes/registry.ts", role: "Complete dark/light xterm & agent theme registry" },
      { path: "src/components/TerminalPane.tsx", role: "WebGL xterm.js pane & sleep/wake overlay" },
      { path: "src/components/icons/AgentIcons.tsx", role: "Authentic SVG marks for every supported agent" },
    ],
  },
  {
    id: "flow-quotas",
    title: "Live Telemetry & Profiles",
    tags: "SYSINFO · MULTI-PROFILE · FLOW AUDIO",
    accentHex: "#0EA5E9",
    bgHex: "#09131B",
    textHex: "#F0F1FA",
    visualKind: "flow-quotas",
    shortcut: "Ctrl+N",
    summary:
      "First-launch discovery detects every CLI on PATH, every Claude CLAUDE_CONFIG_DIR profile, and every Antigravity account. Process-tree RAM telemetry samples every 6 seconds with fingerprinted IPC diffs so idle React trees never re-render.",
    specs: [
      { label: "Auto-Discovery", value: "PATH CLIs · ~/.claude-* · AGY profiles" },
      { label: "Telemetry Tick", value: "6 s process-tree sampling via sysinfo" },
      { label: "IPC Diffing", value: "Sub-1 MB noise filtered in Rust before emit" },
      { label: "Quick Launch", value: "Ctrl+N launcher + Ctrl+1..9 tab switching" },
    ],
    repoFiles: [
      { path: "src-tauri/src/telemetry/monitor.rs", role: "Process-tree RAM sampler for sessions & MCPs" },
      { path: "src-tauri/src/session/bootstrap.rs", role: "Auto-setup for velox CLI & MCP configs" },
      { path: "src-tauri/src/lib.rs", role: "Telemetry fingerprinting & 60 s hibernate sweep" },
    ],
  },
];

export interface ShortcutItem {
  keys: string;
  action: string;
}

export const VELOX_SHORTCUTS: readonly ShortcutItem[] = [
  { keys: "Ctrl+K", action: "Command palette (jump, launch, run actions)" },
  { keys: "Ctrl+N", action: "Launch new agent session" },
  { keys: "Ctrl+1 .. 9", action: "Switch directly to session 1-9" },
  { keys: "Ctrl+Shift+H", action: "Hibernate active session to 0 MB" },
  { keys: "Ctrl+Shift+M", action: "Open Lazy MCP gateway drawer" },
  { keys: "Ctrl+Shift+T", action: "Themes & animated wallpapers gallery" },
  { keys: "Ctrl+Shift+B", action: "Toggle workspace sidebar" },
  { keys: "Ctrl+/", action: "Keyboard shortcuts overlay" },
];

export interface SupportedAgentMeta {
  id: AgentBrandId;
  name: string;
  cli: string;
  resumeFlag: string;
}

export const SUPPORTED_AGENTS: readonly SupportedAgentMeta[] = [
  { id: "claude", name: "Claude Code", cli: "claude", resumeFlag: "--resume" },
  { id: "agy", name: "Antigravity", cli: "agy", resumeFlag: "--conversation" },
  { id: "codex", name: "Codex", cli: "codex", resumeFlag: "resume" },
  { id: "opencode", name: "OpenCode", cli: "opencode", resumeFlag: "--session" },
  { id: "shell", name: "PowerShell", cli: "pwsh", resumeFlag: "cwd restore" },
];

export type SandboxThemeId = "default" | "claude" | "agy" | "codex" | "tokyo-night" | "matrix";

export interface SandboxThemePalette {
  bg: string;
  chrome: string;
  elevated: string;
  hover: string;
  active: string;
  border: string;
  fg: string;
  cursor: string;
  accent: string;
  green: string;
  yellow: string;
  cyan: string;
  swatch: string;
}

export interface SandboxThemeSpec {
  id: SandboxThemeId;
  shortLabel: string;
  darkLabel: string;
  lightLabel: string;
  dark: SandboxThemePalette;
  light: SandboxThemePalette;
}

/* Exact dark & light color sets sourced verbatim from src/themes/registry.ts */
export const SANDBOX_THEMES: readonly SandboxThemeSpec[] = [
  {
    id: "default",
    shortLabel: "Default",
    darkLabel: "Velox Slate",
    lightLabel: "Velox Slate Light",
    dark: {
      bg: "#0B0D12",
      chrome: "#11141C",
      elevated: "#171B26",
      hover: "#1C2130",
      active: "#1F2638",
      border: "rgba(255, 255, 255, 0.08)",
      fg: "#E6EAF2",
      cursor: "#9CC2FF",
      accent: "#4E8DF5",
      green: "#10B981",
      yellow: "#F59E0B",
      cyan: "#22D3EE",
      swatch: "#4E8DF5",
    },
    light: {
      bg: "#E3EAF4",
      chrome: "#D5DFEE",
      elevated: "#C9D5E8",
      hover: "#C0CEE4",
      active: "#B7C7E0",
      border: "rgba(21, 29, 48, 0.14)",
      fg: "#151D30",
      cursor: "#245ED8",
      accent: "#245ED8",
      green: "#0B6E40",
      yellow: "#875600",
      cyan: "#09687C",
      swatch: "#245ED8",
    },
  },
  {
    id: "claude",
    shortLabel: "Claude",
    darkLabel: "Claude Espresso",
    lightLabel: "Claude Porcelain",
    dark: {
      bg: "#17120F",
      chrome: "#201915",
      elevated: "#2A211C",
      hover: "#322721",
      active: "#3B2E26",
      border: "rgba(242, 234, 228, 0.1)",
      fg: "#F2EAE4",
      cursor: "#D97757",
      accent: "#D97757",
      green: "#7FBF7F",
      yellow: "#E8B45A",
      cyan: "#6FC4C0",
      swatch: "#D97757",
    },
    light: {
      bg: "#EFE6DB",
      chrome: "#E5D9CA",
      elevated: "#DBCCBA",
      hover: "#D2C1AD",
      active: "#C9B6A0",
      border: "rgba(38, 26, 20, 0.14)",
      fg: "#261A14",
      cursor: "#BD4D2B",
      accent: "#BD4D2B",
      green: "#1E6B3E",
      yellow: "#8D5508",
      cyan: "#146664",
      swatch: "#BD4D2B",
    },
  },
  {
    id: "agy",
    shortLabel: "Antigravity",
    darkLabel: "Antigravity Navy",
    lightLabel: "Antigravity Daylight",
    dark: {
      bg: "#0B0E17",
      chrome: "#111626",
      elevated: "#171E36",
      hover: "#1D2644",
      active: "#242F54",
      border: "rgba(232, 237, 248, 0.1)",
      fg: "#E8EDF8",
      cursor: "#8AB4F8",
      accent: "#4285F4",
      green: "#7CC251",
      yellow: "#DBB131",
      cyan: "#43AEAB",
      swatch: "#4285F4",
    },
    light: {
      bg: "#E0E9F8",
      chrome: "#D2DFF4",
      elevated: "#C5D6F0",
      hover: "#BACDEC",
      active: "#AEC4E7",
      border: "rgba(20, 29, 51, 0.14)",
      fg: "#141D33",
      cursor: "#1E58DC",
      accent: "#1E58DC",
      green: "#1E722C",
      yellow: "#845D00",
      cyan: "#086A68",
      swatch: "#1E58DC",
    },
  },
  {
    id: "codex",
    shortLabel: "Codex",
    darkLabel: "Codex Emerald",
    lightLabel: "Codex Mint",
    dark: {
      bg: "#091310",
      chrome: "#0E1D18",
      elevated: "#13251F",
      hover: "#183028",
      active: "#1D3B31",
      border: "rgba(230, 244, 239, 0.1)",
      fg: "#E6F4EF",
      cursor: "#19C37D",
      accent: "#19C37D",
      green: "#19C37D",
      yellow: "#F2C94C",
      cyan: "#2DD4BF",
      swatch: "#19C37D",
    },
    light: {
      bg: "#DCEEE4",
      chrome: "#CEE5D8",
      elevated: "#C0DCCD",
      hover: "#B5D5C4",
      active: "#A8CEBA",
      border: "rgba(16, 38, 29, 0.14)",
      fg: "#10261D",
      cursor: "#0A8452",
      accent: "#0A8452",
      green: "#077045",
      yellow: "#855900",
      cyan: "#086A60",
      swatch: "#0A8452",
    },
  },
  {
    id: "tokyo-night",
    shortLabel: "Tokyo Night",
    darkLabel: "Tokyo Night",
    lightLabel: "Tokyo Day",
    dark: {
      bg: "#131522",
      chrome: "#181B2C",
      elevated: "#1F2438",
      hover: "#262C44",
      active: "#2E3654",
      border: "rgba(192, 202, 245, 0.11)",
      fg: "#C0CAF5",
      cursor: "#7AA2F7",
      accent: "#7AA2F7",
      green: "#9ECE6A",
      yellow: "#E0AF68",
      cyan: "#7DCFFF",
      swatch: "#7AA2F7",
    },
    light: {
      bg: "#E1E6F5",
      chrome: "#D5DCF0",
      elevated: "#C9D2EB",
      hover: "#BFC9E6",
      active: "#B4C0E0",
      border: "rgba(24, 30, 56, 0.14)",
      fg: "#181E38",
      cursor: "#3356CE",
      accent: "#3356CE",
      green: "#356617",
      yellow: "#7F5406",
      cyan: "#006185",
      swatch: "#3356CE",
    },
  },
  {
    id: "matrix",
    shortLabel: "Matrix",
    darkLabel: "Matrix Rain",
    lightLabel: "Matrix Phosphor",
    dark: {
      bg: "#060E09",
      chrome: "#0A160E",
      elevated: "#0F2015",
      hover: "#142B1C",
      active: "#1A3724",
      border: "rgba(212, 255, 232, 0.12)",
      fg: "#D4FFE8",
      cursor: "#00FF7F",
      accent: "#00E676",
      green: "#00E676",
      yellow: "#C6FF00",
      cyan: "#1DE9B6",
      swatch: "#00E676",
    },
    light: {
      bg: "#DBEEE2",
      chrome: "#CCE5D5",
      elevated: "#BEDCC9",
      hover: "#B1D3BE",
      active: "#A4CBB3",
      border: "rgba(14, 38, 25, 0.15)",
      fg: "#0E2619",
      cursor: "#078544",
      accent: "#078544",
      green: "#056E37",
      yellow: "#636900",
      cyan: "#006957",
      swatch: "#078544",
    },
  },
];

export interface SandboxSessionSeed {
  id: string;
  agent: AgentBrandId;
  title: string;
  cwd: string;
  initialAwake: boolean;
  awakeRamMb: number;
  resumeCmd: string;
  lines: readonly { tone: "muted" | "accent" | "green" | "cyan" | "normal"; text: string }[];
}

export const SANDBOX_SESSIONS: readonly SandboxSessionSeed[] = [
  {
    id: "tab-claude",
    agent: "claude",
    title: "Claude · API Refactor",
    cwd: "D:\\Workspace\\velox",
    initialAwake: true,
    awakeRamMb: 118,
    resumeCmd: "claude --resume 9a4f1c2e",
    lines: [
      { tone: "muted", text: "$ claude --resume 9a4f1c2e  [JobObject #4821 · ConPTY 2 MB ring]" },
      { tone: "accent", text: "velox-team MCP connected via http://127.0.0.1:43111/mcp" },
      { tone: "green", text: "✓ 4 Rust modules verified with cargo test --lib (0 warnings)" },
      { tone: "normal", text: "Waiting for next instruction — press Ctrl+Shift+H to hibernate to 0 MB" },
    ],
  },
  {
    id: "tab-agy",
    agent: "agy",
    title: "Antigravity · Landing UI",
    cwd: "D:\\Workspace\\velox\\landing",
    initialAwake: true,
    awakeRamMb: 94,
    resumeCmd: "agy --conversation d1f53f52",
    lines: [
      { tone: "muted", text: "$ agy --conversation d1f53f52  [JobObject #5104 · xterm WebGL]" },
      { tone: "cyan", text: "[velox-team] session_list -> 2 awake, 2 sleeping (0 MB)" },
      { tone: "green", text: "✓ TypeScript check passed · dist/ bundle ready" },
      { tone: "normal", text: "Ready to run velox msg \"Velox Lider\" with build verification" },
    ],
  },
  {
    id: "tab-codex",
    agent: "codex",
    title: "Codex · PTY Benchmarks",
    cwd: "D:\\Workspace\\velox\\src-tauri",
    initialAwake: false,
    awakeRamMb: 86,
    resumeCmd: "codex resume 7b881e04",
    lines: [
      { tone: "muted", text: "$ codex resume 7b881e04  [Woken from 0 MB snapshot in 140 ms]" },
      { tone: "green", text: "✓ RingScrollback capped at 2,097,152 bytes under 40 MB flood" },
      { tone: "normal", text: "Process tree bound to JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE" },
    ],
  },
  {
    id: "tab-opencode",
    agent: "opencode",
    title: "OpenCode · MCP Schema",
    cwd: "D:\\Workspace\\lazy-mcp",
    initialAwake: false,
    awakeRamMb: 72,
    resumeCmd: "opencode --session 3c129a",
    lines: [
      { tone: "muted", text: "$ opencode --session 3c129a  [Woken on click · cwd restored]" },
      { tone: "cyan", text: "Cached 38 tools across 3 MCP backends (0 MB while idle)" },
      { tone: "normal", text: "Idle teardown armed at 120s per backend" },
    ],
  },
];

export const SANDBOX_MCP_BACKENDS = [
  { name: "velox-team", status: "Built-in · 6 tools", ram: "0 MB" },
  { name: "codegraph", status: "Cached · 4 tools", ram: "0 MB" },
  { name: "github-mcp", status: "Sleeping · 28 tools", ram: "0 MB" },
] as const;

export const FOOTER_LINKS = [
  { label: "GitHub Repository", href: GITHUB_REPO_URL },
  { label: "Windows Releases", href: GITHUB_RELEASES_URL },
  { label: "Architecture Docs", href: `${GITHUB_BLOB_BASE}docs/ARCHITECTURE.md` },
  { label: "Velox Online Setup", href: `${GITHUB_BLOB_BASE}docs/online/SETUP.md` },
] as const;
