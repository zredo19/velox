/**
 * Draws the animated background off the main thread. The canvases arrive transferred
 * (OffscreenCanvas), so every frame is committed from here straight to the compositor:
 * the main thread runs no animation frames, layout or paint for the wallpaper.
 */
import { createAgyScene } from "./agy/agyScene";
import { createClaudeScene } from "./claude/claudeScene";
import { createCodexScene } from "./codex/codexScene";
import { createOpencodeScene } from "./opencode/opencodeScene";
import {
  createCatppuccinScene,
  createDraculaScene,
  createGruvboxScene,
  createMatrixScene,
  createNordScene,
  createSynthwaveScene,
  createTokyoNightScene,
} from "./custom/customScenes";
import { runScene, type SceneLoop } from "./shared/sceneLoop";
import type { Scene } from "./types";
import type { SceneWorkerReply, SceneWorkerRequest } from "./sceneWorkerProtocol";

const SCENES: Record<string, () => Scene> = {
  agy: createAgyScene,
  claude: createClaudeScene,
  codex: createCodexScene,
  opencode: createOpencodeScene,
  "tokyo-night": createTokyoNightScene,
  catppuccin: createCatppuccinScene,
  synthwave: createSynthwaveScene,
  nord: createNordScene,
  dracula: createDraculaScene,
  gruvbox: createGruvboxScene,
  matrix: createMatrixScene,
};

const port = self as unknown as {
  postMessage(message: SceneWorkerReply): void;
  onmessage: ((event: MessageEvent<SceneWorkerRequest>) => void) | null;
};

let loop: SceneLoop | null = null;
let canvases: OffscreenCanvas[] = [];
let lastResize: [number, number, number, number] | null = null;
let lastMode: "live" | "slow" | "paused" = "paused";

function mountScene(kind: string) {
  loop?.dispose();
  loop = null;
  const create = SCENES[kind];
  if (!create || canvases.length === 0) return;
  loop = runScene(create(), canvases, (boxes, backdrop) =>
    port.postMessage({ type: "layout", boxes, backdrop }),
  );
  if (lastResize) {
    loop.resize(...lastResize);
  }
  loop.setMode(lastMode);
}

port.onmessage = ({ data }) => {
  switch (data.type) {
    case "init": {
      canvases = data.canvases;
      mountScene(data.kind);
      break;
    }
    case "switch": {
      mountScene(data.kind);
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
    case "dispose":
      loop?.dispose();
      loop = null;
      canvases = [];
      lastResize = null;
      break;
  }
};
