import * as THREE from "three";
import type { ModuleCardSpec, WebGLStageCallbacks } from "../contracts";
import { flowAudio } from "../flowAudio";
import { scrollStore } from "../scrollStore";
import { CurvedShowcaseMesh } from "./CurvedShowcaseMesh";
import { HeroNodesScene } from "./HeroNodesScene";
import { ModuleCardsScene } from "./ModuleCardsScene";
import { PortalTunnelScene } from "./PortalTunnelScene";
import { RibbonLineScene } from "./RibbonLineScene";
import { ScreenPaintFBO } from "./ScreenPaintFBO";

const MAIN_CAMERA_FOV = 42;
const MAIN_CAMERA_Z = 10;
const MAX_DPR = 1.75;

type MorphListener = (ratio: number) => void;

/**
 * Unified single-renderer WebGL stage coordinating all Velox landing scenes:
 * - HeroNodesScene (14 monumental hollow 3-axis crosses inside a 20px-rounded #111319 studio window)
 * - RibbonLineScene (flat 2D vector-sharp HSV ribbon locked 1:1 to #velox-reel scroll)
 * - CurvedShowcaseMesh (Lusion vertex-staggered liquid morph from thumb -> trapezoid -> stage)
 * - ModuleCardsScene (6 DOMRect-synced static-baked module planes with 100% GPU hover/ripple)
 * - PortalTunnelScene (40-ring instanced architectural tunnel with rounded aperture open)
 */
export class WebGLStage {
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks?: WebGLStageCallbacks;
  private renderer: THREE.WebGLRenderer | null = null;

  private readonly mainCamera = new THREE.PerspectiveCamera(MAIN_CAMERA_FOV, 16 / 9, 0.1, 100);
  private readonly domSyncScene = new THREE.Scene();

  private screenPaint: ScreenPaintFBO | null = null;
  private heroScene: HeroNodesScene | null = null;
  private ribbonLine: RibbonLineScene | null = null;
  private curvedShowcase: CurvedShowcaseMesh | null = null;
  private moduleCards: ModuleCardsScene | null = null;
  private portalTunnel: PortalTunnelScene | null = null;

  private viewportW = 1280;
  private viewportH = 720;
  private frustumW = 12;
  private frustumH = 7;
  private dpr = 1;

  private pointerClientX = 0;
  private pointerClientY = 0;
  private pointerNdcX = 0;
  private pointerNdcY = 0;
  private pointerUvX = 0.5;
  private pointerUvY = 0.5;
  private prevPointerUvX = 0.5;
  private prevPointerUvY = 0.5;
  private pointerActive = false;

  private rafId = 0;
  private running = false;
  private disposed = false;
  private failed = false;
  private contextLost = false;
  private lastTimeMs = 0;
  private elapsedSec = 0;

