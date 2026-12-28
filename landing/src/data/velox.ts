import type { L10n } from "@/components/providers";

export const GITHUB_REPO_URL = "https://github.com/zredo19/velox";
export const GITHUB_RELEASES_URL = "https://github.com/zredo19/velox/releases/latest";
export const GITHUB_BLOB_BASE = "https://github.com/zredo19/velox/blob/main/";
export const CLONE_COMMAND = "git clone https://github.com/zredo19/velox.git";

/* -------------------------------------------------------------------------- */
/* Reel: the current app UI with sample data                                   */
/* -------------------------------------------------------------------------- */

export interface ReelSlide {
  src: string;
  href: string;
  caption: L10n;
}

export const REEL_SLIDES: readonly ReelSlide[] = [
  {
    src: "/work/reel-workspace.webp",
    href: GITHUB_REPO_URL,
    caption: {
      es: "Claude Code y Codex en pantalla dividida, con las dormidas a 0 MB",
      en: "Claude Code and Codex in split view, sleeping sessions at 0 MB",
    },
  },
  {
    src: "/work/reel-graph.webp",
    href: `${GITHUB_BLOB_BASE}docs/online/MCP-TOOLS.md`,
    caption: {
      es: "Mapa de sesiones: quién lidera, quién trabaja y qué se dicen",
      en: "Session map: who leads, who works and what they tell each other",
    },
  },
  {
    src: "/work/reel-changes.webp",
    href: GITHUB_REPO_URL,
    caption: {
      es: "Diff, commit y PR sin salir de la terminal",
      en: "Diff, commit and PR without leaving the terminal",
    },
  },
  {
    src: "/work/reel-connectors.webp",
    href: `${GITHUB_BLOB_BASE}docs/ARCHITECTURE.md`,
    caption: {
      es: "60 conectores MCP que comparten todos tus agentes",
      en: "60 MCP connectors shared by all your agents",
    },
  },
];

/* -------------------------------------------------------------------------- */
/* Core modules (WebGL cards + detail modal)                                   */
/* -------------------------------------------------------------------------- */

