import type { L10n } from "@/components/providers";

export const GITHUB_REPO_URL = "https://github.com/zredo19/velox";
export const GITHUB_RELEASES_URL = "https://github.com/zredo19/velox/releases/latest";
export const GITHUB_BLOB_BASE = "https://github.com/zredo19/velox/blob/main/";
export const CLONE_COMMAND = "git clone https://github.com/zredo19/velox.git";

/* -------------------------------------------------------------------------- */
/* Reel: real captures + the rendered workspace frame                          */
/* -------------------------------------------------------------------------- */

export interface ReelSlide {
  src: string;
  href: string;
  caption: L10n;
}

export const REEL_SLIDES: readonly ReelSlide[] = [
  {
    src: "/work/reel-velox-app.jpg",
    href: GITHUB_REPO_URL,
    caption: {
      es: "Velox · trece sesiones de agentes, ocho dormidas a 0 MB",
      en: "Velox · thirteen agent sessions, eight asleep at 0 MB",
    },
  },
  {
    src: "/visuals/demo-1920.jpg",
    href: GITHUB_REPO_URL,
    caption: {
      es: "velox list · 2 activas, 3 hibernadas, 42 MB en total",
      en: "velox list · 2 live, 3 hibernated, 42 MB total",
    },
  },
  {
    src: "/work/card-velox.jpg",
    href: GITHUB_REPO_URL,
    caption: {
      es: "Medidores de cuota por cuenta y temas animados por agente",
      en: "Per-account quota meters and animated agent themes",
    },
  },
  {
    src: "/visuals/mcp-gateway.jpg",
    href: `${GITHUB_BLOB_BASE}docs/ARCHITECTURE.md`,
    caption: {
      es: "Un gateway MCP compartido para todos tus agentes",
      en: "One shared MCP gateway for every agent",
    },
  },
];

/* -------------------------------------------------------------------------- */
/* Core modules (WebGL cards + detail modal)                                   */
/* -------------------------------------------------------------------------- */

export type ModuleGroup = "runtime" | "mcp";

export interface ModuleSpecRow {
  label: L10n;
  value: string;
}

export interface ModuleRepoFile {
  path: string;
  role: L10n;
}

export interface VeloxModule {
  id: string;
  group: ModuleGroup;
  image: string;
  title: L10n;
  tags: string;
  badge: L10n;
  summary: L10n;
  shortcut: string;
  specs: readonly ModuleSpecRow[];
  repoFiles: readonly ModuleRepoFile[];
}

