/**
 * The sky behind every animated theme: a galaxy band in the theme's own colours, a dense
 * star field that thickens along it, scintillating stars and the odd meteor.
 *
 * Almost all of it (nebula, dust, steady stars) is painted once per resize on a static
 * layer, so its density costs nothing per frame. Only the scintillating stars and meteors
 * are redrawn, as one drawImage each from a small sprite atlas.
 */
import { context2d, tryCreateCanvas, type AnyCanvas, type Ctx2D } from "./canvas";
import { mixRgb, type Rgb } from "./color";
import { mulberry32, smoothstep } from "./dither";

/* Stars per 10 000 CSS px², from barely visible dust to the few that carry a sparkle. */
const DUST = { density: 11, max: 4200 };
const SMALL = { density: 2.6, max: 900 };
const BRIGHT = { density: 0.62, max: 210 };
const BEACON = { density: 0.1, max: 30 };
const DAY_FLECKS = { density: 0.9, max: 240 };

/** The galaxy band: where it crosses the window (fractions), its tilt and half width (heights). */
const BAND = { x: 0.52, y: 0.44, tilt: -0.46, width: 0.27 };
/** The nebula is computed on a grid this many times coarser than CSS px and scaled up. */
const NEBULA_CELL = 5;
const NEBULA_ALPHA = 0.33;

/* Text sits on the left of the terminal and all over the sidebar, where a crisp star next to
 * a word reads as a stray full stop: stars are dimmer there and open up to the right. */
const SIDEBAR_STARS = 0.34;
const TEXT_STARS = 0.55;

/** Stars never go fully dark while they scintillate. */
const TWINKLE_FLOOR = 0.42;

const METEORS = [
  { period: 9.5, offset: 2.2, duration: 1.05, salt: 1 },
  { period: 17, offset: 9.1, duration: 0.9, salt: 7 },
] as const;
const METEOR_MIN_WIDTH = 640;

/* Sprite atlas geometry, device px. */
const STAR_TILE = 32;
const BEACON_TILE = 128;

export interface NightSkyStyle {
  seed: number;
  /** Two theme colours the nebula drifts between. */
  nebula: readonly [Rgb, Rgb];
  /** A theme colour a few stars are tinted with. */
  tint: string;
  /** Daylight: only a handful of soft static flecks. */
  day: boolean;
}

interface Star {
  x: number;
  y: number;
  /** Sprite side in CSS px. */
  size: number;
  alpha: number;
  color: number;
  beacon: boolean;
  phase: number;
  speed: number;
}

export interface NightSky {
  resize(width: number, height: number, dpr: number, contentLeft: number): void;
  paintStatic(ctx: Ctx2D): void;
  paintLive(ctx: Ctx2D, t: number): void;
  /** A meteor is crossing the sky at `t`: worth drawing at full rate. */
  meteorAt(t: number): boolean;
}

/** Smooth value noise in 0..1. */
function createNoise(seed: number) {
  const rand = mulberry32(seed);
  const lattice = Float32Array.from({ length: 4096 }, rand);
  const at = (x: number, y: number) => lattice[((y & 63) << 6) | (x & 63)];
  const noise = (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const u = smoothstep(0, 1, x - xi);
    const v = smoothstep(0, 1, y - yi);
    const top = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * u;
    const bottom = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * u;
    return top + (bottom - top) * v;
  };
  return (x: number, y: number, octaves: number) => {
    let sum = 0;
    let gain = 0.5;
    let total = 0;
    for (let i = 0; i < octaves; i++) {
      sum += noise(x + i * 17.3, y + i * 9.1) * gain;
      total += gain;
      gain *= 0.52;
      x *= 2.03;
      y *= 2.03;
    }
    return sum / total;
  };
}

