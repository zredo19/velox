/**
 * Hero director (Round 2): owns WebGL2 renderer, MSAA HD post-FX pipeline, lazy scene lifecycle,
 * 9-12s rotation scheduling, <=600ms transitions, event punches, callout projection,
 * adaptive quality (DPR cap 2 at Q3/Q2), in-world 3D panels (ctx.panels), mouse orbit/pan/zoom
 * around scene.focus() with 6s idle ease-back, and ~3s camera shot impulses.
 */
import * as THREE from "three";
import type { HudEvent, HudSignals } from "../../data/types";
import type { HeroReply, HeroViewRect } from "../protocol";
import { SCENE_LOADERS } from "../scenes/index";
import {
  HERO_SCENE_IDS,
  type HeroCallout,
  type HeroScene,
  type HeroSceneId,
  type HeroTransitionKind,
  type QualityTier,
} from "../types";
import {
  applyOrbitDrag,
  applyPanDrag,
  applyWheelZoom,
  createOrbitState,
  createShotState,
  DEFAULT_MAX_ZOOM,
  DEFAULT_MIN_ZOOM,
  MAX_PITCH_RAD,
  resetOrbit,
  stepOrbitState,
  stepShotImpulse,
  triggerNextShot,
  type OrbitState,
  type ShotImpulse,
  type ShotState,
} from "./camera";
import { createPanelSprites, type ManagedPanelSprites } from "./panelSprites";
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

interface SavedCamera {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  fov: number;
}

interface MountedScene {
  id: HeroSceneId;
  scene: HeroScene;
  threeScene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  baseFov: number;
  startMs: number;
  saved: SavedCamera;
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
  viewRect?: HeroViewRect | null;
  post: (reply: HeroReply) => void;
}

export class HeroDirector {
  private readonly post: (reply: HeroReply) => void;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly postFx: PostFxPipeline;
  private readonly textSprites: ManagedTextSprites;
  private readonly panelSprites: ManagedPanelSprites;
  private readonly maxMsaaSamples: number;

  private width: number;
  private height: number;
  private qualityState: AdaptiveQualityState;
  private pinned: HeroSceneId | null;
  private mode: "live" | "slow" | "paused" = "live";
  private signals: HudSignals = EMPTY_SIGNALS;
  private viewRect: HeroViewRect | null = null;
  private hasInitialViewRect = false;
  private viewOffsetX = 0;
  private viewOffsetY = 0;
  private targetViewOffsetX = 0;
  private targetViewOffsetY = 0;

  private active: MountedScene | null = null;
  private transition: ActiveTransition | null = null;
  private lastTransitionKind: HeroTransitionKind | null = null;
  private loadGen = 0;
  private loadingScene = false;
  private nextRotateAtMs = 0;

  private orbitState: OrbitState = createOrbitState();
  private shotState: ShotState = createShotState(performance.now());
  private isInteracting = false;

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
  private readonly focusTarget = new THREE.Vector3();
  private readonly offsetVec = new THREE.Vector3();
  private readonly panVec = new THREE.Vector3();
  private readonly rightVec = new THREE.Vector3();
  private readonly upVec = new THREE.Vector3();
  private readonly forwardVec = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly irisFallbackCenter = { x: 0.58, y: 0.44 };

  constructor(init: HeroDirectorInit) {
    this.post = init.post;
    this.width = Math.max(1, Math.floor(init.width));
    this.height = Math.max(1, Math.floor(init.height));
    this.pinned = init.pinned;
    this.qualityState = createQualityState(init.dpr, 3);
    if (init.viewRect !== undefined) {
      this.setViewRect(init.viewRect, true);
    }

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

    const caps = this.renderer.capabilities;
    // Use crisp final-pass FXAA instead of 4x MSAA on HalfFloat targets so additive 6k-curve
    // scenes stay >= 60 fps while diagonals remain anti-aliased and text stays sharp.
    this.maxMsaaSamples = 0;
    const maxAniso = Math.min(8, caps.getMaxAnisotropy ? caps.getMaxAnisotropy() : 4);

    this.postFx = createPostFxPipeline(
      this.width,
      this.height,
      this.qualityState.dpr,
      this.qualityState.quality >= 2 ? this.maxMsaaSamples : 0,
    );
    this.textSprites = createTextSprites(this.qualityState.dpr, maxAniso);
    this.panelSprites = createPanelSprites(this.qualityState.dpr, maxAniso);
    void this.textSprites.ready.then(() => {
      if (!this.disposed) this.panelSprites.refreshFont();
    });

    const initialId = this.pinned ?? pickNextScene(null, HERO_SCENE_IDS);
    void this.bootInitialScene(initialId);
  }

