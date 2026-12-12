import { createAgyScene } from "./agy/agyScene";
import { createClaudeScene } from "./claude/claudeScene";
import { createCodexScene } from "./codex/codexScene";
import { createAuroraScene } from "./custom/auroraScene";
import {
  createCatppuccinScene,
  createDraculaScene,
  createGruvboxScene,
  createMatrixScene,
  createNordScene,
  createSynthwaveScene,
  createTokyoNightScene,
} from "./custom/customScenes";
import { createOpencodeScene } from "./opencode/opencodeScene";
import type { ColorMode, Scene } from "./types";

export const SCENES: Record<string, (mode: ColorMode) => Scene> = {
  agy: createAgyScene,
  claude: createClaudeScene,
  codex: createCodexScene,
  opencode: createOpencodeScene,
  aurora: createAuroraScene,
  "tokyo-night": createTokyoNightScene,
  catppuccin: createCatppuccinScene,
  synthwave: createSynthwaveScene,
  nord: createNordScene,
  dracula: createDraculaScene,
  gruvbox: createGruvboxScene,
  matrix: createMatrixScene,
};

export function createSceneById(id: string, mode: ColorMode): Scene | null {
  const create = SCENES[id];
  return create ? create(mode) : null;
}
