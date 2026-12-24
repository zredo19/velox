import { smoothstep } from "../shared/dither";
import { createSpriteScene, type Mascot } from "../shared/scene";
import { createRamp, createTileEmblem, type Emblem } from "../shared/tileEmblem";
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
const BREATH_SPEED = 1.8;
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

/** How gradually tiles appear at the edge of a ray as it breathes, CSS px. */
const EDGE_SOFTNESS = 12;

function createBurst(mode: ColorMode): Emblem {
  const ramp = createRamp(mode === "light" ? LIGHT_SHADES : DARK_SHADES);
  // Per-ray scratch buffers, reused every frame.
  const dirX = new Float32Array(RAYS.length);
  const dirY = new Float32Array(RAYS.length);
  const reach = new Float32Array(RAYS.length);
  const halfWidth = new Float32Array(RAYS.length);
  let core = 0;
  let invLongest = 1;
  let cosSweep = 1;
  let sinSweep = 0;

  return createTileEmblem({
    ink: mode === "light" ? LIGHT_GLYPH_INK : DARK_GLYPH_INK,
    extent: MAX_RAY * (1 + BREATH) + 0.05,
    includes: ({ dist }) => dist <= MAX_RAY * (1 + BREATH) + 0.05,

    frame(t, radius) {
      const turn = (t / BURST_TURN_SECONDS) * Math.PI * 2;
      let longest = 0;
      for (let i = 0; i < RAYS.length; i++) {
        const [angle, length, widthRatio] = RAYS[i];
        dirX[i] = Math.cos(angle + turn);
        dirY[i] = Math.sin(angle + turn);
        reach[i] = radius * length * (1 + BREATH * Math.sin(t * BREATH_SPEED + i * 1.9));
        halfWidth[i] = radius * widthRatio;
        longest = Math.max(longest, reach[i]);
      }
      core = radius * 0.2;
      invLongest = 1 / longest;
      cosSweep = Math.cos(t * SWEEP_SPEED);
      sinSweep = Math.sin(t * SWEEP_SPEED);
    },

    color(tile, _t, out) {
      const { dx, dy } = tile;
      const dist = Math.hypot(dx, dy);
      // How far inside the shape the tile is (CSS px): the core disc or the best ray.
      let inside = core - dist;
      for (let i = 0; i < RAYS.length; i++) {
        const along = dx * dirX[i] + dy * dirY[i];
        // Behind the root, or further past the tip than the soft edge reaches.
        if (along < 0 || along > reach[i] + EDGE_SOFTNESS) continue;
        const across = Math.abs(dx * dirY[i] - dy * dirX[i]);
        // Rays are thick at the root and taper towards the tip.
        const width = halfWidth[i] * (1.2 - 0.35 * Math.min(1, along / reach[i]));
        inside = Math.max(inside, Math.min(width - across, reach[i] - along));
      }
      const coverage = smoothstep(-EDGE_SOFTNESS / 2, EDGE_SOFTNESS / 2, inside);
      if (coverage <= 0) {
        out.a = 0;
        return;
      }
      // Lower k is lighter, so the side facing the travelling highlight brightens.
      const light = tile.cosA * cosSweep + tile.sinA * sinSweep;
      ramp.write(dist * invLongest + tile.dither * 0.18 - light * SWEEP_DEPTH, out);
      out.a = coverage;
    },
  });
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
      daylight: true,
      ambientAlphaMax: 0.22,
      nebula: ["#D97757", "#A0527A"],
      ambientColors: ["#DF7F58", "#E89E78", "#C86440"],
      ambientGlyphs: ["{", "<", ";", "+", "%", ".", ":", "}"],
      sparkColors: ["#DF7F58", "#EB9D78", "#C9653F"],
      sparkAlpha: 0.52,
      emblemAlpha: 0.86,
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
    nebula: ["#D97757", "#A0527A"],
    ambientColors: ["#D97757"],
    ambientGlyphs: ["{", "<", ";", "+", "%", ".", ":", "}"],
    sparkColors: ["#EBC7B4"],
    emblemAlpha: BURST_ALPHA,
    createEmblem: () => createBurst("dark"),
    mascot: crab,
  });
}
