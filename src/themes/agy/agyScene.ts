import { context2d, createCanvas } from "../shared/canvas";
import { hexToRgb, mixRgb, type Rgb } from "../shared/color";
import { createSpriteScene, type Mascot } from "../shared/scene";
import { createTileEmblem, writeRgb, type Emblem } from "../shared/tileEmblem";
import type { ColorMode, Scene } from "../types";
import { ANTIGRAVITY_PATH, ANTIGRAVITY_RAMPS } from "./logo";

const DARK_GLYPH_INK = "rgba(11, 14, 23, 0.55)";
const LIGHT_GLYPH_INK = "rgba(255, 255, 255, 0.54)";
const WHITE_RGB: Rgb = [255, 255, 255];

/* Same travelling highlight as the Claude burst. */
const SWEEP_SPEED = 1.6;
/* Anti-gravity: the logo hovers, and blocks stream off both feet. */
const FLOAT_PX = 8;
const FLOAT_SPEED = 1.3;
const TRAIL_BLOCKS = 5;
const TRAIL_BLOCK_PX = 9;
/** Logo side as a multiple of the scene radius. */
const SIZE = 2.1;

const LEFT_RGB = ANTIGRAVITY_RAMPS.left.map(hexToRgb);
const RIGHT_RGB = ANTIGRAVITY_RAMPS.right.map(hexToRgb);

/** Colour of the ramp at `t` in 0..1. */
function rampRgb(stops: readonly Rgb[], t: number): Rgb {
  const at = Math.min(0.9999, Math.max(0, t)) * (stops.length - 1);
  const i = Math.floor(at);
  return mixRgb(stops[i], stops[i + 1], at - i);
}

function createArch(mode: ColorMode): Emblem {
  const light = mode === "light";
  const trailColors = light ? ["#60A5FA", "#818CF8"] : ["#64B6F6", "#3886FB"];
  const probe = context2d(createCanvas(1, 1));
  let path: Path2D | null = null;
  /** Logo colour of every tile, by tile hash. */
  const base = new Map<number, Rgb>();
  let cosSweep = 1;
  let sinSweep = 0;

  return createTileEmblem({
    ink: light ? LIGHT_GLYPH_INK : DARK_GLYPH_INK,
    extent: SIZE / 2,
    float: { px: FLOAT_PX, speed: FLOAT_SPEED },

    prepare() {
      base.clear();
      path = typeof Path2D === "undefined" ? null : new Path2D(ANTIGRAVITY_PATH);
    },

    // Sampled from the real vector shape (24-unit view box).
    includes({ nx, ny, hash }) {
      const u = nx / SIZE + 0.5;
      const v = ny / SIZE + 0.5;
      if (!path || !probe?.isPointInPath(path, u * 24, v * 24)) return false;
      const side = Math.min(1, Math.max(0, (u - 0.38) / 0.24));
      const rgb = mixRgb(rampRgb(LEFT_RGB, v), rampRgb(RIGHT_RGB, v), side);
      base.set(hash, light ? mixRgb(rgb, WHITE_RGB, 0.24) : rgb);
      return true;
    },

    frame(t) {
      cosSweep = Math.cos(t * SWEEP_SPEED);
      sinSweep = Math.sin(t * SWEEP_SPEED);
    },

    color(tile, _t, out) {
      const glow = tile.cosA * cosSweep + tile.sinA * sinSweep;
      writeRgb(base.get(tile.hash) ?? WHITE_RGB, 0.8 + 0.2 * glow, out);
    },

    // Thrust trails under the two feet; they hover with the logo.
    underlay(ctx, t, centreX, centreY, radius) {
      const alpha = ctx.globalAlpha;
      const foot = radius * SIZE * 0.36;
      const top = centreY + radius * SIZE * 0.47;
      for (let side = 0; side < 2; side++) {
        ctx.fillStyle = trailColors[side];
        for (let i = 0; i < TRAIL_BLOCKS; i++) {
          const life = (t * 0.9 + i / TRAIL_BLOCKS + side * 0.1) % 1;
          const size = Math.max(2, TRAIL_BLOCK_PX * (1 - life));
          // Fades in as well as out, so new blocks do not pop into view.
          ctx.globalAlpha = alpha * 0.56 * Math.min(1, life * 6) * (1 - life);
          ctx.fillRect(
            centreX + (side === 0 ? -foot : foot) - size / 2 + Math.sin(t * 3 + i) * 3,
            top + life * radius * 0.38,
            size,
            size,
          );
        }
      }
    },
  });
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
      daylight: true,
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
