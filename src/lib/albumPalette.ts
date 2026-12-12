/**
 * Pure album-cover color palette extraction (median cut) and contrast helpers for light/dark UI.
 * Zero DOM or Tauri dependencies so it runs directly under `node --test`.
 */

export interface PaletteOptions {
  /** Number of colors to return, clamped to 3..5 (default 5). */
  maxColors?: number;
}

type Rgb = readonly [number, number, number];

const TARGET_BUCKETS = 8;
const MIN_BUCKET_RANGE = 8;
const MIN_COLOR_DISTANCE = 34;

/** Reference panel surface colors used to guarantee AA+ accent readability in both modes. */
const DARK_SURFACE_HEX = "#1e2230";
const LIGHT_SURFACE_HEX = "#c3d2e5";

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const rr = clampByte(r).toString(16).padStart(2, "0");
  const gg = clampByte(g).toString(16).padStart(2, "0");
  const bb = clampByte(b).toString(16).padStart(2, "0");
  return `#${rr}${gg}${bb}`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const n = Number.parseInt(clean, 16);
  if (clean.length !== 6 || Number.isNaN(n)) return [0, 0, 0];
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 1) + 1) % 1;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  if (sat === 0) {
    const v = clampByte(lig * 255);
    return [v, v, v];
  }
  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const chan = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [
    clampByte(chan(hue + 1 / 3) * 255),
    clampByte(chan(hue) * 255),
    clampByte(chan(hue - 1 / 3) * 255),
  ];
}

function srgbChannel(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** WCAG 2.1 relative luminance (0..1). */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * srgbChannel(r) + 0.7152 * srgbChannel(g) + 0.0722 * srgbChannel(b);
}

/** WCAG 2.1 contrast ratio between two `#rrggbb` colors (1..21). */
export function contrastRatio(hexA: string, hexB: string): number {
  const a = relativeLuminance(hexA);
  const b = relativeLuminance(hexB);
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Adjusts an album accent color so it keeps its hue while maintaining strong contrast (>= 5:1)
 * on Velox's dark or light panel surfaces.
 */
export function readableAccent(hex: string, mode: "dark" | "light"): string {
  const surface = mode === "dark" ? DARK_SURFACE_HEX : LIGHT_SURFACE_HEX;
  const [r, g, b] = hexToRgb(hex);
  const [h, s, l] = rgbToHsl(r, g, b);
  const targetRatio = 5.0;
  // Keep vivid hues vivid without clipping into neon glare on light surfaces.
  const tunedSat = s < 0.08 ? s : mode === "dark" ? Math.min(0.88, Math.max(s, 0.45)) : Math.min(0.82, Math.max(s, 0.42));

  const startHex = rgbToHex(...hslToRgb(h, tunedSat, l));
  if (contrastRatio(startHex, surface) >= targetRatio) return startHex;

  let lo = mode === "dark" ? l : 0.06;
  let hi = mode === "dark" ? 0.92 : l;
  let best = rgbToHex(...hslToRgb(h, tunedSat, mode === "dark" ? 0.85 : 0.16));

  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const candidate = rgbToHex(...hslToRgb(h, tunedSat, mid));
    if (contrastRatio(candidate, surface) >= targetRatio) {
      best = candidate;
      if (mode === "dark") hi = mid;
      else lo = mid;
    } else {
      if (mode === "dark") lo = mid;
      else hi = mid;
    }
  }
  return best;
}

/** Soft multi-stop CSS gradient backdrop built from the album palette for dark or light mode. */
export function paletteBackdrop(
  palette: readonly string[] | null,
  mode: "dark" | "light",
): string | null {
  if (!palette || palette.length === 0) return null;
  const c0 = palette[0];
  const c1 = palette[1] ?? c0;
  const c2 = palette[2] ?? c1;
  const a0 = mode === "dark" ? 0.28 : 0.19;
  const a1 = mode === "dark" ? 0.16 : 0.11;
  const a2 = mode === "dark" ? 0.08 : 0.05;
  return [
    `radial-gradient(120% 90% at 10% 0%, ${hexToRgba(c0, a0)} 0%, transparent 65%)`,
    `radial-gradient(100% 80% at 95% 25%, ${hexToRgba(c1, a1)} 0%, transparent 70%)`,
    `linear-gradient(180deg, ${hexToRgba(c2, a2)} 0%, transparent 100%)`,
  ].join(", ");
}

function packRgb(r: number, g: number, b: number): number {
  return (r << 16) | (g << 8) | b;
}

function colorDistance(a: Rgb, b: Rgb): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

interface BucketStats {
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
  maxRange: number;
  channel: 0 | 1 | 2;
}

function bucketStats(pixels: readonly number[]): BucketStats {
  let rMin = 255;
  let rMax = 0;
  let gMin = 255;
  let gMax = 0;
  let bMin = 255;
  let bMax = 0;
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    const r = (p >> 16) & 0xff;
    const g = (p >> 8) & 0xff;
    const b = p & 0xff;
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
    if (g < gMin) gMin = g;
    if (g > gMax) gMax = g;
    if (b < bMin) bMin = b;
    if (b > bMax) bMax = b;
  }
  const rRange = rMax - rMin;
  const gRange = gMax - gMin;
  const bRange = bMax - bMin;
  if (rRange >= gRange && rRange >= bRange) {
    return { rMin, rMax, gMin, gMax, bMin, bMax, maxRange: rRange, channel: 0 };
  }
  if (gRange >= rRange && gRange >= bRange) {
    return { rMin, rMax, gMin, gMax, bMin, bMax, maxRange: gRange, channel: 1 };
  }
  return { rMin, rMax, gMin, gMax, bMin, bMax, maxRange: bRange, channel: 2 };
}

