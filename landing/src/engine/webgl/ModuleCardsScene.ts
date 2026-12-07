import * as THREE from "three";
import type { ModuleCardSpec } from "../contracts";
import { SecondOrderDynamics, clamp, damp, smoothstep } from "../dynamics";
import { moduleCardFragmentShader, moduleCardVertexShader } from "./shaders/moduleCard.glsl";
import { renderModuleVisual } from "./VeloxDemoRenderer";

interface CardEntry {
  spec: ModuleCardSpec;
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  hoverSpring: SecondOrderDynamics;
  rippleSpring: SecondOrderDynamics;
  pointerXSpring: SecondOrderDynamics;
  pointerYSpring: SecondOrderDynamics;
  wasHovered: boolean;
}

/**
 * Synchronizes WebGL planes for each registered Velox module card directly to its DOMRect.
 * Renders each module's Canvas2D artwork ONCE upon registration (zero per-frame uploads),
 * keeping hover zoom, 2.5D parallax tilt, ripple wakes, and 18px SDF corners 100% on GPU.
 */
export class ModuleCardsScene {
  readonly group = new THREE.Group();
  private readonly sharedGeometry = new THREE.PlaneGeometry(1, 1, 20, 14);
  private readonly entries = new Map<string, CardEntry>();
  private readonly screenPaintTexture: THREE.Texture;
  private hoveredId: string | null = null;

  constructor(screenPaintTexture: THREE.Texture) {
    this.screenPaintTexture = screenPaintTexture;
  }

  registerCard(spec: ModuleCardSpec, el: HTMLElement | null): void {
    const existing = this.entries.get(spec.id);

    if (!el) {
      if (existing) {
        this.group.remove(existing.mesh);
        existing.mesh.material.dispose();
        existing.texture.dispose();
        existing.canvas.width = 1;
        existing.canvas.height = 1;
        this.entries.delete(spec.id);
      }
      return;
    }

    if (existing) {
      existing.el = el;
      const visualChanged = existing.spec.visualKind !== spec.visualKind;
      existing.spec = spec;
      existing.mesh.material.uniforms.uAccentColor.value.set(spec.accentHex || "#1A2FFB");
      if (visualChanged) {
        renderModuleVisual(existing.canvas, spec.visualKind, 0);
        existing.texture.needsUpdate = true;
      }
      return;
    }

    // Bake high-resolution static module texture ONCE on registration
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 800;
    renderModuleVisual(canvas, spec.visualKind, 0);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;

    const material = new THREE.ShaderMaterial({
      vertexShader: moduleCardVertexShader,
      fragmentShader: moduleCardFragmentShader,
      transparent: true,
      depthWrite: true,
      depthTest: true,
      uniforms: {
        uMap: { value: texture },
        uScreenPaint: { value: this.screenPaintTexture },
        uSizePx: { value: new THREE.Vector2(600, 400) },
        uRadiusPx: { value: 18.0 },
        uTexAspect: { value: 1200 / 800 },
        uHover: { value: 0 },
        uZoom: { value: 1 },
        uRipple: { value: 0 },
        uScrollVel: { value: 0 },
        uTime: { value: 0 },
        uOpacity: { value: 1 },
        uPointerLocal: { value: new THREE.Vector2(0.5, 0.5) },
        uAccentColor: { value: new THREE.Color(spec.accentHex || "#1A2FFB") },
      },
    });

    const mesh = new THREE.Mesh(this.sharedGeometry, material);
    mesh.visible = false;
    mesh.renderOrder = 12;
    this.group.add(mesh);

    this.entries.set(spec.id, {
      spec,
      el,
      canvas,
      texture,
      mesh,
      hoverSpring: new SecondOrderDynamics(2.8, 0.72, 0.55, 0),
      rippleSpring: new SecondOrderDynamics(1.9, 0.44, 1.4, 0),
      pointerXSpring: new SecondOrderDynamics(3.8, 0.86, 0, 0.5),
      pointerYSpring: new SecondOrderDynamics(3.8, 0.86, 0, 0.5),
      wasHovered: false,
    });
  }

  setHover(id: string | null): void {
    this.hoveredId = id;
  }

