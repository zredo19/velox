
import React, { useEffect, useMemo, useRef } from "react";
import { ArrowRight } from "lucide-react";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import {
  ScalarDynamics,
  clamp,
  easeExpoInOut,
  easeExpoOut,
  easeLusion,
  fit,
  saturate,
} from "@/lib/second-order-dynamics";
import { prefersReducedMotion } from "@/lib/motion";
import type { VeloxModule } from "@/data/velox";
import type { Locale } from "@/components/providers";

const TEXT_STAGGER = 20;
const LETTER_PER_SECOND = 42;
const MAX_RAND_LETTER_COUNT = 5;

interface ModuleCardProps {
  module: VeloxModule;
  locale: Locale;
  index: number;
  onOpen: (module: VeloxModule) => void;
}

/**
 * Lusion `.project-item` exact editorial showcase card:
 *  - Image cards render in the shared WebGL stage (LusionWebGLStage) with SDF mask expansion,
 *    lateral fan-in + rotation, scroll barrel warp, SecondOrderDynamics spring zoom, kinetic
 *    micro-pulse, and 8-step 3D depth parallax — sitting cleanly above the z-index 1 fluid cursor.
 *  - Synthetic HTML cards (winhands, consultas-pmo) mirror the exact same SecondOrderDynamics
 *    reveal, lateral swing, rotation, and inertial 3D hover tilt in the shared frame loop.
 *  - Footer runs Lusion's exact progressive ASCII scramble (`project-item-line-1`) and 4-copy
 *    rolling slot-machine title columns with cosine bell-curve stagger + per-letter hover
 *    accordion wave (`project-item-line-2`) + sliding arrow icon.
 */
