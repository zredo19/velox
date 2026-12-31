import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  TOUR_COMPLETED_KEY,
  TOUR_PENDING_AFTER_INSTALL_KEY,
  TOUR_STEPS,
  clampTourStepIndex,
  clearTourPendingAfterInstall,
  computeTourPlacement,
  isTargetVisible,
  isTourCompleted,
  isTourPendingAfterInstall,
  markTourCompleted,
  markTourPendingAfterInstall,
  resolveActiveTourSteps,
  resolveTourStepIndex,
  shouldStartTourAfterOnboarding,
} from "../src/lib/tourState.ts";
import type { StorageLike } from "../src/lib/onboardingState.ts";

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

describe("tourState — persistence & start rules", () => {
  it("persists completion under its own localStorage key", () => {
    const storage = makeMemoryStorage();
    assert.equal(TOUR_COMPLETED_KEY, "velox.tour.completed.v1");
    assert.equal(isTourCompleted(storage), false);
    markTourCompleted(storage);
    assert.equal(storage.getItem(TOUR_COMPLETED_KEY), "1");
    assert.equal(isTourCompleted(storage), true);
  });

  it("persists and clears pending tour flag when onboarding is interrupted by an install", () => {
    const storage = makeMemoryStorage();
    assert.equal(TOUR_PENDING_AFTER_INSTALL_KEY, "velox.tour.pendingAfterInstall.v1");
    assert.equal(isTourPendingAfterInstall(storage), false);
    markTourPendingAfterInstall(storage);
    assert.equal(storage.getItem(TOUR_PENDING_AFTER_INSTALL_KEY), "1");
    assert.equal(isTourPendingAfterInstall(storage), true);
    clearTourPendingAfterInstall(storage);
    assert.equal(isTourPendingAfterInstall(storage), false);
  });

  it("starts after onboarding only for new users or forced/replayed runs", () => {
    assert.equal(
      shouldStartTourAfterOnboarding({
        tourCompleted: false,
        forcedByQuery: false,
        sessionCount: 0,
      }),
      true,
    );
    // Existing users with sessions must never be interrupted
    assert.equal(
      shouldStartTourAfterOnboarding({
        tourCompleted: false,
        forcedByQuery: false,
        sessionCount: 2,
      }),
      false,
    );
    // Already completed tour never auto-starts
    assert.equal(
      shouldStartTourAfterOnboarding({
        tourCompleted: true,
        forcedByQuery: false,
        sessionCount: 0,
      }),
      false,
    );
    // Forced query string (?onboarding=1) allows QA to walk through onboarding + tour
    assert.equal(
      shouldStartTourAfterOnboarding({
        tourCompleted: true,
        forcedByQuery: true,
        sessionCount: 3,
      }),
      true,
    );
    // Manual replay from Command Palette always works
    assert.equal(
      shouldStartTourAfterOnboarding({
        tourCompleted: true,
        forcedByQuery: false,
        sessionCount: 5,
        isReplay: true,
      }),
      true,
    );
  });
});

