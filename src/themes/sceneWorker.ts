/**
 * Draws the animated background off the main thread. The canvases arrive transferred
 * (OffscreenCanvas), so every frame is committed from here straight to the compositor:
 * the main thread runs no animation frames, layout or paint for the wallpaper.
 */
import { createSceneById } from "./sceneFactories";
import { runScene, type SceneLoop } from "./shared/sceneLoop";
import type { ColorMode, SceneAmbientSignals } from "./types";
import type { SceneWorkerReply, SceneWorkerRequest } from "./sceneWorkerProtocol";

const port = self as unknown as {
  postMessage(message: SceneWorkerReply): void;
  onmessage: ((event: MessageEvent<SceneWorkerRequest>) => void) | null;
};

let loop: SceneLoop | null = null;
let canvases: OffscreenCanvas[] = [];
let lastResize: [number, number, number, number] | null = null;
let lastMode: "live" | "slow" | "paused" = "paused";
let lastAmbient: SceneAmbientSignals | null = null;

function mountScene(kind: string, colorMode: ColorMode) {
  loop?.dispose();
  loop = null;
  if (canvases.length === 0) return;
  const scene = createSceneById(kind, colorMode);
  if (!scene) return;
  loop = runScene(scene, canvases, (boxes, backdrop) =>
    port.postMessage({ type: "layout", boxes, backdrop }),
  );
  if (lastAmbient) {
    loop.setAmbient(lastAmbient);
  }
  if (lastResize) {
    loop.resize(...lastResize);
  }
  loop.setMode(lastMode);
}

port.onmessage = ({ data }) => {
  switch (data.type) {
    case "init": {
      canvases = data.canvases;
      mountScene(data.kind, data.mode);
      break;
    }
    case "switch": {
      mountScene(data.kind, data.mode);
      break;
    }
    case "resize":
      lastResize = [data.width, data.height, data.dpr, data.contentLeft];
      loop?.resize(data.width, data.height, data.dpr, data.contentLeft);
      break;
    case "mode":
      lastMode = data.mode;
      loop?.setMode(data.mode);
      break;
    case "ambient":
      lastAmbient = {
        working: data.working,
        blocked: data.blocked,
        idle: data.idle,
        musicPlaying: data.musicPlaying,
        palette: data.palette,
      };
      loop?.setAmbient(lastAmbient);
      break;
    case "dispose":
      loop?.dispose();
      loop = null;
      canvases = [];
      lastResize = null;
      lastAmbient = null;
      break;
  }
};
