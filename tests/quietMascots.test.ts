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

interface RecordedDraw {
  sprite: any;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  alpha: number;
}

interface RecordedFill {
  fillRule?: CanvasFillRule;
  alpha: number;
  gradient: boolean;
}

const spriteCanvases: Array<{ width: number; height: number; fills: RecordedFill[] }> = [];

function makeRecordingCtx(draws?: RecordedDraw[], fills?: RecordedFill[]): any {
  const state = {
    globalAlpha: 1,
    fillStyle: "" as any,
    imageSmoothingEnabled: true,
    tx: 0,
    ty: 0,
    rot: 0,
    sx: 1,
    sy: 1,
  };
  const stack: Array<typeof state> = [];
  const ctx: any = new Proxy(
    {
      get globalAlpha() {
        return state.globalAlpha;
      },
      set globalAlpha(v: number) {
        state.globalAlpha = v;
      },
      get fillStyle() {
        return state.fillStyle;
      },
      set fillStyle(v: any) {
        state.fillStyle = v;
      },
      get imageSmoothingEnabled() {
        return state.imageSmoothingEnabled;
      },
      set imageSmoothingEnabled(v: boolean) {
        state.imageSmoothingEnabled = v;
      },
      save() {
        stack.push({ ...state });
      },
      restore() {
        const prev = stack.pop();
        if (prev) Object.assign(state, prev);
      },
      translate(x: number, y: number) {
        state.tx += x;
        state.ty += y;
      },
      rotate(angle: number) {
        state.rot += angle;
      },
      scale(sx: number, sy: number) {
        state.sx *= sx;
        state.sy *= sy;
      },
      createLinearGradient() {
        return { __gradient: true, addColorStop() {} };
      },
      createRadialGradient() {
        return { __gradient: true, addColorStop() {} };
      },
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      fill(_path: any, fillRule?: CanvasFillRule) {
        fills?.push({
          fillRule,
          alpha: state.globalAlpha,
          gradient: Boolean(state.fillStyle && state.fillStyle.__gradient),
        });
      },
      drawImage(sprite: any, dx: number, dy: number, dw: number, dh: number) {
        draws?.push({ sprite, dx, dy, dw, dh, alpha: state.globalAlpha });
      },
    },
    { get: (target, key) => (key in target ? target[key] : () => {}) },
  );
  return ctx;
}

class FakePath2D {
  d: string;
  constructor(d: string) {
    this.d = d;
  }
}

(globalThis as any).Path2D = FakePath2D;
(globalThis as any).OffscreenCanvas = class FakeOffscreenCanvas {
  width: number;
  height: number;
  fills: RecordedFill[] = [];
  constructor(w: number, h: number) {
    this.width = w;
    this.height = h;
    spriteCanvases.push(this);
  }
  getContext() {
    return makeRecordingCtx(undefined, this.fills);
  }
};

const { SCENES } = await import("../src/themes/sceneFactories.ts");
const { makeLogoMascot } = await import("../src/themes/shared/scene.ts");
const { CLAUDE_PATH } = await import("../src/themes/claude/logo.ts");
const { VELOX_FOX_PATH, VELOX_FOX_VIEWBOX } = await import("../src/themes/shared/veloxLogo.ts");

describe("quiet logo mascots", () => {
  it("keeps mascot sprites quiet, cached, high-DPI crisp, and smoothly animated across all scenes", () => {
    const spriteSceneIds = Object.keys(SCENES).filter((id) => id !== "aurora");
    assert.equal(spriteSceneIds.length, 12);

    for (const id of spriteSceneIds) {
      for (const mode of ["dark", "light"] as const) {
        spriteCanvases.length = 0;
        const scene = SCENES[id](mode);
        scene.resize(1440, 900, 1.5, 240);

        const mascotLayer = scene.layers[3];
        assert.ok(mascotLayer.fps >= 120, `${id}/${mode} mascot layer should run on high-refresh loop`);
        const box = mascotLayer.box();
        assert.ok(box.width > 80 && box.height > 60, `${id}/${mode} mascot box should leave room for drift and tilt`);

        const draws: RecordedDraw[] = [];
        const ctx = makeRecordingCtx(draws);
        mascotLayer.draw(ctx, 1.0, true);
        mascotLayer.draw(ctx, 2.5, true);
        mascotLayer.draw(ctx, 4.0, true);

        assert.equal(draws.length, 3, `${id}/${mode} should draw one cached sprite per frame`);
        const sprite = draws[0].sprite;
        // Cached sprite is rasterised at >= 2x so curves stay crisp at 150% scale.
        assert.ok(sprite.width >= Math.ceil(draws[0].dw * 2) - 2, `${id}/${mode} sprite should be >= 2x raster`);
        // Rasterised exactly once despite three draw calls at different times.
        assert.ok(sprite.fills.length >= 1, `${id}/${mode} should rasterise vector path(s) into sprite`);
        const fillsAfterFirstDraw = sprite.fills.length;
        mascotLayer.draw(ctx, 5.5, true);
        assert.equal(sprite.fills.length, fillsAfterFirstDraw, `${id}/${mode} must not re-fill paths per frame`);

        // Quiet low-contrast opacity in both dark and light modes.
        const maxAlpha = mode === "light" ? 0.25 : 0.31;
        for (const d of draws) {
          assert.ok(d.alpha > 0.1 && d.alpha <= maxAlpha, `${id}/${mode} alpha ${d.alpha} should stay quiet (<= ${maxAlpha})`);
        }
      }
    }
  });

  it("supports flat evenodd paths and two-colour vertical gradients in makeLogoMascot", () => {
    const claude = makeLogoMascot({
      viewBox: [0, 0, 24, 24],
      layers: [{ d: CLAUDE_PATH, fill: "#D97757", fillRule: "evenodd" }],
      size: 40,
    });
    const claudeFills: RecordedFill[] = [];
    claude.render(makeRecordingCtx(undefined, claudeFills), claude.width, claude.height);
    assert.equal(claudeFills.length, 1);
    assert.equal(claudeFills[0].fillRule, "evenodd");
    assert.equal(claudeFills[0].gradient, false);

    const fox = makeLogoMascot({
      viewBox: VELOX_FOX_VIEWBOX,
      layers: [{ d: VELOX_FOX_PATH, fill: "#7AA2F7", fillEnd: "#BB9AF7", fillRule: "evenodd" }],
      size: 42,
    });
    const foxFills: RecordedFill[] = [];
    fox.render(makeRecordingCtx(undefined, foxFills), fox.width, fox.height);
    assert.equal(foxFills.length, 1);
    assert.equal(foxFills[0].fillRule, "evenodd");
    assert.equal(foxFills[0].gradient, true);
  });
});
