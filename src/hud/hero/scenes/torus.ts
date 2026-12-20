/** PLACEHOLDER (leader): replaced by the scene owner in round 2. Reuses orbital until then. */
import type { HeroSceneFactory } from "../types";
import { createOrbitalScene } from "./orbital";

export const createTorusScene: HeroSceneFactory = () => createOrbitalScene();
