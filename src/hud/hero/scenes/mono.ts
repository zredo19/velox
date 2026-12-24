/**
 * MONO FIELD — pure monochrome ordered-Bayer dithered mass with sweeping
 * liquid-silver session ribbons (internal parallel stripes driven by real
 * throughput), drifting 3D square halftone particles, local turn-complete
 * shockwaves, and a periodic subtle iris inspection lens.
 *
 * Pure monochrome palette; GPU shader motion; zero per-frame allocations in
 * update(). No DOM usage (Worker-safe).
 */
import * as THREE from "three";
import type { HudEvent, HudSession, HudSignals } from "../../data/types";
import type {
  HeroAnchor,
  HeroContext,
  HeroFocus,
  HeroPalette,
  HeroScene,
  HeroSceneFactory,
  PanelHandle,
  QualityTier,
} from "../types";

const PALETTE: HeroPalette = {
  bg: "#050505",
  primary: "#f2f2f2",
  secondary: "#9a9a9a",
  accent: "#ffffff",
  ink: "#e6e6e6",
};

const TIER_SCALE: readonly number[] = [0.10, 0.24, 0.42, 0.72];

const MAX_RIBBONS = 8;
const RIBBON_SEGMENTS = 96;
const MAX_FIELD_POINTS = 92_000;
const MAX_WISP_LINES = 8_000;
const MAX_SHOCKWAVES = 4;
const MAX_ANCHORS = 6;

const LENS_PERIOD = 8.4; // seconds between inspection lens appearances

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function truncateText(value: string, maxLen: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatBytesPerSec(bps: number): string {
  if (bps >= 1_048_576) return `${(bps / 1_048_576).toFixed(1)} MB/S`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(1)} KB/S`;
  return `${Math.round(bps)} B/S`;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// Shared curve spine so background dither mass, square points, ribbons, wisps,
// and anchors stay locked together in one coherent sweeping composition.
const SHARED_SPINE_GLSL = /* glsl */ `
  // yNorm in [-1, 1] (bottom to top)
  float spineX(float yNorm, float time) {
    float s = smoothstep(-1.05, 1.05, yNorm);
    // Sweeps from upper-left toward lower-center/right like mono_field.jpg.
    float base = mix(0.68, -0.78, pow(s, 0.72));
    float sway = sin(yNorm * 1.9 + time * 0.24) * 0.18 + cos(yNorm * 3.1 - time * 0.16) * 0.08;
    return base + sway;
  }

  float spineWidth(float yNorm) {
    float s = clamp((yNorm + 1.0) * 0.5, 0.0, 1.0);
    // Narrow pinch near the bottom, fanning wide across the upper frame.
    return mix(0.68, 2.75, pow(s, 0.76));
  }

  float bayer4(vec2 p) {
    vec2 cell = mod(floor(p), 4.0);
    float x = cell.x;
    float y = cell.y;
    // Standard 4x4 ordered Bayer matrix encoded algebraically (GLSL 100 safe).
    float b = 0.0;
    float bx0 = mod(x, 2.0);
    float by0 = mod(y, 2.0);
    float bx1 = floor(x * 0.5);
    float by1 = floor(y * 0.5);
    float m0 = mod(bx0 * 2.0 + by0 * 3.0, 4.0);
    float m1 = mod(bx1 * 2.0 + by1 * 3.0, 4.0);
    b = (m0 * 4.0 + m1) / 16.0;
    return b;
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.55;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 3; i++) {
      v += a * vnoise(p);
      p = rot * p * 2.05 + vec2(1.7, 9.2);
      a *= 0.5;
    }
    return v;
  }
`;

// JS mirror of spineX/spineWidth for anchor alignment (zero allocations).
function spineXJs(yNorm: number, time: number): number {
  const s = Math.max(0, Math.min(1, (yNorm + 1.05) / 2.1));
  const smooth = s * s * (3 - 2 * s);
  const base = 0.68 + (-0.78 - 0.68) * Math.pow(smooth, 0.72);
  return base + Math.sin(yNorm * 1.9 + time * 0.24) * 0.18 + Math.cos(yNorm * 3.1 - time * 0.16) * 0.08;
}

function spineWidthJs(yNorm: number): number {
  const s = Math.max(0, Math.min(1, (yNorm + 1.0) * 0.5));
  return 0.68 + (2.75 - 0.68) * Math.pow(s, 0.76);
}

const BACK_FIELD_VERT = /* glsl */ `
  varying vec2 vWorld;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xy;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const BACK_FIELD_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uEnergy;
  uniform float uDpr;
  uniform vec2 uLensCenter;
  uniform float uLensRadius;
  uniform float uLensStrength;
  uniform vec2 uWavePos[${MAX_SHOCKWAVES}];
  uniform float uWaveAge[${MAX_SHOCKWAVES}];
  uniform float uHasWave;

  varying vec2 vWorld;

  ${SHARED_SPINE_GLSL}

  void main() {
    vec2 p = vWorld;

    // Inspection lens magnification & crisp monochrome inversion.
    float dLens = length(p - uLensCenter);
    float inLens = 0.0;
    float lensRing = 0.0;
    if (uLensStrength > 0.001 && uLensRadius > 0.01) {
      float edge = smoothstep(uLensRadius, uLensRadius - 0.025, dLens);
      inLens = edge * uLensStrength;
      p = mix(p, uLensCenter + (p - uLensCenter) * 0.80, inLens);
      lensRing = exp(-pow((dLens - uLensRadius) * 85.0, 2.0)) * uLensStrength;
    }

    float yNorm = clamp(p.y / 2.75, -1.0, 1.0);
    float cx = spineX(yNorm, uTime);
    float w = spineWidth(yNorm);
    float dx = p.x - cx;

    // Tight asymmetrical sweeping diagonal mass leaving deep crisp black margins.
    float sideW = dx < 0.0 ? w * 0.98 : w * 0.48;
    float distNorm = abs(dx) / max(sideW, 0.2);

    // Early-out skips expensive fBM noise across ~65% of the pure-black void frame
    // even when a local shockwave ring is active outside the diagonal mass.
    float wave = 0.0;
    if (uHasWave > 0.5) {
      for (int i = 0; i < ${MAX_SHOCKWAVES}; i++) {
        float age = uWaveAge[i];
        if (age >= 0.0 && age < 1.0) {
          float dist = length(p - uWavePos[i]);
          float rFront = age * 4.4;
          float band = exp(-pow((dist - rFront) * 4.8, 2.0)) * (1.0 - age);
          wave = max(wave, band);
        }
      }
    }
    if (distNorm > 1.22 && inLens < 0.002 && lensRing < 0.002 && wave < 0.005) {
      discard;
    }

    // Sweeping diagonal turbulence along the flowing mass (3-octave fBM + single vnoise detail).
    vec2 flowUv = vec2(dx * 1.45 - yNorm * 1.15, yNorm * 1.95 - uTime * (0.28 + uEnergy * 0.26));
    float n1 = fbm(flowUv * 1.35);
    float n2 = vnoise(flowUv * 3.4 + vec2(4.2, -uTime * 0.45));
    float strata = sin((dx * 11.0 + n1 * 5.2 - yNorm * 2.2) * 1.35) * 0.5 + 0.5;

    // Carve a darker trough behind the ribbon lane so striated silver bands read razor-sharp.
    float ribbonChannel = smoothstep(0.08, 0.42, abs(dx) / max(w, 0.2));
    float mass = smoothstep(1.02, 0.16, distNorm + (n1 - 0.52) * 0.62) * (0.22 + 0.78 * ribbonChannel);
    float edgeFizz = smoothstep(1.20, 0.46, distNorm) * smoothstep(0.46, 0.94, n2);
    float lum = mass * (0.03 + 0.19 * n1 + 0.14 * strata * (1.0 - distNorm * 0.65)) + edgeFizz * 0.22;

    if (wave > 0.001) {
      lum += wave * (0.38 + 0.25 * n2);
    }
    lum *= 0.68 + uEnergy * 0.34;

    // Ordered 4x4 Bayer dithering quantized onto crisp square halftone cells.
    float cellPx = max(2.0, floor(2.8 * uDpr + 0.5));
    vec2 grid = floor(gl_FragCoord.xy / cellPx);
    float threshold = bayer4(grid);

    // High-contrast monochrome halftone: deep pure blacks, crisp mid-gray, bright white grains.
    float step1 = step(threshold, lum * 1.05 - 0.08);
    float step2 = step(threshold, lum * 1.75 - 0.62);
    float value = step1 * 0.28 + step2 * 0.52;

    // Sparkling granular left flank breakup matching mono_field.jpg.
    float leftScatter = smoothstep(-0.18, -0.75, dx) * smoothstep(1.18, 0.52, distNorm);
    value += step(threshold, leftScatter * n2 * 0.85 - 0.16) * leftScatter * 0.62;

    // Pure monochrome output (deep #050505 black outside mass; crisp inverted white inside lens!).
    value = clamp(value, 0.0, 0.94);
    float finalVal = mix(value, 1.0 - value, inLens);
    finalVal = clamp(finalVal + lensRing * 0.78, 0.0, 0.98);

    float alpha = clamp(max(smoothstep(0.02, 0.12, value) * 0.92, inLens * 0.96), 0.0, 0.98);
    alpha = max(alpha, lensRing * 0.9);
    gl_FragColor = vec4(vec3(finalVal), alpha);
  }
