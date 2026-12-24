import { createSpriteScene, makePixelMascot } from "../shared/scene";
import { createRamp, createTileEmblem, type Emblem, type EmblemTile } from "../shared/tileEmblem";
import type { ColorMode, Scene } from "../types";

function createShapeEmblem(config: {
  /** From the lit side to the shaded one. */
  shades: readonly string[];
  ink: string;
  sweepSpeed: number;
  floatPx?: number;
  floatSpeed?: number;
  /** `step` is the side of one tile; everything is in emblem radii. */
  test: (nx: number, ny: number, dist: number, angle: number, step: number) => boolean;
  shadeAt: (tile: EmblemTile, t: number, cosSweep: number, sinSweep: number) => number;
}): Emblem {
  const ramp = createRamp(config.shades);
  let cosSweep = 1;
  let sinSweep = 0;
  let step = 0.1;
  return createTileEmblem({
    ink: config.ink,
    extent: 1.15,
    float: config.floatPx
      ? { px: config.floatPx, speed: config.floatSpeed ?? 1.2 }
      : undefined,
    prepare(radius, pitch) {
      step = pitch / radius;
    },
    includes: ({ nx, ny, dist }) =>
      dist <= 1.12 && config.test(nx, ny, dist, Math.atan2(ny, nx), step),
    frame(t) {
      cosSweep = Math.cos(t * config.sweepSpeed);
      sinSweep = Math.sin(t * config.sweepSpeed);
    },
    color(tile, t, out) {
      ramp.write(config.shadeAt(tile, t, cosSweep, sinSweep), out);
    },
  });
}

/* ---- 1. Tokyo Night: Neon Torii Gate & Lantern Spirit -------------------------------- */

const tokyoMascot = makePixelMascot({
  bodyMap: [
    "...AAAAA...",
    "..LLLLLLL..",
    ".BBBBBBBBB.",
    ".BBEBBBEBB.",
    ".BBBBBBBBB.",
    ".BBDBBBDBB.",
    "..BBBBBBB..",
    "...AAAAA...",
  ],
  feet: ["...B...B...", "..B.....B.."],
  colors: {
    B: "#7AA2F7",
    L: "#B4D0FF",
    A: "#BB9AF7",
    E: "#131522",
    D: "#131522",
  },
  blinkBg: "#7AA2F7",
  bob: 4,
});

export function createTokyoNightScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  return createSpriteScene({
    seed: 109,
    haloColor: light ? "rgba(84, 128, 232, 0.28)" : "rgba(122, 162, 247, 0.36)",
    cloudLow: light ? "rgba(96, 140, 232, 0.085)" : "rgba(122, 162, 247, 0.09)",
    cloudHigh: light ? "rgba(138, 118, 228, 0.13)" : "rgba(187, 154, 247, 0.16)",
    glow: light ? "rgba(92, 118, 232, 0.18)" : "rgba(122, 162, 247, 0.09)",
    ...(light
      ? {
          secondaryGlow: "rgba(116, 182, 244, 0.16)",
          daylight: true,
          ambientAlphaMax: 0.22,
          ambientPixelsOnly: true,
          sparkAlpha: 0.52,
          mascotAlpha: 0.88,
        }
      : {}),
    ambientColors: light ? ["#5A7CE8", "#60A5FA", "#9D7CF0"] : ["#7AA2F7", "#BB9AF7", "#7DCFFF"],
    ambientGlyphs: ["{", "}", "λ", ":", ".", "+", "/", "*"],
    sparkColors: light ? ["#38BDF8", "#6366F1", "#EC4899"] : ["#7DCFFF", "#BB9AF7", "#F7768E"],
    emblemAlpha: light ? 0.72 : 0.9,
    createEmblem: () =>
      createShapeEmblem({
        shades: light
          ? ["#93C5FD", "#7CA8F8", "#658AF2", "#7E74E8", "#5A65D6"]
          : ["#C0CAF5", "#7DCFFF", "#7AA2F7", "#BB9AF7", "#565F89"],
        ink: light ? "rgba(255, 255, 255, 0.55)" : "rgba(19, 21, 34, 0.56)",
        sweepSpeed: 1.35,
        floatPx: 6,
        floatSpeed: 1.15,
        // Iconic minimalist Torii gate silhouette
        test: (nx, ny) => {
          const topBeam = ny >= -0.68 && ny <= -0.44 && Math.abs(nx) <= 0.98 - Math.max(0, ny + 0.58) * 0.6;
          const midBeam = ny >= -0.26 && ny <= -0.1 && Math.abs(nx) <= 0.74;
          const centerPost = ny >= -0.46 && ny <= -0.1 && Math.abs(nx) <= 0.1;
          const leftPillar = ny >= -0.46 && ny <= 0.82 && Math.abs(nx + 0.46) <= 0.11;
          const rightPillar = ny >= -0.46 && ny <= 0.82 && Math.abs(nx - 0.46) <= 0.11;
          return topBeam || midBeam || centerPost || leftPillar || rightPillar;
        },
        shadeAt: (cell, _t, cosSweep, sinSweep) =>
          0.35 + (cell.ny + 0.8) * 0.28 + cell.dither * 0.16 - (cell.cosA * cosSweep + cell.sinA * sinSweep) * 0.24,
      }),
    mascot: tokyoMascot,
  });
}

