/**
 * The animated wallpaper shared by every agent: a night sky (see nightSky.ts) with drifting
 * motes (see skyDrift.ts), a glyph-tile "emblem" top right (see tileEmblem.ts) and a quiet,
 * flat vector mascot mark. Each agent only supplies colours, an emblem and a mascot.
 *
 * Performance model: what moves on every display frame is a handful of drawImage calls.
 *  - The nebula and the steady stars are painted once per resize on a static layer.
 *  - The emblem's light and glyphs are recomputed 30 times a second into a cached canvas;
 *    the frames in between only move that canvas.
 *  - Every layer changes on the shared decorative beat (lib/decorClock.ts), never in between.
 *  - The mascot logo is rasterised once to an offscreen canvas (high enough resolution to stay
 *    crisp at 150% display scale); each frame only applies a single transformed drawImage.
 *  - Ambient glyphs come from a pre-rendered atlas instead of fillText.
 *  - Nothing uses CSS / Web Animations: every presented frame costs GPU-process time.
 */
import type { Rect, Scene, SceneLayer } from "../types";
import { decorBeat, sceneBeat } from "../../lib/decorClock";
import { context2d, createCanvas as makeCanvas, type AnyCanvas, type Ctx2D } from "./canvas";
import { hexToRgb } from "./color";
import { mulberry32 } from "./dither";
import { createNightSky } from "./nightSky";
import { createSkyDrift } from "./skyDrift";
import type { Emblem } from "./tileEmblem";

/* Emblem placement, as fractions of the terminal area. */
const EMBLEM_X = 0.78;
const EMBLEM_Y = 0.29;
const NARROW = 640;
const SPARKS = 7;

const HALO_REACH = 1.6;

/** The sky is busy enough: only a few glyphs float in it. */
const AMBIENT_COUNT = 24;
const AMBIENT_FONT_PX = 11;

/** Updates per second of the emblem's light and glyphs; its hover runs on every beat of the wallpaper. */
const EMBLEM_UPDATE_FPS = 30;
/** Redraws per second of the scintillating sky while no meteor is crossing it. */
const SKY_CALM_FPS = 18;

const MASCOT_RIGHT = 52;
const MASCOT_BOTTOM = 92;
const MASCOT_DRIFT = 28;
const MASCOT_DRIFT_SPEED = 0.14;
const MASCOT_BOB = 6;
const MASCOT_BOB_SPEED = 0.55;
const MASCOT_TILT = 0.08;
const MASCOT_BREATH = 0.03;
const MASCOT_BREATH_SPEED = 0.7;
/** Wallpaper beats per redraw. It glides about 4 px a second: a quarter of a pixel each time. */
const MASCOT_BEATS = 2;
const MASCOT_DEFAULT_SIZE = 42;
/** Minimum offscreen raster scale so curves stay crisp even at 150% display scaling. */
const MASCOT_MIN_RASTER_SCALE = 2;

export interface Mascot {
  width: number;
  height: number;
  drift: number;
  bob: number;
  bobSpeed: number;
  tilt: number;
  breath: number;
  /** Rasterises the flat vector mark once into the cached offscreen sprite. */
  render(ctx: Ctx2D, width: number, height: number): void;
}

