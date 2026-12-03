import { context2d, createCanvas } from "../shared/canvas";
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
import { ANTIGRAVITY_PATH, ANTIGRAVITY_RAMPS } from "./logo";

const DARK_GLYPH_INK = "rgba(11, 14, 23, 0.55)";
const LIGHT_GLYPH_INK = "rgba(255, 255, 255, 0.54)";
const WHITE_RGB: RgbTuple = [255, 255, 255];

/* Same travelling highlight as the Claude burst. */
const SWEEP_SPEED = 1.6;
/* Anti-gravity: the logo hovers, and blocks stream off both feet. */
const FLOAT_PX = 8;
const FLOAT_SPEED = 1.3;
const TRAIL_BLOCKS = 5;
/** Logo side as a multiple of the scene radius. */
const SIZE = 2.1;

interface Cell {
  /** Offset of the block from the emblem centre, CSS px. */
  dx: number;
  dy: number;
  cosA: number;
  sinA: number;
  /** Atlas row. */
  shade: number;
  hash: number;
}

type RgbTuple = readonly [number, number, number];

/* Colours are snapped to this step per channel, so each block is a single drawImage. */
const COLOR_STEP = 20;

function hexToRgb(hex: string): RgbTuple {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function snapRgb([r, g, b]: RgbTuple): string {
  const sr = Math.min(255, Math.round(r / COLOR_STEP) * COLOR_STEP);
  const sg = Math.min(255, Math.round(g / COLOR_STEP) * COLOR_STEP);
  const sb = Math.min(255, Math.round(b / COLOR_STEP) * COLOR_STEP);
  return `rgb(${sr}, ${sg}, ${sb})`;
}

function mixRgb(a: RgbTuple, b: RgbTuple, k: number): RgbTuple {
  const inv = 1 - k;
  return [
    Math.round(a[0] * inv + b[0] * k),
    Math.round(a[1] * inv + b[1] * k),
    Math.round(a[2] * inv + b[2] * k),
  ];
}

const LEFT_RGB = ANTIGRAVITY_RAMPS.left.map(hexToRgb);
const RIGHT_RGB = ANTIGRAVITY_RAMPS.right.map(hexToRgb);

/** Colour of the ramp at `t` in 0..1 as an RGB tuple. */
function rampRgb(stops: readonly RgbTuple[], t: number): RgbTuple {
  const at = Math.min(0.9999, Math.max(0, t)) * (stops.length - 1);
  const i = Math.floor(at);
  return mixRgb(stops[i], stops[i + 1], at - i);
}

/** The blocks of the logo, sampled once per size from the real vector shape. */
function sampleCells(radius: number, light: boolean): { cells: Cell[]; palette: string[] } {
  const palette: string[] = [];
  const paletteIndex = new Map<string, number>();
  const ctx = context2d(createCanvas(1, 1));
  if (!ctx) return { cells: [], palette };
  const path = new Path2D(ANTIGRAVITY_PATH);
  const count = Math.ceil((radius * SIZE) / CELL);
  const unit = 24 / count; // viewBox units per block
  const cells: Cell[] = [];
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      const u = (col + 0.5) / count;
      const v = (row + 0.5) / count;
      if (!ctx.isPointInPath(path, (col + 0.5) * unit, (row + 0.5) * unit)) continue;
      const side = Math.min(1, Math.max(0, (u - 0.38) / 0.24));
      const baseRgb = mixRgb(rampRgb(LEFT_RGB, v), rampRgb(RIGHT_RGB, v), side);
      const color = snapRgb(light ? mixRgb(baseRgb, WHITE_RGB, 0.24) : baseRgb);
      let shade = paletteIndex.get(color);
      if (shade === undefined) {
        shade = palette.push(color) - 1;
        paletteIndex.set(color, shade);
      }
      const dx = (col - count / 2) * CELL;
      const dy = (row - count / 2) * CELL;
      const angle = Math.atan2(dy, dx);
      cells.push({
        dx,
        dy,
        cosA: Math.cos(angle),
        sinA: Math.sin(angle),
        shade,
        hash: cellShimmerHash(dx / CELL, dy / CELL),
      });
    }
  }
  return { cells, palette };
}

