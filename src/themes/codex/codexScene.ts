import { context2d, createCanvas } from "../shared/canvas";
import { createSpriteScene, type Mascot } from "../shared/scene";
import { createRamp, createTileEmblem, type Emblem } from "../shared/tileEmblem";
import type { ColorMode, Scene } from "../types";
import { OPENAI_BLOSSOM_PATH } from "./logo";

/* Iconic OpenAI emerald-mint shades for the sampled Blossom emblem. */
const DARK_SHADES = ["#B6FCE0", "#5CF0B8", "#19C37D", "#12915D", "#0B5F3E"] as const;
const LIGHT_SHADES = ["#98E8C8", "#6BD8AE", "#3FC291", "#20A674", "#10885B"] as const;
const DARK_GLYPH_INK = "rgba(7, 20, 15, 0.56)";
const LIGHT_GLYPH_INK = "rgba(244, 255, 250, 0.56)";

const BLOSSOM_ALPHA = 0.9;
const SWEEP_SPEED = 1.5;
const TURN_SECONDS = 120;
const FLOAT_PX = 6;
const FLOAT_SPEED = 1.2;
const SIZE = 2.15;

function createBlossomEmblem(mode: ColorMode): Emblem {
  const ramp = createRamp(mode === "light" ? LIGHT_SHADES : DARK_SHADES);
  const probe = context2d(createCanvas(1, 1));
  let path: Path2D | null = null;
  let cosLight = 1;
  let sinLight = 0;

  return createTileEmblem({
    ink: mode === "light" ? LIGHT_GLYPH_INK : DARK_GLYPH_INK,
    extent: SIZE / 2,
    float: { px: FLOAT_PX, speed: FLOAT_SPEED },
    // The whole mosaic turns as one, so the tiles never slide against each other.
    turnSeconds: TURN_SECONDS,

    prepare() {
      path = typeof Path2D === "undefined" ? null : new Path2D(OPENAI_BLOSSOM_PATH);
    },

    // Sampled from the official OpenAI Blossom vector (24-unit view box).
    includes: ({ nx, ny }) =>
      !!path && !!probe?.isPointInPath(path, (nx / SIZE + 0.5) * 24, (ny / SIZE + 0.5) * 24),

    frame(t) {
      // The highlight sweeps in screen space: undo the turn of the mosaic.
      const angle = t * SWEEP_SPEED - (t / TURN_SECONDS) * Math.PI * 2;
      cosLight = Math.cos(angle);
      sinLight = Math.sin(angle);
    },

    color(tile, _t, out) {
      const light = tile.cosA * cosLight + tile.sinA * sinLight;
      const dist = Math.min(1, tile.dist / (SIZE * 0.52));
      ramp.write(0.25 + dist * 0.45 + tile.dither * 0.16 - light * 0.26, out);
    },
  });
}

/* OpenAI Blossom pixel critter matching AgentCrew. */
const BODY_MAP = [
  "...LL.LL...",
  ".BBB...BBB.",
  "BBLBBBBBLLB",
  ".BBEBBBEBB.",
  "BBBBBBBBBBB",
  ".BBDBBBDBB.",
  "BB.BDDDB.BB",
  ".BBB...BBB.",
  "...BB.BB...",
] as const;

const FEET = ["...B...B...", "..B.....B.."] as const;
const PX = 5;

const codexBlinking = (t: number) => t % 4.4 < 0.16;
const codexStep = (t: number, walking: boolean) => (walking && Math.floor(t * 3.2) % 2 === 1 ? 1 : 0);

const codexMascot: Mascot = {
  width: BODY_MAP[0].length * PX,
  height: (BODY_MAP.length + 1) * PX,
  bob: 3,
  bobSpeed: 2.0,
  pose: (t, walking) => codexStep(t, walking) * 2 + (codexBlinking(t) ? 1 : 0),
  draw(ctx, x, y, t, walking) {
    const blinking = codexBlinking(t);
    const step = codexStep(t, walking);
    const drawRows = (rows: readonly string[], rowOffset: number) => {
      rows.forEach((line, r) => {
        for (let c = 0; c < line.length; c++) {
          const ch = line[c];
          if (ch === ".") continue;
          if (ch === "E") ctx.fillStyle = blinking ? "#19C37D" : "#06291C";
          else if (ch === "L") ctx.fillStyle = "#86F0C5";
          else if (ch === "D") ctx.fillStyle = "#06291C";
          else ctx.fillStyle = "#19C37D";
          ctx.fillRect(x + c * PX, y + (r + rowOffset) * PX, PX - 0.5, PX - 0.5);
        }
      });
    };
    drawRows(BODY_MAP, 0);
    drawRows([FEET[step]], BODY_MAP.length);
  },
};

export function createCodexScene(mode: ColorMode = "dark"): Scene {
  if (mode === "light") {
    return createSpriteScene({
      seed: 71,
      haloColor: "rgba(42, 186, 130, 0.28)",
      cloudLow: "rgba(56, 178, 128, 0.08)",
      cloudHigh: "rgba(26, 158, 108, 0.13)",
      glow: "rgba(32, 178, 122, 0.18)",
      secondaryGlow: "rgba(104, 212, 168, 0.16)",
      daylight: true,
      ambientAlphaMax: 0.22,
      ambientPixelsOnly: true,
      ambientColors: ["#10B981", "#34D399", "#14B8A6"],
      ambientGlyphs: ["{", "}", "<", ">", "/", "+", ":", ";"],
      sparkColors: ["#10B981", "#34D399", "#059669"],
      sparkAlpha: 0.52,
      emblemAlpha: 0.72,
      mascotAlpha: 0.88,
      createEmblem: () => createBlossomEmblem("light"),
      mascot: codexMascot,
    });
  }
  return createSpriteScene({
    seed: 71,
    haloColor: "rgba(25, 195, 125, 0.36)",
    cloudLow: "rgba(116, 198, 166, 0.09)",
    cloudHigh: "rgba(116, 198, 166, 0.16)",
    glow: "rgba(16, 163, 127, 0.09)",
    ambientColors: ["#19C37D", "#5CF0B8", "#34D399"],
    ambientGlyphs: ["{", "}", "<", ">", "/", "+", ":", ";"],
    sparkColors: ["#86F0C5", "#19C37D", "#5CF0B8"],
    emblemAlpha: BLOSSOM_ALPHA,
    createEmblem: () => createBlossomEmblem("dark"),
    mascot: codexMascot,
  });
}
