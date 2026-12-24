/**
 * The glyph-tile emblem every sprite scene shows top right (moon, burst, arch, blossom...).
 *
 * One frame is a fixed, tiny amount of work no matter how many tiles the shape has:
 *  1. each tile's colour goes into a canvas with ONE PIXEL PER TILE, so light sweeps in
 *     continuous steps instead of jumping between a handful of palette shades;
 *  2. that canvas is scaled up without smoothing, cut into blocks by a static mask, and
 *     the glyph layer is stamped on top.
 * Glyphs dissolve into the next one on their own staggered schedule, and only the few tiles
 * that are mid-dissolve get repainted.
 */
import { context2d, createCanvas, type AnyCanvas, type Ctx2D } from "./canvas";
import { bayer, smoothstep } from "./dither";
import { cellShimmerHash, GLYPHS, glyphCycle } from "./glyphs";
import { hexToRgb, type Rgb } from "./color";

/** Nominal tile pitch in CSS px; the real one is rounded to whole device pixels. */
const CELL = 10;
/** Opacity steps of a glyph dissolve. */
const FADE_STEPS = 16;

export interface EmblemTile {
  cx: number;
  cy: number;
  /** Tile centre relative to the emblem centre, CSS px. */
  dx: number;
  dy: number;
  /** The same, in emblem radii. */
  nx: number;
  ny: number;
  dist: number;
  cosA: number;
  sinA: number;
  /** Ordered-dither offset, -0.5..0.5: gives neighbouring tiles their mosaic texture. */
  dither: number;
  hash: number;
}

/** Colour of one tile for the current frame; `a` is 0..1. */
export interface TileColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface TileEmblemConfig {
  /** Glyph colour, drawn over the blocks. */
  ink: string;
  /** Half side of the tile grid, in emblem radii. */
  extent: number;
  /** Called when the size changes, before `includes` runs for every tile. */
  prepare?(radius: number, pitch: number): void;
  includes(tile: EmblemTile): boolean;
  /** Per-frame setup shared by all tiles. */
  frame?(t: number, radius: number): void;
  color(tile: EmblemTile, t: number, out: TileColor): void;
  /** Painted under the blocks on every display frame (e.g. thrust trails). */
  underlay?(ctx: Ctx2D, t: number, centreX: number, centreY: number, radius: number): void;
  /** The whole emblem hovers by `px * sin(speed * t)`. */
  float?: { px: number; speed: number };
  /** Seconds per full turn of the whole emblem. */
  turnSeconds?: number;
}

export interface Emblem {
  prepare(radius: number, dpr: number): void;
  /** Recomputes colours and glyphs for the moment `t`. */
  update(t: number): void;
  /** Blits the last update, moved and turned for `t`. */
  draw(ctx: Ctx2D, t: number, centreX: number, centreY: number, alpha: number): void;
}

/** Continuous version of a stepped palette: `write(k)` blends between the two nearest shades. */
export function createRamp(shades: readonly string[]) {
  const SIZE = 256;
  const stops = shades.map(hexToRgb);
  const lut = new Uint8ClampedArray(SIZE * 3);
  for (let i = 0; i < SIZE; i++) {
    const at = Math.min(stops.length - 1, Math.max(0, (i / (SIZE - 1)) * stops.length - 0.5));
    const lo = Math.min(stops.length - 1, Math.floor(at));
    const hi = Math.min(stops.length - 1, lo + 1);
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = stops[lo][c] + (stops[hi][c] - stops[lo][c]) * (at - lo);
  }
  return {
    write(k: number, out: TileColor) {
      const i = Math.round(Math.min(1, Math.max(0, k)) * (SIZE - 1)) * 3;
      out.r = lut[i];
      out.g = lut[i + 1];
      out.b = lut[i + 2];
      out.a = 1;
    },
  };
}

export function writeRgb(rgb: Rgb, alpha: number, out: TileColor): void {
  out.r = rgb[0];
  out.g = rgb[1];
  out.b = rgb[2];
  out.a = alpha;
}

