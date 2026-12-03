import { bayer } from "../shared/dither";
import {
  BLOCK,
  CELL,
  cellShimmerHash,
  createGlyphAtlas,
  shimmerGlyphFromHash,
  shimmerTick,
  type GlyphAtlas,
} from "../shared/glyphs";
import { createSpriteScene, type Emblem, type Mascot } from "../shared/scene";
import type { ColorMode, Scene } from "../types";

/* Ray shades, from the centre of the burst to its tips. */
const DARK_SHADES = ["#EBC7B4", "#E59A7C", "#D97757", "#B3614A", "#8E4A38"] as const;
const LIGHT_SHADES = ["#F4BF9E", "#EC9F76", "#DF8156", "#CB653D", "#B24F2B"] as const;
const DARK_GLYPH_INK = "rgba(23, 18, 15, 0.55)";
const LIGHT_GLYPH_INK = "rgba(255, 248, 242, 0.56)";

/* Was 0.75: the burst reads a little brighter now. */
const BURST_ALPHA = 0.86;
const BURST_TURN_SECONDS = 90;
const BREATH = 0.16;
const BREATH_SPEED = 2.6;
/* A soft highlight that travels around the burst. */
const SWEEP_SPEED = 1.6;
const SWEEP_DEPTH = 0.2;

/* Twelve irregular rays: [angle offset (rad), length, half width as a fraction of radius]. */
const RAYS: Array<[number, number, number]> = [
  [0.0, 1.0, 0.1],
  [0.55, 0.72, 0.08],
  [1.02, 0.9, 0.092],
  [1.6, 0.78, 0.086],
  [2.1, 0.96, 0.092],
  [2.58, 0.68, 0.074],
  [3.14, 1.04, 0.1],
  [3.66, 0.74, 0.08],
  [4.15, 0.88, 0.09],
  [4.72, 0.82, 0.086],
  [5.22, 0.98, 0.092],
  [5.76, 0.7, 0.074],
];
const MAX_RAY = Math.max(...RAYS.map((r) => r[1]));

interface BurstCell {
  cx: number;
  cy: number;
  px: number;
  py: number;
  dist: number;
  cosA: number;
  sinA: number;
  dither: number;
  hash: number;
}

function createBurst(mode: ColorMode): Emblem {
  const shades = mode === "light" ? LIGHT_SHADES : DARK_SHADES;
  const glyphInk = mode === "light" ? LIGHT_GLYPH_INK : DARK_GLYPH_INK;
  let radius = 90;
  let atlas: GlyphAtlas | null = null;
  let atlasDpr = 0;
  // Per-ray scratch buffers, reused every frame.
  const dirX = new Float32Array(RAYS.length);
  const dirY = new Float32Array(RAYS.length);
  const reach = new Float32Array(RAYS.length);
  const invReach = new Float32Array(RAYS.length);
  const rayHalfWidth = new Float32Array(RAYS.length);
  /* Every grid cell the burst can ever reach, with its polar coordinates: they only depend
   * on the centre and radius, so the per-frame loop skips hypot / atan2 / Bayer lookups. */
  let cells: BurstCell[] = [];
  let cellsKey = "";

  const cellsFor = (bx: number, by: number): BurstCell[] => {
    const key = `${bx},${by},${radius}`;
    if (key === cellsKey) return cells;
    cellsKey = key;
    const far = radius * MAX_RAY * (1 + BREATH);
    const x0 = Math.floor((bx - far) / CELL);
    const x1 = Math.ceil((bx + far) / CELL);
    const y0 = Math.floor((by - far) / CELL);
    const y1 = Math.ceil((by + far) / CELL);
    cells = [];
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const px = cx * CELL + CELL / 2 - bx;
        const py = cy * CELL + CELL / 2 - by;
        const dist = Math.hypot(px, py);
        if (dist > far) continue;
        const angle = Math.atan2(py, px);
        cells.push({
          cx,
          cy,
          px,
          py,
          dist,
          cosA: Math.cos(angle),
          sinA: Math.sin(angle),
          dither: bayer(cx, cy) - 0.5,
          hash: cellShimmerHash(cx, cy),
        });
      }
    }
    return cells;
  };

  return {
    prepare(nextRadius, dpr) {
      radius = nextRadius;
      cellsKey = "";
      if (!atlas || atlasDpr !== dpr) {
        atlas = createGlyphAtlas(dpr, glyphInk, shades);
        atlasDpr = dpr;
      }
    },

    draw(ctx, t, bx, by) {
      if (!atlas) return;
      const turn = (t / BURST_TURN_SECONDS) * Math.PI * 2;
      let longest = 0;
      for (let i = 0; i < RAYS.length; i++) {
        const [angle, length, widthRatio] = RAYS[i];
        dirX[i] = Math.cos(angle + turn);
        dirY[i] = Math.sin(angle + turn);
        const r = radius * length * (1 + BREATH * Math.sin(t * BREATH_SPEED + i * 1.9));
        reach[i] = r;
        invReach[i] = 1 / r;
        rayHalfWidth[i] = radius * widthRatio;
        if (r > longest) longest = r;
      }

      const core = radius * 0.2;
      const sweep = t * SWEEP_SPEED;
      const cosSweep = Math.cos(sweep);
      const sinSweep = Math.sin(sweep);
      const invLongest = 1 / longest;
      const shadesLen = shades.length;
      const tick = shimmerTick(t);
      const { canvas, tile } = atlas;

      for (const cell of cellsFor(bx, by)) {
        const { px, py, dist } = cell;
        if (dist > longest) continue;

        let inside = dist <= core;
        for (let i = 0; !inside && i < RAYS.length; i++) {
          const along = px * dirX[i] + py * dirY[i];
          if (along < 0 || along > reach[i]) continue;
          const across = Math.abs(px * dirY[i] - py * dirX[i]);
          // Rays are thick at the root and taper towards the tip.
          inside = across <= rayHalfWidth[i] * (1.2 - 0.35 * (along * invReach[i]));
        }
        if (!inside) continue;

        // Lower k is lighter, so the side facing the travelling highlight brightens.
        const light = cell.cosA * cosSweep + cell.sinA * sinSweep;
        const k = dist * invLongest + cell.dither * 0.18 - light * SWEEP_DEPTH;
        const shade = Math.min(shadesLen - 1, Math.max(0, Math.floor(k * shadesLen)));
        const glyph = shimmerGlyphFromHash(cell.hash, tick);
        ctx.drawImage(canvas, glyph * tile, shade * tile, tile, tile, cell.cx * CELL, cell.cy * CELL, BLOCK, BLOCK);
      }
    },
  };
}