`;

const FIELD_POINTS_VERT = /* glsl */ `
  attribute vec4 aField; // x: sideOffset (-1..1), y: size, z: speed, w: seed

  uniform float uTime;
  uniform float uEnergy;
  uniform float uDpr;
  uniform vec2 uLensCenter;
  uniform float uLensRadius;
  uniform float uLensStrength;
  uniform vec2 uWavePos[${MAX_SHOCKWAVES}];
  uniform float uWaveAge[${MAX_SHOCKWAVES}];

  varying float vLum;
  varying float vAlpha;
  varying float vInLens;
  varying float vSeed;

  ${SHARED_SPINE_GLSL}

  void main() {
    float sideOff = aField.x;
    float size = aField.y;
    float speed = aField.z;
    float seed = aField.w;

    // Vertical wrapping stream flowing upward/downward through the sweeping frame.
    float flowDir = seed > 0.35 ? -1.0 : 1.0;
    float yNorm = mod(position.y + uTime * speed * flowDir * (0.09 + uEnergy * 0.12) + 1.15, 2.3) - 1.15;
    float z = position.z;

    float cx = spineX(yNorm, uTime);
    float w = spineWidth(yNorm);
    // Keep square halftone particles on the billowing outer flanks (don't bury the center ribbons!).
    float wing = sideOff < 0.0 ? (-0.28 + sideOff * w * 1.12) : (0.24 + sideOff * w * 0.62);
    float flutter = sin(yNorm * 6.0 + uTime * (1.2 + speed) + seed * 12.56) * 0.08;
    float x = cx + wing + flutter;
    float y = yNorm * 2.85;

    vec2 p2 = vec2(x, y);

    // Local shockwaves push square particles radially and brighten crests.
    float wave = 0.0;
    for (int i = 0; i < ${MAX_SHOCKWAVES}; i++) {
      float age = uWaveAge[i];
      if (age >= 0.0 && age < 1.0) {
        vec2 delta = p2 - uWavePos[i];
        float d = length(delta);
        float rFront = age * 4.4;
        float band = exp(-pow((d - rFront) * 4.4, 2.0)) * (1.0 - age);
        if (band > 0.005) {
          vec2 dir = delta / max(d, 0.001);
          p2 += dir * band * 0.18;
          wave = max(wave, band);
        }
      }
    }

    // Inspection lens magnification + inversion flag.
    float dLens = length(p2 - uLensCenter);
    float inLens = 0.0;
    if (uLensStrength > 0.001 && uLensRadius > 0.01) {
      inLens = smoothstep(uLensRadius, uLensRadius - 0.03, dLens) * uLensStrength;
      p2 = mix(p2, uLensCenter + (p2 - uLensCenter) * 1.18, inLens);
    }

    vec3 pos = vec3(p2.x, p2.y, z + wave * 0.25);
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    float dist = max(-mvPos.z, 1.0);

    float distNorm = abs(sideOff);
    float edgeSpark = smoothstep(0.18, 0.92, distNorm);
    float flicker = 0.65 + 0.35 * sin(uTime * (2.5 + seed * 4.0) + seed * 31.0);

    // Left scatter carries crisp square halftone tiles; far edges stay fine and sparse.
    float leftBoost = sideOff < -0.15 ? 1.25 : 0.72;
    float pt = size * leftBoost * uDpr * (6.2 + wave * 6.0) / dist;
    gl_PointSize = clamp(pt, 1.0, 4.6);

    vLum = clamp(0.18 + edgeSpark * 0.44 + wave * 0.48 + (seed > 0.90 ? 0.36 : 0.0), 0.08, 0.92);
    vAlpha = clamp((0.18 + edgeSpark * 0.28 + wave * 0.35) * flicker * (0.68 + uEnergy * 0.28), 0.06, 0.68);
    vInLens = inLens;
    vSeed = seed;

    gl_Position = projectionMatrix * mvPos;
  }
