/**
 * Hero director: owns WebGL2 renderer, post-FX pipeline, lazy scene lifecycle,
 * rotation scheduling, transitions, event punches, callout projection, and adaptive quality.
 */
import * as THREE from "three";
import type { HudEvent, HudSignals } from "../../data/types";
import type { HeroReply } from "../protocol";
import { SCENE_LOADERS } from "../scenes/index";
import {
  HERO_SCENE_IDS,
  type HeroCallout,
  type HeroScene,
  type HeroSceneId,
  type HeroTransitionKind,
  type QualityTier,
} from "../types";
import { createPostFxPipeline, type PostFxPipeline } from "./postFx";
import {
  createQualityState,
  getTransitionDurationMs,
  pickNextScene,
  pickRotationIntervalMs,
  pickTransition,
  stepQualityState,
  updateMaxDpr,
  type AdaptiveQualityState,
} from "./schedule";
import { createTextSprites, type ManagedTextSprites } from "./textSprites";

const EMPTY_SIGNALS: HudSignals = {
  at: 0,
  sessions: [],
  links: [],
  counts: { working: 0, blocked: 0, idle: 0, sleeping: 0, total: 0 },
  totals: {
    tokensOutPerMin: 0,
    bytesPerSec: 0,
    memoryMb: 0,
    cpuPct: null,
    mcpInFlight: 0,
    quotaPct: null,
    costUsd: null,
    turnsToday: 0,
  },
  music: { playing: false, palette: null },
};

const SLOW_FRAME_INTERVAL_MS = 1000 / 30;
const CALLOUT_INTERVAL_MS = 50;
const STATS_INTERVAL_MS = 500;
const PUNCH_DURATION_MS = 250;
const BLIP_DURATION_MS = 140;

interface MountedScene {
  id: HeroSceneId;
  scene: HeroScene;
  threeScene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  baseFov: number;
  startMs: number;
}

interface ActiveTransition {
  kind: HeroTransitionKind;
  startMs: number;
  durationMs: number;
  irisCenterX: number;
  irisCenterY: number;
  incoming: MountedScene;
}

export interface HeroDirectorInit {
  canvas: OffscreenCanvas;
  width: number;
  height: number;
  dpr: number;
  pinned: HeroSceneId | null;
  post: (reply: HeroReply) => void;
}

export class HeroDirector {
  private readonly post: (reply: HeroReply) => void;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly postFx: PostFxPipeline;
  private readonly textSprites: ManagedTextSprites;

  private width: number;
  private height: number;
  private qualityState: AdaptiveQualityState;
  private pinned: HeroSceneId | null;
  private mode: "live" | "slow" | "paused" = "live";
  private signals: HudSignals = EMPTY_SIGNALS;

  private active: MountedScene | null = null;
  private transition: ActiveTransition | null = null;
  private lastTransitionKind: HeroTransitionKind | null = null;
  private loadGen = 0;
  private loadingScene = false;
  private nextRotateAtMs = 0;

  private rafId = 0;
  private disposed = false;
  private lastTickMs = 0;
  private lastSlowRenderMs = 0;
  private lastCalloutMs = 0;
  private lastStatsMs = 0;
  private statsFrames = 0;
  private statsAccumMs = 0;
  private punchStartMs = -10_000;
  private blipStartMs = -10_000;

  private readonly projVec = new THREE.Vector3();
  private readonly irisFallbackCenter = { x: 0.58, y: 0.44 };

  constructor(init: HeroDirectorInit) {
    this.post = init.post;
    this.width = Math.max(1, Math.floor(init.width));
    this.height = Math.max(1, Math.floor(init.height));
    this.pinned = init.pinned;
    this.qualityState = createQualityState(init.dpr, 3);

    this.renderer = new THREE.WebGLRenderer({
      canvas: init.canvas as unknown as HTMLCanvasElement,
      antialias: false,
      powerPreference: "high-performance",
      alpha: false,
    });
    this.renderer.setPixelRatio(this.qualityState.dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x050507, 1);

    this.postFx = createPostFxPipeline(this.width, this.height, this.qualityState.dpr);
    this.textSprites = createTextSprites(this.qualityState.dpr);

    const initialId = this.pinned ?? pickNextScene(null, HERO_SCENE_IDS);
    void this.bootInitialScene(initialId);
  }

