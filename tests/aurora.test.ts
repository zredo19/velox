import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier) && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) {
        return { url: candidate.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const { getThemeById, THEME_OPTIONS } = await import("../src/themes/registry.ts");
const { createSceneById } = await import("../src/themes/sceneFactories.ts");
const { runScene } = await import("../src/themes/shared/sceneLoop.ts");
const {
  AMBIENT_MIN_INTERVAL_MS,
  createThrottledAmbientSender,
  sameSceneAmbientSignals,
  toSceneAmbientSignals,
} = await import("../src/themes/ambientBridge.ts");
const {
  computeAuroraTargets,
  createAuroraState,
  DARK_AURORA_PALETTE,
  evalAttentionPulse,
  evalAuroraVisuals,
  evalMusicBreath,
  isAuroraSettled,
  LIGHT_AURORA_PALETTE,
  MUSIC_BPM,
  normalizeAlbumColor,
  PALETTE_FADE_SEC,
  paletteEqual,
  parseHexRgb,
  resolveTargetPalette,
  setAuroraTargets,
  stepAuroraState,
} = await import("../src/themes/custom/auroraMath.ts");
import type { AmbientState } from "../src/lib/ambient.ts";
import type { SceneAmbientSignals } from "../src/themes/types.ts";
import type { AnyCanvas } from "../src/themes/shared/canvas.ts";

function signals(patch: Partial<SceneAmbientSignals> = {}): SceneAmbientSignals {
  return {
    working: 0,
    blocked: 0,
    idle: 0,
    musicPlaying: false,
    palette: null,
    ...patch,
  };
}

describe("Aurora theme registration & scenes", () => {
  it("registers Aurora in THEME_OPTIONS and creates 4-layer scenes in dark and light modes", () => {
    const meta = THEME_OPTIONS.find((t) => t.id === "aurora");
    assert.ok(meta, "aurora should be present in THEME_OPTIONS");
    assert.equal(meta.category, "custom");
    assert.equal(meta.label, "Aurora");
    assert.equal(meta.lightLabel, "Aurora Mist");

    for (const mode of ["dark", "light"] as const) {
      const theme = getThemeById("aurora", true, mode);
      assert.equal(theme.hasScene, true);
      assert.equal(theme.mode, mode);

      const scene = createSceneById("aurora", mode);
      assert.ok(scene, `createSceneById("aurora", "${mode}") should return a Scene`);
      assert.equal(scene.layers.length, 4, "Aurora should match SCENE_LAYER_COUNT (4 layers)");
      assert.equal(typeof scene.setAmbient, "function", "Aurora should implement setAmbient");
      assert.equal(scene.layers[0].fps, 0, "Layer 0 should be static (fps: 0)");
      for (const layer of scene.layers.slice(1)) {
        assert.ok(layer.fps > 0 && layer.fps < 60, `moving layer fps should stay < 60 (got ${layer.fps})`);
        assert.equal(typeof layer.isDirty, "function", "moving layers should expose isDirty");
      }
    }
  });
});

describe("ambientBridge throttling & deduplication", () => {
  it("maps AmbientState via agentCounts and compares snapshots by value", () => {
    const state: AmbientState = {
      albumPalette: ["#112233", "#445566"],
      musicPlaying: true,
      agents: { a: "working", b: "working", c: "blocked", d: "idle", e: null },
    };
    const mapped = toSceneAmbientSignals(state);
    assert.deepEqual(mapped, {
      working: 2,
      blocked: 1,
      idle: 2,
      musicPlaying: true,
      palette: ["#112233", "#445566"],
    });
    assert.equal(sameSceneAmbientSignals(mapped, { ...mapped, palette: ["#112233", "#445566"] }), true);
    assert.equal(sameSceneAmbientSignals(mapped, { ...mapped, palette: ["#112233", "#778899"] }), false);
    assert.equal(sameSceneAmbientSignals(mapped, { ...mapped, working: 3 }), false);
    assert.equal(sameSceneAmbientSignals(null, mapped), false);
  });

  it("sends only on real change and caps rate to <= 4 Hz with trailing coalescing", () => {
    let now = 1000;
    let nextTimerId = 1;
    const timers = new Map<number, { at: number; fn: () => void }>();
    const clock = {
      now: () => now,
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextTimerId++;
        timers.set(id, { at: now + ms, fn });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (id: ReturnType<typeof setTimeout>) => {
        timers.delete(id as unknown as number);
      },
    };
    const advanceTo = (target: number) => {
      now = target;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.at <= now) {
          timers.delete(id);
          entry.fn();
        }
      }
    };

    const sent: SceneAmbientSignals[] = [];
    const sender = createThrottledAmbientSender((s) => sent.push(s), AMBIENT_MIN_INTERVAL_MS, clock);

    // 1. Initial push emits immediately.
    sender.push({ albumPalette: null, musicPlaying: false, agents: { a: "idle" } });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].idle, 1);

    // 2. Identical derived counts (different object ref) do not emit even after interval.
    advanceTo(1500);
    sender.push({ albumPalette: null, musicPlaying: false, agents: { b: "idle" } });
    assert.equal(sent.length, 1);

    // 3. Burst of 4 changes within 100 ms: leading emits once, trailing coalesces to latest at +250 ms.
    sender.push({ albumPalette: null, musicPlaying: false, agents: { a: "working" } });
    assert.equal(sent.length, 2);
    assert.equal(sent[1].working, 1);

    now = 1550;
    sender.push({ albumPalette: null, musicPlaying: true, agents: { a: "working", b: "working" } });
    now = 1600;
    sender.push({
      albumPalette: ["#ff5500"],
      musicPlaying: true,
      agents: { a: "working", b: "blocked" },
    });
    assert.equal(sent.length, 2, "burst within 250 ms should not dispatch early");

    advanceTo(1749);
    assert.equal(sent.length, 2);
    advanceTo(1750);
    assert.equal(sent.length, 3);
    assert.deepEqual(sent[2], {
      working: 1,
      blocked: 1,
      idle: 0,
      musicPlaying: true,
      palette: ["#ff5500"],
    });

    // 4. Dispose cancels any pending trailing timer.
    now = 1800;
    sender.push({ albumPalette: null, musicPlaying: false, agents: {} });
    sender.dispose();
    advanceTo(2500);
    assert.equal(sent.length, 3);
  });
});

