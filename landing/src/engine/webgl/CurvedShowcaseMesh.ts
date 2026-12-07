import * as THREE from "three";
import { SecondOrderDynamics, clamp, smoothstep } from "../dynamics";
import { curvedPlaneFragmentShader, curvedPlaneVertexShader } from "./shaders/curvedPlane.glsl";
import { VeloxDemoRenderer } from "./VeloxDemoRenderer";

const DEMO_W = 1280;
const DEMO_H = 720;
const SCROLL_UPLOAD_PAUSE_THRESHOLD = 3.5;

type MorphListener = (ratio: number) => void;

/**
 * Floating showcase plane implementing Lusion's vertex-staggered liquid morph:
 * Starts duotone-cobalt locked onto `thumbAnchor` (#velox-reel-thumb), stretches mid-scroll
 * into a sweeping curved trapezoid, and lands full-color on `stageAnchor` (#velox-reel-stage).
 */
export class CurvedShowcaseMesh {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly material: THREE.ShaderMaterial;
  private readonly demoRenderer: VeloxDemoRenderer;
  private readonly demoTexture: THREE.CanvasTexture;
  private videoTexture: THREE.VideoTexture | null = null;
  private videoElement: HTMLVideoElement | null = null;

  private stageAnchorEl: HTMLElement | null = null;
  private thumbAnchorEl: HTMLElement | null = null;

  private readonly hoverSpring = new SecondOrderDynamics(3.0, 0.76, 0.35, 0);
  private readonly pointerXSpring = new SecondOrderDynamics(4.2, 0.86, 0, 0.5);
  private readonly pointerYSpring = new SecondOrderDynamics(4.2, 0.86, 0, 0.5);
  private readonly morphListeners = new Set<MorphListener>();

  private isHovered = false;
  private lastUploadedVersion = -1;
  private lastEmittedRatio = -1;

  constructor(screenPaintTexture: THREE.Texture) {
    this.demoRenderer = new VeloxDemoRenderer(DEMO_W, DEMO_H);
    this.demoTexture = new THREE.CanvasTexture(this.demoRenderer.canvas);
    // Keep raw sRGB bytes so fragment duotone + Canvas2D UI colors stay exact
    this.demoTexture.colorSpace = THREE.NoColorSpace;
    this.demoTexture.minFilter = THREE.LinearFilter;
    this.demoTexture.magFilter = THREE.LinearFilter;
    this.demoTexture.generateMipmaps = false;
    this.demoTexture.needsUpdate = true;

    const geometry = new THREE.PlaneGeometry(1, 1, 36, 24);
    this.material = new THREE.ShaderMaterial({
      vertexShader: curvedPlaneVertexShader,
      fragmentShader: curvedPlaneFragmentShader,
      transparent: true,
      depthWrite: true,
      depthTest: true,
      uniforms: {
        uMap: { value: this.demoTexture },
        uScreenPaint: { value: screenPaintTexture },
        uShowRatio: { value: 1 },
        uFromCenter: { value: new THREE.Vector2(0, 0) },
        uFromSize: { value: new THREE.Vector2(4, 2.25) },
        uFromSizePx: { value: new THREE.Vector2(420, 236) },
        uToCenter: { value: new THREE.Vector2(0, 0) },
        uToSize: { value: new THREE.Vector2(8, 4.5) },
        uToSizePx: { value: new THREE.Vector2(1024, 576) },
        uRadiusPx: { value: 20.0 },
        uTexAspect: { value: DEMO_W / DEMO_H },
        uTime: { value: 0 },
        uHover: { value: 0 },
        uOpacity: { value: 1 },
        uPointerLocal: { value: new THREE.Vector2(0.5, 0.5) },
      },
    });

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 10;
  }

  setAnchor(el: HTMLElement | null): void {
    this.stageAnchorEl = el;
  }

  setThumbAnchor(el: HTMLElement | null): void {
    this.thumbAnchorEl = el;
  }

  setHover(hovered: boolean): void {
    this.isHovered = hovered;
  }

  subscribeMorph(fn: MorphListener): () => void {
    this.morphListeners.add(fn);
    if (this.lastEmittedRatio >= 0) {
      fn(this.lastEmittedRatio);
    }
    return () => {
      this.morphListeners.delete(fn);
    };
  }

  private emitMorphRatio(ratio: number): void {
    if (Math.abs(ratio - this.lastEmittedRatio) < 0.0005) return;
    this.lastEmittedRatio = ratio;
    for (const fn of this.morphListeners) {
      fn(ratio);
    }
  }

