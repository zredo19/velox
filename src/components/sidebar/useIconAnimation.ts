import { useEffect, useRef } from "react";

const LIVE_FRAME_MS = 1000 / 60;
const LIVE_FRAME_SLACK_MS = 2;
const LIVE_WAKE_EARLY_MS = 4;
const SLOW_FRAME_MS = 1000 / 12;
const ORBIT_PERIOD_MS = 1050;
const CLAUDE_SPIN_PERIOD_MS = 4200;
const PULSE_PERIOD_MS = 1350;

interface AnimationTargets {
  spin: HTMLElement[];
  float: HTMLElement[];
  orbit: HTMLElement[];
  dot: HTMLElement[];
}

/**
 * Animates working agent icons, tapered orbital rings, and status dots smoothly while
 * keeping WebView2 GPU/CPU overhead minimal:
 * - Caches DOM targets once whenever the set of working elements changes (zero querySelectorAll per frame).
 * - Focused: vsync-aligned ~60 fps with sleep-between-frames (so 144 Hz panels never wake at 144 Hz).
 * - Unfocused: drops to 12 fps so background progress stays visible on side monitors cheaply.
 * - Hidden or idle: stops completely (0 timers, 0 rAF, 0% CPU/GPU).
 * - Intentionally does NOT bail out on `prefers-reduced-motion: reduce` because Windows
 *   "Best performance" mode sets that media query globally and would freeze the working indicator.
 */
export function useIconAnimation(
  rootRef: React.RefObject<HTMLElement | null>,
  active: boolean,
  domSignature: string,
) {
  const targetsRef = useRef<AnimationTargets>({ spin: [], float: [], orbit: [], dot: [] });

  useEffect(() => {
    const root = rootRef.current;
    if (!active || !root) {
      targetsRef.current = { spin: [], float: [], orbit: [], dot: [] };
      return;
    }
    const spin: HTMLElement[] = [];
    const float: HTMLElement[] = [];
    root.querySelectorAll<HTMLElement>("[data-anim]").forEach((el) => {
      if (el.dataset.anim === "spin") spin.push(el);
      else float.push(el);
    });
    targetsRef.current = {
      spin,
      float,
      orbit: Array.from(root.querySelectorAll<HTMLElement>("[data-anim-orbit]")),
      dot: Array.from(root.querySelectorAll<HTMLElement>("[data-anim-dot]")),
    };
  }, [rootRef, active, domSignature]);

  useEffect(() => {
    if (!active) return;

    let raf = 0;
    let timer: number | undefined;
    let lastFrame = -Infinity;
    let disposed = false;

    const applyFrame = (now: number) => {
      const { spin, float, orbit, dot } = targetsRef.current;
      if (spin.length === 0 && float.length === 0 && orbit.length === 0 && dot.length === 0) {
        return;
      }

      const orbitDeg = (((now % ORBIT_PERIOD_MS) / ORBIT_PERIOD_MS) * 360).toFixed(1);
      const pulsePhase = ((now % PULSE_PERIOD_MS) / PULSE_PERIOD_MS) * Math.PI * 2;
      const sinP = Math.sin(pulsePhase);
      const cosP = Math.cos(pulsePhase);

      if (orbit.length > 0) {
        const orbitTransform = `rotate(${orbitDeg}deg)`;
        for (let i = 0; i < orbit.length; i++) {
          orbit[i].style.transform = orbitTransform;
        }
      }

      if (spin.length > 0) {
        const claudeDeg = (((now % CLAUDE_SPIN_PERIOD_MS) / CLAUDE_SPIN_PERIOD_MS) * 360).toFixed(1);
        const claudeScale = (1 + 0.045 * sinP).toFixed(3);
        const spinTransform = `rotate(${claudeDeg}deg) scale(${claudeScale})`;
        for (let i = 0; i < spin.length; i++) {
          spin[i].style.transform = spinTransform;
        }
      }

      if (float.length > 0) {
        const floatY = (sinP * 1.45).toFixed(2);
        const floatScale = (1 + 0.038 * cosP).toFixed(3);
        const floatTransform = `translate3d(0, ${floatY}px, 0) scale(${floatScale})`;
        const floatOpacity = (0.84 + 0.16 * cosP).toFixed(3);
        for (let i = 0; i < float.length; i++) {
          float[i].style.transform = floatTransform;
          float[i].style.opacity = floatOpacity;
        }
      }

      if (dot.length > 0) {
        const dotWave = 0.5 + 0.5 * cosP;
        const dotOpacity = (0.38 + 0.62 * dotWave).toFixed(3);
        const dotTransform = `scale(${(0.82 + 0.3 * dotWave).toFixed(3)})`;
        for (let i = 0; i < dot.length; i++) {
          dot[i].style.opacity = dotOpacity;
          dot[i].style.transform = dotTransform;
        }
      }
    };

    const stop = () => {
      if (raf) window.cancelAnimationFrame(raf);
      if (timer !== undefined) window.clearTimeout(timer);
      raf = 0;
      timer = undefined;
    };

    const onLiveFrame = (now: number) => {
      raf = 0;
      if (disposed || document.hidden || !document.hasFocus()) return;
      if (now - lastFrame < LIVE_FRAME_MS - LIVE_FRAME_SLACK_MS) {
        raf = window.requestAnimationFrame(onLiveFrame);
        return;
      }
      lastFrame = now;
      applyFrame(now);
      const wait = LIVE_FRAME_MS - (performance.now() - now) - LIVE_WAKE_EARLY_MS;
      if (wait > 1) {
        timer = window.setTimeout(() => {
          timer = undefined;
          if (!disposed && !document.hidden && document.hasFocus()) {
            raf = window.requestAnimationFrame(onLiveFrame);
          }
        }, wait);
      } else {
        raf = window.requestAnimationFrame(onLiveFrame);
      }
    };

    const onSlowTick = () => {
      timer = undefined;
      if (disposed || document.hidden || document.hasFocus()) return;
      applyFrame(performance.now());
      timer = window.setTimeout(onSlowTick, SLOW_FRAME_MS);
    };

    const syncMode = () => {
      stop();
      if (disposed || document.hidden) return;
      if (document.hasFocus()) {
        lastFrame = -Infinity;
        raf = window.requestAnimationFrame(onLiveFrame);
      } else {
        applyFrame(performance.now());
        timer = window.setTimeout(onSlowTick, SLOW_FRAME_MS);
      }
    };

    syncMode();
    window.addEventListener("focus", syncMode);
    window.addEventListener("blur", syncMode);
    document.addEventListener("visibilitychange", syncMode);

    return () => {
      disposed = true;
      stop();
      window.removeEventListener("focus", syncMode);
      window.removeEventListener("blur", syncMode);
      document.removeEventListener("visibilitychange", syncMode);
    };
  }, [active]);
}