export function createTileEmblem(config: TileEmblemConfig): Emblem {
  let radius = 90;
  let dpr = 1;
  let preparedKey = "";
  let count = 0;
  /** Whole device pixels, so tiles stay crisp at fractional display scales. */
  let pitchPx = CELL;
  let blockPx = CELL - 1;
  let tiles: EmblemTile[] = [];
  let drawnGlyph = new Int32Array(0);

  let colors: { canvas: AnyCanvas; ctx: Ctx2D; image: ImageData } | null = null;
  let mask: AnyCanvas | null = null;
  let glyphs: { canvas: AnyCanvas; ctx: Ctx2D } | null = null;
  let frame: { canvas: AnyCanvas; ctx: Ctx2D } | null = null;
  let atlas: AnyCanvas | null = null;

  const layer = (side: number) => {
    const canvas = createCanvas(side, side);
    const ctx = context2d(canvas);
    return ctx ? { canvas, ctx } : null;
  };

  const buildAtlas = () => {
    const made = createCanvas(blockPx * GLYPHS.length, blockPx);
    const ctx = context2d(made);
    if (ctx) {
      ctx.font = `700 ${Math.round(blockPx * 0.9)}px 'JetBrains Mono', 'Cascadia Mono', Consolas, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = config.ink;
      GLYPHS.forEach((glyph, i) => {
        ctx.fillText(glyph, i * blockPx + blockPx / 2, blockPx / 2 + dpr * 0.4);
      });
    }
    return made;
  };

  const buildTiles = () => {
    const pitch = pitchPx / dpr;
    tiles = [];
    for (let cy = 0; cy < count; cy++) {
      for (let cx = 0; cx < count; cx++) {
        const dx = (cx + 0.5 - count / 2) * pitch;
        const dy = (cy + 0.5 - count / 2) * pitch;
        const nx = dx / radius;
        const ny = dy / radius;
        const angle = Math.atan2(ny, nx);
        const tile: EmblemTile = {
          cx,
          cy,
          dx,
          dy,
          nx,
          ny,
          dist: Math.hypot(nx, ny),
          cosA: Math.cos(angle),
          sinA: Math.sin(angle),
          dither: bayer(cx, cy) - 0.5,
          hash: cellShimmerHash(cx + 1, cy + 1),
        };
        if (config.includes(tile)) tiles.push(tile);
      }
    }
    drawnGlyph = new Int32Array(tiles.length).fill(-1);
  };

  const stepGlyphs = (ctx: Ctx2D, t: number, rgba: Uint8ClampedArray) => {
    if (!atlas) return;
    const stamp = (glyph: number, x: number, y: number) =>
      ctx.drawImage(atlas!, glyph * blockPx, 0, blockPx, blockPx, x, y, blockPx, blockPx);
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      // Shapes that grow and shrink keep their hidden tiles for later: not worth painting.
      if (rgba[(tile.cy * count + tile.cx) * 4 + 3] === 0) continue;
      const { from, to, fade } = glyphCycle(tile.hash, t);
      const step = Math.round(fade * FADE_STEPS);
      // A finished dissolve looks exactly like the next glyph at rest.
      const key = step === FADE_STEPS ? to * 1000 : from * 1000 + (step === 0 ? 0 : to * 20 + step);
      if (key === drawnGlyph[i]) continue;
      drawnGlyph[i] = key;
      const x = tile.cx * pitchPx;
      const y = tile.cy * pitchPx;
      ctx.clearRect(x, y, pitchPx, pitchPx);
      const mix = smoothstep(0, 1, step / FADE_STEPS);
      if (mix < 1) {
        ctx.globalAlpha = 1 - mix;
        stamp(from, x, y);
      }
      if (mix > 0) {
        ctx.globalAlpha = mix;
        stamp(to, x, y);
      }
    }
    ctx.globalAlpha = 1;
  };

  const out: TileColor = { r: 0, g: 0, b: 0, a: 0 };

  return {
    prepare(nextRadius, nextDpr) {
      const key = `${nextRadius}@${nextDpr}`;
      if (key === preparedKey) return;
      preparedKey = key;
      radius = nextRadius;
      dpr = nextDpr;
      pitchPx = Math.max(4, Math.round(CELL * dpr));
      blockPx = pitchPx - Math.max(1, Math.round(dpr));
      // Even, so shapes stay symmetric around the centre.
      count = Math.ceil((radius * config.extent * dpr) / pitchPx) * 2;
      config.prepare?.(radius, pitchPx / dpr);
      buildTiles();

      const side = count * pitchPx;
      const small = layer(count);
      colors = small && { ...small, image: small.ctx.createImageData(count, count) };
      glyphs = layer(side);
      frame = layer(side);
      atlas = buildAtlas();
      const cut = layer(side);
      mask = cut?.canvas ?? null;
      if (cut) {
        cut.ctx.fillStyle = "#fff";
        for (const tile of tiles) cut.ctx.fillRect(tile.cx * pitchPx, tile.cy * pitchPx, blockPx, blockPx);
      }
    },

    update(t) {
      if (!colors || !glyphs || !frame || !mask) return;
      const { data } = colors.image;
      config.frame?.(t, radius);
      for (const tile of tiles) {
        config.color(tile, t, out);
        const at = (tile.cy * count + tile.cx) * 4;
        data[at] = out.r;
        data[at + 1] = out.g;
        data[at + 2] = out.b;
        data[at + 3] = out.a * 255;
      }
      colors.ctx.putImageData(colors.image, 0, 0);
      stepGlyphs(glyphs.ctx, t, data);

      const { ctx } = frame;
      const side = count * pitchPx;
      ctx.imageSmoothingEnabled = false;
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(colors.canvas, 0, 0, side, side);
      ctx.globalCompositeOperation = "destination-in";
      ctx.drawImage(mask, 0, 0);
      ctx.globalCompositeOperation = "source-atop";
      ctx.drawImage(glyphs.canvas, 0, 0);
    },

    draw(ctx, t, centreX, centreY, alpha) {
      if (!frame) return;
      const lift = config.float ? Math.sin(t * config.float.speed) * config.float.px : 0;
      if (config.underlay) {
        ctx.save();
        ctx.globalAlpha = alpha;
        config.underlay(ctx, t, centreX, centreY + lift, radius);
        ctx.restore();
      }
      const side = (count * pitchPx) / dpr;
      ctx.globalAlpha = alpha;
      if (config.turnSeconds) {
        ctx.save();
        ctx.translate(centreX, centreY + lift);
        ctx.rotate((t / config.turnSeconds) * Math.PI * 2);
        ctx.drawImage(frame.canvas, -side / 2, -side / 2, side, side);
        ctx.restore();
      } else {
        // Whole device pixels sideways; the hover itself glides on fractions of a pixel.
        const x = Math.round((centreX - side / 2) * dpr) / dpr;
        ctx.drawImage(frame.canvas, x, centreY - side / 2 + lift, side, side);
      }
      ctx.globalAlpha = 1;
    },
  };
}