function averageRgb(pixels: readonly number[]): [number, number, number] {
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    rSum += (p >> 16) & 0xff;
    gSum += (p >> 8) & 0xff;
    bSum += p & 0xff;
  }
  const n = pixels.length;
  return [Math.round(rSum / n), Math.round(gSum / n), Math.round(bSum / n)];
}

/**
 * Derive harmonious tonal variants when an album cover has fewer than 3 distinct colors
 * (for example a solid-color or two-tone minimalist cover), keeping real extracted colors first.
 */
function padToMinThree(picked: [number, number, number][]): [number, number, number][] {
  if (picked.length === 0 || picked.length >= 3) return picked;
  const [r, g, b] = picked[0];
  const [h, s, l] = rgbToHsl(r, g, b);
  const candidates: [number, number, number][] = [
    hslToRgb(h + 0.04, Math.min(1, s * 0.92), l < 0.5 ? Math.min(0.84, l + 0.18) : Math.max(0.18, l - 0.18)),
    hslToRgb(h - 0.04, Math.min(1, s * 0.85), l < 0.5 ? Math.min(0.9, l + 0.32) : Math.max(0.12, l - 0.32)),
    hslToRgb(h + 0.08, Math.max(0.12, s), 0.5),
  ];
  const out = [...picked];
  for (const cand of candidates) {
    if (out.length >= 3) break;
    if (out.every((existing) => colorDistance(existing, cand) >= 18)) {
      out.push(cand);
    }
  }
  while (out.length < 3) {
    const step = out.length * 24;
    out.push([
      clampByte(r + (r > 128 ? -step : step)),
      clampByte(g + (g > 128 ? -step : step)),
      clampByte(b + (b > 128 ? -step : step)),
    ]);
  }
  return out;
}

/**
 * Extracts 3 to 5 representative `#rrggbb` colors (dominant first) from RGBA pixels
 * using median-cut quantization, filtering out near-black, near-white, and desaturated
 * grays whenever chromatic pixels are available.
 */
export function extractAlbumPalette(
  rgba: Uint8ClampedArray | Uint8Array,
  options?: PaletteOptions,
): string[] {
  const maxColors = Math.max(3, Math.min(5, options?.maxColors ?? 5));
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount === 0) return [];

  const chromatic: number[] = [];
  const midTones: number[] = [];
  const allOpaque: number[] = [];

  for (let i = 0; i < pixelCount * 4; i += 4) {
    const a = rgba[i + 3];
    if (a < 128) continue;
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const packed = packRgb(r, g, b);
    allOpaque.push(packed);

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 510;
    const delta = max - min;
    const s = delta === 0 ? 0 : delta / (255 * (1 - Math.abs(2 * l - 1)));

    if (l >= 0.08 && l <= 0.92) {
      midTones.push(packed);
    }
    if (l >= 0.12 && l <= 0.9 && max >= 34 && min <= 230 && s >= 0.14 && delta >= 22) {
      chromatic.push(packed);
    }
  }

  if (allOpaque.length === 0) return [];

  const minChromatic = Math.max(8, Math.floor(allOpaque.length * 0.02));
  const pool =
    chromatic.length >= minChromatic
      ? chromatic
      : midTones.length >= 8
        ? midTones
        : allOpaque;

  const buckets: number[][] = [pool.slice()];
  const statsCache: BucketStats[] = [bucketStats(buckets[0])];

  while (buckets.length < TARGET_BUCKETS) {
    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const st = statsCache[i];
      if (b.length < 2 || st.maxRange < MIN_BUCKET_RANGE) continue;
      const score = st.maxRange * Math.sqrt(b.length);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;

    const bucket = buckets[bestIdx];
    const shift = (2 - statsCache[bestIdx].channel) * 8;
    bucket.sort((a, b) => ((a >> shift) & 0xff) - ((b >> shift) & 0xff));
    const mid = bucket.length >>> 1;
    const left = bucket.slice(0, mid);
    const right = bucket.slice(mid);
    buckets[bestIdx] = left;
    statsCache[bestIdx] = bucketStats(left);
    buckets.push(right);
    statsCache.push(bucketStats(right));
  }

  const summaries = buckets
    .filter((b) => b.length > 0)
    .map((b) => {
      const rgb = averageRgb(b);
      return { rgb, count: b.length, key: packRgb(rgb[0], rgb[1], rgb[2]) };
    })
    .sort((a, b) => b.count - a.count || b.key - a.key);

  const picked: [number, number, number][] = [];
  for (const item of summaries) {
    if (picked.length >= maxColors) break;
    if (picked.every((existing) => colorDistance(existing, item.rgb) >= MIN_COLOR_DISTANCE)) {
      picked.push(item.rgb);
    }
  }

  const finalRgb = padToMinThree(picked);
  return finalRgb.slice(0, maxColors).map(([r, g, b]) => rgbToHex(r, g, b));
}
