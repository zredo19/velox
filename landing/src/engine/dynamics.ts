/**
 * Scalar math, easing curves, and a pole-stabilized second-order dynamic system
 * for organic spring/inertia motion decoupled from frame rate.
 */

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function invLerp(a: number, b: number, value: number): number {
  if (Math.abs(b - a) < 1e-8) return 0;
  return clamp((value - a) / (b - a), 0, 1);
}

export function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * Math.max(0, dt)));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = invLerp(edge0, edge1, x);
  return t * t * (3 - 2 * t);
}

export function easeQuadInOut(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

export function easeCubicOut(t: number): number {
  const x = clamp(t, 0, 1);
  const inv = 1 - x;
  return 1 - inv * inv * inv;
}

export function easeExpoOut(t: number): number {
  const x = clamp(t, 0, 1);
  return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
}

/**
 * Second-order procedural motion filter governed by:
 *   y + k1 * y' + k2 * y'' = x + k3 * x'
 *
 * Parameters:
 * - `f`: natural frequency in Hz (higher = snappier response)
 * - `z`: damping ratio (0 = undamped oscillation, 1 = critically damped, >1 = overdamped)
 * - `r`: initial velocity response (0 = gradual ease, 1 = immediate, >1 = overshoot, <0 = anticipation)
 */
export class SecondOrderDynamics {
  private xp: number;
  private y: number;
  private yd: number;
  private k1 = 0;
  private k2 = 0;
  private k3 = 0;

  constructor(f: number, z: number, r = 0, x0 = 0) {
    this.xp = x0;
    this.y = x0;
    this.yd = 0;
    this.setParams(f, z, r);
  }

  setParams(f: number, z: number, r = 0): void {
    const safeF = Math.max(0.05, f);
    const omega = 2 * Math.PI * safeF;
    this.k1 = z / (Math.PI * safeF);
    this.k2 = 1 / (omega * omega);
    this.k3 = (r * z) / omega;
  }

  reset(value: number, velocity = 0): void {
    this.xp = value;
    this.y = value;
    this.yd = velocity;
  }

  update(dt: number, x: number, xd?: number): number {
    if (dt <= 0) return this.y;
    const step = Math.min(dt, 0.1);
    const inputVel = xd !== undefined ? xd : (x - this.xp) / step;
    this.xp = x;

    // Pole-stabilized denominator prevents numerical blow-up on frame drops.
    const k2Stable = Math.max(
      this.k2,
      (step * step) * 0.5 + (step * this.k1) * 0.5,
      step * this.k1,
    );

    this.y += step * this.yd;
    this.yd += (step * (x + this.k3 * inputVel - this.y - this.k1 * this.yd)) / k2Stable;
    return this.y;
  }

  get value(): number {
    return this.y;
  }

  get velocity(): number {
    return this.yd;
  }
}