describe("tourState — step definitions & visibility selection", () => {
  it("defines 5 core steps covering workspace, new session, sleep, palette and themes", () => {
    assert.equal(TOUR_STEPS.length, 5);
    assert.deepEqual(
      TOUR_STEPS.map((s) => s.id),
      ["workspace", "newSession", "sleep", "palette", "themes"],
    );
  });

  it("rejects null, hidden, zero-size, and off-screen target rects", () => {
    const vp = { width: 1280, height: 720 };
    assert.equal(isTargetVisible(null, vp), false);
    assert.equal(isTargetVisible({ top: 10, left: 10, width: 0, height: 24 }, vp), false);
    assert.equal(isTargetVisible({ top: 10, left: 10, width: 100, height: 0 }, vp), false);
    assert.equal(isTargetVisible({ top: 10, left: 10, width: 100, height: 24 }, vp, true), false);
    assert.equal(isTargetVisible({ top: 10, left: -120, width: 100, height: 24 }, vp), false);
    assert.equal(isTargetVisible({ top: 800, left: 10, width: 100, height: 24 }, vp), false);
    assert.equal(isTargetVisible({ top: 10, left: 10, width: 100, height: 24 }, vp), true);
  });

  it("picks the first visible fallback selector and skips steps with no visible target", () => {
    const vp = { width: 1280, height: 720 };
    const rects: Record<string, { rect: { top: number; left: number; width: number; height: number }; hidden?: boolean }> = {
      // workspace hidden (collapsed sidebar) -> skipped
      '[data-tour="workspace"]': { rect: { top: 100, left: 10, width: 200, height: 32 }, hidden: true },
      // new-session hidden, titlebar fallback visible -> uses fallback
      '[data-tour="new-session"]': { rect: { top: 60, left: 200, width: 64, height: 28 }, hidden: true },
      '[data-tour="new-session-titlebar"]': { rect: { top: 8, left: 120, width: 64, height: 32 } },
      // sleep idle missing, sessions list hidden -> skipped
      // palette visible
      '[data-tour="command-palette"]': { rect: { top: 8, left: 200, width: 140, height: 32 } },
      // themes visible
      '[data-tour="themes"]': { rect: { top: 8, left: 1020, width: 32, height: 32 } },
    };

    const resolved = resolveActiveTourSteps(TOUR_STEPS, (sel) => rects[sel] ?? null, vp);
    assert.deepEqual(
      resolved.map((r) => [r.step.id, r.selector]),
      [
        ["newSession", '[data-tour="new-session-titlebar"]'],
        ["palette", '[data-tour="command-palette"]'],
        ["themes", '[data-tour="themes"]'],
      ],
    );
  });

  it("rejects targets clipped outside a scrolling ancestor", () => {
    const vp = { width: 1280, height: 720 };
    const clip = { top: 80, left: 0, width: 240, height: 200 };
    // Inside viewport vertically (top: 300), but clipped below the scroll container (bottom: 280)
    assert.equal(isTargetVisible({ top: 300, left: 10, width: 180, height: 32 }, vp, false, clip), false);
    // Above the scroll container
    assert.equal(isTargetVisible({ top: 40, left: 10, width: 180, height: 32 }, vp, false, clip), false);
    // Clipped horizontally
    assert.equal(isTargetVisible({ top: 120, left: 260, width: 100, height: 32 }, vp, false, clip), false);
    // Partially visible inside both clip rect and viewport
    assert.equal(isTargetVisible({ top: 260, left: 10, width: 180, height: 32 }, vp, false, clip), true);
  });

  it("resolves active step by id so layout changes keep the user on the same step", () => {
    const vp = { width: 1280, height: 720 };
    const withAll = resolveActiveTourSteps(
      TOUR_STEPS,
      () => ({ rect: { top: 10, left: 10, width: 100, height: 30 }, hidden: false }),
      vp,
    );
    const withoutFirst = withAll.slice(1);
    assert.equal(resolveTourStepIndex(withAll, "palette"), 3);
    assert.equal(resolveTourStepIndex(withoutFirst, "palette"), 2);
    assert.equal(resolveTourStepIndex(withoutFirst, "workspace"), 0);
    assert.equal(resolveTourStepIndex(withoutFirst, null), 0);
    assert.equal(resolveTourStepIndex([], "palette"), 0);
  });

  it("clamps step index safely for empty and non-empty step arrays", () => {
    assert.equal(clampTourStepIndex(2, 0), 0);
    assert.equal(clampTourStepIndex(-1, 5), 0);
    assert.equal(clampTourStepIndex(9, 5), 4);
    assert.equal(clampTourStepIndex(Number.NaN, 5), 0);
    assert.equal(clampTourStepIndex(2.8, 5), 2);
  });
});

describe("tourState — bubble placement & arrow math", () => {
  const bubble = { width: 280, height: 120 };
  const viewport = { width: 1280, height: 720 };

  it("places bubble on the preferred side when it fits", () => {
    const p = computeTourPlacement({
      target: { top: 200, left: 20, width: 220, height: 36 },
      bubble,
      viewport,
      preferredSide: "right",
    });
    assert.equal(p.side, "right");
    assert.equal(p.left, 252); // 20 + 220 + 12 gap
    assert.ok(p.top >= 12 && p.top + bubble.height <= viewport.height - 12);
    assert.ok(p.arrowOffset >= 18 && p.arrowOffset <= bubble.height - 18);
  });

  it("flips to bottom or top when preferred side overflows viewport", () => {
    const p = computeTourPlacement({
      target: { top: 8, left: 1180, width: 32, height: 32 },
      bubble,
      viewport,
      preferredSide: "right",
    });
    // Right overflows (1212 + 12 + 280 > 1280); left fits comfortably
    assert.equal(p.side, "left");
    assert.ok(p.left >= 12 && p.left + bubble.width <= viewport.width - 12);
  });

  it("clamps bubble inside viewport edges even for corner targets", () => {
    const p = computeTourPlacement({
      target: { top: 8, left: 1230, width: 32, height: 32 },
      bubble,
      viewport,
      preferredSide: "bottom",
    });
    assert.equal(p.side, "bottom");
    assert.equal(p.top, 52); // 8 + 32 + 12 gap
    assert.equal(p.left, viewport.width - bubble.width - 12);
    assert.ok(p.arrowOffset >= 18 && p.arrowOffset <= bubble.width - 18);
  });
});
