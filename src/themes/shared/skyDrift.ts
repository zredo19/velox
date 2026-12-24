/**
 * The small motion in front of the night sky: a sparse layer of soft motes drifting along the
 * galaxy band at three depths, and a faint glow sweeping slowly down the band itself.
 *
 * It owns no layer and asks for no frames: the sky layer paints it on the frames it already
 * redraws. Everything is a drawImage of a sprite rendered once, positioned as a pure function
 * of the time.
 */
import { context2d, tryCreateCanvas, type AnyCanvas, type Ctx2D } from "./canvas";
import { hexToRgb, mixRgb } from "./color";
import { mulberry32, smoothstep } from "./dither";

/* Motes per 10 000 CSS px². */
const DENSITY = 0.42;
const MAX_MOTES = 70;
const MARGIN = 16;
/** Far to near: diameter in CSS px, speed in px per second, opacity. */
const DEPTHS = [
  { size: 4, speed: 5, alpha: 0.38 },
  { size: 6, speed: 9, alpha: 0.5 },
  { size: 9, speed: 15, alpha: 0.6 },
] as const;

/* Matches the galaxy band and the text clearance of nightSky.ts. */
const BAND = { x: 0.52, y: 0.44, tilt: -0.46 };
const SIDEBAR_DIM = 0.34;
const TEXT_DIM = 0.55;

/** Seconds the glow takes to cross the band. */
const SWEEP_SECONDS = 36;
const SWEEP_ALPHA = { dark: 0.13, light: 0.09 };

/** Daylight motes are inked: the theme colour pulled towards slate. */
const INK = [15, 23, 42] as const;
const INK_MIX = 0.32;

const MOTE_TILE = 32;
const GLOW_TILE = 128;

export interface SkyDriftStyle {
  seed: number;
  /** Theme colours of the motes. */
  colors: readonly string[];
  /** Theme colour of the sweeping glow. */
  glow: string;
  day: boolean;
}

export interface SkyDrift {
  resize(width: number, height: number, dpr: number, contentLeft: number): void;
  paint(ctx: Ctx2D, t: number): void;
}

export function createSkyDrift(style: SkyDriftStyle): SkyDrift {
  const cos = Math.cos(BAND.tilt);
  const sin = Math.sin(BAND.tilt);
  const rand = mulberry32(style.seed * 131 + 9);
  /* x0, y0 (fractions of the wrapping area) per mote, drawn up front so a resize keeps them. */
  const seeds = Float32Array.from({ length: MAX_MOTES * 2 }, rand);
  const sweepOffset = rand();

  let width = 0;
  let height = 0;
  let left = 0;
  let count = 0;
  let motes: AnyCanvas | null = null;
  let glow: AnyCanvas | null = null;

  const ink = (hex: string) => {
    const rgb = hexToRgb(hex);
    return (style.day ? mixRgb(rgb, INK, INK_MIX) : rgb).map(Math.round).join(", ");
  };

  /** A row of soft round dots, one per colour. */
  const buildDots = (tile: number, colors: readonly string[], core: number) => {
    const canvas = tryCreateCanvas(tile * colors.length, tile);
    const ctx = canvas && context2d(canvas);
    if (!canvas || !ctx) return null;
    colors.forEach((color, i) => {
      const x = i * tile + tile / 2;
      const rgb = ink(color);
      const gradient = ctx.createRadialGradient(x, tile / 2, 0, x, tile / 2, tile / 2);
      gradient.addColorStop(0, `rgba(${rgb}, 1)`);
      gradient.addColorStop(core, `rgba(${rgb}, 0.6)`);
      gradient.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = gradient;
      ctx.fillRect(i * tile, 0, tile, tile);
    });
    return canvas;
  };

  /** How strongly something at `x` shows, given what is written on top of it. */
  const clearance = (x: number) => {
    if (x < left) return SIDEBAR_DIM;
    const across = (x - left) / Math.max(1, width - left);
    return TEXT_DIM + (1 - TEXT_DIM) * smoothstep(0.35, 0.75, across);
  };

  const wrap = (value: number, span: number) => ((value % span) + span) % span;

  const paintGlow = (ctx: Ctx2D, t: number) => {
    if (!glow) return;
    const p = wrap(t / SWEEP_SECONDS + sweepOffset, 1);
    const along = (p - 0.5) * width * 1.1;
    const x = width * BAND.x + along * cos;
    const y = height * BAND.y + along * sin;
    const w = height * 0.8;
    const h = height * 0.34;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(BAND.tilt);
    // Fades out at both ends, so the jump back to the start is never seen.
    ctx.globalAlpha = (style.day ? SWEEP_ALPHA.light : SWEEP_ALPHA.dark) * Math.sin(p * Math.PI) * clearance(x);
    ctx.drawImage(glow, -w / 2, -h / 2, w, h);
    ctx.restore();
  };

  return {
    resize(nextWidth, nextHeight, _dpr, contentLeft) {
      width = nextWidth;
      height = nextHeight;
      left = contentLeft;
      count = Math.min(MAX_MOTES, Math.round(((width * height) / 10000) * DENSITY));
      motes ??= buildDots(MOTE_TILE, style.colors, 0.35);
      glow ??= buildDots(GLOW_TILE, [style.glow], 0.45);
    },

    paint(ctx, t) {
      paintGlow(ctx, t);
      if (!motes) return;
      const spanX = width + MARGIN * 2;
      const spanY = height + MARGIN * 2;
      for (let i = 0; i < count; i++) {
        const depth = DEPTHS[i % DEPTHS.length];
        const x = wrap(seeds[i * 2] * spanX + t * depth.speed * cos, spanX) - MARGIN;
        const y = wrap(seeds[i * 2 + 1] * spanY + t * depth.speed * sin, spanY) - MARGIN;
        ctx.globalAlpha = depth.alpha * clearance(x);
        ctx.drawImage(
          motes,
          (i % style.colors.length) * MOTE_TILE,
          0,
          MOTE_TILE,
          MOTE_TILE,
          x - depth.size / 2,
          y - depth.size / 2,
          depth.size,
          depth.size,
        );
      }
      ctx.globalAlpha = 1;
    },
  };
}
