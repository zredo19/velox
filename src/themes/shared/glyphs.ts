/** Which glyph each emblem tile shows, and how it dissolves into the next one. */

export const GLYPHS = ["t", "%", "S", "X", ";", ":", "."] as const;

/** Seconds a tile holds a glyph: between MIN and MIN + SPREAD, different for every tile. */
const HOLD_MIN = 4;
const HOLD_SPREAD = 5;
const FADE_SECONDS = 0.6;

/** Stable per-tile hash. */
export function cellShimmerHash(cx: number, cy: number): number {
  return (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) >>> 0;
}

/** Glyph indices and dissolve progress (0..1) of a tile at `t`. Continuous in time. */
export function glyphCycle(hash: number, t: number): { from: number; to: number; fade: number } {
  const hold = HOLD_MIN + ((hash % 997) / 997) * HOLD_SPREAD;
  const at = t / hold + ((hash >>> 10) % 991) / 991;
  const turn = Math.floor(at);
  const left = (1 - (at - turn)) * hold;
  const from = (hash + turn * 3) % GLYPHS.length;
  return {
    from,
    to: (from + 3) % GLYPHS.length,
    fade: left < FADE_SECONDS ? 1 - left / FADE_SECONDS : 0,
  };
}
