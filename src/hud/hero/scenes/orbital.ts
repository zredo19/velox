/**
 * ORBITAL CORE — densely woven magenta/violet particle torus with converging
 * signal hairlines, glowing inner ring, signal core telemetry reticle,
 * event shockwaves, and racing message comet ribbons.
 *
 * All particle motion runs on the GPU in vertex shaders; zero per-frame
 * allocations or CPU particle loops in update(). No DOM usage (Worker-safe).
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
  bg: "#0a0610",
  primary: "#ff4fd8",
  secondary: "#a43cff",
  accent: "#ffd1f4",
  ink: "#f4dcef",
};

const TIER_SCALE: readonly number[] = [0.10, 0.22, 0.34, 0.72];

// Tier 3 total = 112k woven torus streaks + 14k converging hairlines + 24k dust/motes = 150k.
const MAX_TORUS_STREAKS = 112_000;
const MAX_CORE_HAIRLINES = 14_000;
const MAX_DUST_POINTS = 24_000;
const MAX_SHOCKWAVES = 4;
const MAX_COMETS = 6;
const COMET_SEGMENTS = 44;
const MAX_ANCHORS = 5;

const TORUS_MAJOR_R = 2.68;
const TORUS_MINOR_RX = 1.24;
const TORUS_MINOR_RY = 0.56;
const INNER_RING_R = 1.12;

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

const SHARED_CURL_GLSL = /* glsl */ `
  vec3 torusPos(float u, float v, float rx, float ry, float seed, float time, float curlAmp) {
    float cu = cos(u);
    float su = sin(u);
    float cv = cos(v);
    float sv = sin(v);

    // Divergence-free-inspired layered trigonometric curl displacement (2 harmonics for speed).
    float p1 = u * 3.0 + v * 2.0 + time * 0.55 + seed * 6.28318;
    float p2 = u * 5.0 - v * 3.0 - time * 0.41 + seed * 11.17;

    float dR = (sin(p1) * 0.62 + cos(p2 * 1.13) * 0.38) * curlAmp;
    float dY = (cos(p1 * 0.91 + 1.2) * 0.58 + sin(p2 + 0.7) * 0.42) * curlAmp * 0.72;
    float dT = sin(p2 * 0.87 - 0.5) * curlAmp * 0.22;

    float rad = ${TORUS_MAJOR_R.toFixed(3)} + rx * cv + dR;
    // Slight oval throat breathing and double-lobe energy swell.
    rad += 0.045 * sin(u * 2.0 + time * 0.6) * (0.4 + 0.6 * abs(cv));
    float y = ry * sv + dY;

    float uu = u + dT;
    return vec3(cos(uu) * rad, y, sin(uu) * rad);
  }
`;

const TORUS_STREAK_VERT = /* glsl */ `
  attribute vec4 aMeta; // x: speed, y: streakLen, z: layer (0 body, 1 throat, 2 skirt), w: radialOffset

  uniform float uTime;
  uniform float uFlow;
  uniform float uEnergy;
  uniform float uBlockedRatio;
  uniform float uDesat;
  uniform float uAmberPulse;
  uniform float uWaveAngles[${MAX_SHOCKWAVES}];
  uniform float uWaveAges[${MAX_SHOCKWAVES}];
  uniform float uWavePower[${MAX_SHOCKWAVES}];
  uniform float uHasWave;

  varying float vEnd;
  varying float vLayer;
  varying float vSeed;
  varying float vWaveHit;
  varying float vThroatGlow;
  varying float vAmber;
  varying float vAlphaScale;

  ${SHARED_CURL_GLSL}

  void main() {
    float u0 = position.x;
    float v0 = position.y;
    float seed = position.z;

    float speed = aMeta.x;
    float streakLen = aMeta.y;
    float layer = aMeta.z;
    float radialOff = aMeta.w;

    // Position along the streak: tail = 0, head = 1.
    // Encode end cleanly in fract(abs(layer))? No — pack sign in speed so vertex attrs stay compact.
    float endFlag = speed < 0.0 ? 1.0 : 0.0;
    float absSpeed = abs(speed);

    // Slight helical wrap keeps the torus woven rather than purely concentric rings.
    float flowTime = uTime * uFlow;
    float uBase = u0 + flowTime * absSpeed;
    float vBase = v0 + flowTime * absSpeed * (0.28 + 0.14 * fract(seed * 17.3));

    float layerRx = ${TORUS_MINOR_RX.toFixed(3)};
    float layerRy = ${TORUS_MINOR_RY.toFixed(3)};
    float curlAmp = 0.095 + uEnergy * 0.045;

    if (layer > 0.5 && layer < 1.5) {
      // Inner luminous throat layer: tight, fast, blazing lip around the hole.
      layerRx = 0.94 + radialOff * 0.24;
      layerRy = 0.26 + radialOff * 0.20;
      curlAmp = 0.045 + uEnergy * 0.025;
      uBase += flowTime * 0.18;
    } else if (layer >= 1.5) {
      // Outer billowing silk skirt fading to violet.
      layerRx = ${TORUS_MINOR_RX.toFixed(3)} + 0.22 + radialOff * 0.62;
      layerRy = ${TORUS_MINOR_RY.toFixed(3)} + 0.12 + radialOff * 0.38;
      curlAmp = 0.15 + uEnergy * 0.07;
    } else {
      layerRx += radialOff * 0.32;
      layerRy += radialOff * 0.22;
    }

    // Offset head forward along local velocity tangent for a woven light-streak look.
    float dt = endFlag * streakLen * (0.68 + uEnergy * 0.85);
    float uNow = uBase + dt * absSpeed;
    float vNow = vBase + dt * absSpeed * (0.28 + 0.14 * fract(seed * 17.3));

    vec3 p = torusPos(uNow, vNow, layerRx, layerRy, seed, uTime, curlAmp);

    // Shockwave ring pulses sweeping around the torus azimuth on turn-complete (skipped when idle).
    float waveHit = 0.0;
    float wavePush = 0.0;
    if (uHasWave > 0.5) {
      float uMod = mod(uNow, 6.2831853);
      for (int i = 0; i < ${MAX_SHOCKWAVES}; i++) {
        float age = uWaveAges[i];
        if (age >= 0.0 && age < 1.0) {
          float front = mod(uWaveAngles[i] + age * 6.2831853 * 1.15, 6.2831853);
          float d = abs(uMod - front);
          d = min(d, 6.2831853 - d);
          float width = 0.28 + age * 0.55;
          float band = exp(- (d * d) / max(width * width * 0.35, 0.004));
          float env = (1.0 - age) * (1.0 - age * 0.35) * uWavePower[i];
          waveHit = max(waveHit, band * env);
          wavePush += band * env * 0.24;
        }
      }
      if (wavePush > 0.001) {
        vec3 horiz = normalize(vec3(p.x, 0.0, p.z) + vec3(1e-5, 0.0, 0.0));
        p += horiz * wavePush + vec3(0.0, p.y * wavePush * 0.45, 0.0);
      }
    }

    float rHoriz = length(p.xz);
    // Throat glow spikes near the inner lip and along the top far crest for dramatic framing.
    float innerBias = smoothstep(2.45, 1.32, rHoriz);
    float flarePinch = pow(max(abs(cos(uNow + 0.15)), 0.0), 6.0) * innerBias;

    float amberSeed = fract(seed * 91.73 + 0.17);
    float amberThreshold = min(0.34, uBlockedRatio * 0.52 + uAmberPulse * 0.18);
    float isAmber = smoothstep(amberThreshold, amberThreshold - 0.04, amberSeed) * step(0.001, amberThreshold);

    vEnd = endFlag;
    vLayer = layer;
    vSeed = seed;
    vWaveHit = waveHit;
    vThroatGlow = innerBias * 0.78 + flarePinch * 0.62;
    vAmber = isAmber;

    // Gentle twinkle along streaks + slight distance attenuation.
    float twinkle = 0.72 + 0.28 * sin(uTime * (2.2 + seed * 4.5) + seed * 43.1);
    vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
    vAlphaScale = twinkle * clamp(8.5 / max(-mvPos.z, 1.5), 0.35, 1.35);

    gl_Position = projectionMatrix * mvPos;
  }
`;

