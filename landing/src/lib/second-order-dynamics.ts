/**
 * Second-order spring dynamics (f = natural frequency, z = damping ratio, r = initial response)
 * and easing/remapping utilities matching Lusion's fluid motion curves.
 */

export const clamp = (v: number, min: number, max: number) =>
  v < min ? min : v > max ? max : v;

export const saturate = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const easeExpoOut = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

export const easeExpoInOut = (t: number) => {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2;
};

export const easeQuadInOut = (t: number) =>
  t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

/** Cubic-bezier(0.35, 0, 0, 1) — Lusion's signature snappy-settle easing. */
export const easeLusion = (t: number) => {
  const x = saturate(t);
  if (x <= 0 || x >= 1) return x;
  // Fast Newton-Raphson solve for cubic-bezier(0.35, 0, 0, 1)
  // Bx(u) = 3*(1-u)^2*u*0.35 + u^3 = 1.05*u - 2.1*u^2 + 2.05*u^3
  // By(u) = 3*(1-u)*u^2*1 + u^3 = 3*u^2 - 2*u^3
  let u = x;
  for (let i = 0; i < 4; i++) {
    const bx = ((2.05 * u - 2.1) * u + 1.05) * u - x;
    const dbx = (6.15 * u - 4.2) * u + 1.05;
    if (Math.abs(dbx) < 1e-5) break;
    u = clamp(u - bx / dbx, 0, 1);
  }
  return u * u * (3 - 2 * u);
};

export const fit = (
  value: number,
  inMin: number,
  inMax: number,
  outMin: number,
  outMax: number,
  easeFn?: (t: number) => number
) => {
  const t = inMax === inMin ? 0 : saturate((value - inMin) / (inMax - inMin));
  const e = easeFn ? easeFn(t) : t;
  return outMin + (outMax - outMin) * e;
};

/**
 * Robust second-order dynamics solver (pole-matched stability so arbitrary dt never explodes).
 */
export class ScalarDynamics {
  value: number;
  target: number;
  private prevTarget: number;
  private vel = 0;
  private w = 0;
  private z = 0;
  private d = 0;
  private k1 = 0;
  private k2 = 0;
  private k3 = 0;

  constructor(initial: number, f = 1.5, z = 0.8, r = 2) {
    this.value = initial;
    this.target = initial;
    this.prevTarget = initial;
    this.setFZR(f, z, r);
  }

  setFZR(f: number, z: number, r: number) {
    const w = Math.PI * 2 * f;
    this.w = w;
    this.z = z;
    this.d = w * Math.sqrt(Math.abs(z * z - 1));
    this.k1 = z / (Math.PI * f);
    this.k2 = 1 / (w * w);
    this.k3 = (r * z) / w;
  }

  reset(v: number) {
    this.value = v;
    this.target = v;
    this.prevTarget = v;
    this.vel = 0;
  }

  update(dt: number, nextTarget = this.target): number {
    if (dt <= 0) return this.value;
    const clampedDt = Math.min(dt, 0.05);
    this.target = nextTarget;
    const xd = (nextTarget - this.prevTarget) / clampedDt;
    this.prevTarget = nextTarget;

    let k1s: number;
    let k2s: number;
    if (this.w * clampedDt < this.z) {
      k1s = this.k1;
      k2s = Math.max(
        this.k2,
        (clampedDt * clampedDt) / 2 + (clampedDt * this.k1) / 2,
        clampedDt * this.k1
      );
    } else {
      const t1 = Math.exp(-this.z * this.w * clampedDt);
      const alpha =
        2 * t1 * (this.z <= 1 ? Math.cos(clampedDt * this.d) : Math.cosh(clampedDt * this.d));
      const beta = t1 * t1;
      const t2 = clampedDt / (1 + beta - alpha);
      k1s = (1 - beta) * t2;
      k2s = clampedDt * t2;
    }

    this.value += clampedDt * this.vel;
    this.vel += (clampedDt * (nextTarget + this.k3 * xd - this.value - k1s * this.vel)) / k2s;
    return this.value;
  }
}

export class Vec3Dynamics {
  x: ScalarDynamics;
  y: ScalarDynamics;
  z: ScalarDynamics;

  constructor(x = 0, y = 0, z = 0, f = 1, damping = 0.6, r = 2) {
    this.x = new ScalarDynamics(x, f, damping, r);
    this.y = new ScalarDynamics(y, f, damping, r);
    this.z = new ScalarDynamics(z, f, damping, r);
  }

  reset(x: number, y: number, z: number) {
    this.x.reset(x);
    this.y.reset(y);
    this.z.reset(z);
  }

  update(dt: number, tx: number, ty: number, tz: number) {
    this.x.update(dt, tx);
    this.y.update(dt, ty);
    this.z.update(dt, tz);
  }
}