describe("auroraMath reactive mapping & smooth interpolation", () => {
  it("maps idle to calm, working to bounded rising energy, and blocked to warm attention", () => {
    const idle = computeAuroraTargets(signals({ idle: 3 }));
    assert.equal(idle.energy, 0);
    assert.equal(idle.attention, 0);
    assert.equal(idle.music, 0);

    const w1 = computeAuroraTargets(signals({ working: 1 })).energy;
    const w2 = computeAuroraTargets(signals({ working: 2 })).energy;
    const w4 = computeAuroraTargets(signals({ working: 4 })).energy;
    const w5 = computeAuroraTargets(signals({ working: 5 })).energy;
    const w25 = computeAuroraTargets(signals({ working: 25 })).energy;
    assert.ok(w1 > 0.3 && w1 < w2 && w2 < w4 && w4 < w5);
    assert.equal(w5, 1);
    assert.equal(w25, 1, "working energy must cap cleanly at 1.0");

    const b1 = computeAuroraTargets(signals({ blocked: 1 })).attention;
    const b2 = computeAuroraTargets(signals({ blocked: 2 })).attention;
    const b10 = computeAuroraTargets(signals({ blocked: 10 })).attention;
    assert.ok(b1 >= 0.7 && b1 < b2 && b2 <= b10 && b10 <= 1);
  });

  it("smoothly interpolates scalar targets without jumping and settles cleanly", () => {
    const state = createAuroraState("dark");
    setAuroraTargets(state, signals({ working: 3, blocked: 1, musicPlaying: true }), "dark");
    assert.equal(isAuroraSettled(state), false);

    // Small step: must move smoothly, never jump immediately to target.
    stepAuroraState(state, 0.05, true);
    assert.ok(state.energy > 0 && state.energy < state.energyTarget * 0.25);
    assert.ok(state.attention > 0 && state.attention < state.attentionTarget * 0.25);
    assert.ok(state.music > 0 && state.music < state.musicTarget * 0.25);

    const prevPhase = state.flowPhase;
    // Dropping working back to 0 must keep flowPhase moving strictly forward (zero phase whip).
    setAuroraTargets(state, signals({ working: 0, blocked: 0, musicPlaying: false }), "dark");
    stepAuroraState(state, 0.05, true);
    assert.ok(state.flowPhase > prevPhase, "flowPhase must advance monotonically");

    // Advance enough slow ticks to settle completely.
    for (let i = 0; i < 30; i++) stepAuroraState(state, 0.5, false);
    assert.equal(isAuroraSettled(state), true);
    assert.equal(state.energy, 0);
    assert.equal(state.attention, 0);
    assert.equal(state.music, 0);
  });

  it("simulates musical breathing in the 90-110 BPM range and warm attention pulse", () => {
    assert.ok(MUSIC_BPM >= 90 && MUSIC_BPM <= 110, `MUSIC_BPM (${MUSIC_BPM}) should be 90..110`);

    const state = createAuroraState("dark");
    assert.equal(evalMusicBreath(state), 0);
    assert.equal(evalAttentionPulse(state), 0);

    setAuroraTargets(state, signals({ musicPlaying: true, blocked: 1 }), "dark");
    for (let i = 0; i < 60; i++) stepAuroraState(state, 0.1, true);

    const musicSamples: number[] = [];
    const attentionSamples: number[] = [];
    for (let i = 0; i < 40; i++) {
      stepAuroraState(state, 0.05, true);
      musicSamples.push(evalMusicBreath(state));
      attentionSamples.push(evalAttentionPulse(state));
    }
    assert.ok(Math.max(...musicSamples) - Math.min(...musicSamples) > 0.35, "music breath should oscillate");
    assert.ok(Math.min(...attentionSamples) > 0.2, "blocked pulse should stay gently visible");
    assert.ok(Math.max(...attentionSamples) > 0.7, "blocked pulse should swell visibly");

    const visuals = evalAuroraVisuals(state);
    assert.ok(visuals.coreScale > 1.0);
    assert.ok(visuals.curtainAlphaScale > 0.72);
  });

  it("cross-fades album palette over ~1.5 s and falls back cleanly to theme colours", () => {
    const state = createAuroraState("dark");
    assert.equal(paletteEqual(state.currentPalette, DARK_AURORA_PALETTE), true);
    assert.equal(paletteEqual(resolveTargetPalette(null, "light"), LIGHT_AURORA_PALETTE), true);
    assert.equal(paletteEqual(resolveTargetPalette(["not-a-color"], "dark"), DARK_AURORA_PALETTE), true);

    // Dark-mode normalization lifts pitch-black album colours; light mode deepens near-white ones.
    const lifted = normalizeAlbumColor(parseHexRgb("#06060c")!, "dark");
    assert.ok(
      Math.max(lifted.r, lifted.g, lifted.b) > 130 && lifted.b > lifted.r,
      "pitch-dark blue album art should be lifted while keeping its hue",
    );
    const deepened = normalizeAlbumColor(parseHexRgb("#f8fbff")!, "light");
    const avgDeepened = (deepened.r + deepened.g + deepened.b) / 3;
    assert.ok(
      avgDeepened < 175,
      `near-white album art should be deepened for light mode (got avg ${avgDeepened.toFixed(1)})`,
    );

    // 1-colour album palette derives a harmonious 3-colour triad.
    const fromSingle = resolveTargetPalette(["#ff3366"], "dark");
    assert.equal(fromSingle.length, 3);
    assert.notDeepEqual(fromSingle[0], fromSingle[1]);

    // Trigger cross-fade to warm coral/gold album palette.
    const album = ["#e94560", "#f59e0b", "#8b5cf6"];
    const expectedTarget = resolveTargetPalette(album, "dark");
    setAuroraTargets(state, signals({ palette: album }), "dark");
    assert.equal(state.paletteProgress, 0);

    // Advance halfway (0.75 s = PALETTE_FADE_SEC / 2).
    for (let i = 0; i < 15; i++) stepAuroraState(state, 0.05, true);
    assert.ok(Math.abs(state.paletteProgress - 0.5) < 0.02);
    assert.equal(paletteEqual(state.currentPalette, DARK_AURORA_PALETTE), false);
    assert.equal(paletteEqual(state.currentPalette, expectedTarget), false);

    // Changing palette mid-fade starts from the current blended RGB (zero jump).
    const midSnapshot = state.currentPalette.map((c) => ({ ...c }));
    setAuroraTargets(state, signals({ palette: ["#10b981", "#06b6d4", "#6366f1"] }), "dark");
    assert.equal(state.paletteProgress, 0);
    assert.deepEqual(state.fromPalette, midSnapshot);

    // Re-target back to `album` and complete the full 1.5 s fade.
    setAuroraTargets(state, signals({ palette: album }), "dark");
    for (let i = 0; i < Math.ceil(PALETTE_FADE_SEC / 0.05); i++) stepAuroraState(state, 0.05, true);
    assert.equal(state.paletteProgress, 1);
    assert.equal(paletteEqual(state.currentPalette, expectedTarget), true);

    // Clearing album palette cross-fades back to default theme colours.
    setAuroraTargets(state, signals({ palette: null }), "dark");
    assert.equal(state.paletteProgress, 0);
    for (let i = 0; i < Math.ceil(PALETTE_FADE_SEC / 0.05); i++) stepAuroraState(state, 0.05, true);
    assert.equal(paletteEqual(state.currentPalette, DARK_AURORA_PALETTE), true);
  });
});

