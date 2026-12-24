import { useEffect } from "react";
import { decorPhase, onDecorBeat } from "../../lib/decorClock";

const SLOW_FRAME_MS = 1000 / 12;

/** What a `data-anim` element does while its agent works. */
type Motion = "orbit" | "turn" | "float" | "dot";

/* Each beat of the Claude mark is a quarter turn that settles, dipping slightly on the way. */
const TURN_BEATS = 4;
const TURN_EASE = "cubic-bezier(0.5, 0, 0.18, 1)";
const turnKeyframes: Keyframe[] = Array.from({ length: TURN_BEATS + 1 }, (_, i) => ({
  offset: i / TURN_BEATS,
  transform: `rotate(${(i * 360) / TURN_BEATS}deg)`,
  easing: TURN_EASE,
}));

const MOTIONS: Record<Motion, { keyframes: Keyframe[]; duration: number }> = {
  orbit: {
    keyframes: [{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }],
    duration: 2200,
  },
  turn: { keyframes: turnKeyframes, duration: TURN_BEATS * 1500 },
  float: {
    keyframes: [
      { transform: "translateY(1px)", easing: "ease-in-out" },
      { transform: "translateY(-1.5px)", easing: "ease-in-out" },
      { transform: "translateY(1px)" },
    ],
    duration: 2000,
  },
  dot: {
    keyframes: [
      { opacity: 1, transform: "scale(1)", easing: "ease-in-out" },
      { opacity: 0.4, transform: "scale(0.8)", easing: "ease-in-out" },
      { opacity: 1, transform: "scale(1)" },
    ],
    duration: 1600,
  },
};

const isMotion = (value: string | undefined): value is Motion => !!value && value in MOTIONS;

/**
 * Animates every `data-anim` element under `rootRef` (working agent icons, their comet
 * border and status dots).
 * - Focused: Web Animations of transform / opacity only, which the compositor plays on
 *   the shared decorative beat (lib/decorClock.ts) without touching the main thread, so a terminal flooding the UI
 *   with output cannot make them stutter.
 * - Unfocused: paused and stepped 12 times a second, so progress stays visible cheaply.
 * - Hidden or idle: nothing runs.
 * - Not CSS animations on purpose: Windows "Best performance" sets `prefers-reduced-motion`
 *   globally, and the stylesheet would freeze the working indicator.
 */
export function useIconAnimation(
  rootRef: React.RefObject<HTMLElement | null>,
  active: boolean,
  domSignature: string,
) {
  useEffect(() => {
    const root = rootRef.current;
    if (!active || !root) return;

    const animations: Animation[] = [];
    root.querySelectorAll<HTMLElement>("[data-anim]").forEach((el) => {
      const kind = el.dataset.anim;
      if (!isMotion(kind)) return;
      const { keyframes, duration } = MOTIONS[kind];
      const animation = el.animate(keyframes, { ...onDecorBeat(duration), iterations: Infinity });
      animation.pause();
      animations.push(animation);
    });
    if (animations.length === 0) return;

    let timer: number | undefined;

    /** Every icon follows the same clock, so they all stay in step with each other. */
    const seek = () => {
      const now = Number(document.timeline.currentTime ?? 0);
      for (const animation of animations) {
        animation.currentTime = decorPhase(now, Number(animation.effect?.getTiming().duration));
      }
    };

    const syncMode = () => {
      window.clearInterval(timer);
      timer = undefined;
      seek();
      if (!document.hidden && document.hasFocus()) {
        for (const animation of animations) animation.play();
        return;
      }
      for (const animation of animations) animation.pause();
      if (!document.hidden) timer = window.setInterval(seek, SLOW_FRAME_MS);
    };

    syncMode();
    window.addEventListener("focus", syncMode);
    window.addEventListener("blur", syncMode);
    document.addEventListener("visibilitychange", syncMode);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", syncMode);
      window.removeEventListener("blur", syncMode);
      document.removeEventListener("visibilitychange", syncMode);
      for (const animation of animations) animation.cancel();
    };
  }, [rootRef, active, domSignature]);
}
