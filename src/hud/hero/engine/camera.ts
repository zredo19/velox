/**
 * Pure user-orbit camera math + in-scene camera "shot" impulse layer.
 * Free of three.js imports so it runs directly under `node --test`.
 */

export const MAX_PITCH_RAD = Math.PI * 0.44;
export const DEFAULT_MIN_ZOOM = 0.35;
export const DEFAULT_MAX_ZOOM = 3.0;
export const IDLE_RETURN_MS = 6000;

export const SHOT_MIN_MS = 2600;
export const SHOT_MAX_MS = 3800;

export type CameraShotKind = "push-in" | "whip" | "dolly";

export interface OrbitState {
  targetYaw: number;
  targetPitch: number;
  targetPanX: number;
  targetPanY: number;
  targetZoom: number;
  yaw: number;
  pitch: number;
  panX: number;
  panY: number;
  zoom: number;
  userWeight: number;
  lastInteractMs: number;
  hasInteracted: boolean;
}

export interface ShotState {
  kind: CameraShotKind;
  startMs: number;
  durationMs: number;
  direction: number;
  nextAtMs: number;
}

export interface ShotImpulse {
  yaw: number;
  pitch: number;
  zoomMul: number;
  fovOffset: number;
  panX: number;
  panY: number;
}

const ZERO_IMPULSE: ShotImpulse = {
  yaw: 0,
  pitch: 0,
  zoomMul: 1,
  fovOffset: 0,
  panX: 0,
  panY: 0,
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value >= 1) return 0.999999999;
  return value;
}

function smoothBell(t: number): number {
  if (t <= 0 || t >= 1) return 0;
  const s = Math.sin(t * Math.PI);
  return s * s;
}

export function createOrbitState(): OrbitState {
  return {
    targetYaw: 0,
    targetPitch: 0,
    targetPanX: 0,
    targetPanY: 0,
    targetZoom: 1,
    yaw: 0,
    pitch: 0,
    panX: 0,
    panY: 0,
    zoom: 1,
    userWeight: 0,
    lastInteractMs: -100_000,
    hasInteracted: false,
  };
}

export function applyOrbitDrag(
  state: OrbitState,
  dxPx: number,
  dyPx: number,
  viewportHeight: number,
  nowMs: number,
): OrbitState {
  const scale = (Math.PI * 1.15) / Math.max(240, viewportHeight);
  return {
    ...state,
    targetYaw: state.targetYaw - dxPx * scale,
    targetPitch: clamp(state.targetPitch - dyPx * scale, -MAX_PITCH_RAD, MAX_PITCH_RAD),
    lastInteractMs: nowMs,
    hasInteracted: true,
  };
}

export function applyPanDrag(
  state: OrbitState,
  dxPx: number,
  dyPx: number,
  viewportHeight: number,
  radius: number,
  nowMs: number,
): OrbitState {
  const dist = Math.max(0.5, radius * state.targetZoom);
  const worldPerPx = (dist * 0.95) / Math.max(240, viewportHeight);
  const maxPan = Math.max(2.5, radius * 1.6);
  return {
    ...state,
    targetPanX: clamp(state.targetPanX - dxPx * worldPerPx, -maxPan, maxPan),
    targetPanY: clamp(state.targetPanY + dyPx * worldPerPx, -maxPan, maxPan),
    lastInteractMs: nowMs,
    hasInteracted: true,
  };
}

export function applyWheelZoom(
  state: OrbitState,
  deltaY: number,
  minZoom = DEFAULT_MIN_ZOOM,
  maxZoom = DEFAULT_MAX_ZOOM,
  nowMs = 0,
): OrbitState {
  const clampedDelta = clamp(deltaY, -600, 600);
  const factor = Math.exp(clampedDelta * 0.0012);
  const lo = Math.max(0.15, minZoom);
  const hi = Math.max(lo, maxZoom);
  return {
    ...state,
    targetZoom: clamp(state.targetZoom * factor, lo, hi),
    lastInteractMs: nowMs,
    hasInteracted: true,
  };
}

export function resetOrbit(state: OrbitState, nowMs: number): OrbitState {
  return {
    ...state,
    targetYaw: 0,
    targetPitch: 0,
    targetPanX: 0,
    targetPanY: 0,
    targetZoom: 1,
    lastInteractMs: nowMs - IDLE_RETURN_MS,
    hasInteracted: true,
  };
}

