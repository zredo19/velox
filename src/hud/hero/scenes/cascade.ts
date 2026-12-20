/** OWNER: TBD (assigned in F2). Placeholder until the real scene lands; replace this whole file. */
import type { HeroSceneFactory } from "../types";
import { createStubScene } from "./_stub";

export const createCascadeScene: HeroSceneFactory = () =>
  createStubScene("cascade", "SIGNAL CASCADE", { bg: "#06070a", primary: "#ff7ad9", secondary: "#7dffb0", accent: "#ffe27a", ink: "#e8e4ee" });
