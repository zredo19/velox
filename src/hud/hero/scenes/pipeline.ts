/** PLACEHOLDER (leader): replaced by the scene owner in round 2. Reuses cascade until then. */
import type { HeroSceneFactory } from "../types";
import { createCascadeScene } from "./cascade";

export const createPipelineScene: HeroSceneFactory = () => createCascadeScene();
