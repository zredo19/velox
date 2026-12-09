/**
 * How strongly the animated wallpaper shows behind the terminal. The emblem (third scene
 * layer) sits under the top-right of the terminal, where agent output runs, so it is the part
 * that dims the most: at full strength long lines become hard to read over it.
 */
export type SceneIntensity = "subtle" | "balanced" | "vivid";

export const SCENE_INTENSITY_OPTIONS: { id: SceneIntensity; label: string }[] = [
  { id: "subtle", label: "Subtle" },
  { id: "balanced", label: "Balanced" },
  { id: "vivid", label: "Vivid" },
];

/** Opacity of the whole scene and, on top of that, of its emblem layer. */
export const SCENE_INTENSITY_OPACITY: Record<SceneIntensity, { scene: number; emblem: number }> = {
  subtle: { scene: 0.7, emblem: 0.3 },
  balanced: { scene: 1, emblem: 0.55 },
  vivid: { scene: 1, emblem: 1 },
};

const STORAGE_KEY = "velox.sceneIntensity";
export const DEFAULT_SCENE_INTENSITY: SceneIntensity = "balanced";

export function loadSceneIntensity(): SceneIntensity {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "subtle" || raw === "balanced" || raw === "vivid") return raw;
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_SCENE_INTENSITY;
}

export function saveSceneIntensity(value: SceneIntensity): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Ignore storage errors
  }
}