const TORUS_STREAK_FRAG = /* glsl */ `
  uniform float uEnergy;
  uniform float uDesat;
  uniform float uDensityComp;

  varying float vEnd;
  varying float vLayer;
  varying float vSeed;
  varying float vWaveHit;
  varying float vThroatGlow;
  varying float vAmber;
  varying float vAlphaScale;

  void main() {
    vec3 magenta = vec3(1.00, 0.14, 0.72);
    vec3 violet  = vec3(0.42, 0.08, 0.95);
    vec3 hotPink = vec3(1.00, 0.58, 0.90);
    vec3 amber   = vec3(1.00, 0.56, 0.12);

    float mixViolet = smoothstep(0.0, 1.0, fract(vSeed * 5.71));
    vec3 col = mix(violet, magenta, mixViolet * 0.7 + (1.0 - step(1.5, vLayer)) * 0.25);

    // Inner throat shifts hot magenta-white.
    col = mix(col, hotPink, clamp(vThroatGlow * 0.65 + vEnd * 0.22, 0.0, 0.92));

    // Outer skirt cools into rich violet.
    if (vLayer >= 1.5) {
      col = mix(col, violet * 0.92, 0.55);
    }

    // Blocked sessions inject crisp amber warning streaks.
    col = mix(col, mix(amber, vec3(1.0, 0.84, 0.48), vEnd * 0.5), vAmber);

    // Shockwave crests flash incandescent rose-white.
    col = mix(col, vec3(1.18, 0.92, 1.12), clamp(vWaveHit * 0.95, 0.0, 1.0));

    // Idle desaturation cools the torus when nothing is working or blocked.
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 muted = mix(vec3(lum), col, 0.36) * vec3(0.86, 0.78, 0.96);
    col = mix(col, muted, clamp(uDesat * 0.62, 0.0, 0.62));

    // Tail -> head ramp keeps lines feeling like flowing motion streaks.
    float grad = 0.08 + 0.92 * pow(vEnd, 1.55);
    float baseAlpha = vLayer > 0.5 && vLayer < 1.5 ? 0.024 : (vLayer >= 1.5 ? 0.011 : 0.019);
    float brightness = 0.66 + uEnergy * 0.38 + vThroatGlow * 0.34 + vWaveHit * 0.72;
    float alpha = clamp(baseAlpha * grad * vAlphaScale * uDensityComp * (0.76 + uEnergy * 0.30 + vWaveHit * 0.75), 0.0, 0.62);

    gl_FragColor = vec4(col * brightness, alpha);
  }
`;

const HAIRLINE_VERT = /* glsl */ `
  attribute vec4 aInfo; // x: endFlag (0 outer -> 1 inner), y: speed, z: phase, w: curveBias

  uniform float uTime;
  uniform float uFlow;
  uniform float uEnergy;
  uniform float uBlockedRatio;
  uniform float uAmberPulse;

  varying float vProgress;
  varying float vPulse;
  varying float vFlare;
  varying float vAmber;

  void main() {
    float angle0 = position.x;
    float rNorm = position.y; // 0 = near core, 1 = inner torus wall
    float seed = position.z;

    float endFlag = aInfo.x;
    float speed = aInfo.y;
    float phase = aInfo.z;
    float curveBias = aInfo.w;

    // Logarithmic vortex spiral curving inward into the glowing ring & signal core.
    float pulseT = fract(phase + uTime * speed * uFlow * 0.42);
    float segSpan = 0.24 + uEnergy * 0.16;
    float p = clamp(pulseT - (1.0 - endFlag) * segSpan, 0.0, 1.0);
    // p goes from 0 (outer torus wall) to 1 (center signal core).
    float r = mix(2.38, 0.06, pow(p, 0.88));
    // Strong left/right pinch flare clusters near cos(angle)^4.
    float flareWeight = pow(max(abs(cos(angle0 + 0.08)), 0.0), 3.0);
    float twist = (1.0 - p) * (0.48 + curveBias * 0.72) + uTime * 0.06 * (seed > 0.5 ? 1.0 : -1.0);
    float theta = angle0 + twist + sin(p * 6.28318 + seed * 9.0) * 0.08;

    // Slight funnel dip toward center core.
    float y = (rNorm - 0.5) * 0.26 * (1.0 - p * 0.75) + sin(theta * 2.0 + uTime * 0.9) * 0.04 * (1.0 - p);

    vec3 pos = vec3(cos(theta) * r, y, sin(theta) * r);
    // Subtle pinch height brightening near the throat ring.
    float ringBand = exp(-pow((r - ${INNER_RING_R.toFixed(2)}) * 2.9, 2.0));

    float amberSeed = fract(seed * 73.13);
    float amberThresh = min(0.28, uBlockedRatio * 0.42 + uAmberPulse * 0.22);

    vProgress = endFlag;
    vPulse = 0.45 + 0.55 * sin((p * 3.14159)) + ringBand * 0.9;
    vFlare = flareWeight * (0.55 + ringBand * 1.15);
    vAmber = smoothstep(amberThresh, amberThresh - 0.05, amberSeed) * step(0.001, amberThresh);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const HAIRLINE_FRAG = /* glsl */ `
  uniform float uEnergy;
  uniform float uDesat;

  varying float vProgress;
  varying float vPulse;
  varying float vFlare;
  varying float vAmber;

  void main() {
    vec3 magenta = vec3(1.00, 0.34, 0.86);
    vec3 whitePink = vec3(1.08, 0.86, 1.00);
    vec3 amber = vec3(1.00, 0.65, 0.18);

    vec3 col = mix(magenta, whitePink, clamp(vProgress * 0.65 + vFlare * 0.45, 0.0, 1.0));
    col = mix(col, amber, vAmber);

    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, mix(vec3(lum), col, 0.4), uDesat * 0.55);

    float fade = smoothstep(0.0, 0.22, vProgress) * (0.35 + 0.65 * vProgress);
    float alpha = clamp((0.007 + vFlare * 0.015) * fade * vPulse * (0.65 + uEnergy * 0.32), 0.0, 0.26);
    gl_FragColor = vec4(col * 0.84, alpha);
  }
