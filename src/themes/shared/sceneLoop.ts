/**
 * Drives a scene's layers. Runs inside the scene worker (the normal path: frames go
 * straight from the worker to the compositor, so the main thread, where xterm lives, does
 * no per-frame work at all) or, as a fallback, on the main thread.
 *
 * `live`: the loop draws on requestAnimationFrame aligned to an integer vsync stride matching
 * the scene's highest requested layer fps (60 fps scenes keep 60 fps stride: every vsync at
 * 60 Hz, every 2nd at 120/144 Hz, every 3rd at 165 Hz; scenes with lightweight 144 fps layers
 * unlock native 120/144 Hz vsync while keeping heavier sub-rate layers on their own cadence).
 * `slow`: a few steps a second. `paused`: nothing runs.
 */
import type { Rect, Scene, SceneAmbientSignals, SceneMode } from "../types";
import { context2d, type AnyCanvas } from "./canvas";

const DEFAULT_TARGET_FPS = 60;
const MAX_TARGET_FPS = 240;
/* Within this much of a frame counts as due, so vsync rounding never slips a sub-rate layer. */
const FRAME_SLACK_MS = 4;
/** Keeps moving softly while unfocused, then pauses after the grace period in ThemeBackground. */
const SLOW_TICK_MS = 1000 / 2;

export interface SceneLoop {
  resize(width: number, height: number, dpr: number, contentLeft: number): void;
  setMode(mode: SceneMode): void;
  setAmbient(signals: SceneAmbientSignals): void;
  dispose(): void;
}

/**
 * `onLayout` receives each layer's box (CSS px) and the CSS backdrop after every resize, so
 * the owner of the canvas elements can position them.
 */
export function runScene(
  scene: Scene,
  canvases: AnyCanvas[],
  onLayout: (boxes: Rect[], backdrop: string) => void,
): SceneLoop {
  const layers = scene.layers.map((layer, i) => ({
    layer,
    canvas: canvases[i],
    ctx: canvases[i] ? context2d(canvases[i]) : null,
    due: 0,
  }));
  const maxLayerFps = layers.reduce((max, item) => Math.max(max, item.layer.fps), 0);
  const targetFps = Math.max(DEFAULT_TARGET_FPS, Math.min(MAX_TARGET_FPS, maxLayerFps));
  const frameMs = 1000 / targetFps;
  const slackMs = Math.min(FRAME_SLACK_MS, frameMs * 0.45);
  let dpr = 1;
  let ready = false;
  let mode: SceneMode = "paused";
  let raf = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let prevRaf = -Infinity;
  let vsyncMs = frameMs;
  let tick = 0;

  const render = (now: number, force: boolean, live: boolean) => {
    if (!ready) return;
    for (const item of layers) {
      if (!item.ctx) continue;
      if (!force && item.layer.fps <= 0) continue;
      const everyLoopFrame = live && item.layer.fps >= targetFps;
      if (!force && !everyLoopFrame && now < item.due - slackMs) continue;
      if (!everyLoopFrame && item.layer.fps > 0) {
        // Scheduled from the previous due time, so sub-rate layers keep an even cadence.
        const step = 1000 / item.layer.fps;
        item.due = now - item.due < step ? item.due + step : now + step;
      }
      const timeSec = now / 1000;
      if (!force && item.layer.isDirty && !item.layer.isDirty(timeSec, live)) continue;
      const box = item.layer.box();
      item.ctx.setTransform(dpr, 0, 0, dpr, -box.x * dpr, -box.y * dpr);
      item.ctx.clearRect(box.x, box.y, box.width, box.height);
      item.layer.draw(item.ctx, timeSec, live);
    }
  };

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = 0;
    timer = undefined;
    prevRaf = -Infinity;
    tick = 0;
  };

  const onFrame = (now: number) => {
    raf = 0;
    if (mode !== "live") return;
    const dt = now - prevRaf;
    prevRaf = now;
    // Track native vsync period (~45..330 Hz), ignoring pauses or long stalls.
    if (dt >= 3 && dt <= 22) {
      vsyncMs = dt < vsyncMs ? vsyncMs * 0.6 + dt * 0.4 : vsyncMs * 0.9 + dt * 0.1;
    }
    const stride = Math.max(1, Math.round(frameMs / vsyncMs));
    if (tick === 0 || tick >= stride) {
      tick = 0;
      render(now, false, true);
    }
    tick += 1;
    // Pure rAF while focused (no GPU commit on skipped ticks); drops to 2fps slow / 0% paused on blur.
    raf = requestAnimationFrame(onFrame);
  };

  const onSlowTick = () => {
    timer = undefined;
    if (mode !== "slow") return;
    render(performance.now(), false, false);
    timer = setTimeout(onSlowTick, SLOW_TICK_MS);
  };

  const schedule = () => {
    stop();
    if (mode === "live") raf = requestAnimationFrame(onFrame);
    else if (mode === "slow") timer = setTimeout(onSlowTick, SLOW_TICK_MS);
  };

  return {
    resize(width, height, nextDpr, contentLeft) {
      dpr = nextDpr;
      scene.resize(width, height, dpr, contentLeft);
      const boxes = layers.map(({ layer, canvas }) => {
        const box = layer.box();
        if (canvas) {
          canvas.width = Math.max(1, Math.round(box.width * dpr));
          canvas.height = Math.max(1, Math.round(box.height * dpr));
        }
        return box;
      });
      onLayout(boxes, scene.backdrop());
      ready = true;
      render(performance.now(), true, false);
    },

    setMode(next) {
      if (next === mode) return;
      mode = next;
      schedule();
    },

    setAmbient(signals) {
      scene.setAmbient?.(signals);
    },

    dispose() {
      mode = "paused";
      stop();
      ready = false;
    },
  };
}
