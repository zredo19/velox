import { useEffect } from "react";

/* How many blurred scrims (dialogs, palette, drawers) are open. While one is, the wallpaper holds
 * still: blurring a moving sky would redraw the whole window on every frame. */
let open = 0;
const listeners = new Set<() => void>();

export function isScrimOpen(): boolean {
  return open > 0;
}

export function subscribeScrim(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Counts one open scrim; call the result once it closes. */
export function openScrim(): () => void {
  let closed = false;
  if (++open === 1) for (const listener of [...listeners]) listener();
  return () => {
    if (closed) return;
    closed = true;
    if (--open === 0) for (const listener of [...listeners]) listener();
  };
}

/** Marks a scrim as open for as long as `active` is true and the component is mounted. */
export function useScrim(active = true): void {
  useEffect(() => (active ? openScrim() : undefined), [active]);
}