  constructor(canvas: HTMLCanvasElement, callbacks?: WebGLStageCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.mainCamera.position.set(0, 0, MAIN_CAMERA_Z);
    this.mainCamera.lookAt(0, 0, 0);

    try {
      const renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
        premultipliedAlpha: true,
      });
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = false;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.04;
      this.renderer = renderer;

      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);

      this.screenPaint = new ScreenPaintFBO(w, h);
      this.heroScene = new HeroNodesScene(renderer);
      this.ribbonLine = new RibbonLineScene();
      this.curvedShowcase = new CurvedShowcaseMesh(this.screenPaint.texture);
      this.moduleCards = new ModuleCardsScene(this.screenPaint.texture);
      this.portalTunnel = new PortalTunnelScene();

      this.domSyncScene.add(this.curvedShowcase.mesh);
      this.domSyncScene.add(this.moduleCards.group);

      this.updateViewportMetrics();
      this.bindEvents();
      this.callbacks?.onReady?.();
    } catch (err) {
      this.failed = true;
      const reason = err instanceof Error ? err.message : "Failed to initialize WebGL renderer";
      this.callbacks?.onFallback?.(reason);
    }
  }

  start(): void {
    if (this.disposed || this.failed || this.running || !this.renderer) return;
    this.running = true;
    this.lastTimeMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.onFrame);
  }

  registerHeroAnchor(el: HTMLElement | null): void {
    this.heroScene?.setAnchor(el);
  }

  registerReelAnchor(el: HTMLElement | null): void {
    this.curvedShowcase?.setAnchor(el);
  }

  registerReelThumbAnchor(el: HTMLElement | null): void {
    this.curvedShowcase?.setThumbAnchor(el);
  }

  registerModuleCard(spec: ModuleCardSpec, el: HTMLElement | null): void {
    this.moduleCards?.registerCard(spec, el);
  }

  setModuleHover(id: string | null): void {
    this.moduleCards?.setHover(id);
  }

  setReelHover(hovered: boolean): void {
    this.curvedShowcase?.setHover(hovered);
  }

  setReelVideoSource(video: HTMLVideoElement | null): void {
    this.curvedShowcase?.setVideoSource(video);
  }

  triggerHeroPulse(): void {
    this.heroScene?.triggerPulse();
  }

  subscribeReelMorph(fn: MorphListener): () => void {
    if (!this.curvedShowcase) return () => {};
    return this.curvedShowcase.subscribeMorph(fn);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    window.cancelAnimationFrame(this.rafId);
    this.rafId = 0;

    this.unbindEvents();

    this.heroScene?.dispose();
    this.ribbonLine?.dispose();
    this.curvedShowcase?.dispose();
    this.moduleCards?.dispose();
    this.portalTunnel?.dispose();
    this.screenPaint?.dispose();

    this.heroScene = null;
    this.ribbonLine = null;
    this.curvedShowcase = null;
    this.moduleCards = null;
    this.portalTunnel = null;
    this.screenPaint = null;

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
  }

  private bindEvents(): void {
    window.addEventListener("resize", this.handleResize, { passive: true });
    window.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    window.addEventListener("pointerleave", this.handlePointerLeave, { passive: true });
    window.addEventListener("blur", this.handlePointerLeave, { passive: true });
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
  }

  private unbindEvents(): void {
    window.removeEventListener("resize", this.handleResize);
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerleave", this.handlePointerLeave);
    window.removeEventListener("blur", this.handlePointerLeave);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.removeEventListener("webglcontextrestored", this.handleContextRestored, false);
  }

  private updateViewportMetrics(): void {
    if (!this.renderer) return;
    this.viewportW = Math.max(1, window.innerWidth);
    this.viewportH = Math.max(1, window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const aspect = this.viewportW / this.viewportH;

    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.viewportW, this.viewportH, false);

    this.mainCamera.aspect = aspect;
    this.mainCamera.updateProjectionMatrix();

    const vFovRad = THREE.MathUtils.degToRad(MAIN_CAMERA_FOV);
    this.frustumH = 2 * Math.tan(vFovRad * 0.5) * MAIN_CAMERA_Z;
    this.frustumW = this.frustumH * aspect;

    this.screenPaint?.resize(this.viewportW, this.viewportH);
    this.portalTunnel?.resize(this.viewportW, this.viewportH, this.dpr);
  }

  private readonly handleResize = (): void => {
    if (this.disposed) return;
    this.updateViewportMetrics();
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    this.pointerClientX = e.clientX;
    this.pointerClientY = e.clientY;
    const nx = e.clientX / Math.max(1, this.viewportW);
    const ny = e.clientY / Math.max(1, this.viewportH);
    this.pointerUvX = nx;
    this.pointerUvY = 1 - ny;
    this.pointerNdcX = nx * 2 - 1;
    this.pointerNdcY = -(ny * 2 - 1);
    this.pointerActive = true;
  };

  private readonly handlePointerLeave = (): void => {
    this.pointerActive = false;
  };

  private readonly handleVisibilityChange = (): void => {
    if (!this.running || this.disposed) return;
    if (document.hidden) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    } else if (this.rafId === 0 && !this.contextLost) {
      this.lastTimeMs = performance.now();
      this.rafId = window.requestAnimationFrame(this.onFrame);
    }
  };

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    window.cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.callbacks?.onFallback?.("webglcontextlost");
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed) return;
    this.contextLost = false;
    this.updateViewportMetrics();
    if (this.running && !document.hidden && this.rafId === 0) {
      this.lastTimeMs = performance.now();
      this.rafId = window.requestAnimationFrame(this.onFrame);
    }
  };

  private readonly onFrame = (nowMs: number): void => {
    if (!this.running || this.disposed || this.contextLost || !this.renderer) return;

    const dt =
      this.lastTimeMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - this.lastTimeMs) / 1000)) : 1 / 60;
    this.lastTimeMs = nowMs;
    this.elapsedSec += dt;

    const snap = scrollStore.getSnapshot();
    const audioAmp = flowAudio.getAmplitude();

    const ptrVelX = ((this.pointerUvX - this.prevPointerUvX) / Math.max(0.008, dt)) * 0.22;
    const ptrVelY = ((this.pointerUvY - this.prevPointerUvY) / Math.max(0.008, dt)) * 0.22;
    this.prevPointerUvX = this.pointerUvX;
    this.prevPointerUvY = this.pointerUvY;

    const { hero, reel, portal } = snap.sections;

    // 1. Update scenes with strict per-section culling
    const heroActive =
      this.heroScene !== null &&
      (hero.isInView || (hero.height === 0 && snap.scrollY < this.viewportH * 1.5))
        ? this.heroScene.updateAndRender({
            renderer: this.renderer,
            dt,
            time: this.elapsedSec,
            viewportW: this.viewportW,
            viewportH: this.viewportH,
            frustumW: this.frustumW,
            frustumH: this.frustumH,
            dpr: this.dpr,
            pointerClientX: this.pointerClientX,
            pointerClientY: this.pointerClientY,
            pointerActive: this.pointerActive,
            heroEnterProgress: hero.enterProgress,
            scrollY: snap.scrollY,
            scrollVelocity: snap.velocity,
            audioAmp,
            reducedMotion: snap.reducedMotion,
          })
        : false;

    const ribbonActive =
      this.ribbonLine !== null
        ? this.ribbonLine.update({
            viewportW: this.viewportW,
            viewportH: this.viewportH,
            scrollY: snap.scrollY,
            reelTopDoc: reel.top,
            reelHeightDoc: reel.height,
          })
        : false;

    const showcaseActive =
      this.curvedShowcase !== null
        ? this.curvedShowcase.update({
            dt,
            time: this.elapsedSec,
            viewportW: this.viewportW,
            viewportH: this.viewportH,
            frustumW: this.frustumW,
            frustumH: this.frustumH,
            pointerClientX: this.pointerClientX,
            pointerClientY: this.pointerClientY,
            pointerActive: this.pointerActive,
            scrollVelocity: snap.velocity,
            reducedMotion: snap.reducedMotion,
          })
        : false;

    const modulesActive =
      this.moduleCards !== null
        ? this.moduleCards.update({
            dt,
            time: this.elapsedSec,
            viewportW: this.viewportW,
            viewportH: this.viewportH,
            frustumW: this.frustumW,
            frustumH: this.frustumH,
            pointerClientX: this.pointerClientX,
            pointerClientY: this.pointerClientY,
            pointerActive: this.pointerActive,
            scrollVelocity: snap.velocity,
            reducedMotion: snap.reducedMotion,
          })
        : false;

    const portalActive =
      this.portalTunnel !== null &&
      (portal.isInView || (portal.enterProgress > 0.02 && portal.enterProgress < 0.99))
        ? this.portalTunnel.update({
            dt,
            time: this.elapsedSec,
            portalEnter: portal.enterProgress,
            portalSticky: portal.stickyProgress,
            portalInView: portal.isInView,
            pointerNdcX: this.pointerNdcX,
            pointerNdcY: this.pointerNdcY,
            audioAmp,
            reducedMotion: snap.reducedMotion,
          })
        : false;

    // 2. Update cursor velocity FBO only when showcase or module cards are visible
    if (this.screenPaint && (showcaseActive || modulesActive) && !snap.reducedMotion) {
      this.screenPaint.update(
        this.renderer,
        this.pointerUvX,
        this.pointerUvY,
        ptrVelX,
        ptrVelY,
        dt,
        this.pointerActive,
      );
    }

    // 3. Layered compositing pass onto the transparent canvas
    this.renderer.setRenderTarget(null);
    this.renderer.clear();

    if (ribbonActive && this.ribbonLine) {
      this.renderer.render(this.ribbonLine.scene, this.ribbonLine.camera);
    }

    if (heroActive && this.heroScene) {
      this.renderer.clearDepth();
      this.renderer.render(this.heroScene.compositeScene, this.mainCamera);
    }

    if (showcaseActive || modulesActive) {
      this.renderer.clearDepth();
      this.renderer.render(this.domSyncScene, this.mainCamera);
    }

    if (portalActive && this.portalTunnel) {
      this.renderer.clearDepth();
      this.renderer.render(this.portalTunnel.scene, this.portalTunnel.camera);
    }

    this.rafId = window.requestAnimationFrame(this.onFrame);
  };
}

