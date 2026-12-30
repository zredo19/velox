import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DECOR_FPS, decorBeat, decorPhase, onDecorBeat, sceneBeat } from "../src/lib/decorClock.ts";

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

test("the wallpaper changes on every second beat, never between two", () => {
  let changes = 0;
  for (let i = 1; i < 1440; i++) {
    const now = (i * 1000) / 144;
    const before = ((i - 1) * 1000) / 144;
    if (sceneBeat(now) === sceneBeat(before)) continue;
    changes += 1;
    assert.notEqual(decorBeat(now), decorBeat(before));
  }
  assert.ok(changes <= (DECOR_FPS / 2) * 10 + 1, `${changes} changes in 10 s`);
});

test("endless pulses and music bars move in steps, not on every frame of the display", () => {
  const css = readFileSync("src/index.css", "utf8");
  assert.match(css, /--animate-pulse:\s*pulse 2s steps\(\d+, end\) infinite;/);
  assert.match(css, /animation:\s*velox-eq \d+ms steps\(\d+, end\) infinite alternate;/);
  for (const file of readdirSync("src/components", { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    assert.doesNotMatch(readFileSync(`src/components/${file}`, "utf8"), /velox-eq [\d.]+m?s/, file);
  }
});
