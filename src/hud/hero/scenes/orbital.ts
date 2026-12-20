/** OWNER: velox #5 (agy). Placeholder until the real scene lands; replace this whole file. */
import type { HeroSceneFactory } from "../types";
import { createStubScene } from "./_stub";

export const createOrbitalScene: HeroSceneFactory = () =>
  createStubScene("orbital", "ORBITAL CORE", { bg: "#0a0610", primary: "#ff4fd8", secondary: "#a43cff", accent: "#ffd1f4", ink: "#f4dcef" });
