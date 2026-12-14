import type { ITheme } from "@xterm/xterm";
import type { Ctx2D } from "./shared/canvas";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One canvas of a scene. Only what moves gets redrawn, each at its own pace. */
export interface SceneLayer {
  /**
   * Redraws per second while the window is focused. `0` means static: drawn only after a
   * resize. The loop adapts up to native high-refresh displays (e.g. 144 Hz) when requested.
   */
  fps: number;
  /** Area this layer paints, in CSS px of the whole background. Read after `resize`. */
  box(): Rect;
  /**
   * Optional dirty check called before `clearRect` and `draw`. Returning `false` skips
   * repainting and keeps the previous compositor surface intact (zero GPU upload).
   */
  isDirty?(timeSec: number, live: boolean): boolean;
  /**
   * Draws one frame in whole-background CSS px coordinates. The caller has already set the
   * transform and cleared the layer's box. `live` is false while the window is unfocused
   * and the loop only steps a few times a second: layers that interpolate between cached
   * keyframes should then just draw the current moment.
   */
  draw(ctx: Ctx2D, timeSec: number, live: boolean): void;
}

/**
 * How much effort the scene may spend. `live`: focused window, ~60 fps. `slow`: unfocused,
 * a few steps a second. `paused`: hidden or minimised, nothing runs.
 */
export type SceneMode = "live" | "slow" | "paused";

/** Reactive ambient signals forwarded from the main-thread ambient store into a scene. */
export interface SceneAmbientSignals {
  working: number;
  blocked: number;
  idle: number;
  musicPlaying: boolean;
  /** Dominant album art colours ("#rrggbb"), dominant first; null when none. */
  palette: readonly string[] | null;
}

/** An animated background scene drawn behind the terminal. */
export interface Scene {
  /**
   * Called on mount and every time the area or DPR changes. Sizes are CSS px. The scene
   * also shows through the sidebar: `contentLeft` is where the terminal area begins, so
   * the emblem and the mascot stay placed relative to it.
   */
  resize(width: number, height: number, dpr: number, contentLeft: number): void;
  /** Static CSS background the browser paints once. Read after `resize`. */
  backdrop(): string;
  /** Back to front. */
  layers: SceneLayer[];
  /** Optional hook to receive throttled ambient signals (agents, music, album palette). */
  setAmbient?(signals: SceneAmbientSignals): void;
}

export type ColorMode = "dark" | "light";

export type CustomThemeId =
  | "aurora"
  | "tokyo-night"
  | "catppuccin"
  | "synthwave"
  | "nord"
  | "dracula"
  | "gruvbox"
  | "matrix"
  | "obsidian"
  | "alabaster";

export type AgentThemeId = "default" | "claude" | "agy" | "codex" | "opencode" | CustomThemeId;

export type ThemePreference = "auto" | AgentThemeId;

export interface ThemeMeta {
  id: ThemePreference;
  label: string;
  lightLabel?: string;
  description: string;
  lightDescription?: string;
  category: "auto" | "custom" | "agent";
  /** Whether this theme includes an animated canvas scene when animated backgrounds are on. */
  hasScene?: boolean;
  /** Signature color mode for themes crafted primarily for dark or light use (still supports both). */
  recommendedMode?: ColorMode;
  /** Highlights newly added themes in the picker. */
  isNew?: boolean;
  /** [canvas, surface, accent, accentSoft] preview dots for dark mode */
  swatches: readonly [string, string, string, string];
  /** [canvas, surface, accent, accentSoft] preview dots for light mode */
  lightSwatches: readonly [string, string, string, string];
}

export interface AgentTheme {
  /** Used as the `data-agent-theme` attribute on the app root. */
  id: AgentThemeId;
  /** Used as the `data-color-mode` attribute on the app root. */
  mode: ColorMode;
  /** Opaque CSS colour painted behind the canvas. */
  background: string;
  /** xterm palette. When `hasScene` is true, `xterm.background` must be fully transparent. */
  xterm: ITheme;
  /** `false` means a plain static background. */
  hasScene: boolean;
}
