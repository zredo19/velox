/** HUD show-off mode preference. Default OFF: the regular Velox layout is untouched. */
export const HUD_MODE_STORAGE_KEY = "velox.hudMode";

export function loadHudMode(): boolean {
  try {
    return window.localStorage.getItem(HUD_MODE_STORAGE_KEY) === "1";
  } catch {
    // Ignore storage errors
  }
  return false;
}

export function saveHudMode(on: boolean): void {
  try {
    window.localStorage.setItem(HUD_MODE_STORAGE_KEY, on ? "1" : "0");
  } catch {
    // Ignore storage errors
  }
}
