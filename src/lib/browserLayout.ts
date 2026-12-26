/**
 * The page is a native window drawn above the whole UI, so Velox has to place it by hand and
 * hide it whenever HTML must appear on top. Pure geometry, tested in node.
 */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Pixels of the Velox window, as the native side expects them. */
export interface PhysicalBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_PANE_WIDTH = 320;
/** Room always left to the terminal while the pane is resized. */
export const MIN_TERMINAL_WIDTH = 300;
export const DEFAULT_PANE_WIDTH = 560;

/** CSS pixels → window pixels, rounding edges (not sizes) so no gap appears at 125% / 150%. */
export function toPhysicalBounds(box: Box, scale: number): PhysicalBounds {
  const x = Math.round(box.left * scale);
  const y = Math.round(box.top * scale);
  return {
    x,
    y,
    width: Math.max(0, Math.round((box.left + box.width) * scale) - x),
    height: Math.max(0, Math.round((box.top + box.height) * scale) - y),
  };
}

export function clampPaneWidth(width: number, available: number): number {
  const max = Math.max(MIN_PANE_WIDTH, available - MIN_TERMINAL_WIDTH);
  return Math.round(Math.min(max, Math.max(MIN_PANE_WIDTH, width)));
}

/** Popovers scale in, so their first measured box is slightly smaller than the final one. */
const OVERLAY_MARGIN = 12;

export function isCovered(host: Box, overlays: readonly Box[]): boolean {
  return overlays.some(
    (o) =>
      o.width > 0 &&
      o.height > 0 &&
      o.left - OVERLAY_MARGIN < host.left + host.width &&
      o.left + o.width + OVERLAY_MARGIN > host.left &&
      o.top - OVERLAY_MARGIN < host.top + host.height &&
      o.top + o.height + OVERLAY_MARGIN > host.top,
  );
}

/** Everything Velox floats over the panes: by role, or by the shared stacking tokens. */
export const OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="tooltip"]',
  '[class*="--velox-z-modal"]',
  '[class*="--velox-z-popover"]',
  '[class*="--velox-z-menu"]',
  '[class*="--velox-z-toast"]',
].join(",");