`;

const FIELD_POINTS_FRAG = /* glsl */ `
  varying float vLum;
  varying float vAlpha;
  varying float vInLens;
  varying float vSeed;

  ${SHARED_SPINE_GLSL}

  void main() {
    // Crisp square halftone micro-pixels (no circular rounding!).
    vec2 cell = floor(gl_FragCoord.xy / 2.0);
    float thresh = bayer4(cell);
    // Ordered dither dropout keeps crisp pure-black gaps between tiny halftone squares.
    if (thresh > vLum * 0.72 && vSeed < 0.88) discard;

    // Slight crisp inner bevel for tiny white-on-black/black-on-white blocks.
    vec2 q = abs(gl_PointCoord - 0.5);
    float edgeMask = step(max(q.x, q.y), 0.48);
    if (edgeMask < 0.5) discard;

    float mono = vLum;
    float invMono = 1.0 - clamp(mono, 0.0, 1.0);
    float outVal = mix(mono, invMono * 0.85, vInLens);

    gl_FragColor = vec4(vec3(outVal), vAlpha * (0.75 + 0.25 * (1.0 - vInLens)));
  }
`;

const RIBBON_VERT = /* glsl */ `
  attribute vec4 aRibbon; // x: s (0 bottom -> 1 top), y: across (-1..1), z: slotIndex (0..7), w: seed

  uniform float uTime;
  uniform float uRibbonAmp[${MAX_RIBBONS}];
  uniform float uRibbonFreq[${MAX_RIBBONS}];
  uniform float uRibbonBright[${MAX_RIBBONS}];
  uniform float uRibbonActive[${MAX_RIBBONS}];
  uniform float uRibbonOffset[${MAX_RIBBONS}];
  uniform float uRibbonWidth[${MAX_RIBBONS}];
  uniform vec2 uLensCenter;
  uniform float uLensRadius;
  uniform float uLensStrength;
  uniform vec2 uWavePos[${MAX_SHOCKWAVES}];
  uniform float uWaveAge[${MAX_SHOCKWAVES}];

  varying float vS;
  varying float vAcross;
  varying float vBright;
  varying float vFreq;
  varying float vAlive;
  varying float vSeed;
  varying float vBlocked;
  varying float vWave;
  varying vec2 vWorld2;

  ${SHARED_SPINE_GLSL}

  void main() {
    float s = aRibbon.x;
    float across = aRibbon.y;
    int idx = int(aRibbon.z + 0.5);
    float seed = aRibbon.w;

    float amp = 0.0;
    float freq = 1.0;
    float bright = 0.0;
    float rActive = 0.0;
    float offset = 0.0;
    float width = 0.2;

    for (int i = 0; i < ${MAX_RIBBONS}; i++) {
      if (i == idx) {
        amp = uRibbonAmp[i];
        freq = uRibbonFreq[i];
        bright = uRibbonBright[i];
        rActive = uRibbonActive[i];
        offset = uRibbonOffset[i];
        width = uRibbonWidth[i];
      }
    }

    if (rActive < 0.001) {
      vAlive = 0.0;
      vS = s;
      vAcross = across;
      vBright = 0.0;
      vFreq = 1.0;
      vSeed = seed;
      vBlocked = 0.0;
      vWave = 0.0;
      vWorld2 = vec2(0.0);
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float yNorm = mix(-1.08, 1.08, s);
    float cx = spineX(yNorm, uTime);
    float spanW = spineWidth(yNorm);

    // Individual session ribbons travel side by side in the sweeping channel.
    float laneX = offset * spanW * 0.42;
    float wavePhase = yNorm * (2.6 + freq * 1.4) - uTime * (0.75 + freq * 0.55) + seed * 6.28318;
    float flutter = (sin(wavePhase) * 0.65 + cos(wavePhase * 1.73 + 0.8) * 0.35) * amp;

    // Slight perspective fan narrowing at the bottom funnel like mono_field.jpg.
    float funnelScale = mix(0.42, 1.18, pow(s, 0.72));
    float halfW = width * funnelScale * 0.5;
    float x = cx + laneX + flutter + across * halfW;
    float y = yNorm * 2.85;
    // Slight Z layer ordering gives overlapping ribbons crisp dark-silver depth.
    float z = 0.12 + aRibbon.z * 0.055 + cos(across * 1.57) * 0.14;

    vec2 p2 = vec2(x, y);
    float waveHit = 0.0;
    for (int i = 0; i < ${MAX_SHOCKWAVES}; i++) {
      float age = uWaveAge[i];
      if (age >= 0.0 && age < 1.0) {
        float d = length(p2 - uWavePos[i]);
        float rFront = age * 4.4;
        float band = exp(-pow((d - rFront) * 4.6, 2.0)) * (1.0 - age);
        waveHit = max(waveHit, band);
        x += sign(across + 0.001) * band * 0.06;
      }
    }

    // Apply subtle lens distortion so ribbons stay locked inside the inspection circle.
    if (uLensStrength > 0.001 && uLensRadius > 0.01) {
      float dLens = length(vec2(x, y) - uLensCenter);
      float inL = smoothstep(uLensRadius, uLensRadius - 0.025, dLens) * uLensStrength;
      vec2 mag = uLensCenter + (vec2(x, y) - uLensCenter) * 1.22;
      x = mix(x, mag.x, inL);
      y = mix(y, mag.y, inL);
    }

    vS = s;
    vAcross = across;
    vBright = bright;
    vFreq = freq;
    vAlive = rActive;
    vSeed = seed;
    // Encode blocked state via rActive > 1.5.
    vBlocked = rActive > 1.5 ? 1.0 : 0.0;
    vWave = waveHit;
    vWorld2 = vec2(x, y);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(x, y, z, 1.0);
  }
`;

const RIBBON_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec2 uLensCenter;
  uniform float uLensRadius;
  uniform float uLensStrength;

  varying float vS;
  varying float vAcross;
  varying float vBright;
  varying float vFreq;
  varying float vAlive;
  varying float vSeed;
  varying float vBlocked;
  varying float vWave;
  varying vec2 vWorld2;

  ${SHARED_SPINE_GLSL}

  void main() {
    if (vAlive < 0.001) discard;

    float a = abs(vAcross);
    // Deep recessed dark borders and troughs between adjacent metallic ribbons.
    float body = smoothstep(1.0, 0.88, a);
    float edgeHighlight = exp(-pow((a - 0.74) * 16.0, 2.0)) * 0.32;

    // Parallel internal striations & fine brushed ridges flowing vertically along each band.
    float stripeFreq = 18.0 + vFreq * 8.0;
    float drift = uTime * (0.65 + vFreq * 0.55);
    float s1 = sin(vAcross * stripeFreq + sin(vS * 9.0 - drift) * 0.55) * 0.5 + 0.5;
    float s2 = sin(vAcross * (stripeFreq * 2.5) - vS * 3.0 + vSeed * 21.0) * 0.5 + 0.5;
    float ridge = pow(s1, 3.2) * 0.68 + pow(s2, 3.8) * 0.32;

    // Liquid mercury specular sheen along the ribbon crown (capped under bloom blowout!).
    float sheen = pow(max(1.0 - a * 0.96, 0.0), 2.1);
    float travelShimmer = 0.70 + 0.30 * sin(vS * 10.0 - drift * 2.4 + vSeed * 15.0);

    // Subtle monochrome hatched strobe pattern for blocked sessions.
    float hatch = vBlocked > 0.5
      ? step(0.52, fract((vS * 28.0 + vAcross * 2.0) - uTime * 2.2)) * 0.36
      : 0.0;

    float grain = (hash21(floor(gl_FragCoord.xy / 1.5)) - 0.5) * 0.07;
    float lum = (0.04 + ridge * 0.58 + sheen * 0.34 + edgeHighlight + hatch) * travelShimmer * min(vBright, 0.95) + vWave * 0.45 + grain;
    float trough = smoothstep(0.96, 0.68, a);
    lum *= mix(0.02, 1.0, trough);

    // Subtle lens inversion synchronized with the background field.
    float inLens = 0.0;
    float lensRing = 0.0;
    if (uLensStrength > 0.001 && uLensRadius > 0.01) {
      float dLens = length(vWorld2 - uLensCenter);
      inLens = smoothstep(uLensRadius, uLensRadius - 0.025, dLens) * uLensStrength;
      lensRing = exp(-pow((dLens - uLensRadius) * 85.0, 2.0)) * uLensStrength;
    }

    float clamped = clamp(lum, 0.0, 0.94);
    float finalVal = mix(clamped, 1.0 - clamped, inLens);
    finalVal = clamp(finalVal + lensRing * 0.78, 0.0, 0.98);

    float alpha = body * clamp(vAlive, 0.0, 1.0) * 0.98;
    gl_FragColor = vec4(vec3(finalVal), alpha);
  }
`;

const WISP_VERT = /* glsl */ `
  attribute vec4 aWisp; // x: endFlag, y: speed, z: phase, w: sideOff

  uniform float uTime;
  uniform float uEnergy;
  uniform vec2 uLensCenter;
  uniform float uLensRadius;
  uniform float uLensStrength;

  varying float vEnd;
  varying float vSeed;
  varying float vInLens;

  ${SHARED_SPINE_GLSL}

  void main() {
    float sBase = position.x;
    float span = position.y;
    float seed = position.z;
    float endFlag = aWisp.x;
    float speed = aWisp.y;
    float phase = aWisp.z;
    float sideOff = aWisp.w;

    float s = fract(sBase + uTime * speed * (0.06 + uEnergy * 0.08) + phase);
    float sPt = clamp(s - (1.0 - endFlag) * span, 0.0, 1.0);
    float yNorm = mix(-1.05, 1.05, sPt);
    float cx = spineX(yNorm, uTime);
    float w = spineWidth(yNorm);
    float x = cx + sideOff * w * 1.12 + sin(yNorm * 7.0 + uTime * 0.9 + seed * 18.0) * 0.07;
    float y = yNorm * 2.85;

    float inLens = 0.0;
    if (uLensStrength > 0.001 && uLensRadius > 0.01) {
      float dLens = length(vec2(x, y) - uLensCenter);
      inLens = smoothstep(uLensRadius, uLensRadius - 0.025, dLens) * uLensStrength;
    }

    vEnd = endFlag;
    vSeed = seed;
    vInLens = inLens;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(x, y, 0.05 + seed * 0.65, 1.0);
  }
`;

const WISP_FRAG = /* glsl */ `
  uniform float uEnergy;

  varying float vEnd;
  varying float vSeed;
  varying float vInLens;

  void main() {
    float alpha = sin(vEnd * 3.14159265) * (0.024 + 0.042 * fract(vSeed * 9.3)) * (0.65 + uEnergy * 0.35);
    float mono = mix(0.86, 0.12, vInLens);
    gl_FragColor = vec4(vec3(mono), alpha);
  }
`;

function buildBackgroundField(dpr: number): {
  geometry: THREE.PlaneGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.Mesh;
} {
  const geometry = new THREE.PlaneGeometry(16, 10, 1, 1);
  const material = new THREE.ShaderMaterial({
    vertexShader: BACK_FIELD_VERT,
    fragmentShader: BACK_FIELD_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.4 },
      uDpr: { value: dpr },
      uLensCenter: { value: new THREE.Vector2(0, 0) },
      uLensRadius: { value: 0.72 },
      uLensStrength: { value: 0 },
      uWavePos: { value: Array.from({ length: MAX_SHOCKWAVES }, () => new THREE.Vector2()) },
      uWaveAge: { value: new Float32Array(MAX_SHOCKWAVES).fill(-1) },
      uHasWave: { value: 0 },
    },
  });
  const object = new THREE.Mesh(geometry, material);
  object.position.z = -0.35;
  object.renderOrder = 0;
  return { geometry, material, object };
}