export interface SceneStyle {
  seed: number;
  haloColor: string;
  /** Soft wash around the emblem, painted once as the CSS backdrop. */
  glow: string;
  /** Optional opposing soft celestial wash for multi-stop daylight backdrops. */
  secondaryGlow?: string;
  /** Two colours of the night-sky nebula (defaults to the first ambient / spark colours). */
  nebula?: readonly [string, string];
  /** Light colour mode: the same sky, inked for a light canvas. */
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
  /** Overall opacity of the quiet mascot mark (defaults to 0.30 dark / 0.24 light). */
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

export function createSpriteScene(style: SceneStyle): Scene {
  const rand = mulberry32(style.seed);
  const ambient = Array.from({ length: AMBIENT_COUNT }, (_, i) => ({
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
  const drift = createSkyDrift({ seed: style.seed, colors: style.sparkColors, glow: nebulaA, day: daylight });
  const emblem = style.createEmblem();
  const mascot = style.mascot;

  let width = 0;
  let height = 0;
  let left = 0;
  let dpr = 1;
  let radius = 90;
  let halo: Sprite | null = null;
  let glyphAtlas: { canvas: AnyCanvas; tile: number } | null = null;
  // Dependency keys so sidebar toggles (contentLeft-only) skip rebuilding identical sprites.
  let atlasDpr = Number.NaN;
  let mascotDpr = Number.NaN;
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
  const mascotAlpha = style.mascotAlpha ?? (daylight ? 0.24 : 0.30);

  /* The halo never changes shape, so it is rasterised once per resize and only faded afterwards. */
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

  /* Scintillating stars, meteors, drifting motes and breathing glyphs. It covers the whole window, so it
   * only runs at the full 60 fps during the second a meteor takes to cross. */
  let skyDrawnAt = Number.NEGATIVE_INFINITY;
  let skyBeat = Number.NaN;
  let meteorBeat = Number.NaN;
  const sky: SceneLayer = {
    fps: 60,
    box: () => cachedFullBox,
    isDirty: (t, live) =>
      !live ||
      t < skyDrawnAt ||
      (nightSky.meteorAt(t)
        ? decorBeat(t * 1000) !== meteorBeat
        : sceneBeat(t * 1000) !== skyBeat && t - skyDrawnAt >= 0.8 / SKY_CALM_FPS),
    draw(ctx, t) {
      skyDrawnAt = t;
      skyBeat = sceneBeat(t * 1000);
      meteorBeat = decorBeat(t * 1000);
      nightSky.paintLive(ctx, t);
      drift.paint(ctx, t);
      drawAmbient(ctx, t);
    },
  };

  let emblemFrame = Number.NaN;
  let emblemBeat = Number.NaN;
  const star: SceneLayer = {
    fps: 144,
    box: () => cachedStarBox,
    isDirty: (t, live) => !live || sceneBeat(t * 1000) !== emblemBeat,
    draw(ctx, t, live) {
      emblemBeat = sceneBeat(t * 1000);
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

  /* The flat vector mascot sprite, rasterised once per display scale. */
  const pad = 2;
  let mascotSprite: AnyCanvas | null = null;
  let mascotRendered = false;
  let walkerBeat = Number.NaN;
  let cachedCentre0 = { x: 0, y: 0 };

  const walker: SceneLayer = {
    fps: 144,
    box: () => cachedWalkerBox,
    isDirty(t, live) {
      if (!mascotSprite) return false;
      const beat = Math.floor(sceneBeat(t * 1000) / MASCOT_BEATS);
      if (live && beat === walkerBeat) return false;
      walkerBeat = beat;
      return true;
    },
    draw(ctx, t) {
      if (!mascotSprite) return;
      if (!mascotRendered) {
        mascotRendered = true;
        const sctx = context2d(mascotSprite);
        if (sctx) {
          const rasterScale = Math.max(dpr, MASCOT_MIN_RASTER_SCALE);
          sctx.setTransform(rasterScale, 0, 0, rasterScale, 0, 0);
          sctx.clearRect(0, 0, mascot.width + pad * 2, mascot.height + pad * 2);
          sctx.translate(pad, pad);
          mascot.render(sctx, mascot.width, mascot.height);
        }
      }

      const driftX = Math.sin(t * MASCOT_DRIFT_SPEED) * mascot.drift;
      const driftY =
        Math.sin(t * MASCOT_DRIFT_SPEED * 2) * (mascot.bob * 0.55) +
        Math.sin(t * mascot.bobSpeed) * (mascot.bob * 0.45);
      const angle = Math.cos(t * MASCOT_DRIFT_SPEED) * mascot.tilt;
      const scale = 1 + Math.sin(t * MASCOT_BREATH_SPEED) * mascot.breath;
      const breathAlpha = 0.9 + 0.1 * Math.sin(t * 0.45);
      const drawW = mascot.width + pad * 2;
      const drawH = mascot.height + pad * 2;

      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = mascotAlpha * breathAlpha;
      ctx.translate(cachedCentre0.x + driftX, cachedCentre0.y + driftY);
      ctx.rotate(angle);
      ctx.scale(scale, scale);
      ctx.drawImage(mascotSprite, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();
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

      cachedCentre = { x: left + area * EMBLEM_X, y: height * EMBLEM_Y };
      cachedFullBox = { x: 0, y: 0, width, height };
      const half = Math.ceil(radius * HALO_REACH + 9);
      cachedStarBox = {
        x: Math.floor(cachedCentre.x) - half,
        y: Math.floor(cachedCentre.y) - half,
        width: half * 2,
        height: half * 2,
      };
      const diag = (Math.hypot(mascot.width, mascot.height) / 2) * (1 + mascot.breath);
      cachedCentre0 = {
        x: width - MASCOT_RIGHT - mascot.drift - mascot.width / 2,
        y: height - MASCOT_BOTTOM - mascot.height / 2,
      };
      const halfW = Math.ceil(diag + mascot.drift + pad + 4);
      const halfH = Math.ceil(diag + mascot.bob + pad + 4);
      cachedWalkerBox = {
        x: Math.floor(cachedCentre0.x - halfW),
        y: Math.floor(cachedCentre0.y - halfH),
        width: halfW * 2,
        height: halfH * 2,
      };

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
      drift.resize(width, height, dpr, left);
      skyDrawnAt = Number.NEGATIVE_INFINITY;
      emblem.prepare(radius, dpr);
      emblemFrame = Number.NaN;

      if (!mascotSprite || mascotDpr !== dpr) {
        mascotDpr = dpr;
        const rasterScale = Math.max(dpr, MASCOT_MIN_RASTER_SCALE);
        mascotSprite = makeCanvas(
          (mascot.width + pad * 2) * rasterScale,
          (mascot.height + pad * 2) * rasterScale,
        );
        mascotRendered = false;
      }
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

export interface LogoLayer {
  d: string;
  fill: string;
  /** Optional second colour for a soft vertical linear gradient (top -> bottom). */
  fillEnd?: string;
  fillRule?: CanvasFillRule;
  opacity?: number;
}

export interface LogoMascotConfig {
  /** ViewBox origin and size: [x, y, width, height]. */
  viewBox: readonly [number, number, number, number];
  layers: readonly LogoLayer[];
  /** Rendered CSS size in px (longest side). Defaults to 42. */
  size?: number;
  /** Maximum gentle horizontal drift in CSS px. Defaults to 28. */
  drift?: number;
  /** Gentle vertical float amplitude in CSS px. Defaults to 6. */
  bob?: number;
  /** Vertical float angular speed in rad/s. Defaults to 0.55. */
  bobSpeed?: number;
  /** Maximum gentle tilt in radians. Defaults to 0.08. */
  tilt?: number;
  /** Subtle scale breath amplitude (fraction). Defaults to 0.03. */
  breath?: number;
}

export function makeLogoMascot(config: LogoMascotConfig): Mascot {
  const [vx, vy, vw, vh] = config.viewBox;
  const size = config.size ?? MASCOT_DEFAULT_SIZE;
  const scale = size / Math.max(vw, vh);
  const width = vw * scale;
  const height = vh * scale;

  return {
    width,
    height,
    drift: config.drift ?? MASCOT_DRIFT,
    bob: config.bob ?? MASCOT_BOB,
    bobSpeed: config.bobSpeed ?? MASCOT_BOB_SPEED,
    tilt: config.tilt ?? MASCOT_TILT,
    breath: config.breath ?? MASCOT_BREATH,
    render(ctx) {
      if (typeof Path2D === "undefined") return;
      ctx.save();
      ctx.scale(scale, scale);
      ctx.translate(-vx, -vy);
      for (const layer of config.layers) {
        const path = new Path2D(layer.d);
        if (layer.fillEnd) {
          const grad = ctx.createLinearGradient(0, vy, 0, vy + vh);
          grad.addColorStop(0, layer.fill);
          grad.addColorStop(1, layer.fillEnd);
          ctx.fillStyle = grad;
        } else {
          ctx.fillStyle = layer.fill;
        }
        ctx.globalAlpha = layer.opacity ?? 1;
        if (layer.fillRule) ctx.fill(path, layer.fillRule);
        else ctx.fill(path);
      }
      ctx.restore();
    },
  };
}
