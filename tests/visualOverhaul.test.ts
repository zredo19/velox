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
const { glyphCycle, cellShimmerHash } = await import("../src/themes/shared/glyphs.ts");
const { createRamp } = await import("../src/themes/shared/tileEmblem.ts");
const { createNightSky } = await import("../src/themes/shared/nightSky.ts");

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
    quadraticCurveTo() {},
    translate() {},
    rotate() {},
    scale() {},
    createImageData: (width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData() {},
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
  it("renders a dense multi-tinted starfield on sprite scenes without redrawing the window needlessly", () => {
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
      assert.ok(scene.layers[2].fps >= 120, `emblem layer should target high refresh rate (got ${scene.layers[2].fps})`);
      assert.ok(scene.layers[3].fps >= 120, `mascot layer with isDirty should target high refresh rate (got ${scene.layers[3].fps})`);

      const rec = { fillRects: 0, fillStyles: new Set<string>(), strokes: 0 };
      const canvases = [fakeCanvas(rec), fakeCanvas(), fakeCanvas(), fakeCanvas()];
      const loop = runScene(scene, canvases, () => {});
      loop.resize(1920, 1080, 1, 256);
      loop.dispose();

      // The full-window sky layer: ~18 redraws a second, all 60 while a meteor crosses.
      const redraws: number[] = [];
      let streak = 0;
      let longestStreak = 0;
      const sky = scene.layers[1];
      const ctx = fakeCanvas().getContext("2d") as never;
      for (let second = 0; second < 40; second++) {
        let drawn = 0;
        for (let frame = 0; frame < 60; frame++) {
          const t = 100 + second + frame / 60;
          if (!sky.isDirty!(t, true)) {
            streak = 0;
            continue;
          }
          sky.draw(ctx, t, true);
          drawn += 1;
          longestStreak = Math.max(longestStreak, ++streak);
        }
        redraws.push(drawn);
      }
      assert.ok(Math.min(...redraws) >= 15 && Math.min(...redraws) <= 20, `calm sky at ~18 fps, got ${Math.min(...redraws)}`);
      assert.ok(longestStreak >= 30, `a meteor is drawn on every frame, longest run ${longestStreak}`);
      const calm = redraws.filter((n) => n <= 22).length;
      assert.ok(calm >= 25, `the sky should be calm most of the time, got ${calm}/40 s`);

      assert.ok(rec.fillRects >= 1500, `expected >= 1500 static star draws at 1920x1080, got ${rec.fillRects}`);
      assert.ok(rec.fillStyles.size >= 3, `expected multi-temperature star palette (>= 3 colors), got ${rec.fillStyles.size}`);
      assert.equal(rec.strokes, 0, "stars are not joined by lines");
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

describe("emblem motion is continuous", () => {
  it("dissolves each glyph into the next without jumps", () => {
    const hash = cellShimmerHash(7, 11);
    let swaps = 0;
    let prev = glyphCycle(hash, 0);
    for (let t = 0.01; t < 40; t += 0.01) {
      const now = glyphCycle(hash, t);
      if (now.from !== prev.from) {
        swaps += 1;
        assert.ok(prev.fade > 0.95, `glyph changed at fade ${prev.fade}`);
        assert.equal(now.from, prev.to, "it lands on the glyph it was dissolving into");
      } else {
        assert.ok(now.fade - prev.fade < 0.05, "fade advances in small steps");
      }
      prev = now;
    }
    assert.ok(swaps >= 4, `expected several glyph changes in 40 s, got ${swaps}`);
  });

  it("blends between palette shades instead of stepping", () => {
    const ramp = createRamp(["#000000", "#804020", "#FFFFFF"]);
    const out = { r: 0, g: 0, b: 0, a: 0 };
    let last = -1;
    for (let k = 0; k <= 1.0001; k += 1 / 255) {
      ramp.write(k, out);
      if (last >= 0) assert.ok(Math.abs(out.r - last) <= 4, `jump of ${out.r - last} at k=${k}`);
      last = out.r;
    }
    assert.equal(last, 255);
  });
});

describe("night sky", () => {
  it("reports meteors in both modes, only on windows wide enough for them", () => {
    const base = { seed: 1, nebula: [[0, 0, 0], [0, 0, 0]] as const, tint: "#FFFFFF" };
    const seen = (day: boolean, width: number) => {
      const sky = createNightSky({ ...base, day });
      sky.resize(width, 200, 1, 0);
      for (let t = 0; t < 20; t += 0.1) if (sky.meteorAt(t)) return true;
      return false;
    };
    assert.equal(seen(false, 1200), true);
    assert.equal(seen(true, 1200), true);
    assert.equal(seen(false, 400), false);
    assert.equal(seen(true, 400), false);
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
  it("plays working sidebar icons on the compositor and steps them at 12 fps when unfocused", () => {
    const src = readFileSync(new URL("../src/components/sidebar/iconMotion.ts", import.meta.url), "utf8");
    assert.match(src, /el\.animate\(/, "Web Animations keep running while the main thread is busy");
    assert.doesNotMatch(src, /requestAnimationFrame/, "no per-frame work on the main thread");
    assert.match(src, /SLOW_FRAME_MS\s*=\s*1000\s*\/\s*12/, "unfocused window should still drop to 12fps");
    const animated = [...src.matchAll(/^\s*(?:\{ )?(width|height|top|left|inset|filter|boxShadow):/gm)];
    assert.equal(animated.length, 0, "only transform and opacity are animated");
  });

  it("ties each icon animation to its element, so a row drawn again never stays still", () => {
    const motion = readFileSync(new URL("../src/components/sidebar/iconMotion.ts", import.meta.url), "utf8");
    const row = readFileSync(new URL("../src/components/sidebar/SidebarSessionRow.tsx", import.meta.url), "utf8");
    assert.match(motion, /return \(\) => stop\(animation\)/, "the ref cleans up its own animation");
    assert.match(row, /ref=\{iconMotionRefs\.orbit\}/, "the comet animates itself");
    assert.match(row, /ref=\{animation \? iconMotionRefs\[animation\] : undefined\}/, "the mark animates itself");
    assert.doesNotMatch(motion, /querySelector/, "nothing looks for icons that may be replaced later");
  });

  it("shows each awake session's RAM on the row itself, not only in the tooltip", () => {
    const row = readFileSync(new URL("../src/components/sidebar/SidebarSessionRow.tsx", import.meta.url), "utf8");
    assert.match(row, /showMemory = !isAsleep && memoryMb > 0/);
    assert.match(row, /\{showMemory && \(\s*<span[\s\S]{0,400}?\{ramText\}\s*<\/span>/);
  });

  it("gives an awake session two lines: its name, then its task or folder, branch and RAM", () => {
    const row = readFileSync(new URL("../src/components/sidebar/SidebarSessionRow.tsx", import.meta.url), "utf8");
    assert.match(row, /hasSecondLine = !isAsleep \|\| needsAttention/);
    const secondLine = row.slice(row.indexOf("{hasSecondLine && ("), row.indexOf("{/* Keyboard shortcut"));
    for (const part of ["subtitle}", "{metaChip}", "{ramText}"]) {
      assert.ok(secondLine.includes(part), `the second line shows ${part}`);
    }
    assert.doesNotMatch(row, /velox-row group[^`]*\bh-9\b/);
  });

  it("uses targeted GPU transitions and reduced-motion hygiene across redesigned Sidebar components", () => {
    const row = readFileSync(new URL("../src/components/sidebar/SidebarSessionRow.tsx", import.meta.url), "utf8");
    const sidebar = readFileSync(new URL("../src/components/Sidebar.tsx", import.meta.url), "utf8");
    const footer = readFileSync(new URL("../src/components/sidebar/SidebarFooter.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(row, /\btransition-all\b/, "SidebarSessionRow should avoid broad transition-all");
    assert.doesNotMatch(sidebar, /\btransition-all\b/, "Sidebar should avoid broad transition-all");
    assert.doesNotMatch(footer, /\btransition-all\b/, "SidebarFooter should avoid broad transition-all");
    assert.match(row, /velox-icon-well/, "SidebarSessionRow should give the agent mark its own well (the comet runs around it)");
    assert.match(row, /group-hover:opacity-100/, "SidebarSessionRow hover actions should transition smoothly via GPU opacity/transform");
    assert.match(row, /animate-pulse\s+motion-reduce:animate-none/, "SidebarSessionRow waiting dot should honor reduced motion");
  });

  it("keeps hidden SidebarSessionRow secondary actions out of keyboard Tab order and a11y tree at rest", () => {
    const row = readFileSync(new URL("../src/components/sidebar/SidebarSessionRow.tsx", import.meta.url), "utf8");
    const dockLine = row.match(/className="velox-row-actions[^"\n]*/)?.[0] ?? "";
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
