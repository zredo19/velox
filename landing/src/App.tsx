import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { AppProviders, useApp } from "@/components/providers";
import { FloatingPillHeader } from "@/components/FloatingPillHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { MotionHeading } from "@/components/MotionHeading";
import { AnimatedNumber } from "@/components/easyui/AnimatedNumber";
import { LusionWebGLStage } from "@/components/motion/LusionWebGLStage";
import { LusionPillButton } from "@/components/motion/LusionPillButton";
import { CrosshairDivider } from "@/components/motion/CrosshairDivider";
import { ScrambleText } from "@/components/motion/ScrambleText";
import { ScrollHighlightText } from "@/components/motion/ScrollHighlightText";
import { RevealText } from "@/components/motion/RevealText";
import { useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { ReelThumb, ReelTrack } from "@/components/showcase/ReelShowcase";
import { ModuleCard } from "@/components/showcase/ModuleCard";
import { PortalTransitionSection } from "@/components/showcase/PortalTransitionSection";
import { HeroAgentsCanvas } from "@/components/hero/HeroAgentsCanvas";
import { VeloxHero } from "@/components/hero/VeloxHero";
import { ModuleDetailModal } from "@/components/ModuleDetailModal";
import { AgentBrandMark } from "@/components/VeloxMarks";
import {
  GITHUB_BLOB_BASE,
  GITHUB_RELEASES_URL,
  GITHUB_REPO_URL,
  SUPPORTED_AGENTS,
  VELOX_MODULES,
  VELOX_SHORTCUTS,
  type ModuleGroup,
  type VeloxModule,
} from "@/data/velox";

type ModuleFilter = "all" | ModuleGroup;

const CapabilityCard: React.FC<{ index: string; title: string; items: readonly string[] }> = ({
  index,
  title,
  items,
}) => {
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse") return;
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--cap-x", `${(((e.clientX - rect.left) / Math.max(1, rect.width)) * 100).toFixed(1)}%`);
    el.style.setProperty("--cap-y", `${(((e.clientY - rect.top) / Math.max(1, rect.height)) * 100).toFixed(1)}%`);
  };
  return (
    <div onPointerMove={onMove} className="capability-card">
      <div className="capability-card-head">
        <span className="capability-card-index">{index}</span>
        <span className="capability-card-dot" aria-hidden="true" />
      </div>
      <h3 className="capability-card-title">{title}</h3>
      <ul className="capability-card-list">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
};

const ShortcutRow: React.FC<{ index: number; keys: string; meta: string; title: string }> = ({
  index,
  keys,
  meta,
  title,
}) => {
  const [tick, setTick] = useState(0);
  return (
    <div className="note-row-v3 vx-shortcut-row" onPointerEnter={() => setTick((v) => v + 1)}>
      <span className="note-row-num">0{index + 1}</span>
      <div className="note-row-body">
        <span className="note-row-meta">
          <ScrambleText text={meta} triggerKey={tick} />
        </span>
        <div className="note-row-title-wrap">
          <span className="note-row-push-arrow" aria-hidden="true">
            <ArrowRight className="h-5 w-5" />
          </span>
          <h3 className="note-row-title">{title}</h3>
        </div>
      </div>
      <kbd className="vx-kbd">{keys}</kbd>
    </div>
  );
};

function Page() {
  const { locale } = useApp();
  const es = locale === "es";
  const { markLayoutDirty } = useMotionEngine();
  const [filter, setFilter] = useState<ModuleFilter>("all");
  const [webglFallback, setWebglFallback] = useState(false);
  const [selected, setSelected] = useState<VeloxModule | null>(null);
  const groupSep = es ? "." : ",";
  const decSep = es ? "," : ".";

  useEffect(() => {
    markLayoutDirty();
  }, [filter, locale, markLayoutDirty]);

  const modules = useMemo(
    () => (filter === "all" ? VELOX_MODULES : VELOX_MODULES.filter((m) => m.group === filter)),
    [filter],
  );

  const handleFallback = useCallback(() => setWebglFallback(true), []);

  return (
    <div className="cloud-site vx-site">
      <a href="#main-content" className="skip-link">
        {es ? "Ir al contenido principal" : "Skip to main content"}
      </a>

      {/* z 0: hero agents · z 1: fluid cursor · z 2: ribbon, reel, cards, portal · z 3: copy */}
      <HeroAgentsCanvas anchorId="velox-hero-visual" sectionId="velox-hero" onFallback={handleFallback} />
      <LusionWebGLStage />
      <FloatingPillHeader />

      <main id="main-content" className="home-page" data-scroll-motion="">
        <VeloxHero webglFallback={webglFallback} />

        {/* ACT 2A: statement + reel thumbnail wrapped by the ribbon */}
        <section id="approach" className="kinetic-section approach-section" aria-labelledby="approach-title">
          <CrosshairDivider label={es ? "Velox · Runtime nativo" : "Velox · Native runtime"} />

          <div className="lusion-grid">
            <div className="approach-headline-wrap">
              <MotionHeading
                id="approach-title"
                className="approach-headline"
                lines={es ? ["Cero bloat,", "velocidad total"] : ["Zero bloat,", "full velocity"]}
              />
            </div>

            <div className="approach-stage-col">
              <ReelThumb locale={locale} />
            </div>

            <div id="reel-copy" className="approach-copy-col">
              <RevealText
                className="approach-lead"
                text={
                  es
                    ? "Velox reemplaza las pesadas terminales de agentes hechas en Electron por un runtime nativo en Rust y Tauri v2. Lanza cada perfil de CLI con un clic, limita el scrollback a un buffer circular de 2 MB y deja las pestañas dormidas y los backends MCP en 0 MB hasta que los toques."
                    : "Velox replaces heavy Electron agent terminals with a native Rust and Tauri v2 runtime. Launch every CLI profile in one click, cap scrollback to a 2 MB ring buffer, and keep sleeping tabs and MCP backends at 0 MB until you touch them."
                }
              />
              <div className="approach-actions">
                <LusionPillButton label={es ? "Ver módulos" : "Explore modules"} href="#modules" variant="light" />
                <LusionPillButton
                  label={es ? "Velox en GitHub" : "Velox on GitHub"}
                  href={GITHUB_REPO_URL}
                  external
                  variant="dark"
                />
              </div>
            </div>
          </div>
        </section>

        {/* ACT 2B: the thumbnail stretches into the pinned reel stage */}
        <ReelTrack locale={locale} />

        {/* ACT 3: core modules as Lusion featured cards */}
        <section id="modules" className="kinetic-section gallery-section" aria-labelledby="modules-title">
          <div className="gallery-header">
            <div className="gallery-title-block">
              <MotionHeading
                id="modules-title"
                className="gallery-title"
                split="chars"
                lines={es ? ["Módulos", "del núcleo"] : ["Core", "Modules"]}
              />
            </div>

            <div className="gallery-meta-block">
              <RevealText
                className="gallery-disclaimer"
                stagger={22}
                delay={180}
                text={
                  es
                    ? "Seis piezas de ingeniería en Rust que mantienen a tus agentes rápidos, aislados y a 0 MB cuando duermen."
                    : "Six pieces of Rust engineering that keep your agents fast, isolated and at 0 MB while they sleep."
                }
              />
              <div className="gallery-filters" role="tablist" aria-label={es ? "Filtrar módulos" : "Filter modules"}>
                {(
                  [
                    { id: "all", label: es ? "Todos (6)" : "All (6)" },
                    { id: "runtime", label: es ? "Runtime & UI" : "Runtime & UI" },
                    { id: "mcp", label: es ? "MCP & Equipo" : "MCP & Team" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === item.id}
                    onClick={() => setFilter(item.id)}
                    className={`gallery-filter-pill ${filter === item.id ? "is-active" : ""}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="work-gallery-grid">
            {modules.map((m, idx) => (
              <ModuleCard key={m.id} module={m} locale={locale} index={idx} onOpen={setSelected} />
            ))}
          </div>

          <div id="agents" className="archive-strip">
            <div className="archive-strip-header">
              <span className="eyebrow">
                {es ? "Agentes soportados · se detectan solos en el PATH" : "Supported agents · auto-discovered on PATH"}
              </span>
              <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-[var(--muted)]">01 — 05</span>
            </div>
            <div className="archive-list">
              {SUPPORTED_AGENTS.map((agent, idx) => (
                <div key={agent.id} className="archive-row vx-agent-row">
                  <span className="archive-row-num">0{idx + 1}</span>
                  <div className="archive-row-main">
                    <span className="archive-row-arrow" aria-hidden="true">
                      <ArrowRight className="h-4 w-4" />
                    </span>
                    <AgentBrandMark agent={agent.id} lightSurface className="vx-agent-row-mark" />
                    <span className="archive-row-title">{agent.name}</span>
                  </div>
                  <span className="archive-row-desc">
                    <code>{agent.cli}</code> · {agent.note[locale]}
                  </span>
                  <ArrowUpRight className="archive-row-ext h-4 w-4" aria-hidden="true" />
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ACT 4A: vision prelude + scroll-pinned portal tunnel */}
        <PortalTransitionSection locale={locale} />

        {/* ACT 4B: plum night band — metrics, how it works, stack */}
        <section id="experience" className="kinetic-section dark-band-section" aria-labelledby="experience-title">
          <CrosshairDivider
            dark
            label={es ? "02 · Rendimiento, flujo y stack" : "02 · Performance, flow & stack"}
          />

          <div className="dark-band-header">
            <div>
              <MotionHeading
                id="experience-title"
                className="dark-band-title"
                lines={es ? ["Hecho para", "correr todo el día."] : ["Built to run", "all day long."]}
              />
            </div>
            <div className="dark-band-intro">
              <p>
                {es
                  ? "Un IDE con varias pestañas de agentes se come más de 2 GB. Velox mantiene app, PTYs y MCP compartidos en un working set plano, y despierta cada sesión solo cuando la necesitas."
                  : "A multi-tab agent IDE easily eats 2 GB+. Velox keeps the app, PTYs and shared MCP in one flat working set and wakes each session only when you need it."}
              </p>
              <div className="mt-6">
                <LusionPillButton
                  label={es ? "Descargar para Windows" : "Download for Windows"}
                  href={GITHUB_RELEASES_URL}
                  external
                  variant="glass"
                />
              </div>
            </div>
          </div>

          <div className="impact-metrics-grid">
            <div className="impact-metric">
              <div className="impact-metric-val">
                <AnimatedNumber value={42} suffix=" MB" groupSeparator={groupSep} decimalSeparator={decSep} className="!text-white" accentSuffix />
              </div>
              <div className="impact-metric-label">
                {es ? "Working set total con 5 sesiones abiertas" : "Total working set with 5 sessions open"}
              </div>
            </div>
            <div className="impact-metric">
              <div className="impact-metric-val">
                <AnimatedNumber value={0} suffix=" MB" groupSeparator={groupSep} decimalSeparator={decSep} className="!text-white" accentSuffix />
              </div>
              <div className="impact-metric-label">
                {es ? "Por pestaña dormida y por backend MCP inactivo" : "Per sleeping tab and per idle MCP backend"}
              </div>
            </div>
            <div className="impact-metric">
              <div className="impact-metric-val">
                <AnimatedNumber value={2} suffix=" MB" groupSeparator={groupSep} decimalSeparator={decSep} className="!text-white" accentSuffix />
              </div>
              <div className="impact-metric-label">
                {es ? "Tope fijo de scrollback por panel (ring buffer)" : "Fixed scrollback cap per pane (ring buffer)"}
              </div>
            </div>
            <div className="impact-metric">
              <div className="impact-metric-val">
                <AnimatedNumber value={120} suffix=" Hz" groupSeparator={groupSep} decimalSeparator={decSep} className="!text-white" accentSuffix />
              </div>
              <div className="impact-metric-label">
                {es ? "Terminales xterm.js renderizadas en GPU" : "GPU-rendered xterm.js terminals"}
              </div>
            </div>
          </div>

          <div className="experience-grid-v3">
            {[
              {
                badge: es ? "Paso 01 · Instala" : "Step 01 · Install",
                period: "Windows 10/11",
                title: es ? "Un binario nativo" : "One native binary",
                role: "Rust · Tauri v2",
                summary: es
                  ? "Descarga el release o compílalo con pnpm tauri build. Al primer arranque Velox registra el MCP velox-team y deja la CLI velox lista en cada pestaña."
                  : "Grab the release or build it with pnpm tauri build. On first launch Velox registers the velox-team MCP and puts the velox CLI in every tab.",
                kpis: [
                  ["42 MB", es ? "Footprint" : "Footprint"],
                  ["0 deps", "Electron"],
                  ["1 clic", es ? "Por perfil" : "Per profile"],
                ],
                links: [[es ? "Releases" : "Releases", GITHUB_RELEASES_URL]],
              },
              {
                badge: es ? "Paso 02 · Descubre" : "Step 02 · Discover",
                period: es ? "Primer arranque" : "First launch",
                title: es ? "Todos tus perfiles" : "Every profile",
                role: "Claude · AGY · Codex · OpenCode",
                summary: es
                  ? "Detecta cada CLI del PATH, cada carpeta ~/.claude-* y cada cuenta de Antigravity, con medidores de cuota por cuenta en la barra de título."
                  : "Discovers every CLI on PATH, every ~/.claude-* folder and every Antigravity account, with per-account quota meters in the title bar.",
                kpis: [
                  ["5", es ? "Agentes" : "Agents"],
                  ["6 s", es ? "Telemetría" : "Telemetry"],
                  ["Ctrl+N", es ? "Lanzar" : "Launch"],
                ],
                links: [[es ? "Arquitectura" : "Architecture", `${GITHUB_BLOB_BASE}docs/ARCHITECTURE.md`]],
              },
              {
                badge: es ? "Paso 03 · Orquesta" : "Step 03 · Orchestrate",
                period: "velox-team MCP",
                title: es ? "Agentes que se hablan" : "Agents that talk",
                role: "velox list · msg · read",
                summary: es
                  ? "Tus agentes se mandan tareas entre pestañas con la CLI o el MCP integrado, y con Velox Online compartes sesiones con tu equipo por P2P cifrado."
                  : "Your agents hand off tasks across tabs through the CLI or the built-in MCP, and Velox Online shares sessions with teammates over encrypted P2P.",
                kpis: [
                  ["0,4 ms", es ? "Mensaje local" : "Local message"],
                  ["E2EE", "QUIC + TLS 1.3"],
                  ["opt-in", es ? "Control total" : "Full control"],
                ],
                links: [["Velox Online", `${GITHUB_BLOB_BASE}docs/online/SETUP.md`]],
              },
            ].map((card) => (
              <article key={card.title} className="experience-card-v3">
                <div>
                  <div className="experience-card-top">
                    <span className="experience-badge">{card.badge}</span>
                    <span className="experience-period">{card.period}</span>
                  </div>
                  <h3 className="experience-company">{card.title}</h3>
                  <div className="experience-role">{card.role}</div>
                  <p className="experience-summary">{card.summary}</p>
                </div>
                <div className="experience-bottom">
                  <div className="experience-kpis">
                    {card.kpis.map(([v, l]) => (
                      <div key={l}>
                        <div className="experience-kpi-val">{v}</div>
                        <div className="experience-kpi-lbl">{l}</div>
                      </div>
                    ))}
                  </div>
                  <div className="experience-links">
                    {card.links.map(([label, href]) => (
                      <a key={href} href={href} target="_blank" rel="noreferrer">
                        {label} ↗
                      </a>
                    ))}
                  </div>
                </div>
              </article>
            ))}
          </div>

          <div className="capabilities-wrap">
            <div className="capabilities-head">
              <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-[var(--orchid)]">
                {es ? "Stack & capacidades" : "Stack & capabilities"}
              </span>
              <h3 className="capabilities-heading">
                {es ? "Del kernel de Windows a tu agente." : "From the Windows kernel to your agent."}
              </h3>
            </div>
            <div className="capabilities-grid">
              <CapabilityCard
                index="01"
                title={es ? "Runtime nativo" : "Native runtime"}
                items={["Rust + Tauri v2", "portable-pty 0.9 (ConPTY)", "Win32 Job Objects", "Axum 0.8 + Tokio", "sysinfo telemetry"]}
              />
              <CapabilityCard
                index="02"
                title={es ? "Agentes & MCP" : "Agents & MCP"}
                items={["Claude Code · Antigravity", "Codex · OpenCode · pwsh", "MCP gateway 127.0.0.1:43111", "velox-team MCP + CLI", "P2P iroh · QUIC + TLS 1.3"]}
              />
              <CapabilityCard
                index="03"
                title={es ? "Interfaz" : "Interface"}
                items={["React 19 + TypeScript", "xterm.js WebGL · Unicode 11", es ? "12 temas · claro y oscuro" : "12 themes · dark & light", es ? "Paleta Ctrl+K" : "Ctrl+K palette", es ? "Medidores de cuota" : "Quota meters"]}
              />
            </div>
          </div>
        </section>

        {/* ACT 5: keyboard shortcuts as Lusion note rows */}
        <section id="shortcuts" className="kinetic-section notes-section-v3" aria-labelledby="shortcuts-title">
          <div className="notes-header-v3">
            <div>
              <span className="eyebrow text-[var(--accent)]">{es ? "03 / atajos de teclado" : "03 / keyboard shortcuts"}</span>
              <MotionHeading
                id="shortcuts-title"
                className="notes-title-v3"
                lines={es ? ["Todo a un", "atajo de distancia."] : ["Everything one", "shortcut away."]}
              />
            </div>
            <LusionPillButton
              label={es ? "Leer la arquitectura" : "Read the architecture"}
              href={`${GITHUB_BLOB_BASE}docs/ARCHITECTURE.md`}
              external
              variant="light"
            />
          </div>
          <div className="notes-list-v3">
            {VELOX_SHORTCUTS.map((s, idx) => (
              <ShortcutRow key={s.keys} index={idx} keys={s.keys} meta={s.meta[locale]} title={s.action[locale]} />
            ))}
          </div>
        </section>

        {/* Principle strip with scroll-scrubbed word illumination */}
        <section id="about" className="kinetic-section about-section-v3" aria-labelledby="about-title">
          <div className="about-grid-v3">
            <div>
              <span className="eyebrow text-[var(--accent)]">{es ? "04 / principio" : "04 / principle"}</span>
              <MotionHeading
                id="about-title"
                className="about-title-v3"
                lines={es ? ["El agente trabaja.", "Velox se aparta."] : ["The agent works.", "Velox gets out of the way."]}
              />
            </div>
            <div className="about-copy-v3">
              <ScrollHighlightText
                text={
                  es
                    ? "Los agentes de código ya son buenos; lo que se interpone son las terminales pesadas, los procesos huérfanos y diez servidores MCP duplicados comiéndose la RAM."
                    : "Coding agents are already good; what gets in the way are heavy terminals, orphaned processes and ten duplicated MCP servers eating your RAM."
                }
              />
              <ScrollHighlightText
                text={
                  es
                    ? "Velox es la capa delgada que faltaba: un escritorio nativo que lanza, duerme, aísla y conecta a tus agentes, y después no estorba."
                    : "Velox is the thin layer that was missing: a native desktop that launches, sleeps, isolates and connects your agents, and then stays out of the way."
                }
              />
              <div className="mt-7 flex flex-wrap items-center gap-6 font-mono text-[12px]">
                <a className="text-link" href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">
                  github <span aria-hidden="true">↗</span>
                </a>
                <a className="text-link" href={GITHUB_RELEASES_URL} target="_blank" rel="noreferrer">
                  releases <span aria-hidden="true">↗</span>
                </a>
                <a className="text-link" href={`${GITHUB_BLOB_BASE}docs/ARCHITECTURE.md`} target="_blank" rel="noreferrer">
                  {es ? "arquitectura" : "architecture"} <span aria-hidden="true">↗</span>
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />

      <ModuleDetailModal module={selected} locale={locale} onClose={() => setSelected(null)} />
    </div>
  );
}

export function App() {
  return (
    <AppProviders>
      <Page />
    </AppProviders>
  );
}

export default App;