/* ---- 2. Catppuccin Mocha: Pastel Crescent Moon & Cozy Cat ---------------------------- */

const catppuccinMascot = makePixelMascot({
  bodyMap: [
    ".BB.....BB.",
    ".BBB...BBB.",
    ".BLLLLLLLB.",
    ".BBEBBBEBB.",
    ".BBBBABBBB.",
    ".BBDBBBDBB.",
    "..BBBBBBB..",
    "..BBBBBBB..",
  ],
  feet: ["..BB...BB..", ".BB.....BB."],
  colors: {
    B: "#CBA6F7",
    L: "#E2CCFF",
    A: "#F5C2E7",
    E: "#181825",
    D: "#313244",
  },
  blinkBg: "#CBA6F7",
  bob: 3,
});

export function createCatppuccinScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  return createSpriteScene({
    seed: 131,
    haloColor: light ? "rgba(168, 118, 242, 0.28)" : "rgba(203, 166, 247, 0.34)",
    cloudLow: light ? "rgba(168, 128, 238, 0.085)" : "rgba(203, 166, 247, 0.09)",
    cloudHigh: light ? "rgba(224, 120, 184, 0.13)" : "rgba(245, 194, 231, 0.15)",
    glow: light ? "rgba(168, 118, 242, 0.19)" : "rgba(203, 166, 247, 0.08)",
    ...(light
      ? {
          secondaryGlow: "rgba(236, 152, 200, 0.16)",
          daylight: true,
          ambientAlphaMax: 0.22,
          ambientPixelsOnly: true,
          sparkAlpha: 0.52,
          mascotAlpha: 0.88,
        }
      : {}),
    ambientColors: light ? ["#A855F7", "#EC4899", "#60A5FA", "#14B8A6"] : ["#CBA6F7", "#F5C2E7", "#89B4FA", "#94E2D5"],
    ambientGlyphs: ["✦", "·", "{", "}", "+", ":", ".", "*"],
    sparkColors: light ? ["#EC4899", "#A855F7", "#F59E0B"] : ["#F5C2E7", "#CBA6F7", "#F9E2AF"],
    emblemAlpha: light ? 0.72 : 0.9,
    createEmblem: () =>
      createShapeEmblem({
        shades: light
          ? ["#F0A8CE", "#E28EC8", "#C88FF2", "#AA74EA", "#8B54DC"]
          : ["#F5E0DC", "#F5C2E7", "#CBA6F7", "#89B4FA", "#585B70"],
        ink: light ? "rgba(255, 255, 255, 0.55)" : "rgba(24, 24, 37, 0.55)",
        sweepSpeed: 1.25,
        floatPx: 7,
        floatSpeed: 1.1,
        // Dreamy crescent moon + tiny companion star
        test: (nx, ny, dist, _angle, step) => {
          const inMoon = dist <= 0.94 && Math.hypot(nx - 0.36, ny + 0.18) >= 0.72;
          // Centred on a tile, or the little star comes out lopsided.
          const onTile = (v: number) => (Math.floor(v / step) + 0.5) * step;
          const inStar = Math.abs(nx - onTile(0.44)) + Math.abs(ny - onTile(-0.24)) <= step * 3.1;
          return inMoon || inStar;
        },
        shadeAt: (cell, _t, cosSweep, sinSweep) =>
          0.26 + cell.dist * 0.42 + cell.dither * 0.16 - (cell.cosA * cosSweep + cell.sinA * sinSweep) * 0.26,
      }),
    mascot: catppuccinMascot,
  });
}

