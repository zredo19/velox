import { beforeEach, describe, it } from "node:test";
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

interface Draw {
  x: number;
  y: number;
  width: number;
  alpha: number;
}

const made = { canvases: 0, gradients: 0, stops: [] as string[] };

function fakeContext(draws: Draw[] = []): any {
  const ctx: any = new Proxy(
    {
      globalAlpha: 1,
      drawImage(...args: any[]) {
        const [x, y, width] = args.length === 9 ? args.slice(5) : args.slice(1);
        draws.push({ x, y, width, alpha: ctx.globalAlpha });
      },
      createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      createRadialGradient() {
        made.gradients++;
        return { addColorStop: (_: number, color: string) => made.stops.push(color) };
      },
    } as any,
    { get: (target, key) => (key in target ? target[key] : () => {}) },
  );
  return ctx;
}

(globalThis as any).OffscreenCanvas = class {
  constructor() {
    made.canvases++;
  }
  getContext() {
    return fakeContext();
  }
};

const { createSkyDrift } = await import("../src/themes/shared/skyDrift.ts");
const { createSpriteScene, makeLogoMascot } = await import("../src/themes/shared/scene.ts");

const WIDTH = 1600;
const HEIGHT = 900;
const LEFT = 320;
const style = { seed: 7, colors: ["#3B82F6", "#F59E0B"], glow: "#8B5CF6", day: false };

function setup(overrides: Partial<typeof style> = {}) {
  const drift = createSkyDrift({ ...style, ...overrides });
  drift.resize(WIDTH, HEIGHT, 1, LEFT);
  const frame = (t: number) => {
    const draws: Draw[] = [];
    drift.paint(fakeContext(draws), t);
    return draws;
  };
  return { drift, frame };
}

/** The galaxy glow is the one wide sprite; everything else is a mote. */
const motes = (draws: Draw[]) => draws.filter((d) => d.width < 40);
const luminance = (rgba: string) => {
  const [r, g, b] = rgba.match(/\d+/g)!.map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

beforeEach(() => {
  made.canvases = 0;
  made.gradients = 0;
  made.stops = [];
});

describe("sky drift", () => {
  it("floats a sparse layer of motes that move slowly", () => {
    const { frame } = setup();
    const a = motes(frame(10));
    const b = motes(frame(11));
    assert.ok(a.length >= 20 && a.length <= 70, `sparse layer, got ${a.length}`);
    const steps = a.map((d, i) => Math.hypot(b[i].x - d.x, b[i].y - d.y)).filter((s) => s < 100);
    assert.ok(steps.every((s) => s >= 3 && s <= 25), `3..25 px per second, got ${Math.max(...steps)}`);
    assert.ok(new Set(steps.map((s) => Math.round(s))).size >= 3, "several speeds give parallax");
  });

  it("wraps around so the sky never empties", () => {
    const { frame } = setup();
    for (const t of [0, 500, 3600, 86400]) {
      for (const d of motes(frame(t))) {
        assert.ok(d.x > -40 && d.x < WIDTH + 40 && d.y > -40 && d.y < HEIGHT + 40, `out at t=${t}: ${d.x},${d.y}`);
      }
    }
  });

  it("stays dim over the sidebar and the left text area, and low alpha everywhere", () => {
    const { frame } = setup();
    const all: Draw[] = [];
    for (let t = 0; t < 600; t += 7) all.push(...motes(frame(t)));
    const peak = (from: number, to: number) => Math.max(...all.filter((d) => d.x >= from && d.x < to).map((d) => d.alpha));
    const open = peak(LEFT + (WIDTH - LEFT) * 0.8, WIDTH);
    assert.ok(open <= 0.65, `low alpha, got ${open}`);
    assert.ok(peak(0, LEFT - 20) <= open * 0.45, "sidebar is dimmest");
    assert.ok(peak(LEFT, LEFT + (WIDTH - LEFT) * 0.3) <= open * 0.7, "text area is dimmer");
  });

  it("sweeps a faint glow along the galaxy band", () => {
    const { frame } = setup();
    const glow = (t: number) => frame(t).find((d) => d.width >= 40)!;
    const seen = Array.from({ length: 40 }, (_, i) => glow(i)).filter(Boolean);
    assert.ok(seen.length >= 30);
    assert.ok(seen.every((d) => d.alpha <= 0.2), "faint");
  });

  it("uses darker ink in light mode", () => {
    setup();
    const dark = made.stops.map(luminance);
    made.stops = [];
    setup({ day: true });
    const light = made.stops.map(luminance);
    assert.equal(light.length, dark.length);
    light.forEach((l, i) => assert.ok(l < dark[i] * 0.75, `light ${l} vs dark ${dark[i]}`));
  });

  it("allocates no canvas or gradient per frame", () => {
    const { frame } = setup();
    const before = { canvases: made.canvases, gradients: made.gradients };
    for (let t = 0; t < 30; t += 0.05) frame(t);
    assert.deepEqual({ canvases: made.canvases, gradients: made.gradients }, before);
  });
});

describe("shared scene", () => {
  it("runs the drifting sky in light mode too, without the dotted clouds", () => {
    const scene = createSpriteScene({
      seed: 3,
      haloColor: "rgba(0, 0, 0, 0.1)",
      glow: "rgba(0, 0, 0, 0.1)",
      daylight: true,
      ambientColors: ["#3B82F6"],
      ambientGlyphs: ["*"],
      sparkColors: ["#10B981"],
      emblemAlpha: 1,
      createEmblem: () => ({ prepare() {}, update() {}, draw() {} }),
      mascot: makeLogoMascot({ viewBox: [0, 0, 24, 24], layers: [{ d: "M0 0h24v24H0z", fill: "#3B82F6" }] }),
    });
    scene.resize(WIDTH, HEIGHT, 1, LEFT);
    // Halo, glyph atlas, mascot, mote atlas, glow, nebula and star atlas: no cloud sprites.
    assert.ok(made.canvases <= 8, `unexpected sprites: ${made.canvases}`);
    const draws: Draw[] = [];
    scene.layers[1].draw(fakeContext(draws), 12, true);
    assert.ok(motes(draws).length >= 30, `drift missing: ${draws.length} draws`);
  });
});
