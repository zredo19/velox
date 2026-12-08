
import React, { useEffect, useRef } from "react";
import { useMotionEngine } from "@/components/motion/SmoothScrollProvider";

/**
 * Right-edge thin scroll progress rail inspired by lusion.co (#scroll-indicator).
 * Updates via direct GPU transform in RAF without React re-renders.
 */
export const ScrollProgressRail: React.FC = () => {
  const { scrollProgressRef, scrollYRef, viewportRef, addFrameListener } = useMotionEngine();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let lastVisible = -1;
    let lastScale = -1;
    return addFrameListener(() => {
      const visible = scrollYRef.current > viewportRef.current.h * 0.25 ? 1 : 0;
      if (trackRef.current && visible !== lastVisible) {
        lastVisible = visible;
        trackRef.current.style.opacity = String(visible);
      }
      const scale = Math.round(Math.max(0.06, Math.min(1, scrollProgressRef.current)) * 2000) / 2000;
      if (barRef.current && scale !== lastScale) {
        lastScale = scale;
        barRef.current.style.transform = `scaleY(${scale})`;
      }
    });
  }, [addFrameListener, scrollProgressRef, scrollYRef, viewportRef]);


  return (
    <div ref={trackRef} className="scroll-rail" aria-hidden="true">
      <div ref={barRef} className="scroll-rail-bar" />
    </div>
  );
};
