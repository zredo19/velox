/** OWNER: velox #5 (agy). Placeholder until the real scene lands; replace this whole file. */
import type { HeroSceneFactory } from "../types";
import { createStubScene } from "./_stub";

export const createMonoScene: HeroSceneFactory = () =>
  createStubScene("mono", "MONO FIELD", { bg: "#050505", primary: "#f2f2f2", secondary: "#9a9a9a", accent: "#ffffff", ink: "#e6e6e6" });