/* -------------------------------------------------------------------------- */
/* Persistent singleton registry (buffers anchors & listeners before attach)  */
/* -------------------------------------------------------------------------- */

let attachedStage: WebGLStage | null = null;
let detachStageMorph: (() => void) | null = null;

let cachedHeroAnchor: HTMLElement | null = null;
let cachedReelAnchor: HTMLElement | null = null;
let cachedReelThumbAnchor: HTMLElement | null = null;
let cachedModuleHover: string | null = null;
let cachedReelHover = false;
let cachedReelVideo: HTMLVideoElement | null = null;
let lastMorphRatio = 0;

const cachedModuleCards = new Map<string, { spec: ModuleCardSpec; el: HTMLElement }>();
const cachedMorphListeners = new Set<MorphListener>();

export const webglRegistry = {
  attach(stage: WebGLStage | null): void {
    detachStageMorph?.();
    detachStageMorph = null;
    attachedStage = stage;
    if (!stage) return;

    // Replay all buffered anchors, states, and morph subscribers onto the mounted stage
    stage.registerHeroAnchor(cachedHeroAnchor);
    stage.registerReelAnchor(cachedReelAnchor);
    stage.registerReelThumbAnchor(cachedReelThumbAnchor);
    for (const { spec, el } of cachedModuleCards.values()) {
      stage.registerModuleCard(spec, el);
    }
    stage.setModuleHover(cachedModuleHover);
    stage.setReelHover(cachedReelHover);
    stage.setReelVideoSource(cachedReelVideo);

    detachStageMorph = stage.subscribeReelMorph((ratio) => {
      lastMorphRatio = ratio;
      for (const fn of cachedMorphListeners) {
        fn(ratio);
      }
    });
  },

  registerHeroAnchor(el: HTMLElement | null): void {
    cachedHeroAnchor = el;
    attachedStage?.registerHeroAnchor(el);
  },

  registerReelAnchor(el: HTMLElement | null): void {
    cachedReelAnchor = el;
    attachedStage?.registerReelAnchor(el);
  },

  registerReelThumbAnchor(el: HTMLElement | null): void {
    cachedReelThumbAnchor = el;
    attachedStage?.registerReelThumbAnchor(el);
  },

  registerModuleCard(spec: ModuleCardSpec, el: HTMLElement | null): void {
    if (el) {
      cachedModuleCards.set(spec.id, { spec, el });
    } else {
      cachedModuleCards.delete(spec.id);
    }
    attachedStage?.registerModuleCard(spec, el);
  },

  setModuleHover(id: string | null): void {
    cachedModuleHover = id;
    attachedStage?.setModuleHover(id);
  },

  setReelHover(hovered: boolean): void {
    cachedReelHover = hovered;
    attachedStage?.setReelHover(hovered);
  },

  setReelVideoSource(video: HTMLVideoElement | null): void {
    cachedReelVideo = video;
    attachedStage?.setReelVideoSource(video);
  },

  triggerHeroPulse(): void {
    attachedStage?.triggerHeroPulse();
  },

  subscribeReelMorph(fn: MorphListener): () => void {
    cachedMorphListeners.add(fn);
    fn(lastMorphRatio);
    return () => {
      cachedMorphListeners.delete(fn);
    };
  },
};
