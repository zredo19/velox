/** OWNER: velox #4 (agy). Placeholder until the real scene lands; replace this whole file. */
import type { HeroSceneFactory } from "../types";
import { createStubScene } from "./_stub";

export const createConstellationScene: HeroSceneFactory = () =>
  createStubScene("constellation", "SWARM CONSTELLATION", { bg: "#08060a", primary: "#ffb38a", secondary: "#ff3d7f", accent: "#ffe9d6", ink: "#efe2d8" });
