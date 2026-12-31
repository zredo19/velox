import type { StorageLike } from "./onboardingState.ts";

export const TOUR_COMPLETED_KEY = "velox.tour.completed.v1";
export const TOUR_PENDING_AFTER_INSTALL_KEY = "velox.tour.pendingAfterInstall.v1";
export const OPEN_TOUR_EVENT = "velox:open-tour";

export type TourSide = "top" | "bottom" | "left" | "right";
export type TourStepId = "workspace" | "newSession" | "sleep" | "palette" | "themes";

export interface TourStepDefinition {
  id: TourStepId;
  /** Ordered CSS selectors: the first visible element in the viewport wins. */
  selectors: readonly string[];
  /** Preferred side of the target element for the coach-mark bubble. */
  preferredSide: TourSide;
}

export const TOUR_STEPS: readonly TourStepDefinition[] = [
  {
    id: "workspace",
    selectors: ['[data-tour="workspace"]'],
    preferredSide: "right",
  },
  {
    id: "newSession",
    selectors: [
      '[data-tour="new-session"]',
      '[data-tour="new-session-titlebar"]',
      '[data-tour="empty-new-session"]',
    ],
    preferredSide: "right",
  },
  {
    id: "sleep",
    selectors: ['[data-tour="sleep-idle"]', '[data-tour="sessions-list"]'],
    preferredSide: "right",
  },
  {
    id: "palette",
    selectors: ['[data-tour="command-palette"]'],
    preferredSide: "bottom",
  },
  {
    id: "themes",
    selectors: ['[data-tour="themes"]'],
    preferredSide: "bottom",
  },
];

export interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
  right?: number;
  bottom?: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface TourTargetProbe {
  rect: RectLike | null;
  hidden?: boolean;
  /** Intersection of clipping/scrolling ancestors around the target, if any. */
  clipRect?: RectLike | null;
}

export interface ResolvedTourStep {
  step: TourStepDefinition;
  selector: string;
  rect: RectLike;
}

export interface TourPlacementInput {
  target: RectLike;
  bubble: { width: number; height: number };
  viewport: ViewportSize;
  preferredSide?: TourSide;
  gap?: number;
  margin?: number;
  arrowPad?: number;
}

export interface TourPlacement {
  top: number;
  left: number;
  side: TourSide;
  /** Offset in px from the top (left/right side) or left (top/bottom side) edge of the bubble. */
  arrowOffset: number;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Dispatches the window event that replays the quick tour from anywhere (e.g. Command Palette). */
export function openTour(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_TOUR_EVENT));
}

export function isTourCompleted(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(TOUR_COMPLETED_KEY);
    return raw === "1" || raw === "true";
  } catch {
    return false;
  }
}

export function markTourCompleted(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(TOUR_COMPLETED_KEY, "1");
  } catch {
    // Ignore storage failures
  }
}

export function isTourPendingAfterInstall(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(TOUR_PENDING_AFTER_INSTALL_KEY);
    return raw === "1" || raw === "true";
  } catch {
    return false;
  }
}

export function markTourPendingAfterInstall(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(TOUR_PENDING_AFTER_INSTALL_KEY, "1");
  } catch {
    // Ignore storage failures
  }
}

export function clearTourPendingAfterInstall(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    if (storage.removeItem) storage.removeItem(TOUR_PENDING_AFTER_INSTALL_KEY);
    else storage.setItem(TOUR_PENDING_AFTER_INSTALL_KEY, "0");
  } catch {
    // Ignore storage failures
  }
}

export interface TourStartInput {
  tourCompleted: boolean;
  forcedByQuery: boolean;
  sessionCount: number;
  isReplay?: boolean;
}

/**
 * Starts the coach-mark tour after the onboarding modal finishes or is skipped:
 * - Always runs when manually replayed from the Command Palette or forced via `?onboarding=1`.
 * - Otherwise only for brand-new users with zero sessions who have never completed the tour.
 */
export function shouldStartTourAfterOnboarding(input: TourStartInput): boolean {
  if (input.isReplay || input.forcedByQuery) return true;
  if (input.tourCompleted) return false;
  return input.sessionCount === 0;
}

/** Intersects two rectangles, returning null when they do not overlap. */
export function intersectRects(a: RectLike, b: RectLike): RectLike | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right ?? a.left + a.width, b.right ?? b.left + b.width);
  const bottom = Math.min(a.bottom ?? a.top + a.height, b.bottom ?? b.top + b.height);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;
  return { top, left, width, height, right, bottom };
}

/**
 * Returns true when a target rect is rendered, non-zero, unhidden, and intersects both the
 * viewport and any clipping scroll ancestor rect.
 */
