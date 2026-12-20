/** PLACEHOLDER (leader): replaced by the scene owner in round 2. Reuses constellation until then. */
import type { HeroSceneFactory } from "../types";
import { createConstellationScene } from "./constellation";

export const createSphereScene: HeroSceneFactory = () => createConstellationScene();