export const ModuleCard: React.FC<ModuleCardProps> = ({ module, locale, index, onOpen }) => {
  const itemRef = useRef<HTMLAnchorElement | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const htmlStageRef = useRef<HTMLDivElement | null>(null);
  const htmlZoomRef = useRef<HTMLDivElement | null>(null);
  const sheenRef = useRef<HTMLDivElement | null>(null);
  const line1Ref = useRef<HTMLDivElement | null>(null);
  const line2IconRef = useRef<HTMLSpanElement | null>(null);
  const charColRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const summaryRef = useRef<HTMLParagraphElement | null>(null);

  const { pointerRef, scrollYRef, viewportRef, addFrameListener, addLayoutListener } =
    useMotionEngine();

  const image = { src: module.image, alt: module.title };
  const metaLine = module.tags;
  const title = module.title[locale];
  const titleChars = useMemo(() => Array.from(title), [title]);

  useEffect(() => {
    const item = itemRef.current;
    const line1 = line1Ref.current;
    if (!item || !line1) return;

    const reduced = prefersReducedMotion();
    let isHoverDom = false;
    let isHoverMain = false;

    const onEnter = () => {
      isHoverDom = true;
      // Re-run subtle scramble flourish on deliberate hover once settled
      if (line1Time >= metaLine.length / LETTER_PER_SECOND + 0.2) {
        line1Time = Math.max(0, (metaLine.length - 10) / LETTER_PER_SECOND);
      }
    };
    const onLeave = () => {
      isHoverDom = false;
    };
    const onMainEnter = () => {
      isHoverMain = true;
    };
    const onMainLeave = () => {
      isHoverMain = false;
    };

    const mainEl = mainRef.current;
    item.addEventListener("pointerenter", onEnter, { passive: true });
    item.addEventListener("pointerleave", onLeave, { passive: true });
    mainEl?.addEventListener("pointerenter", onMainEnter, { passive: true });
    mainEl?.addEventListener("pointerleave", onMainLeave, { passive: true });

    let docTop = 0;
    let docHeight = 400;
    let mainLeft = 0;
    let mainTop = 0;
    let mainW = 400;
    let mainH = 260;

    const offLayout = addLayoutListener(() => {
      const r = docRect(item);
      if (r) {
        docTop = r.top;
        docHeight = r.height;
      }
      const mr = docRect(mainRef.current);
      if (mr) {
        mainLeft = mr.left;
        mainTop = mr.top;
        mainW = mr.width;
        mainH = mr.height;
      }
    });

    // Animation state (mirrors Lusion ProjectItem fields)
    let line1Time = reduced ? 10 : 0;
    let line2Time = reduced ? 10 : 0;
    let hoverRatio = 0;
    let showTime = reduced ? 2.2 : 0;
    let lastLine1Text = "";
    let lastSummaryAlpha = -1;

    // Physics for non-WebGL HTML cards (exact same FZR constants as WebGL cards)
    const zoomDyn = new ScalarDynamics(0, 2.2, 0.7, 3);
    const tiltXDyn = new ScalarDynamics(0, 1.4, 0.65, 2);
    const tiltYDyn = new ScalarDynamics(0, 1.4, 0.65, 2);

    const applyStaticState = () => {
      line1.textContent = metaLine;
      charColRefs.current.forEach((col) => {
        if (col) col.style.transform = "translate3d(0em, 0%, 0)";
      });
      if (line2IconRef.current) line2IconRef.current.style.transform = "translateX(0em)";
      if (summaryRef.current) {
        summaryRef.current.style.opacity = "1";
        summaryRef.current.style.transform = "translate3d(0, 0, 0)";
      }
      if (htmlStageRef.current) {
        htmlStageRef.current.style.transform = "";
        htmlStageRef.current.style.clipPath = "";
      }
      if (htmlZoomRef.current) {
        htmlZoomRef.current.style.transform = "";
      }
    };

    if (reduced) {
      applyStaticState();
    }

    const tick = (now: number, dt: number) => {
      if (reduced) return;

      const vh = viewportRef.current.h;
      const vw = viewportRef.current.w;
      const y = scrollYRef.current;
      const top = docTop - y;
      const bottom = top + docHeight;
      const isDesktop = vw > 812;

      const inActive = bottom > -vh * 0.15 && top < vh * 1.15;
      if (!inActive) {
        // Reset cleanly once scrolled well off screen (exact Lusion replay behavior)
        if (bottom < -vh * 0.35 || top > vh * 1.35) {
          showTime = 0;
          line1Time = 0;
          line2Time = 0;
          hoverRatio = 0;
          zoomDyn.reset(0);
          tiltXDyn.reset(0);
          tiltYDyn.reset(0);
          lastLine1Text = "";
          line1.textContent = "";
          if (summaryRef.current && lastSummaryAlpha !== 0) {
            lastSummaryAlpha = 0;
            summaryRef.current.style.opacity = "0";
            summaryRef.current.style.transform = "translate3d(0, 16px, 0)";
          }
          charColRefs.current.forEach((col) => {
            if (col) col.style.transform = "translate3d(0em, -400%, 0)";
          });
          if (line2IconRef.current) line2IconRef.current.style.transform = "translateX(0em)";
        }
        return;
      }

      // Only start reveal once the card has actually entered the bottom of the viewport
      const enteredView = top < vh * 0.95;
      if (enteredView) {
        showTime = Math.min(2.2, showTime + dt);
        line1Time = Math.min(metaLine.length / LETTER_PER_SECOND + 0.6, line1Time + dt);
        line2Time = Math.min(2.2, line2Time + dt * 0.85);
      }

      // 1. Exact Lusion `.project-item-line-1` progressive ASCII scramble
      const totalChars = metaLine.length;
      const locked = Math.min(
        totalChars,
        Math.max(0, Math.floor(LETTER_PER_SECOND * line1Time) - MAX_RAND_LETTER_COUNT)
      );
      const frontier = Math.min(totalChars, Math.floor(LETTER_PER_SECOND * line1Time));
      if (locked < totalChars) {
        let out = metaLine.slice(0, locked);
        for (let i = locked; i < frontier; i++) {
          const ch = metaLine[i];
          if (ch === " " || ch === "•" || ch === "·") out += ch;
          else out += String.fromCharCode(33 + Math.floor(Math.random() * 93));
        }
        if (out !== lastLine1Text) {
          lastLine1Text = out;
          line1.textContent = out;
        }
      } else if (lastLine1Text !== metaLine) {
        lastLine1Text = metaLine;
        line1.textContent = metaLine;
      }

      // 2. Exact Lusion `.project-item-line-2` 4-copy slot-machine roll + hover accordion wave
      hoverRatio = saturate(hoverRatio + (isHoverDom && isDesktop ? 1 : -1) * dt * 2.6);

      const cols = charColRefs.current;
      const len = titleChars.length;
      const denom = Math.max(1, len - 1);

      if (!isDesktop) {
        for (let i = 0; i < len; i++) {
          const col = cols[i];
          if (!col) continue;
          const phase = fit(i, 0, denom, Math.PI / 2, (3 * Math.PI) / 2);
          const prog = saturate(line2Time - Math.cos(phase) / TEXT_STAGGER);
          const rollY = fit(prog, 0, 1, 400, 0, easeExpoInOut);
          col.style.transform = `translate3d(0em, -${rollY.toFixed(2)}%, 0)`;
        }
        if (line2IconRef.current) line2IconRef.current.style.transform = "translateX(0em)";
      } else {
        for (let i = 0; i < len; i++) {
          const col = cols[i];
          if (!col) continue;
          // Cosine bell-curve stagger: center letters cascade slightly ahead of edges
          const phase = fit(i, 0, denom, Math.PI / 2, (3 * Math.PI) / 2);
          const rollProg = saturate(line2Time - Math.cos(phase) / TEXT_STAGGER);
          const rollY = fit(rollProg, 0, 1, 400, 0, easeExpoInOut);

          // Per-letter staggered horizontal accordion wave on hover
          const hProg = saturate(hoverRatio - Math.abs(i - (len - 1)) / 90);
          const shiftX = fit(hProg, 0, 1, 0, 1.32, easeLusion);
          col.style.transform = `translate3d(${shiftX.toFixed(4)}em, -${rollY.toFixed(2)}%, 0)`;
        }
        if (line2IconRef.current) {
          const arrowShift = fit(hoverRatio, 0.25, 1, 0, 1.05, easeLusion);
          line2IconRef.current.style.transform = `translate3d(${arrowShift.toFixed(4)}em, 0, 0)`;
        }
      }

      // 3. Subtle summary glide synced to line-2 settle
      if (summaryRef.current) {
        const sProg = fit(line2Time, 0.35, 1.05, 0, 1, easeLusion);
        const rounded = Math.round(sProg * 1000) / 1000;
        if (rounded !== lastSummaryAlpha) {
          lastSummaryAlpha = rounded;
          summaryRef.current.style.opacity = rounded.toFixed(3);
          summaryRef.current.style.transform = `translate3d(0, ${((1 - rounded) * 14).toFixed(1)}px, 0)`;
        }
      }

      // 4. Mirror Lusion's exact WebGL card entrance & SecondOrderDynamics hover for HTML visuals
      if (htmlStageRef.current && htmlZoomRef.current) {
        const showRatio = fit(showTime, 0, 1.45, 0, 1, easeExpoOut);
        const settleRatio = fit(showTime, 0, 1.95, 0, 1, easeExpoOut);
        const sideSign = isDesktop ? (index % 2) - 0.5 : 0;
        const offsetX = (1 - settleRatio) * sideSign * -vw * 0.085;
        const rotDeg = (1 - settleRatio) * sideSign * 5.7;

        const p = pointerRef.current;
        const mTop = mainTop - y;
        let tRx = 0;
        let tRy = 0;
        if (isHoverMain && isDesktop && p.active) {
          const px = clamp((p.tx - mainLeft) / Math.max(1, mainW), 0, 1);
          const py = clamp((p.ty - mTop) / Math.max(1, mainH), 0, 1);
          const jolt = hoverRatio < 0.35 ? (1 - hoverRatio / 0.35) * 1.4 : 0;
          tRx = (0.5 - py) * 6.5 + Math.sin(now * 0.028) * jolt;
          tRy = (px - 0.5) * 8.0 + Math.cos(now * 0.022) * jolt;
          if (sheenRef.current) {
            sheenRef.current.style.setProperty("--sheen-x", `${(px * 100).toFixed(1)}%`);
            sheenRef.current.style.setProperty("--sheen-y", `${(py * 100).toFixed(1)}%`);
            sheenRef.current.classList.add("is-active");
          }
        } else if (sheenRef.current) {
          sheenRef.current.classList.remove("is-active");
        }

        const zoomVal = clamp(zoomDyn.update(dt, isHoverMain && isDesktop ? 1 : 0), -0.15, 1.3);
        const rx = tiltXDyn.update(dt, tRx);
        const ry = tiltYDyn.update(dt, tRy);
        const insetPct = ((1 - showRatio) * 14).toFixed(2);
        const innerScale = (1 + (1 - showRatio) * 0.24 + zoomVal * 0.055).toFixed(4);

        htmlStageRef.current.style.clipPath = `inset(${insetPct}% round var(--radius-stage))`;
        htmlStageRef.current.style.transform = `translate3d(${offsetX.toFixed(1)}px, 0, 0) rotate(${rotDeg.toFixed(2)}deg) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
        htmlZoomRef.current.style.transform = `scale(${innerScale})`;
      }
    };

    const offFrame = addFrameListener(tick);
    return () => {
      offLayout();
      offFrame();
      item.removeEventListener("pointerenter", onEnter);
      item.removeEventListener("pointerleave", onLeave);
      mainEl?.removeEventListener("pointerenter", onMainEnter);
      mainEl?.removeEventListener("pointerleave", onMainLeave);
    };
  }, [
    addFrameListener,
    addLayoutListener,
    index,
    metaLine,
    pointerRef,
    scrollYRef,
    titleChars.length,
    viewportRef,
  ]);

  return (
    <a
      ref={itemRef}
      href={`#module-${module.id}`}
      onClick={(e) => {
        e.preventDefault();
        onOpen(module);
      }}
      className="project-item project-item--gl"
      data-id={module.id}
      data-cursor={locale === "es" ? "VER MÓDULO ↗" : "OPEN MODULE ↗"}
    >
      <div
        ref={mainRef}
        className="project-item-main"
        data-webgl-card-src={image ? image.src : undefined}
        data-card-index={index}
      >
        <img
          className="project-item-image"
          src={image.src}
          alt={image.alt[locale]}
          width={1536}
          height={1024}
          loading="lazy"
          decoding="async"
        />
      </div>

      <div className="project-item-footer">
        <div
          ref={line1Ref}
          className="project-item-line-1"
          aria-label={metaLine}
        >
          {metaLine}
        </div>

        <h3 className="project-item-line-2">
          <span className="sr-only">{title}</span>
          <span
            ref={line2IconRef}
            className="project-item-line-2-icon"
            aria-hidden="true"
          >
            <ArrowRight className="h-[0.82em] w-[0.82em] stroke-[2.1]" />
          </span>
          <span className="project-item-line-2-inner" aria-hidden="true">
            {titleChars.map((ch, idx) => (
              <span
                key={`${idx}-${ch}`}
                ref={(el) => {
                  charColRefs.current[idx] = el;
                }}
                className={`project-item-line-2-char ${
                  ch === " " ? "is-space" : ""
                }`}
              >
                {ch === " " ? (
                  "\u00A0"
                ) : (
                  <>
                    <span data-ch={ch} />
                    <span data-ch={ch} />
                    <span data-ch={ch} />
                    <span data-ch={ch} />
                  </>
                )}
              </span>
            ))}
          </span>
        </h3>

        <p ref={summaryRef} className="project-item-summary">
          {module.summary[locale]}
        </p>
      </div>
    </a>
  );
};
