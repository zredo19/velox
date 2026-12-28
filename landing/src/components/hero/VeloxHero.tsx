import React, { useEffect, useRef } from "react";
import { MotionHeading } from "@/components/MotionHeading";
import { LusionPillButton } from "@/components/motion/LusionPillButton";
import { useApp } from "@/components/providers";
import { useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { AgentBrandMark, type AgentBrandId } from "@/components/VeloxMarks";
import { GITHUB_RELEASES_URL } from "@/data/velox";
import { prefersReducedMotion } from "@/lib/motion";
import { triggerHeroPulse } from "./HeroAgentsCanvas";

const HERO_AGENTS: { id: AgentBrandId; name: string }[] = [
  { id: "claude", name: "Claude Code" },
  { id: "agy", name: "Antigravity" },
  { id: "codex", name: "Codex" },
  { id: "opencode", name: "OpenCode" },
  { id: "shell", name: "PowerShell" },
];

/**
 * Lusion-style hero: kinetic masked headline on top, a monumental rounded studio
 * window below where the 3D agents (rendered by HeroAgentsCanvas) float, react to
 * the cursor and jump on click. While scrolling out the window sinks at ~half speed
 * and dims as the lavender panel of #approach slides over it.
 */
export const VeloxHero: React.FC<{ webglFallback: boolean }> = ({ webglFallback }) => {
  const { locale } = useApp();
  const es = locale === "es";
  const heroRef = useRef<HTMLElement | null>(null);
  const sceneRef = useRef<HTMLDivElement | null>(null);
  const dimRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const { addFrameListener, addLayoutListener, scrollYRef, viewportRef } = useMotionEngine();

  useEffect(() => {
    if (prefersReducedMotion()) return;
    let heroH = 900;
    let last = -1;
    const offLayout = addLayoutListener(() => {
      heroH = heroRef.current?.offsetHeight || viewportRef.current.h;
    });
    const offFrame = addFrameListener(() => {
      const p = Math.min(1, Math.max(0, scrollYRef.current / Math.max(1, heroH)));
      if (Math.abs(p - last) < 0.0004 && !(p === 1 && last !== 1)) return;
      last = p;
      const eased = p * p * (3 - 2 * p);
      if (sceneRef.current) {
        sceneRef.current.style.transform = `translate3d(0, ${(p * heroH * 0.42).toFixed(1)}px, 0) scale(${(1 - eased * 0.06).toFixed(4)})`;
      }
      if (contentRef.current) {
        contentRef.current.style.transform = `translate3d(0, ${(p * heroH * 0.28).toFixed(1)}px, 0)`;
        contentRef.current.style.opacity = Math.max(0, 1 - p * 1.6).toFixed(3);
      }
      if (dimRef.current) dimRef.current.style.opacity = (eased * 0.55).toFixed(3);
    });
    return () => {
      offLayout();
      offFrame();
    };
  }, [addFrameListener, addLayoutListener, scrollYRef, viewportRef]);

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      triggerHeroPulse();
    }
  };

  return (
    <section ref={heroRef} id="velox-hero" className="vx-hero" aria-labelledby="velox-hero-title">
      <div ref={contentRef} className="vx-hero-top">
        <MotionHeading
          as="h1"
          id="velox-hero-title"
          immediate
          className="vx-hero-title"
          lines={
            es
              ? ["Un escritorio liviano en Rust", "para agentes de IA en paralelo"]
              : ["Lightweight Rust workspace", "for parallel AI coding agents"]
          }
        />
        <div className="vx-hero-aside">
          <p className="vx-hero-lead">
            {es
              ? "Claude Code, Antigravity, Codex y OpenCode en un solo escritorio para Windows. Se reparten el trabajo, revisas sus cambios y los controlas desde el celular."
              : "Claude Code, Antigravity, Codex and OpenCode in one Windows desktop. They split the work, you review their changes and control them from your phone."}
          </p>
          <LusionPillButton
            label={es ? "Descargar Velox" : "Download Velox"}
            href={GITHUB_RELEASES_URL}
            external
            variant="dark"
          />
        </div>
      </div>

      <div ref={sceneRef} className="vx-hero-scene">
        <div
          id="velox-hero-visual"
          className={`vx-hero-visual${webglFallback ? " is-fallback" : ""}`}
          role="button"
          tabIndex={0}
          aria-label={es ? "Agentes 3D de Velox: haz clic para hacerlos saltar" : "Velox 3D agents: click to make them jump"}
          data-cursor={es ? "CLIC ✦" : "CLICK ✦"}
          onClick={() => triggerHeroPulse()}
          onKeyDown={onKey}
        >
          {webglFallback && (
            <div className="vx-hero-fallback" aria-hidden="true">
              {HERO_AGENTS.map((a) => (
                <AgentBrandMark key={a.id} agent={a.id} className="vx-hero-fallback-mark" />
              ))}
            </div>
          )}

          <div className="vx-hero-hud vx-hero-hud--tl" aria-hidden="true">
            <span className="vx-hero-live-dot" />
            {es ? "5 agentes · 1 workspace" : "5 agents · 1 workspace"}
          </div>
          <div className="vx-hero-hud vx-hero-hud--tr" aria-hidden="true">
            Rust · ConPTY · MCP 43111
          </div>

          <ul className="vx-hero-agents" aria-label={es ? "Agentes soportados" : "Supported agents"}>
            {HERO_AGENTS.map((a) => (
              <li key={a.id}>
                <AgentBrandMark agent={a.id} className="vx-hero-agent-mark" />
                <span>{a.name}</span>
              </li>
            ))}
          </ul>

          <div className="vx-hero-hint" aria-hidden="true">
            {es ? "Clic para alborotarlos" : "Click to stir them up"}
          </div>
        </div>
      </div>

      <div ref={dimRef} className="vx-hero-dim" aria-hidden="true" />

      <div className="vx-hero-crossbar" aria-hidden="true">
        <span className="vx-cross" />
        <span className="vx-cross" />
        <span className="vx-hero-scroll-cue">{es ? "Scroll para explorar" : "Scroll to explore"}</span>
        <span className="vx-cross" />
        <span className="vx-cross" />
      </div>
    </section>
  );
};
