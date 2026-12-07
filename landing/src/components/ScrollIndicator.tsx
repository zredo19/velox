import { useEffect, useRef } from "react";
import { scrollStore } from "../engine/scrollStore";

export function ScrollIndicator() {
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const update = (progress: number) => {
      const bar = barRef.current;
      if (!bar) return;
      const clamped = Math.max(0.06, Math.min(1, progress));
      bar.style.transform = `scaleY(${clamped.toFixed(4)})`;
    };

    update(scrollStore.getSnapshot().progress);
    return scrollStore.subscribe((snap) => update(snap.progress));
  }, []);

  return (
    <div className="velox-scroll-indicator" aria-hidden="true">
      <div ref={barRef} className="velox-scroll-indicator-bar" />
    </div>
  );
}
