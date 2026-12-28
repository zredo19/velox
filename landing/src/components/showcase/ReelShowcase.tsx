
import React, { useEffect, useRef, useState } from "react";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { REEL_SLIDE_EVENT, REEL_SLIDES } from "@/components/showcase/reel-slides";
import type { Locale } from "@/components/providers";
import { prefersReducedMotion } from "@/lib/motion";

/**
 * Placeholder for the duotone reel thumbnail in the approach section.
 * WebGL draws the image here and later flies it into the stage below;
 * the <img> is only the no-WebGL fallback.
 */
export const ReelThumb: React.FC<{ locale: Locale }> = ({ locale }) => (
  <figure className="reel-thumb-wrap">
    <div id="reel-thumb" className="reel-thumb">
      <img
        className="reel-fallback"
        src={REEL_SLIDES[0].src}
        alt={
          locale === "es"
            ? "Velox con Claude Code y Codex en pantalla dividida y la lista de sesiones"
            : "Velox with Claude Code and Codex in split view and the session list"
        }
        width={1920}
        height={960}
        loading="lazy"
      />
    </div>
    <figcaption className="reel-thumb-caption">
      <span>{locale === "es" ? "Interfaz actual · datos de ejemplo" : "Current UI · sample data"}</span>
      <span>Windows 11 · Rust · Tauri v2</span>
    </figcaption>
  </figure>
);

/**
 * Lusion `#home-reel-container`: the pinned 2:1 stage the thumbnail flies into.
 * The frame itself stays transparent while WebGL draws; DOM only carries the
 * "VER ▶ CASO" overlay (linked to the slide on screen), the HUD and the crosses.
 */
export const ReelTrack: React.FC<{ locale: Locale }> = ({ locale }) => {
  const trackRef = useRef<HTMLElement | null>(null);
  const crossRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const { scrollYRef, viewportRef, addFrameListener, addLayoutListener } = useMotionEngine();
  const [slide, setSlide] = useState(0);

  useEffect(() => {
    const onSlide = (e: Event) => setSlide(Number((e as CustomEvent<number>).detail) || 0);
    window.addEventListener(REEL_SLIDE_EVENT, onSlide);
    return () => window.removeEventListener(REEL_SLIDE_EVENT, onSlide);
  }, []);

  useEffect(() => {
    const reduced = prefersReducedMotion();
    let top = 0;
    let height = 1;
    let last = -1;
    const offLayout = addLayoutListener(() => {
      const r = docRect(trackRef.current);
      if (r) {
        top = r.top;
        height = r.height;
      }
    });
    const offFrame = addFrameListener(() => {
      const vh = viewportRef.current.h;
      const rTop = top - scrollYRef.current;
      if (rTop + height < -100 || rTop > vh + 100) return;
      // 0 when the track enters from below, 1 once it has been pinned for a while
      const p = reduced ? 1 : Math.min(1, Math.max(0, (vh - rTop) / (vh + height * 0.45)));
      if (Math.abs(p - last) < 0.0005) return;
      last = p;
      crossRefs.current.forEach((el, i) => {
        if (!el) return;
        const col = i % 5;
        const local = Math.min(1, Math.max(0, p * 1.9 - col * 0.1 - (i >= 5 ? 0.12 : 0)));
        const e = local < 0.5 ? 4 * local ** 3 : 1 - (-2 * local + 2) ** 3 / 2;
        el.style.transform = `scale(${e.toFixed(4)}) rotate(${(e * 180).toFixed(2)}deg)`;
      });
    });
    return () => {
      offLayout();
      offFrame();
    };
  }, [addFrameListener, addLayoutListener, scrollYRef, viewportRef]);

  const current = REEL_SLIDES[slide] ?? REEL_SLIDES[0];

  return (
    <section
      id="reel-track"
      ref={trackRef}
      className="reel-track"
      aria-label={locale === "es" ? "Reel de Velox" : "Velox reel"}
    >
      <div className="reel-sticky">
        <div className="reel-cross-row is-top" aria-hidden="true">
          {Array.from({ length: 5 }).map((_, i) => (
            <span key={`t${i}`} ref={(el) => void (crossRefs.current[i] = el)} className="reel-cross" />
          ))}
        </div>

        <div id="reel-frame" className="reel-frame-v2" data-slide="0">
          <img
            className="reel-fallback"
            src={REEL_SLIDES[0].src}
            alt=""
            width={1920}
            height={960}
            loading="lazy"
          />

          <div className="reel-hud">
            <span className="reel-hud-chip">
              <span className="reel-hud-dot" aria-hidden="true" />
              {locale === "es" ? "Interfaz actual · datos de ejemplo" : "Current UI · sample data"}
            </span>
            <span className="reel-hud-meta">
              {String(slide + 1).padStart(2, "0")} / {String(REEL_SLIDES.length).padStart(2, "0")}
            </span>
          </div>

          <div className="reel-play">
            <span className="reel-play-word is-left">{locale === "es" ? "Ver" : "Watch"}</span>
            <a
              href={current.href}
              target="_blank"
              rel="noreferrer"
              className="reel-play-btn"
              data-cursor={locale === "es" ? "VER EN GITHUB ↗" : "OPEN GITHUB ↗"}
              aria-label={current.caption[locale]}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 5.5v13l11-6.5z" fill="currentColor" />
              </svg>
            </a>
            <span className="reel-play-word is-right">Demo</span>
          </div>

          <div className="reel-captions" aria-live="off">
            {REEL_SLIDES.map((s, i) => (
              <span key={s.src} className="reel-caption" data-index={i}>
                <span className="reel-caption-num">0{i + 1}</span>
                {s.caption[locale]}
              </span>
            ))}
          </div>
        </div>

        <div className="reel-cross-row is-bottom" aria-hidden="true">
          {Array.from({ length: 5 }).map((_, i) => (
            <span key={`b${i}`} ref={(el) => void (crossRefs.current[5 + i] = el)} className="reel-cross" />
          ))}
        </div>
      </div>
    </section>
  );
};
