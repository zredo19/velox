
import React, { useEffect, useRef } from "react";
import { prefersReducedMotion } from "@/lib/motion";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";

interface ScrollHighlightTextProps {
  text: string;
  className?: string;
}

/**
 * Scroll-scrubbed word-by-word illumination reveal: each word smoothly lights up
 * from dim ink to crisp full contrast as the paragraph passes through the viewport.
 */
export const ScrollHighlightText: React.FC<ScrollHighlightTextProps> = ({
  text,
  className = "",
}) => {
  const containerRef = useRef<HTMLParagraphElement | null>(null);
  const words = text.split(" ");

  const { scrollYRef, viewportRef, addFrameListener, addLayoutListener } = useMotionEngine();

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const spans = Array.from(el.querySelectorAll<HTMLSpanElement>("[data-word-i]"));
    if (prefersReducedMotion()) {
      spans.forEach((s) => {
        s.style.opacity = "1";
      });
      return;
    }

    const lastOpacity = spans.map(() => -1);
    let docTop = 0;
    let lastProgress = -1;
    const offLayout = addLayoutListener(() => {
      const r = docRect(el);
      if (r) docTop = r.top;
    });
    const offFrame = addFrameListener(() => {
      const vh = viewportRef.current.h;
      const vw = viewportRef.current.w;
      const top = docTop - scrollYRef.current;
      const isCompact = vw <= 768;
      const start = vh * (isCompact ? 0.96 : 0.88);
      const end = vh * (isCompact ? 0.56 : 0.28);
      const progress = Math.min(1, Math.max(0, (start - top) / Math.max(1, start - end)));
      if (Math.abs(progress - lastProgress) < 0.0005) return;
      lastProgress = progress;
      const baseOpacity = isCompact ? 0.36 : 0.2;
      const total = spans.length;
      for (let i = 0; i < total; i++) {
        const wordStart = i / total;
        const wordEnd = (i + 2.4) / total;
        const local = Math.min(
          1,
          Math.max(0, (progress - wordStart) / Math.max(0.01, wordEnd - wordStart))
        );
        const o = Math.round((baseOpacity + local * (1 - baseOpacity)) * 100) / 100;
        if (o !== lastOpacity[i]) {
          lastOpacity[i] = o;
          spans[i].style.opacity = String(o);
        }
      }
    });
    return () => {
      offLayout();
      offFrame();
    };
  }, [text, addFrameListener, addLayoutListener, scrollYRef, viewportRef]);

  return (
    <p ref={containerRef} className={className}>
      {words.map((word, i) => (
        <React.Fragment key={`${i}-${word}`}>
          <span data-word-i={i} style={{ opacity: 0.28 }}>
            {word}
          </span>
          {i < words.length - 1 ? " " : ""}
        </React.Fragment>
      ))}
    </p>
  );
};
