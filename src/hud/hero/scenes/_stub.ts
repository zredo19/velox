/**
 * Temporary placeholder so every scene id resolves while its owner builds the real one.
 * OWNER: velox #2 (leader). Deleted once all five scenes are real.
 */
import * as THREE from "three";
import type { HeroPalette, HeroScene, HeroSceneId } from "../types";

export function createStubScene(id: HeroSceneId, title: string, palette: HeroPalette): HeroScene {
  let points: THREE.Points | null = null;
  let geometry: THREE.BufferGeometry | null = null;
  let material: THREE.PointsMaterial | null = null;
  let camera: THREE.PerspectiveCamera | null = null;

  return {
    id,
    title,
    palette,
    init(ctx) {
      camera = ctx.camera;
      camera.position.set(0, 0, 6);
      const count = 4000;
      const positions = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const u = Math.random() * Math.PI * 2;
        const v = Math.acos(2 * Math.random() - 1);
        const r = 1.6 + Math.random() * 0.2;
        positions[i * 3] = r * Math.sin(v) * Math.cos(u);
        positions[i * 3 + 1] = r * Math.sin(v) * Math.sin(u);
        positions[i * 3 + 2] = r * Math.cos(v);
      }
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      material = new THREE.PointsMaterial({
        color: new THREE.Color(palette.primary),
        size: 0.025,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      points = new THREE.Points(geometry, material);
      ctx.scene.add(points);
    },
    update(t) {
      if (points) points.rotation.y = t * 0.2;
    },
    dispose() {
      geometry?.dispose();
      material?.dispose();
    },
  };
}
