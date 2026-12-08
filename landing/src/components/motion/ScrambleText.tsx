
import React, { useCallback, useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "@/lib/motion";

const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/[]#*•+";

interface ScrambleTextProps {
  text: string;
  className?: string;
  /** Increment or change this prop to re-trigger scramble from parent hover */
  triggerKey?: number;
  /** Automatically scramble once when scrolled into view */
  scrambleOnView?: boolean;
}

/**
 * Lusion-style kinetic glyph scramble animation used on project metadata lines
 * (e.g. `RUST • TAURI V2 • MCP GATEWAY • "\NO[` resolving cleanly into the real copy).
 */
export const ScrambleText: React.FC<ScrambleTextProps> = ({
  text,
  className = "",
  triggerKey = 0,
  scrambleOnView = true,
}) => {
  const [display, setDisplay] = useState(text);
  const elRef = useRef<HTMLSpanElement | null>(null);
  const rafRef = useRef<number>(0);
  const hasEnteredRef = useRef(false);

  const runScramble = useCallback(() => {
    if (
      typeof window !== "undefined" &&
      prefersReducedMotion()
    ) {
      setDisplay(text);
      return;
    }

    if (rafRef.current) window.cancelAnimationFrame(rafRef.current);

    const start = performance.now();
    const duration = Math.min(720, Math.max(360, text.length * 14));

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const lockedCount = Math.floor(progress * text.length);

      let next = "";
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === " " || ch === "·" || ch === "•" || ch === "—") {
          next += ch;
        } else if (i < lockedCount) {
          next += ch;
        } else if (i < lockedCount + 7) {
          next += GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
        } else {
          next += ch;
        }
      }

      setDisplay(next);

      if (progress < 1) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        setDisplay(text);
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [text]);

  useEffect(() => {
    setDisplay(text);
  }, [text]);

  useEffect(() => {
    if (triggerKey > 0) {
      runScramble();
    }
  }, [triggerKey, runScramble]);

  useEffect(() => {
    if (!scrambleOnView) return;
    const el = elRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;

    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !hasEnteredRef.current) {
            hasEnteredRef.current = true;
            runScramble();
            obs.disconnect();
            break;
          }
        }
      },
      { threshold: 0.2 }
    );

    obs.observe(el);
    return () => {
      obs.disconnect();
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, [scrambleOnView, runScramble]);

  return (
    <span ref={elRef} className={className} aria-label={text}>
      <span aria-hidden="true">{display}</span>
    </span>
  );
};
