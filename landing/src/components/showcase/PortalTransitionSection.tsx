
import React, { useEffect, useRef } from "react";
import { MotionHeading } from "@/components/MotionHeading";
import type { Locale } from "@/components/providers";
import { prefersReducedMotion } from "@/lib/motion";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";

interface PortalTransitionSectionProps {
  locale: Locale;
}

/**
 * Lusion `#home-goal` inspired scroll-pinned 3D transition into Noche Santiaguina.
 *  1. Editorial Vision Prelude (`Donde las ideas de IA se vuelven sistemas reales`)
 *  2. Scroll-scrubbed sticky 3D portal where Three.js glowing crimson hexagonal rings
 *     fly past the camera while 3 monumental typographic beats zoom forward in depth,
 *     crossfading seamlessly from warm editorial paper (`#f6f3ee`) to `#08090d`.
 */
export const PortalTransitionSection: React.FC<PortalTransitionSectionProps> = ({
  locale,
}) => {
  const { scrollYRef, viewportRef, addFrameListener, addLayoutListener } = useMotionEngine();
  const portalRef = useRef<HTMLDivElement | null>(null);
  const veilRef = useRef<HTMLDivElement | null>(null);
  const beat1Ref = useRef<HTMLDivElement | null>(null);
  const beat2Ref = useRef<HTMLDivElement | null>(null);
  const beat3Ref = useRef<HTMLDivElement | null>(null);
  const meterRef = useRef<HTMLSpanElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const reduced = prefersReducedMotion();

    if (reduced) {
      if (veilRef.current) veilRef.current.style.opacity = "0.96";
      if (beat3Ref.current) {
        beat3Ref.current.style.opacity = "1";
        beat3Ref.current.style.transform = "scale(1)";
      }
      return;
    }

    const evalBeat = (
      el: HTMLDivElement | null,
      progress: number,
      start: number,
      peak: number,
      end: number
    ) => {
      if (!el) return;
      if (progress <= start || progress >= end) {
        el.style.opacity = "0";
        el.style.transform =
          progress <= start
            ? "translate3d(0, 36px, 0) scale(0.74)"
            : "translate3d(0, -24px, 0) scale(1.38)";
        return;
      }

      const local =
        progress < peak
          ? (progress - start) / Math.max(0.01, peak - start)
          : 1 - (progress - peak) / Math.max(0.01, end - peak);

      const smoothAlpha = Math.sin(Math.min(1, Math.max(0, local)) * (Math.PI / 2));
      const spanProg = (progress - start) / Math.max(0.01, end - start);
      const scale = 0.78 + spanProg * 0.52;
      const yShift = (0.5 - spanProg) * 44;

      el.style.opacity = smoothAlpha.toFixed(3);
      el.style.transform = `translate3d(0, ${yShift.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    };

    let docTop = 0;
    let height = 1;
    let lastProgress = -1;
    const offLayout = addLayoutListener(() => {
      const r = docRect(portalRef.current);
      if (r) {
        docTop = r.top;
        height = r.height;
      }
    });

    const tick = () => {
      const el = portalRef.current;
      if (el) {
        const vh = viewportRef.current.h;
        const maxTravel = Math.max(1, height - vh);
        const progress = Math.min(1, Math.max(0, (scrollYRef.current - docTop) / maxTravel));
        if (progress === lastProgress) return;
        lastProgress = progress;

        // Crossfade dark obsidian veil rapidly to full #08090d so the tunnel stays deep black (zero grey wash)
        const veilLinear = Math.min(1, Math.max(0, progress * 3.4));
        const veilAlpha = veilLinear * veilLinear * (3 - 2 * veilLinear);
        if (veilRef.current) {
          veilRef.current.style.opacity = veilAlpha.toFixed(3);
        }

        evalBeat(beat1Ref.current, progress, 0.04, 0.22, 0.44);
        evalBeat(beat2Ref.current, progress, 0.34, 0.54, 0.75);
        evalBeat(beat3Ref.current, progress, 0.64, 0.84, 1.05);

        if (meterRef.current) {
          meterRef.current.textContent = `${String(Math.round(progress * 100)).padStart(3, "0")}%`;
        }
        if (barRef.current) {
          barRef.current.style.transform = `scaleX(${Math.max(0.02, progress).toFixed(4)})`;
        }
      }
    };

    const offFrame = addFrameListener(tick);
    return () => {
      offLayout();
      offFrame();
    };
  }, [addFrameListener, addLayoutListener, scrollYRef, viewportRef]);

  return (
    <section className="portal-wrapper" aria-label={locale === "es" ? "Transición de arquitectura" : "Architecture transition"}>
      {/* 1. Monumental Editorial Vision Prelude (mirrors Lusion #home-goal-context) */}
      <div className="kinetic-section vision-prelude">
        <div className="vision-prelude-grid">
          <div className="vision-prelude-title-col">
            <span className="eyebrow text-[var(--accent)]">
              {locale === "es"
                ? "01 · ARQUITECTURA"
                : "01 · ARCHITECTURE"}
            </span>
            <MotionHeading
              className="vision-prelude-title"
              lines={
                locale === "es"
                  ? ["Donde tus agentes", "dejan de pelear", "por la RAM."]
                  : ["Where your agents", "stop fighting", "over RAM."]
              }
            />
          </div>

          <div className="vision-prelude-copy-col">
            <p className="vision-prelude-p">
              {locale === "es"
                ? "Cada CLI corre en su propio ConPTY, dentro de un Job Object de Windows que se lleva todo el árbol de procesos al cerrar. Los servidores MCP se comparten tras un solo gateway en Rust y duermen a 0 MB hasta que un agente los llama."
                : "Every CLI runs in its own ConPTY, inside a Windows Job Object that takes the whole process tree with it on close. MCP servers are shared behind one Rust gateway and sleep at 0 MB until an agent calls them."}
            </p>
            <p className="vision-prelude-p vision-prelude-p--muted">
              {locale === "es"
                ? "Rust + Tauri v2 · portable-pty · Axum 0.8 + Tokio · React 19 · xterm.js WebGL"
                : "Rust + Tauri v2 · portable-pty · Axum 0.8 + Tokio · React 19 · xterm.js WebGL"}
            </p>
          </div>
        </div>
      </div>

      {/* 2. Scroll-Pinned 3D Tunnel Portal (transparent center -> Three.js 3D hexagonal rings!) */}
      <div id="portal" ref={portalRef} className="portal-track">
        <div className="portal-sticky">
          {/* Progressive obsidian backdrop fading smoothly into #experience (#08090d) */}
          <div ref={veilRef} className="portal-obsidian-veil" aria-hidden="true" />

          {/* Corner architectural registration marks */}
          <div className="portal-hud-corners" aria-hidden="true">
            <span className="portal-corner-plus portal-corner-plus--tl" />
            <span className="portal-corner-plus portal-corner-plus--tr" />
            <span className="portal-corner-plus portal-corner-plus--bl" />
            <span className="portal-corner-plus portal-corner-plus--br" />
          </div>

          {/* 3 Zooming Perspective Beats */}
          <div className="portal-beats">
            <div ref={beat1Ref} className="portal-beat">
              <span className="portal-beat-kicker">01 / CONPTY + JOB OBJECT</span>
              <span className="portal-beat-text">
                {locale === "es" ? "UNA PESTAÑA" : "ONE TAB"}
              </span>
            </div>

            <div ref={beat2Ref} className="portal-beat">
              <span className="portal-beat-kicker">02 / 127.0.0.1:43111</span>
              <span className="portal-beat-text">
                {locale === "es" ? "UN GATEWAY MCP" : "ONE MCP GATEWAY"}
              </span>
            </div>

            <div ref={beat3Ref} className="portal-beat">
              <span className="portal-beat-kicker">{locale === "es" ? "03 / HIBERNACIÓN LAZY" : "03 / LAZY HIBERNATION"}</span>
              <span className="portal-beat-text portal-beat-text--accent">
                {locale === "es" ? "CERO MB" : "ZERO MB"}
              </span>
            </div>
          </div>

          {/* Bottom live scroll depth bar */}
          <div className="portal-depth-hud" aria-hidden="true">
            <span>
              {locale === "es" ? "PROFUNDIDAD DE SCROLL" : "SCROLL DEPTH"}
            </span>
            <div className="portal-depth-track">
              <div ref={barRef} className="portal-depth-fill" />
            </div>
            <span ref={meterRef}>000%</span>
          </div>
        </div>
      </div>
    </section>
  );
};