  private async bootInitialScene(id: HeroSceneId): Promise<void> {
    const gen = ++this.loadGen;
    await Promise.race([
      this.textSprites.ready,
      new Promise<void>((resolve) => setTimeout(resolve, 450)),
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
    this.shotState = createShotState(now);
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
        panels: this.panelSprites,
      });

      camera.aspect = this.width / this.height;
      camera.updateProjectionMatrix();
      this.applyViewOffset(camera);

      return {
        id,
        scene,
        threeScene,
        camera,
        baseFov: camera.fov,
        startMs: performance.now(),
        saved: {
          position: camera.position.clone(),
          quaternion: camera.quaternion.clone(),
          fov: camera.fov,
        },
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
      // Scene disposal errors must not crash worker teardown.
    }
    mounted.threeScene.clear();
  }

  private getActiveFocus(): { target: THREE.Vector3; radius: number; minZoom: number; maxZoom: number } {
    if (this.active?.scene.focus) {
      const f = this.active.scene.focus();
      return {
        target: f.target,
        radius: Math.max(0.5, f.radius),
        minZoom: f.minZoom ?? DEFAULT_MIN_ZOOM,
        maxZoom: f.maxZoom ?? DEFAULT_MAX_ZOOM,
      };
    }
    this.focusTarget.set(0, 0, 0);
    const radius = this.active ? Math.max(0.5, this.active.camera.position.length()) : 6;
    return {
      target: this.focusTarget,
      radius,
      minZoom: DEFAULT_MIN_ZOOM,
      maxZoom: DEFAULT_MAX_ZOOM,
    };
  }

  private applyCameraRig(
    mounted: MountedScene,
    shot: ShotImpulse,
    fovBoostFrac: number,
  ): void {
    const cam = mounted.camera;
    mounted.saved.position.copy(cam.position);
    mounted.saved.quaternion.copy(cam.quaternion);
    mounted.saved.fov = cam.fov;

    const shotAtten = 1 - Math.min(1, this.orbitState.userWeight * 1.25);
    const yaw = this.orbitState.yaw + shot.yaw * shotAtten;
    const pitch = this.orbitState.pitch + shot.pitch * shotAtten;
    const panX = this.orbitState.panX + shot.panX * shotAtten;
    const panY = this.orbitState.panY + shot.panY * shotAtten;
    const zoom = this.orbitState.zoom * (1 + (shot.zoomMul - 1) * shotAtten);
    const fovDelta = shot.fovOffset * shotAtten;

    const hasRigOffset =
      Math.abs(yaw) > 1e-4 ||
      Math.abs(pitch) > 1e-4 ||
      Math.abs(panX) > 1e-4 ||
      Math.abs(panY) > 1e-4 ||
      Math.abs(zoom - 1) > 1e-4;

    if (hasRigOffset) {
      const focus = mounted.scene.focus ? mounted.scene.focus() : null;
      if (focus) {
        this.focusTarget.copy(focus.target);
      } else {
        this.focusTarget.set(0, 0, 0);
      }

      this.offsetVec.copy(cam.position).sub(this.focusTarget);
      let dist = this.offsetVec.length();
      if (dist < 1e-4) {
        dist = focus ? Math.max(0.5, focus.radius) : 6;
        this.offsetVec.set(0, 0, dist);
      }

      const basePitch = Math.asin(Math.max(-0.999, Math.min(0.999, this.offsetVec.y / dist)));
      const baseYaw = Math.atan2(this.offsetVec.x, this.offsetVec.z);

      const finalYaw = baseYaw + yaw;
      const finalPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, basePitch + pitch));
      const finalDist = Math.max(0.4, dist * zoom);

      const cosP = Math.cos(finalPitch);
      this.offsetVec.set(
        finalDist * cosP * Math.sin(finalYaw),
        finalDist * Math.sin(finalPitch),
        finalDist * cosP * Math.cos(finalYaw),
      );

      // Derive camera-aligned right & up axes for screen-space panning.
      this.forwardVec.copy(this.offsetVec).negate().normalize();
      this.rightVec.crossVectors(this.forwardVec, this.worldUp);
      if (this.rightVec.lengthSq() < 1e-4) {
        this.rightVec.set(1, 0, 0);
      } else {
        this.rightVec.normalize();
      }
      this.upVec.crossVectors(this.rightVec, this.forwardVec).normalize();

      this.panVec
        .copy(this.focusTarget)
        .addScaledVector(this.rightVec, panX)
        .addScaledVector(this.upVec, panY);

