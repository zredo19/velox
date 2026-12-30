/**
 * One shared beat for everything decorative (wallpaper, emblem, working icons).
 *
 * The browser pays for every frame it presents, however little moved in it. Left alone, each
 * decoration asks for its own frames at the display's rate, although at 144 Hz they move well
 * under a pixel per frame. Stepping them all on the same 72 beats a second leaves every other
 * frame of a 144 Hz display free, and slower displays still get every frame.
 *
 * The beat is counted from the wall clock because the scene worker and the document have
 * different time origins and must agree on it.
 */
export const DECOR_FPS = 72;
const BEAT_MS = 1000 / DECOR_FPS;

/** Beat number at `timeMs`, a performance.now() / requestAnimationFrame time. */
export function decorBeat(timeMs: number): number {
  return Math.floor((performance.timeOrigin + timeMs) / BEAT_MS);
}

/**
 * The wallpaper changes on every second beat. Its emblem and mascot glide a few pixels a second,
 * and all its layers changing together is one frame for the browser instead of one per layer.
 */
export function sceneBeat(timeMs: number): number {
  return Math.floor(decorBeat(timeMs) / 2);
}

/** Timing for a looping animation of about `durationMs` that only changes on a beat. */
export function onDecorBeat(durationMs: number): { duration: number; easing: string } {
  const beats = Math.max(1, Math.round(durationMs / BEAT_MS));
  return { duration: beats * BEAT_MS, easing: `steps(${beats}, end)` };
}

/** Where a loop of `durationMs` is at `timeMs`, so every loop changes on the same beats. */
export function decorPhase(timeMs: number, durationMs: number): number {
  return (performance.timeOrigin + timeMs) % durationMs;
}
