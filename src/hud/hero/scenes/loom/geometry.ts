/**
 * Procedural BufferGeometry builders for the Context Loom scene.
 * Matches loom.jpg's disciplined silhouette: compact vertical wings sweeping gracefully through
 * 6 converging layers into a tight golden-white waist, preserving generous near-black space.
 */
import * as THREE from "three";
import type { QualityTier } from "../../types";

export const LOOM_INPUT_LABELS: readonly string[] = [
  "prompt",
  "CLAUDE.md",
  "local.md",
  "memory/",
  "rules/",
  "skills/",
  "mcp",
  "hooks",
  "tools",
  "git",
  "cwd",
  "history",
  "plan",
  "agents",
  "context",
  "tokens",
  "cache",
  "compact",
];

export const LOOM_OUTPUT_SLOTS = 12;
export const LOOM_LEFT_X = -3.45;
export const LOOM_RIGHT_X = 3.45;
export const LOOM_WAIST_Y = -0.18;
export const LOOM_LEFT_TOP = 1.05;
export const LOOM_LEFT_BOTTOM = -1.25;
export const LOOM_RIGHT_TOP = 1.32;
export const LOOM_RIGHT_BOTTOM = -1.18;

export const QUALITY_CURVE_COUNT: Record<QualityTier, number> = {
  0: 900,
  1: 2100,
  2: 3900,
  3: 6000,
};