describe("Aurora SceneMode & isDirty behaviour", () => {
  function fakeCanvas() {
    let draws = 0;
    const grad = { addColorStop() {} };
    const ctx = {
      globalCompositeOperation: "source-over",
      globalAlpha: 1,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      imageSmoothingEnabled: true,
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fill() {
        draws += 1;
      },
      stroke() {
        draws += 1;
      },
      fillRect() {
        draws += 1;
      },
      drawImage() {
        draws += 1;
      },
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
    };
    return {
      canvas: { width: 0, height: 0, getContext: () => ctx } as unknown as AnyCanvas,
      getDraws: () => draws,
      resetDraws: () => {
        draws = 0;
      },
    };
  }

  it("skips repaints via isDirty once settled in slow mode and wakes when ambient signals change", () => {
    const scene = createSceneById("aurora", "dark")!;
    const fakes = [fakeCanvas(), fakeCanvas(), fakeCanvas(), fakeCanvas()];
    const loop = runScene(
      scene,
      fakes.map((f) => f.canvas),
      () => {},
    );
    loop.resize(1280, 720, 1, 240);

    // Initial forced paint in resize already rendered the settled idle state.
    assert.equal(scene.layers[1].isDirty?.(100, false), false);
    assert.equal(scene.layers[2].isDirty?.(100, false), false);
    assert.equal(scene.layers[3].isDirty?.(100, false), false);

    // Ambient signal change marks moving layers dirty even in slow mode.
    loop.setAmbient(signals({ working: 2, blocked: 1, palette: ["#ec4899", "#38bdf8"] }));
    assert.equal(scene.layers[1].isDirty?.(100.5, false), true);
    assert.equal(scene.layers[2].isDirty?.(100.5, false), true);
    assert.equal(scene.layers[3].isDirty?.(100.5, false), true);

    // Step slow ticks until transition finishes; layers draw and then go clean again.
    let t = 100.5;
    for (let step = 0; step < 12; step++) {
      for (let i = 1; i < scene.layers.length; i++) {
        const layer = scene.layers[i];
        if (layer.isDirty?.(t, false)) {
          layer.draw(fakes[i].canvas.getContext("2d") as never, t, false);
        }
      }
      t += 0.5;
    }

    assert.equal(scene.layers[1].isDirty?.(t, false), false, "veil should stop repainting once settled in slow mode");
    assert.equal(scene.layers[2].isDirty?.(t, false), false, "core should stop repainting once settled in slow mode");
    assert.equal(scene.layers[3].isDirty?.(t, false), false, "motes should stop repainting once settled in slow mode");

    // In paused mode, nothing executes.
    fakes.forEach((f) => f.resetDraws());
    loop.setMode("paused");
    loop.setAmbient(signals({ working: 0, blocked: 0 }));
    assert.equal(
      fakes.reduce((sum, f) => sum + f.getDraws(), 0),
      0,
      "paused mode should never draw",
    );

    loop.dispose();
  });
});
