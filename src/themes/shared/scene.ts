/**
 * The animated wallpaper shared by every agent: a night sky (see nightSky.ts), a glyph-tile
 * "emblem" top right (see tileEmblem.ts) and a strolling pixel mascot. Each agent only
 * supplies colours, an emblem and a mascot.
 *
 * Performance model: what moves on every display frame is a handful of drawImage calls.
 *  - The nebula and the steady stars are painted once per resize on a static layer.
 *  - The emblem's light and glyphs are recomputed 30 times a second into a cached canvas;
 *    the frames in between only move that canvas.
 *  - Every layer changes on the shared decorative beat (lib/decorClock.ts), never in between.
 *  - The mascot is cached as a sprite, re-rendered only when its pose changes, and moved on
 *    whole device pixels (so it stays crisp) on the frames in between.
 *  - Ambient glyphs come from a pre-rendered atlas instead of fillText.
 *  - Nothing uses CSS / Web Animations: every presented frame costs GPU-process time.
 */
import type { Rect, Scene, SceneLayer } from "../types";
import { decorBeat } from "../../lib/decorClock";
import { context2d, createCanvas as makeCanvas, type AnyCanvas, type Ctx2D } from "./canvas";
import { hexToRgb } from "./color";
import { bayer, mulberry32, smoothstep } from "./dither";
import { createNightSky } from "./nightSky";
import type { Emblem } from "./tileEmblem";

/* Emblem placement, as fractions of the terminal area. */
const EMBLEM_X = 0.78;
const EMBLEM_Y = 0.29;
const NARROW = 640;
const SPARKS = 7;

/** Dot grid of the daylight clouds. */
const DOT_CELL = 6;
const DOT = 3;
const HALO_REACH = 1.6;

const AMBIENT_COUNT = 60;
/** The night sky is busy enough: only a few glyphs float in it. */
const AMBIENT_COUNT_NIGHT = 24;
const AMBIENT_FONT_PX = 11;

/** Updates per second of the emblem's light and glyphs; its hover runs on every decorative beat. */
const EMBLEM_UPDATE_FPS = 30;
/** Redraws per second of the scintillating sky while no meteor is crossing it. */
const SKY_CALM_FPS = 20;

const MASCOT_RIGHT = 48;
const MASCOT_BOTTOM = 96;
const MASCOT_STROLL = 40;
const MASCOT_STROLL_SPEED = 0.18;

const CLOUDS = [
  { x: 0.06, y: 0.12, s: 1.0, speed: 0.0055 },
  { x: 0.38, y: 0.06, s: 0.66, speed: 0.0042 },
  { x: 0.52, y: 0.4, s: 1.1, speed: 0.0048 },
  { x: 0.2, y: 0.34, s: 0.8, speed: 0.0034 },
];

const PUFFS: Array<[number, number, number]> = [
  [-1.6, 0.25, 0.72],
  [-0.85, -0.1, 1.0],
  [0, -0.38, 1.22],
  [0.9, -0.06, 1.0],
  [1.7, 0.28, 0.7],
  [0.15, 0.3, 0.92],
];

export interface Mascot {
  width: number;
  height: number;
  /** Vertical bob, `bob * sin(bobSpeed * t)` px, applied on every display frame. */
  bob: number;
  bobSpeed: number;
  /** Changes whenever `draw` would paint different pixels; the sprite is cached on it. */
  pose(timeSec: number, walking: boolean): number;
  /** Paints the current pose with its top-left at `x`, `y`. */
  draw(
    ctx: Ctx2D,
    x: number,
    y: number,
    timeSec: number,
    walking: boolean,
  ): void;
}