export function createNightSky(style: NightSkyStyle): NightSky {
  const fbm = createNoise(style.seed * 31 + 7);
  const palette = style.day
    ? ["#FFFFFF"]
    : ["#FFFFFF", "#CFE3FF", "#FFE9CC", "#E4D4FF", style.tint];
  const cosTilt = Math.cos(BAND.tilt);
  const sinTilt = Math.sin(BAND.tilt);

  let width = 0;
  let height = 0;
  let dpr = 1;
  let left = 0;
  let builtKey = "";
  let dust: Star[] = [];
  let steady: Star[] = [];
  let twinklers: Star[] = [];
  let nebula: AnyCanvas | null = null;
  let atlas: AnyCanvas | null = null;

  /** 1 on the axis of the galaxy band, falling to 0 away from it. */
  const bandAt = (x: number, y: number) => {
    const d = (-(x - width * BAND.x) * sinTilt + (y - height * BAND.y) * cosTilt) / height;
    return Math.exp(-((d / BAND.width) ** 2));
  };

  const buildAtlas = () => {
    const canvas = tryCreateCanvas(STAR_TILE + BEACON_TILE, BEACON_TILE * palette.length);
    const ctx = canvas && context2d(canvas);
    if (!canvas || !ctx) return null;
    palette.forEach((color, row) => {
      const top = row * BEACON_TILE;
      const disc = (cx: number, cy: number, r: number, stops: ReadonlyArray<[number, number]>) => {
        // The falloff is drawn as nested translucent discs of one colour: no parsing needed.
        for (const [at, alpha] of stops) {
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.arc(cx, cy, r * at, 0, Math.PI * 2);
          ctx.fill();
        }
      };
      const glow = (cx: number, cy: number, r: number, strength: number) => {
        const rings = 28;
        disc(cx, cy, r, Array.from({ length: rings }, (_, i) => [
          1 - i / rings,
          strength * (i / rings) ** 2.2,
        ]));
      };
      ctx.fillStyle = color;
      glow(STAR_TILE / 2, top + STAR_TILE / 2, STAR_TILE / 2, 0.12);
      const cx = STAR_TILE + BEACON_TILE / 2;
      const cy = top + BEACON_TILE / 2;
      glow(cx, cy, BEACON_TILE * 0.3, 0.05);
      // Four tapered diffraction spikes.
      ctx.globalAlpha = 0.62;
      for (const [rx, ry] of [[0.47, 0.011], [0.011, 0.47]]) {
        ctx.beginPath();
        const w = BEACON_TILE * rx;
        const h = BEACON_TILE * ry;
        ctx.moveTo(cx - w, cy);
        ctx.quadraticCurveTo(cx, cy - h, cx, cy - h * 2);
        ctx.quadraticCurveTo(cx, cy - h, cx + w, cy);
        ctx.quadraticCurveTo(cx, cy + h, cx, cy + h * 2);
        ctx.quadraticCurveTo(cx, cy + h, cx - w, cy);
        ctx.fill();
      }
      ctx.fillStyle = "#FFFFFF";
      disc(STAR_TILE / 2, top + STAR_TILE / 2, STAR_TILE, [[0.17, 0.5], [0.12, 1]]);
      disc(cx, cy, BEACON_TILE, [[0.05, 0.4], [0.034, 1]]);
      ctx.globalAlpha = 1;
    });
    return canvas;
  };

  const buildNebula = () => {
    const cols = Math.ceil(width / NEBULA_CELL);
    const rows = Math.ceil(height / NEBULA_CELL);
    const canvas = tryCreateCanvas(cols, rows);
    const ctx = canvas && context2d(canvas);
    if (!canvas || !ctx) return null;
    const image = ctx.createImageData(cols, rows);
    const { data } = image;
    const grain = mulberry32(style.seed + 5);
    const [cold, warm] = style.nebula;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = (col + 0.5) * NEBULA_CELL;
        const y = (row + 0.5) * NEBULA_CELL;
        const band = bandAt(x, y);
        if (band < 0.02) continue;
        const u = (x / height) * 2.6;
        const v = (y / height) * 2.6;
        // Warping the noise with itself turns blobs into drifting filaments.
        const warp = fbm(u + 3.1, v + 8.7, 3);
        const gas = fbm(u + warp * 1.2, v - warp * 1.0, 5);
        const lanes = smoothstep(0.5, 0.68, fbm(u * 1.5 - warp * 1.3, v * 1.5 + 21, 4)) * band;
        const glow = band * (0.16 + 0.84 * smoothstep(0.36, 0.78, gas)) * (1 - lanes * 0.72);
        const core = smoothstep(0.62, 1, glow);
        const hue = smoothstep(0.38, 0.62, fbm(u * 0.8 + 40, v * 0.8, 2));
        const base = mixRgb(cold, warm, hue);
        const at = (row * cols + col) * 4;
        data[at] = base[0] + (255 - base[0]) * core * 0.35;
        data[at + 1] = base[1] + (255 - base[1]) * core * 0.35;
        data[at + 2] = base[2] + (255 - base[2]) * core * 0.35;
        // A little grain hides the 8-bit steps of such faint gradients.
        data[at + 3] = Math.max(0, glow * NEBULA_ALPHA * 255 + (grain() - 0.5) * 3);
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  };

  const buildStars = () => {
    const rand = mulberry32(style.seed * 7919 + 1);
    const area = (width * height) / 10000;
    const scatter = (
      { density, max }: { density: number; max: number },
      clustering: number,
      make: () => { size: number; alpha: number; beacon?: boolean },
    ): Star[] => {
      const count = Math.min(max, Math.round(area * density));
      const stars: Star[] = [];
      for (let tries = 0; stars.length < count && tries < count * 6; tries++) {
        const x = rand() * width;
        const y = rand() * height;
        if (rand() > 1 - clustering + clustering * bandAt(x, y)) continue;
        const tone = rand();
        const color = tone < 0.46 ? 0 : tone < 0.68 ? 1 : tone < 0.82 ? 2 : tone < 0.92 ? 3 : 4;
        stars.push({
          // Whole device pixels keep the one-pixel dust crisp.
          x: Math.round(x * dpr) / dpr,
          y: Math.round(y * dpr) / dpr,
          color: color % palette.length,
          beacon: false,
          phase: rand() * Math.PI * 2,
          speed: 0.5 + rand() * 1.3,
          ...make(),
        });
      }
      return stars;
    };

    if (style.day) {
      dust = scatter(DAY_FLECKS, 0, () => ({ size: rand() < 0.2 ? 2 : 1, alpha: 0.22 + rand() * 0.26 }));
      steady = [];
      twinklers = [];
      return;
    }
    dust = scatter(DUST, 0.8, () => ({ size: 1, alpha: 0.2 + rand() ** 2 * 0.55 }));
    const small = scatter(SMALL, 0.5, () => ({ size: 4.5 + rand() * 2.5, alpha: 0.55 + rand() * 0.4 }));
    const bright = scatter(BRIGHT, 0.35, () => ({ size: 8 + rand() * 4.5, alpha: 0.8 + rand() * 0.2 }));
    const beacons = scatter(BEACON, 0, () => ({ size: 30 + rand() * 24, alpha: 0.85, beacon: true }));
    twinklers = [
      ...small.filter((s) => s.phase < 1.6),
      ...bright.filter((s) => s.phase < 4),
      ...beacons,
    ];
    const moving = new Set(twinklers);
    steady = [...small, ...bright].filter((s) => !moving.has(s));
  };

  /** How strongly a star at `x` shows, given what is written on top of it. */
  const clearance = (x: number) => {
    if (style.day) return 1;
    if (x < left) return SIDEBAR_STARS;
    const across = (x - left) / Math.max(1, width - left);
    return TEXT_STARS + (1 - TEXT_STARS) * smoothstep(0.35, 0.75, across);
  };

  const drawSprite = (ctx: Ctx2D, star: Star, alpha: number) => {
    ctx.globalAlpha = alpha;
    if (!atlas) {
      ctx.fillStyle = palette[star.color];
      ctx.fillRect(star.x, star.y, 1.5, 1.5);
      return;
    }
    const tile = star.beacon ? BEACON_TILE : STAR_TILE;
    ctx.drawImage(
      atlas,
      star.beacon ? STAR_TILE : 0,
      star.color * BEACON_TILE,
      tile,
      tile,
      star.x - star.size / 2,
      star.y - star.size / 2,
      star.size,
      star.size,
    );
  };

  /** Seconds into the current meteor of a track, or -1 while it rests. */
  const meteorTime = (track: (typeof METEORS)[number], t: number) => {
    const local = (t + track.offset) % track.period;
    return local <= track.duration ? local : -1;
  };

  const hash01 = (n: number, k: number) => ((Math.imul(n, k) >>> 0) % 1000) / 1000;

  const drawMeteor = (ctx: Ctx2D, track: (typeof METEORS)[number], t: number) => {
    const local = meteorTime(track, t);
    if (local < 0) return;
    const seed = Math.floor((t + track.offset) / track.period) * track.salt + style.seed * 17;
    const h1 = hash01(seed, 2654435761);
    const h2 = hash01(seed * 3 + 11, 2246822519);
    const h3 = hash01(seed * 5 + 29, 3266489917);
    const area = width - left;
    const p = local / track.duration;
    const angle = (h3 > 0.7 ? Math.PI - 0.42 : 0.42) + (h2 - 0.5) * 0.24;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const travel = Math.min(460, area * 0.4) * (1 - (1 - p) ** 1.8);
    const x = left + area * (dirX > 0 ? 0.06 + h1 * 0.6 : 0.36 + h1 * 0.58) + dirX * travel;
    const y = height * (0.03 + h2 * 0.36) + dirY * travel;
    const tail = (110 + h2 * 80) * Math.min(1, p * 3);
    const fade = Math.sin(p * Math.PI) ** 0.8;

    const gradient = ctx.createLinearGradient(x, y, x - dirX * tail, y - dirY * tail);
    gradient.addColorStop(0, "rgba(255, 255, 255, 1)");
    gradient.addColorStop(0.25, "rgba(214, 230, 255, 0.55)");
    gradient.addColorStop(1, "rgba(190, 214, 255, 0)");
    ctx.fillStyle = gradient;
    ctx.globalAlpha = fade;
    // A sliver that tapers to nothing at the end of the tail.
    ctx.beginPath();
    ctx.moveTo(x - dirY * 1.1, y + dirX * 1.1);
    ctx.lineTo(x + dirY * 1.1, y - dirX * 1.1);
    ctx.lineTo(x - dirX * tail, y - dirY * tail);
    ctx.fill();
    drawSprite(ctx, { x, y, size: 13, alpha: 1, color: 0, beacon: false, phase: 0, speed: 0 }, fade);
  };

  const meteorsOn = () => !style.day && width - left >= METEOR_MIN_WIDTH;

  return {
    resize(nextWidth, nextHeight, nextDpr, contentLeft) {
      left = contentLeft;
      // Toggling the sidebar only moves `contentLeft`: the sky itself stays put.
      const key = `${nextWidth}x${nextHeight}@${nextDpr}`;
      if (key === builtKey) return;
      builtKey = key;
      width = nextWidth;
      height = nextHeight;
      dpr = nextDpr;
      buildStars();
      if (!style.day) {
        nebula = buildNebula();
        atlas ??= buildAtlas();
      }
    },

    paintStatic(ctx) {
      if (nebula) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(nebula, 0, 0, width, height);
      }
      for (const star of dust) {
        ctx.globalAlpha = star.alpha * clearance(star.x);
        ctx.fillStyle = palette[star.color];
        ctx.fillRect(star.x, star.y, star.size / dpr, star.size / dpr);
      }
      for (const star of steady) drawSprite(ctx, star, star.alpha * clearance(star.x));
      ctx.globalAlpha = 1;
    },

    paintLive(ctx, t) {
      for (const star of twinklers) {
        // Two unrelated sines read as scintillation instead of a metronome.
        const wave =
          0.5 + 0.3 * Math.sin(t * star.speed + star.phase) + 0.2 * Math.sin(t * star.speed * 2.3 + star.phase * 3);
        const glow = TWINKLE_FLOOR + (1 - TWINKLE_FLOOR) * wave;
        drawSprite(ctx, star, star.alpha * clearance(star.x) * glow);
      }
      if (meteorsOn()) for (const track of METEORS) drawMeteor(ctx, track, t);
      ctx.globalAlpha = 1;
    },

    meteorAt: (t) => meteorsOn() && METEORS.some((track) => meteorTime(track, t) >= 0),
  };
}
