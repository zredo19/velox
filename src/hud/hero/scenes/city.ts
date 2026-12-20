/** PLACEHOLDER (leader): replaced by the scene owner in round 2. Reuses mono until then. */
import type { HeroSceneFactory } from "../types";
import { createMonoScene } from "./mono";

export const createCityScene: HeroSceneFactory = () => createMonoScene();
