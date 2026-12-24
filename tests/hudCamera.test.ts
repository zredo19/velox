import assert from "node:assert/strict";
import test from "node:test";
import {
  applyOrbitDrag,
  applyPanDrag,
  applyWheelZoom,
  createOrbitState,
  createShotState,
  IDLE_RETURN_MS,
  MAX_PITCH_RAD,
  resetOrbit,
  SHOT_MAX_MS,
  SHOT_MIN_MS,
  stepOrbitState,
  stepShotImpulse,
  triggerNextShot,
} from "../src/hud/hero/engine/camera.ts";

test("orbit drag updates yaw and clamps pitch to avoid gimbal flip", () => {
  let state = createOrbitState();
  state = applyOrbitDrag(state, 180, 0, 900, 1000);
  assert.ok(state.targetYaw < 0, "dragging right rotates yaw left around target");
  assert.equal(state.targetPitch, 0);

  // Huge vertical drag must clamp within [-MAX_PITCH_RAD, MAX_PITCH_RAD].
  // The scene follows the hand: dragging down raises the camera, dragging up lowers it.
  state = applyOrbitDrag(state, 0, 5000, 900, 1100);
  assert.equal(state.targetPitch, MAX_PITCH_RAD);
  state = applyOrbitDrag(state, 0, -10000, 900, 1200);
  assert.equal(state.targetPitch, -MAX_PITCH_RAD);
});

test("pan drag scales with zoom distance and wheel zoom respects clamps", () => {
  let state = createOrbitState();
  state = applyWheelZoom(state, 600, 0.5, 2.2, 1000);
  state = applyWheelZoom(state, 600, 0.5, 2.2, 1020);
  assert.equal(state.targetZoom, 2.2);
  state = applyWheelZoom(state, -600, 0.5, 2.2, 1100);
  state = applyWheelZoom(state, -600, 0.5, 2.2, 1120);
  state = applyWheelZoom(state, -600, 0.5, 2.2, 1140);
  assert.equal(state.targetZoom, 0.5);

  const close = applyPanDrag(state, 100, 50, 900, 6, 1200);
  const far = applyPanDrag(
    applyWheelZoom(createOrbitState(), 2000, 0.5, 2.2, 1000),
    100,
    50,
    900,
    6,
    1200,
  );
  assert.ok(Math.abs(far.targetPanX) > Math.abs(close.targetPanX));
});

test("orbit damps smoothly, yields during interaction, and eases back after 6s idle", () => {
  let state = createOrbitState();
  state = applyOrbitDrag(state, 220, -60, 900, 1000);
  state = applyWheelZoom(state, -400, 0.4, 2.5, 1000);

  // Before 6s idle, stepping damps toward user target instead of resetting.
  const mid = stepOrbitState(state, 0.1, 3000, false);
  assert.ok(Math.abs(mid.yaw) > 0.1);
  assert.ok(mid.userWeight > 0.5);

  // Double-click resets target immediately to neutral while keeping smooth motion.
  const reset = resetOrbit(mid, 3100);
  assert.equal(reset.targetYaw, 0);
  assert.equal(reset.targetPitch, 0);
  assert.equal(reset.targetPanX, 0);
  assert.equal(reset.targetPanY, 0);
  assert.equal(reset.targetZoom, 1);

  // Idle >= 6s without double-click eases target back toward neutral automatically.
  let idle = applyOrbitDrag(createOrbitState(), 300, 120, 900, 1000);
  idle = stepOrbitState(idle, 0.1, 1000 + IDLE_RETURN_MS - 100, false);
  const yawBeforeIdleReturn = Math.abs(idle.targetYaw);
  for (let i = 0; i < 6; i++) {
    idle = stepOrbitState(idle, 0.1, 1000 + IDLE_RETURN_MS + 100 + i * 100, false);
  }
  assert.ok(Math.abs(idle.targetYaw) < yawBeforeIdleReturn * 0.65);

  for (let i = 0; i < 60; i++) {
    idle = stepOrbitState(idle, 0.1, 1000 + IDLE_RETURN_MS + 300 + i * 100, false);
  }
  assert.ok(Math.abs(idle.yaw) < 0.01);
  assert.ok(Math.abs(idle.zoom - 1) < 0.01);
  assert.ok(idle.userWeight < 0.05);
});

test("camera shots fire within 2.6-3.8s cadence and settle back to neutral", () => {
  let shot = createShotState();
  shot = triggerNextShot(shot, 0, () => 0.2);
  assert.ok(shot.nextAtMs >= SHOT_MIN_MS && shot.nextAtMs <= SHOT_MAX_MS);

  const mid = stepShotImpulse(shot, shot.startMs + shot.durationMs * 0.5);
  const magnitude =
    Math.abs(mid.yaw) + Math.abs(mid.pitch) + Math.abs(mid.zoomMul - 1) + Math.abs(mid.panX) + Math.abs(mid.panY);
  assert.ok(magnitude > 0.01, "active camera shot must produce visible impulse");

  const settled = stepShotImpulse(shot, shot.startMs + shot.durationMs + 50);
  assert.equal(settled.yaw, 0);
  assert.equal(settled.pitch, 0);
  assert.equal(settled.zoomMul, 1);
  assert.equal(settled.fovOffset, 0);
});