  private async bootInitialScene(id: HeroSceneId): Promise<void> {
    const gen = ++this.loadGen;
    // Give JetBrains Mono a brief head start so frame 1 labels render cleanly without stalling.
    await Promise.race([
      this.textSprites.ready,
      new Promise<void>((resolve) => setTimeout(resolve, 400)),
    ]);
    if (this.disposed || gen !== this.loadGen) return;

    const mounted = await this.loadAndInitScene(id);
    if (!mounted || this.disposed || gen !== this.loadGen) {
      if (mounted) this.disposeMounted(mounted);
      return;
    }

    const now = performance.now();
    mounted.startMs = now;
    this.active = mounted;
    this.nextRotateAtMs = now + pickRotationIntervalMs();
    this.post({
      type: "scene",
      id: mounted.id,
      title: mounted.scene.title,
      palette: mounted.scene.palette,
    });
    this.postCallouts(now);
    this.post({ type: "ready" });
    this.startLoop();
  }

  private async loadAndInitScene(id: HeroSceneId): Promise<MountedScene | null> {
    try {
      const factory = await SCENE_LOADERS[id]();
      const scene = factory();
      const threeScene = new THREE.Scene();
      threeScene.background = new THREE.Color(scene.palette.bg);
      const camera = new THREE.PerspectiveCamera(48, this.width / this.height, 0.1, 200);

      await scene.init({
        renderer: this.renderer,
        scene: threeScene,
        camera,
        width: this.width,
        height: this.height,
        dpr: this.qualityState.dpr,
        quality: this.qualityState.quality,
        text: this.textSprites,
      });

      camera.aspect = this.width / this.height;
      camera.updateProjectionMatrix();

      return {
        id,
        scene,
        threeScene,
        camera,
        baseFov: camera.fov,
        startMs: performance.now(),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: "error", message: `Scene "${id}" failed to load: ${message}` });
      return null;
    }
  }

  private disposeMounted(mounted: MountedScene): void {
    try {
      mounted.scene.dispose();
    } catch {
      // Scene disposal errors must not crash the worker teardown.
    }
    mounted.threeScene.clear();
  }

  private startLoop(): void {
    if (this.disposed || this.mode === "paused" || this.rafId !== 0) return;
    this.lastTickMs = 0;
    this.lastSlowRenderMs = 0;
    this.rafId = requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private readonly tick = (nowMs: number): void => {
    if (this.disposed || this.mode === "paused") {
      this.rafId = 0;
      return;
    }

    this.rafId = requestAnimationFrame(this.tick);

    if (this.mode === "slow" && this.lastSlowRenderMs > 0) {
      if (nowMs - this.lastSlowRenderMs < SLOW_FRAME_INTERVAL_MS - 1.5) {
        return;
      }
    }

    const rawDtMs = this.lastTickMs > 0 ? nowMs - this.lastTickMs : 1000 / 60;
    this.lastTickMs = nowMs;
    this.lastSlowRenderMs = nowMs;
    const dtMs = Math.min(100, Math.max(0, rawDtMs));
    const dtSec = dtMs / 1000;

    if (!this.active) return;

    // Auto-rotation check.
    if (
      this.pinned === null &&
      this.transition === null &&
      !this.loadingScene &&
      nowMs >= this.nextRotateAtMs
    ) {
      const nextId = pickNextScene(this.active.id, HERO_SCENE_IDS);
      void this.beginTransition(nextId);
    }

    // Update adaptive quality only in live mode (30 fps cap in slow mode would falsely step down).
    // Allow up to 500 ms so genuinely struggling GPUs (2-7 fps) still step down while tab sleeps are ignored.
    if (this.mode === "live" && rawDtMs > 0 && rawDtMs < 500) {
      const res = stepQualityState(this.qualityState, rawDtMs, Math.min(250, rawDtMs));
      this.qualityState = res.state;
      if (res.dprChanged) {
        this.applyDpr(this.qualityState.dpr);
      }
      if (res.qualityChanged) {
        this.applyQuality(this.qualityState.quality);
      }
    }

    // Compute global punch & blip envelopes.
    let exposure = 1.0;
    let chroma = 0.0009;
    let fovBoost = 0;

    const punchAge = nowMs - this.punchStartMs;
    if (punchAge >= 0 && punchAge < PUNCH_DURATION_MS) {
      const p = punchAge / PUNCH_DURATION_MS;
      const env = Math.pow(1 - p, 2.2) * (p < 0.08 ? p / 0.08 : 1);
      exposure += env * 0.52;
      chroma += env * 0.0095;
      fovBoost = env * 0.017;
    }

    const blipAge = nowMs - this.blipStartMs;
    if (blipAge >= 0 && blipAge < BLIP_DURATION_MS) {
      const b = 1 - blipAge / BLIP_DURATION_MS;
      chroma += b * b * 0.0045;
    }

    // Update active scene (and incoming scene if transitioning).
    const activeT = Math.max(0, (nowMs - this.active.startMs) / 1000);
    this.active.scene.update(activeT, dtSec, this.signals);
    this.applyFovKick(this.active, fovBoost);

    let transitionKind: HeroTransitionKind | null = null;
    let transitionProgress = 0;
    let irisX = this.irisFallbackCenter.x;
    let irisY = this.irisFallbackCenter.y;
    let incoming: MountedScene | null = null;

    if (this.transition) {
      const tr = this.transition;
      incoming = tr.incoming;
      transitionKind = tr.kind;
      transitionProgress = Math.min(1, Math.max(0, (nowMs - tr.startMs) / tr.durationMs));
      irisX = tr.irisCenterX;
      irisY = tr.irisCenterY;

      const incT = Math.max(0, (nowMs - incoming.startMs) / 1000);
      incoming.scene.update(incT, dtSec, this.signals);
      this.applyFovKick(incoming, fovBoost);
    }

    this.postFx.render(
      this.renderer,
      this.active.threeScene,
      this.active.camera,
      incoming ? incoming.threeScene : null,
      incoming ? incoming.camera : null,
      dtSec,
      {
        timeSec: nowMs / 1000,
        exposure,
        chroma,
        transitionKind,
        transitionProgress,
        irisCenterX: irisX,
        irisCenterY: irisY,
      },
    );

    // Finish transition cleanly after the final frame at progress >= 1.
    if (this.transition && transitionProgress >= 1) {
      const prev = this.active;
      const next = this.transition.incoming;
      this.restoreFov(prev);
      this.active = next;
      this.transition = null;
      this.disposeMounted(prev);
      this.nextRotateAtMs = nowMs + pickRotationIntervalMs();
      this.post({
        type: "scene",
        id: next.id,
        title: next.scene.title,
        palette: next.scene.palette,
      });
      this.postCallouts(nowMs);
    } else if (nowMs - this.lastCalloutMs >= CALLOUT_INTERVAL_MS) {
      this.postCallouts(nowMs);
    }

    // Stats reporting every 500 ms.
    this.statsFrames++;
    this.statsAccumMs += rawDtMs;
    if (this.lastStatsMs === 0) {
      this.lastStatsMs = nowMs;
    } else if (nowMs - this.lastStatsMs >= STATS_INTERVAL_MS) {
      const elapsed = nowMs - this.lastStatsMs;
      const fps = Math.round((this.statsFrames * 1000) / Math.max(1, elapsed));
      const frameMs = Number((this.statsAccumMs / Math.max(1, this.statsFrames)).toFixed(2));
      this.post({
        type: "stats",
        stats: {
          fps,
          frameMs,
          quality: this.qualityState.quality,
        },
      });
      this.lastStatsMs = nowMs;
      this.statsFrames = 0;
      this.statsAccumMs = 0;
    }
  };

  private applyFovKick(mounted: MountedScene, boostFrac: number): void {
    const targetFov = mounted.baseFov * (1 + boostFrac);
    if (Math.abs(mounted.camera.fov - targetFov) > 1e-4) {
      mounted.camera.fov = targetFov;
      mounted.camera.updateProjectionMatrix();
    }
  }

  private restoreFov(mounted: MountedScene): void {
    if (Math.abs(mounted.camera.fov - mounted.baseFov) > 1e-4) {
      mounted.camera.fov = mounted.baseFov;
      mounted.camera.updateProjectionMatrix();
    }
  }

  private pickIrisCenterUv(): { x: number; y: number } {
    if (this.active?.scene.anchors) {
      const anchors = this.active.scene.anchors();
      const cam = this.active.camera;
      for (let i = 0; i < anchors.length; i++) {
        this.projVec.copy(anchors[i].position).project(cam);
        if (this.projVec.z >= -1 && this.projVec.z <= 1) {
          const u = this.projVec.x * 0.5 + 0.5;
          const v = this.projVec.y * 0.5 + 0.5;
          if (u >= 0.08 && u <= 0.92 && v >= 0.08 && v <= 0.92) {
            return { x: u, y: v };
          }
        }
      }
    }
    // Off-center fallback avoiding dead center.
    const angle = Math.random() * Math.PI * 2;
    const radius = 0.14 + Math.random() * 0.12;
    return {
      x: 0.5 + Math.cos(angle) * radius,
      y: 0.5 + Math.sin(angle) * radius,
    };
  }

  private async beginTransition(targetId: HeroSceneId): Promise<void> {
    if (this.disposed) return;
    if (this.transition) {
      // Finish the in-flight transition cleanly or cancel its incoming scene.
      const prevIncoming = this.transition.incoming;
      this.transition = null;
      this.disposeMounted(prevIncoming);
    }
    if (this.active && this.active.id === targetId) return;

    const gen = ++this.loadGen;
    this.loadingScene = true;
    const incoming = await this.loadAndInitScene(targetId);
    this.loadingScene = false;

    if (!incoming || this.disposed || gen !== this.loadGen) {
      if (incoming) this.disposeMounted(incoming);
      return;
    }

    if (!this.active) {
      incoming.startMs = performance.now();
      this.active = incoming;
      this.nextRotateAtMs = incoming.startMs + pickRotationIntervalMs();
      this.post({
        type: "scene",
        id: incoming.id,
        title: incoming.scene.title,
        palette: incoming.scene.palette,
      });
      this.postCallouts(incoming.startMs);
      this.post({ type: "ready" });
      this.startLoop();
      return;
    }

    const kind = pickTransition(this.lastTransitionKind);
    this.lastTransitionKind = kind;
    const durationMs = getTransitionDurationMs(kind);
    const irisCenter = this.pickIrisCenterUv();
    const now = performance.now();
    incoming.startMs = now;

    this.transition = {
      kind,
      startMs: now,
      durationMs,
      irisCenterX: irisCenter.x,
      irisCenterY: irisCenter.y,
      incoming,
    };

    this.post({ type: "transition", kind, durationMs });
  }

  private postCallouts(nowMs: number): void {
    this.lastCalloutMs = nowMs;
    if (!this.active?.scene.anchors) {
      this.post({ type: "callouts", callouts: [] });
      return;
    }
    const anchors = this.active.scene.anchors();
    const cam = this.active.camera;
    const callouts: HeroCallout[] = [];
    const limit = Math.min(anchors.length, 6);

    for (let i = 0; i < limit; i++) {
      const a = anchors[i];
      this.projVec.copy(a.position).project(cam);
      const x = (this.projVec.x * 0.5 + 0.5) * this.width;
      const y = (-this.projVec.y * 0.5 + 0.5) * this.height;
      const visible =
        this.projVec.z >= -1 &&
        this.projVec.z <= 1 &&
        x >= -40 &&
        x <= this.width + 40 &&
        y >= -40 &&
        y <= this.height + 40;
      callouts.push({
        id: a.id,
        x,
        y,
        visible,
        label: a.label,
        sub: a.sub,
        tone: a.tone,
      });
    }

    this.post({ type: "callouts", callouts });
  }

  private applyDpr(dpr: number): void {
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.postFx.resize(this.width, this.height, dpr);
    this.textSprites.setDpr(dpr);
  }

  private applyQuality(quality: QualityTier): void {
    this.active?.scene.setQuality?.(quality);
    this.transition?.incoming.scene.setQuality?.(quality);
  }

  resize(width: number, height: number, dpr: number): void {
    if (this.disposed) return;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));

    const res = updateMaxDpr(this.qualityState, dpr);
    this.qualityState = res.state;
    const aspect = this.width / this.height;

    this.renderer.setPixelRatio(this.qualityState.dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.postFx.resize(this.width, this.height, this.qualityState.dpr);
    this.textSprites.setDpr(this.qualityState.dpr);

    if (this.active) {
      this.active.camera.aspect = aspect;
      this.active.camera.updateProjectionMatrix();
      this.active.scene.resize?.(this.width, this.height);
    }
    if (this.transition) {
      this.transition.incoming.camera.aspect = aspect;
      this.transition.incoming.camera.updateProjectionMatrix();
      this.transition.incoming.scene.resize?.(this.width, this.height);
    }
  }

  setSignals(signals: HudSignals): void {
    this.signals = signals;
  }

  pushEvents(events: readonly HudEvent[]): void {
    if (this.disposed || events.length === 0) return;
    const now = performance.now();
    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      this.active?.scene.onEvent?.(event);
      this.transition?.incoming.scene.onEvent?.(event);
      if (event.kind === "turn-complete") {
        this.punchStartMs = now;
      } else if (event.kind === "message") {
        this.blipStartMs = now;
      }
    }
  }

  setMode(mode: "live" | "slow" | "paused"): void {
    if (this.disposed || this.mode === mode) return;
    this.mode = mode;
    if (mode === "paused") {
      this.stopLoop();
    } else {
      this.lastTickMs = 0;
      this.lastSlowRenderMs = 0;
      this.lastStatsMs = 0;
      this.statsFrames = 0;
      this.statsAccumMs = 0;
      this.startLoop();
    }
  }

  setPinned(scene: HeroSceneId | null): void {
    if (this.disposed) return;
    this.pinned = scene;
    if (scene === null) {
      this.nextRotateAtMs = performance.now() + pickRotationIntervalMs();
      return;
    }
    if (this.active && this.active.id === scene && !this.transition) return;
    void this.beginTransition(scene);
  }

  next(): void {
    if (this.disposed) return;
    const currentId = this.transition?.incoming.id ?? this.active?.id ?? null;
    const targetId = pickNextScene(currentId, HERO_SCENE_IDS);
    this.nextRotateAtMs = performance.now() + pickRotationIntervalMs();
    void this.beginTransition(targetId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadGen++;
    this.stopLoop();
    if (this.transition) {
      this.disposeMounted(this.transition.incoming);
      this.transition = null;
    }
    if (this.active) {
      this.disposeMounted(this.active);
      this.active = null;
    }
    this.postFx.dispose();
    this.textSprites.disposeAll();
    this.renderer.dispose();
  }
}
