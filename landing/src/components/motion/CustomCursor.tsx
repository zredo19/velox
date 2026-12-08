
import React, { useEffect, useRef, useState } from "react";
import { useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { prefersReducedMotion } from "@/lib/motion";

/**
 * Spring-interpolated contextual cursor pill for desktop fine-pointer devices.
 * Reads `data-cursor="LABEL"` attributes directly from hovered elements.
 * Automatically disabled on touch devices and when the visitor opts into reduced motion.
 */
export const CustomCursor: React.FC = () => {
  const { pointerRef, addFrameListener } = useMotionEngine();
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const [label, setLabel] = useState<string>("");
  const [mode, setMode] = useState<"idle" | "link" | "pill">("idle");
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    const isFine = window.matchMedia(
      "(hover: hover) and (pointer: fine)"
    ).matches;
    const reduced = prefersReducedMotion();
    if (!isFine || reduced) return;

    setEnabled(true);

    const onOver = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      const customEl = target?.closest("[data-cursor]") as HTMLElement | null;
      if (customEl) {
        const text = customEl.getAttribute("data-cursor") || "";
        setLabel(text);
        setMode(text ? "pill" : "link");
        return;
      }
      const interactive = target?.closest("a, button, [role='button']");
      if (interactive) {
        setLabel("");
        setMode("link");
        return;
      }
      setLabel("");
      setMode("idle");
    };

    document.addEventListener("pointerover", onOver, { passive: true });

    let cx = -100;
    let cy = -100;
    let lastX = Number.NaN;
    let lastY = Number.NaN;
    let shown = false;

    const offFrame = addFrameListener(() => {
      const p = pointerRef.current;
      const el = cursorRef.current;
      if (!el) return;
      if (!p.active) {
        if (shown) {
          shown = false;
          el.style.opacity = "0";
        }
        return;
      }
      if (!shown) {
        shown = true;
        el.style.opacity = "1";
      }
      cx += (p.tx - cx) * 0.2;
      cy += (p.ty - cy) * 0.2;
      const rx = Math.round(cx * 4) / 4;
      const ry = Math.round(cy * 4) / 4;
      if (rx === lastX && ry === lastY) return;
      lastX = rx;
      lastY = ry;
      el.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -50%)`;
    });

    return () => {
      offFrame();
      document.removeEventListener("pointerover", onOver);
    };
  }, [pointerRef, addFrameListener]);

  if (!enabled) return null;

  return (
    <div
      ref={cursorRef}
      aria-hidden="true"
      data-cursor-mode={mode}
      className="custom-cursor"
    >
      {mode === "pill" && <span className="custom-cursor-label">{label}</span>}
    </div>
  );
};