/* ---- 3. Synthwave '84: Striped Retrowave Sun & Visor Bot ----------------------------- */

const synthwaveMascot = makePixelMascot({
  bodyMap: [
    "....AAA....",
    "..BBBBBBB..",
    ".BDDDDDDDB.",
    ".BEEEEEEBB.",
    ".BDDDDDDDB.",
    ".BBBBBBBBB.",
    "..BBBBBBB..",
    "..BB...BB..",
  ],
  feet: ["..AA...AA..", ".AA.....AA."],
  colors: {
    B: "#FF2E97",
    A: "#FFD319",
    D: "#120B1F",
    E: "#00F0FF",
  },
  blinkBg: "#120B1F",
  bob: 6,
  bobSpeed: 1.8,
});

export function createSynthwaveScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  return createSpriteScene({
    seed: 157,
    haloColor: light ? "rgba(232, 88, 162, 0.28)" : "rgba(255, 46, 151, 0.38)",
    cloudLow: light ? "rgba(176, 118, 236, 0.085)" : "rgba(189, 147, 249, 0.10)",
    cloudHigh: light ? "rgba(232, 98, 168, 0.13)" : "rgba(255, 46, 151, 0.16)",
    glow: light ? "rgba(232, 82, 158, 0.18)" : "rgba(255, 46, 151, 0.10)",
    ...(light
      ? {
          secondaryGlow: "rgba(56, 200, 232, 0.16)",
          daylight: true,
          ambientAlphaMax: 0.22,
          ambientPixelsOnly: true,
          sparkAlpha: 0.52,
          mascotAlpha: 0.88,
        }
      : {}),
    ambientColors: light ? ["#E11D80", "#06B6D4", "#F59E0B"] : ["#FF2E97", "#00F0FF", "#FFD319"],
    ambientGlyphs: ["/", "\\", "=", "+", ":", ".", "*", "^"],
    sparkColors: light ? ["#06B6D4", "#EC4899", "#F59E0B"] : ["#00F0FF", "#FF2E97", "#FFD319"],
    emblemAlpha: light ? 0.72 : 0.92,
    createEmblem: () =>
      createShapeEmblem({
        shades: light
          ? ["#F8CF62", "#F5A64E", "#EE729A", "#DF4C91", "#AE5CD8"]
          : ["#FFF275", "#FFD319", "#FF8C42", "#FF2E97", "#9D2EC5"],
        ink: light ? "rgba(255, 255, 255, 0.54)" : "rgba(18, 11, 31, 0.52)",
        sweepSpeed: 1.5,
        floatPx: 6,
        floatSpeed: 1.25,
        // Classic 80s sliced sunset disc
        test: (_nx, ny, dist) => {
          if (dist > 0.96) return false;
          if (ny > 0.08) {
            const stripe = (ny - 0.08) * 5.2;
            const frac = stripe - Math.floor(stripe);
            const cutWidth = 0.18 + (ny - 0.08) * 0.42;
            if (frac < cutWidth) return false;
          }
          return true;
        },
        shadeAt: (cell, t) =>
          (cell.ny + 0.96) / 1.92 + cell.dither * 0.12 - Math.sin(t * 2 + cell.nx * 2) * 0.06,
      }),
    mascot: synthwaveMascot,
  });
}

/* ---- 4. Nord Frost: Crystalline Snowflake & Arctic Spirit ---------------------------- */

const nordMascot = makePixelMascot({
  bodyMap: [
    ".BB.....BB.",
    ".BLLLLLLLB.",
    ".BBBBBBBBB.",
    ".BBEBBBEBB.",
    ".BBBBABBBB.",
    "..BBBBBBB..",
    "..BLLLLLB..",
    "...BB.BB...",
  ],
  feet: ["...B...B...", "..B.....B.."],
  colors: {
    B: "#88C0D0",
    L: "#D8DEE9",
    A: "#5E81AC",
    E: "#181E28",
  },
  blinkBg: "#88C0D0",
  bob: 3,
});

