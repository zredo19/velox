
import React, { useEffect, useMemo, useRef } from "react";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { easeLusion, fit, saturate } from "@/lib/second-order-dynamics";
import { prefersReducedMotion } from "@/lib/motion";

interface SplitWaveHeadlineProps {
  lines: string[];
  className?: string;
}

/**
 * Bidirectional scroll-driven per-letter dual-slot wave headline:
 *  - Scrolling DOWN into the closing stage cascades every character cleanly from crisp white
 *    into vivid sunset orange-red (`--sunset-ember`) with an upward wave roll.
 *  - Scrolling UP back away from the closing stage reverses the wave cleanly in the opposite
 *    direction back into white — never pausing half-clipped on a glyph.
 */
export const SplitWaveHeadline: React.FC<SplitWaveHeadlineProps> = ({
  lines,
  className = "",
}) => {
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const primaryRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const cloneRefs = useRef<(HTMLSpanElement | null)[]>([]);

  const { scrollYRef, viewportRef, addFrameListener, addLayoutListener } = useMotionEngine();

  const structure = useMemo(() => {
    let idx = 0;
    const mapped = lines.map((line) =>
      line.split(" ").map((word) =>
        Array.from(word).map((char) => ({ char, index: idx++ }))
      )
    );
    return { mapped, total: idx };
  }, [lines]);

  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) return;

    const reduced = prefersReducedMotion();
    const total = Math.max(1, structure.total);
    const applyProgress = (p: number) => {
      for (let i = 0; i < total; i++) {
        const primary = primaryRefs.current[i];
        const clone = cloneRefs.current[i];
        if (!primary || !clone) continue;
        // Smooth wave cascade across characters (stagger spans ~42% of total duration)
        const offset = (i / Math.max(1, total - 1)) * 0.42;
        const local = fit(p, offset, offset + 0.58, 0, 1, easeLusion);
        const yPrimary = -local * 112;
        const yClone = (1 - local) * 112;
        primary.style.transform = `translate3d(0, ${yPrimary.toFixed(2)}%, 0)`;
        clone.style.transform = `translate3d(0, ${yClone.toFixed(2)}%, 0)`;
      }
    };

    if (reduced) {
      applyProgress(1);
      return;
    }

    let stageTop = 0;
    let stageHeight = 500;
    let docHeight = 3000;
    const offLayout = addLayoutListener(() => {
      const stage = document.getElementById("contact-stage") || rootEl;
      const r = docRect(stage);
      if (r) {
        stageTop = r.top;
        stageHeight = r.height;
      }
      docHeight = document.documentElement.scrollHeight;
    });

    let active = false;
    let wave = 0;
    let lastApplied = -1;

    // Initialize clean white rest state
    applyProgress(0);

    const tick = (_now: number, dt: number) => {
      const vh = viewportRef.current.h;
      const y = scrollYRef.current;
      const screenTop = stageTop - y;
      const screenCenter = screenTop + stageHeight * 0.5;
      const maxScroll = Math.max(0, docHeight - vh);
      const nearBottom = maxScroll > 0 && y >= maxScroll - 140;

      // Bidirectional hysteresis:
      // - Scrolling DOWN: once stage center enters lower ~68% of viewport (or near page bottom), activate!
      // - Scrolling UP: once stage center drops below ~78% of viewport (and not near bottom), reverse back to white!
      if (!active && (screenCenter < vh * 0.68 || nearBottom)) {
        active = true;
      } else if (active && !nearBottom && screenCenter > vh * 0.78) {
        active = false;
      }

      const speed = active ? 1.25 : 1.35;
      wave = saturate(wave + (active ? 1 : -1) * dt * speed);

      const quantized = Math.round(wave * 2000) / 2000;
      if (quantized !== lastApplied) {
        lastApplied = quantized;
        applyProgress(quantized);
      }
    };

    const offFrame = addFrameListener(tick);
    return () => {
      offLayout();
      offFrame();
    };
  }, [addFrameListener, addLayoutListener, scrollYRef, structure.total, viewportRef]);

  return (
    <span ref={rootRef} className={`split-wave-root ${className}`.trim()}>
      {structure.mapped.map((words, lineIdx) => (
        <span key={lineIdx} className="split-wave-line">
          {words.map((chars, wordIdx) => (
            <span key={wordIdx} className="split-wave-word">
              {chars.map(({ char, index }) => (
                <span key={index} className="split-wave-char">
                  <span
                    ref={(el) => {
                      primaryRefs.current[index] = el;
                    }}
                    className="split-wave-primary"
                  >
                    {char}
                  </span>
                  <span
                    ref={(el) => {
                      cloneRefs.current[index] = el;
                    }}
                    className="split-wave-clone"
                    aria-hidden="true"
                  >
                    {char}
                  </span>
                </span>
              ))}
            </span>
          ))}
        </span>
      ))}
    </span>
  );
};