  setVideoSource(video: HTMLVideoElement | null): void {
    if (this.videoElement === video) return;
    this.videoElement = video;

    if (this.videoTexture) {
      this.videoTexture.dispose();
      this.videoTexture = null;
    }

    if (video) {
      const vt = new THREE.VideoTexture(video);
      vt.colorSpace = THREE.NoColorSpace;
      vt.minFilter = THREE.LinearFilter;
      vt.magFilter = THREE.LinearFilter;
      vt.generateMipmaps = false;
      this.videoTexture = vt;
      this.material.uniforms.uMap.value = vt;
    } else {
      this.material.uniforms.uMap.value = this.demoTexture;
      this.material.uniforms.uTexAspect.value = DEMO_W / DEMO_H;
    }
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

    if (!this.stageAnchorEl || !this.stageAnchorEl.isConnected) {
      this.mesh.visible = false;
      return false;
    }

    const stageRect = this.stageAnchorEl.getBoundingClientRect();
    const hasThumb =
      Boolean(this.thumbAnchorEl && this.thumbAnchorEl.isConnected) &&
      viewportW > 768 &&
      !reducedMotion;
    const thumbRect = hasThumb ? this.thumbAnchorEl!.getBoundingClientRect() : null;

    // Determine visibility across the combined bounding span of thumb + stage
    const pad = 180;
    const minTop = thumbRect ? Math.min(thumbRect.top, stageRect.top) : stageRect.top;
    const maxBottom = thumbRect ? Math.max(thumbRect.bottom, stageRect.bottom) : stageRect.bottom;
    const visible = stageRect.width > 4 && stageRect.height > 4 && maxBottom > -pad && minTop < viewportH + pad;

    if (!visible) {
      this.mesh.visible = false;
      return false;
    }
    this.mesh.visible = true;

    const invW = 1 / Math.max(1, viewportW);
    const invH = 1 / Math.max(1, viewportH);

    // Map stageRect into z=0 world coordinates
    const toW = stageRect.width * invW * frustumW;
    const toH = stageRect.height * invH * frustumH;
    const toX = ((stageRect.left + stageRect.width * 0.5) * invW - 0.5) * frustumW;
    const toY = (0.5 - (stageRect.top + stageRect.height * 0.5) * invH) * frustumH;

    let fromX = toX;
    let fromY = toY;
    let fromW = toW;
    let fromH = toH;
    let fromPxW = stageRect.width;
    let fromPxH = stageRect.height;
    let showRatio = 1;

    if (thumbRect && thumbRect.width > 4 && thumbRect.height > 4) {
      fromW = thumbRect.width * invW * frustumW;
      fromH = thumbRect.height * invH * frustumH;
      fromX = ((thumbRect.left + thumbRect.width * 0.5) * invW - 0.5) * frustumW;
      fromY = (0.5 - (thumbRect.top + thumbRect.height * 0.5) * invH) * frustumH;
      fromPxW = thumbRect.width;
      fromPxH = thumbRect.height;

      // Deterministic scroll progress from thumb passing viewport center (0) to stage centering (1)
      const thumbCenterY = thumbRect.top + thumbRect.height * 0.5;
      const stageCenterY = stageRect.top + stageRect.height * 0.5;
      const span = stageCenterY - thumbCenterY;
      if (span > 24) {
        const focusLine = viewportH * 0.52;
        showRatio = clamp((focusLine - thumbCenterY) / span, 0, 1);
      } else {
        showRatio = 1;
      }
    }

    this.emitMorphRatio(showRatio);

    // Pointer interaction relative to the currently active frame bounds
    const activeRect = showRatio < 0.45 && thumbRect ? thumbRect : stageRect;
    const insideRect =
      pointerActive &&
      pointerClientX >= activeRect.left &&
      pointerClientX <= activeRect.right &&
      pointerClientY >= activeRect.top &&
      pointerClientY <= activeRect.bottom;

    const targetHover = this.isHovered || insideRect ? 1 : 0;
    const localU = clamp((pointerClientX - activeRect.left) / Math.max(1, activeRect.width), 0, 1);
    const localV = clamp(1 - (pointerClientY - activeRect.top) / Math.max(1, activeRect.height), 0, 1);

    const hoverVal = reducedMotion
      ? targetHover * 0.25
      : clamp(this.hoverSpring.update(dt, targetHover), 0, 1.2);
    const smoothU = this.pointerXSpring.update(dt, targetHover > 0 ? localU : 0.5);
    const smoothV = this.pointerYSpring.update(dt, targetHover > 0 ? localV : 0.5);

    // Update texture: 12fps Canvas2D throttled & PAUSED during rapid scroll for zero GPU stutter
    if (this.videoTexture && this.videoElement && this.videoElement.readyState >= 2) {
      if (this.videoElement.videoWidth > 0 && this.videoElement.videoHeight > 0) {
        this.material.uniforms.uTexAspect.value =
          this.videoElement.videoWidth / this.videoElement.videoHeight;
      }
      this.material.uniforms.uMap.value = this.videoTexture;
      this.videoTexture.needsUpdate = true;
    } else {
      this.material.uniforms.uMap.value = this.demoTexture;
      this.material.uniforms.uTexAspect.value = DEMO_W / DEMO_H;

      const isScrollingFast = Math.abs(scrollVelocity) > SCROLL_UPLOAD_PAUSE_THRESHOLD;
      if (this.lastUploadedVersion < 0 || !isScrollingFast) {
        this.demoRenderer.update(time, showRatio);
        if (this.demoRenderer.frameVersion !== this.lastUploadedVersion) {
          this.demoTexture.needsUpdate = true;
          this.lastUploadedVersion = this.demoRenderer.frameVersion;
        }
      }
    }

    const edgeOpacity =
      smoothstep(-pad, 16, maxBottom) * (1 - smoothstep(viewportH - 16, viewportH + pad, minTop));

    const u = this.material.uniforms;
    u.uShowRatio.value = showRatio;
    u.uFromCenter.value.set(fromX, fromY);
    u.uFromSize.value.set(fromW, fromH);
    u.uFromSizePx.value.set(fromPxW, fromPxH);
    u.uToCenter.value.set(toX, toY);
    u.uToSize.value.set(toW, toH);
    u.uToSizePx.value.set(stageRect.width, stageRect.height);
    u.uTime.value = time;
    u.uHover.value = hoverVal;
    u.uOpacity.value = clamp(edgeOpacity, 0, 1);
    u.uPointerLocal.value.set(smoothU, smoothV);

    return true;
  }

  dispose(): void {
    this.morphListeners.clear();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.demoTexture.dispose();
    this.videoTexture?.dispose();
    this.demoRenderer.dispose();
  }
}