function createArch(mode: ColorMode): Emblem {
  const light = mode === "light";
  const glyphInk = light ? LIGHT_GLYPH_INK : DARK_GLYPH_INK;
  let radius = 90;
  let sampledRadius = Number.NaN;
  let cells: Cell[] = [];
  let palette: string[] = [];
  let atlas: GlyphAtlas | null = null;
  let atlasDpr = 0;

  return {
    prepare(nextRadius, dpr) {
      radius = nextRadius;
      if (sampledRadius !== nextRadius) {
        sampledRadius = nextRadius;
        const sampled = sampleCells(radius, light);
        cells = sampled.cells;
        palette = sampled.palette;
        atlas = null;
      }
      if (!atlas || atlasDpr !== dpr) {
        atlas = createGlyphAtlas(dpr, glyphInk, palette);
        atlasDpr = dpr;
      }
    },

    /* The hover runs on the compositor, so it glides instead of stepping at 15 fps. */
    float: { px: FLOAT_PX, speed: FLOAT_SPEED },

    draw(ctx, t, centreX, centreY) {
      if (!atlas) return;
      const { canvas, tile } = atlas;
      const x0 = Math.round(centreX);
      const y0 = Math.round(centreY);

      // Thrust trails under the two feet (they float with the logo).
      const foot = radius * SIZE * 0.36;
      const base = y0 + radius * SIZE * 0.47;
      for (let side = 0; side < 2; side++) {
        ctx.fillStyle = light
          ? side === 0
            ? "#60A5FA"
            : "#818CF8"
          : side === 0
            ? "#64B6F6"
            : "#3886FB";
        for (let i = 0; i < TRAIL_BLOCKS; i++) {
          const life = (t * 0.9 + i / TRAIL_BLOCKS + side * 0.1) % 1;
          const size = Math.max(2, BLOCK * (1 - life));
          ctx.globalAlpha = (light ? 0.58 : 0.55) * (1 - life);
          ctx.fillRect(
            x0 + (side === 0 ? -foot : foot) - size / 2 + Math.sin(t * 3 + i) * 3,
            base + life * radius * 0.38,
            size,
            size,
          );
        }
      }

      const tick = shimmerTick(t);
      const sweep = t * SWEEP_SPEED;
      const cosSweep = Math.cos(sweep);
      const sinSweep = Math.sin(sweep);
      for (const cell of cells) {
        const light = cell.cosA * cosSweep + cell.sinA * sinSweep;
        ctx.globalAlpha = 0.8 + 0.2 * light;
        const glyph = shimmerGlyphFromHash(cell.hash, tick);
        ctx.drawImage(
          canvas,
          glyph * tile,
          cell.shade * tile,
          tile,
          tile,
          x0 + cell.dx,
          y0 + cell.dy,
          BLOCK,
          BLOCK,
        );
      }
      ctx.globalAlpha = 1;
    },
  };
}

/* A little hovering bot. a = antenna light, X = shell, v = visor, E = eye. */
const BOT_MAP = [
  ".....aa.....",
  ".....XX.....",
  "..XXXXXXXX..",
  ".XXXXXXXXXX.",
  ".XvvvvvvvvX.",
  ".XvEEvvEEvX.",
  ".XvvvvvvvvX.",
  ".XXXXXXXXXX.",
  "X.XXXXXXXX.X",
  "..XX....XX..",
] as const;