function buildFieldPoints(dpr: number): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.Points;
} {
  const rng = createRng(0x4100f1);
  const positions = new Float32Array(MAX_FIELD_POINTS * 3);
  const field = new Float32Array(MAX_FIELD_POINTS * 4);

  for (let i = 0; i < MAX_FIELD_POINTS; i++) {
    // Concentrate particles along the billowing flanks while keeping sparse edge sparkle.
    const raw = rng() * 2 - 1;
    const sign = raw < 0 ? -1 : 1;
    const sideOff = sign * Math.pow(Math.abs(raw), 0.72) * 1.15;
    const yNorm = rng() * 2.3 - 1.15;
    const z = (rng() - 0.5) * 1.45 - 0.1;

    positions[i * 3] = 0;
    positions[i * 3 + 1] = yNorm;
    positions[i * 3 + 2] = z;

    field[i * 4] = sideOff;
    field[i * 4 + 1] = 0.65 + rng() * 1.75;
    field[i * 4 + 2] = 0.45 + rng() * 1.2;
    field[i * 4 + 3] = rng();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aField", new THREE.BufferAttribute(field, 4));
  geometry.setDrawRange(0, MAX_FIELD_POINTS);

  const material = new THREE.ShaderMaterial({
    vertexShader: FIELD_POINTS_VERT,
    fragmentShader: FIELD_POINTS_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.4 },
      uDpr: { value: dpr },
      uLensCenter: { value: new THREE.Vector2(0, 0) },
      uLensRadius: { value: 0.72 },
      uLensStrength: { value: 0 },
      uWavePos: { value: Array.from({ length: MAX_SHOCKWAVES }, () => new THREE.Vector2()) },
      uWaveAge: { value: new Float32Array(MAX_SHOCKWAVES).fill(-1) },
    },
  });

  const object = new THREE.Points(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 1;
  return { geometry, material, object };
}