export interface SceneStyle {
  seed: number;
  haloColor: string;
  cloudLow: string;
  cloudHigh: string;
  /** Soft wash around the emblem, painted once as the CSS backdrop. */
  glow: string;
  /** Optional opposing soft celestial wash for multi-stop daylight backdrops. */
  secondaryGlow?: string;
  /** Two colours of the night-sky nebula (defaults to the first ambient / spark colours). */
  nebula?: readonly [string, string];
  /** Daylight wallpaper: soft dotted clouds and a few flecks instead of the night sky. */
  daylight?: boolean;
  /** Max opacity of drifting ambient glyphs/pixels (defaults to 0.30). */
  ambientAlphaMax?: number;
  /** Render drifting ambient particles as soft light motes only, without code glyphs. */
  ambientPixelsOnly?: boolean;
  /** Peak opacity of orbiting sparks around the emblem (defaults to 0.75). */
  sparkAlpha?: number;
  ambientColors: readonly string[];
  ambientGlyphs: readonly string[];
  sparkColors: readonly string[];
  /** Overall opacity of the emblem. */
  emblemAlpha: number;
  /** Overall opacity of the strolling mascot (defaults to 0.9). */
  mascotAlpha?: number;
  createEmblem: () => Emblem;
  mascot: Mascot;
}

interface Sprite {
  canvas: AnyCanvas;
  /** CSS px */
  width: number;
  height: number;
}

/** Runs `plot` once for every dot-grid cell of an offscreen canvas of the given CSS size. */
function rasterise(
  width: number,
  height: number,
  dpr: number,
  plot: (ctx: Ctx2D, cx: number, cy: number) => void,
): Sprite {
  const canvas = makeCanvas(width * dpr, height * dpr);
  const ctx = context2d(canvas);
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (let cy = 0; cy * DOT_CELL < height; cy++) {
      for (let cx = 0; cx * DOT_CELL < width; cx++) plot(ctx, cx, cy);
    }
  }
  return { canvas, width, height };
}

