/**
 * Pure reactive state, colour cross-fade, and signal-mapping math for the Aurora theme.
 * Zero DOM or Canvas dependencies so every curve, clamp, and transition is unit-testable.
 */
import { smoothstep } from "../shared/dither";
import type { ColorMode, SceneAmbientSignals } from "../types";

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export type PaletteTriad = readonly [Rgb, Rgb, Rgb];

/** Duration (seconds) of the album-art / theme palette cross-fade. */
export const PALETTE_FADE_SEC = 1.5;

/** Simulated music tempo (BPM) for gentle rhythmic breathing when audio is playing. */
export const MUSIC_BPM = 100;
export const MUSIC_BEAT_HZ = MUSIC_BPM / 60;

/** Gentle warm breathing frequency (Hz) when one or more agents are blocked waiting for input. */
export const ATTENTION_PULSE_HZ = 0.42;

/** Time constants (seconds) for exponential smoothing of scalar signals. */
const ENERGY_TAU_SEC = 0.9;
const ATTENTION_TAU_SEC = 0.6;
const MUSIC_TAU_SEC = 0.75;
const SETTLE_EPS = 0.001;
const MAX_LIVE_DT = 0.15;
const MAX_SLOW_DT = 0.6;

/** Default dark Aurora triad: bioluminescent teal, electric indigo, celestial violet. */
export const DARK_AURORA_PALETTE: PaletteTriad = [
  { r: 45, g: 212, b: 191 },
  { r: 129, g: 140, b: 248 },
  { r: 192, g: 132, b: 252 },
];

/** Default light Aurora Mist triad: alpine cyan-teal, iris indigo, soft orchid. */
export const LIGHT_AURORA_PALETTE: PaletteTriad = [
  { r: 14, g: 148, b: 168 },
  { r: 88, g: 101, b: 224 },
  { r: 158, g: 88, b: 214 },
];

/** Warm attention tint used when one or more agents are blocked waiting on the user. */
export const DARK_ATTENTION_RGB: Rgb = { r: 245, g: 158, b: 48 };
export const LIGHT_ATTENTION_RGB: Rgb = { r: 217, g: 112, b: 20 };

export function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clamp01(t);
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

export function rgbEqual(a: Rgb, b: Rgb, eps = 0.25): boolean {
  return (
    Math.abs(a.r - b.r) <= eps &&
    Math.abs(a.g - b.g) <= eps &&
    Math.abs(a.b - b.b) <= eps
  );
}

export function paletteEqual(a: PaletteTriad, b: PaletteTriad): boolean {
  return rgbEqual(a[0], b[0]) && rgbEqual(a[1], b[1]) && rgbEqual(a[2], b[2]);
}