export function stepOrbitState(
  state: OrbitState,
  dtSec: number,
  nowMs: number,
  isInteracting: boolean,
): OrbitState {
  const dt = clamp(dtSec, 0, 0.1);
  let targetYaw = state.targetYaw;
  let targetPitch = state.targetPitch;
  let targetPanX = state.targetPanX;
  let targetPanY = state.targetPanY;
  let targetZoom = state.targetZoom;

  const idleMs = nowMs - state.lastInteractMs;
  if (!isInteracting && idleMs >= IDLE_RETURN_MS) {
    const retK = 1 - Math.exp(-dt * 1.4);
    targetYaw += (0 - targetYaw) * retK;
    targetPitch += (0 - targetPitch) * retK;
    targetPanX += (0 - targetPanX) * retK;
    targetPanY += (0 - targetPanY) * retK;
    targetZoom += (1 - targetZoom) * retK;
    if (Math.abs(targetYaw) < 1e-4) targetYaw = 0;
    if (Math.abs(targetPitch) < 1e-4) targetPitch = 0;
    if (Math.abs(targetPanX) < 1e-4) targetPanX = 0;
    if (Math.abs(targetPanY) < 1e-4) targetPanY = 0;
    if (Math.abs(targetZoom - 1) < 1e-4) targetZoom = 1;
  }

  const dampK = 1 - Math.exp(-dt * 10.5);
  const yaw = state.yaw + (targetYaw - state.yaw) * dampK;
  const pitch = state.pitch + (targetPitch - state.pitch) * dampK;
  const panX = state.panX + (targetPanX - state.panX) * dampK;
  const panY = state.panY + (targetPanY - state.panY) * dampK;
  const zoom = state.zoom + (targetZoom - state.zoom) * dampK;

  const activeOffset =
    Math.abs(yaw) * 1.8 +
    Math.abs(pitch) * 1.8 +
    Math.abs(panX) * 0.6 +
    Math.abs(panY) * 0.6 +
    Math.abs(zoom - 1) * 2.4;
  const targetWeight = isInteracting || idleMs < IDLE_RETURN_MS ? clamp(activeOffset, isInteracting ? 1 : 0, 1) : clamp(activeOffset, 0, 1);
  const userWeight = state.userWeight + (targetWeight - state.userWeight) * (1 - Math.exp(-dt * 8));

  return {
    targetYaw,
    targetPitch,
    targetPanX,
    targetPanY,
    targetZoom,
    yaw,
    pitch,
    panX,
    panY,
    zoom,
    userWeight,
    lastInteractMs: isInteracting ? nowMs : state.lastInteractMs,
    hasInteracted: state.hasInteracted || isInteracting,
  };
}

export function createShotState(nowMs = 0, rng: () => number = Math.random): ShotState {
  const interval = Math.round(SHOT_MIN_MS + clampUnit(rng()) * (SHOT_MAX_MS - SHOT_MIN_MS));
  return {
    kind: "push-in",
    startMs: -100_000,
    durationMs: 1350,
    direction: 1,
    nextAtMs: nowMs + interval,
  };
}

export function triggerNextShot(
  prev: ShotState,
  nowMs: number,
  rng: () => number = Math.random,
): ShotState {
  const kinds: readonly CameraShotKind[] = ["push-in", "whip", "dolly"];
  const r = clampUnit(rng());
  let nextKind = kinds[Math.floor(r * kinds.length)];
  if (nextKind === prev.kind) {
    nextKind = kinds[(kinds.indexOf(nextKind) + 1) % kinds.length];
  }
  const durationMs =
    nextKind === "push-in" ? 1350 : nextKind === "whip" ? 1150 : 1650;
  const intervalMs = Math.round(SHOT_MIN_MS + clampUnit(rng()) * (SHOT_MAX_MS - SHOT_MIN_MS));
  return {
    kind: nextKind,
    startMs: nowMs,
    durationMs,
    direction: rng() < 0.5 ? -1 : 1,
    nextAtMs: nowMs + intervalMs,
  };
}

export function stepShotImpulse(state: ShotState, nowMs: number): ShotImpulse {
  const elapsed = nowMs - state.startMs;
  if (elapsed <= 0 || elapsed >= state.durationMs) {
    return ZERO_IMPULSE;
  }
  const t = elapsed / state.durationMs;
  const env = smoothBell(t);
  const dir = state.direction;

  if (state.kind === "push-in") {
    return {
      yaw: dir * 0.04 * env,
      pitch: -0.025 * env,
      zoomMul: 1 - 0.13 * env,
      fovOffset: -2.2 * env,
      panX: 0,
      panY: 0,
    };
  }
  if (state.kind === "whip") {
    return {
      yaw: dir * 0.22 * env,
      pitch: dir * 0.03 * Math.sin(t * Math.PI * 2) * env,
      zoomMul: 1 - 0.05 * env,
      fovOffset: 1.4 * env,
      panX: dir * 0.18 * env,
      panY: 0,
    };
  }
  // dolly
  return {
    yaw: dir * 0.09 * Math.sin(t * Math.PI * 2) * 0.5 + dir * 0.05 * env,
    pitch: 0.08 * env,
    zoomMul: 1 + 0.06 * env - 0.11 * smoothBell(Math.min(1, t * 1.3)),
    fovOffset: -1.0 * env,
    panX: -dir * 0.12 * env,
    panY: 0.08 * env,
  };
}
