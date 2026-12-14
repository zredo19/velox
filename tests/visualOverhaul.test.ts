import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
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

const { runScene } = await import("../src/themes/shared/sceneLoop.ts");
const { createSceneById } = await import("../src/themes/sceneFactories.ts");
import type { AnyCanvas } from "../src/themes/shared/canvas.ts";
import type { Scene } from "../src/themes/types.ts";

function fakeCanvas(recording?: { fillRects: number; fillStyles: Set<string>; strokes: number }): AnyCanvas {
  let currentFill = "";
  const ctx = {
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    lineWidth: 1,
    strokeStyle: "",
    font: "",
    textBaseline: "middle",
    set fillStyle(val: string) {
      currentFill = val;
      if (recording && typeof val === "string") recording.fillStyles.add(val);
    },
    get fillStyle() {
      return currentFill;
    },
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    arc() {},
    fill() {},
    fillText() {},
    stroke() {
      if (recording) recording.strokes += 1;
    },
    fillRect() {
      if (recording) recording.fillRects += 1;
    },
    drawImage() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };
  return { width: 0, height: 0, getContext: () => ctx } as unknown as AnyCanvas;
}

describe("144fps adaptive sceneLoop pacing", () => {
  it("runs layers requesting 144 fps on every 144 Hz vsync while pacing a 30 fps sky layer evenly", () => {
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

    const highFpsTicks: number[] = [];
    let skyDraws = 0;
    const box = { x: 0, y: 0, width: 100, height: 100 };
    const scene: Scene = {
      resize() {},
      backdrop: () => "",
      layers: [
        { fps: 0, box: () => box, draw() {} },
        { fps: 30, box: () => box, draw: () => { skyDraws += 1; } },
        { fps: 144, box: () => box, draw: (_ctx, t) => { highFpsTicks.push(t * 1000); } },
      ],
    };

    try {
      const loop = runScene(scene, [fakeCanvas(), fakeCanvas(), fakeCanvas()], () => {});
      loop.resize(100, 100, 1, 0);
      highFpsTicks.length = 0;
      skyDraws = 0;
      loop.setMode("live");

      const hz = 144;
      const step = 1000 / hz;
      for (let i = 0; i < hz * 2; i++) {
        const cb = queued;
        queued = null;
        cb?.(10_000 + i * step);
      }
      loop.dispose();

      const steady = highFpsTicks.slice(12);
      assert.ok(steady.length > 260, `expected >260 144Hz frames over 2s, got ${steady.length}`);
      for (let i = 1; i < steady.length; i++) {
        assert.ok(
          Math.abs(steady[i] - steady[i - 1] - step) < 0.05,
          `144Hz frame interval drift: ${(steady[i] - steady[i - 1]).toFixed(2)}ms vs ${step.toFixed(2)}ms`,
        );
      }
      assert.ok(skyDraws >= 56 && skyDraws <= 64, `expected ~60 sky draws over 2s, got ${skyDraws}`);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });
});

describe("enriched multi-depth starfields & 144fps scene layer cadence", () => {
  it("renders a dense multi-tinted starfield with subtle constellation filaments on sprite scenes", () => {
    const origOffscreen = (globalThis as Record<string, unknown>).OffscreenCanvas;
    (globalThis as Record<string, unknown>).OffscreenCanvas = class FakeOffscreenCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return fakeCanvas().getContext("2d");
      }
    };

    try {
      const scene = createSceneById("claude", "dark");
      assert.ok(scene, "claude dark scene should exist");
      assert.equal(scene.layers.length, 4);
      assert.equal(scene.layers[0].fps, 0, "static starfield stays fps: 0");
      assert.ok(scene.layers[1].fps >= 24 && scene.layers[1].fps <= 36, `sky fps should be smooth (got ${scene.layers[1].fps})`);
      assert.ok(scene.layers[2].fps >= 120, `emblem layer should target high refresh rate (got ${scene.layers[2].fps})`);
      assert.ok(scene.layers[3].fps >= 120, `mascot layer with isDirty should target high refresh rate (got ${scene.layers[3].fps})`);

      const rec = { fillRects: 0, fillStyles: new Set<string>(), strokes: 0 };
      const canvases = [fakeCanvas(rec), fakeCanvas(), fakeCanvas(), fakeCanvas()];
      const loop = runScene(scene, canvases, () => {});
      loop.resize(1920, 1080, 1, 256);
      loop.dispose();

      assert.ok(rec.fillRects >= 350, `expected >= 350 static star draws at 1920x1080, got ${rec.fillRects}`);
      assert.ok(rec.fillStyles.size >= 3, `expected multi-temperature star palette (>= 3 colors), got ${rec.fillStyles.size}`);
      assert.ok(rec.strokes >= 2, `expected subtle static constellation filaments on layer 0, got ${rec.strokes}`);
    } finally {
      if (origOffscreen === undefined) delete (globalThis as Record<string, unknown>).OffscreenCanvas;
      else (globalThis as Record<string, unknown>).OffscreenCanvas = origOffscreen;
    }
  });

  it("renders a richer multi-tinted starfield on Aurora dark while keeping moving layers < 60 fps", () => {
    const scene = createSceneById("aurora", "dark");
    assert.ok(scene, "aurora dark scene should exist");
    assert.equal(scene.layers[0].fps, 0);
    for (const layer of scene.layers.slice(1)) {
      assert.ok(layer.fps >= 24 && layer.fps < 60, `aurora moving layer fps should be 24..59 (got ${layer.fps})`);
    }

    const rec = { fillRects: 0, fillStyles: new Set<string>(), strokes: 0 };
    const canvases = [fakeCanvas(rec), fakeCanvas(), fakeCanvas(), fakeCanvas()];
    const loop = runScene(scene, canvases, () => {});
    loop.resize(1920, 1080, 1, 256);
    loop.dispose();

    assert.ok(rec.fillRects >= 260, `expected >= 260 static star draws in Aurora dark, got ${rec.fillRects}`);
    assert.ok(rec.fillStyles.size >= 3, `expected multi-temperature star palette in Aurora dark, got ${rec.fillStyles.size}`);
  });
});