export type ModuleGroup = "team" | "code" | "runtime";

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
    id: "orchestration",
    group: "team",
    image: "/visuals/orchestration.webp",
    title: { es: "Agentes en equipo", en: "Agent Teams" },
    tags: "LEADER + WORKERS • WORKTREES • CTRL+SHIFT+G",
    badge: { es: "3 workers por tarea, editable", en: "3 workers per task, editable" },
    shortcut: "Ctrl+Shift+G",
    summary: {
      es: "Un agente líder divide la tarea, lanza workers en sus propios worktrees y reúne el resultado. Velox reparte el trabajo entre tus agentes y cuentas, y pasa el contexto a una sesión nueva antes de que se llene. Lo ves todo en el mapa de sesiones.",
      en: "A leader agent splits the task, launches workers in their own worktrees and brings the results together. Velox spreads the work across your agents and accounts, and hands context to a fresh session before it fills up. You watch it all on the session map.",
    },
    specs: [
      { label: { es: "Aprobación", en: "Approval" }, value: "Spawn card · optional auto mode" },
      { label: { es: "Workers por líder", en: "Workers per leader" }, value: "3 (default)" },
      { label: { es: "Relevo de contexto", en: "Context relay" }, value: "200k tokens (default)" },
      { label: { es: "CLI", en: "CLI" }, value: "velox spawn · msg · read · remove" },
    ],
    repoFiles: [
      { path: "src-tauri/src/team/hub/orchestration.rs", role: { es: "Límites, aprobación y relevo de contexto", en: "Limits, approval and context relay" } },
      { path: "src-tauri/src/team/hub/accounts.rs", role: { es: "Reparto entre agentes y cuentas", en: "Balancing across agents and accounts" } },
      { path: "src/components/graph/SessionGraphView.tsx", role: { es: "Mapa de sesiones", en: "Session map" } },
    ],
  },
  {
    id: "changes",
    group: "code",
    image: "/visuals/changes.webp",
    title: { es: "Git y GitHub", en: "Git & GitHub" },
    tags: "WORKTREES • DIFF • PULL REQUESTS • ISSUES",
    badge: { es: "Del diff al PR", en: "From diff to PR" },
    shortcut: "Ctrl+Shift+D",
    summary: {
      es: "Cada sesión puede trabajar en su propio worktree. Revisa el diff, comenta una línea, haz commit, merge o abre el PR desde el panel de cambios. Si falla un check o llega un comentario, se lo mandas al agente con un clic. También puedes empezar una sesión desde un issue.",
      en: "Each session can work in its own worktree. Review the diff, comment on a line, commit, merge or open the PR from the changes panel. When a check fails or a review comment arrives, one click sends it to the agent. You can also start a session from an issue.",
    },
    specs: [
      { label: { es: "Aislamiento", en: "Isolation" }, value: "git worktree / session" },
      { label: { es: "Pull requests", en: "Pull requests" }, value: "GitHub CLI (gh)" },
      { label: { es: "Merge", en: "Merge" }, value: "--no-ff · aborts on conflict" },
      { label: { es: "Al borrar", en: "On delete" }, value: "Keeps branches with unique commits" },
    ],
    repoFiles: [
      { path: "src-tauri/src/git/ops.rs", role: { es: "Worktrees, commit, merge y PR", en: "Worktrees, commit, merge and PR" } },
      { path: "src-tauri/src/git/github.rs", role: { es: "Checks, comentarios e issues de GitHub", en: "GitHub checks, comments and issues" } },
      { path: "src-tauri/src/git/diff.rs", role: { es: "Lectura del diff", en: "Diff reader" } },
    ],
  },
  {
    id: "browser",
    group: "code",
    image: "/visuals/browser.webp",
    title: { es: "Navegador integrado", en: "Built-in Browser" },
    tags: "LOCALHOST • ELEMENT PICKER • CTRL+SHIFT+O",
    badge: { es: "Señala y pide el cambio", en: "Point and ask for the change" },
    shortcut: "Ctrl+Shift+O",
    summary: {
      es: "Abre tu app al lado de la terminal, señala un elemento de la página y dile al agente qué cambiar. Velox le manda la referencia del elemento junto con tu nota, así no tienes que copiar selectores.",
      en: "Open your app next to the terminal, point at an element on the page and tell the agent what to change. Velox sends the element reference along with your note, so you never copy selectors by hand.",
    },
    specs: [
      { label: { es: "Página", en: "Page" }, value: "Isolated WebView2" },
      { label: { es: "Privacidad", en: "Privacy" }, value: "Text field contents are not sent" },
    ],
    repoFiles: [
      { path: "src-tauri/src/browser/host.rs", role: { es: "Webview aislado", en: "Isolated webview" } },
      { path: "src-tauri/src/browser/pick.rs", role: { es: "Selección de elementos", en: "Element picking" } },
      { path: "src/components/browser/BrowserPane.tsx", role: { es: "Panel del navegador", en: "Browser pane" } },
    ],
  },
  {
    id: "connectors",
    group: "code",
    image: "/visuals/connectors.webp",
    title: { es: "Conectores y skills", en: "Connectors & Skills" },
    tags: "60 MCP • 8 PACKS • 20 SKILLS",
    badge: { es: "Conectas una vez, lo usan todos", en: "Connect once, every agent uses it" },
    shortcut: "Ctrl+Shift+K",
    summary: {
      es: "GitHub, Linear, Notion, Supabase y más: 60 conectores listos, búsqueda en el registro oficial de MCP y tus propios servidores. Los secretos quedan en el Administrador de credenciales de Windows. Las skills se instalan una vez para todos tus agentes.",
      en: "GitHub, Linear, Notion, Supabase and more: 60 ready connectors, search in the official MCP Registry and your own servers. Secrets stay in Windows Credential Manager. Skills install once for all your agents.",
    },
    specs: [
      { label: { es: "Catálogo", en: "Catalog" }, value: "60 connectors · 8 packs · 20 skills" },
      { label: { es: "Secretos", en: "Secrets" }, value: "Windows Credential Manager" },
      { label: { es: "Importar", en: "Import" }, value: "From Claude Code configs" },
      { label: { es: "Skills", en: "Skills" }, value: "SKILL.md · GitHub or local folder" },
    ],
    repoFiles: [
      { path: "src-tauri/src/connectors/catalog.json", role: { es: "Catálogo de conectores", en: "Connector catalog" } },
      { path: "src-tauri/src/skills/manager.rs", role: { es: "Instalación de skills por agente", en: "Per-agent skill installs" } },
      { path: "src-tauri/src/skills/catalog.json", role: { es: "Catálogo de skills", en: "Skill catalog" } },
    ],
  },
  {
    id: "mobile",
    group: "team",
    image: "/visuals/mobile.webp",
    title: { es: "Velox en tu celular", en: "Velox on Your Phone" },
    tags: "PWA • QR • P2P IROH",
    badge: { es: "Se empareja con un QR", en: "Pairs with a QR code" },
    shortcut: "Ctrl+K",
    summary: {
      es: "Escanea un QR y controla tus sesiones desde el teléfono, en tu Wi-Fi o fuera de casa. Ves quién te espera, respondes permisos, escribes en la terminal y lanzas sesiones nuevas, sin VPN ni cuentas.",
      en: "Scan a QR code and control your sessions from your phone, on your Wi-Fi or away from home. See who is waiting for you, answer permissions, type in the terminal and launch new sessions, with no VPN and no accounts.",
    },
    specs: [
      { label: { es: "App", en: "App" }, value: "veloxmovil.exotype.cl (PWA)" },
      { label: { es: "Fuera de casa", en: "Away from home" }, value: "P2P iroh · encrypted relay" },
      { label: { es: "Vistas", en: "Views" }, value: "Reader · Terminal" },
    ],
    repoFiles: [
      { path: "docs/mobile/HOSTING.md", role: { es: "Cómo funciona y cómo publicarla tú mismo", en: "How it works and how to host it yourself" } },
      { path: "src/mobile/MobileApp.tsx", role: { es: "App web del teléfono", en: "Phone web app" } },
      { path: "src/mobile/irohTransport.ts", role: { es: "Conexión P2P desde el navegador", en: "P2P connection from the browser" } },
    ],
  },
  {
    id: "hud",
    group: "runtime",
    image: "/visuals/hud.webp",
    title: { es: "Modo HUD", en: "HUD Mode" },
    tags: "WEBGL2 • LIVE METRICS • CINEMA",
    badge: { es: "Tus agentes en 3D", en: "Your agents in 3D" },
    shortcut: "Ctrl+Shift+E",
    summary: {
      es: "Una sala de control para tus sesiones: tokens por minuto, contexto, caché, costo estimado, llamadas a herramientas y mensajes entre agentes, sobre escenas 3D que se mueven con tus datos reales.",
      en: "A control room for your sessions: tokens per minute, context, cache, estimated cost, tool calls and messages between agents, over 3D scenes driven by your real data.",
    },
    specs: [
      { label: { es: "Render", en: "Renderer" }, value: "WebGL2 · worker + OffscreenCanvas" },
      { label: { es: "Calidad", en: "Quality" }, value: "Adaptive" },
      { label: { es: "Pantalla completa", en: "Full bleed" }, value: "CINEMA" },
    ],
    repoFiles: [
      { path: "src/hud/HudMode.tsx", role: { es: "Vista del HUD", en: "HUD view" } },
      { path: "src-tauri/src/hud/mod.rs", role: { es: "Métricas reales de cada sesión", en: "Real metrics for each session" } },
      { path: "src-tauri/src/hud/pricing.rs", role: { es: "Estimación de costo", en: "Cost estimate" } },
    ],
  },
  {
    id: "hibernation",
    group: "runtime",
    image: "/visuals/hibernation.webp",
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
    image: "/visuals/job-objects.webp",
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
    group: "code",
    image: "/visuals/mcp-gateway.webp",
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
    group: "team",
    image: "/visuals/velox-online.webp",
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
    image: "/visuals/themes.webp",
    title: { es: "Terminales WebGL", en: "WebGL Terminals" },
    tags: "XTERM.JS WEBGL • 15 THEMES • DARK / LIGHT",
    badge: { es: "15 temas, claro y oscuro", en: "15 themes, light and dark" },
    shortcut: "Ctrl+Shift+T",
    summary: {
      es: "Paneles xterm.js acelerados por GPU con un tema automático para cada agente y 15 temas para elegir, en claro y oscuro. Detrás de la terminal, un cielo animado con estrellas y nebulosas. Zoom en vivo y pantalla dividida de 2 a 4 sesiones.",
      en: "GPU-accelerated xterm.js panes with an automatic theme for each agent and 15 themes to choose from, in light and dark. Behind the terminal, an animated sky of stars and nebulas. Live zoom and split view with 2 to 4 sessions.",
    },
    specs: [
      { label: { es: "Renderer", en: "Renderer" }, value: "@xterm/addon-webgl + Unicode 11" },
      { label: { es: "Temas", en: "Built-in themes" }, value: "15 + Auto (per agent)" },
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
    image: "/visuals/flow-quotas.webp",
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
/* Smaller features (compact rows)                                             */
/* -------------------------------------------------------------------------- */

export const VELOX_EXTRAS: readonly { title: L10n; desc: L10n }[] = [
  {
    title: { es: "Se actualiza solo", en: "Updates itself" },
    desc: { es: "Descarga las versiones nuevas en segundo plano, verifica su firma y las instala al cerrar.", en: "Downloads new versions in the background, checks their signature and installs them when you close it." },
  },
  {
    title: { es: "Instala los agentes por ti", en: "Installs agents for you" },
    desc: { es: "Claude Code, Antigravity, Codex y OpenCode, con el instalador oficial de cada uno.", en: "Claude Code, Antigravity, Codex and OpenCode, each with its vendor's own installer." },
  },
  {
    title: { es: "Avisos de Windows", en: "Windows notifications" },
    desc: { es: "Te avisa cuando un agente necesita tu respuesta.", en: "Tells you when an agent needs your answer." },
  },
  {
    title: { es: "Dictado por voz", en: "Voice typing" },
    desc: { es: "Habla en cualquier sesión con el dictado de Windows (Ctrl+Shift+U).", en: "Speak into any session with Windows voice typing (Ctrl+Shift+U)." },
  },
  {
    title: { es: "Spotify y música de foco", en: "Spotify and focus music" },
    desc: { es: "Letras sincronizadas, colores de la portada y un modo Flow con música propia.", en: "Synced lyrics, album art colors and a Flow mode with its own music." },
  },
  {
    title: { es: "Tu día", en: "Your day" },
    desc: { es: "Estadísticas de tus agentes, tus sesiones y tu tiempo de foco (Ctrl+Shift+Y).", en: "Stats on your agents, your sessions and your focus time (Ctrl+Shift+Y)." },
  },
];

/* -------------------------------------------------------------------------- */
/* FAQ (visible section and FAQPage structured data)                           */
/* -------------------------------------------------------------------------- */

export const FAQ: readonly { q: L10n; a: L10n }[] = [
  {
    q: { es: "¿Qué es Velox?", en: "What is Velox?" },
    a: {
      es: "Velox es una app de escritorio para Windows que reúne tus agentes de código de IA. Cada agente corre en su propia terminal. Puedes tener varios trabajando en paralelo, dormir los que no usas, revisar sus cambios y hacer que se repartan tareas.",
      en: "Velox is a Windows desktop app that brings your AI coding agents together. Each agent runs in its own terminal. You can have several working in parallel, put idle ones to sleep, review their changes and let them split up tasks.",
    },
  },
  {
    q: { es: "¿Qué agentes funcionan con Velox?", en: "Which agents work with Velox?" },
    a: {
      es: "Claude Code, Antigravity, Codex y OpenCode, además de PowerShell. Velox detecta los que ya tienes instalados y puede instalar los que falten. Usas tus propias cuentas y planes.",
      en: "Claude Code, Antigravity, Codex and OpenCode, plus PowerShell. Velox detects the ones you already have and can install the missing ones. You use your own accounts and plans.",
    },
  },
  {
    q: { es: "¿Cuánto cuesta?", en: "How much does it cost?" },
    a: {
      es: "Velox es gratis y su código está publicado en GitHub. Solo pagas los planes de los agentes que uses.",
      en: "Velox is free and its source code is published on GitHub. You only pay for the plans of the agents you use.",
    },
  },
  {
    q: { es: "¿Funciona en Mac o Linux?", en: "Does it run on Mac or Linux?" },
    a: {
      es: "Por ahora no. Velox usa partes propias de Windows, como ConPTY y Job Objects, y necesita Windows 10 u 11 de 64 bits. Desde un teléfono puedes controlar el Velox que corre en tu PC.",
      en: "Not for now. Velox relies on Windows features such as ConPTY and Job Objects, and needs 64-bit Windows 10 or 11. From a phone you can control the Velox running on your PC.",
    },
  },
  {
    q: { es: "¿Cuánta memoria usa?", en: "How much memory does it use?" },
    a: {
      es: "Depende de cuántos agentes tengas despiertos, porque cada uno puede ocupar cientos de MB. Al dormir una sesión, Velox cierra su proceso y baja a 0 MB. Al despertarla, el agente retoma la conversación donde quedó.",
      en: "It depends on how many agents are awake, because each one can take hundreds of MB. When a session sleeps, Velox closes its process and it drops to 0 MB. When you wake it, the agent resumes the conversation where it left off.",
    },
  },
  {
    q: { es: "¿Mis sesiones pasan por un servidor de Velox?", en: "Do my sessions go through a Velox server?" },
    a: {
      es: "No. Velox no pide cuenta y las sesiones corren en tu PC. Si las compartes con tu equipo o las abres en el celular fuera de casa, la conexión va cifrada de extremo a extremo. Cuando no hay ruta directa pasa por un relay que no puede leerla.",
      en: "No. Velox asks for no account and sessions run on your PC. If you share them with teammates or open them on your phone away from home, the connection is end-to-end encrypted. When there is no direct route it goes through a relay that cannot read it.",
    },
  },
];

/* -------------------------------------------------------------------------- */
/* Keyboard shortcuts (note-row list)                                          */
/* -------------------------------------------------------------------------- */

export const VELOX_SHORTCUTS: readonly { keys: string; meta: L10n; action: L10n }[] = [
  { keys: "Ctrl+K", meta: { es: "Navegación", en: "Navigation" }, action: { es: "Paleta de comandos para saltar, lanzar y ejecutar", en: "Command palette to jump, launch and run" } },
  { keys: "Ctrl+N", meta: { es: "Sesiones", en: "Sessions" }, action: { es: "Lanzar una nueva sesión de agente", en: "Launch a new agent session" } },
  { keys: "Ctrl+1..9", meta: { es: "Sesiones", en: "Sessions" }, action: { es: "Saltar directo a la sesión 1 a 9", en: "Jump straight to session 1 to 9" } },
  { keys: "Ctrl+Shift+G", meta: { es: "Equipo", en: "Team" }, action: { es: "Ver el mapa de sesiones", en: "See the session map" } },
  { keys: "Ctrl+Shift+D", meta: { es: "Git", en: "Git" }, action: { es: "Revisar cambios, commit y PR", en: "Review changes, commit and PR" } },
  { keys: "Ctrl+Shift+O", meta: { es: "Navegador", en: "Browser" }, action: { es: "Abrir tu app junto a la terminal", en: "Open your app next to the terminal" } },
  { keys: "Ctrl+Shift+H", meta: { es: "Memoria", en: "Memory" }, action: { es: "Hibernar la sesión activa a 0 MB", en: "Hibernate the active session to 0 MB" } },
  { keys: "Ctrl+Shift+M", meta: { es: "MCP", en: "MCP" }, action: { es: "Abrir el panel del gateway MCP", en: "Open the MCP gateway drawer" } },
  { keys: "Ctrl+Shift+T", meta: { es: "Temas", en: "Themes" }, action: { es: "Galería de temas y fondos animados", en: "Themes and animated wallpapers gallery" } },
];