  update(params: {
    dt: number;
    time: number;
    viewportW: number;
    viewportH: number;
    frustumW: number;
    frustumH: number;
    pointerClientX: number;
    pointerClientY: number;
    pointerActive: boolean;
    scrollVelocity: number;
    reducedMotion: boolean;
  }): boolean {
    const {
      dt,
      time,
      viewportW,
      viewportH,
      frustumW,
      frustumH,
      pointerClientX,
      pointerClientY,
      pointerActive,
      scrollVelocity,
      reducedMotion,
    } = params;

    if (this.entries.size === 0) {
      this.group.visible = false;
      return false;
    }

    let anyVisible = false;
    const pad = 120;
    const invW = 1 / Math.max(1, viewportW);
    const invH = 1 / Math.max(1, viewportH);

    for (const entry of this.entries.values()) {
      if (!entry.el.isConnected) {
        entry.mesh.visible = false;
        continue;
      }

      const rect = entry.el.getBoundingClientRect();
      const inView =
        rect.width > 4 &&
        rect.height > 4 &&
        rect.bottom > -pad &&
        rect.top < viewportH + pad &&
        rect.right > -pad &&
        rect.left < viewportW + pad;

      if (!inView) {
        entry.mesh.visible = false;
        continue;
      }

      anyVisible = true;
      entry.mesh.visible = true;

      // Exact DOMRect projection at z = 0
      const worldW = rect.width * invW * frustumW;
      const worldH = rect.height * invH * frustumH;
      const worldX = ((rect.left + rect.width * 0.5) * invW - 0.5) * frustumW;
      const worldY = (0.5 - (rect.top + rect.height * 0.5) * invH) * frustumH;

      const insidePointer =
        pointerActive &&
        pointerClientX >= rect.left &&
        pointerClientX <= rect.right &&
        pointerClientY >= rect.top &&
        pointerClientY <= rect.bottom;

      const isHovered = this.hoveredId === entry.spec.id || insidePointer;
      const targetHover = isHovered ? 1 : 0;

      if (isHovered && !entry.wasHovered && !reducedMotion) {
        entry.rippleSpring.reset(entry.rippleSpring.value, 5.2);
      }
      entry.wasHovered = isHovered;

      const hoverVal = reducedMotion
        ? targetHover * 0.3
        : clamp(entry.hoverSpring.update(dt, targetHover), 0, 1.25);
      const rippleVal = reducedMotion
        ? 0
        : clamp(entry.rippleSpring.update(dt, isHovered ? 0.16 : 0), -0.5, 1.6);

      const rawU = clamp((pointerClientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const rawV = clamp(1 - (pointerClientY - rect.top) / Math.max(1, rect.height), 0, 1);
      const smoothU = entry.pointerXSpring.update(dt, isHovered ? rawU : 0.5);
      const smoothV = entry.pointerYSpring.update(dt, isHovered ? rawV : 0.5);

      entry.mesh.position.set(worldX, worldY, hoverVal * 0.08);
      entry.mesh.scale.set(worldW, worldH, 1);
      entry.mesh.rotation.y = damp(
        entry.mesh.rotation.y,
        reducedMotion ? 0 : (smoothU - 0.5) * 0.075 * hoverVal,
        10,
        dt,
      );
      entry.mesh.rotation.x = damp(
        entry.mesh.rotation.x,
        reducedMotion ? 0 : (0.5 - smoothV) * 0.06 * hoverVal,
        10,
        dt,
      );

      const opacity =
        smoothstep(-pad, 12, rect.bottom) * (1 - smoothstep(viewportH - 12, viewportH + pad, rect.top));

      const uniforms = entry.mesh.material.uniforms;
      uniforms.uSizePx.value.set(rect.width, rect.height);
      uniforms.uHover.value = hoverVal;
      uniforms.uZoom.value = 1 + hoverVal * 0.062;
      uniforms.uRipple.value = Math.abs(rippleVal);
      uniforms.uScrollVel.value = reducedMotion ? 0 : scrollVelocity;
      uniforms.uTime.value = time;
      uniforms.uOpacity.value = clamp(opacity, 0, 1);
      uniforms.uPointerLocal.value.set(smoothU, smoothV);
    }

    this.group.visible = anyVisible;
    return anyVisible;
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      this.group.remove(entry.mesh);
      entry.mesh.material.dispose();
      entry.texture.dispose();
      entry.canvas.width = 1;
      entry.canvas.height = 1;
    }
    this.entries.clear();
    this.sharedGeometry.dispose();
  }
}