export function createNordScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  return createSpriteScene({
    seed: 181,
    haloColor: light ? "rgba(74, 148, 192, 0.28)" : "rgba(136, 192, 208, 0.34)",
    cloudLow: light ? "rgba(92, 152, 192, 0.085)" : "rgba(129, 161, 193, 0.10)",
    cloudHigh: light ? "rgba(76, 130, 174, 0.13)" : "rgba(216, 222, 233, 0.16)",
    glow: light ? "rgba(68, 154, 198, 0.18)" : "rgba(136, 192, 208, 0.08)",
    ...(light
      ? {
          secondaryGlow: "rgba(116, 182, 218, 0.16)",
          daylight: true,
          ambientAlphaMax: 0.22,
          ambientPixelsOnly: true,
          sparkAlpha: 0.52,
          mascotAlpha: 0.88,
        }
      : {}),
    ambientColors: light ? ["#38BDF8", "#60A5FA", "#64748B"] : ["#88C0D0", "#81A1C1", "#E5E9F0"],
    ambientGlyphs: ["*", "+", "·", ":", ".", "<", ">", "/"],
    sparkColors: light ? ["#38BDF8", "#22D3EE", "#5E81AC"] : ["#ECEFF4", "#88C0D0", "#8FBCBB"],
    emblemAlpha: light ? 0.74 : 0.88,
    createEmblem: () =>
      createShapeEmblem({
        shades: light
          ? ["#98CFE8", "#76B6DA", "#5A9DC8", "#4782B2", "#386B98"]
          : ["#ECEFF4", "#D8DEE9", "#88C0D0", "#81A1C1", "#5E81AC"],
        ink: light ? "rgba(255, 255, 255, 0.56)" : "rgba(24, 30, 40, 0.56)",
        sweepSpeed: 1.2,
        floatPx: 5,
        floatSpeed: 1.0,
        // 6-fold polar snowflake crystal
        test: (_nx, _ny, dist, angle) => {
          if (dist > 0.98) return false;
          if (dist < 0.22) return true;
          const sector = ((angle % (Math.PI / 3)) + Math.PI / 3) % (Math.PI / 3);
          const dAng = Math.min(sector, Math.PI / 3 - sector);
          const perp = dist * Math.sin(dAng);
          const onArm = perp <= 0.11;
          const onBranch = dist > 0.42 && dist < 0.78 && Math.abs(perp - (dist - 0.42) * 0.75) < 0.075;
          return onArm || onBranch;
        },
        shadeAt: (cell, _t, cosSweep, sinSweep) =>
          0.22 + cell.dist * 0.52 + cell.dither * 0.16 - (cell.cosA * cosSweep + cell.sinA * sinSweep) * 0.24,
      }),
    mascot: nordMascot,
  });
}

/* ---- 5. Dracula: Gothic Crest & Pixel Bat -------------------------------------------- */

const draculaMascot = makePixelMascot({
  bodyMap: [
    ".B.......B.",
    "BBB..B..BBB",
    "BBBBBBBBBBB",
    "BBBEBBBEBBB",
    ".BBBBBBBBB.",
    "..BBAAABB..",
    "...BBBBB...",
    "....B.B....",
  ],
  feet: ["....B.B....", "...B...B..."],
  colors: {
    B: "#BD93F9",
    A: "#FF79C6",
    E: "#50FA7B",
  },
  blinkBg: "#171824",
  bob: 6,
  bobSpeed: 2.3,
});

const draculaLightMascot = makePixelMascot({
  bodyMap: [
    ".B.......B.",
    "BBB..B..BBB",
    "BBBBBBBBBBB",
    "BBBEBBBEBBB",
    ".BBBBBBBBB.",
    "..BBAAABB..",
    "...BBBBB...",
    "....B.B....",
  ],
  feet: ["....B.B....", "...B...B..."],
  colors: {
    B: "#8E6BF2",
    A: "#EC6DB8",
    E: "#1E1240",
  },
  blinkBg: "#8E6BF2",
  bob: 6,
  bobSpeed: 2.3,
});