export function isTargetVisible(
  rect: RectLike | null | undefined,
  viewport: ViewportSize,
  hidden = false,
  clipRect?: RectLike | null,
): boolean {
  if (hidden || !rect) return false;
  if (rect.width <= 0 || rect.height <= 0) return false;
  const vpRect: RectLike = { top: 0, left: 0, width: viewport.width, height: viewport.height };
  const inViewport = intersectRects(rect, vpRect);
  if (!inViewport) return false;
  if (clipRect && !intersectRects(inViewport, clipRect)) return false;
  return true;
}

/** Filters tour steps to those with a visible DOM target, choosing the first visible fallback selector. */
export function resolveActiveTourSteps(
  steps: readonly TourStepDefinition[],
  getProbe: (selector: string) => TourTargetProbe | null,
  viewport: ViewportSize,
): ResolvedTourStep[] {
  const active: ResolvedTourStep[] = [];
  for (const step of steps) {
    for (const selector of step.selectors) {
      const probe = getProbe(selector);
      if (probe && isTargetVisible(probe.rect, viewport, Boolean(probe.hidden), probe.clipRect)) {
        active.push({ step, selector, rect: probe.rect! });
        break;
      }
    }
  }
  return active;
}

/** Finds the index of `stepId` in the resolved step list, falling back to 0 when absent. */
export function resolveTourStepIndex(
  steps: readonly ResolvedTourStep[],
  stepId: TourStepId | null,
): number {
  if (steps.length === 0 || !stepId) return 0;
  const idx = steps.findIndex((s) => s.step.id === stepId);
  return idx === -1 ? 0 : idx;
}

export function clampTourStepIndex(index: number, count: number): number {
  if (count <= 0 || !Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(count - 1, Math.trunc(index)));
}

const OPPOSITE_SIDE: Record<TourSide, TourSide> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function candidateSides(preferred: TourSide): TourSide[] {
  const opposite = OPPOSITE_SIDE[preferred];
  const rest = (["bottom", "right", "left", "top"] as const).filter(
    (s) => s !== preferred && s !== opposite,
  );
  return [preferred, opposite, ...rest];
}

/**
 * Computes a viewport-clamped bubble position and arrow offset pointing at `target`.
 * Flips to the opposite or perpendicular side if the preferred side overflows the viewport.
 */
export function computeTourPlacement(input: TourPlacementInput): TourPlacement {
  const {
    target,
    bubble,
    viewport,
    preferredSide = "bottom",
    gap = 12,
    margin = 12,
    arrowPad = 18,
  } = input;

  const targetCenterX = target.left + target.width / 2;
  const targetCenterY = target.top + target.height / 2;
  const maxLeft = Math.max(margin, viewport.width - bubble.width - margin);
  const maxTop = Math.max(margin, viewport.height - bubble.height - margin);

  const availableSpace: Record<TourSide, number> = {
    top: target.top - gap - margin,
    bottom: viewport.height - (target.top + target.height) - gap - margin,
    left: target.left - gap - margin,
    right: viewport.width - (target.left + target.width) - gap - margin,
  };

  const neededSpace = (side: TourSide) =>
    side === "top" || side === "bottom" ? bubble.height : bubble.width;

  const order = candidateSides(preferredSide);
  let chosen = order.find((side) => availableSpace[side] >= neededSpace(side));
  if (!chosen) {
    chosen = order.reduce((best, side) =>
      availableSpace[side] > availableSpace[best] ? side : best,
    );
  }

  let top = margin;
  let left = margin;

  if (chosen === "right") {
    left = clamp(target.left + target.width + gap, margin, maxLeft);
    top = clamp(targetCenterY - bubble.height / 2, margin, maxTop);
  } else if (chosen === "left") {
    left = clamp(target.left - gap - bubble.width, margin, maxLeft);
    top = clamp(targetCenterY - bubble.height / 2, margin, maxTop);
  } else if (chosen === "bottom") {
    top = clamp(target.top + target.height + gap, margin, maxTop);
    left = clamp(targetCenterX - bubble.width / 2, margin, maxLeft);
  } else {
    top = clamp(target.top - gap - bubble.height, margin, maxTop);
    left = clamp(targetCenterX - bubble.width / 2, margin, maxLeft);
  }

  const isHorizontal = chosen === "left" || chosen === "right";
  const edgeLength = isHorizontal ? bubble.height : bubble.width;
  const rawOffset = isHorizontal ? targetCenterY - top : targetCenterX - left;
  const arrowOffset = clamp(rawOffset, arrowPad, Math.max(arrowPad, edgeLength - arrowPad));

  return {
    top: Math.round(top),
    left: Math.round(left),
    side: chosen,
    arrowOffset: Math.round(arrowOffset),
  };
}