export function rgbToCss(c: Rgb, alpha = 1): string {
  const r = Math.round(Math.min(255, Math.max(0, c.r)));
  const g = Math.round(Math.min(255, Math.max(0, c.g)));
  const b = Math.round(Math.min(255, Math.max(0, c.b)));
  if (alpha >= 0.999) return `rgb(${r}, ${g}, ${b})`;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, alpha).toFixed(3)})`;
}

/** Parses "#rrggbb" or "#rgb" into 0..255 RGB, returning null for invalid inputs. */
export function parseHexRgb(hex: string): Rgb | null {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  return null;
}

interface Hsl {
  h: number;
  s: number;
  l: number;
}

function rgbToHsl(c: Rgb): Hsl {
  const r = c.r / 255;
  const g = c.g / 255;
  const b = c.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h, s, l };
}

function hslToRgb(hsl: Hsl): Rgb {
  const h = ((hsl.h % 1) + 1) % 1;
  const s = clamp01(hsl.s);
  const l = clamp01(hsl.l);
  if (s === 0) {
    const v = l * 255;
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (tRaw: number) => {
    let t = tRaw;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return {
    r: hue2rgb(h + 1 / 3) * 255,
    g: hue2rgb(h) * 255,
    b: hue2rgb(h - 1 / 3) * 255,
  };
}

function shiftHue(c: Rgb, deg: number): Rgb {
  const hsl = rgbToHsl(c);
  return hslToRgb({ h: hsl.h + deg / 360, s: Math.max(hsl.s, 0.35), l: hsl.l });
}

/**
 * Adapts an extracted album colour so it stays luminous on dark backgrounds and crisp
 * (never washed-out white or muddy black) on light backgrounds without breaking hue identity.
 */
export function normalizeAlbumColor(rgb: Rgb, mode: ColorMode): Rgb {
  const hsl = rgbToHsl(rgb);
  if (mode === "dark") {
    const l = Math.min(0.72, Math.max(0.46, hsl.l));
    const s = hsl.s < 0.08 ? hsl.s : Math.min(0.88, Math.max(0.42, hsl.s));
    return hslToRgb({ h: hsl.h, s, l });
  }
  const l = Math.min(0.58, Math.max(0.36, hsl.l));
  const s = hsl.s < 0.08 ? hsl.s : Math.min(0.78, Math.max(0.4, hsl.s));
  return hslToRgb({ h: hsl.h, s, l });
}

/**
 * Resolves a 3-colour aurora triad from optional Spotify album art colours, falling back
 * cleanly to the theme's signature colours when absent or invalid.
 */
export function resolveTargetPalette(
  palette: readonly string[] | null,
  mode: ColorMode,
): PaletteTriad {
  const fallback = mode === "light" ? LIGHT_AURORA_PALETTE : DARK_AURORA_PALETTE;
  if (!palette || palette.length === 0) return fallback;

  const parsed: Rgb[] = [];
  for (const hex of palette) {
    const rgb = parseHexRgb(hex);
    if (rgb) parsed.push(normalizeAlbumColor(rgb, mode));
    if (parsed.length === 3) break;
  }

  if (parsed.length === 0) return fallback;
  if (parsed.length === 1) {
    const base = parsed[0];
    return [
      base,
      normalizeAlbumColor(shiftHue(base, 36), mode),
      normalizeAlbumColor(shiftHue(base, -32), mode),
    ];
  }
  if (parsed.length === 2) {
    const third = normalizeAlbumColor(shiftHue(lerpRgb(parsed[0], parsed[1], 0.5), 28), mode);
    return [parsed[0], parsed[1], third];
  }
  return [parsed[0], parsed[1], parsed[2]];
}

export interface AuroraTargets {
  /** 0 (calm/idle) .. 1 (capped energy from working agents). */
  energy: number;
  /** 0 (none blocked) .. 1 (warm attention pulse strength). */
  attention: number;
  /** 0 (silent) .. 1 (music playing). */
  music: number;
}

/** Maps raw agent counts and music playback into bounded 0..1 visual targets. */
export function computeAuroraTargets(signals: SceneAmbientSignals): AuroraTargets {
  const working = Math.max(0, signals.working);
  const blocked = Math.max(0, signals.blocked);

  // Smooth diminishing curve capped cleanly at 1.0 around 5+ working agents.
  const denom = 1 - Math.pow(0.55, 5);
  const energy = working === 0 ? 0 : clamp01((1 - Math.pow(0.55, working)) / denom);

  // Even 1 blocked agent triggers a clear warm pulse; more agents reinforce it gently up to 1.0.
  const attention =
    blocked === 0 ? 0 : clamp01(0.76 + Math.min(3, blocked - 1) * 0.08);

  const music = signals.musicPlaying ? 1 : 0;
  return { energy, attention, music };
}

export interface AuroraState {
  energy: number;
  energyTarget: number;
  attention: number;
  attentionTarget: number;
  music: number;
  musicTarget: number;
  fromPalette: PaletteTriad;
  toPalette: PaletteTriad;
  currentPalette: PaletteTriad;
  paletteProgress: number;
  /** Continuously integrated phases so speed changes never cause sudden phase jumps. */
  flowPhase: number;
  musicPhase: number;
  attentionPhase: number;
}

export function createAuroraState(mode: ColorMode): AuroraState {
  const base = mode === "light" ? LIGHT_AURORA_PALETTE : DARK_AURORA_PALETTE;
  return {
    energy: 0,
    energyTarget: 0,
    attention: 0,
    attentionTarget: 0,
    music: 0,
    musicTarget: 0,
    fromPalette: base,
    toPalette: base,
    currentPalette: base,
    paletteProgress: 1,
    flowPhase: 0,
    musicPhase: 0,
    attentionPhase: 0,
  };
}

/** Updates target scalars and starts a smooth 1.5 s palette cross-fade if target colours changed. */
export function setAuroraTargets(
  state: AuroraState,
  signals: SceneAmbientSignals,
  mode: ColorMode,
): boolean {
  const targets = computeAuroraTargets(signals);
  const nextPalette = resolveTargetPalette(signals.palette, mode);

  let changed = false;
  if (state.energyTarget !== targets.energy) {
    state.energyTarget = targets.energy;
    changed = true;
  }
  if (state.attentionTarget !== targets.attention) {
    state.attentionTarget = targets.attention;
    changed = true;
  }
  if (state.musicTarget !== targets.music) {
    state.musicTarget = targets.music;
    changed = true;
  }
  if (!paletteEqual(state.toPalette, nextPalette)) {
    state.fromPalette = [
      { ...state.currentPalette[0] },
      { ...state.currentPalette[1] },
      { ...state.currentPalette[2] },
    ];
    state.toPalette = nextPalette;
    state.paletteProgress = 0;
    changed = true;
  }
  return changed;
}

function approach(current: number, target: number, dt: number, tau: number): number {
  if (Math.abs(target - current) <= SETTLE_EPS) return target;
  const k = 1 - Math.exp(-dt / tau);
  const next = current + (target - current) * k;
  return Math.abs(target - next) <= SETTLE_EPS ? target : next;
}

export function isAuroraSettled(state: AuroraState): boolean {
  return (
    state.energy === state.energyTarget &&
    state.attention === state.attentionTarget &&
    state.music === state.musicTarget &&
    state.paletteProgress >= 1
  );
}

/**
 * Advances smoothing, palette cross-fade, and (when `live`) continuous animation phases.
 * Returns `true` if any visible value changed.
 */
export function stepAuroraState(state: AuroraState, dtRaw: number, live: boolean): boolean {
  const maxDt = live ? MAX_LIVE_DT : MAX_SLOW_DT;
  const dt = Math.max(0, Math.min(maxDt, dtRaw));
  if (dt <= 0) return false;

  let changed = false;

  // In slow mode (unfocused), converge slightly faster so state reflects promptly then idles cleanly.
  const scale = live ? 1 : 2.2;
  const nextEnergy = approach(state.energy, state.energyTarget, dt * scale, ENERGY_TAU_SEC);
  if (nextEnergy !== state.energy) {
    state.energy = nextEnergy;
    changed = true;
  }

  const nextAttention = approach(
    state.attention,
    state.attentionTarget,
    dt * scale,
    ATTENTION_TAU_SEC,
  );
  if (nextAttention !== state.attention) {
    state.attention = nextAttention;
    changed = true;
  }

  const nextMusic = approach(state.music, state.musicTarget, dt * scale, MUSIC_TAU_SEC);
  if (nextMusic !== state.music) {
    state.music = nextMusic;
    changed = true;
  }

  if (state.paletteProgress < 1) {
    const nextProgress = state.paletteProgress + dt / PALETTE_FADE_SEC;
    state.paletteProgress = nextProgress >= 1 - 1e-6 ? 1 : nextProgress;
    const eased = smoothstep(0, 1, state.paletteProgress);
    state.currentPalette = [
      lerpRgb(state.fromPalette[0], state.toPalette[0], eased),
      lerpRgb(state.fromPalette[1], state.toPalette[1], eased),
      lerpRgb(state.fromPalette[2], state.toPalette[2], eased),
    ];
    changed = true;
  }

  if (live) {
    const flowSpeed = 0.22 + state.energy * 0.88 + state.music * 0.14;
    state.flowPhase += dt * flowSpeed;
    if (state.music > 0.001) {
      state.musicPhase += dt * MUSIC_BEAT_HZ;
    }
    if (state.attention > 0.001) {
      state.attentionPhase += dt * ATTENTION_PULSE_HZ;
    }
    changed = true;
  }

  return changed;
}

/** Smooth musical breathing wave (0..1) combining half-bar swell and 100 BPM beat accent. */
export function evalMusicBreath(state: AuroraState): number {
  if (state.music <= 0.001) return 0;
  const rad = state.musicPhase * Math.PI * 2;
  const beat = 0.5 + 0.5 * Math.sin(rad);
  const halfBar = 0.5 + 0.5 * Math.sin(rad * 0.5);
  return state.music * (0.58 * halfBar + 0.42 * beat * beat);
}

/** Gentle warm breathing glow (0..1) when agents are blocked waiting for user input. */
export function evalAttentionPulse(state: AuroraState): number {
  if (state.attention <= 0.001) return 0;
  const wave = 0.5 - 0.5 * Math.cos(state.attentionPhase * Math.PI * 2);
  return state.attention * (0.36 + 0.64 * wave);
}

export interface AuroraVisualMetrics {
  /** Aurora curtain vertical opacity multiplier (bounded for terminal legibility). */
  curtainAlphaScale: number;
  /** Number of active motes (12 at calm idle .. 48 at peak energy). */
  activeMoteFactor: number;
  /** Core prism breathing scale multiplier (1.0 .. ~1.09). */
  coreScale: number;
  /** Rhythmic music breath (0..1). */
  musicBreath: number;
  /** Warm blocked attention glow (0..1). */
  attentionGlow: number;
}

export function evalAuroraVisuals(state: AuroraState): AuroraVisualMetrics {
  const musicBreath = evalMusicBreath(state);
  const attentionGlow = evalAttentionPulse(state);
  return {
    curtainAlphaScale: 0.72 + state.energy * 0.34 + musicBreath * 0.18,
    activeMoteFactor: clamp01(0.25 + state.energy * 0.6 + state.music * 0.15),
    coreScale: 1 + state.energy * 0.045 + musicBreath * 0.055 + attentionGlow * 0.025,
    musicBreath,
    attentionGlow,
  };
}