export function createSpriteScene(style: SceneStyle): Scene {
  const rand = mulberry32(style.seed);
  const ambient = Array.from({ length: style.daylight ? AMBIENT_COUNT : AMBIENT_COUNT_NIGHT }, (_, i) => ({
    x: rand(),
    y: rand(),
    glyph: Math.floor(rand() * style.ambientGlyphs.length),
    color: i % style.ambientColors.length,
    pixel: rand() < 0.45,
    phase: rand() * Math.PI * 2,
    speed: 0.4 + rand() * 1.2,
  }));
  const daylight = style.daylight ?? false;
  const [nebulaA, nebulaB = nebulaA] = style.nebula ?? [...style.ambientColors, ...style.sparkColors];
  const nightSky = createNightSky({
    seed: style.seed,
    nebula: [hexToRgb(nebulaA), hexToRgb(nebulaB)],
    tint: style.sparkColors[0],
    day: daylight,
  });
  const emblem = style.createEmblem();
  const mascot = style.mascot;

  let width = 0;
  let height = 0;
  let left = 0;
  let dpr = 1;
  let radius = 90;
  let clouds: Sprite[] = [];
  let halo: Sprite | null = null;
  let glyphAtlas: { canvas: AnyCanvas; tile: number } | null = null;
  // Dependency keys so sidebar toggles (contentLeft-only) skip rebuilding identical sprites.
  let atlasDpr = Number.NaN;
  let mascotDpr = Number.NaN;
  let cloudsKey = "";
  let haloKey = "";
  // Cached layout geometry: avoids per-frame object allocations in the high-refresh loop.
  let cachedCentre = { x: 0, y: 0 };
  let cachedFullBox: Rect = { x: 0, y: 0, width: 0, height: 0 };
  let cachedStarBox: Rect = { x: 0, y: 0, width: 0, height: 0 };
  let cachedWalkerBox: Rect = { x: 0, y: 0, width: 0, height: 0 };

  const ambientAlphaMax = style.ambientAlphaMax ?? 0.3;
  const ambientAlphaBase = ambientAlphaMax * 0.33;
  const ambientAlphaSwing = ambientAlphaMax - ambientAlphaBase;
  const ambientPixelsOnly = style.ambientPixelsOnly ?? false;
  const sparkAlpha = style.sparkAlpha ?? 0.75;
  const mascotAlpha = style.mascotAlpha ?? 0.9;

  /* Clouds and halo never change shape, so they are rasterised once per resize
   * and only moved or faded afterwards. */
  const buildCloud = (b: number): Sprite => {
    const w = b * 6;
    const h = b * 3;
    const ccx = w / 2 / DOT_CELL;
    const ccy = (h * 0.58) / DOT_CELL;
    const bc = b / DOT_CELL;
    const bottom = ccy + bc * 0.55;
    return rasterise(w, h, dpr, (ctx, cx, cy) => {
      const flat = cy > bottom ? 1 - smoothstep(0, 2.2, cy - bottom) : 1;
      if (flat <= 0) return;
      let v = 0;
      for (const [px, py, pr] of PUFFS) {
        const d = Math.hypot(cx - (ccx + px * bc), cy - (ccy + py * bc)) / (pr * bc);
        if (d < 1) v = Math.max(v, (1 - smoothstep(0.3, 1, d)) * 0.86 * flat);
      }
      if (v <= bayer(cx, cy)) return;
      ctx.fillStyle = v > 0.7 ? style.cloudHigh : style.cloudLow;
      ctx.fillRect(cx * DOT_CELL, cy * DOT_CELL, DOT, DOT);
    });
  };

  /** A smooth glow in the theme's halo colour, dense at the core and gone at the edge. */
  const buildHalo = (): Sprite => {
    const far = radius * HALO_REACH;
    const canvas = makeCanvas(far * 2, far * 2);
    const ctx = context2d(canvas);
    if (ctx) {
      const [r, g, b, a] = (style.haloColor.match(/[\d.]+/g) ?? []).map(Number);
      const gradient = ctx.createRadialGradient(far, far, 0, far, far, far);
      for (let i = 0; i <= 12; i++) {
        const k = i / 12;
        gradient.addColorStop(k, `rgba(${r}, ${g}, ${b}, ${(a * (1 - k) ** 2.2).toFixed(4)})`);
      }
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, far * 2, far * 2);
    }
    return { canvas, width: far * 2, height: far * 2 };
  };

  /** One tile per (colour, glyph), so ambient glyphs are a drawImage instead of fillText. */
  const buildGlyphAtlas = () => {
    const tile = Math.ceil(AMBIENT_FONT_PX * 1.4 * dpr);
    const canvas = makeCanvas(tile * style.ambientGlyphs.length, tile * style.ambientColors.length);
    const ctx = context2d(canvas);
    if (ctx) {
      ctx.font = `${AMBIENT_FONT_PX * dpr}px 'JetBrains Mono', Consolas, monospace`;
      ctx.textBaseline = "middle";
      style.ambientColors.forEach((color, row) => {
        ctx.fillStyle = color;
        style.ambientGlyphs.forEach((glyph, col) => {
          ctx.fillText(glyph, col * tile + 1, row * tile + tile / 2);
        });
      });
    }
    return { canvas, tile };
  };

  /** Rounds a CSS coordinate to the device-pixel grid of a layer whose box starts at `origin`. */
  const snap = (value: number, origin: number) => origin + Math.round((value - origin) * dpr) / dpr;

  const drawClouds = (ctx: Ctx2D, t: number) => {
    for (let i = 0; i < clouds.length; i++) {
      const c = CLOUDS[i];
      const sprite = clouds[i];
      const span = width + sprite.width;
      const raw = c.x * width + t * c.speed * width + sprite.width / 2;
      // Whole device pixels keep the dither dots crisp while the cloud glides.
      const x = snap((raw % span) - sprite.width, 0);
      const y = snap(c.y * height - sprite.height * 0.58, 0);
      ctx.drawImage(sprite.canvas, x, y, sprite.width, sprite.height);
    }
  };

  const drawAmbient = (ctx: Ctx2D, t: number) => {
    if (ambientAlphaMax <= 0) return;
    const areaWidth = width - left;
    const atlas = ambientPixelsOnly ? null : glyphAtlas;
    for (const a of ambient) {
      // Only over the terminal area: behind the sidebar text they would read as noise.
      const x = left + a.x * areaWidth;
      const y = a.y * height;
      ctx.globalAlpha =
        ambientAlphaBase + ambientAlphaSwing * (0.5 + 0.5 * Math.sin(t * a.speed + a.phase));
      if (ambientPixelsOnly || a.pixel || !atlas) {
        ctx.fillStyle = style.ambientColors[a.color];
        ctx.fillRect(x, y, 2.5, 2.5);
      } else {
        const size = atlas.tile / dpr;
        ctx.drawImage(
          atlas.canvas,
          a.glyph * atlas.tile,
          a.color * atlas.tile,
          atlas.tile,
          atlas.tile,
          x,
          y - size / 2,
          size,
          size,
        );
      }
    }
    ctx.globalAlpha = 1;
  };

  /* Small squares orbiting the emblem and blinking; a few fillRects, drawn live. */
  const drawSparks = (ctx: Ctx2D, t: number, x: number, y: number) => {
    if (sparkAlpha <= 0) return;
    for (let i = 0; i < SPARKS; i++) {
      const angle = (i / SPARKS) * Math.PI * 2 + t * (i % 2 ? 0.35 : -0.25);
      const orbit = radius * (0.8 + 0.45 * ((i * 0.37) % 1) + 0.08 * Math.sin(t * 1.3 + i));
      ctx.fillStyle = style.sparkColors[i % style.sparkColors.length];
      ctx.globalAlpha = Math.max(0, Math.sin(t * 2.4 + i * 2.1)) * sparkAlpha;
      ctx.fillRect(x + Math.cos(angle) * orbit, y + Math.sin(angle) * orbit, 3, 3);
    }
    ctx.globalAlpha = 1;
  };

  /* The sky behind everything: painted once per resize (0% per-frame CPU/GPU cost). */
  const starfield: SceneLayer = {
    fps: 0,
    box: () => cachedFullBox,
    draw: (ctx) => nightSky.paintStatic(ctx),
  };

  /* Scintillating stars, meteors and breathing glyphs. It covers the whole window, so it
   * only runs at the full 60 fps during the second a meteor takes to cross. */
  let skyDrawnAt = Number.NEGATIVE_INFINITY;
  let skyBeat = Number.NaN;
  const sky: SceneLayer = {
    fps: 60,
    box: () => cachedFullBox,
    isDirty: (t, live) =>
      !live ||
      t < skyDrawnAt ||
      (decorBeat(t * 1000) !== skyBeat &&
        (t - skyDrawnAt >= 0.9 / SKY_CALM_FPS || nightSky.meteorAt(t))),
    draw(ctx, t) {
      skyDrawnAt = t;
      skyBeat = decorBeat(t * 1000);
      nightSky.paintLive(ctx, t);
      drawClouds(ctx, t);
      drawAmbient(ctx, t);
    },
  };

  let emblemFrame = Number.NaN;
  let emblemBeat = Number.NaN;
  const star: SceneLayer = {
    fps: 144,
    box: () => cachedStarBox,
    isDirty: (t, live) => !live || decorBeat(t * 1000) !== emblemBeat,
    draw(ctx, t, live) {
      emblemBeat = decorBeat(t * 1000);
      const { x, y } = cachedCentre;
      const frame = Math.floor(t * EMBLEM_UPDATE_FPS);
      if (!live || frame !== emblemFrame) {
        emblemFrame = frame;
        emblem.update(t);
      }
      if (halo) {
        ctx.globalAlpha = 0.86 + 0.14 * Math.sin(t * 1.4);
        ctx.drawImage(halo.canvas, x - halo.width / 2, y - halo.height / 2, halo.width, halo.height);
      }
      emblem.draw(ctx, t, x, y, style.emblemAlpha);
      drawSparks(ctx, t, x, y);
    },
  };

  /* The mascot sprite, cached per pose. */
  const pad = 2;
  let mascotSprite: AnyCanvas | null = null;
  let mascotPose = Number.NaN;
  let lastWalkerX = Number.NaN;
  let lastWalkerY = Number.NaN;
  let lastWalkerPose = Number.NaN;
  let walkerBeat = Number.NaN;
  let cachedLayoutT = Number.NaN;
  const cachedLayoutResult = { walking: false, pose: 0, x: 0, y: 0 };

  const walkerLayout = (t: number) => {
    if (t === cachedLayoutT) return cachedLayoutResult;
    const walking = Math.abs(Math.cos(t * MASCOT_STROLL_SPEED)) > 0.35;
    const pose = mascot.pose(t, walking);
    const box = cachedWalkerBox;
    const stroll = Math.sin(t * MASCOT_STROLL_SPEED) * MASCOT_STROLL;
    const bob = Math.sin(t * mascot.bobSpeed) * mascot.bob;
    const x = snap(width - MASCOT_RIGHT - mascot.width - MASCOT_STROLL + stroll - pad, box.x);
    const y = snap(height - MASCOT_BOTTOM - mascot.height + bob - pad, box.y);
    cachedLayoutT = t;
    cachedLayoutResult.walking = walking;
    cachedLayoutResult.pose = pose;
    cachedLayoutResult.x = x;
    cachedLayoutResult.y = y;
    return cachedLayoutResult;
  };

  const walker: SceneLayer = {
    fps: 144,
    box: () => cachedWalkerBox,
    isDirty(t, live) {
      if (!mascotSprite) return false;
      const beat = decorBeat(t * 1000);
      if (live && beat === walkerBeat) return false;
      walkerBeat = beat;
      const { pose, x, y } = walkerLayout(t);
      return pose !== lastWalkerPose || x !== lastWalkerX || y !== lastWalkerY;
    },
    draw(ctx, t) {
      if (!mascotSprite) return;
      const { walking, pose, x, y } = walkerLayout(t);
      if (pose !== mascotPose) {
        mascotPose = pose;
        const sctx = context2d(mascotSprite);
        if (sctx) {
          sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          sctx.clearRect(0, 0, mascot.width + pad * 2, mascot.height + pad * 2);
          mascot.draw(sctx, pad, pad, t, walking);
        }
      }
      lastWalkerX = x;
      lastWalkerY = y;
      lastWalkerPose = pose;
      ctx.globalAlpha = mascotAlpha;
      // Whole device pixels of this layer's canvas, so the pixel art is copied 1:1.
      ctx.drawImage(
        mascotSprite,
        x,
        y,
        mascotSprite.width / dpr,
        mascotSprite.height / dpr,
      );
      ctx.globalAlpha = 1;
    },
  };

  return {
    layers: [starfield, sky, star, walker],

    resize(w, h, nextDpr, contentLeft) {
      width = w;
      height = h;
      dpr = nextDpr;
      left = Math.min(Math.max(0, contentLeft), w);
      const area = w - left;
      radius = area < NARROW ? 70 : Math.min(210, Math.max(90, area * 0.125));
      const base = Math.min(70, Math.max(42, area * 0.04));

      cachedCentre = { x: left + area * EMBLEM_X, y: height * EMBLEM_Y };
      cachedFullBox = { x: 0, y: 0, width, height };
      const half = Math.ceil(radius * HALO_REACH + 9);
      cachedStarBox = {
        x: Math.floor(cachedCentre.x) - half,
        y: Math.floor(cachedCentre.y) - half,
        width: half * 2,
        height: half * 2,
      };
      cachedWalkerBox = {
        x: width - MASCOT_RIGHT - mascot.width - MASCOT_STROLL * 2 - 2,
        y: height - MASCOT_BOTTOM - mascot.height - mascot.bob - 2,
        width: mascot.width + MASCOT_STROLL * 2 + 4,
        height: mascot.height + mascot.bob * 2 + 4,
      };

      const nextCloudsKey = area < NARROW || !daylight ? `none@${dpr}` : `${base.toFixed(4)}@${dpr}`;
      if (nextCloudsKey !== cloudsKey) {
        cloudsKey = nextCloudsKey;
        clouds = area < NARROW || !daylight ? [] : CLOUDS.map((c) => buildCloud(base * c.s));
      }

      const nextHaloKey = `${radius.toFixed(4)}@${dpr}`;
      if (nextHaloKey !== haloKey) {
        haloKey = nextHaloKey;
        halo = buildHalo();
      }

      if (!ambientPixelsOnly && (!glyphAtlas || atlasDpr !== dpr)) {
        atlasDpr = dpr;
        glyphAtlas = buildGlyphAtlas();
      }

      nightSky.resize(width, height, dpr, left);
      skyDrawnAt = Number.NEGATIVE_INFINITY;
      emblem.prepare(radius, dpr);
      emblemFrame = Number.NaN;

      if (!mascotSprite || mascotDpr !== dpr) {
        mascotDpr = dpr;
        mascotSprite = makeCanvas((mascot.width + pad * 2) * dpr, (mascot.height + pad * 2) * dpr);
        mascotPose = Number.NaN;
      }
      lastWalkerX = Number.NaN;
      lastWalkerY = Number.NaN;
      lastWalkerPose = Number.NaN;
      cachedLayoutT = Number.NaN;
    },

    backdrop() {
      const { x, y } = cachedCentre;
      const reach = Math.round(Math.max(width - left, height) * 0.75);
      const primary = `radial-gradient(circle ${reach}px at ${Math.round(x)}px ${Math.round(y)}px, ${style.glow}, transparent 72%)`;
      if (!style.secondaryGlow) {
        return `radial-gradient(circle ${reach}px at ${Math.round(x)}px ${Math.round(y)}px, ${style.glow}, transparent)`;
      }
      const secReach = Math.round(Math.max(width, height) * 0.68);
      const secX = Math.round(left + (width - left) * 0.14);
      const secY = Math.round(height * 0.88);
      const secondary = `radial-gradient(circle ${secReach}px at ${secX}px ${secY}px, ${style.secondaryGlow}, transparent 74%)`;
      const veil = `linear-gradient(180deg, rgba(255, 255, 255, 0.06) 0%, rgba(255, 255, 255, 0) 32%)`;
      return `${veil}, ${primary}, ${secondary}`;
    },
  };
}