export const QUALITY_DUST_COUNT: Record<QualityTier, number> = {
  0: 200,
  1: 420,
  2: 750,
  3: 1100,
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

function cubicBezier(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const it = 1 - t;
  return it * it * it * p0 + 3 * it * it * t * p1 + 3 * it * t * t * p2 + t * t * t * p3;
}

export function getLeftRowY(index: number, count = LOOM_INPUT_LABELS.length): number {
  const frac = count > 1 ? index / (count - 1) : 0.5;
  return LOOM_LEFT_TOP - frac * (LOOM_LEFT_TOP - LOOM_LEFT_BOTTOM);
}

export function getRightRowY(index: number, count = LOOM_OUTPUT_SLOTS): number {
  const frac = count > 1 ? index / (count - 1) : 0.5;
  return LOOM_RIGHT_TOP - frac * (LOOM_RIGHT_TOP - LOOM_RIGHT_BOTTOM);
}

/**
 * Builds the 6-layer converging curve bundle as a single LineSegments BufferGeometry.
 * 24-72 crisp hero harp strands define the iconic bowtie contour from loom.jpg, while thousands
 * of ultra-faint silk strands build smooth copper density around them.
 */
export function buildLoomCurvesGeometry(quality: QualityTier): THREE.BufferGeometry {
  const curveCount = QUALITY_CURVE_COUNT[quality];
  const halfSegments = 6;
  const totalSegmentsPerCurve = halfSegments * 2;
  const totalSegments = curveCount * totalSegmentsPerCurve;
  const vertexCount = totalSegments * 2;

  const positions = new Float32Array(vertexCount * 3);
  const params = new Float32Array(vertexCount);
  const phases = new Float32Array(vertexCount);
  const speeds = new Float32Array(vertexCount);
  const inputs = new Float32Array(vertexCount);
  const weights = new Float32Array(vertexCount);

  const rng = mulberry32(90210);
  const inputCount = LOOM_INPUT_LABELS.length;
  const layerCount = 6;
  const heroCount = Math.max(18, Math.min(36, Math.round(curveCount * 0.006)));

  let vIdx = 0;

  for (let c = 0; c < curveCount; c++) {
    const isHero = c < heroCount;
    const isMid = !isHero && c < Math.round(curveCount * 0.05);

    const inputIdx = isHero
      ? Math.floor((c / heroCount) * inputCount) % inputCount
      : c % inputCount;
    const outputIdx = isHero
      ? Math.floor((c / heroCount) * LOOM_OUTPUT_SLOTS) % LOOM_OUTPUT_SLOTS
      : (c * 7 + Math.floor(c / inputCount)) % LOOM_OUTPUT_SLOTS;

    const layerIdx = c % layerCount;
    const layerNorm = layerIdx / (layerCount - 1) - 0.5;

    const weight = isHero
      ? 1.0
      : isMid
        ? 0.42 + rng() * 0.2
        : 0.05 + Math.pow(rng(), 2.4) * 0.22;
    const phase = rng();
    const speed = 0.5 + rng() * 0.85;

    const yStart = getLeftRowY(inputIdx) + (isHero ? 0 : (rng() - 0.5) * 0.08);
    const yEnd = getRightRowY(outputIdx) + (isHero ? 0 : (rng() - 0.5) * 0.1);

    // 3D depth spreads cleanly across the wings and pinches tightly at the waist.
    const zBase = isHero ? layerNorm * 0.2 : (rng() - 0.5) * 0.95 + layerNorm * 0.28;
    const zStart = zBase;
    const zEnd = -zBase * 0.35 + (rng() - 0.5) * 0.32;
    const zWaist = (rng() - 0.5) * (isHero ? 0.025 : 0.06);
    const yWaist = LOOM_WAIST_Y + (rng() - 0.5) * (isHero ? 0.014 : 0.045);

    // Swept bowtie contour matching loom.jpg: left fans gently down-in, right arches gracefully up-out.
    const leftArch = (yStart - LOOM_WAIST_Y) * 0.18 + (isHero ? 0.16 : 0.12 + (rng() - 0.5) * 0.14);
    const rightArch = (yEnd - LOOM_WAIST_Y) * 0.24 + (isHero ? 0.36 : 0.28 + (rng() - 0.5) * 0.18);

    const lx0 = LOOM_LEFT_X;
    const ly0 = yStart;
    const lx1 = LOOM_LEFT_X * 0.62;
    const ly1 = yStart + leftArch * 0.48;
    const lz1 = zStart * 0.72;
    const lx2 = LOOM_LEFT_X * 0.26;
    const ly2 = yWaist + (yStart - yWaist) * 0.1 + layerNorm * 0.035;
    const lz2 = zWaist * 1.4 + zStart * 0.12;

    const rx1 = LOOM_RIGHT_X * 0.28;
    const ry1 = yWaist + (yEnd - yWaist) * 0.08 + layerNorm * 0.035;
    const rz1 = zWaist * 1.4 + zEnd * 0.12;
    const rx2 = LOOM_RIGHT_X * 0.56;
    const ry2 = yEnd + rightArch * 0.72;
    const rz2 = zEnd * 0.72;
    const rx3 = LOOM_RIGHT_X;
    const ry3 = yEnd;

    let prevX = lx0;
    let prevY = ly0;
    let prevZ = zStart;
    let prevU = 0;

    for (let s = 1; s <= halfSegments; s++) {
      const t = s / halfSegments;
      const x = cubicBezier(lx0, lx1, lx2, 0, t);
      const y = cubicBezier(ly0, ly1, ly2, yWaist, t);
      const z = cubicBezier(zStart, lz1, lz2, zWaist, t);
      const u = t * 0.5;

      const p0 = vIdx * 3;
      positions[p0] = prevX;
      positions[p0 + 1] = prevY;
      positions[p0 + 2] = prevZ;
      params[vIdx] = prevU;
      phases[vIdx] = phase;
      speeds[vIdx] = speed;
      inputs[vIdx] = inputIdx;
      weights[vIdx] = weight;
      vIdx++;

      const p1 = vIdx * 3;
      positions[p1] = x;
      positions[p1 + 1] = y;
      positions[p1 + 2] = z;
      params[vIdx] = u;
      phases[vIdx] = phase;
      speeds[vIdx] = speed;
      inputs[vIdx] = inputIdx;
      weights[vIdx] = weight;
      vIdx++;

      prevX = x;
      prevY = y;
      prevZ = z;
      prevU = u;
    }

    for (let s = 1; s <= halfSegments; s++) {
      const t = s / halfSegments;
      const x = cubicBezier(0, rx1, rx2, rx3, t);
      const y = cubicBezier(yWaist, ry1, ry2, ry3, t);
      const z = cubicBezier(zWaist, rz1, rz2, zEnd, t);
      const u = 0.5 + t * 0.5;

      const p0 = vIdx * 3;
      positions[p0] = prevX;
      positions[p0 + 1] = prevY;
      positions[p0 + 2] = prevZ;
      params[vIdx] = prevU;
      phases[vIdx] = phase;
      speeds[vIdx] = speed;
      inputs[vIdx] = inputIdx;
      weights[vIdx] = weight;
      vIdx++;

      const p1 = vIdx * 3;
      positions[p1] = x;
      positions[p1 + 1] = y;
      positions[p1 + 2] = z;
      params[vIdx] = u;
      phases[vIdx] = phase;
      speeds[vIdx] = speed;
      inputs[vIdx] = inputIdx;
      weights[vIdx] = weight;
      vIdx++;

      prevX = x;
      prevY = y;
      prevZ = z;
      prevU = u;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aParam", new THREE.BufferAttribute(params, 1));
  geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
  geometry.setAttribute("aSpeed", new THREE.BufferAttribute(speeds, 1));
  geometry.setAttribute("aInput", new THREE.BufferAttribute(inputs, 1));
  geometry.setAttribute("aWeight", new THREE.BufferAttribute(weights, 1));
  return geometry;
}

/**
 * Builds the architectural vertical spine, horizontal tick rungs, left chevron feeds, and terminal dots.
 */
export function buildSpineGeometry(): {
  lines: THREE.BufferGeometry;
  nodes: THREE.BufferGeometry;
} {
  const linePositions: number[] = [];
  const nodePositions: number[] = [];

  const topY = 2.85;
  const botY = -2.85;
  linePositions.push(0, botY, 0, 0, topY, 0);

  const rungCount = 34;
  for (let i = 0; i < rungCount; i++) {
    const f = i / (rungCount - 1);
    const y = topY - f * (topY - botY);
    const nearWaist = Math.exp(-Math.pow((y - LOOM_WAIST_Y) / 1.05, 2));
    const halfSpan = 0.2 + nearWaist * 0.08 + (i % 4 === 0 ? 0.1 : 0);
    linePositions.push(-halfSpan, y, 0, halfSpan, y, 0);
    nodePositions.push(-halfSpan, y, 0, halfSpan, y, 0, 0, y, 0);

    const tick = 0.03;
    linePositions.push(-halfSpan, y - tick, 0, -halfSpan, y + tick, 0);
    linePositions.push(halfSpan, y - tick, 0, halfSpan, y + tick, 0);
  }

  // Subtle 6-layer guide ticks above/below the fan.
  const layerXs = [-2.6, -1.74, -0.88, 0.88, 1.74, 2.6];
  for (let i = 0; i < layerXs.length; i++) {
    const lx = layerXs[i];
    const h = 0.12 + (i === 2 || i === 3 ? 0.07 : 0);
    linePositions.push(lx, -2.25, -0.2, lx, -2.25 + h, -0.2);
    linePositions.push(lx, 2.08, -0.2, lx, 2.08 - h, -0.2);
    nodePositions.push(lx, -2.25, -0.2, lx, 2.08, -0.2);
  }

  // Tiny chevron feed connectors between left labels and curve origins.
  for (let i = 0; i < LOOM_INPUT_LABELS.length; i++) {
    const y = getLeftRowY(i);
    const x0 = LOOM_LEFT_X - 0.18;
    const x1 = LOOM_LEFT_X - 0.09;
    const x2 = LOOM_LEFT_X;
    linePositions.push(x0, y - 0.022, 0, x1, y + 0.022, 0);
    linePositions.push(x1, y + 0.022, 0, x2, y, 0);
  }

  // Crisp terminal pin dots on the right column.
  for (let i = 0; i < LOOM_OUTPUT_SLOTS; i++) {
    const y = getRightRowY(i);
    nodePositions.push(LOOM_RIGHT_X, y, 0);
  }

  const lines = new THREE.BufferGeometry();
  lines.setAttribute("position", new THREE.Float32BufferAttribute(linePositions, 3));
  const nodes = new THREE.BufferGeometry();
  nodes.setAttribute("position", new THREE.Float32BufferAttribute(nodePositions, 3));
  return { lines, nodes };
}

/**
 * Builds an ultra-faint floor perspective grid and subtle back horizon rails for 3D depth.
 */
export function buildDepthGridGeometry(): THREE.BufferGeometry {
  const pts: number[] = [];
  const floorY = -2.85;
  const xMin = -9;
  const xMax = 9;
  const zMin = -13;
  const zMax = 3;

  for (let x = xMin; x <= xMax; x += 1.8) {
    pts.push(x, floorY, zMin, x, floorY, zMax);
  }
  for (let z = zMin; z <= zMax; z += 1.8) {
    pts.push(xMin, floorY, z, xMax, floorY, z);
  }
  pts.push(-10, LOOM_WAIST_Y, -6.5, 10, LOOM_WAIST_Y, -6.5);
  pts.push(-10, 2.08, -6.5, 10, 2.08, -6.5);
  pts.push(-10, -2.25, -6.5, 10, -2.25, -6.5);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

/**
 * Builds multi-plane drifting dust particles (sharp 1-2 px points, three parallax depths).
 */
export function buildDustGeometry(quality: QualityTier): THREE.BufferGeometry {
  const count = QUALITY_DUST_COUNT[quality];
  const positions = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);
  const planes = new Float32Array(count);

  const rng = mulberry32(441122);
  for (let i = 0; i < count; i++) {
    const planeRoll = rng();
    const plane = planeRoll < 0.55 ? 0.15 : planeRoll < 0.85 ? 0.55 : 0.95;
    const z = plane < 0.3 ? -12 + rng() * 5 : plane < 0.7 ? -6.5 + rng() * 4.5 : -2 + rng() * 3.8;

    positions[i * 3] = (rng() - 0.5) * 18;
    positions[i * 3 + 1] = (rng() - 0.5) * 8.5;
    positions[i * 3 + 2] = z;

    sizes[i] = 1.0 + plane * 1.1 + Math.pow(rng(), 4) * 1.8;
    phases[i] = rng();
    planes[i] = plane;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
  geo.setAttribute("aPlane", new THREE.BufferAttribute(planes, 1));
  return geo;
}
