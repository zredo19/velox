import assert from "node:assert/strict";
import test from "node:test";
import { HERO_SCENE_IDS } from "../src/hud/hero/types.ts";
import {
  createQualityState,
  DEFAULT_ADAPTIVE_CONFIG,
  getTransitionDurationMs,
  pickNextScene,
  pickRotationIntervalMs,
  pickTransition,
  ROTATION_MAX_MS,
  ROTATION_MIN_MS,
  stepQualityState,
} from "../src/hud/hero/engine/schedule.ts";

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

test("pickRotationIntervalMs stays within 9s to 12s (round 2 pace)", () => {
  assert.equal(ROTATION_MIN_MS, 9_000);
  assert.equal(ROTATION_MAX_MS, 12_000);
  assert.equal(pickRotationIntervalMs(() => 0), 9_000);
  const nearMax = pickRotationIntervalMs(() => 0.999999);
  assert.ok(nearMax >= 11_999 && nearMax <= 12_000);
  assert.equal(pickRotationIntervalMs(() => 0.5), 10_500);

  const rng = seededRng(42);
  for (let i = 0; i < 200; i++) {
    const ms = pickRotationIntervalMs(rng);
    assert.ok(ms >= 9_000 && ms <= 12_000, `interval out of bounds: ${ms}`);
  }
});

test("pickNextScene never repeats the current scene when alternatives exist", () => {
  const rng = seededRng(1337);
  let current = HERO_SCENE_IDS[0];
  for (let i = 0; i < 200; i++) {
    const next = pickNextScene(current, HERO_SCENE_IDS, rng);
    assert.notEqual(next, current);
    assert.ok(HERO_SCENE_IDS.includes(next));
    current = next;
  }

  // With only one scene available, it falls back to that scene.
  assert.equal(pickNextScene("loom", ["loom"], () => 0.5), "loom");
  // When no current scene is set, any scene is valid.
  assert.equal(pickNextScene(null, HERO_SCENE_IDS, () => 0), HERO_SCENE_IDS[0]);
});

test("pickTransition avoids back-to-back repeats and favors iris around half the time", () => {
  const rng = seededRng(2026);
  let last: ReturnType<typeof pickTransition> | null = null;
  let irisCount = 0;
  const total = 1000;

  for (let i = 0; i < total; i++) {
    const kind = pickTransition(last, rng);
    if (last !== null) {
      assert.notEqual(kind, last, `repeated transition ${kind} at step ${i}`);
    }
    if (kind === "iris") irisCount++;
    last = kind;
  }

  const irisRatio = irisCount / total;
  assert.ok(irisRatio >= 0.42 && irisRatio <= 0.54, `iris ratio ${irisRatio} expected around ~0.5`);

  // Verify round 2 snappy transition durations (all <= 600 ms).
  assert.ok(getTransitionDurationMs("iris") <= 600);
  assert.ok(getTransitionDurationMs("glitch") <= 600);
  assert.ok(getTransitionDurationMs("zoom") <= 600);
  assert.equal(getTransitionDurationMs("iris"), 600);
  assert.equal(getTransitionDurationMs("glitch"), 280);
  assert.equal(getTransitionDurationMs("zoom"), 460);
});

test("stepQualityState steps down DPR from 2.0 first, then quality tier, after 2s over 1.25x budget", () => {
  const cfg = DEFAULT_ADAPTIVE_CONFIG;
  let state = createQualityState(2.0, 3);
  const slowFrameMs = cfg.budgetMs * 1.4; // > 1.25x 60fps budget

  const stepDown = (expectedDpr: number, expectedQuality: number) => {
    let changed = false;
    // Simulate up to 3.5 seconds of slow frames (accounts for EMA warm-up + 2s hold).
    for (let elapsed = 0; elapsed < 3500; elapsed += slowFrameMs) {
      const res = stepQualityState(state, slowFrameMs, slowFrameMs, cfg);
      state = res.state;
      if (res.changed) {
        changed = true;
        break;
      }
    }
    assert.equal(changed, true, `expected step down to dpr=${expectedDpr}, quality=${expectedQuality}`);
    assert.equal(state.dpr, expectedDpr);
    assert.equal(state.quality, expectedQuality);
  };

  stepDown(1.75, 3);
  stepDown(1.5, 3);
  stepDown(1.25, 3);
  stepDown(1.0, 3);
  stepDown(0.75, 3);
  stepDown(0.75, 2);
  stepDown(0.75, 1);
  stepDown(0.75, 0);

  // At floor (0.75, tier 0), further slow frames do not change state.
  let extraChange = false;
  for (let elapsed = 0; elapsed < 3000; elapsed += slowFrameMs) {
    const res = stepQualityState(state, slowFrameMs, slowFrameMs, cfg);
    state = res.state;
    if (res.changed) extraChange = true;
  }
  assert.equal(extraChange, false);
  assert.equal(state.dpr, 0.75);
  assert.equal(state.quality, 0);
});

test("stepQualityState steps up quality tier first, then DPR up to maxDpr, after 5s under 0.6x budget", () => {
  const cfg = DEFAULT_ADAPTIVE_CONFIG;
  // Cap device DPR at 1.25 to prove clamping never exceeds maxDpr.
  let state = createQualityState(1.25, 0);
  state = { ...state, dpr: 0.75, quality: 0 };
  const fastFrameMs = cfg.budgetMs * 0.4; // < 0.6x 60fps budget

  const stepUp = (expectedDpr: number, expectedQuality: number) => {
    let changed = false;
    for (let elapsed = 0; elapsed < 6500; elapsed += fastFrameMs) {
      const res = stepQualityState(state, fastFrameMs, fastFrameMs, cfg);
      state = res.state;
      if (res.changed) {
        changed = true;
        break;
      }
    }
    assert.equal(changed, true, `expected step up to dpr=${expectedDpr}, quality=${expectedQuality}`);
    assert.equal(state.dpr, expectedDpr);
    assert.equal(state.quality, expectedQuality);
  };

  stepUp(0.75, 1);
  stepUp(0.75, 2);
  stepUp(0.75, 3);
  stepUp(1.0, 3);
  stepUp(1.25, 3);

  // Should never exceed maxDpr (1.25).
  let extraChange = false;
  for (let elapsed = 0; elapsed < 6500; elapsed += fastFrameMs) {
    const res = stepQualityState(state, fastFrameMs, fastFrameMs, cfg);
    state = res.state;
    if (res.changed) extraChange = true;
  }
  assert.equal(extraChange, false);
  assert.equal(state.dpr, 1.25);
  assert.equal(state.quality, 3);
});

test("stepQualityState resets hold timers when frame time returns inside normal band", () => {
  const cfg = DEFAULT_ADAPTIVE_CONFIG;
  let state = createQualityState(1.5, 3);
  const slowMs = cfg.budgetMs * 1.5;
  const normalMs = cfg.budgetMs * 0.9;

  // Spend 1.5s slow (below 2s hold threshold).
  for (let elapsed = 0; elapsed < 1500; elapsed += slowMs) {
    state = stepQualityState(state, slowMs, slowMs, cfg).state;
  }
  assert.equal(state.dpr, 1.5);
  // Cool off with normal frames.
  for (let elapsed = 0; elapsed < 500; elapsed += normalMs) {
    state = stepQualityState(state, normalMs, normalMs, cfg).state;
  }
  assert.equal(state.overBudgetMs, 0);
  assert.equal(state.underBudgetMs, 0);
  assert.equal(state.dpr, 1.5);
});
