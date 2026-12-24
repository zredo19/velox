/**
 * Scene registry: lazy loaders so each scene is its own chunk.
 * OWNER: velox #2 (leader). Scene authors only edit their own scene file.
 */
import type { HeroSceneFactory, HeroSceneId } from "../types";

export const SCENE_LOADERS: Record<HeroSceneId, () => Promise<HeroSceneFactory>> = {
  loom: () => import("./loom").then((m) => m.createLoomScene),
  constellation: () => import("./constellation").then((m) => m.createConstellationScene),
  orbital: () => import("./orbital").then((m) => m.createOrbitalScene),
  mono: () => import("./mono").then((m) => m.createMonoScene),
  cascade: () => import("./cascade").then((m) => m.createCascadeScene),
  torus: () => import("./torus").then((m) => m.createTorusScene),
  pipeline: () => import("./pipeline").then((m) => m.createPipelineScene),
  city: () => import("./city").then((m) => m.createCityScene),
  sphere: () => import("./sphere").then((m) => m.createSphereScene),
};