const PX = 5;
/* Shell colour per row, top to bottom. */
const SHELL = ["#8F64B4", "#8F64B4", "#706ECE", "#706ECE", "#4A81F0", "#4A81F0", "#4285F4", "#3886FB", "#47A8DC", "#43AEAB"];
const LIGHTS = ["#F6912E", "#EF5442", "#DBB131", "#7CC251"];
const FLAMES = ["#F6912E", "#DBB131", "#EF5442"];
const FLAME_ROWS = 2;

const botBlinking = (t: number) => t % 4 < 0.16;

const bot: Mascot = {
  width: BOT_MAP[0].length * PX,
  height: (BOT_MAP.length + FLAME_ROWS) * PX,
  bob: 7,
  bobSpeed: 1.7,
  pose: (t) => Math.floor(t * 9) * 8 + (Math.floor(t * 2) % LIGHTS.length) * 2 + (botBlinking(t) ? 1 : 0),
  draw(ctx, x, y, t) {
    const top = y;
    const blinking = botBlinking(t);
    BOT_MAP.forEach((line, r) => {
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (ch === ".") continue;
        if (ch === "a") ctx.fillStyle = LIGHTS[Math.floor(t * 2) % LIGHTS.length];
        else if (ch === "v") ctx.fillStyle = "#0B0E17";
        else if (ch === "E") ctx.fillStyle = blinking ? "#0B0E17" : "#9ED0FF";
        else ctx.fillStyle = SHELL[r];
        ctx.fillRect(x + c * PX, top + r * PX, PX - 0.5, PX - 0.5);
      }
    });
    // Thrusters flicker under both legs.
    const flicker = Math.floor(t * 9);
    for (const column of [2, 8]) {
      const length = 1 + ((flicker + column) % FLAME_ROWS);
      for (let i = 0; i < length; i++) {
        ctx.fillStyle = FLAMES[(flicker + i + column) % FLAMES.length];
        ctx.fillRect(x + column * PX, top + (BOT_MAP.length + i) * PX, PX * 2 - 0.5, PX - 0.5);
      }
    }
  },
};

export function createAgyScene(mode: ColorMode = "dark"): Scene {
  if (mode === "light") {
    return createSpriteScene({
      seed: 53,
      haloColor: "rgba(78, 138, 240, 0.28)",
      cloudLow: "rgba(96, 152, 236, 0.085)",
      cloudHigh: "rgba(118, 132, 232, 0.13)",
      glow: "rgba(72, 136, 240, 0.18)",
      secondaryGlow: "rgba(156, 138, 236, 0.15)",
      starOpacityScale: 0,
      ambientAlphaMax: 0.22,
      ambientPixelsOnly: true,
      ambientColors: ["#3B82F6", "#8B5CF6", "#14B8A6", "#F59E0B"],
      ambientGlyphs: ["{", "<", "^", "+", "%", ".", ":", "}"],
      sparkColors: ["#3B82F6", "#8B5CF6", "#10B981", "#F97316"],
      sparkAlpha: 0.52,
      emblemAlpha: 0.72,
      mascotAlpha: 0.88,
      createEmblem: () => createArch("light"),
      mascot: bot,
    });
  }
  return createSpriteScene({
    seed: 53,
    haloColor: "rgba(66, 133, 244, 0.38)",
    cloudLow: "rgba(148, 163, 200, 0.10)",
    cloudHigh: "rgba(148, 163, 200, 0.17)",
    glow: "rgba(66, 133, 244, 0.09)",
    ambientColors: ["#4285F4", "#8F64B4", "#43AEAB", "#4285F4", "#F6912E"],
    ambientGlyphs: ["{", "<", "^", "+", "%", ".", ":", "}"],
    sparkColors: ["#9ED0FF", "#F6912E", "#7CC251", "#EF5442", "#8F64B4"],
    // Was 0.7 + 0.2 * light per block; now 0.8 + 0.2 * light, times this: a touch brighter.
    emblemAlpha: 0.97,
    createEmblem: () => createArch("dark"),
    mascot: bot,
  });
}
