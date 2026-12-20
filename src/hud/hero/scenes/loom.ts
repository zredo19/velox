/** OWNER: velox #4 (agy). Placeholder until the real scene lands; replace this whole file. */
import type { HeroSceneFactory } from "../types";
import { createStubScene } from "./_stub";

export const createLoomScene: HeroSceneFactory = () =>
  createStubScene("loom", "CONTEXT LOOM", { bg: "#07060a", primary: "#f2c7a0", secondary: "#c8743f", accent: "#fff4e6", ink: "#e9dccf" });
