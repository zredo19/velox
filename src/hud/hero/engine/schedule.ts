/**
 * Pure scheduling and adaptive-quality logic for the hero director.
 * Kept free of three.js imports so it runs directly under `node --test`.
 */
import type { HeroSceneId, HeroTransitionKind, QualityTier } from "../types.ts";

export const ROTATION_MIN_MS = 9_000;
export const ROTATION_MAX_MS = 12_000;

export const TRANSITION_DURATIONS_MS: Record<HeroTransitionKind, number> = {
  iris: 600,
  glitch: 280,
  zoom: 460,
};

export const DPR_STEPS: readonly number[] = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

export interface AdaptiveConfig {
  budgetMs: number;
  downFactor: number;
  downHoldMs: number;
  upFactor: number;
  upHoldMs: number;
  emaAlpha: number;
  maxSampleMs: number;
}

export const DEFAULT_ADAPTIVE_CONFIG: AdaptiveConfig = {
  budgetMs: 1000 / 60,
  downFactor: 1.25,
  downHoldMs: 2000,
  upFactor: 0.6,
  upHoldMs: 5000,
  emaAlpha: 0.05,
  maxSampleMs: 250,
};

export interface AdaptiveQualityState {
  maxDpr: number;
  dpr: number;
  quality: QualityTier;
  emaMs: number;
  samples: number;
  overBudgetMs: number;
  underBudgetMs: number;
}

export interface AdaptiveStepResult {
  state: AdaptiveQualityState;
  changed: boolean;
  dprChanged: boolean;
  qualityChanged: boolean;
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value >= 1) return 0.999999999;
  return value;
}

export function pickRotationIntervalMs(rng: () => number = Math.random): number {
  const r = clampUnit(rng());
  return Math.round(ROTATION_MIN_MS + r * (ROTATION_MAX_MS - ROTATION_MIN_MS));
}

export function pickNextScene(
  current: HeroSceneId | null,
  all: readonly HeroSceneId[],
  rng: () => number = Math.random,
): HeroSceneId {
  if (all.length === 0) {
    throw new Error("Cannot pick a scene from an empty registry");
  }
  if (all.length === 1 || current === null) {
    return all[Math.floor(clampUnit(rng()) * all.length)];
  }
  const candidates = all.filter((id) => id !== current);
  return candidates[Math.floor(clampUnit(rng()) * candidates.length)];
}

/**
 * Picks the next transition kind without repeating the previous kind back to back,
 * keeping the signature `iris` transition at roughly ~47-50% over time.
 */
export function pickTransition(
  last: HeroTransitionKind | null,
  rng: () => number = Math.random,
): HeroTransitionKind {
  const r = clampUnit(rng());
  if (last === null) {
    if (r < 0.5) return "iris";
    return r < 0.75 ? "glitch" : "zoom";
  }
  if (last === "iris") {
    return r < 0.5 ? "glitch" : "zoom";
  }
  if (last === "glitch") {
    return r < 0.9 ? "iris" : "zoom";
  }
  return r < 0.9 ? "iris" : "glitch";
}

export function getTransitionDurationMs(kind: HeroTransitionKind): number {
  return TRANSITION_DURATIONS_MS[kind];
}

export function clampMaxDpr(rawDpr: number): number {
  const minStep = DPR_STEPS[0];
  const maxStep = DPR_STEPS[DPR_STEPS.length - 1];
  if (!Number.isFinite(rawDpr) || rawDpr <= 0) return 1.0;
  return Math.min(maxStep, Math.max(minStep, rawDpr));
}

function highestAllowedDpr(maxDpr: number): number {
  let chosen = DPR_STEPS[0];
  for (const step of DPR_STEPS) {
    if (step <= maxDpr + 1e-6) chosen = step;
  }
  return chosen;
}

function nextLowerDpr(currentDpr: number): number | null {
  for (let i = DPR_STEPS.length - 1; i >= 0; i--) {
    if (DPR_STEPS[i] < currentDpr - 1e-6) return DPR_STEPS[i];
  }
  return null;
}

function nextHigherDpr(currentDpr: number, maxDpr: number): number | null {
  for (let i = 0; i < DPR_STEPS.length; i++) {
    const step = DPR_STEPS[i];
    if (step > currentDpr + 1e-6 && step <= maxDpr + 1e-6) return step;
  }
  return null;
}

export function createQualityState(
  rawMaxDpr: number,
  initialQuality: QualityTier = 3,
): AdaptiveQualityState {
  const maxDpr = clampMaxDpr(rawMaxDpr);
  return {
    maxDpr,
    dpr: highestAllowedDpr(maxDpr),
    quality: initialQuality,
    emaMs: 0,
    samples: 0,
    overBudgetMs: 0,
    underBudgetMs: 0,
  };
}

export function updateMaxDpr(state: AdaptiveQualityState, rawMaxDpr: number): AdaptiveStepResult {
  const maxDpr = clampMaxDpr(rawMaxDpr);
  const ceiling = highestAllowedDpr(maxDpr);
  const nextDpr = Math.min(state.dpr, ceiling);
  const dprChanged = Math.abs(nextDpr - state.dpr) > 1e-6;
  return {
    state: {
      ...state,
      maxDpr,
      dpr: nextDpr,
    },
    changed: dprChanged,
    dprChanged,
    qualityChanged: false,
  };
}

export function stepQualityState(
  state: AdaptiveQualityState,
  frameMs: number,
  dtMs: number,
  config: AdaptiveConfig = DEFAULT_ADAPTIVE_CONFIG,
): AdaptiveStepResult {
  const clampedFrame = Math.min(config.maxSampleMs, Math.max(0.1, frameMs));
  const clampedDt = Math.min(config.maxSampleMs, Math.max(0, dtMs));
  const emaMs =
    state.samples === 0
      ? clampedFrame
      : state.emaMs * (1 - config.emaAlpha) + clampedFrame * config.emaAlpha;

  const downThreshold = config.budgetMs * config.downFactor;
  const upThreshold = config.budgetMs * config.upFactor;

  let overBudgetMs =
    emaMs > downThreshold
      ? state.overBudgetMs + clampedDt
      : Math.max(0, state.overBudgetMs - clampedDt * 5.0);
  let underBudgetMs =
    emaMs < upThreshold
      ? state.underBudgetMs + clampedDt
      : Math.max(0, state.underBudgetMs - clampedDt * 5.0);
  let dpr = state.dpr;
  let quality = state.quality;
  let dprChanged = false;
  let qualityChanged = false;

  if (overBudgetMs >= config.downHoldMs) {
    const lowerDpr = nextLowerDpr(dpr);
    if (lowerDpr !== null) {
      dpr = lowerDpr;
      dprChanged = true;
    } else if (quality > 0) {
      quality = (quality - 1) as QualityTier;
      qualityChanged = true;
    }
    overBudgetMs = 0;
    underBudgetMs = 0;
  } else if (underBudgetMs >= config.upHoldMs) {
    if (quality < 3) {
      quality = (quality + 1) as QualityTier;
      qualityChanged = true;
    } else {
      const higherDpr = nextHigherDpr(dpr, state.maxDpr);
      if (higherDpr !== null) {
        dpr = higherDpr;
        dprChanged = true;
      }
    }
    overBudgetMs = 0;
    underBudgetMs = 0;
  }

  return {
    state: {
      ...state,
      dpr,
      quality,
      emaMs,
      samples: state.samples + 1,
      overBudgetMs,
      underBudgetMs,
    },
    changed: dprChanged || qualityChanged,
    dprChanged,
    qualityChanged,
  };
}