function buildRibbons(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.Mesh;
  seeds: Float32Array;
} {
  const rng = createRng(0x88b100);
  const seeds = new Float32Array(MAX_RIBBONS);
  const vertsPerRibbon = (RIBBON_SEGMENTS + 1) * 2;
  const trisPerRibbon = RIBBON_SEGMENTS * 2;
  const positions = new Float32Array(MAX_RIBBONS * vertsPerRibbon * 3);
  const attrs = new Float32Array(MAX_RIBBONS * vertsPerRibbon * 4);
  const indices = new Uint32Array(MAX_RIBBONS * trisPerRibbon * 3);

  let idxPtr = 0;
  for (let r = 0; r < MAX_RIBBONS; r++) {
    const seed = rng();
    seeds[r] = seed;
    const base = r * vertsPerRibbon;
    for (let s = 0; s <= RIBBON_SEGMENTS; s++) {
      const t = s / RIBBON_SEGMENTS;
      const v0 = base + s * 2;
      const v1 = v0 + 1;

      attrs[v0 * 4] = t;
      attrs[v0 * 4 + 1] = -1;
      attrs[v0 * 4 + 2] = r;
      attrs[v0 * 4 + 3] = seed;

      attrs[v1 * 4] = t;
      attrs[v1 * 4 + 1] = 1;
      attrs[v1 * 4 + 2] = r;
      attrs[v1 * 4 + 3] = seed;

      if (s < RIBBON_SEGMENTS) {
        indices[idxPtr++] = v0;
        indices[idxPtr++] = v1;
        indices[idxPtr++] = v0 + 2;
        indices[idxPtr++] = v1;
        indices[idxPtr++] = v1 + 2;
        indices[idxPtr++] = v0 + 2;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aRibbon", new THREE.BufferAttribute(attrs, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  const material = new THREE.ShaderMaterial({
    vertexShader: RIBBON_VERT,
    fragmentShader: RIBBON_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uRibbonAmp: { value: new Float32Array(MAX_RIBBONS) },
      uRibbonFreq: { value: new Float32Array(MAX_RIBBONS).fill(1) },
      uRibbonBright: { value: new Float32Array(MAX_RIBBONS).fill(0.5) },
      uRibbonActive: { value: new Float32Array(MAX_RIBBONS) },
      uRibbonOffset: { value: new Float32Array(MAX_RIBBONS) },
      uRibbonWidth: { value: new Float32Array(MAX_RIBBONS).fill(0.26) },
      uLensCenter: { value: new THREE.Vector2(0, 0) },
      uLensRadius: { value: 0.72 },
      uLensStrength: { value: 0 },
      uWavePos: { value: Array.from({ length: MAX_SHOCKWAVES }, () => new THREE.Vector2()) },
      uWaveAge: { value: new Float32Array(MAX_SHOCKWAVES).fill(-1) },
    },
  });

  const object = new THREE.Mesh(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 2;
  return { geometry, material, object, seeds };
}

function buildWisps(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.LineSegments;
} {
  const rng = createRng(0x115900);
  const vertCount = MAX_WISP_LINES * 2;
  const positions = new Float32Array(vertCount * 3);
  const attrs = new Float32Array(vertCount * 4);

  for (let i = 0; i < MAX_WISP_LINES; i++) {
    const sBase = rng();
    const span = 0.08 + rng() * 0.24;
    const seed = rng();
    const speed = 0.35 + rng() * 1.1;
    const phase = rng();
    const sideOff = (rng() - 0.45) * 1.45;

    const i0 = i * 2;
    positions[i0 * 3] = sBase;
    positions[i0 * 3 + 1] = span;
    positions[i0 * 3 + 2] = seed;
    attrs[i0 * 4] = 0;
    attrs[i0 * 4 + 1] = speed;
    attrs[i0 * 4 + 2] = phase;
    attrs[i0 * 4 + 3] = sideOff;

    const i1 = i0 + 1;
    positions[i1 * 3] = sBase;
    positions[i1 * 3 + 1] = span;
    positions[i1 * 3 + 2] = seed;
    attrs[i1 * 4] = 1;
    attrs[i1 * 4 + 1] = speed;
    attrs[i1 * 4 + 2] = phase;
    attrs[i1 * 4 + 3] = sideOff;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aWisp", new THREE.BufferAttribute(attrs, 4));
  geometry.setDrawRange(0, vertCount);

  const material = new THREE.ShaderMaterial({
    vertexShader: WISP_VERT,
    fragmentShader: WISP_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.4 },
      uLensCenter: { value: new THREE.Vector2(0, 0) },
      uLensRadius: { value: 0.72 },
      uLensStrength: { value: 0 },
    },
  });

  const object = new THREE.LineSegments(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 3;
  return { geometry, material, object };
}

export const createMonoScene: HeroSceneFactory = (): HeroScene => {
  let ctxRef: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let backField: ReturnType<typeof buildBackgroundField> | null = null;
  let fieldPoints: ReturnType<typeof buildFieldPoints> | null = null;
  let ribbons: ReturnType<typeof buildRibbons> | null = null;
  let wisps: ReturnType<typeof buildWisps> | null = null;
  const microSprites: THREE.Sprite[] = [];
  const panelHandles: PanelHandle[] = [];
  let lastPanelUpdateAt = -1;
  const focusObj: HeroFocus = {
    target: new THREE.Vector3(0, 0, 0),
    radius: 5.85,
    minZoom: 0.45,
    maxZoom: 2.2,
  };

  let smoothEnergy = 0.35;
  let energyPunch = 0;
  let waveCursor = 0;
  let lastSessionHash = "";
  let currentSessions: HudSession[] = [];
  let activeRibbonCount = 0;

  // Shared wave buffers so background, points, and ribbons pulse synchronously.
  const wavePositions: THREE.Vector2[] = Array.from({ length: MAX_SHOCKWAVES }, () => new THREE.Vector2());
  const waveAges = new Float32Array(MAX_SHOCKWAVES).fill(-1);
  const lensCenter = new THREE.Vector2(0, 0);

  // Reusable anchor pool (no per-frame allocation).
  const anchorPool: HeroAnchor[] = Array.from({ length: MAX_ANCHORS }, (_, i) => ({
    id: `mono-anchor-${i}`,
    position: new THREE.Vector3(),
    label: "",
    sub: undefined,
    tone: "primary",
  }));
  const anchorYNorms = [0.56, 0.24, -0.08, -0.38, 0.74, -0.62];
  const anchorSlotIdx = new Int8Array(MAX_ANCHORS);
  let activeAnchorCount = 0;

  // Smoothed ribbon targets driven by live session telemetry.
  const targetAmp = new Float32Array(MAX_RIBBONS);
  const targetFreq = new Float32Array(MAX_RIBBONS);
  const targetBright = new Float32Array(MAX_RIBBONS);
  const targetActive = new Float32Array(MAX_RIBBONS);
  const targetOffset = new Float32Array(MAX_RIBBONS);
  const targetWidth = new Float32Array(MAX_RIBBONS);

  function applyQuality(q: QualityTier): void {
    const scale = TIER_SCALE[q] ?? 1;
    if (fieldPoints) {
      fieldPoints.geometry.setDrawRange(0, Math.max(4000, Math.round(MAX_FIELD_POINTS * scale)));
    }
    if (wisps) {
      wisps.geometry.setDrawRange(0, Math.max(500, Math.round(MAX_WISP_LINES * scale)) * 2);
    }
  }

  function triggerWave(x: number, y: number): void {
    const idx = waveCursor % MAX_SHOCKWAVES;
    waveCursor++;
    wavePositions[idx].set(x, y);
    waveAges[idx] = 0;
    energyPunch = Math.min(0.8, energyPunch + 0.35);
  }

  function syncSessions(signals: HudSignals, t: number): void {
    let hash = `${signals.counts.working}|${signals.counts.blocked}|${signals.counts.total}`;
    for (let i = 0; i < signals.sessions.length && i < 12; i++) {
      const s = signals.sessions[i];
      hash += `;${s.id}:${s.state}:${s.isActive ? 1 : 0}:${Math.round(s.bytesPerSec / 64)}:${s.lastAction ?? ""}`;
    }

    if (hash !== lastSessionHash) {
      lastSessionHash = hash;
      // Awake sessions (working/blocked/idle) get bright flowing bands, capped at 8.
      let picked = signals.sessions.filter((s) => s.state !== "sleeping" && s.state !== "exited");
      if (picked.length === 0) {
        // Quiet fallback: keep up to 3 faint dormant bands from real sessions so composition holds.
        picked = signals.sessions.filter((s) => s.state !== "exited").slice(0, 3);
      }
      currentSessions = picked
        .slice()
        .sort((a, b) => {
          const score = (s: HudSession) =>
            s.isActive ? 4 : s.state === "working" ? 3 : s.state === "blocked" ? 2 : s.state === "idle" ? 1 : 0;
          return score(b) - score(a) || b.bytesPerSec - a.bytesPerSec;
        })
        .slice(0, MAX_RIBBONS);

      activeRibbonCount = currentSessions.length;
      const bandSpread = activeRibbonCount <= 1 ? 0 : Math.min(1.18, activeRibbonCount * 0.185);
      const bandWidth = Math.max(0.18, Math.min(0.58, 1.52 / Math.max(activeRibbonCount, 1.6)));

      for (let i = 0; i < MAX_RIBBONS; i++) {
        if (i < activeRibbonCount) {
          const s = currentSessions[i];
          const throughputNorm = clamp01(Math.log10(s.bytesPerSec + 10) / 5.0);
          const normPos = activeRibbonCount === 1 ? 0 : (i / (activeRibbonCount - 1)) * 2 - 1;
          targetOffset[i] = normPos * bandSpread;
          targetWidth[i] = s.isActive ? bandWidth * 1.28 : bandWidth * (0.85 + throughputNorm * 0.35);
          targetAmp[i] = 0.024 + throughputNorm * 0.078 + (s.state === "working" ? 0.022 : 0);
          targetFreq[i] = 0.55 + throughputNorm * 1.15 + (s.state === "working" ? 0.32 : 0);
          targetBright[i] =
            s.state === "working"
              ? 1.08
              : s.state === "blocked"
                ? 0.92
                : s.state === "idle"
                  ? 0.62
                  : 0.34;
          // Encode blocked > 1.5 so shader adds subtle monochrome hatched cadence.
          targetActive[i] = s.state === "blocked" ? 1.85 : s.state === "sleeping" ? 0.45 : 0.95;
        } else {
          targetActive[i] = 0;
          targetBright[i] = 0;
          targetAmp[i] = 0;
        }
      }

      // Build anchor text from real session titles/states/lastAction.
      let count = 0;
      for (let i = 0; i < activeRibbonCount && count < MAX_ANCHORS; i++) {
        const s = currentSessions[i];
        const a = anchorPool[count];
        a.id = `mono-${s.id}`;
        a.label = `${truncateText(s.title || s.id, 18).toUpperCase()} · ${s.state.toUpperCase()}`;
        a.sub = s.isActive || s.state === "working"
          ? s.lastAction
            ? truncateText(s.lastAction, 34)
            : `${s.agent.toUpperCase()} · ${formatBytesPerSec(s.bytesPerSec)}`
          : s.bytesPerSec > 0
            ? formatBytesPerSec(s.bytesPerSec)
            : undefined;
        a.tone = s.state === "blocked" ? "warn" : s.isActive || s.state === "working" ? "accent" : "primary";
        anchorSlotIdx[count] = i;
        count++;
      }

      if (count === 0) {
        const a = anchorPool[count++];
        a.id = "mono-idle-field";
        a.label = "MONO FIELD · STANDBY";
        a.sub = `${signals.counts.total} SESSIONS`;
        a.tone = "primary";
        anchorSlotIdx[0] = -1;
      }
      activeAnchorCount = count;
    }

    // Track exact displaced ribbon centerline for every label anchor.
    const rAmp = ribbons ? (ribbons.material.uniforms.uRibbonAmp.value as Float32Array) : targetAmp;
    const rFreq = ribbons ? (ribbons.material.uniforms.uRibbonFreq.value as Float32Array) : targetFreq;
    const rOff = ribbons ? (ribbons.material.uniforms.uRibbonOffset.value as Float32Array) : targetOffset;
    for (let i = 0; i < activeAnchorCount; i++) {
      const yNorm = anchorYNorms[i] ?? 0;
      const cx = spineXJs(yNorm, t);
      const spanW = spineWidthJs(yNorm);
      const slot = anchorSlotIdx[i];
      if (slot >= 0) {
        const seed = ribbons ? ribbons.seeds[slot] : slot * 0.13;
        const wavePhase = yNorm * (2.6 + rFreq[slot] * 1.4) - t * (0.75 + rFreq[slot] * 0.55) + seed * 6.28318;
        const flutter = (Math.sin(wavePhase) * 0.65 + Math.cos(wavePhase * 1.73 + 0.8) * 0.35) * rAmp[slot];
        anchorPool[i].position.set(cx + rOff[slot] * spanW * 0.42 + flutter, yNorm * 2.85, 0.28 + slot * 0.05);
      } else {
        anchorPool[i].position.set(cx, yNorm * 2.85, 0.2);
      }
    }
  }

  return {
    id: "mono",
    title: "MONO FIELD",
    palette: PALETTE,

    init(ctx) {
      ctxRef = ctx;
      camera = ctx.camera;

      backField = buildBackgroundField(ctx.dpr);
      fieldPoints = buildFieldPoints(ctx.dpr);
      ribbons = buildRibbons();
      wisps = buildWisps();

      // Share exact wavePos/waveAge/lensCenter references across all shaders.
      backField.material.uniforms.uWavePos.value = wavePositions;
      backField.material.uniforms.uWaveAge.value = waveAges;
      backField.material.uniforms.uLensCenter.value = lensCenter;

      fieldPoints.material.uniforms.uWavePos.value = wavePositions;
      fieldPoints.material.uniforms.uWaveAge.value = waveAges;
      fieldPoints.material.uniforms.uLensCenter.value = lensCenter;

      ribbons.material.uniforms.uWavePos.value = wavePositions;
      ribbons.material.uniforms.uWaveAge.value = waveAges;
      ribbons.material.uniforms.uLensCenter.value = lensCenter;

      wisps.material.uniforms.uLensCenter.value = lensCenter;

      ctx.scene.add(backField.object);
      ctx.scene.add(fieldPoints.object);
      ctx.scene.add(ribbons.object);
      ctx.scene.add(wisps.object);

      // Calibrated monochrome ticks + flanking 3D data panels tucked cleanly inside viewport.
      const ticks: Array<[string, number, number, number]> = [
        ["BAYER · 4X4", -2.52, 1.32, 0.3],
        ["BANDS · AWAKE", -2.52, -0.35, 0.3],
        ["0.90 · PEAK", 2.48, 1.25, 0.3],
        ["0.30 · FLOOR", 2.48, -0.95, 0.3],
      ];
      for (let i = 0; i < ticks.length; i++) {
        const [txt, x, y, z] = ticks[i];
        const sp = ctx.text.make(txt, { size: 0.072, color: "#cfcfcf", background: "rgba(5,5,5,0.76)", hud: true, weight: 600 });
        sp.position.set(x, y, z);
        sp.renderOrder = 5;
        ctx.scene.add(sp);
        microSprites.push(sp);
      }

      if (ctx.panels) {
        const pLeft = ctx.panels.make({
          title: "FIELD DENSITY",
          rows: [["AWAKE", "—"], ["RATE", "—"], ["WORKING", "—"], ["BLOCKED", "—"]],
          meter: 0.5,
          spark: [0.3, 0.4, 0.6, 0.5],
          accent: "#f2f2f2",
          width: 1.02,
        });
        pLeft.object.position.set(-2.38, 0.48, 0.48);
        pLeft.object.rotation.y = 0.18;
        ctx.scene.add(pLeft.object);
        panelHandles.push(pLeft);

        const pRight = ctx.panels.make({
          title: "BAND TELEMETRY",
          rows: [["TOK/MIN", "—"], ["TURNS", "—"], ["CACHE", "—"], ["P50", "—"]],
          meter: 0.5,
          spark: [0.2, 0.5, 0.7, 0.4],
          accent: "#d0d0d0",
          width: 1.02,
        });
        pRight.object.position.set(2.38, -0.18, 0.48);
        pRight.object.rotation.y = -0.18;
        ctx.scene.add(pRight.object);
        panelHandles.push(pRight);
      }

      camera.fov = 42;
      camera.near = 0.1;
      camera.far = 30;
      camera.position.set(0, 0, 5.85);
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();

      applyQuality(ctx.quality);
    },

    update(t, dt, signals) {
      if (!camera || !backField || !fieldPoints || !ribbons || !wisps) return;

      const total = Math.max(signals.counts.total, 1);
      const workingRatio = clamp01(signals.counts.working / total);
      const throughputBoost = clamp01(Math.log10(signals.totals.bytesPerSec + 10) / 5.5);
      const targetEnergy = clamp01(0.26 + workingRatio * 0.54 + throughputBoost * 0.25 + energyPunch);

      const lerp = 1 - Math.exp(-dt * 2.6);
      smoothEnergy += (targetEnergy - smoothEnergy) * lerp;
      energyPunch *= Math.exp(-dt * 2.2);

      // Update local shockwaves.
      let hasWave = 0;
      for (let i = 0; i < MAX_SHOCKWAVES; i++) {
        if (waveAges[i] >= 0) {
          waveAges[i] += dt * 0.72;
          if (waveAges[i] >= 1) waveAges[i] = -1;
          else hasWave = 1;
        }
      }

      // Sync & smoothly ease ribbon parameters toward live session metrics.
      syncSessions(signals, t);
      const rAmp = ribbons.material.uniforms.uRibbonAmp.value as Float32Array;
      const rFreq = ribbons.material.uniforms.uRibbonFreq.value as Float32Array;
      const rBright = ribbons.material.uniforms.uRibbonBright.value as Float32Array;
      const rActive = ribbons.material.uniforms.uRibbonActive.value as Float32Array;
      const rOff = ribbons.material.uniforms.uRibbonOffset.value as Float32Array;
      const rWidth = ribbons.material.uniforms.uRibbonWidth.value as Float32Array;
      const rLerp = 1 - Math.exp(-dt * 3.2);
      for (let i = 0; i < MAX_RIBBONS; i++) {
        rAmp[i] += (targetAmp[i] - rAmp[i]) * rLerp;
        rFreq[i] += (targetFreq[i] - rFreq[i]) * rLerp;
        rBright[i] += (targetBright[i] - rBright[i]) * rLerp;
        rActive[i] += (targetActive[i] - rActive[i]) * rLerp;
        rOff[i] += (targetOffset[i] - rOff[i]) * rLerp;
        rWidth[i] += (targetWidth[i] - rWidth[i]) * rLerp;
      }

      // Subtle periodic inspection lens moment (~every 8.4s, inverting and magnifying a ribbon band).
      const phase = t % LENS_PERIOD;
      let lensStrength = 0;
      let lensRadius = 0.72;
      if (phase > 4.6 && phase < 7.8) {
        const u = (phase - 4.6) / 3.2;
        lensStrength = Math.sin(u * Math.PI);
        lensStrength = Math.min(1, lensStrength * 1.45);
        lensRadius = 0.62 + 0.16 * lensStrength;
        const focusY = Math.sin(t * 0.45) * 0.35;
        lensCenter.set(spineXJs(focusY, t) + Math.cos(t * 0.7) * 0.25, focusY * 2.1);
      }

      // Push shared uniforms & draw only active ribbon slots.
      ribbons.geometry.setDrawRange(0, activeRibbonCount * RIBBON_SEGMENTS * 6);
      backField.material.uniforms.uTime.value = t;
      backField.material.uniforms.uEnergy.value = smoothEnergy;
      backField.material.uniforms.uLensRadius.value = lensRadius;
      backField.material.uniforms.uLensStrength.value = lensStrength;
      backField.material.uniforms.uHasWave.value = hasWave;

      fieldPoints.material.uniforms.uTime.value = t;
      fieldPoints.material.uniforms.uEnergy.value = smoothEnergy;
      fieldPoints.material.uniforms.uLensRadius.value = lensRadius;
      fieldPoints.material.uniforms.uLensStrength.value = lensStrength;

      ribbons.material.uniforms.uTime.value = t;
      ribbons.material.uniforms.uLensRadius.value = lensRadius;
      ribbons.material.uniforms.uLensStrength.value = lensStrength;

      wisps.material.uniforms.uTime.value = t;
      wisps.material.uniforms.uEnergy.value = smoothEnergy;
      wisps.material.uniforms.uLensRadius.value = lensRadius;
      wisps.material.uniforms.uLensStrength.value = lensStrength;

      // Closer camera with snappier parallax drift and subtle push cadence.
      camera.position.set(
        Math.sin(t * 0.36) * 0.28,
        Math.cos(t * 0.28) * 0.14,
        5.85 + Math.sin(t * 0.48) * 0.22,
      );
      camera.lookAt(Math.sin(t * 0.26) * 0.10, 0, 0);

      if (panelHandles.length > 0 && (lastPanelUpdateAt < 0 || t - lastPanelUpdateAt >= 1.0)) {
        lastPanelUpdateAt = t;
        const activeS = signals.sessions.find((s) => s.isActive) ?? signals.sessions[0];
        const hist = activeS?.history ?? [];
        panelHandles[0].update({
          title: "FIELD DENSITY",
          rows: [
            ["AWAKE", `${activeRibbonCount} / ${signals.counts.total}`],
            ["RATE", formatBytesPerSec(signals.totals.bytesPerSec)],
            ["WORKING", `${signals.counts.working}`],
            ["BLOCKED", `${signals.counts.blocked}`],
          ],
          meter: clamp01(workingRatio),
          spark: hist.slice(-16),
          accent: "#f2f2f2",
          width: 1.02,
        });
        panelHandles[1]?.update({
          title: "BAND TELEMETRY",
          rows: [
            ["TOK/MIN", `${Math.round(signals.totals.tokensOutPerMin)}`],
            ["TURNS", `${signals.totals.turnsToday}`],
            ["CACHE", signals.totals.cacheHitPct != null ? `${Math.round(signals.totals.cacheHitPct * 100)}%` : "—"],
            ["P50", signals.totals.p50TurnMs != null ? `${Math.round(signals.totals.p50TurnMs)} MS` : "—"],
          ],
          meter: clamp01(signals.totals.cacheHitPct ?? throughputBoost),
          spark: hist.slice(-16),
          accent: "#d0d0d0",
          width: 1.02,
        });
      }
    },

    onEvent(event: HudEvent) {
      if (event.kind === "turn-complete") {
        let h = 0;
        for (let i = 0; i < event.sessionId.length; i++) {
          h = (h * 31 + event.sessionId.charCodeAt(i)) | 0;
        }
        const yNorm = (((h >>> 0) % 100) / 100) * 1.4 - 0.7;
        const xOff = ((((h >>> 8) % 100) / 100) - 0.5) * 0.9;
        triggerWave(spineXJs(yNorm, 0) + xOff, yNorm * 2.2);
      } else if (event.kind === "message" || event.kind === "blocked") {
        triggerWave(0, event.kind === "blocked" ? 0.45 : -0.35);
      } else if (event.kind === "turn-start" || event.kind === "spawn") {
        energyPunch = Math.min(0.8, energyPunch + 0.22);
      }
    },

    anchors(): HeroAnchor[] {
      return anchorPool.slice(0, activeAnchorCount);
    },

    setQuality(q: QualityTier) {
      applyQuality(q);
    },

    resize() {
      if (ctxRef) {
        if (backField) backField.material.uniforms.uDpr.value = ctxRef.dpr;
        if (fieldPoints) fieldPoints.material.uniforms.uDpr.value = ctxRef.dpr;
      }
    },

    focus(): HeroFocus {
      return focusObj;
    },

    dispose() {
      if (ctxRef) {
        for (let i = 0; i < microSprites.length; i++) ctxRef.text.dispose(microSprites[i]);
      }
      microSprites.length = 0;
      for (let i = 0; i < panelHandles.length; i++) panelHandles[i].dispose();
      panelHandles.length = 0;
      backField?.geometry.dispose();
      backField?.material.dispose();
      fieldPoints?.geometry.dispose();
      fieldPoints?.material.dispose();
      ribbons?.geometry.dispose();
      ribbons?.material.dispose();
      wisps?.geometry.dispose();
      wisps?.material.dispose();
      ctxRef = null;
      camera = null;
      backField = null;
      fieldPoints = null;
      ribbons = null;
      wisps = null;
    },
  };
};