describe("TitleBar top-level light/dark toggle & motion hygiene", () => {
  it("renders an always-visible top-level light/dark mode toggle button directly in TitleBar before the More menu", () => {
    const src = readFileSync(new URL("../src/components/TitleBar.tsx", import.meta.url), "utf8");
    const moreIdx = src.indexOf("{moreOpen && (");
    assert.ok(moreIdx > 0, "expected overflow menu block in TitleBar");
    const beforeMore = src.slice(0, moreIdx);
    assert.match(beforeMore, /onClick=\{onToggleColorMode\}/, "top-level TitleBar must bind onToggleColorMode directly");
    assert.match(beforeMore, /titlebar\.toLight\.tooltip/, "top-level toggle must use titlebar.toLight.tooltip");
    assert.match(beforeMore, /titlebar\.toDark\.tooltip/, "top-level toggle must use titlebar.toDark.tooltip");
    assert.match(beforeMore, /aria-pressed=\{colorMode === "light"\}/, "top-level toggle must expose aria-pressed");
    assert.doesNotMatch(src, /animate-pulse(?!\s+motion-reduce:animate-none)(?!\s+shrink-0\s+motion-reduce:animate-none)/, "TitleBar pulse indicators should respect reduced motion");
  });
});

describe("Sidebar redesign & 144fps icon animation invariants", () => {
  it("drives focused working sidebar icons on native display rAF without 60fps setTimeout capping", () => {
    const src = readFileSync(new URL("../src/components/sidebar/useIconAnimation.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /LIVE_FRAME_MS\s*=\s*1000\s*\/\s*60/, "useIconAnimation should not throttle focused rAF to 60fps");
    assert.match(src, /window\.requestAnimationFrame\(onLiveFrame\)/, "focused icons should step smoothly on native rAF");
    assert.match(src, /SLOW_FRAME_MS\s*=\s*1000\s*\/\s*12/, "unfocused window should still drop to 12fps");
  });

  it("uses targeted GPU transitions and reduced-motion hygiene across redesigned Sidebar components", () => {
    const row = readFileSync(new URL("../src/components/sidebar/SidebarSessionRow.tsx", import.meta.url), "utf8");
    const sidebar = readFileSync(new URL("../src/components/Sidebar.tsx", import.meta.url), "utf8");
    const footer = readFileSync(new URL("../src/components/sidebar/SidebarFooter.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(row, /\btransition-all\b/, "SidebarSessionRow should avoid broad transition-all");
    assert.doesNotMatch(sidebar, /\btransition-all\b/, "Sidebar should avoid broad transition-all");
    assert.doesNotMatch(footer, /\btransition-all\b/, "SidebarFooter should avoid broad transition-all");
    assert.match(row, /velox-icon-well/, "SidebarSessionRow should frame agent icons inside sculpted squircle icon wells");
    assert.match(row, /group-hover:opacity-100/, "SidebarSessionRow hover actions should transition smoothly via GPU opacity/transform");
    assert.match(row, /animate-pulse\s+motion-reduce:animate-none/, "SidebarSessionRow waiting dot should honor reduced motion");
  });

  it("keeps hidden SidebarSessionRow secondary actions out of keyboard Tab order and a11y tree at rest", () => {
    const row = readFileSync(new URL("../src/components/sidebar/SidebarSessionRow.tsx", import.meta.url), "utf8");
    const dockLine = row.match(/className=\{`velox-row-actions[^`\n]*/)?.[0] ?? "";
    assert.ok(dockLine.length > 0, "expected velox-row-actions dock in SidebarSessionRow");
    assert.match(
      dockLine,
      /\binvisible\b/,
      "unhovered/unfocused action dock must set visibility: hidden (invisible) so Shift+Tab does not land on hidden Close/Sleep buttons",
    );
    assert.match(dockLine, /\bgroup-hover:visible\b/, "action dock must become visible on hover");
    assert.match(dockLine, /\bgroup-focus-within:visible\b/, "action dock must become visible on focus-within");
    assert.match(
      dockLine,
      /transition-\[[^\]]*visibility[^\]]*\]/,
      "action dock transition should include visibility so fade-out stays smooth before hiding",
    );
  });
});

describe("144fps GPU compositor motion & cosmic EmptyState invariants", () => {
  it("animates velox-eq equalizer bars via GPU transform: scaleY instead of layout-thrashing height", () => {
    const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
    const eqBlock = css.match(/@keyframes\s+velox-eq\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    assert.ok(eqBlock.length > 0, "expected @keyframes velox-eq in src/index.css");
    assert.match(eqBlock, /scaleY\(/, "velox-eq should animate transform: scaleY()");
    assert.doesNotMatch(eqBlock, /\bheight\s*:/, "velox-eq must not animate layout property height");
  });

  it("removes layout-thrashing drop-preview transitions and live WebGL backdrop-blur stalls", () => {
    const split = readFileSync(new URL("../src/components/SplitView.tsx", import.meta.url), "utf8");
    const search = readFileSync(new URL("../src/components/TerminalSearchBar.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(split, /transition-\[left,top,width,height\]/, "SplitView drop preview must not transition layout geometry");
    assert.doesNotMatch(search, /backdrop-blur/, "TerminalSearchBar over live WebGL should not use backdrop-blur");
  });

  it("renders cosmic nebula veil and starlight layer in EmptyState", () => {
    const empty = readFileSync(new URL("../src/components/EmptyState.tsx", import.meta.url), "utf8");
    assert.match(empty, /cosmic-nebula-veil\.jpg/, "EmptyState should layer the bespoke cosmic nebula veil");
    assert.match(empty, /velox-empty-stars/, "EmptyState should render lightweight starlight geometry");
  });
});
