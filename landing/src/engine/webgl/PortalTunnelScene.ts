import * as THREE from "three";
import { SecondOrderDynamics, clamp, damp, smoothstep } from "../dynamics";
import {
  portalBackdropFragmentShader,
  portalBackdropVertexShader,
  portalParticleFragmentShader,
  portalParticleVertexShader,
  portalRingFragmentShader,
  portalRingVertexShader,
} from "./shaders/portalTunnel.glsl";

const RING_COUNT = 40;
const RING_SPACING = 1.42;
const PARTICLE_COUNT = 260;

/**
 * Builds a minimalist architectural rounded-frame tunnel aperture with crisp chamfered bevels.
 */
function createArchitecturalRingGeometry(): THREE.ExtrudeGeometry {
  const outer = new THREE.Shape();
  const ow = 3.25;
  const oh = 2.15;
  const oc = 0.58;

  outer.moveTo(-ow + oc, -oh);
  outer.lineTo(ow - oc, -oh);
  outer.lineTo(ow, -oh + oc);
  outer.lineTo(ow, oh - oc);
  outer.lineTo(ow - oc, oh);
  outer.lineTo(-ow + oc, oh);
  outer.lineTo(-ow, oh - oc);
  outer.lineTo(-ow, -oh + oc);
  outer.closePath();

  const hole = new THREE.Path();
  const iw = 2.48;
  const ih = 1.52;
  const ic = 0.42;
  hole.moveTo(-iw + ic, -ih);
  hole.lineTo(iw - ic, -ih);
  hole.lineTo(iw, -ih + ic);
  hole.lineTo(iw, ih - ic);
  hole.lineTo(iw - ic, ih);
  hole.lineTo(-iw + ic, ih);
  hole.lineTo(-iw, ih - ic);
  hole.lineTo(-iw, -ih + ic);
  hole.closePath();
  outer.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(outer, {
    depth: 0.22,
    bevelEnabled: true,
    bevelThickness: 0.045,
    bevelSize: 0.04,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.center();
  return geo;
}

/**
 * Scrubbed 3D architectural portal tunnel (40 instanced rings along -Z):
 * Unfolds smoothly out of a centered `sdRoundedBox` aperture over `portalSticky: 0.0..0.16`,
 * flies through the pointer-tilted tunnel, builds a vitreous white bloom flash, and releases
 * bright exit particles into the light end sandbox.
 */
export class PortalTunnelScene {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 140);

  private readonly backdropMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly ringsMesh: THREE.InstancedMesh<THREE.ExtrudeGeometry, THREE.ShaderMaterial>;
  private readonly particlesMesh: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly backdropMaterial: THREE.ShaderMaterial;
  private readonly ringMaterial: THREE.ShaderMaterial;
  private readonly particleMaterial: THREE.ShaderMaterial;

  private readonly tiltXSpring = new SecondOrderDynamics(2.2, 0.85, 0, 0);
  private readonly tiltYSpring = new SecondOrderDynamics(2.2, 0.85, 0, 0);
  private readonly progressSpring = new SecondOrderDynamics(2.8, 0.9, 0, 0);

  private readonly dummy = new THREE.Object3D();
  private smoothedOpacity = 0;

  constructor() {
    this.camera.position.set(0, 0, 4.2);

    const sharedViewport = new THREE.Vector2(1440, 900);

    // 1. Fullscreen dark-to-cobalt-to-vitreous backdrop plane clipped by expanding sdRoundedBox
    this.backdropMaterial = new THREE.ShaderMaterial({
      vertexShader: portalBackdropVertexShader,
      fragmentShader: portalBackdropFragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uOpacity: { value: 0 },
        uProgress: { value: 0 },
        uFlash: { value: 0 },
        uAperture: { value: 0 },
        uViewportPx: { value: sharedViewport.clone() },
        uDpr: { value: 1 },
        uPointer: { value: new THREE.Vector2(0.5, 0.5) },
      },
    });
    this.backdropMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.backdropMaterial);
    this.backdropMesh.frustumCulled = false;
    this.backdropMesh.renderOrder = 0;
    this.scene.add(this.backdropMesh);

    // 2. 40 Instanced architectural rings along -Z
    const ringGeo = createArchitecturalRingGeometry();
    const ringIndices = new Float32Array(RING_COUNT);
    for (let i = 0; i < RING_COUNT; i++) {
      ringIndices[i] = i / Math.max(1, RING_COUNT - 1);
    }
    ringGeo.setAttribute("aRingIndex", new THREE.InstancedBufferAttribute(ringIndices, 1));

    this.ringMaterial = new THREE.ShaderMaterial({
      vertexShader: portalRingVertexShader,
      fragmentShader: portalRingFragmentShader,
      transparent: true,
      depthWrite: true,
      depthTest: true,
      uniforms: {
        uTime: { value: 0 },
        uProgress: { value: 0 },
        uFlash: { value: 0 },
        uOpacity: { value: 0 },
        uAudioAmp: { value: 0 },
        uAperture: { value: 0 },
        uViewportPx: { value: sharedViewport.clone() },
        uDpr: { value: 1 },
      },
    });

    this.ringsMesh = new THREE.InstancedMesh(ringGeo, this.ringMaterial, RING_COUNT);
    this.ringsMesh.frustumCulled = false;
    this.ringsMesh.renderOrder = 2;
    this.scene.add(this.ringsMesh);

    // 3. White/cobalt luminous exit particles
    const particleGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const sizes = new Float32Array(PARTICLE_COUNT);
    const phases = new Float32Array(PARTICLE_COUNT);

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const angle = (i * 2.399963) % (Math.PI * 2);
      const rad = 0.75 + Math.pow((i % 29) / 29, 0.65) * 3.1;
      positions[i * 3] = Math.cos(angle) * rad * 1.28;
      positions[i * 3 + 1] = Math.sin(angle) * rad * 0.85;
      positions[i * 3 + 2] = -((i / PARTICLE_COUNT) * 56);
      sizes[i] = 2.6 + (i % 7) * 0.85;
      phases[i] = (i * 0.6180339) % 1;
    }

    particleGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    particleGeo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    particleGeo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));

    this.particleMaterial = new THREE.ShaderMaterial({
      vertexShader: portalParticleVertexShader,
      fragmentShader: portalParticleFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uProgress: { value: 0 },
        uPixelRatio: { value: 1 },
        uBurst: { value: 0 },
        uOpacity: { value: 0 },
        uFlash: { value: 0 },
        uAperture: { value: 0 },
        uViewportPx: { value: sharedViewport.clone() },
        uDpr: { value: 1 },
      },
    });

    this.particlesMesh = new THREE.Points(particleGeo, this.particleMaterial);
    this.particlesMesh.frustumCulled = false;
    this.particlesMesh.renderOrder = 4;
    this.scene.add(this.particlesMesh);
  }

  resize(viewportW: number, viewportH: number, pixelRatio: number): void {
    const aspect = viewportW / Math.max(1, viewportH);
    this.camera.aspect = Math.max(0.4, aspect);
    this.camera.updateProjectionMatrix();

    this.backdropMaterial.uniforms.uViewportPx.value.set(viewportW, viewportH);
    this.backdropMaterial.uniforms.uDpr.value = pixelRatio;

    this.ringMaterial.uniforms.uViewportPx.value.set(viewportW, viewportH);
    this.ringMaterial.uniforms.uDpr.value = pixelRatio;

    this.particleMaterial.uniforms.uViewportPx.value.set(viewportW, viewportH);
    this.particleMaterial.uniforms.uDpr.value = pixelRatio;
    this.particleMaterial.uniforms.uPixelRatio.value = pixelRatio;
  }

  update(params: {
    dt: number;
    time: number;
    portalEnter: number;
    portalSticky: number;
    portalInView: boolean;
    pointerNdcX: number;
    pointerNdcY: number;
    audioAmp: number;
    reducedMotion: boolean;
  }): boolean {
    const {
      dt,
      time,
      portalEnter,
      portalSticky,
      portalInView,
      pointerNdcX,
      pointerNdcY,
      audioAmp,
      reducedMotion,
    } = params;

    const enterAlpha = smoothstep(0.04, 0.16, portalEnter);
    const exitAlpha = 1 - smoothstep(0.86, 0.99, portalEnter);
    const targetOpacity = portalInView ? enterAlpha * exitAlpha : 0;
    this.smoothedOpacity = damp(this.smoothedOpacity, targetOpacity, 12, dt);

    if (this.smoothedOpacity < 0.008) {
      return false;
    }

    const scrubbed = reducedMotion
      ? clamp(portalSticky, 0, 1)
      : clamp(this.progressSpring.update(dt, clamp(portalSticky, 0, 1)), 0, 1);

    // Smooth central rounded-box aperture expansion over portalSticky: 0.0 .. 0.16
    const preOpen = smoothstep(0.06, 0.25, portalEnter) * 0.12;
    const stickyOpen = smoothstep(0.0, 0.16, scrubbed);
    const aperture = clamp(preOpen + stickyOpen * (1 - preOpen), 0, 1);

    const flash = smoothstep(0.7, 0.94, scrubbed);
    const burst = smoothstep(0.62, 0.98, scrubbed);

    const tiltX = reducedMotion ? 0 : this.tiltXSpring.update(dt, pointerNdcX);
    const tiltY = reducedMotion ? 0 : this.tiltYSpring.update(dt, pointerNdcY);

    this.camera.position.x = tiltX * 0.72;
    this.camera.position.y = tiltY * 0.48;
    this.camera.position.z = 4.2 - scrubbed * 1.4;
    this.camera.lookAt(tiltX * 0.16, tiltY * 0.12, -22);
    this.camera.rotation.z += -tiltX * 0.065;

    const totalDepth = RING_COUNT * RING_SPACING;
    const travel = scrubbed * 36.0 + (reducedMotion ? 0 : time * 1.15);

    for (let i = 0; i < RING_COUNT; i++) {
      const baseZ = -i * RING_SPACING;
      let z = baseZ + (travel % totalDepth);
      if (z > 4.6) z -= totalDepth;

      const depthNorm = clamp((-z + 4.6) / totalDepth, 0, 1);
      const bendX = Math.sin(depthNorm * Math.PI * 1.4 + scrubbed * 2.4) * 0.65 * depthNorm;
      const bendY = Math.cos(depthNorm * Math.PI * 1.1 - scrubbed * 1.8) * 0.42 * depthNorm;
      const twist = depthNorm * 0.42 + scrubbed * 0.55 + Math.sin(time * 0.35 + i * 0.14) * 0.03;
      const scale = (1.0 + depthNorm * 0.08) * (1.0 + flash * 0.55);

      this.dummy.position.set(bendX, bendY, z);
      this.dummy.rotation.set(0, 0, twist);
      this.dummy.scale.set(scale, scale, 1);
      this.dummy.updateMatrix();
      this.ringsMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.ringsMesh.instanceMatrix.needsUpdate = true;

    this.backdropMaterial.uniforms.uOpacity.value = this.smoothedOpacity;
    this.backdropMaterial.uniforms.uProgress.value = scrubbed;
    this.backdropMaterial.uniforms.uFlash.value = flash;
    this.backdropMaterial.uniforms.uAperture.value = aperture;
    this.backdropMaterial.uniforms.uPointer.value.set(tiltX * 0.5 + 0.5, tiltY * 0.5 + 0.5);

    this.ringMaterial.uniforms.uTime.value = reducedMotion ? 0 : time;
    this.ringMaterial.uniforms.uProgress.value = scrubbed;
    this.ringMaterial.uniforms.uFlash.value = flash;
    this.ringMaterial.uniforms.uAperture.value = aperture;
    this.ringMaterial.uniforms.uOpacity.value =
      this.smoothedOpacity * (1 - smoothstep(0.84, 0.98, scrubbed));
    this.ringMaterial.uniforms.uAudioAmp.value = audioAmp;

    this.particleMaterial.uniforms.uTime.value = reducedMotion ? 0 : time;
    this.particleMaterial.uniforms.uProgress.value = scrubbed;
    this.particleMaterial.uniforms.uBurst.value = burst;
    this.particleMaterial.uniforms.uFlash.value = flash;
    this.particleMaterial.uniforms.uAperture.value = aperture;
    this.particleMaterial.uniforms.uOpacity.value =
      this.smoothedOpacity * smoothstep(0.18, 0.55, scrubbed + 0.25);

    return true;
  }

  dispose(): void {
    this.backdropMesh.geometry.dispose();
    this.backdropMaterial.dispose();
    this.ringsMesh.geometry.dispose();
    this.ringMaterial.dispose();
    this.particlesMesh.geometry.dispose();
    this.particleMaterial.dispose();
  }
}