`;

const DUST_VERT = /* glsl */ `
  attribute vec4 aDust; // x: size, y: plane (0 far, 1 mid torus, 2 near), z: speed, w: seed

  uniform float uTime;
  uniform float uFlow;
  uniform float uEnergy;
  uniform float uBlockedRatio;
  uniform float uDpr;

  varying float vAlpha;
  varying float vHue;
  varying float vPlane;
  varying float vAmber;

  void main() {
    float size = aDust.x;
    float plane = aDust.y;
    float speed = aDust.z;
    float seed = aDust.w;

    vec3 p = position;

    if (plane > 0.5 && plane < 1.5) {
      // Mid torus sparkle motes drifting around the torus body.
      float u = p.x + uTime * speed * uFlow;
      float v = p.y + uTime * speed * uFlow * 0.3;
      float radOff = p.z;
      float rad = ${TORUS_MAJOR_R.toFixed(3)} + (${TORUS_MINOR_RX.toFixed(3)} + radOff * 0.9) * cos(v);
      float y = (${TORUS_MINOR_RY.toFixed(3)} + radOff * 0.45) * sin(v) + sin(u * 3.0 + uTime * 0.7 + seed * 6.28) * 0.16;
      p = vec3(cos(u) * rad, y, sin(u) * rad);
    } else {
      // Far star dust and near foreground parallax motes drift gently.
      float ang = uTime * speed * 0.05;
      float ca = cos(ang);
      float sa = sin(ang);
      p = vec3(p.x * ca - p.z * sa, p.y + sin(uTime * 0.35 + seed * 12.0) * 0.12, p.x * sa + p.z * ca);
    }

    vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
    float dist = max(-mvPos.z, 0.8);

    float twinkle = 0.55 + 0.45 * sin(uTime * (1.8 + seed * 5.0) + seed * 37.0);
    vAlpha = twinkle * (plane < 0.5 ? 0.13 : (plane > 1.5 ? 0.07 : 0.20)) * (0.72 + uEnergy * 0.32);
    vHue = fract(seed * 7.13);
    vPlane = plane;
    vAmber = step(fract(seed * 31.7), uBlockedRatio * 0.38) * step(0.001, uBlockedRatio);

    float pt = size * uDpr * (plane < 0.5 ? 11.0 : 14.0) / dist;
    gl_PointSize = clamp(pt, 1.0, plane > 1.5 ? 6.5 : 3.2);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const DUST_FRAG = /* glsl */ `
  uniform float uDesat;

  varying float vAlpha;
  varying float vHue;
  varying float vPlane;
  varying float vAmber;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;

    float core = exp(-d * d * (vPlane > 1.5 ? 11.0 : 24.0));
    vec3 col = mix(vec3(0.62, 0.28, 1.0), vec3(1.0, 0.52, 0.88), vHue);
    if (vPlane > 0.5 && vPlane < 1.5 && vHue > 0.72) {
      col = mix(col, vec3(1.0, 0.88, 0.98), 0.7);
    }
    col = mix(col, vec3(1.0, 0.64, 0.2), vAmber);

    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, mix(vec3(lum), col, 0.42), uDesat * 0.55);

    float a = core * vAlpha;
    gl_FragColor = vec4(col * 0.85, a);
  }
`;

const INNER_RING_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const INNER_RING_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uEnergy;
  uniform float uAmberPulse;
  uniform float uBlockedRatio;
  uniform float uDesat;
  uniform float uCorePulse;

  varying vec2 vUv;

  void main() {
    // Centered radial coordinate across annulus plane (-1..1).
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 0.88) discard;
    float ang = atan(p.y, p.x);

    // Main blazing throat ring at rNorm = 0.62 (corresponds to INNER_RING_R).
    float ringR = 0.62 + 0.008 * sin(ang * 4.0 + uTime * 1.6) + 0.005 * cos(ang * 9.0 - uTime * 2.3);
    float dRing = abs(r - ringR);
    float crispRim = exp(-dRing * dRing * 6800.0);
    float haloRim = exp(-dRing * dRing * 220.0);

    // Braided harmonic ripple along the ring circumference.
    float braid = 0.72 + 0.28 * sin(ang * 6.0 - uTime * 2.4) * cos(ang * 3.0 + uTime * 1.1);
    float sideFlare = pow(max(abs(cos(ang)), 0.0), 4.0);

    // Precision concentric hairline reticle rings inside the dark signal core.
    float tick1 = exp(-pow((r - 0.16) * 320.0, 2.0)) * 0.18;
    float tick2 = exp(-pow((r - 0.32) * 320.0, 2.0)) * 0.14 * step(0.35, fract(ang * 12.0 / 6.28318));
    float tick3 = exp(-pow((r - 0.46) * 320.0, 2.0)) * 0.12 * step(0.22, fract(ang * 24.0 / 6.28318 - uTime * 0.05));
    float crossHair = (exp(-pow(p.x * 460.0, 2.0)) + exp(-pow(p.y * 460.0, 2.0))) * step(0.08, r) * step(r, 0.56) * 0.08;

    // Subtle deep core pinpoint + event ripple ring (keep hole dark and dramatic!).
    float coreGlow = exp(-r * r * 65.0) * (0.14 + uCorePulse * 0.36);
    float rippleR = (1.0 - clamp(uCorePulse, 0.0, 1.0)) * 0.58 + 0.08;
    float ripple = exp(-pow((r - rippleR) * 55.0, 2.0)) * uCorePulse * 0.55;

    float intensity =
      (crispRim * (0.98 + sideFlare * 0.55) + haloRim * 0.16) * braid +
      tick1 + tick2 + tick3 + crossHair +
      coreGlow + ripple;

    intensity *= 0.72 + uEnergy * 0.34;

    vec3 magenta = vec3(1.00, 0.16, 0.74);
    vec3 whitePink = vec3(1.08, 0.80, 1.00);
    vec3 violet = vec3(0.46, 0.10, 0.92);
    vec3 amber = vec3(1.00, 0.58, 0.14);

    vec3 col = mix(violet, magenta, smoothstep(0.15, 0.62, r));
    col = mix(col, whitePink, clamp(crispRim * 0.88 + sideFlare * haloRim * 0.55 + ripple * 0.55, 0.0, 1.0));
    col = mix(col, amber, clamp(uAmberPulse * 0.55 + uBlockedRatio * 0.28 * sideFlare, 0.0, 0.7));

    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, mix(vec3(lum), col, 0.45), uDesat * 0.5);

    float alpha = clamp(intensity * 0.68, 0.0, 0.92) * smoothstep(0.86, 0.72, r);
    gl_FragColor = vec4(col, alpha);
  }
