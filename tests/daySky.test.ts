import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier) && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { createNightSky } = await import("../src/themes/shared/nightSky.ts");
const { parseColor } = await import("../src/themes/contrast.ts");

/** A 2D context that keeps what was painted: fills, lines, sprites, gradients and pixels. */
function recorder() {
  const log = {
    dust: [] as string[],
    lines: [] as Array<{ from: [number, number]; to: [number, number]; alpha: number }>,
    images: 0,
    sprites: [] as Array<[number, number]>,
    stops: [] as string[],
    pixels: [] as Uint8ClampedArray[],
  };
  let from: [number, number] = [0, 0];
  let to: [number, number] = [0, 0];
  const ctx = {
    globalAlpha: 1,
    fillStyle: "" as unknown,
    fillRect() {
      if (typeof ctx.fillStyle === "string") log.dust.push(ctx.fillStyle);
    },
    beginPath() {},
    moveTo: (x: number, y: number) => void (from = [x, y]),
    lineTo: (x: number, y: number) => void (to = [x, y]),
    stroke: () => void log.lines.push({ from, to, alpha: ctx.globalAlpha }),
    arc() {},
    fill() {},
    quadraticCurveTo() {},
    drawImage(...args: number[]) {
      log.images += 1;
      if (args.length === 9) log.sprites.push([args[5] + args[7] / 2, args[6] + args[8] / 2]);
    },
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: (image: { data: Uint8ClampedArray }) => void log.pixels.push(image.data),
    createLinearGradient: () => ({ addColorStop: (_: number, color: string) => void log.stops.push(color) }),
  };
  return { ctx, log };
}

const built: Array<ReturnType<typeof recorder>> = [];
(globalThis as Record<string, unknown>).OffscreenCanvas = class {
  recording = recorder();
  constructor() {
    built.push(this.recording);
  }
  getContext() {
    return this.recording.ctx;
  }
};

const luma = ([r, g, b]: ArrayLike<number>) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const lumaOf = (color: string) => {
  const { r, g, b } = parseColor(color)!;
  return luma([r, g, b]);
};

function paint(day: boolean, width = 1600, left = 0) {
  built.length = 0;
  const sky = createNightSky({ seed: 37, nebula: [[217, 119, 87], [160, 82, 122]], tint: "#C9653F", day });
  sky.resize(width, 900, 1, left);
  const still = recorder();
  sky.paintStatic(still.ctx as never);
  const meteorAt = Array.from({ length: 200 }, (_, i) => i / 10).find((t) => sky.meteorAt(t));
  const live = recorder();
  sky.paintLive(live.ctx as never, meteorAt ?? 0);
  return { still: still.log, live: live.log, meteorAt, pixels: built.flatMap((b) => b.log.pixels) };
}

describe("day sky", () => {
  it("has the same stars, nebula and meteors as the night one, at the same cost per frame", () => {
    const day = paint(true);
    const night = paint(false);
    assert.ok(day.still.dust.length > 1000, `only ${day.still.dust.length} dust stars`);
    assert.equal(day.still.dust.length, night.still.dust.length);
    assert.equal(day.still.images, night.still.images);
    assert.equal(day.live.images, night.live.images);
    assert.equal(day.pixels.length, 1);
    assert.notEqual(day.meteorAt, undefined);
    assert.equal(day.meteorAt, night.meteorAt);
  });

  it("is drawn in ink: dark stars, meteors and gas instead of light ones", () => {
    const day = paint(true);
    const colors = [...new Set([...day.still.dust, ...day.live.stops])];
    assert.ok(colors.length >= 5);
    for (const color of colors) assert.ok(lumaOf(color) < 0.55, `${color} is too pale for a light background`);
    const [gas] = day.pixels;
    for (let i = 0; i < gas.length; i += 4) {
      if (gas[i + 3] > 20) assert.ok(luma(gas.subarray(i, i + 3)) < 0.55);
    }
  });

  it("keeps the night sky white", () => {
    const night = paint(false);
    assert.ok(night.still.dust.includes("#FFFFFF"));
    assert.equal(night.live.stops[0], "rgba(255, 255, 255, 1)");
  });

  it("stays dimmer behind the sidebar", () => {
    const [open, covered] = [paint(true, 1600, 0), paint(true, 1600, 1600)];
    const total = (lines: typeof open.still.lines) => lines.reduce((sum, line) => sum + line.alpha, 0);
    assert.ok(total(covered.still.lines) < total(open.still.lines));
  });
});

describe("constellations", () => {
  it("faintly join steady stars in light mode, on the static layer only", () => {
    const { still, live } = paint(true);
    assert.ok(still.lines.length >= 9, `only ${still.lines.length} lines`);
    assert.equal(live.lines.length, 0);
    for (const { from, to, alpha } of still.lines) {
      assert.ok(alpha > 0 && alpha <= 0.3, `line alpha ${alpha}`);
      for (const [x, y] of [from, to]) {
        const nearest = Math.min(...still.sprites.map(([sx, sy]) => Math.hypot(sx - x, sy - y)));
        assert.ok(nearest < 8, `a line ends ${nearest.toFixed(1)} px away from any star`);
      }
    }
  });

  it("leave the dark sky without lines", () => {
    const { still, live } = paint(false);
    assert.equal(still.lines.length + live.lines.length, 0);
  });
});