export function createDraculaScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  return createSpriteScene({
    seed: 211,
    haloColor: light ? "rgba(146, 108, 240, 0.28)" : "rgba(189, 147, 249, 0.36)",
    cloudLow: light ? "rgba(154, 122, 236, 0.085)" : "rgba(189, 147, 249, 0.09)",
    cloudHigh: light ? "rgba(226, 114, 186, 0.13)" : "rgba(255, 121, 198, 0.14)",
    glow: light ? "rgba(138, 100, 238, 0.19)" : "rgba(189, 147, 249, 0.08)",
    ...(light
      ? {
          secondaryGlow: "rgba(232, 132, 196, 0.16)",
          daylight: true,
          ambientAlphaMax: 0.22,
          ambientPixelsOnly: true,
          sparkAlpha: 0.52,
          mascotAlpha: 0.88,
        }
      : {}),
    ambientColors: light ? ["#8B5CF6", "#EC4899", "#10B981", "#38BDF8"] : ["#BD93F9", "#FF79C6", "#50FA7B", "#8BE9FD"],
    ambientGlyphs: ["{", "}", ";", "+", ":", ".", "*", "^"],
    sparkColors: light ? ["#EC4899", "#8B5CF6", "#10B981"] : ["#FF79C6", "#BD93F9", "#50FA7B"],
    emblemAlpha: light ? 0.72 : 0.9,
    createEmblem: () =>
      createShapeEmblem({
        shades: light
          ? ["#E69ED6", "#D48CEB", "#B890F8", "#9B70F0", "#7D4FE2"]
          : ["#F8F8F2", "#FF79C6", "#BD93F9", "#8E63D6", "#58418C"],
        ink: light ? "rgba(255, 255, 255, 0.55)" : "rgba(23, 24, 36, 0.56)",
        sweepSpeed: 1.45,
        floatPx: 7,
        floatSpeed: 1.35,
        // Winged gothic emblem inside an eclipse ring
        test: (nx, ny, dist) => {
          const ring = dist >= 0.78 && dist <= 0.96;
          const ax = Math.abs(nx);
          const wing =
            ax <= 0.68 &&
            ny >= -0.26 + ax * 0.25 &&
            ny <= 0.3 - ax * 0.12 &&
            !(ax > 0.25 && ny > 0.08 && Math.hypot(ax - 0.42, ny - 0.26) < 0.24);
          const ears = ax >= 0.06 && ax <= 0.2 && ny >= -0.42 && ny <= -0.18;
          return ring || wing || ears;
        },
        shadeAt: (cell, _t, cosSweep, sinSweep) =>
          0.32 + cell.dist * 0.38 + cell.dither * 0.16 - (cell.cosA * cosSweep + cell.sinA * sinSweep) * 0.26,
      }),
    mascot: light ? draculaLightMascot : draculaMascot,
  });
}

/* ---- 6. Gruvbox Dark: Retro Solar Compass & Amber Bot -------------------------------- */

const gruvboxMascot = makePixelMascot({
  bodyMap: [
    "....AAA....",
    "..BLLLLLB..",
    ".BBBBBBBBB.",
    ".BBEBBBEBB.",
    ".BBBBBBBBB.",
    ".BBDDDDDBB.",
    "..BBBBBBB..",
    "...BB.BB...",
  ],
  feet: ["...B...B...", "..B.....B.."],
  colors: {
    B: "#FABD2F",
    L: "#FBF1C7",
    A: "#FE8019",
    E: "#1B1917",
    D: "#282828",
  },
  blinkBg: "#FABD2F",
  bob: 3,
});