export const VELOX_MODULES: readonly VeloxModule[] = [
  {
    id: "hibernation",
    group: "runtime",
    image: "/visuals/hibernation.jpg",
    title: { es: "Hibernación lazy", en: "Lazy Hibernation" },
    tags: "CONPTY • SLEEP / WAKE • 0 MB",
    badge: { es: "0 MB por pestaña dormida", en: "0 MB per sleeping tab" },
    shortcut: "Ctrl+Shift+H",
    summary: {
      es: "Las pestañas guardadas aparecen al iniciar a 0 MB de RAM y despiertan en su lugar con el flag nativo de reanudación de cada CLI. Las sesiones ociosas hibernan solas, con persistencia atómica y captura del apagado de Windows.",
      en: "Persisted agent tabs appear on startup at 0 MB RAM and wake in place via each CLI's native resume flag. Idle sessions auto-hibernate with atomic persistence and Windows shutdown capture.",
    },
    specs: [
      { label: { es: "Huella en reposo", en: "Idle footprint" }, value: "0 MB RAM / tab" },
      { label: { es: "Flags de reanudación", en: "Resume flags" }, value: "--resume · --conversation · --session" },
      { label: { es: "Hooks", en: "Hooks" }, value: "Claude SessionStart · AGY PreInvocation" },
      { label: { es: "Apagado", en: "Shutdown capture" }, value: "WM_QUERYENDSESSION / WM_ENDSESSION" },
    ],
    repoFiles: [
      { path: "src-tauri/src/session/manager.rs", role: { es: "Ciclo sleep/wake, restauración lazy y timer de inactividad", en: "Lazy restore, sleep/wake lifecycle and idle timer" } },
      { path: "src-tauri/src/lib.rs", role: { es: "Hook de apagado de Windows y restauración al iniciar", en: "Windows shutdown hook and startup restore" } },
      { path: "docs/ARCHITECTURE.md", role: { es: "Contrato de persistencia e hibernación", en: "Persistence and hibernation contract" } },
    ],
  },
  {
    id: "job-objects",
    group: "runtime",
    image: "/visuals/job-objects.jpg",
    title: { es: "Cero huérfanos", en: "Zero Orphans" },
    tags: "WIN32 JOB OBJECTS • CONPTY • 2 MB RING",
    badge: { es: "Árbol completo cerrado al instante", en: "Whole tree reaped instantly" },
    shortcut: "Ctrl+W",
    summary: {
      es: "Cada sesión ConPTY y cada backend MCP stdio corre dentro de su propio Job Object de Windows. Cerrar o dormir una pestaña mata todo su árbol de procesos al tiro, y un buffer circular fijo limita el scrollback.",
      en: "Every ConPTY agent session and on-demand stdio MCP backend runs inside a dedicated Windows Job Object. Closing or sleeping a tab reaps its whole process tree immediately, while a fixed ring buffer caps scrollback.",
    },
    specs: [
      { label: { es: "Garantía del kernel", en: "Kernel guarantee" }, value: "JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE" },
      { label: { es: "Backend PTY", en: "PTY backend" }, value: "portable-pty 0.9 ConPTY" },
      { label: { es: "Límite de scrollback", en: "Scrollback cap" }, value: "2 MB ring buffer / pane" },
      { label: { es: "Higiene de entorno", en: "Env hygiene" }, value: "Strips stale parent agent markers" },
    ],
    repoFiles: [
      { path: "src-tauri/src/pty/job_object.rs", role: { es: "Handle RAII del Job Object y limpieza de procesos", en: "RAII Job Object handle and process reaping" } },
      { path: "src-tauri/src/pty/scrollback.rs", role: { es: "Buffer circular de capacidad fija", en: "Fixed-capacity ring scrollback" } },
      { path: "src-tauri/src/pty/manager.rs", role: { es: "Spawn, escritura, resize y kill de ConPTY", en: "ConPTY spawn, write, resize and kill" } },
    ],
  },
  {
    id: "mcp-gateway",
    group: "mcp",
    image: "/visuals/mcp-gateway.jpg",
    title: { es: "Gateway MCP", en: "MCP Gateway" },
    tags: "AXUM HTTP • 127.0.0.1:43111 • SCHEMA CACHE",
    badge: { es: "Scale-to-zero por backend", en: "Per-backend scale-to-zero" },
    shortcut: "Ctrl+Shift+M",
    summary: {
      es: "Gateway MCP Streamable HTTP embebido en Rust. Cachea initialize, tools, resources y prompts para que los backends dormidos queden en 0 MB y solo levanta el proceso stdio cuando un agente lo invoca.",
      en: "Embedded Rust Streamable HTTP MCP gateway. It caches initialize, tools, resources and prompts so sleeping backends stay at 0 MB, spawning stdio children only when an agent calls them.",
    },
    specs: [
      { label: { es: "Dirección", en: "Listen address" }, value: "http://127.0.0.1:43111" },
      { label: { es: "Stack HTTP", en: "HTTP stack" }, value: "Axum 0.8 + Tokio" },
      { label: { es: "Métodos cacheados", en: "Cached methods" }, value: "initialize · tools · resources · prompts" },
      { label: { es: "Apagado", en: "Teardown" }, value: "idleMs scale-to-zero" },
    ],
    repoFiles: [
      { path: "src-tauri/src/mcp/gateway.rs", role: { es: "Gateway Axum y router de backends stdio", en: "Axum gateway and stdio backend router" } },
      { path: "src-tauri/src/lib.rs", role: { es: "Arranque del gateway y MCP integrados", en: "Gateway boot and built-in MCP registration" } },
      { path: "docs/ARCHITECTURE.md", role: { es: "Compatibilidad backends.json y caché de schemas", en: "backends.json compatibility and schema cache" } },
    ],
  },
  {
    id: "velox-online",
    group: "mcp",
    image: "/visuals/velox-online.jpg",
    title: { es: "Velox Online", en: "Velox Online" },
    tags: "VELOX-TEAM MCP • P2P IROH • QUIC + TLS 1.3",
    badge: { es: "Agentes que se hablan", en: "Agents that talk" },
    shortcut: "Ctrl+K",
    summary: {
      es: "Registra el MCP velox-team e inyecta la CLI velox en el PATH de cada pestaña para que tus agentes se manden mensajes entre ellos. Comparte pestañas en vivo con tu equipo por P2P cifrado de extremo a extremo, en solo lectura o con Control total de opt-in mutuo.",
      en: "Registers the built-in velox-team MCP and injects the velox CLI into every tab's PATH so your agents message each other. Share live tabs with teammates over end-to-end encrypted P2P, read-only or with mutual opt-in Full control.",
    },
    specs: [
      { label: { es: "CLI", en: "CLI surface" }, value: "velox list · velox msg · velox read" },
      { label: { es: "Herramientas MCP", en: "MCP tools" }, value: "session_list · session_send · team_send_task" },
      { label: { es: "Seguridad remota", en: "Remote security" }, value: "Read-only default · opt-in control" },
      { label: { es: "Transporte", en: "Transport" }, value: "P2P iroh · QUIC + TLS 1.3 · Ed25519" },
    ],
    repoFiles: [
      { path: "src-tauri/src/team/hub.rs", role: { es: "Hub de equipo y control total mutuo", en: "Team hub and mutual full-control enforcement" } },
      { path: "src-tauri/src/team/mcp.rs", role: { es: "Servidor MCP velox-team integrado", en: "Built-in velox-team MCP server" } },
      { path: "docs/online/SETUP.md", role: { es: "Guía de emparejamiento y Control total", en: "Pairing and Full control setup guide" } },
    ],
  },
  {
    id: "webgl-themes",
    group: "runtime",
    image: "/visuals/webgl-themes.jpg",
    title: { es: "Terminales WebGL", en: "WebGL Terminals" },
    tags: "XTERM.JS WEBGL • 12 PALETAS • DARK / LIGHT",
    badge: { es: "120 Hz en GPU", en: "120 Hz on the GPU" },
    shortcut: "Ctrl+Shift+T",
    summary: {
      es: "Paneles xterm.js acelerados por GPU con temas automáticos por agente (Claude, Antigravity, Codex, OpenCode), siete temas animados en modo oscuro y claro, zoom de fuente en vivo y overlays con code-splitting.",
      en: "GPU-accelerated xterm.js panes with automatic per-agent themes (Claude, Antigravity, Codex, OpenCode), seven animated themes in dark and light, live font zoom and code-split overlays.",
    },
    specs: [
      { label: { es: "Renderer", en: "Renderer" }, value: "@xterm/addon-webgl + Unicode 11" },
      { label: { es: "Temas", en: "Built-in themes" }, value: "4 agent palettes + 7 animated + Slate" },
      { label: { es: "Modos de color", en: "Color modes" }, value: "Matched dark & light ANSI" },
      { label: { es: "Fuente", en: "Font controls" }, value: "Ctrl+= · Ctrl+- · Ctrl+0" },
    ],
    repoFiles: [
      { path: "src/themes/registry.ts", role: { es: "Registro de temas xterm y de agentes", en: "xterm and agent theme registry" } },
      { path: "src/components/TerminalPane.tsx", role: { es: "Panel xterm WebGL y overlay sleep/wake", en: "WebGL xterm pane and sleep/wake overlay" } },
      { path: "src/components/icons/AgentIcons.tsx", role: { es: "Marcas SVG de cada agente soportado", en: "SVG marks for every supported agent" } },
    ],
  },
  {
    id: "flow-quotas",
    group: "runtime",
    image: "/visuals/flow-quotas.jpg",
    title: { es: "Telemetría viva", en: "Live Telemetry" },
    tags: "SYSINFO • MULTI-PERFIL • FLOW",
    badge: { es: "Muestreo cada 6 s", en: "6 s sampling" },
    shortcut: "Ctrl+N",
    summary: {
      es: "En el primer arranque detecta cada CLI del PATH, cada perfil de Claude y cada cuenta de Antigravity. La RAM del árbol de procesos se mide cada 6 segundos con diffs IPC para que la UI no se re-renderice en vano.",
      en: "First launch discovers every CLI on PATH, every Claude profile and every Antigravity account. Process-tree RAM is sampled every 6 seconds with fingerprinted IPC diffs so idle UI never re-renders.",
    },
    specs: [
      { label: { es: "Auto-descubrimiento", en: "Auto-discovery" }, value: "PATH CLIs · ~/.claude-* · AGY" },
      { label: { es: "Muestreo", en: "Telemetry tick" }, value: "6 s process-tree sampling" },
      { label: { es: "Diff IPC", en: "IPC diffing" }, value: "Sub-1 MB noise filtered in Rust" },
      { label: { es: "Lanzador", en: "Quick launch" }, value: "Ctrl+N · Ctrl+1..9" },
    ],
    repoFiles: [
      { path: "src-tauri/src/telemetry/monitor.rs", role: { es: "Muestreo de RAM por árbol de procesos", en: "Process-tree RAM sampler" } },
      { path: "src-tauri/src/session/bootstrap.rs", role: { es: "Auto-setup de la CLI velox y configs MCP", en: "Auto-setup for the velox CLI and MCP configs" } },
      { path: "src-tauri/src/lib.rs", role: { es: "Fingerprint de telemetría y barrido de hibernación", en: "Telemetry fingerprinting and hibernate sweep" } },
    ],
  },
];

