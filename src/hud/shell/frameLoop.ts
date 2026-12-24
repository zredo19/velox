/**
 * One requestAnimationFrame for every main-thread HUD drawing (canvas panels, callout smoothing,
 * rolling counters). Runs only while at least one subscriber exists and the loop is not paused.
 */
export type FrameFn = (now: number, dt: number) => void;

const subscribers = new Set<FrameFn>();
let rafId: number | null = null;
let last = 0;
let paused = false;

function tick(now: number) {
  rafId = null;
  const dt = last === 0 ? 1 / 60 : Math.min(0.1, (now - last) / 1000);
  last = now;
  for (const fn of subscribers) fn(now, dt);
  schedule();
}

function schedule() {
  if (rafId !== null || paused || subscribers.size === 0) return;
  rafId = requestAnimationFrame(tick);
}

export function subscribeFrame(fn: FrameFn): () => void {
  subscribers.add(fn);
  schedule();
  return () => {
    subscribers.delete(fn);
    if (subscribers.size === 0 && rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
      last = 0;
    }
  };
}

/** Paused while the window is hidden: nothing is drawn and no frame is requested. */
export function setFramePaused(value: boolean): void {
  if (paused === value) return;
  paused = value;
  if (paused && rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  last = 0;
  schedule();
}
