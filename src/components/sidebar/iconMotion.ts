import { decorPhase, onDecorBeat } from "../../lib/decorClock";

const SLOW_FRAME_MS = 1000 / 12;
/** How often a running icon is checked, in case the window never said it changed. */
const CHECK_MS = 1000;

/** What an icon element does while its agent works. */
export type IconMotion = "orbit" | "turn" | "float" | "dot";

/* Each beat of the Claude mark is a quarter turn that settles, dipping slightly on the way. */
const TURN_BEATS = 4;
const TURN_EASE = "cubic-bezier(0.5, 0, 0.18, 1)";
const turnKeyframes: Keyframe[] = Array.from({ length: TURN_BEATS + 1 }, (_, i) => ({
  offset: i / TURN_BEATS,
  transform: `rotate(${(i * 360) / TURN_BEATS}deg)`,
  easing: TURN_EASE,
}));

const MOTIONS: Record<IconMotion, { keyframes: Keyframe[]; duration: number }> = {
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

type Mode = "play" | "step" | "hidden";

const running = new Set<Animation>();
let mode: Mode | null = null;
let timer: number | undefined;

function currentMode(): Mode {
  if (document.hidden) return "hidden";
  return document.hasFocus() ? "play" : "step";
}

/** Every icon follows the same clock, so they all stay in step with each other. */
function seek(animation: Animation): void {
  const now = Number(document.timeline.currentTime ?? 0);
  animation.currentTime = decorPhase(now, Number(animation.effect?.getTiming().duration));
}

function apply(animation: Animation): void {
  seek(animation);
  if (mode === "play") animation.play();
  else animation.pause();
}

function sync(): void {
  mode = currentMode();
  for (const animation of running) apply(animation);
  window.clearInterval(timer);
  timer = window.setInterval(tick, mode === "step" ? SLOW_FRAME_MS : CHECK_MS);
}

function tick(): void {
  if (currentMode() !== mode) {
    sync();
    return;
  }
  for (const animation of running) {
    if (mode === "step") seek(animation);
    else if (mode === "play" && animation.playState !== "running") apply(animation);
  }
}

function start(animation: Animation): void {
  running.add(animation);
  if (running.size > 1) {
    apply(animation);
    return;
  }
  sync();
  window.addEventListener("focus", sync);
  window.addEventListener("blur", sync);
  document.addEventListener("visibilitychange", sync);
}

function stop(animation: Animation): void {
  running.delete(animation);
  animation.cancel();
  if (running.size > 0) return;
  window.clearInterval(timer);
  window.removeEventListener("focus", sync);
  window.removeEventListener("blur", sync);
  document.removeEventListener("visibilitychange", sync);
}

function motionRef(kind: IconMotion) {
  return (el: HTMLElement | null) => {
    if (!el) return;
    const { keyframes, duration } = MOTIONS[kind];
    const animation = el.animate(keyframes, { ...onDecorBeat(duration), iterations: Infinity });
    start(animation);
    return () => stop(animation);
  };
}

/**
 * Refs that animate an element for as long as it is on the page (working agent icons, their comet
 * border and status dots). The animation belongs to the element: a row drawn again somewhere else
 * starts its own, so a working icon is never left still.
 * - Focused: Web Animations of transform / opacity only, which the compositor plays on
 *   the shared decorative beat (lib/decorClock.ts) without touching the main thread, so a terminal
 *   flooding the UI with output cannot make them stutter.
 * - Unfocused: paused and stepped 12 times a second, so progress stays visible cheaply.
 * - Hidden: paused. With no working icon nothing runs.
 * - Not CSS animations on purpose: Windows "Best performance" sets `prefers-reduced-motion`
 *   globally, and the stylesheet would freeze the working indicator.
 */
export const iconMotionRefs: Record<IconMotion, ReturnType<typeof motionRef>> = {
  orbit: motionRef("orbit"),
  turn: motionRef("turn"),
  float: motionRef("float"),
  dot: motionRef("dot"),
};