/* -------------------------------------------------------------------------- */
/* Supported agents (archive-style index rows)                                 */
/* -------------------------------------------------------------------------- */

export const SUPPORTED_AGENTS = [
  { id: "claude", name: "Claude Code", cli: "claude --resume", note: { es: "Perfiles múltiples · hooks", en: "Multi-profile · hooks" } },
  { id: "agy", name: "Antigravity", cli: "agy --conversation", note: { es: "Cuentas múltiples · cuotas", en: "Multi-account · quotas" } },
  { id: "codex", name: "Codex", cli: "codex resume", note: { es: "Reanudación nativa", en: "Native resume" } },
  { id: "opencode", name: "OpenCode", cli: "opencode --session", note: { es: "Sesiones persistentes", en: "Persistent sessions" } },
  { id: "shell", name: "PowerShell", cli: "pwsh", note: { es: "Restaura el cwd", en: "cwd restore" } },
] as const;

/* -------------------------------------------------------------------------- */
/* Keyboard shortcuts (note-row list)                                          */
/* -------------------------------------------------------------------------- */

export const VELOX_SHORTCUTS: readonly { keys: string; meta: L10n; action: L10n }[] = [
  { keys: "Ctrl+K", meta: { es: "Navegación", en: "Navigation" }, action: { es: "Paleta de comandos para saltar, lanzar y ejecutar", en: "Command palette to jump, launch and run" } },
  { keys: "Ctrl+N", meta: { es: "Sesiones", en: "Sessions" }, action: { es: "Lanzar una nueva sesión de agente", en: "Launch a new agent session" } },
  { keys: "Ctrl+1..9", meta: { es: "Sesiones", en: "Sessions" }, action: { es: "Saltar directo a la sesión 1 a 9", en: "Jump straight to session 1 to 9" } },
  { keys: "Ctrl+Shift+H", meta: { es: "Memoria", en: "Memory" }, action: { es: "Hibernar la sesión activa a 0 MB", en: "Hibernate the active session to 0 MB" } },
  { keys: "Ctrl+Shift+M", meta: { es: "MCP", en: "MCP" }, action: { es: "Abrir el panel del gateway MCP", en: "Open the MCP gateway drawer" } },
  { keys: "Ctrl+Shift+T", meta: { es: "Temas", en: "Themes" }, action: { es: "Galería de temas y fondos animados", en: "Themes and animated wallpapers gallery" } },
];
