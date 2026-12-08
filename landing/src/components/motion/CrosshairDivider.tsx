
import React, { useEffect, useRef } from "react";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { prefersReducedMotion } from "@/lib/motion";

interface CrosshairDividerProps {
  label?: string;
  dark?: boolean;
  className?: string;
}

/**
 * Architectural registration divider with 4 `+` crosshair markers that rotate
 * smoothly with scroll progress (inspired by lusion.co's section cross-markers).
 */
export const CrosshairDivider: React.FC<CrosshairDividerProps> = ({
  label,
  dark = false,
  className = "",
}) => {
  const { scrollProgressRef, scrollYRef, viewportRef, addFrameListener, addLayoutListener } =
    useMotionEngine();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (prefersReducedMotion()) return;
    let top = 0;
    let bottom = 0;
    let last = Number.NaN;
    const offLayout = addLayoutListener(() => {
      const r = docRect(rootRef.current);
      if (r) {
        top = r.top;
        bottom = r.bottom;
      }
    });
    const offFrame = addFrameListener(() => {
      const el = rootRef.current;
      const y = scrollYRef.current;
      if (!el || bottom < y - 40 || top > y + viewportRef.current.h + 40) return;
      const deg = Math.round(scrollProgressRef.current * 3600) / 10;
      if (deg === last) return;
      last = deg;
      el.style.setProperty("--cross-rot", `${deg}deg`);
    });
    return () => {
      offLayout();
      offFrame();
    };
  }, [addFrameListener, addLayoutListener, scrollProgressRef, scrollYRef, viewportRef]);


  return (
    <div
      ref={rootRef}
      className={`crosshair-divider ${dark ? "crosshair-divider--dark" : ""} ${className}`.trim()}
    >
      <span className="cross-mark" aria-hidden="true" />
      <span className="cross-mark hidden sm:inline-block" aria-hidden="true" />
      {label ? (
        <span className="crosshair-label">{label}</span>
      ) : (
        <span className="crosshair-spacer" aria-hidden="true" />
      )}
      <span className="cross-mark hidden sm:inline-block" aria-hidden="true" />
      <span className="cross-mark" aria-hidden="true" />
    </div>
  );
};
