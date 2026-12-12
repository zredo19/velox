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

const { getAgentTheme, getThemeById, THEME_OPTIONS } = await import("../src/themes/registry.ts");
const { runScene } = await import("../src/themes/shared/sceneLoop.ts");
const { isVeloxGlobalShortcut } = await import("../src/lib/shortcuts.ts");
import type { AgentThemeId, Scene } from "../src/themes/types.ts";
import type { AnyCanvas } from "../src/themes/shared/canvas.ts";

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(clean.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const ALL_THEME_IDS: AgentThemeId[] = [
  "default",
  "claude",
  "agy",
  "codex",
  "opencode",
  "aurora",
  "tokyo-night",
  "catppuccin",
  "synthwave",
  "nord",
  "dracula",
  "gruvbox",
  "matrix",
];

describe("theme registry (dark + light modes)", () => {
  it("provides stable cached references for every theme in both dark and light modes", () => {
    for (const id of ALL_THEME_IDS) {
      for (const mode of ["dark", "light"] as const) {
        const a1 = getThemeById(id, true, mode);
        const a2 = getThemeById(id, true, mode);
        const s1 = getThemeById(id, false, mode);
        const s2 = getThemeById(id, false, mode);

        assert.equal(a1, a2, `${id}/${mode} animated ref should be stable`);
        assert.equal(s1, s2, `${id}/${mode} static ref should be stable`);
        assert.equal(a1.id, id);
        assert.equal(a1.mode, mode);
        assert.equal(s1.mode, mode);
        assert.equal(s1.hasScene, false);

        if (id !== "default") {
          assert.equal(a1.hasScene, true, `${id}/${mode} animated should define hasScene`);
          assert.match(
            a1.xterm.background ?? "",
            /^rgba\(\d+, \d+, \d+, 0\)$/,
            `${id}/${mode} animated xterm background must be transparent`,
          );
        } else {
          assert.equal(a1.hasScene, false, `${id}/${mode} animated should not define hasScene`);
        }
      }
    }
  });

  it("gives every light theme a calm glare-free pastel canvas and dark high-contrast foreground", () => {
    for (const id of ALL_THEME_IDS) {
      const light = getThemeById(id, false, "light");
      const bgLum = relativeLuminance(light.background);
      const fgLum = relativeLuminance(light.xterm.foreground ?? "#000000");
      const contrast = (bgLum + 0.05) / (fgLum + 0.05);

      assert.ok(
        bgLum >= 0.73 && bgLum <= 0.85,
        `${id} light background ${light.background} should be calm deeper paper (0.73..0.85 lum, got ${bgLum.toFixed(3)})`,
      );
      assert.ok(
        contrast >= 9.5,
        `${id} light foreground contrast should be >= 9.5:1 (got ${contrast.toFixed(2)}:1)`,
      );

      // Every ANSI foreground colour on the light canvas should meet WCAG AA (>= 4.5:1).
      const ansiKeys = [
        "black",
        "red",
        "green",
        "yellow",
        "blue",
        "magenta",
        "cyan",
        "white",
        "brightBlack",
        "brightRed",
        "brightGreen",
        "brightYellow",
        "brightBlue",
        "brightMagenta",
        "brightCyan",
        "brightWhite",
      ] as const;
      for (const key of ansiKeys) {
        const hex = light.xterm[key];
        assert.ok(hex, `${id} light xterm.${key} should be defined`);
        const ratio = (bgLum + 0.05) / (relativeLuminance(hex) + 0.05);
        assert.ok(
          ratio >= 4.5,
          `${id} light xterm.${key} (${hex}) contrast on ${light.background} should be >= 4.5:1 (got ${ratio.toFixed(2)}:1)`,
        );
      }
    }
  });

  it("includes light swatches for every THEME_OPTIONS entry and resolves auto per agent", () => {
    for (const meta of THEME_OPTIONS) {
      assert.equal(meta.swatches.length, 4);
      assert.equal(meta.lightSwatches.length, 4);
      assert.ok(relativeLuminance(meta.lightSwatches[0]) >= 0.73);
    }

    assert.equal(getAgentTheme("claude", true, "auto", "light").id, "claude");
    assert.equal(getAgentTheme("claude", true, "auto", "light").mode, "light");
    assert.equal(getAgentTheme("agy", true, "dracula", "light").id, "dracula");
    assert.equal(getAgentTheme("agy", true, "dracula", "light").mode, "light");
  });

  it("treats Ctrl+Shift+L as a Velox global shortcut without stealing plain Ctrl+L", () => {
    assert.equal(
      isVeloxGlobalShortcut({
        ctrlKey: true,
        shiftKey: true,
        altKey: false,
        key: "L",
      } as KeyboardEvent),
      true,
    );
    assert.equal(
      isVeloxGlobalShortcut({
        ctrlKey: true,
        shiftKey: false,
        altKey: false,
        key: "l",
      } as KeyboardEvent),
      false,
    );
  });

  it("has a translated description for every theme (and light variant)", async () => {
    const { en } = await import("../src/i18n/en.ts");
    const keys = new Set(Object.keys(en));
    for (const meta of THEME_OPTIONS) {
      assert.ok(keys.has(`themes.desc.${meta.id}`), `missing themes.desc.${meta.id}`);
      if (meta.lightDescription) {
        assert.ok(keys.has(`themes.descLight.${meta.id}`), `missing themes.descLight.${meta.id}`);
      }
    }
  });

  it("keeps Ctrl+Shift+F (flow music) and Ctrl+[Shift+]Tab out of the terminal", () => {
    const ev = (key: string, shiftKey: boolean) =>
      ({ ctrlKey: true, shiftKey, altKey: false, key }) as KeyboardEvent;
    assert.equal(isVeloxGlobalShortcut(ev("F", true)), true);
    assert.equal(isVeloxGlobalShortcut(ev("Tab", false)), true);
    assert.equal(isVeloxGlobalShortcut(ev("Tab", true)), true);
    // Plain Ctrl+F stays with the agent / shell.
    assert.equal(isVeloxGlobalShortcut(ev("f", false)), false);
  });
});

describe("sceneLoop vsync stride pacing", () => {
  function fakeCanvas(): AnyCanvas {
    const ctx = { setTransform() {}, clearRect() {} };
    return { width: 0, height: 0, getContext: () => ctx } as unknown as AnyCanvas;
  }

  for (const [hz, expectedStride] of [
    [60, 1],
    [120, 2],
    [144, 2],
    [165, 3],
  ] as const) {
    it(`draws 60 fps emblem evenly every ${expectedStride} vsync(s) at ${hz} Hz while keeping sky at ~10 fps`, () => {
      const origRaf = globalThis.requestAnimationFrame;
      const origCancel = globalThis.cancelAnimationFrame;
      let queued: FrameRequestCallback | null = null;
      let nextId = 1;
      globalThis.requestAnimationFrame = (cb) => {
        queued = cb;
        return nextId++;
      };
      globalThis.cancelAnimationFrame = () => {
        queued = null;
      };

      const emblemTicks: number[] = [];
      let skyDraws = 0;
      const box = { x: 0, y: 0, width: 100, height: 100 };
      const scene: Scene = {
        resize() {},
        backdrop: () => "",
        layers: [
          { fps: 0, box: () => box, draw() {} },
          { fps: 10, box: () => box, draw: () => { skyDraws += 1; } },
          { fps: 60, box: () => box, draw: (_ctx, t) => { emblemTicks.push(t * 1000); } },
        ],
      };

      try {
        const loop = runScene(scene, [fakeCanvas(), fakeCanvas(), fakeCanvas()], () => {});
        loop.resize(100, 100, 1, 0);
        emblemTicks.length = 0;
        skyDraws = 0;
        loop.setMode("live");

        const step = 1000 / hz;
        const totalFrames = hz * 2;
        for (let i = 0; i < totalFrames; i++) {
          const cb = queued;
          queued = null;
          cb?.(10_000 + i * step);
        }
        loop.dispose();

        // After the brief warmup (~10 vsyncs), every emblem interval must match stride * step.
        const steady = emblemTicks.slice(10);
        assert.ok(steady.length > 20, `expected >20 steady frames at ${hz} Hz`);
        const expectedDt = expectedStride * step;
        for (let i = 1; i < steady.length; i++) {
          assert.ok(
            Math.abs(steady[i] - steady[i - 1] - expectedDt) < 0.01,
            `${hz} Hz interval drift: got ${(steady[i] - steady[i - 1]).toFixed(2)} ms, expected ${expectedDt.toFixed(2)} ms`,
          );
        }
        assert.ok(skyDraws >= 18 && skyDraws <= 22, `${hz} Hz sky draws over 2s: ${skyDraws}`);
      } finally {
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCancel;
      }
    });
  }
});