/* The crab. X = body, o = eye. Legs are drawn separately so it can walk. */
const BODY_MAP = [
  "..XXXXXXXXXX..",
  "..XoXXXXXXoX..",
  "..XoXXXXXXoX..",
  "XXXXXXXXXXXXXX",
  "XXXXXXXXXXXXXX",
  "..XXXXXXXXXX..",
  "..XXXXXXXXXX..",
] as const;

const LEGS = [
  ["...X.X..X.X...", "...X.X..X.X..."],
  ["...X.X..X.X...", "..X...XX...X.."],
] as const;

const PX = 5;

const crabBlinking = (t: number) => t % 4 < 0.16;
const crabStep = (t: number, walking: boolean) => (walking && Math.floor(t * 3) % 2 === 1 ? 1 : 0);

const crab: Mascot = {
  width: BODY_MAP[0].length * PX,
  height: (BODY_MAP.length + 2) * PX,
  bob: 2,
  bobSpeed: 2.2,
  pose: (t, walking) => crabStep(t, walking) * 2 + (crabBlinking(t) ? 1 : 0),
  draw(ctx, x, y, t, walking) {
    const top = y;
    const blinking = crabBlinking(t);
    const step = crabStep(t, walking);
    const paint = (rows: readonly string[], rowOffset: number) => {
      rows.forEach((line, r) => {
        for (let c = 0; c < line.length; c++) {
          const ch = line[c];
          if (ch === ".") continue;
          // A blink keeps only the lower half of each eye.
          const eye = ch === "o" && !(blinking && r === 1);
          ctx.fillStyle = eye ? "#17120F" : "#D97757";
          ctx.fillRect(x + c * PX, top + (r + rowOffset) * PX, PX - 0.5, PX - 0.5);
        }
      });
    };
    paint(BODY_MAP, 0);
    paint(LEGS[step], BODY_MAP.length);
  },
};

export function createClaudeScene(mode: ColorMode = "dark"): Scene {
  if (mode === "light") {
    return createSpriteScene({
      seed: 37,
      haloColor: "rgba(218, 114, 72, 0.28)",
      cloudLow: "rgba(212, 132, 96, 0.08)",
      cloudHigh: "rgba(202, 108, 72, 0.13)",
      glow: "rgba(222, 126, 86, 0.19)",
      secondaryGlow: "rgba(236, 178, 140, 0.16)",
      starOpacityScale: 0,
      ambientAlphaMax: 0.22,
      ambientPixelsOnly: true,
      ambientColors: ["#DF7F58", "#E89E78", "#C86440"],
      ambientGlyphs: ["{", "<", ";", "+", "%", ".", ":", "}"],
      sparkColors: ["#DF7F58", "#EB9D78", "#C9653F"],
      sparkAlpha: 0.52,
      emblemAlpha: 0.72,
      mascotAlpha: 0.88,
      createEmblem: () => createBurst("light"),
      mascot: crab,
    });
  }
  return createSpriteScene({
    seed: 37,
    haloColor: "rgba(217, 119, 87, 0.38)",
    cloudLow: "rgba(184, 168, 158, 0.10)",
    cloudHigh: "rgba(184, 168, 158, 0.17)",
    glow: "rgba(217, 119, 87, 0.07)",
    ambientColors: ["#D97757"],
    ambientGlyphs: ["{", "<", ";", "+", "%", ".", ":", "}"],
    sparkColors: ["#EBC7B4"],
    emblemAlpha: BURST_ALPHA,
    createEmblem: () => createBurst("dark"),
    mascot: crab,
  });
}
