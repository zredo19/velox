import { context2d, createCanvas } from "../shared/canvas";
import { createSpriteScene, makeLogoMascot } from "../shared/scene";
import { createRamp, createTileEmblem, type Emblem } from "../shared/tileEmblem";
import type { ColorMode, Scene } from "../types";
import { OPENCODE_INNER_BLOCK_PATH, OPENCODE_OUTER_PATH } from "./logo";

/* Authentic OpenCode monochrome warm off-white + charcoal-slate inner counter shades. */
const DARK_OUTER_SHADES = ["#FFFFFF", "#F0ECE8", "#DCD6D0", "#B8B0AA"] as const;
const DARK_INNER_SHADES = ["#6E6864", "#55504C", "#423E3B"] as const;
const DARK_GLYPH_INK = "rgba(18, 16, 16, 0.58)";

const LIGHT_OUTER_SHADES = ["#8C857C", "#766F67", "#605A53", "#4A4540"] as const;
const LIGHT_INNER_SHADES = ["#CEC8C0", "#BFB8B0", "#B0A9A0"] as const;
const LIGHT_GLYPH_INK = "rgba(255, 253, 250, 0.56)";

const MARK_ALPHA = 0.9;
const SWEEP_SPEED = 1.35;
const FLOAT_PX = 6;
const FLOAT_SPEED = 1.1;
const SIZE = 2.05;

function createOpenCodeEmblem(mode: ColorMode): Emblem {
  const outer = createRamp(mode === "light" ? LIGHT_OUTER_SHADES : DARK_OUTER_SHADES);
  const inner = createRamp(mode === "light" ? LIGHT_INNER_SHADES : DARK_INNER_SHADES);
  const probe = context2d(createCanvas(1, 1));
  let outerPath: Path2D | null = null;
  let innerPath: Path2D | null = null;
  /** Hashes of the tiles that fill the counter of the "O". */
  const innerTiles = new Set<number>();
  let cosSweep = 1;
  let sinSweep = 0;

  return createTileEmblem({
    ink: mode === "light" ? LIGHT_GLYPH_INK : DARK_GLYPH_INK,
    extent: SIZE / 2,
    float: { px: FLOAT_PX, speed: FLOAT_SPEED },

    prepare() {
      innerTiles.clear();
      if (typeof Path2D === "undefined") return;
      outerPath = new Path2D(OPENCODE_OUTER_PATH);
      innerPath = new Path2D(OPENCODE_INNER_BLOCK_PATH);
    },

    // Sampled from the real OpenCode "O" vectors (24-unit view box).
    includes({ nx, ny, hash }) {
      if (!probe || !outerPath || !innerPath) return false;
      const x = (nx / SIZE + 0.5) * 24;
      const y = (ny / SIZE + 0.5) * 24;
      if (probe.isPointInPath(outerPath, x, y, "evenodd")) return true;
      if (!probe.isPointInPath(innerPath, x, y)) return false;
      innerTiles.add(hash);
      return true;
    },

    frame(t) {
      cosSweep = Math.cos(t * SWEEP_SPEED);
      sinSweep = Math.sin(t * SWEEP_SPEED);
    },

    color(tile, _t, out) {
      const light = tile.cosA * cosSweep + tile.sinA * sinSweep;
      if (innerTiles.has(tile.hash)) inner.write(0.45 + tile.dither * 0.22 - light * 0.2, out);
      else outer.write(0.35 + tile.dither * 0.18 - light * 0.28, out);
    },
  });
}

const opencodeDarkMark = makeLogoMascot({
  viewBox: [0, 0, 24, 24],
  layers: [
    { d: OPENCODE_INNER_BLOCK_PATH, fill: "#6E6864", opacity: 0.75 },
    { d: OPENCODE_OUTER_PATH, fill: "#E8E4DF", fillRule: "evenodd" },
  ],
  size: 38,
});

const opencodeLightMark = makeLogoMascot({
  viewBox: [0, 0, 24, 24],
  layers: [
    { d: OPENCODE_INNER_BLOCK_PATH, fill: "#A8A29E", opacity: 0.7 },
    { d: OPENCODE_OUTER_PATH, fill: "#57534E", fillRule: "evenodd" },
  ],
  size: 38,
});

export function createOpencodeScene(mode: ColorMode = "dark"): Scene {
  if (mode === "light") {
    return createSpriteScene({
      seed: 97,
      haloColor: "rgba(128, 122, 114, 0.24)",
      glow: "rgba(154, 148, 138, 0.16)",
      secondaryGlow: "rgba(176, 170, 162, 0.14)",
      daylight: true,
      ambientAlphaMax: 0.22,
      nebula: ["#6E7596", "#9A7B62"],
      ambientColors: ["#78716C", "#9A938B", "#57534E"],
      ambientGlyphs: ["[", "]", "{", "}", "_", ":", ".", "/"],
      sparkColors: ["#78716C", "#A8A29E", "#57534E"],
      sparkAlpha: 0.48,
      emblemAlpha: 0.88,
      createEmblem: () => createOpenCodeEmblem("light"),
      mascot: opencodeLightMark,
    });
  }
  return createSpriteScene({
    seed: 97,
    haloColor: "rgba(232, 228, 223, 0.24)",
    glow: "rgba(244, 240, 236, 0.06)",
    nebula: ["#8E93AD", "#B09A88"],
    ambientColors: ["#EDEAE6", "#A8A29E", "#78716C"],
    ambientGlyphs: ["[", "]", "{", "}", "_", ":", ".", "/"],
    sparkColors: ["#FFFFFF", "#D6D1CC", "#9E9893"],
    emblemAlpha: MARK_ALPHA,
    createEmblem: () => createOpenCodeEmblem("dark"),
    mascot: opencodeDarkMark,
  });
}