export function makePixelMascot(config: {
  bodyMap: readonly string[];
  feet: readonly [string, string];
  colors: Record<string, string>;
  blinkBg: string;
  bob?: number;
  bobSpeed?: number;
  px?: number;
}): Mascot {
  const px = config.px ?? 5;
  const blinking = (t: number) => t % 4.1 < 0.16;
  const step = (t: number, walking: boolean) => (walking && Math.floor(t * 3.2) % 2 === 1 ? 1 : 0);

  return {
    width: config.bodyMap[0].length * px,
    height: (config.bodyMap.length + 1) * px,
    bob: config.bob ?? 3,
    bobSpeed: config.bobSpeed ?? 2.0,
    pose: (t, walking) => step(t, walking) * 2 + (blinking(t) ? 1 : 0),
    draw(ctx, x, y, t, walking) {
      const blink = blinking(t);
      const s = step(t, walking);
      const paint = (rows: readonly string[], offset: number) => {
        rows.forEach((line, r) => {
          for (let c = 0; c < line.length; c++) {
            const ch = line[c];
            if (ch === ".") continue;
            ctx.fillStyle = ch === "E" && blink ? config.blinkBg : (config.colors[ch] ?? "#FFFFFF");
            ctx.fillRect(x + c * px, y + (r + offset) * px, px - 0.5, px - 0.5);
          }
        });
      };
      paint(config.bodyMap, 0);
      paint([config.feet[s]], config.bodyMap.length);
    },
  };
}