export function createGruvboxScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  return createSpriteScene({
    seed: 239,
    haloColor: light ? "rgba(218, 146, 26, 0.28)" : "rgba(250, 189, 47, 0.34)",
    cloudLow: light ? "rgba(206, 152, 46, 0.08)" : "rgba(213, 196, 161, 0.08)",
    cloudHigh: light ? "rgba(218, 122, 34, 0.13)" : "rgba(250, 189, 47, 0.14)",
    glow: light ? "rgba(222, 152, 32, 0.18)" : "rgba(254, 128, 25, 0.08)",
    ...(light
      ? {
          secondaryGlow: "rgba(226, 146, 72, 0.16)",
          daylight: true,
          ambientAlphaMax: 0.22,
          ambientPixelsOnly: true,
          sparkAlpha: 0.52,
          mascotAlpha: 0.88,
        }
      : {}),
    ambientColors: light ? ["#D97706", "#EA580C", "#65A30D", "#0D9488"] : ["#FABD2F", "#FE8019", "#B8BB26", "#83A598"],
    ambientGlyphs: ["$", ">", "{", "}", "+", ":", ".", ";"],
    sparkColors: light ? ["#D97706", "#EA580C", "#CA8A04"] : ["#FBF1C7", "#FABD2F", "#FE8019"],
    emblemAlpha: light ? 0.72 : 0.9,
    createEmblem: () =>
      createShapeEmblem({
        shades: light
          ? ["#F0C45C", "#E8A63C", "#DE8626", "#CA681C", "#AE4F14"]
          : ["#FBF1C7", "#FABD2F", "#FE8019", "#D65D0E", "#9D4208"],
        ink: light ? "rgba(255, 250, 240, 0.55)" : "rgba(27, 25, 23, 0.56)",
        sweepSpeed: 1.3,
        floatPx: 5,
        floatSpeed: 1.1,
        // Retro sun compass: double ring + 4 cardinal spikes + solid center
        test: (nx, ny, dist) => {
          const core = dist <= 0.32;
          const ring = dist >= 0.58 && dist <= 0.74;
          const cardinal =
            (Math.abs(nx) <= 0.1 && Math.abs(ny) <= 1.0) ||
            (Math.abs(ny) <= 0.1 && Math.abs(nx) <= 1.0);
          return core || ring || cardinal;
        },
        shadeAt: (cell, _t, cosSweep, sinSweep) =>
          0.26 + cell.dist * 0.46 + cell.dither * 0.16 - (cell.cosA * cosSweep + cell.sinA * sinSweep) * 0.25,
      }),
    mascot: gruvboxMascot,
  });
}

/* ---- 7. Matrix Rain: Phosphor Digital Core & Cyber Bug ------------------------------- */

const matrixMascot = makePixelMascot({
  bodyMap: [
    ".A.......A.",
    "..B.....B..",
    ".BLLLLLLLB.",
    ".BBEBBBEBB.",
    "BBBBBBBBBBB",
    ".BBDBBBDBB.",
    "..BBBBBBB..",
    "..B.B.B.B..",
  ],
  feet: ["..B.B.B.B..", ".B..B.B..B."],
  colors: {
    B: "#00E676",
    L: "#80FFBF",
    A: "#39FF14",
    E: "#041208",
    D: "#041208",
  },
  blinkBg: "#00E676",
  bob: 3,
});

export function createMatrixScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  return createSpriteScene({
    seed: 277,
    haloColor: light ? "rgba(32, 178, 108, 0.28)" : "rgba(0, 255, 127, 0.32)",
    cloudLow: light ? "rgba(44, 174, 112, 0.08)" : "rgba(0, 230, 118, 0.08)",
    cloudHigh: light ? "rgba(24, 152, 92, 0.13)" : "rgba(57, 255, 20, 0.14)",
    glow: light ? "rgba(28, 174, 104, 0.18)" : "rgba(0, 255, 127, 0.08)",
    ...(light
      ? {
          secondaryGlow: "rgba(86, 206, 144, 0.16)",
          daylight: true,
          ambientAlphaMax: 0.22,
          ambientPixelsOnly: true,
          sparkAlpha: 0.52,
          mascotAlpha: 0.88,
        }
      : {}),
    ambientColors: light ? ["#10B981", "#16A34A", "#34D399"] : ["#00FF7F", "#39FF14", "#00C853"],
    ambientGlyphs: ["0", "1", "ﾊ", "ﾐ", "ﾋ", ":", ".", "+"],
    sparkColors: light ? ["#16A34A", "#10B981", "#059669"] : ["#B9F6CA", "#00FF7F", "#39FF14"],
    emblemAlpha: light ? 0.72 : 0.9,
    createEmblem: () =>
      createShapeEmblem({
        shades: light
          ? ["#8AE6B6", "#5CD696", "#34BE76", "#1CA25C", "#0E8547"]
          : ["#D4FFE8", "#69F0AE", "#00E676", "#00A152", "#005C2E"],
        ink: light ? "rgba(244, 255, 248, 0.55)" : "rgba(4, 18, 8, 0.62)",
        sweepSpeed: 1.8,
        floatPx: 4,
        floatSpeed: 1.0,
        // Circular digital matrix disc with vertical rain gaps
        test: (nx, _ny, dist) => {
          if (dist > 0.96) return false;
          const colBand = Math.abs(((nx * 7) % 1 + 1) % 1 - 0.5);
          return colBand < 0.34;
        },
        shadeAt: (cell, t) => {
          const colSpeed = 1.6 + (((Math.abs(cell.cx * 17) % 7) / 7) * 1.6);
          const drop = ((cell.ny + 1) * 0.5 - t * colSpeed * 0.35) % 1;
          const trail = drop < 0 ? drop + 1 : drop;
          // The head of each drop fades in instead of popping when the cycle wraps.
          return Math.min(trail, (1 - trail) * 10) * 0.85 + cell.dither * 0.12;
        },
      }),
    mascot: matrixMascot,
  });
}