`;

const COMET_VERT = /* glsl */ `
  attribute vec4 aComet; // x: s (0 tail -> 1 head), y: across (-1..1), z: slotIndex (0..5), w: seed

  uniform float uTime;
  uniform float uCometHead[${MAX_COMETS}];
  uniform float uCometAge[${MAX_COMETS}];
  uniform float uCometV[${MAX_COMETS}];

  varying float vS;
  varying float vAcross;
  varying float vAlive;
  varying float vSlot;

  void main() {
    float s = aComet.x;
    float across = aComet.y;
    float slot = aComet.z;
    float seed = aComet.w;

    int idx = int(slot + 0.5);
    float headU = 0.0;
    float age = -1.0;
    float vBase = 0.0;
    for (int i = 0; i < ${MAX_COMETS}; i++) {
      if (i == idx) {
        headU = uCometHead[i];
        age = uCometAge[i];
        vBase = uCometV[i];
      }
    }

    if (age < 0.0 || age >= 1.0) {
      vAlive = 0.0;
      vS = s;
      vAcross = across;
      vSlot = slot;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float trailLen = 1.45;
    float u = headU - (1.0 - s) * trailLen;
    float v = vBase + sin(u * 1.5 + seed * 6.28318) * 0.45;

    float rx = ${TORUS_MINOR_RX.toFixed(3)} + 0.14;
    float ry = ${TORUS_MINOR_RY.toFixed(3)} + 0.08;
    float rad = ${TORUS_MAJOR_R.toFixed(3)} + rx * cos(v);
    vec3 center = vec3(cos(u) * rad, ry * sin(v), sin(u) * rad);

    // Build ribbon width perpendicular to tangent in world space.
    vec3 tangent = normalize(vec3(-sin(u) * rad, ry * cos(v) * 0.45, cos(u) * rad));
    vec3 side = normalize(cross(tangent, vec3(0.0, 1.0, 0.0)) + vec3(0.0, 0.01, 0.0));
    float width = mix(0.008, 0.075, pow(s, 1.7)) * (1.0 - age * 0.45);
    vec3 pos = center + side * across * width;

    vS = s;
    vAcross = across;
    vAlive = sin(age * 3.14159265);
    vSlot = slot;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const COMET_FRAG = /* glsl */ `
  uniform float uCometWarn[${MAX_COMETS}];

  varying float vS;
  varying float vAcross;
  varying float vAlive;
  varying float vSlot;

  void main() {
    if (vAlive <= 0.001) discard;

    int idx = int(vSlot + 0.5);
    float warn = 0.0;
    for (int i = 0; i < ${MAX_COMETS}; i++) {
      if (i == idx) warn = uCometWarn[i];
    }

    float edge = exp(-vAcross * vAcross * 7.0);
    float tail = pow(vS, 2.1);
    float head = exp(-pow((1.0 - vS) * 14.0, 2.0));

    vec3 col = mix(vec3(1.0, 0.42, 0.88), vec3(1.35, 1.05, 1.25), clamp(vS * 0.7 + head, 0.0, 1.0));
    col = mix(col, vec3(1.35, 0.82, 0.25), warn);

    float alpha = clamp((tail * 0.72 + head * 1.05) * edge * vAlive, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

function buildTorusStreaks(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.LineSegments;
} {
  const rng = createRng(0x0b17a1);
  const vertCount = MAX_TORUS_STREAKS * 2;
  const positions = new Float32Array(vertCount * 3);
  const meta = new Float32Array(vertCount * 4);

  for (let i = 0; i < MAX_TORUS_STREAKS; i++) {
    const r = rng();
    const layer = r < 0.52 ? 0 : r < 0.80 ? 1 : 2;
    const u = rng() * Math.PI * 2;
    const v = rng() * Math.PI * 2;
    const seed = rng();
    const baseSpeed =
      layer === 1
        ? 0.24 + rng() * 0.30
        : layer === 2
          ? 0.09 + rng() * 0.14
          : 0.14 + rng() * 0.22;
    const streakLen =
      layer === 1
        ? 0.42 + rng() * 0.65
        : layer === 2
          ? 0.28 + rng() * 0.48
          : 0.34 + rng() * 0.56;
    const radialOff = (rng() - 0.5) * 2.0;

    // Tail vertex (positive speed encodes tail=0).
    const i0 = i * 2;
    positions[i0 * 3] = u;
    positions[i0 * 3 + 1] = v;
    positions[i0 * 3 + 2] = seed;
    meta[i0 * 4] = baseSpeed;
    meta[i0 * 4 + 1] = streakLen;
    meta[i0 * 4 + 2] = layer;
    meta[i0 * 4 + 3] = radialOff;

    // Head vertex (negative speed encodes head=1).
    const i1 = i0 + 1;
    positions[i1 * 3] = u;
    positions[i1 * 3 + 1] = v;
    positions[i1 * 3 + 2] = seed;
    meta[i1 * 4] = -baseSpeed;
    meta[i1 * 4 + 1] = streakLen;
    meta[i1 * 4 + 2] = layer;
    meta[i1 * 4 + 3] = radialOff;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aMeta", new THREE.BufferAttribute(meta, 4));
  geometry.setDrawRange(0, vertCount);

  const waveAngles = new Float32Array(MAX_SHOCKWAVES);
  const waveAges = new Float32Array(MAX_SHOCKWAVES).fill(-1);
  const wavePower = new Float32Array(MAX_SHOCKWAVES);

  const material = new THREE.ShaderMaterial({
    vertexShader: TORUS_STREAK_VERT,
    fragmentShader: TORUS_STREAK_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uFlow: { value: 1 },
      uEnergy: { value: 0.45 },
      uBlockedRatio: { value: 0 },
      uDesat: { value: 0 },
      uAmberPulse: { value: 0 },
      uWaveAngles: { value: waveAngles },
      uWaveAges: { value: waveAges },
      uWavePower: { value: wavePower },
      uHasWave: { value: 0 },
      uDensityComp: { value: 1 },
    },
  });

  const object = new THREE.LineSegments(geometry, material);
  object.frustumCulled = false;
  return { geometry, material, object };
}

function buildCoreHairlines(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.LineSegments;
} {
  const rng = createRng(0x51a0c0);
  const vertCount = MAX_CORE_HAIRLINES * 2;
  const positions = new Float32Array(vertCount * 3);
  const info = new Float32Array(vertCount * 4);

  for (let i = 0; i < MAX_CORE_HAIRLINES; i++) {
    // Bias 40% of angles toward horizontal left/right pinch flares matching orbital.jpg.
    let angle: number;
    if (rng() < 0.4) {
      const side = rng() < 0.5 ? 0 : Math.PI;
      angle = side + (rng() - 0.5) * 0.92;
    } else {
      angle = rng() * Math.PI * 2;
    }
    const rNorm = rng();
    const seed = rng();
    const speed = 0.35 + rng() * 0.85;
    const phase = rng();
    const curveBias = (rng() - 0.5) * 1.4;

    const i0 = i * 2;
    positions[i0 * 3] = angle;
    positions[i0 * 3 + 1] = rNorm;
    positions[i0 * 3 + 2] = seed;
    info[i0 * 4] = 0;
    info[i0 * 4 + 1] = speed;
    info[i0 * 4 + 2] = phase;
    info[i0 * 4 + 3] = curveBias;

    const i1 = i0 + 1;
    positions[i1 * 3] = angle;
    positions[i1 * 3 + 1] = rNorm;
    positions[i1 * 3 + 2] = seed;
    info[i1 * 4] = 1;
    info[i1 * 4 + 1] = speed;
    info[i1 * 4 + 2] = phase;
    info[i1 * 4 + 3] = curveBias;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aInfo", new THREE.BufferAttribute(info, 4));
  geometry.setDrawRange(0, vertCount);

  const material = new THREE.ShaderMaterial({
    vertexShader: HAIRLINE_VERT,
    fragmentShader: HAIRLINE_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uFlow: { value: 1 },
      uEnergy: { value: 0.45 },
      uBlockedRatio: { value: 0 },
      uAmberPulse: { value: 0 },
      uDesat: { value: 0 },
    },
  });

  const object = new THREE.LineSegments(geometry, material);
  object.frustumCulled = false;
  return { geometry, material, object };
}

function buildDustPoints(dpr: number): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.Points;
} {
  const rng = createRng(0xda570e);
  const positions = new Float32Array(MAX_DUST_POINTS * 3);
  const dust = new Float32Array(MAX_DUST_POINTS * 4);

  for (let i = 0; i < MAX_DUST_POINTS; i++) {
    const pick = rng();
    const plane = pick < 0.30 ? 0 : pick < 0.88 ? 1 : 2;
    const seed = rng();

    if (plane === 1) {
      // Mid plane stores torus coords (u, v, radOff).
      positions[i * 3] = rng() * Math.PI * 2;
      positions[i * 3 + 1] = rng() * Math.PI * 2;
      positions[i * 3 + 2] = (rng() - 0.5) * 1.45;
      dust[i * 4] = 0.55 + rng() * 1.15;
      dust[i * 4 + 2] = 0.10 + rng() * 0.24;
    } else if (plane === 0) {
      // Far parallax dust dome.
      const u = rng() * Math.PI * 2;
      const cosPhi = 2 * rng() - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      const r = 7.5 + rng() * 8.5;
      positions[i * 3] = r * sinPhi * Math.cos(u);
      positions[i * 3 + 1] = r * cosPhi * 0.72;
      positions[i * 3 + 2] = r * sinPhi * Math.sin(u);
      dust[i * 4] = 0.65 + rng() * 1.1;
      dust[i * 4 + 2] = 0.08 + rng() * 0.22;
    } else {
      // Near soft foreground motes for parallax richness.
      const u = rng() * Math.PI * 2;
      const r = 3.8 + rng() * 3.0;
      positions[i * 3] = Math.cos(u) * r;
      positions[i * 3 + 1] = (rng() - 0.5) * 3.4;
      positions[i * 3 + 2] = Math.sin(u) * r;
      dust[i * 4] = 1.2 + rng() * 1.9;
      dust[i * 4 + 2] = 0.16 + rng() * 0.28;
    }

    dust[i * 4 + 1] = plane;
    dust[i * 4 + 3] = seed;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aDust", new THREE.BufferAttribute(dust, 4));
  geometry.setDrawRange(0, MAX_DUST_POINTS);

  const material = new THREE.ShaderMaterial({
    vertexShader: DUST_VERT,
    fragmentShader: DUST_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uFlow: { value: 1 },
      uEnergy: { value: 0.45 },
      uBlockedRatio: { value: 0 },
      uDesat: { value: 0 },
      uDpr: { value: dpr },
    },
  });

  const object = new THREE.Points(geometry, material);
  object.frustumCulled = false;
  return { geometry, material, object };
}

function buildCometRibbons(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.Mesh;
} {
  const rng = createRng(0xc0ae70);
  const vertsPerRibbon = (COMET_SEGMENTS + 1) * 2;
  const trisPerRibbon = COMET_SEGMENTS * 2;
  const totalVerts = MAX_COMETS * vertsPerRibbon;
  const totalIdx = MAX_COMETS * trisPerRibbon * 3;

  const positions = new Float32Array(totalVerts * 3); // placeholder for bounds
  const attrs = new Float32Array(totalVerts * 4);
  const indices = new Uint32Array(totalIdx);

  let idxPtr = 0;
  for (let c = 0; c < MAX_COMETS; c++) {
    const seed = rng();
    const baseVert = c * vertsPerRibbon;
    for (let s = 0; s <= COMET_SEGMENTS; s++) {
      const t = s / COMET_SEGMENTS;
      const v0 = baseVert + s * 2;
      const v1 = v0 + 1;
      attrs[v0 * 4] = t;
      attrs[v0 * 4 + 1] = -1;
      attrs[v0 * 4 + 2] = c;
      attrs[v0 * 4 + 3] = seed;

      attrs[v1 * 4] = t;
      attrs[v1 * 4 + 1] = 1;
      attrs[v1 * 4 + 2] = c;
      attrs[v1 * 4 + 3] = seed;

      if (s < COMET_SEGMENTS) {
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
  geometry.setAttribute("aComet", new THREE.BufferAttribute(attrs, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));

  const material = new THREE.ShaderMaterial({
    vertexShader: COMET_VERT,
    fragmentShader: COMET_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uCometHead: { value: new Float32Array(MAX_COMETS) },
      uCometAge: { value: new Float32Array(MAX_COMETS).fill(-1) },
      uCometV: { value: new Float32Array(MAX_COMETS) },
      uCometWarn: { value: new Float32Array(MAX_COMETS) },
    },
  });

  const object = new THREE.Mesh(geometry, material);
  object.frustumCulled = false;
  return { geometry, material, object };
}

function buildInnerRing(): {
  geometry: THREE.PlaneGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.Mesh;
  tiltRingGeo: THREE.TorusGeometry;
  tiltRingMat: THREE.MeshBasicMaterial;
  tiltRing: THREE.Mesh;
} {
  const planeSize = INNER_RING_R * 2 / 0.62;
  const geometry = new THREE.PlaneGeometry(planeSize, planeSize, 1, 1);
  const material = new THREE.ShaderMaterial({
    vertexShader: INNER_RING_VERT,
    fragmentShader: INNER_RING_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.45 },
      uAmberPulse: { value: 0 },
      uBlockedRatio: { value: 0 },
      uDesat: { value: 0 },
      uCorePulse: { value: 0 },
    },
  });

  const object = new THREE.Mesh(geometry, material);
  object.rotation.x = -Math.PI / 2;

  const tiltRingGeo = new THREE.TorusGeometry(INNER_RING_R * 1.12, 0.011, 8, 128);
  const tiltRingMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color("#ffd1f4"),
    transparent: true,
    opacity: 0.36,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const tiltRing = new THREE.Mesh(tiltRingGeo, tiltRingMat);
  tiltRing.rotation.x = Math.PI / 2 + 0.14;
  tiltRing.rotation.y = -0.18;

  return { geometry, material, object, tiltRingGeo, tiltRingMat, tiltRing };
}

export const createOrbitalScene: HeroSceneFactory = (): HeroScene => {
  let ctxRef: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let root: THREE.Group | null = null;
  let streaks: ReturnType<typeof buildTorusStreaks> | null = null;
  let hairlines: ReturnType<typeof buildCoreHairlines> | null = null;
  let dust: ReturnType<typeof buildDustPoints> | null = null;
  let comets: ReturnType<typeof buildCometRibbons> | null = null;
  let innerRing: ReturnType<typeof buildInnerRing> | null = null;
  let coreLabel: THREE.Sprite | null = null;
  const microSprites: THREE.Sprite[] = [];
  const panelHandles: PanelHandle[] = [];
  let lastPanelUpdateAt = -1;
  const focusObj: HeroFocus = {
    target: new THREE.Vector3(0, -0.05, 0),
    radius: 7.45,
    minZoom: 0.42,
    maxZoom: 2.2,
  };

  let quality: QualityTier = 3;
  let currentAspect = 16 / 9;

  // Smoothed signal state (updated without allocation).
  let smoothEnergy = 0.4;
  let smoothFlow = 1.0;
  let smoothBlocked = 0;
  let smoothDesat = 0;
  let amberPulse = 0;
  let corePulse = 0;
  let energyPunch = 0;
  let waveCursor = 0;
  let cometCursor = 0;
  let lastAutoCometAt = 0;

  // Reusable anchor pool (no allocations inside update/anchors).
  const anchorAngles = [0.42, 1.92, 3.25, 4.55, 5.58];
  const anchorRadii = [2.62, 2.75, 2.48, 2.86, 2.55];
  const anchorHeights = [0.58, 0.42, 0.52, -0.34, 0.24];
  const anchorPool: HeroAnchor[] = Array.from({ length: MAX_ANCHORS }, (_, i) => ({
    id: `orbital-anchor-${i}`,
    position: new THREE.Vector3(),
    label: "",
    sub: undefined,
    tone: "primary",
  }));
  let activeAnchorCount = 0;
  let lastSessionHash = "";
  let cachedSelected: HudSession[] = [];

  function applyQuality(q: QualityTier): void {
    quality = q;
    const scale = TIER_SCALE[q] ?? 1;
    const densityComp = Math.min(1.58, Math.max(1.0, Math.pow(scale, -0.38)));
    if (streaks) {
      const count = Math.max(1000, Math.round(MAX_TORUS_STREAKS * scale));
      streaks.geometry.setDrawRange(0, count * 2);
      streaks.material.uniforms.uDensityComp.value = densityComp;
    }
    if (hairlines) {
      const count = Math.max(400, Math.round(MAX_CORE_HAIRLINES * scale));
      hairlines.geometry.setDrawRange(0, count * 2);
    }
    if (dust) {
      const count = Math.max(400, Math.round(MAX_DUST_POINTS * 0.42 * scale));
      dust.geometry.setDrawRange(0, count);
    }
  }

  function triggerShockwave(angle: number, power: number): void {
    if (!streaks) return;
    const idx = waveCursor % MAX_SHOCKWAVES;
    waveCursor++;
    (streaks.material.uniforms.uWaveAngles.value as Float32Array)[idx] = angle;
    (streaks.material.uniforms.uWaveAges.value as Float32Array)[idx] = 0;
    (streaks.material.uniforms.uWavePower.value as Float32Array)[idx] = power;
    corePulse = Math.min(1.0, corePulse + 0.85 * power);
    energyPunch = Math.min(1.2, energyPunch + 0.48 * power);
  }

  function triggerComet(warn: number, startOffset?: number): void {
    if (!comets) return;
    const idx = cometCursor % MAX_COMETS;
    cometCursor++;
    const heads = comets.material.uniforms.uCometHead.value as Float32Array;
    const ages = comets.material.uniforms.uCometAge.value as Float32Array;
    const vs = comets.material.uniforms.uCometV.value as Float32Array;
    const warns = comets.material.uniforms.uCometWarn.value as Float32Array;
    heads[idx] = startOffset ?? ((idx * 1.17 + Math.sin(idx * 2.3)) % (Math.PI * 2));
    ages[idx] = 0;
    vs[idx] = ((idx * 1.7) % (Math.PI * 2)) - Math.PI;
    warns[idx] = warn;
    energyPunch = Math.min(1.2, energyPunch + 0.25);
  }

  function sessionPriority(s: HudSession): number {
    if (s.state === "blocked") return 4;
    if (s.isActive) return 3;
    if (s.state === "working") return 2;
    if (s.state === "idle") return 1;
    return 0;
  }

  function refreshAnchorData(signals: HudSignals, t: number): void {
    // Only re-sort/rebuild text when session labels or counts change meaningfully.
    let hash = `${signals.counts.working}|${signals.counts.blocked}|${signals.counts.total}|${Math.round(signals.totals.bytesPerSec / 128)}`;
    for (let i = 0; i < signals.sessions.length && i < 12; i++) {
      const s = signals.sessions[i];
      hash += `;${s.id}:${s.state}:${s.isActive ? 1 : 0}:${s.lastAction ?? ""}`;
    }

    if (hash !== lastSessionHash) {
      lastSessionHash = hash;
      cachedSelected = signals.sessions
        .filter((s) => s.state !== "exited")
        .slice()
        .sort((a, b) => sessionPriority(b) - sessionPriority(a) || b.bytesPerSec - a.bytesPerSec)
        .slice(0, MAX_ANCHORS);

      let count = 0;
      for (let i = 0; i < cachedSelected.length && count < MAX_ANCHORS; i++) {
        const s = cachedSelected[i];
        const a = anchorPool[count];
        a.id = `orb-${s.id}`;
        a.label = `${s.state.toUpperCase()} · ${truncateText(s.title || s.id, 18).toUpperCase()}`;
        a.sub = s.lastAction
          ? truncateText(s.lastAction, 34)
          : s.taskTitle
            ? truncateText(s.taskTitle, 34)
            : `${s.agent.toUpperCase()} · ${formatBytesPerSec(s.bytesPerSec)}`;
        a.tone = s.state === "blocked" ? "warn" : s.isActive || s.state === "working" ? "accent" : "primary";
        count++;
      }

      // Guarantee 3–5 anchors using real aggregate telemetry when fewer than 3 sessions exist.
      if (count < 3) {
        const a = anchorPool[count++];
        a.id = "orb-core-working";
        a.label = `WORKING · ${signals.counts.working} / ${signals.counts.total}`;
        a.sub = `THROUGHPUT · ${formatBytesPerSec(signals.totals.bytesPerSec)}`;
        a.tone = signals.counts.blocked > 0 ? "warn" : "accent";
      }
      if (count < 3) {
        const a = anchorPool[count++];
        a.id = "orb-core-signal";
        a.label = "SIGNAL CORE · LIVE";
        a.sub =
          signals.totals.turnsToday > 0
            ? `${signals.totals.turnsToday} TURNS TODAY`
            : `${signals.links.length} LINKS ACTIVE`;
        a.tone = "primary";
      }
      if (count < 3) {
        const a = anchorPool[count++];
        a.id = "orb-core-state";
        a.label = signals.counts.blocked > 0 ? `BLOCKED · ${signals.counts.blocked}` : "FLOW · NOMINAL";
        a.sub =
          signals.totals.tokensOutPerMin > 0
            ? `${Math.round(signals.totals.tokensOutPerMin)} TOK/MIN`
            : `${signals.counts.idle} IDLE · ${signals.counts.sleeping} SLEEP`;
        a.tone = signals.counts.blocked > 0 ? "warn" : "primary";
      }
      activeAnchorCount = count;
    }

    // Update anchor world positions continuously along the slowly rotating torus.
    if (root) {
      root.updateMatrixWorld();
      const orbitSpin = t * 0.032;
      for (let i = 0; i < activeAnchorCount; i++) {
        const ang = anchorAngles[i] + orbitSpin;
        const r = anchorRadii[i];
        const y = anchorHeights[i] + Math.sin(t * 0.45 + i * 1.3) * 0.09;
        anchorPool[i].position.set(Math.cos(ang) * r, y, Math.sin(ang) * r);
        anchorPool[i].position.applyMatrix4(root.matrixWorld);
      }
    }
  }

  return {
    id: "orbital",
    title: "ORBITAL CORE",
    palette: PALETTE,

    init(ctx) {
      ctxRef = ctx;
      camera = ctx.camera;
      currentAspect = ctx.height > 0 ? ctx.width / ctx.height : 16 / 9;
      quality = ctx.quality;

      root = new THREE.Group();
      // Slight dynamic roll echoes orbital.jpg composition.
      root.rotation.z = -0.055;
      ctx.scene.add(root);

      streaks = buildTorusStreaks();
      hairlines = buildCoreHairlines();
      dust = buildDustPoints(ctx.dpr);
      comets = buildCometRibbons();
      innerRing = buildInnerRing();

      root.add(streaks.object);
      root.add(hairlines.object);
      root.add(dust.object);
      root.add(comets.object);
      root.add(innerRing.object);
      root.add(innerRing.tiltRing);

      coreLabel = ctx.text.make("SIGNAL CORE", {
        size: 0.13,
        color: PALETTE.accent,
        hud: true,
        weight: 600,
      });
      coreLabel.position.set(0.32, 0.04, 1.02);
      root.add(coreLabel);

      // Round-2 density: flanking micro telemetry tags + optional 3D panels.
      const microSpecs: Array<[string, number, number, number, string]> = [
        ["TORUS · CURL FIELD", -3.95, 1.15, 0.25, PALETTE.accent],
        ["THROAT · RING LOCK", 0.0, 0.65, -1.55, PALETTE.primary],
        ["HAIRLINES · CONVERGE", 3.85, 1.05, 0.35, PALETTE.ink],
        ["OUTER SKIRT · VIOLET", -3.55, -0.95, 1.35, PALETTE.secondary],
      ];
      for (let i = 0; i < microSpecs.length; i++) {
        const [txt, x, y, z, col] = microSpecs[i];
        const sp = ctx.text.make(txt, { size: 0.068, color: col, background: "rgba(10,6,16,0.68)", hud: true, weight: 600 });
        sp.position.set(x, y, z);
        root.add(sp);
        microSprites.push(sp);
      }

      if (ctx.panels) {
        const pLeft = ctx.panels.make({
          title: "ORBITAL TELEMETRY",
          rows: [["WORKING", "—"], ["BLOCKED", "—"], ["RATE", "—"], ["TOKENS/M", "—"]],
          meter: 0.5,
          spark: [0.2, 0.4, 0.5, 0.6],
          accent: PALETTE.primary,
          width: 1.45,
        });
        pLeft.object.position.set(-4.2, 1.18, 0.45);
        pLeft.object.rotation.y = 0.36;
        ctx.scene.add(pLeft.object);
        panelHandles.push(pLeft);

        const pRight = ctx.panels.make({
          title: "SIGNAL CORE",
          rows: [["TURNS", "—"], ["LINKS", "—"], ["CACHE", "—"], ["P50 TURN", "—"]],
          meter: 0.6,
          spark: [0.3, 0.5, 0.4, 0.7],
          accent: PALETTE.secondary,
          width: 1.45,
        });
        pRight.object.position.set(4.2, 0.85, 0.55);
        pRight.object.rotation.y = -0.36;
        ctx.scene.add(pRight.object);
        panelHandles.push(pRight);
      }

      camera.fov = 44;
      camera.near = 0.1;
      camera.far = 60;
      camera.position.set(0, 3.25, 6.7);
      camera.lookAt(0, -0.08, 0);
      camera.updateProjectionMatrix();

      applyQuality(quality);
    },

    update(t, dt, signals) {
      if (!camera || !streaks || !hairlines || !dust || !comets || !innerRing || !root) return;

      const total = Math.max(signals.counts.total, 1);
      const workingRatio = clamp01(signals.counts.working / total);
      const blockedRatio = clamp01(signals.counts.blocked / total);
      const hasActivity = signals.counts.working > 0 || signals.counts.blocked > 0;
      const throughputBoost = clamp01(Math.log10(signals.totals.bytesPerSec + 10) / 5.5);

      const targetEnergy = clamp01(0.28 + workingRatio * 0.58 + throughputBoost * 0.34 + energyPunch);
      const targetFlow = 0.52 + workingRatio * 1.15 + throughputBoost * 0.45 + energyPunch * 0.7;
      const targetDesat = hasActivity ? 0.0 : 0.82;

      const lerp = 1 - Math.exp(-dt * 2.8);
      smoothEnergy += (targetEnergy - smoothEnergy) * lerp;
      smoothFlow += (targetFlow - smoothFlow) * lerp;
      smoothBlocked += (blockedRatio - smoothBlocked) * lerp;
      smoothDesat += (targetDesat - smoothDesat) * lerp;

      energyPunch *= Math.exp(-dt * 2.4);
      corePulse *= Math.exp(-dt * 1.65);
      amberPulse *= Math.exp(-dt * 1.2);

      // Update shockwave rings.
      let hasWave = 0;
      const waveAges = streaks.material.uniforms.uWaveAges.value as Float32Array;
      for (let i = 0; i < MAX_SHOCKWAVES; i++) {
        if (waveAges[i] >= 0) {
          waveAges[i] += dt * 0.62;
          if (waveAges[i] >= 1) waveAges[i] = -1;
          else hasWave = 1;
        }
      }

      // Update racing comet ribbons (skip draw call completely when idle).
      let hasComets = false;
      const cometAges = comets.material.uniforms.uCometAge.value as Float32Array;
      const cometHeads = comets.material.uniforms.uCometHead.value as Float32Array;
      for (let i = 0; i < MAX_COMETS; i++) {
        if (cometAges[i] >= 0) {
          cometAges[i] += dt * 0.58;
          cometHeads[i] += dt * (2.6 + smoothFlow * 1.15);
          if (cometAges[i] >= 1) cometAges[i] = -1;
          else hasComets = true;
        }
      }
      comets.object.visible = hasComets;

      // Subtle living cadence when active sessions exist without discrete events yet.
      if (t - lastAutoCometAt > 6.5 && signals.counts.working > 0) {
        lastAutoCometAt = t;
        triggerComet(0, (t * 0.9) % (Math.PI * 2));
        comets.object.visible = true;
      }

      // Push uniforms without allocating.
      const su = streaks.material.uniforms;
      su.uTime.value = t;
      su.uFlow.value = smoothFlow;
      su.uEnergy.value = smoothEnergy;
      su.uBlockedRatio.value = smoothBlocked;
      su.uDesat.value = smoothDesat;
      su.uAmberPulse.value = amberPulse;
      su.uHasWave.value = hasWave;

      const hu = hairlines.material.uniforms;
      hu.uTime.value = t;
      hu.uFlow.value = smoothFlow;
      hu.uEnergy.value = smoothEnergy;
      hu.uBlockedRatio.value = smoothBlocked;
      hu.uAmberPulse.value = amberPulse;
      hu.uDesat.value = smoothDesat;

      const du = dust.material.uniforms;
      du.uTime.value = t;
      du.uFlow.value = smoothFlow;
      du.uEnergy.value = smoothEnergy;
      du.uBlockedRatio.value = smoothBlocked;
      du.uDesat.value = smoothDesat;

      const ru = innerRing.material.uniforms;
      ru.uTime.value = t;
      ru.uEnergy.value = smoothEnergy;
      ru.uAmberPulse.value = amberPulse;
      ru.uBlockedRatio.value = smoothBlocked;
      ru.uDesat.value = smoothDesat;
      ru.uCorePulse.value = corePulse;

      comets.material.uniforms.uTime.value = t;

      // Counter-rotating tilted throat ring.
      innerRing.tiltRing.rotation.z = -t * 0.22;
      innerRing.tiltRingMat.opacity = 0.24 + smoothEnergy * 0.24 + corePulse * 0.3;

      // Closer dramatic framing (~84% viewport width) with faster orbit & dolly rhythm.
      const aspectPull = currentAspect < 1.25 ? (1.25 - currentAspect) * 2.1 : 0;
      const dolly = Math.sin(t * 0.42) * 0.34 + Math.sin(t * 0.95) * 0.14;
      const radius = 7.45 + aspectPull + dolly;
      const pitchDeg = 27 + Math.sin(t * 0.36) * 4.0;
      const pitch = (pitchDeg * Math.PI) / 180;
      const yaw = t * 0.14;

      const horizR = Math.cos(pitch) * radius;
      camera.position.set(
        Math.sin(yaw) * horizR,
        Math.sin(pitch) * radius,
        Math.cos(yaw) * horizR,
      );
      camera.lookAt(0, -0.05 + Math.sin(t * 0.44) * 0.06, 0);

      if (panelHandles.length >= 2) {
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);
        panelHandles[0].object.position.set(-rightX * 3.85, 1.05, -rightZ * 3.85);
        panelHandles[0].object.lookAt(camera.position);
        panelHandles[1].object.position.set(rightX * 3.85, 0.72, rightZ * 3.85);
        panelHandles[1].object.lookAt(camera.position);
      }

      // Update optional in-world 3D panels at ~1 Hz.
      if (panelHandles.length > 0 && (lastPanelUpdateAt < 0 || t - lastPanelUpdateAt >= 1.0)) {
        lastPanelUpdateAt = t;
        const activeS = signals.sessions.find((s) => s.isActive) ?? signals.sessions[0];
        const hist = activeS?.history ?? [];
        panelHandles[0].update({
          title: "ORBITAL TELEMETRY",
          rows: [
            ["WORKING", `${signals.counts.working} / ${signals.counts.total}`],
            ["BLOCKED", `${signals.counts.blocked}`],
            ["RATE", formatBytesPerSec(signals.totals.bytesPerSec)],
            ["TOK/MIN", `${Math.round(signals.totals.tokensOutPerMin)}`],
          ],
          meter: clamp01(workingRatio),
          spark: hist.slice(-16),
          accent: signals.counts.blocked > 0 ? "#ffb020" : PALETTE.primary,
          width: 1.45,
        });
        panelHandles[1]?.update({
          title: "SIGNAL CORE",
          rows: [
            ["TURNS", `${signals.totals.turnsToday}`],
            ["LINKS", `${signals.links.length}`],
            ["CACHE", signals.totals.cacheHitPct != null ? `${Math.round(signals.totals.cacheHitPct * 100)}%` : "—"],
            ["P50 TURN", signals.totals.p50TurnMs != null ? `${Math.round(signals.totals.p50TurnMs)} MS` : "—"],
          ],
          meter: clamp01(signals.totals.cacheHitPct ?? throughputBoost),
          spark: hist.slice(-16),
          accent: PALETTE.secondary,
          width: 1.45,
        });
      }

      // Slowly turn the whole group slightly so callouts glide naturally over the woven field.
      root.rotation.y = t * 0.018;
      root.rotation.z = -0.055 + Math.sin(t * 0.11) * 0.025;

      refreshAnchorData(signals, t);
    },

    onEvent(event: HudEvent) {
      if (event.kind === "turn-complete") {
        // Launch shockwave ring at a deterministic angle derived from session id.
        let h = 0;
        for (let i = 0; i < event.sessionId.length; i++) {
          h = (h * 31 + event.sessionId.charCodeAt(i)) | 0;
        }
        const angle = ((h >>> 0) % 360) * (Math.PI / 180);
        triggerShockwave(angle, 1.0);
      } else if (event.kind === "message") {
        let h = 0;
        for (let i = 0; i < event.from.length; i++) {
          h = (h * 31 + event.from.charCodeAt(i)) | 0;
        }
        triggerComet(0, ((h >>> 0) % 628) / 100);
      } else if (event.kind === "blocked") {
        amberPulse = 1.0;
        triggerShockwave(Math.PI * 0.5, 0.72);
        triggerComet(1.0, Math.PI * 1.25);
      } else if (event.kind === "turn-start" || event.kind === "spawn") {
        corePulse = Math.min(1.0, corePulse + 0.5);
        energyPunch = Math.min(1.2, energyPunch + 0.3);
      } else if (event.kind === "action") {
        energyPunch = Math.min(1.2, energyPunch + 0.08);
      }
    },

    anchors(): HeroAnchor[] {
      return anchorPool.slice(0, activeAnchorCount);
    },

    setQuality(q: QualityTier) {
      applyQuality(q);
    },

    resize(width: number, height: number) {
      currentAspect = height > 0 ? width / height : 16 / 9;
      if (dust && ctxRef) {
        dust.material.uniforms.uDpr.value = ctxRef.dpr;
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
      streaks?.geometry.dispose();
      streaks?.material.dispose();
      hairlines?.geometry.dispose();
      hairlines?.material.dispose();
      dust?.geometry.dispose();
      dust?.material.dispose();
      comets?.geometry.dispose();
      comets?.material.dispose();
      innerRing?.geometry.dispose();
      innerRing?.material.dispose();
      innerRing?.tiltRingGeo.dispose();
      innerRing?.tiltRingMat.dispose();
      if (coreLabel && ctxRef) {
        ctxRef.text.dispose(coreLabel);
      }
      coreLabel = null;
      ctxRef = null;
      camera = null;
      root = null;
      streaks = null;
      hairlines = null;
      dust = null;
      comets = null;
      innerRing = null;
    },
  };
};
