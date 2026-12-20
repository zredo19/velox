/**
 * Hero scene contract: every GPU visualization in the HUD implements HeroScene.
 * Scenes run inside the hero Web Worker (OffscreenCanvas + three.js WebGLRenderer):
 * no DOM, no window, no document. Use `self`/OffscreenCanvas only.
 *
 * OWNER: velox #2 (leader). Changing this file is a contract change: ask first.
 */
import type * as THREE from "three";
import type { HudEvent, HudSignals } from "../data/types";

export type HeroSceneId =
  | "loom" | "constellation" | "orbital" | "mono" | "cascade"
  | "torus" | "pipeline" | "city" | "sphere";

export const HERO_SCENE_IDS: readonly HeroSceneId[] = [
  "loom", "constellation", "orbital", "mono", "cascade", "torus", "pipeline", "city", "sphere",
];

/** 0 = low (integrated GPU, struggling), 3 = ultra. The engine steps it from the frame-time EMA. */
export type QualityTier = 0 | 1 | 2 | 3;

export interface HeroPalette {
  /** Clear color, near-black. */
  bg: string;
  primary: string;
  secondary: string;
  accent: string;
  /** Text / hairline color. */
  ink: string;
}

export interface TextSpriteOptions {
  /** World-space height of one text line. Default 0.12. */
  size?: number;
  color?: string;
  /** Optional plate behind the text (e.g. "rgba(0,0,0,.6)"). */
  background?: string;
  /** Default true: uppercase mono with tracking, HUD style. */
  hud?: boolean;
  weight?: 400 | 500 | 600 | 700;
}

export interface TextSprites {
  /** Crisp text rendered into an OffscreenCanvas texture (DPR-aware). Caller adds it to its scene and disposes via dispose(). */
  make(text: string, options?: TextSpriteOptions): THREE.Sprite;
  dispose(sprite: THREE.Sprite): void;
}

export interface HeroContext {
  renderer: THREE.WebGLRenderer;
  /** A fresh scene owned by this HeroScene; the engine renders it into an HDR target and post-processes it. */
  scene: THREE.Scene;
  /** A fresh camera; the scene may move it freely. Aspect is kept in sync by the engine. */
  camera: THREE.PerspectiveCamera;
  /** Drawing-buffer size in CSS px and the effective DPR. */
  width: number;
  height: number;
  dpr: number;
  quality: QualityTier;
  text: TextSprites;
  /** Round 2 (owner velox #4): in-world 3D data panels. Optional until the engine provides it. */
  panels?: PanelSprites;
}

/** Round 2: a floating in-world HUD panel (glass card with title + rows), like the refs' 3D panels. */
export interface PanelSpec {
  title: string;
  /** label/value rows, max ~8 */
  rows: Array<[string, string]>;
  /** optional 0..1 meter shown under the title */
  meter?: number;
  /** optional sparkline values 0..1 */
  spark?: number[];
  accent?: string;
  /** world-space width; height derives from rows */
  width?: number;
}

export interface PanelHandle {
  readonly object: THREE.Object3D;
  /** Redraw contents (engine throttles texture uploads). */
  update(spec: PanelSpec): void;
  dispose(): void;
}

export interface PanelSprites {
  make(spec: PanelSpec): PanelHandle;
}

/** Round 2: where the user's mouse orbit pivots and how far the camera sits by default. */
export interface HeroFocus {
  target: THREE.Vector3;
  /** default camera distance to target at zoom 1 */
  radius: number;
  /** clamp for wheel zoom, multipliers of radius */
  minZoom?: number;
  maxZoom?: number;
}

/** A world-space point the HUD can attach a floating DOM callout card to. */
export interface HeroAnchor {
  id: string;
  position: THREE.Vector3;
  label: string;
  sub?: string;
  tone?: "primary" | "accent" | "warn";
}

export interface HeroScene {
  readonly id: HeroSceneId;
  /** Shown in the HUD chrome, e.g. "CONTEXT LOOM". Uppercase. */
  readonly title: string;
  readonly palette: HeroPalette;
  /** Build geometry/materials into ctx.scene and place ctx.camera. Called once. */
  init(ctx: HeroContext): void | Promise<void>;
  /** t = seconds since this scene became visible, dt = seconds since last frame (clamped). Never allocate per frame. */
  update(t: number, dt: number, signals: HudSignals): void;
  onEvent?(event: HudEvent): void;
  /** At most ~6 anchors; polled by the engine at <= 20 Hz. */
  anchors?(): HeroAnchor[];
  setQuality?(quality: QualityTier): void;
  /** Round 2: pivot for drag-orbit / wheel-zoom. The engine applies the user orbit on top of the scene camera. */
  focus?(): HeroFocus;
  resize?(width: number, height: number): void;
  /** Free every geometry, material, texture and render target this scene created. */
  dispose(): void;
}

export type HeroSceneFactory = () => HeroScene;

/** Screen-space callout produced by the engine from HeroAnchor (CSS px, relative to the hero canvas). */
export interface HeroCallout {
  id: string;
  x: number;
  y: number;
  visible: boolean;
  label: string;
  sub?: string;
  tone?: "primary" | "accent" | "warn";
}

export type HeroTransitionKind = "iris" | "glitch" | "zoom";

export interface HeroStats {
  fps: number;
  frameMs: number;
  quality: QualityTier;
}

/** Props of the React host component (src/hud/hero/HudHero.tsx), used by the HUD shell. */
export interface HudHeroProps {
  signals: HudSignals | null;
  /** New events since the last render; the host forwards and forgets them. */
  events: readonly HudEvent[];
  /** Pin one scene, or null to let the director rotate. */
  pinned: HeroSceneId | null;
  /** live = focused, slow = visible but unfocused, paused = hidden. */
  mode: "live" | "slow" | "paused";
  onScene?(scene: { id: HeroSceneId; title: string; palette: HeroPalette }): void;
  onCallouts?(callouts: HeroCallout[]): void;
  onStats?(stats: HeroStats): void;
  onTransition?(kind: HeroTransitionKind, durationMs: number): void;
  className?: string;
}