      cam.position.copy(this.panVec).add(this.offsetVec);
      cam.lookAt(this.panVec);
    }

    const baseFov = mounted.saved.fov;
    const targetFov = Math.max(20, Math.min(90, baseFov * (1 + fovBoostFrac) + fovDelta));
    if (Math.abs(cam.fov - targetFov) > 1e-4) {
      cam.fov = targetFov;
      cam.updateProjectionMatrix();
    }
  }

  private restoreCameraRig(mounted: MountedScene): void {
    const cam = mounted.camera;
    cam.position.copy(mounted.saved.position);
    cam.quaternion.copy(mounted.saved.quaternion);
    if (Math.abs(cam.fov - mounted.saved.fov) > 1e-4) {
      cam.fov = mounted.saved.fov;
      cam.updateProjectionMatrix();
    }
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

    // Auto-rotation check (9-12 s cadence when unpinned).
    if (
      this.pinned === null &&
      this.transition === null &&
      !this.loadingScene &&
      nowMs >= this.nextRotateAtMs
    ) {
      const nextId = pickNextScene(this.active.id, HERO_SCENE_IDS);
      void this.beginTransition(nextId);
    }

    // Adaptive quality in live mode; allow up to 500 ms so struggling GPUs (2-7 fps) still step down.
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

    // Flush throttled 3D panel texture uploads (<= 4 Hz per panel).
    this.panelSprites.flush(nowMs);

    // Step user orbit, ~3 s camera shot impulses, and open-window view offset.
    const viewDeltaX = this.targetViewOffsetX - this.viewOffsetX;
    const viewDeltaY = this.targetViewOffsetY - this.viewOffsetY;
    if (Math.abs(viewDeltaX) > 0.05 || Math.abs(viewDeltaY) > 0.05) {
      const viewK = 1 - Math.exp(-dtSec * 12);
      this.viewOffsetX += viewDeltaX * viewK;
      this.viewOffsetY += viewDeltaY * viewK;
      if (Math.abs(this.targetViewOffsetX - this.viewOffsetX) <= 0.05) {
        this.viewOffsetX = this.targetViewOffsetX;
      }
      if (Math.abs(this.targetViewOffsetY - this.viewOffsetY) <= 0.05) {
        this.viewOffsetY = this.targetViewOffsetY;
      }
    }
    this.orbitState = stepOrbitState(this.orbitState, dtSec, nowMs, this.isInteracting);
    if (this.transition === null && !this.isInteracting && nowMs >= this.shotState.nextAtMs) {
      this.shotState = triggerNextShot(this.shotState, nowMs);
    }
    const shotImpulse = stepShotImpulse(this.shotState, nowMs);

    // Global punch & blip envelopes.
    let exposure = 1.0;
    let chroma = 0.00045;
    let fovBoost = 0;

    const punchAge = nowMs - this.punchStartMs;
    if (punchAge >= 0 && punchAge < PUNCH_DURATION_MS) {
      const p = punchAge / PUNCH_DURATION_MS;
      const env = Math.pow(1 - p, 2.2) * (p < 0.08 ? p / 0.08 : 1);
      exposure += env * 0.52;
      chroma += env * 0.0085;
      fovBoost = env * 0.017;
    }

    const blipAge = nowMs - this.blipStartMs;
    if (blipAge >= 0 && blipAge < BLIP_DURATION_MS) {
      const b = 1 - blipAge / BLIP_DURATION_MS;
      chroma += b * b * 0.004;
    }

    // Update scenes, then apply non-destructive camera rig (orbit + shot + punch) and view offset.
    const activeT = Math.max(0, (nowMs - this.active.startMs) / 1000);
    this.active.scene.update(activeT, dtSec, this.signals);
    this.applyCameraRig(this.active, shotImpulse, fovBoost);
    this.applyViewOffset(this.active.camera);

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
      this.applyCameraRig(incoming, shotImpulse, fovBoost);
      this.applyViewOffset(incoming.camera);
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

    if (this.transition && transitionProgress >= 1) {
      const prev = this.active;
      const next = this.transition.incoming;
      this.restoreCameraRig(prev);
      this.restoreCameraRig(next);
      this.active = next;
      this.transition = null;
      this.orbitState = createOrbitState();
      this.shotState = createShotState(nowMs);
      this.disposeMounted(prev);
      this.nextRotateAtMs = nowMs + pickRotationIntervalMs();
      this.post({
        type: "scene",
        id: next.id,
        title: next.scene.title,
        palette: next.scene.palette,
      });
      this.postCallouts(nowMs);
    } else {
      if (nowMs - this.lastCalloutMs >= CALLOUT_INTERVAL_MS) {
        this.postCallouts(nowMs);
      }
      this.restoreCameraRig(this.active);
      if (incoming) this.restoreCameraRig(incoming);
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
      this.shotState = createShotState(incoming.startMs);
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
    this.panelSprites.setDpr(dpr);
  }

  private applyQuality(quality: QualityTier): void {
    this.postFx.setMsaa(quality >= 2 ? this.maxMsaaSamples : 0);
    this.active?.scene.setQuality?.(quality);
    this.transition?.incoming.scene.setQuality?.(quality);
  }

  private computeTargetViewOffset(): { x: number; y: number } {
    const r = this.viewRect;
    if (!r || r.width < 1 || r.height < 1) {
      return { x: 0, y: 0 };
    }
    const winCx = r.x + r.width * 0.5;
    const winCy = r.y + r.height * 0.5;
    return {
      x: this.width * 0.5 - winCx,
      y: this.height * 0.5 - winCy,
    };
  }

  private applyViewOffset(cam: THREE.PerspectiveCamera): void {
    if (Math.abs(this.viewOffsetX) < 0.05 && Math.abs(this.viewOffsetY) < 0.05) {
      if (cam.view !== null) {
        cam.clearViewOffset();
      }
      return;
    }
    const v = cam.view;
    if (
      v &&
      v.enabled &&
      v.fullWidth === this.width &&
      v.fullHeight === this.height &&
      v.width === this.width &&
      v.height === this.height &&
      Math.abs(v.offsetX - this.viewOffsetX) < 0.05 &&
      Math.abs(v.offsetY - this.viewOffsetY) < 0.05
    ) {
      return;
    }
    cam.setViewOffset(this.width, this.height, this.viewOffsetX, this.viewOffsetY, this.width, this.height);
  }

  setViewRect(rect: HeroViewRect | null, snap = false): void {
    if (this.disposed) return;
    this.viewRect = rect;
    const target = this.computeTargetViewOffset();
    this.targetViewOffsetX = target.x;
    this.targetViewOffsetY = target.y;
    if (snap || !this.hasInitialViewRect) {
      this.hasInitialViewRect = true;
      this.viewOffsetX = target.x;
      this.viewOffsetY = target.y;
      if (this.active) this.applyViewOffset(this.active.camera);
      if (this.transition) this.applyViewOffset(this.transition.incoming.camera);
    }
  }

  resize(width: number, height: number, dpr: number, viewRect?: HeroViewRect | null): void {
    if (this.disposed) return;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    if (viewRect !== undefined) {
      this.viewRect = viewRect;
    }

    const res = updateMaxDpr(this.qualityState, dpr);
    this.qualityState = res.state;
    const aspect = this.width / this.height;

    this.renderer.setPixelRatio(this.qualityState.dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.postFx.resize(this.width, this.height, this.qualityState.dpr);
    this.textSprites.setDpr(this.qualityState.dpr);
    this.panelSprites.setDpr(this.qualityState.dpr);

    const target = this.computeTargetViewOffset();
    this.targetViewOffsetX = target.x;
    this.targetViewOffsetY = target.y;
    this.viewOffsetX = target.x;
    this.viewOffsetY = target.y;

    if (this.active) {
      this.active.camera.aspect = aspect;
      this.active.camera.updateProjectionMatrix();
      this.applyViewOffset(this.active.camera);
      this.active.scene.resize?.(this.width, this.height);
    }
    if (this.transition) {
      this.transition.incoming.camera.aspect = aspect;
      this.transition.incoming.camera.updateProjectionMatrix();
      this.applyViewOffset(this.transition.incoming.camera);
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

  orbit(dx: number, dy: number): void {
    if (this.disposed) return;
    this.orbitState = applyOrbitDrag(this.orbitState, dx, dy, this.height, performance.now());
  }

  pan(dx: number, dy: number): void {
    if (this.disposed) return;
    const focus = this.getActiveFocus();
    this.orbitState = applyPanDrag(
      this.orbitState,
      dx,
      dy,
      this.height,
      focus.radius,
      performance.now(),
    );
  }

  zoom(deltaY: number): void {
    if (this.disposed) return;
    const focus = this.getActiveFocus();
    this.orbitState = applyWheelZoom(
      this.orbitState,
      deltaY,
      focus.minZoom,
      focus.maxZoom,
      performance.now(),
    );
  }

  setInteracting(active: boolean): void {
    if (this.disposed) return;
    this.isInteracting = active;
    if (active) {
      this.orbitState = {
        ...this.orbitState,
        lastInteractMs: performance.now(),
        hasInteracted: true,
      };
    } else {
      this.orbitState = {
        ...this.orbitState,
        lastInteractMs: performance.now(),
      };
    }
  }

  resetCamera(): void {
    if (this.disposed) return;
    this.orbitState = resetOrbit(this.orbitState, performance.now());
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
    this.panelSprites.disposeAll();
    this.textSprites.disposeAll();
    this.renderer.dispose();
  }
}
