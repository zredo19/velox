import test from "node:test";
import assert from "node:assert/strict";
import { DECOR_FPS, decorBeat, decorPhase, onDecorBeat } from "../src/lib/decorClock.ts";

test("decorations change on one shared beat, at most DECOR_FPS times a second", () => {
  const beats = new Set<number>();
  for (let i = 0; i < 1440; i++) beats.add(decorBeat((i * 1000) / 144));
  // Ten seconds of a 144 Hz display.
  assert.ok(beats.size <= DECOR_FPS * 10 + 1, `${beats.size} beats`);
  assert.ok(beats.size >= DECOR_FPS * 10 - 1, `${beats.size} beats`);
});

test("a stepped loop keeps its length within one beat and never skips the beat", () => {
  for (const duration of [900, 1600, 2200, 12000]) {
    const timing = onDecorBeat(duration);
    const steps = Number(/steps\((\d+)/.exec(timing.easing)?.[1]);
    assert.ok(Math.abs(timing.duration - duration) <= 1000 / DECOR_FPS);
    assert.ok(Math.abs(timing.duration / steps - 1000 / DECOR_FPS) < 1e-6);
  }
});

test("the phase of a loop depends only on the clock, so icons stay in step", () => {
  const { duration } = onDecorBeat(2200);
  const phase = decorPhase(5000, duration);
  assert.ok(phase >= 0 && phase < duration);
  assert.ok(Math.abs(decorPhase(5000 + duration, duration) - phase) < 0.01);
});