/* ---- 8. Obsidian Gold: Burnished Diamond Prism & Gilded Owl -------------------------- */

const obsidianMascot = makePixelMascot({
  bodyMap: [
    "..A.....A..",
    ".BLLLLLLLB.",
    ".BBEBBBEBB.",
    ".BBBBABBBB.",
    ".BBBBBBBBB.",
    "..BBDBDBB..",
    "...BBBBB...",
    "...B...B...",
  ],
  feet: ["...B...B...", "..B.....B.."],
  colors: {
    B: "#E2B366",
    L: "#F6DFB0",
    A: "#C9923B",
    E: "#0C0C0F",
    D: "#3B2D16",
  },
  blinkBg: "#E2B366",
  bob: 3,
});

export function createObsidianScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  return createSpriteScene({
    seed: 311,
    haloColor: light ? "rgba(164, 114, 34, 0.24)" : "rgba(226, 179, 102, 0.30)",
    cloudLow: light ? "rgba(156, 112, 42, 0.075)" : "rgba(226, 179, 102, 0.065)",
    cloudHigh: light ? "rgba(184, 136, 56, 0.11)" : "rgba(243, 212, 152, 0.10)",
    glow: light ? "rgba(176, 128, 48, 0.16)" : "rgba(226, 179, 102, 0.08)",
    ...(light
      ? {
          secondaryGlow: "rgba(210, 168, 92, 0.14)",
          daylight: true,
          ambientAlphaMax: 0.20,
          ambientPixelsOnly: true,
          sparkAlpha: 0.48,
          mascotAlpha: 0.88,
        }
      : {}),
    ambientColors: light ? ["#B07B22", "#8C5E14", "#C9923B"] : ["#F3D498", "#E2B366", "#B88435"],
    ambientGlyphs: ["◆", "◇", "·", "+", "✦"],
    sparkColors: light ? ["#9E6C1A", "#B8822A", "#D29B3E"] : ["#FBF1D6", "#F3D498", "#E2B366"],
    emblemAlpha: light ? 0.68 : 0.86,
    createEmblem: () =>
      createShapeEmblem({
        shades: light
          ? ["#E8CFA0", "#D4B172", "#B88C44", "#986B24", "#785012"]
          : ["#FBF1D6", "#F3D498", "#E2B366", "#B28036", "#6D4B1A"],
        ink: light ? "rgba(248, 244, 236, 0.55)" : "rgba(12, 12, 15, 0.65)",
        sweepSpeed: 0.9,
        floatPx: 4,
        floatSpeed: 0.85,
        // Faceted diamond prism with an inner jewel cutout
        test: (nx, ny) => {
          const manhattan = Math.abs(nx) * 1.08 + Math.abs(ny) * 0.92;
          if (manhattan > 0.94) return false;
          const inner = Math.abs(nx) * 1.1 + Math.abs(ny) * 0.95;
          return inner > 0.34 || inner < 0.16;
        },
        shadeAt: (cell, _t, cosSweep, sinSweep) =>
          0.32 + cell.dist * 0.36 + cell.dither * 0.14 - (cell.cosA * cosSweep + cell.sinA * sinSweep) * 0.28,
      }),
    mascot: obsidianMascot,
  });
}
