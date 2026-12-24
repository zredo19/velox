/**
 * SIGNAL CASCADE — top-to-bottom telemetry waterfall: floating wireframe
 * emitter probes, thousands of undulating pastel-rainbow additive strands,
 * a sliding deck of 8 real-action decision cards with drop beams, and a
 * history-driven contour topographic terrain with hotspot bursts & sparkles.
 *
 * GPU vertex animation; zero per-frame allocations in update(). No DOM (Worker-safe).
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
  bg: "#06070a",
  primary: "#ff7ad9",
  secondary: "#7dffb0",
  accent: "#ffe27a",
  ink: "#e8e4ee",
};

const TIER_SCALE: readonly number[] = [0.18, 0.34, 0.56, 0.90];

const MAX_EMITTERS = 7;
const MIN_EMITTERS = 4;
const CARD_COUNT = 8;
const MAX_STRANDS = 3_800;
const STRAND_SEGS = 8; // 30.4k silky line segments at tier 3
const MAX_JUMPS = 8;
const JUMP_SEGS = 16;
const MAX_SPARKLES = 3_400;
const MAX_FG_MOTES = 480;
const MAX_RIPPLES = 4;
const MAX_ANCHORS = 5;

const HEIGHT_W = 60;
const HEIGHT_H = 16;
const TERRAIN_W = 10.6;
const TERRAIN_D = 4.8;
const TERRAIN_Y = -1.62;
const CARD_ROW_Y = -0.46;
const CARD_SPACING = 0.84;
const CARD_W = 0.77;
const CARD_H = 0.50;

const EMITTER_HEX: readonly string[] = [
  "#ff7ad9", // pastel pink
  "#7dffb0", // pastel mint
  "#ffe27a", // pastel yellow
  "#b388ff", // pastel violet
  "#ffb38a", // pastel peach
  "#80f0ff", // pastel cyan
  "#ff8a9e", // coral rose
];

const EMITTER_COLORS: THREE.Color[] = EMITTER_HEX.map((h) => new THREE.Color(h));
const WARN_COLOR = new THREE.Color("#ffb020");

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

// -----------------------------------------------------------------------------
// Wireframe emitter probes (sculpted distinct spacecraft silhouettes)
// -----------------------------------------------------------------------------

function createProbeGeometry(variant: number): THREE.BufferGeometry {
  const pts: number[] = [];
  const line = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
    pts.push(x0, y0, z0, x1, y1, z1);
  };
  const ring = (r: number, y: number, segs: number, axis: "xz" | "xy" = "xz") => {
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      if (axis === "xz") {
        line(Math.cos(a0) * r, y, Math.sin(a0) * r, Math.cos(a1) * r, y, Math.sin(a1) * r);
      } else {
        line(Math.cos(a0) * r, y + Math.sin(a0) * r, 0, Math.cos(a1) * r, y + Math.sin(a1) * r, 0);
      }
    }
  };

  const kind = variant % 4;
  if (kind === 0) {
    // Satellite with dual solar wings + emitter cylinder.
    ring(0.14, 0.14, 10);
    ring(0.14, -0.14, 10);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      line(Math.cos(a) * 0.14, 0.14, Math.sin(a) * 0.14, Math.cos(a) * 0.14, -0.14, Math.sin(a) * 0.14);
    }
    // Wings
    for (const s of [-1, 1]) {
      line(s * 0.16, 0.06, 0, s * 0.52, 0.06, 0);
      line(s * 0.16, -0.06, 0, s * 0.52, -0.06, 0);
      line(s * 0.52, 0.06, 0, s * 0.52, -0.06, 0);
      line(s * 0.34, 0.06, 0, s * 0.34, -0.06, 0);
    }
    // Antenna mast & bottom nozzle
    line(0, 0.14, 0, 0, 0.36, 0);
    line(0, -0.14, 0, 0, -0.26, 0);
  } else if (kind === 1) {
    // Orbital gyroscope ring probe.
    ring(0.22, 0, 18, "xz");
    ring(0.16, 0, 16, "xy");
    line(0, 0.24, 0, 0, -0.24, 0);
    line(-0.24, 0, 0, 0.24, 0, 0);
    ring(0.08, -0.20, 8);
  } else if (kind === 2) {
    // High-altitude relay sphere with vertical fins.
    ring(0.18, 0.04, 14, "xz");
    ring(0.18, 0.04, 14, "xy");
    ring(0.12, 0.14, 10, "xz");
    ring(0.12, -0.06, 10, "xz");
    line(0, 0.24, 0, 0, -0.28, 0);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      line(Math.cos(a) * 0.14, -0.06, Math.sin(a) * 0.14, 0, -0.26, 0);
    }
  } else {
    // Dual-pod relay drone.
    for (const s of [-1, 1]) {
      ring(0.10, 0.02, 8);
      line(s * 0.10, 0.02, 0, s * 0.28, 0.02, 0);
      line(s * 0.28, 0.10, -0.08, s * 0.28, 0.10, 0.08);
      line(s * 0.28, -0.06, -0.08, s * 0.28, -0.06, 0.08);
      line(s * 0.28, 0.10, -0.08, s * 0.28, -0.06, -0.08);
      line(s * 0.28, 0.10, 0.08, s * 0.28, -0.06, 0.08);
    }
    line(0, -0.08, 0, 0, -0.28, 0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

// -----------------------------------------------------------------------------
// Cascading pastel-rainbow additive beam strands (1 draw call)
// -----------------------------------------------------------------------------

const STRAND_VERT = /* glsl */ `
  attribute vec4 aStrand; // x: s (0 emitter -> 1 card), y: emitterIdx, z: cardIdx, w: seed

  uniform float uTime;
  uniform float uEnergy;
  uniform float uDensityComp;
  uniform vec3 uEmitterPos[${MAX_EMITTERS}];
  uniform vec3 uEmitterColor[${MAX_EMITTERS}];
  uniform float uEmitterActive[${MAX_EMITTERS}];
  uniform float uEmitterBoost[${MAX_EMITTERS}];
  uniform float uCardX[${CARD_COUNT}];
  uniform float uCardZ[${CARD_COUNT}];

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float s = aStrand.x;
    int eIdx = int(aStrand.y + 0.5);
    int cIdx = int(aStrand.z + 0.5);
    float seed = aStrand.w;

    vec3 startP = vec3(0.0, 2.1, 0.0);
    vec3 col = vec3(1.0, 0.6, 0.9);
    float emActive = 0.0;
    float boost = 0.0;
    for (int i = 0; i < ${MAX_EMITTERS}; i++) {
      if (i == eIdx) {
        startP = uEmitterPos[i];
        col = uEmitterColor[i];
        emActive = uEmitterActive[i];
        boost = uEmitterBoost[i];
      }
    }

    if (emActive < 0.05) {
      vColor = vec3(0.0);
      vAlpha = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    float targetX = 0.0;
    float targetZ = 0.0;
    for (int i = 0; i < ${CARD_COUNT}; i++) {
      if (i == cIdx) {
        targetX = uCardX[i];
        targetZ = uCardZ[i];
      }
    }

    // Drop vertically from nozzle, cross-fan organically across mid-air, land on card top.
    vec3 endP = vec3(targetX + (seed - 0.5) * 0.62, ${(CARD_ROW_Y + CARD_H * 0.52).toFixed(3)}, targetZ + (fract(seed * 9.3) - 0.5) * 0.14);
    float spread = sin(s * 3.14159265);
    float sway = sin(uTime * (1.35 + fract(seed * 7.1) * 1.25) + s * 4.2 + seed * 12.56) * (0.18 + fract(seed * 3.7) * 0.34) * spread;
    float swayZ = cos(uTime * 1.05 + s * 3.1 + seed * 18.2) * 0.16 * spread;

    // Dramatic billowing mid-crossing curve matching cascade_ref.png's silk curtain.
    vec3 c1 = vec3(startP.x + (seed - 0.5) * 0.24, startP.y - 0.76, startP.z + swayZ * 0.5);
    vec3 c2 = vec3(mix(startP.x, endP.x, 0.72) + sway * 1.4, mix(startP.y, endP.y, 0.74), endP.z + swayZ);

    float it = 1.0 - s;
    vec3 pos = it * it * it * startP +
               3.0 * it * it * s * c1 +
               3.0 * it * s * s * c2 +
               s * s * s * endP;
    pos.x += sway;

    // Faster traveling shimmer pulses cascading downward.
    float shimmer = 0.68 + 0.32 * sin(s * 14.0 - uTime * (4.4 + fract(seed * 11.1) * 3.4) + seed * 25.0);
    // Crisp white-hot core only at the very emitter tip; keep pastel rainbow hues vivid mid-air.
    vec3 irid = mix(col, vec3(1.06, 0.99, 0.96), exp(-s * 14.0) * 0.30 + boost * 0.32);

    float endsFade = smoothstep(0.0, 0.04, s) * smoothstep(1.0, 0.94, s);
    float alpha = (0.034 + boost * 0.062) * max(emActive, 0.35) * shimmer * uDensityComp * (0.50 + 0.50 * endsFade) * (0.78 + uEnergy * 0.28);
    float nozzle = exp(-s * s * 80.0) * 0.082 * max(emActive, 0.35);

    vColor = irid * (0.88 + boost * 0.40 + nozzle * 1.15);
    vAlpha = clamp(alpha + nozzle, 0.0, 0.38);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const STRAND_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.002) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

// -----------------------------------------------------------------------------
// Emitter -> emitter message jump arcs
// -----------------------------------------------------------------------------

const JUMP_VERT = /* glsl */ `
  attribute vec4 aColor;
  varying vec4 vColor;
  void main() {
    vColor = aColor;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const JUMP_FRAG = /* glsl */ `
  varying vec4 vColor;
  void main() {
    if (vColor.a <= 0.002) discard;
    gl_FragColor = vec4(vColor.rgb, vColor.a);
  }
`;

// -----------------------------------------------------------------------------
// Instanced glass decision cards (1 draw call for all 8 cards)
// -----------------------------------------------------------------------------

const CARD_VERT = /* glsl */ `
  attribute vec4 aCardMeta; // x: fillLevel (0..1), y: flash (0..1), z: warn (0/1), w: slotSeed
  attribute vec3 aCardColor;

  varying vec2 vUv;
  varying vec4 vMeta;
  varying vec3 vColor;

  void main() {
    vUv = uv;
    vMeta = aCardMeta;
    vColor = aCardColor;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const CARD_FRAG = /* glsl */ `
  uniform float uTime;

  varying vec2 vUv;
  varying vec4 vMeta;
  varying vec3 vColor;

  void main() {
    vec2 uv = vUv;
    float fill = vMeta.x;
    float flash = vMeta.y;
    float warn = vMeta.z;
    float seed = vMeta.w;

    vec3 accent = mix(vColor, vec3(1.0, 0.62, 0.16), warn);

    // Dark smoky glass body with subtle top accent tint gradient.
    vec3 bg = mix(vec3(0.015, 0.013, 0.022), accent * 0.11, smoothstep(0.35, 1.0, uv.y) * 0.65);
    bg += accent * flash * 0.28;

    // 1 px crisp hairline border + subtle inner top progress bar.
    float bx = min(uv.x, 1.0 - uv.x);
    float by = min(uv.y, 1.0 - uv.y);
    float border = max(
      step(bx, 0.018),
      step(by, 0.026)
    );

    // Corner L-brackets slightly brighter.
    float corner = border * step(max(0.0, min(bx, by)), 0.026) *
      (step(0.84, uv.x) + step(uv.x, 0.16) + step(0.78, uv.y) + step(uv.y, 0.22));
    float topStrip = step(0.935, uv.y) * step(uv.x, clamp(0.18 + fill * 0.82, 0.18, 1.0));

    // Tiny segmented meter bar band in the middle of the card (echoing cascade.jpg).
    float barBand = step(0.32, uv.y) * step(uv.y, 0.44) * step(0.09, uv.x) * step(uv.x, 0.91);
    float barCell = fract((uv.x - 0.09) * 14.0);
    float barPos = (uv.x - 0.09) / 0.82;
    float barLit = barBand * step(0.24, barCell) * step(barPos, clamp(0.12 + fill * 0.88, 0.12, 1.0));
    float barDim = barBand * step(0.24, barCell) * (1.0 - step(barPos, clamp(0.12 + fill * 0.88, 0.12, 1.0)));

    // Tiny animated waveform sparkline near bottom of plate.
    float waveY = 0.16 + 0.055 * sin(uv.x * 19.0 - uTime * 3.1 + seed * 12.0) * sin(uv.x * 5.3 + seed * 5.0);
    float waveLine = exp(-pow((uv.y - waveY) * 95.0, 2.0)) * step(0.08, uv.x) * step(uv.x, 0.92);

    // Subtle scanline texture.
    float scan = 0.94 + 0.06 * sin(uv.y * 90.0);

    vec3 col = bg * scan;
    col += accent * topStrip * (0.9 + flash * 0.9);
    col += accent * barLit * 0.82;
    col += vec3(0.32, 0.30, 0.38) * barDim * 0.32;
    col += mix(accent, vec3(1.0), 0.5) * waveLine * 0.65;
    col += mix(vec3(0.75, 0.72, 0.84), accent, 0.45 + flash * 0.55) * border * (0.28 + flash * 0.68);
    col += vec3(1.0, 0.96, 1.0) * clamp(corner, 0.0, 1.0) * 0.25;

    float alpha = 0.84 + border * 0.16;
    gl_FragColor = vec4(col, alpha);
  }
`;

// -----------------------------------------------------------------------------
// Topographic contour terrain (heightfield driven by session history DataTexture)
// -----------------------------------------------------------------------------

const TERRAIN_VERT = /* glsl */ `
  uniform sampler2D uHeightTex;
  uniform float uTime;
  uniform vec2 uRipplePos[${MAX_RIPPLES}];
  uniform float uRippleAge[${MAX_RIPPLES}];

  varying float vHeight;
  varying vec2 vWorldXZ;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    float hSample = texture2D(uHeightTex, uv).r;

    // Gentle centered valley/ridge sculpting matching cascade.jpg's glowing topography.
    vec2 centered = uv - 0.5;
    float mound = exp(-dot(centered * vec2(2.3, 3.0), centered * vec2(2.3, 3.0))) * 0.42;
    float ridge = sin(uv.x * 9.5 + uTime * 0.16) * cos(uv.y * 7.2 - uTime * 0.12) * 0.08;
    float h = hSample * 0.95 + mound + ridge;

    vec4 wp = modelMatrix * vec4(position, 1.0);
    // Apply turn-complete expanding ripples.
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      float age = uRippleAge[i];
      if (age >= 0.0 && age < 1.0) {
        float d = length(wp.xz - uRipplePos[i]);
        float front = age * 4.8;
        float ring = sin((d - front) * 9.0) * exp(-pow((d - front) * 1.45, 2.0)) * (1.0 - age);
        h += ring * 0.26;
      }
    }

    vec3 displaced = position + vec3(0.0, 0.0, h); // PlaneGeometry before X rotation: +Z becomes +Y world
    vec4 worldOut = modelMatrix * vec4(displaced, 1.0);
    vHeight = h;
    vWorldXZ = worldOut.xz;

    gl_Position = projectionMatrix * viewMatrix * worldOut;
  }
`;

const TERRAIN_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec2 uSpotXZ[${CARD_COUNT}];
  uniform vec3 uSpotColor[${CARD_COUNT}];
  uniform float uSpotPulse[${CARD_COUNT}];
  uniform vec2 uRipplePos[${MAX_RIPPLES}];
  uniform float uRippleAge[${MAX_RIPPLES}];
  uniform vec3 uRippleColor[${MAX_RIPPLES}];
  uniform float uHasRipples;

  varying float vHeight;
  varying vec2 vWorldXZ;
  varying vec2 vUv;

  void main() {
    // Edge fade early-out skips hotspot/ripple ALU across invisible terrain skirt.
    float edgeFade = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x) *
                     smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.82, vUv.y);
    if (edgeFade <= 0.002) discard;

    // Contour elevation lines drawn cleanly with fract(height * k).
    float c1 = abs(fract(vHeight * 12.5) - 0.5);
    float majorLine = smoothstep(0.075, 0.015, c1);
    float c2 = abs(fract(vHeight * 25.0) - 0.5);
    float minorLine = smoothstep(0.055, 0.012, c2) * 0.34;

    // Subtle soft grid underlay.
    float gx = abs(fract(vUv.x * 24.0) - 0.5);
    float gz = abs(fract(vUv.y * 12.0) - 0.5);
    float grid = (smoothstep(0.04, 0.008, gx) + smoothstep(0.04, 0.008, gz)) * 0.08;

    vec3 lowCol = vec3(0.28, 0.24, 0.36);
    vec3 highCol = vec3(0.95, 0.88, 0.78);
    vec3 baseCol = mix(lowCol, highCol, clamp(vHeight * 0.82, 0.0, 1.0));

    float contourStrength = majorLine * 0.72 + minorLine + grid;
    vec3 col = baseCol * contourStrength;

    // Subtle soft ambient warm glow over central ridge (controlled so bloom stays crisp!).
    float centerGlow = exp(-dot((vUv - 0.5) * vec2(3.3, 4.0), (vUv - 0.5) * vec2(3.3, 4.0))) * 0.055;
    col += vec3(0.92, 0.74, 0.56) * centerGlow;

    // Glowing hotspots where the 8 vertical card lines hit the terrain.
    for (int i = 0; i < ${CARD_COUNT}; i++) {
      float d = length(vWorldXZ - uSpotXZ[i]);
      float spot = exp(-d * d * 20.0) * (0.34 + uSpotPulse[i] * 0.55);
      float ring = exp(-pow((d - 0.22) * 20.0, 2.0)) * (0.18 + uSpotPulse[i] * 0.32);
      col += mix(uSpotColor[i], vec3(1.0, 0.94, 0.88), 0.28) * (spot + ring);
    }

    // Turn-complete expanding terrain ripples (skipped when inactive).
    if (uHasRipples > 0.5) {
      for (int i = 0; i < ${MAX_RIPPLES}; i++) {
        float age = uRippleAge[i];
        if (age >= 0.0 && age < 1.0) {
          float d = length(vWorldXZ - uRipplePos[i]);
          float front = age * 4.8;
          float band = exp(-pow((d - front) * 4.2, 2.0)) * (1.0 - age);
          col += uRippleColor[i] * band * 0.72;
        }
      }
    }

    float alpha = clamp((contourStrength * 0.78 + centerGlow + 0.06) * edgeFade, 0.0, 0.92);
    float boost = min(length(col) * 0.16, 0.32);
    gl_FragColor = vec4(col * edgeFade * 0.82, clamp(alpha + boost * edgeFade, 0.0, 0.96));
  }
`;

// -----------------------------------------------------------------------------
// Terrain peak sparkles (sampled directly from the same heightfield texture)
// -----------------------------------------------------------------------------

const SPARKLE_VERT = /* glsl */ `
  attribute vec3 aSpark; // x: size, y: hueMix, z: seed

  uniform sampler2D uHeightTex;
  uniform float uTime;
  uniform float uDpr;

  varying float vAlpha;
  varying float vHue;

  void main() {
    vec2 uv = position.xy;
    float hSample = texture2D(uHeightTex, uv).r;
    vec2 centered = uv - 0.5;
    float mound = exp(-dot(centered * vec2(2.3, 3.0), centered * vec2(2.3, 3.0))) * 0.42;
    float ridge = sin(uv.x * 9.5 + uTime * 0.16) * cos(uv.y * 7.2 - uTime * 0.12) * 0.08;
    float h = hSample * 0.95 + mound + ridge + 0.04;

    float wx = (uv.x - 0.5) * ${TERRAIN_W.toFixed(2)};
    float wz = (0.5 - uv.y) * ${TERRAIN_D.toFixed(2)} - 0.10;
    float wy = ${TERRAIN_Y.toFixed(2)} + h;

    vec4 mvPos = modelViewMatrix * vec4(wx, wy, wz, 1.0);
    float dist = max(-mvPos.z, 1.0);
    float twinkle = 0.45 + 0.55 * sin(uTime * (1.8 + aSpark.z * 4.5) + aSpark.z * 38.0);
    float peakBias = 0.35 + 0.65 * clamp(h * 1.1, 0.0, 1.0);

    gl_PointSize = clamp(aSpark.x * uDpr * 18.0 / dist, 1.0, 9.0);
    vAlpha = twinkle * peakBias * 0.65;
    vHue = aSpark.y;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SPARKLE_FRAG = /* glsl */ `
  varying float vAlpha;
  varying float vHue;

  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float dotGlow = exp(-d * d * 22.0);
    vec3 col = mix(vec3(1.0, 0.84, 0.64), vec3(1.0, 0.56, 0.86), step(0.76, vHue));
    col = mix(col, vec3(0.62, 1.0, 0.78), step(0.90, vHue));
    float a = dotGlow * vAlpha;
    gl_FragColor = vec4(col * 1.25, a);
  }
`;

interface CardSlot {
  id: string;
  sessionId: string;
  action: string;
  sessionTitle: string;
  fill: number;
  flash: number;
  warn: boolean;
  emitterIdx: number;
  slideOffset: number;
  labelHash: string;
  actionSprite: THREE.Sprite | null;
  subSprite: THREE.Sprite | null;
}

interface EmitterSlot {
  sessionId: string | null;
  title: string;
  bytesPerSec: number;
  state: HudSession["state"];
  basePos: THREE.Vector3;
  pos: THREE.Vector3;
  boost: number;
  active: number;
  group: THREE.Group;
  wireMat: THREE.LineBasicMaterial;
  coreMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  beaconMesh: THREE.Mesh;
  beaconMat: THREE.MeshBasicMaterial;
  labelSprite: THREE.Sprite | null;
  labelHash: string;
}

interface JumpArc {
  from: THREE.Vector3;
  to: THREE.Vector3;
  color: THREE.Color;
  age: number;
  active: boolean;
}

function buildStrandSystem(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.LineSegments;
} {
  const rng = createRng(0xca5c01);
  const vertCount = MAX_STRANDS * STRAND_SEGS * 2;
  const positions = new Float32Array(vertCount * 3);
  const attrs = new Float32Array(vertCount * 4);

  let vPtr = 0;
  for (let i = 0; i < MAX_STRANDS; i++) {
    const emitterIdx = i % MAX_EMITTERS;
    // Fan 70% of each emitter's bundle onto its nearest 3 cards for distinct rainbow
    // waterfalls; send 30% across the deck for graceful pastel cross-intersections.
    const homeCard = Math.round((emitterIdx / Math.max(MAX_EMITTERS - 1, 1)) * (CARD_COUNT - 1));
    const cardIdx =
      rng() < 0.7
        ? Math.max(0, Math.min(CARD_COUNT - 1, homeCard + Math.floor(rng() * 3) - 1))
        : Math.floor(rng() * CARD_COUNT);
    const seed = rng();

    for (let s = 0; s < STRAND_SEGS; s++) {
      const t0 = s / STRAND_SEGS;
      const t1 = (s + 1) / STRAND_SEGS;

      attrs[vPtr * 4] = t0;
      attrs[vPtr * 4 + 1] = emitterIdx;
      attrs[vPtr * 4 + 2] = cardIdx;
      attrs[vPtr * 4 + 3] = seed;
      vPtr++;

      attrs[vPtr * 4] = t1;
      attrs[vPtr * 4 + 1] = emitterIdx;
      attrs[vPtr * 4 + 2] = cardIdx;
      attrs[vPtr * 4 + 3] = seed;
      vPtr++;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aStrand", new THREE.BufferAttribute(attrs, 4));
  geometry.setDrawRange(0, vertCount);

  const material = new THREE.ShaderMaterial({
    vertexShader: STRAND_VERT,
    fragmentShader: STRAND_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uEnergy: { value: 0.4 },
      uDensityComp: { value: 1 },
      uEmitterPos: { value: Array.from({ length: MAX_EMITTERS }, () => new THREE.Vector3()) },
      uEmitterColor: { value: EMITTER_COLORS.map((c) => c.clone()) },
      uEmitterActive: { value: new Float32Array(MAX_EMITTERS) },
      uEmitterBoost: { value: new Float32Array(MAX_EMITTERS) },
      uCardX: { value: new Float32Array(CARD_COUNT) },
      uCardZ: { value: new Float32Array(CARD_COUNT) },
    },
  });

  const object = new THREE.LineSegments(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 2;
  return { geometry, material, object };
}

function buildJumpSystem(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.LineSegments;
  positions: Float32Array;
  colors: Float32Array;
} {
  const maxVerts = MAX_JUMPS * JUMP_SEGS * 2;
  const positions = new Float32Array(maxVerts * 3);
  const colors = new Float32Array(maxVerts * 4);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 4));
  geometry.setDrawRange(0, 0);

  const material = new THREE.ShaderMaterial({
    vertexShader: JUMP_VERT,
    fragmentShader: JUMP_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const object = new THREE.LineSegments(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 4;
  return { geometry, material, object, positions, colors };
}

function buildCardDeck(): {
  geometry: THREE.PlaneGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.InstancedMesh;
  metaAttr: THREE.InstancedBufferAttribute;
  colorAttr: THREE.InstancedBufferAttribute;
  dropGeo: THREE.BufferGeometry;
  dropMat: THREE.ShaderMaterial;
  dropLines: THREE.LineSegments;
  dropPos: Float32Array;
  dropCol: Float32Array;
} {
  const geometry = new THREE.PlaneGeometry(CARD_W, CARD_H, 1, 1);
  const metaAttr = new THREE.InstancedBufferAttribute(new Float32Array(CARD_COUNT * 4), 4);
  const colorAttr = new THREE.InstancedBufferAttribute(new Float32Array(CARD_COUNT * 3), 3);
  geometry.setAttribute("aCardMeta", metaAttr);
  geometry.setAttribute("aCardColor", colorAttr);

  const material = new THREE.ShaderMaterial({
    vertexShader: CARD_VERT,
    fragmentShader: CARD_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
    },
  });

  const object = new THREE.InstancedMesh(geometry, material, CARD_COUNT);
  object.frustumCulled = false;
  object.renderOrder = 3;

  // Vertical glowing light lines dropping from each card to its terrain hotspot.
  const dropPos = new Float32Array(CARD_COUNT * 2 * 3);
  const dropCol = new Float32Array(CARD_COUNT * 2 * 4);
  const dropGeo = new THREE.BufferGeometry();
  dropGeo.setAttribute("position", new THREE.BufferAttribute(dropPos, 3));
  dropGeo.setAttribute("aColor", new THREE.BufferAttribute(dropCol, 4));
  const dropMat = new THREE.ShaderMaterial({
    vertexShader: JUMP_VERT,
    fragmentShader: JUMP_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const dropLines = new THREE.LineSegments(dropGeo, dropMat);
  dropLines.frustumCulled = false;
  dropLines.renderOrder = 2;

  return { geometry, material, object, metaAttr, colorAttr, dropGeo, dropMat, dropLines, dropPos, dropCol };
}

function buildTerrain(dpr: number): {
  heightData: Uint8Array;
  heightTex: THREE.DataTexture;
  geometry: THREE.PlaneGeometry;
  material: THREE.ShaderMaterial;
  mesh: THREE.Mesh;
  sparkGeo: THREE.BufferGeometry;
  sparkMat: THREE.ShaderMaterial;
  sparkles: THREE.Points;
} {
  const heightData = new Uint8Array(HEIGHT_W * HEIGHT_H * 4);
  const heightTex = new THREE.DataTexture(heightData, HEIGHT_W, HEIGHT_H, THREE.RGBAFormat);
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.wrapS = THREE.ClampToEdgeWrapping;
  heightTex.wrapT = THREE.ClampToEdgeWrapping;
  heightTex.needsUpdate = true;

  const geometry = new THREE.PlaneGeometry(TERRAIN_W, TERRAIN_D, 72, 30);
  const material = new THREE.ShaderMaterial({
    vertexShader: TERRAIN_VERT,
    fragmentShader: TERRAIN_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uHeightTex: { value: heightTex },
      uTime: { value: 0 },
      uSpotXZ: { value: Array.from({ length: CARD_COUNT }, () => new THREE.Vector2()) },
      uSpotColor: { value: Array.from({ length: CARD_COUNT }, (_, i) => EMITTER_COLORS[i % EMITTER_COLORS.length].clone()) },
      uSpotPulse: { value: new Float32Array(CARD_COUNT) },
      uRipplePos: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector2()) },
      uRippleAge: { value: new Float32Array(MAX_RIPPLES).fill(-1) },
      uRippleColor: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Color("#ffe27a")) },
      uHasRipples: { value: 0 },
    },
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(0, TERRAIN_Y, -0.10);
  mesh.renderOrder = 1;

  // Sparkle points crowning ridges across the same heightfield.
  const rng = createRng(0x59a24e);
  const sparkPos = new Float32Array(MAX_SPARKLES * 3);
  const sparkAttr = new Float32Array(MAX_SPARKLES * 3);
  for (let i = 0; i < MAX_SPARKLES; i++) {
    // Cluster 65% near center ridge, 35% evenly across terrain.
    const u = rng() < 0.65 ? 0.5 + (rng() + rng() - 1) * 0.36 : rng();
    const v = rng() < 0.65 ? 0.5 + (rng() + rng() - 1) * 0.38 : rng();
    sparkPos[i * 3] = clamp01(u);
    sparkPos[i * 3 + 1] = clamp01(v);
    sparkPos[i * 3 + 2] = 0;
    sparkAttr[i * 3] = 0.65 + rng() * 1.15;
    sparkAttr[i * 3 + 1] = rng();
    sparkAttr[i * 3 + 2] = rng();
  }

  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute("position", new THREE.BufferAttribute(sparkPos, 3));
  sparkGeo.setAttribute("aSpark", new THREE.BufferAttribute(sparkAttr, 3));
  sparkGeo.setDrawRange(0, MAX_SPARKLES);

  const sparkMat = new THREE.ShaderMaterial({
    vertexShader: SPARKLE_VERT,
    fragmentShader: SPARKLE_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uHeightTex: { value: heightTex },
      uTime: { value: 0 },
      uDpr: { value: dpr },
    },
  });

  const sparkles = new THREE.Points(sparkGeo, sparkMat);
  sparkles.frustumCulled = false;
  sparkles.renderOrder = 2;

  return { heightData, heightTex, geometry, material, mesh, sparkGeo, sparkMat, sparkles };
}

export const createCascadeScene: HeroSceneFactory = (): HeroScene => {
  let ctxRef: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let strands: ReturnType<typeof buildStrandSystem> | null = null;
  let jumps: ReturnType<typeof buildJumpSystem> | null = null;
  let deck: ReturnType<typeof buildCardDeck> | null = null;
  let terrain: ReturnType<typeof buildTerrain> | null = null;
  let emitterGroup: THREE.Group | null = null;
  let cardLabelGroup: THREE.Group | null = null;
  let fgMotes: THREE.Points | null = null;
  let fgMoteGeo: THREE.BufferGeometry | null = null;
  let fgMoteMat: THREE.ShaderMaterial | null = null;
  const microSprites: THREE.Sprite[] = [];
  const panelHandles: PanelHandle[] = [];
  let lastPanelUpdateAt = -1;
  const focusObj: HeroFocus = {
    target: new THREE.Vector3(0, -0.08, -0.15),
    radius: 5.45,
    minZoom: 0.45,
    maxZoom: 2.2,
  };

  const probeGeos: THREE.BufferGeometry[] = [];
  const coreGeo = new THREE.OctahedronGeometry(0.075, 0);
  const beaconGeo = new THREE.SphereGeometry(0.036, 8, 8);
  const emitters: EmitterSlot[] = [];
  const cards: CardSlot[] = [];
  const jumpArcs: JumpArc[] = Array.from({ length: MAX_JUMPS }, () => ({
    from: new THREE.Vector3(),
    to: new THREE.Vector3(),
    color: new THREE.Color("#ff7ad9"),
    age: 0,
    active: false,
  }));

  let jumpCursor = 0;
  let rippleCursor = 0;
  let smoothEnergy = 0.4;
  let lastSessionHash = "";
  let lastHistoryAt = -1;
  let lastActionSeq = 0;
  let seededCards = false;

  const emitterBySession = new Map<string, number>();
  const cardXTargets = new Float32Array(CARD_COUNT);
  const cardZTargets = new Float32Array(CARD_COUNT);
  const scratchMatrix = new THREE.Matrix4();
  const scratchPos = new THREE.Vector3();
  const scratchQuat = new THREE.Quaternion();
  const scratchScale = new THREE.Vector3(1, 1, 1);
  const scratchEuler = new THREE.Euler();

  const anchorPool: HeroAnchor[] = Array.from({ length: MAX_ANCHORS }, (_, i) => ({
    id: `cascade-anchor-${i}`,
    position: new THREE.Vector3(),
    label: "",
    sub: undefined,
    tone: "primary",
  }));
  const anchorEmitterIndices = new Int8Array(MAX_ANCHORS).fill(-1);
  let activeAnchorCount = 0;

  function applyQuality(q: QualityTier): void {
    const scale = TIER_SCALE[q] ?? 1;
    if (strands) {
      const count = Math.max(200, Math.round(MAX_STRANDS * scale));
      strands.geometry.setDrawRange(0, count * STRAND_SEGS * 2);
      strands.material.uniforms.uDensityComp.value = Math.min(1.38, Math.max(1.0, Math.pow(scale, -0.32)));
    }
    if (terrain) {
      terrain.sparkGeo.setDrawRange(0, Math.max(400, Math.round(MAX_SPARKLES * scale)));
    }
  }

  function layoutCardSlots(): void {
    for (let i = 0; i < CARD_COUNT; i++) {
      const norm = (i / (CARD_COUNT - 1)) * 2 - 1;
      cardXTargets[i] = norm * (CARD_SPACING * (CARD_COUNT - 1) * 0.5);
      cardZTargets[i] = -0.05 + norm * norm * 0.36;
    }
  }

  function updateCardLabels(slotIdx: number): void {
    if (!ctxRef || !cardLabelGroup) return;
    const card = cards[slotIdx];
    const hash = `${card.action}|${card.sessionTitle}|${card.warn ? 1 : 0}|${card.emitterIdx}`;
    if (hash === card.labelHash) return;
    card.labelHash = hash;

    if (card.actionSprite) {
      cardLabelGroup.remove(card.actionSprite);
      ctxRef.text.dispose(card.actionSprite);
      card.actionSprite = null;
    }
    if (card.subSprite) {
      cardLabelGroup.remove(card.subSprite);
      ctxRef.text.dispose(card.subSprite);
      card.subSprite = null;
    }

    card.actionSprite = ctxRef.text.make(truncateText(card.action, 12).toUpperCase(), {
      size: 0.082,
      color: card.warn ? "#ffc658" : "#f0edf6",
      hud: true,
      weight: 600,
    });
    card.actionSprite.renderOrder = 5;
    cardLabelGroup.add(card.actionSprite);

    card.subSprite = ctxRef.text.make(truncateText(card.sessionTitle, 12).toUpperCase(), {
      size: 0.064,
      color: EMITTER_HEX[card.emitterIdx % EMITTER_HEX.length],
      hud: true,
      weight: 500,
    });
    card.subSprite.renderOrder = 5;
    cardLabelGroup.add(card.subSprite);
  }

  function pushCardAction(sessionId: string, action: string, title: string, emitterIdx: number, warn: boolean): void {
    if (cards.length < CARD_COUNT) return;
    // Shift cards left; recycle the leftmost sprites cleanly.
    const oldest = cards[0];
    if (oldest.actionSprite && ctxRef && cardLabelGroup) {
      cardLabelGroup.remove(oldest.actionSprite);
      ctxRef.text.dispose(oldest.actionSprite);
      oldest.actionSprite = null;
    }
    if (oldest.subSprite && ctxRef && cardLabelGroup) {
      cardLabelGroup.remove(oldest.subSprite);
      ctxRef.text.dispose(oldest.subSprite);
      oldest.subSprite = null;
    }

    for (let i = 0; i < CARD_COUNT - 1; i++) {
      cards[i] = cards[i + 1];
      cards[i].slideOffset = CARD_SPACING;
    }
    lastActionSeq++;
    const fresh: CardSlot = {
      id: `card-${lastActionSeq}`,
      sessionId,
      action,
      sessionTitle: title,
      fill: Math.min(1, 0.45 + ((lastActionSeq * 37) % 55) / 100),
      flash: 1.0,
      warn,
      emitterIdx: emitterIdx % MAX_EMITTERS,
      slideOffset: CARD_SPACING * 1.45,
      labelHash: "",
      actionSprite: null,
      subSprite: null,
    };
    cards[CARD_COUNT - 1] = fresh;
    updateCardLabels(CARD_COUNT - 1);

    // Fire the feeding emitter beam brightly.
    const em = emitters[fresh.emitterIdx];
    if (em) em.boost = 1.0;

    // Pulse the matching terrain hotspot under the newest card.
    if (terrain) {
      (terrain.material.uniforms.uSpotPulse.value as Float32Array)[CARD_COUNT - 1] = 1.0;
    }
  }

  function triggerRipple(sessionId: string): void {
    if (!terrain) return;
    const idx = rippleCursor % MAX_RIPPLES;
    rippleCursor++;
    const emIdx = emitterBySession.get(sessionId) ?? (idx % MAX_EMITTERS);
    const cardIdx = cards.findIndex((c) => c.sessionId === sessionId);
    const x = cardIdx >= 0 ? cardXTargets[cardIdx] : ((emIdx / Math.max(MAX_EMITTERS - 1, 1)) * 2 - 1) * 2.8;
    const z = cardIdx >= 0 ? cardZTargets[cardIdx] - 0.15 : -0.45;
    (terrain.material.uniforms.uRipplePos.value as THREE.Vector2[])[idx].set(x, z);
    (terrain.material.uniforms.uRippleAge.value as Float32Array)[idx] = 0;
    (terrain.material.uniforms.uRippleColor.value as THREE.Color[])[idx].copy(EMITTER_COLORS[emIdx % EMITTER_COLORS.length]);
    if (cardIdx >= 0) {
      (terrain.material.uniforms.uSpotPulse.value as Float32Array)[cardIdx] = 1.25;
    }
    if (emitters[emIdx]) emitters[emIdx].boost = Math.max(emitters[emIdx].boost, 0.9);
  }

  function triggerJump(fromId: string, toId: string): void {
    const fi = emitterBySession.get(fromId);
    const ti = emitterBySession.get(toId);
    const eFrom = emitters[fi !== undefined ? fi : 0];
    const eTo = emitters[ti !== undefined ? ti : 1 % emitters.length];
    if (!eFrom || !eTo || eFrom === eTo) return;

    const arc = jumpArcs[jumpCursor % MAX_JUMPS];
    jumpCursor++;
    arc.from.copy(eFrom.pos);
    arc.to.copy(eTo.pos);
    arc.color.copy(EMITTER_COLORS[(fi ?? 0) % EMITTER_COLORS.length]);
    arc.age = 0;
    arc.active = true;
    eFrom.boost = Math.max(eFrom.boost, 0.85);
    eTo.boost = Math.max(eTo.boost, 0.7);
  }

  function uploadHeightfield(signals: HudSignals): void {
    if (!terrain) return;
    if (signals.at === lastHistoryAt) return;
    lastHistoryAt = signals.at;

    const data = terrain.heightData;
    const sessions = signals.sessions;
    const sCount = sessions.length;

    // Populate height texture rows from real 60-bucket session histories, smoothed.
    for (let row = 0; row < HEIGHT_H; row++) {
      const s = sCount > 0 ? sessions[row % sCount] : null;
      const hist = s?.history ?? [];
      for (let col = 0; col < HEIGHT_W; col++) {
        let val = 0;
        if (hist.length > 0) {
          const i0 = Math.min(hist.length - 1, Math.max(0, col - 1));
          const i1 = Math.min(hist.length - 1, col);
          const i2 = Math.min(hist.length - 1, col + 1);
          val = hist[i0] * 0.25 + hist[i1] * 0.5 + hist[i2] * 0.25;
        } else {
          // Minimal calm baseline when no sessions exist yet.
          val = 0.08 + 0.04 * Math.sin(col * 0.2 + row * 0.7);
        }
        // Gentle bell envelope across rows so foreground/background slope cleanly.
        const env = Math.sin(((row + 0.5) / HEIGHT_H) * Math.PI);
        const byte = Math.round(clamp01(val * (0.42 + 0.58 * env)) * 255);
        const ptr = (row * HEIGHT_W + col) * 4;
        data[ptr] = byte;
        data[ptr + 1] = byte;
        data[ptr + 2] = byte;
        data[ptr + 3] = 255;
      }
    }
    terrain.heightTex.needsUpdate = true;
  }

  function syncEmittersAndCards(signals: HudSignals): void {
    let hash = `${signals.counts.working}|${signals.counts.blocked}|${signals.counts.total}`;
    for (let i = 0; i < signals.sessions.length && i < 12; i++) {
      const s = signals.sessions[i];
      // Bucket bytesPerSec coarsely so OffscreenCanvas probe sprites don't churn every 250ms tick.
      hash += `;${s.id}:${s.state}:${Math.round(s.bytesPerSec / 8192)}:${s.lastAction ?? ""}`;
    }
    if (hash === lastSessionHash) return;
    lastSessionHash = hash;

    const ranked = signals.sessions
      .filter((s) => s.state !== "exited")
      .slice()
      .sort((a, b) => {
        const sc = (s: HudSession) =>
          s.state === "working" ? 4 : s.state === "blocked" ? 3 : s.isActive ? 2 : s.state === "idle" ? 1 : 0;
        return sc(b) - sc(a) || b.bytesPerSec - a.bytesPerSec;
      })
      .slice(0, MAX_EMITTERS);

    const visibleCount = Math.max(MIN_EMITTERS, Math.min(MAX_EMITTERS, ranked.length || MIN_EMITTERS));
    emitterBySession.clear();

    for (let i = 0; i < MAX_EMITTERS; i++) {
      const em = emitters[i];
      const s = ranked[i];
      if (s) {
        emitterBySession.set(s.id, i);
        em.sessionId = s.id;
        em.title = truncateText(s.title || s.id, 14).toUpperCase();
        em.bytesPerSec = s.bytesPerSec;
        em.state = s.state;
        em.active = s.state === "working" ? 1.0 : s.state === "blocked" ? 0.92 : s.state === "idle" ? 0.65 : 0.35;
      } else if (i < visibleCount) {
        em.sessionId = null;
        em.title = `RELAY 0${i + 1}`;
        em.bytesPerSec = 0;
        em.state = "sleeping";
        em.active = 0.28;
      } else {
        em.sessionId = null;
        em.title = "";
        em.bytesPerSec = 0;
        em.state = "sleeping";
        em.active = 0.0;
      }

      em.group.visible = em.active > 0.02;
      em.wireMat.opacity = 0.25 + em.active * 0.55;
      em.coreMat.opacity = 0.14 + em.active * 0.32;

      const labelText = em.sessionId
        ? `${em.title} · ${formatBytesPerSec(em.bytesPerSec)}`
        : `${em.title} · STANDBY`;
      if (labelText !== em.labelHash && ctxRef) {
        em.labelHash = labelText;
        if (em.labelSprite) {
          em.group.remove(em.labelSprite);
          ctxRef.text.dispose(em.labelSprite);
          em.labelSprite = null;
        }
        if (em.active > 0.02) {
          em.labelSprite = ctxRef.text.make(labelText, {
            size: 0.088,
            color: em.state === "blocked" ? "#ffc658" : EMITTER_HEX[i % EMITTER_HEX.length],
            background: "rgba(6,7,10,0.62)",
            hud: true,
            weight: 600,
          });
          em.labelSprite.position.set(0, 0.36, 0);
          em.labelSprite.renderOrder = 5;
          em.group.add(em.labelSprite);
        }
      }
    }

    // Seed initial 8 cards from real session actions so the row feels rich on frame 1.
    if (!seededCards && ranked.length > 0) {
      seededCards = true;
      for (let i = 0; i < CARD_COUNT; i++) {
        const s = ranked[i % ranked.length];
        const card = cards[i];
        card.sessionId = s.id;
        card.emitterIdx = i % ranked.length;
        card.action = s.lastAction || s.taskTitle || `${s.agent.toUpperCase()} · ${s.state.toUpperCase()}`;
        card.sessionTitle = s.title || s.id;
        card.fill = clamp01(Math.log10(s.bytesPerSec + 10) / 4.8);
        card.warn = s.state === "blocked";
        card.flash = s.isActive ? 0.55 : 0.15;
        updateCardLabels(i);
      }
    }

    // Refresh up to 4 well-separated anchors: top emitters with horizontal spacing + newest card.
    const usedSlots: number[] = [];
    let aIdx = 0;
    for (let i = 0; i < ranked.length && aIdx < 3; i++) {
      const s = ranked[i];
      const slotX = emitters[i].basePos.x;
      if (usedSlots.some((x) => Math.abs(x - slotX) < 1.85)) continue;
      usedSlots.push(slotX);
      const a = anchorPool[aIdx++];
      a.id = `cascade-em-${s.id}`;
      a.label = `${truncateText(s.title || s.id, 14).toUpperCase()} · ${s.state.toUpperCase()}`;
      a.sub = `${formatBytesPerSec(s.bytesPerSec)}${s.lastAction ? ` · ${truncateText(s.lastAction, 18)}` : ""}`;
      a.tone = s.state === "blocked" ? "warn" : s.isActive ? "accent" : "primary";
      anchorEmitterIndices[aIdx - 1] = i;
    }
    const newest = cards[CARD_COUNT - 1];
    if (newest && aIdx < MAX_ANCHORS) {
      const a = anchorPool[aIdx++];
      a.id = `cascade-card-${newest.id}`;
      a.label = truncateText(newest.action, 18).toUpperCase();
      a.sub = truncateText(newest.sessionTitle, 18).toUpperCase();
      a.tone = newest.warn ? "warn" : "accent";
      anchorEmitterIndices[aIdx - 1] = -1;
    }
    activeAnchorCount = aIdx;
  }

  return {
    id: "cascade",
    title: "SIGNAL CASCADE",
    palette: PALETTE,

    init(ctx) {
      ctxRef = ctx;
      camera = ctx.camera;

      layoutCardSlots();

      emitterGroup = new THREE.Group();
      cardLabelGroup = new THREE.Group();
      ctx.scene.add(emitterGroup);

      // Build 7 floating sculpted wireframe probes staggered closely across upper frame.
      for (let i = 0; i < MAX_EMITTERS; i++) {
        const norm = (i / (MAX_EMITTERS - 1)) * 2 - 1;
        const baseX = norm * 3.15;
        const baseY = 1.38 + Math.cos(norm * Math.PI * 0.72) * 0.28 + (i % 2 === 0 ? 0.12 : -0.16);
        const baseZ = -0.25 + (i % 3 - 1) * 0.36;

        const group = new THREE.Group();
        group.position.set(baseX, baseY, baseZ);

        const geo = createProbeGeometry(i);
        probeGeos.push(geo);
        const wireMat = new THREE.LineBasicMaterial({
          color: EMITTER_COLORS[i],
          transparent: true,
          opacity: 0.72,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const wire = new THREE.LineSegments(geo, wireMat);
        group.add(wire);

        const coreMat = new THREE.MeshBasicMaterial({
          color: EMITTER_COLORS[i],
          transparent: true,
          opacity: 0.35,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const coreMesh = new THREE.Mesh(coreGeo, coreMat);
        group.add(coreMesh);

        const beaconMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color("#ffffff"),
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
        beaconMesh.position.set(0, -0.24, 0);
        group.add(beaconMesh);

        emitterGroup.add(group);
        emitters.push({
          sessionId: null,
          title: "",
          bytesPerSec: 0,
          state: "sleeping",
          basePos: new THREE.Vector3(baseX, baseY, baseZ),
          pos: new THREE.Vector3(baseX, baseY, baseZ),
          boost: 0,
          active: 0,
          group,
          wireMat,
          coreMesh,
          coreMat,
          beaconMesh,
          beaconMat,
          labelSprite: null,
          labelHash: "",
        });
      }

      // Initialize 8 decision cards.
      for (let i = 0; i < CARD_COUNT; i++) {
        cards.push({
          id: `init-${i}`,
          sessionId: "",
          action: "STANDBY",
          sessionTitle: "VELOX",
          fill: 0.25 + (i % 4) * 0.14,
          flash: 0,
          warn: false,
          emitterIdx: i % MAX_EMITTERS,
          slideOffset: 0,
          labelHash: "",
          actionSprite: null,
          subSprite: null,
        });
      }

      strands = buildStrandSystem();
      jumps = buildJumpSystem();
      deck = buildCardDeck();
      terrain = buildTerrain(ctx.dpr);

      ctx.scene.add(terrain.mesh);
      ctx.scene.add(terrain.sparkles);
      ctx.scene.add(strands.object);
      ctx.scene.add(deck.dropLines);
      ctx.scene.add(deck.object);
      ctx.scene.add(cardLabelGroup);
      ctx.scene.add(jumps.object);

      // Subtle foreground parallax motes crossing near the lens.
      const fgRng = createRng(0x91c0de);
      const fgPos = new Float32Array(MAX_FG_MOTES * 3);
      const fgSeed = new Float32Array(MAX_FG_MOTES);
      for (let i = 0; i < MAX_FG_MOTES; i++) {
        fgPos[i * 3] = (fgRng() - 0.5) * 8.6;
        fgPos[i * 3 + 1] = (fgRng() - 0.5) * 4.2;
        fgPos[i * 3 + 2] = 1.4 + fgRng() * 2.6;
        fgSeed[i] = fgRng();
      }
      fgMoteGeo = new THREE.BufferGeometry();
      fgMoteGeo.setAttribute("position", new THREE.BufferAttribute(fgPos, 3));
      fgMoteGeo.setAttribute("aSeed", new THREE.BufferAttribute(fgSeed, 1));
      fgMoteMat = new THREE.ShaderMaterial({
        vertexShader: /* glsl */ `
          attribute float aSeed;
          uniform float uTime;
          uniform float uDpr;
          varying float vAlpha;
          varying float vHue;
          void main() {
            vec3 p = position;
            p.x += sin(uTime * 0.25 + aSeed * 12.56) * 0.22;
            p.y += mod(uTime * (0.06 + aSeed * 0.08) + aSeed * 4.2, 4.2) - 2.1;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_PointSize = clamp((0.8 + aSeed * 1.4) * uDpr * 9.0 / max(-mv.z, 1.0), 1.0, 5.0);
            vAlpha = 0.14 + 0.18 * sin(uTime * 2.2 + aSeed * 31.0);
            vHue = aSeed;
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vAlpha;
          varying float vHue;
          void main() {
            vec2 u = gl_PointCoord - 0.5;
            float d = length(u);
            if (d > 0.5) discard;
            vec3 c = mix(vec3(1.0, 0.52, 0.86), vec3(0.54, 1.0, 0.78), step(0.4, vHue));
            c = mix(c, vec3(1.0, 0.88, 0.52), step(0.75, vHue));
            gl_FragColor = vec4(c, exp(-d * d * 24.0) * vAlpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 }, uDpr: { value: ctx.dpr } },
      });
      fgMotes = new THREE.Points(fgMoteGeo, fgMoteMat);
      fgMotes.frustumCulled = false;
      ctx.scene.add(fgMotes);

      // Extra side micro-labels tucked cleanly inside close viewport edges.
      const microSpecs: Array<[string, number, number, number, string]> = [
        ["INGEST · STRANDS", -2.95, 0.68, 0.45, "#ff7ad9"],
        ["DECK · 8 SLOTS", -2.95, -0.02, 0.45, "#80f0ff"],
        ["TOPO · HISTORY 60B", -2.85, -1.22, 0.72, "#ffe27a"],
        ["ROUTING · LIVE", 2.95, 0.68, 0.45, "#7dffb0"],
        ["DISPATCH · READY", 2.95, -0.02, 0.45, "#ffb38a"],
        ["HOTSPOTS · ACTIVE", 2.85, -1.22, 0.72, "#b388ff"],
      ];
      for (let i = 0; i < microSpecs.length; i++) {
        const [txt, x, y, z, col] = microSpecs[i];
        const sp = ctx.text.make(txt, { size: 0.062, color: col, background: "rgba(6,7,10,0.74)", hud: true, weight: 600 });
        sp.position.set(x, y, z);
        sp.renderOrder = 5;
        ctx.scene.add(sp);
        microSprites.push(sp);
      }

      // Optional round-2 in-world 3D panels positioned cleanly inside viewport flanks.
      if (ctx.panels) {
        const pLeft = ctx.panels.make({
          title: "SIGNAL FLOW",
          rows: [["WORKING", "—"], ["BLOCKED", "—"], ["THROUGHPUT", "—"], ["LINKS", "—"]],
          meter: 0.4,
          spark: [0.2, 0.4, 0.6, 0.5],
          accent: PALETTE.primary,
          width: 1.02,
        });
        pLeft.object.position.set(-2.92, 0.28, 0.68);
        pLeft.object.rotation.y = 0.22;
        pLeft.object.renderOrder = 4;
        ctx.scene.add(pLeft.object);
        panelHandles.push(pLeft);

        const pRight = ctx.panels.make({
          title: "DISPATCH METRICS",
          rows: [["TOKENS/MIN", "—"], ["TURNS", "—"], ["P50 TURN", "—"], ["CACHE HIT", "—"]],
          meter: 0.5,
          spark: [0.3, 0.5, 0.4, 0.7],
          accent: PALETTE.secondary,
          width: 1.02,
        });
        pRight.object.position.set(2.92, 0.28, 0.68);
        pRight.object.rotation.y = -0.22;
        pRight.object.renderOrder = 4;
        ctx.scene.add(pRight.object);
        panelHandles.push(pRight);
      }

      camera.fov = 48;
      camera.near = 0.1;
      camera.far = 45;
      camera.position.set(0, 0.92, 5.45);
      camera.lookAt(0, -0.08, -0.15);
      camera.updateProjectionMatrix();

      applyQuality(ctx.quality);
    },

    update(t, dt, signals) {
      if (!camera || !strands || !jumps || !deck || !terrain) return;

      syncEmittersAndCards(signals);
      uploadHeightfield(signals);

      const total = Math.max(signals.counts.total, 1);
      const workingRatio = clamp01(signals.counts.working / total);
      smoothEnergy += (0.28 + workingRatio * 0.65 - smoothEnergy) * (1 - Math.exp(-dt * 2.5));

      // Animate floating emitter probes and push positions into strand uniforms.
      const emPosArr = strands.material.uniforms.uEmitterPos.value as THREE.Vector3[];
      const emActiveArr = strands.material.uniforms.uEmitterActive.value as Float32Array;
      const emBoostArr = strands.material.uniforms.uEmitterBoost.value as Float32Array;
      for (let i = 0; i < MAX_EMITTERS; i++) {
        const em = emitters[i];
        em.boost *= Math.exp(-dt * 2.1);
        const bobY = Math.sin(t * (0.65 + i * 0.08) + i * 1.4) * 0.08;
        const driftX = Math.cos(t * 0.32 + i * 1.1) * 0.05;
        em.pos.set(em.basePos.x + driftX, em.basePos.y + bobY, em.basePos.z);
        em.group.position.copy(em.pos);
        em.group.rotation.y = t * (0.22 + (i % 3) * 0.1) + i * 0.9;
        em.group.rotation.z = Math.sin(t * 0.45 + i) * 0.08;

        // Blinking status beacon light underneath nozzle.
        const blink = em.state === "blocked"
          ? 0.5 + 0.5 * Math.sin(t * 9.5 + i)
          : em.state === "working"
            ? 0.55 + 0.45 * Math.sin(t * 4.2 + i * 1.7)
            : 0.25 + 0.18 * Math.sin(t * 1.4 + i);
        em.beaconMat.color.set(em.state === "blocked" ? "#ffb020" : EMITTER_HEX[i % EMITTER_HEX.length]);
        em.beaconMat.opacity = clamp01(blink + em.boost * 0.5);
        const sc = 0.8 + blink * 0.45 + em.boost * 0.6;
        em.beaconMesh.scale.set(sc, sc, sc);

        emPosArr[i].set(em.pos.x, em.pos.y - 0.24, em.pos.z);
        emActiveArr[i] = em.active;
        emBoostArr[i] = em.boost;
      }

      // Push card targets into strands + animate deck slide/flash/drop lines.
      const sCardX = strands.material.uniforms.uCardX.value as Float32Array;
      const sCardZ = strands.material.uniforms.uCardZ.value as Float32Array;
      const meta = deck.metaAttr.array as Float32Array;
      const colAttr = deck.colorAttr.array as Float32Array;
      const spotXZ = terrain.material.uniforms.uSpotXZ.value as THREE.Vector2[];
      const spotCol = terrain.material.uniforms.uSpotColor.value as THREE.Color[];
      const spotPulse = terrain.material.uniforms.uSpotPulse.value as Float32Array;

      for (let i = 0; i < CARD_COUNT; i++) {
        const card = cards[i];
        card.slideOffset *= Math.exp(-dt * 6.5);
        card.flash *= Math.exp(-dt * 2.2);
        spotPulse[i] *= Math.exp(-dt * 1.8);

        const cx = cardXTargets[i] + card.slideOffset;
        const cz = cardZTargets[i];
        const yaw = -((i / (CARD_COUNT - 1)) * 2 - 1) * 0.11;
        scratchPos.set(cx, CARD_ROW_Y, cz);
        scratchEuler.set(0, yaw, 0);
        scratchQuat.setFromEuler(scratchEuler);
        scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
        deck.object.setMatrixAt(i, scratchMatrix);

        const emCol = EMITTER_COLORS[card.emitterIdx % EMITTER_COLORS.length];
        meta[i * 4] = card.fill;
        meta[i * 4 + 1] = card.flash;
        meta[i * 4 + 2] = card.warn ? 1 : 0;
        meta[i * 4 + 3] = i * 0.37;
        colAttr[i * 3] = emCol.r;
        colAttr[i * 3 + 1] = emCol.g;
        colAttr[i * 3 + 2] = emCol.b;

        if (card.actionSprite) {
          card.actionSprite.position.set(cx, CARD_ROW_Y + 0.12, cz + 0.04);
        }
        if (card.subSprite) {
          card.subSprite.position.set(cx, CARD_ROW_Y - 0.18, cz + 0.04);
        }

        sCardX[i] = cx;
        sCardZ[i] = cz;
        spotXZ[i].set(cx, cz - 0.15);
        spotCol[i].copy(card.warn ? WARN_COLOR : emCol);

        // Update vertical drop light beam from card bottom to terrain hotspot.
        const pOff = i * 6;
        const cOff = i * 8;
        deck.dropPos[pOff] = cx;
        deck.dropPos[pOff + 1] = CARD_ROW_Y - CARD_H * 0.5;
        deck.dropPos[pOff + 2] = cz;
        deck.dropPos[pOff + 3] = cx;
        deck.dropPos[pOff + 4] = TERRAIN_Y + 0.15;
        deck.dropPos[pOff + 5] = cz - 0.15;

        const r = card.warn ? 1.0 : emCol.r;
        const g = card.warn ? 0.62 : emCol.g;
        const b = card.warn ? 0.16 : emCol.b;
        const aTop = 0.25 + card.flash * 0.55;
        const aBot = 0.55 + spotPulse[i] * 0.65;
        deck.dropCol[cOff] = r;
        deck.dropCol[cOff + 1] = g;
        deck.dropCol[cOff + 2] = b;
        deck.dropCol[cOff + 3] = aTop;
        deck.dropCol[cOff + 4] = r * 1.15;
        deck.dropCol[cOff + 5] = g * 1.15;
        deck.dropCol[cOff + 6] = b * 1.15;
        deck.dropCol[cOff + 7] = aBot;
      }

      deck.object.instanceMatrix.needsUpdate = true;
      deck.metaAttr.needsUpdate = true;
      deck.colorAttr.needsUpdate = true;
      deck.material.uniforms.uTime.value = t;
      deck.dropGeo.attributes.position.needsUpdate = true;
      deck.dropGeo.attributes.aColor.needsUpdate = true;

      // Update emitter-to-emitter message jump arcs.
      let jVert = 0;
      const jp = jumps.positions;
      const jc = jumps.colors;
      for (let i = 0; i < MAX_JUMPS; i++) {
        const arc = jumpArcs[i];
        if (!arc.active) continue;
        arc.age += dt * 1.1;
        if (arc.age >= 1) {
          arc.active = false;
          continue;
        }
        const env = Math.sin(arc.age * Math.PI);
        const mx = (arc.from.x + arc.to.x) * 0.5;
        const my = Math.max(arc.from.y, arc.to.y) + 0.85;
        const mz = (arc.from.z + arc.to.z) * 0.5;
        for (let s = 0; s < JUMP_SEGS; s++) {
          const u0 = s / JUMP_SEGS;
          const u1 = (s + 1) / JUMP_SEGS;
          const head = arc.age;
          const trail0 = Math.max(0, 1 - Math.abs(u0 - head) * 3.8);
          const trail1 = Math.max(0, 1 - Math.abs(u1 - head) * 3.8);
          const it0 = 1 - u0;
          const it1 = 1 - u1;
          const pOff = jVert * 3;
          const cOff = jVert * 4;
          jp[pOff] = it0 * it0 * arc.from.x + 2 * it0 * u0 * mx + u0 * u0 * arc.to.x;
          jp[pOff + 1] = it0 * it0 * arc.from.y + 2 * it0 * u0 * my + u0 * u0 * arc.to.y;
          jp[pOff + 2] = it0 * it0 * arc.from.z + 2 * it0 * u0 * mz + u0 * u0 * arc.to.z;
          jc[cOff] = arc.color.r * 1.3;
          jc[cOff + 1] = arc.color.g * 1.3;
          jc[cOff + 2] = arc.color.b * 1.3;
          jc[cOff + 3] = (0.18 + trail0 * 0.82) * env;

          jp[pOff + 3] = it1 * it1 * arc.from.x + 2 * it1 * u1 * mx + u1 * u1 * arc.to.x;
          jp[pOff + 4] = it1 * it1 * arc.from.y + 2 * it1 * u1 * my + u1 * u1 * arc.to.y;
          jp[pOff + 5] = it1 * it1 * arc.from.z + 2 * it1 * u1 * mz + u1 * u1 * arc.to.z;
          jc[cOff + 4] = arc.color.r * 1.3;
          jc[cOff + 5] = arc.color.g * 1.3;
          jc[cOff + 6] = arc.color.b * 1.3;
          jc[cOff + 7] = (0.18 + trail1 * 0.82) * env;
          jVert += 2;
        }
      }
      jumps.object.visible = jVert > 0;
      if (jVert > 0) {
        jumps.geometry.setDrawRange(0, jVert);
        jumps.geometry.attributes.position.needsUpdate = true;
        jumps.geometry.attributes.aColor.needsUpdate = true;
      }

      // Update terrain ripples + uniform clocks.
      let hasRipples = 0;
      const rAges = terrain.material.uniforms.uRippleAge.value as Float32Array;
      for (let i = 0; i < MAX_RIPPLES; i++) {
        if (rAges[i] >= 0) {
          rAges[i] += dt * 0.65;
          if (rAges[i] >= 1) rAges[i] = -1;
          else hasRipples = 1;
        }
      }
      terrain.material.uniforms.uHasRipples.value = hasRipples;
      terrain.material.uniforms.uTime.value = t;
      terrain.sparkMat.uniforms.uTime.value = t;
      strands.material.uniforms.uTime.value = t;
      strands.material.uniforms.uEnergy.value = smoothEnergy;
      if (fgMoteMat) fgMoteMat.uniforms.uTime.value = t;

      // Update optional round-2 3D panels at ~1 Hz.
      if (panelHandles.length > 0 && (lastPanelUpdateAt < 0 || t - lastPanelUpdateAt >= 1.0)) {
        lastPanelUpdateAt = t;
        const activeS = signals.sessions.find((s) => s.isActive) ?? signals.sessions[0];
        const hist = activeS?.history ?? [];
        const tpNorm = clamp01(Math.log10(signals.totals.bytesPerSec + 10) / 5.5);
        panelHandles[0].update({
          title: "SIGNAL FLOW",
          rows: [
            ["WORKING", `${signals.counts.working} / ${signals.counts.total}`],
            ["BLOCKED", `${signals.counts.blocked}`],
            ["RATE", formatBytesPerSec(signals.totals.bytesPerSec)],
            ["LINKS", `${signals.links.length}`],
          ],
          meter: tpNorm,
          spark: hist.slice(-16),
          accent: signals.counts.blocked > 0 ? "#ffb020" : PALETTE.primary,
          width: 1.02,
        });
        panelHandles[1]?.update({
          title: "DISPATCH METRICS",
          rows: [
            ["TOK/MIN", `${Math.round(signals.totals.tokensOutPerMin)}`],
            ["TURNS", `${signals.totals.turnsToday}`],
            ["P50 TURN", signals.totals.p50TurnMs != null ? `${Math.round(signals.totals.p50TurnMs)} MS` : "—"],
            ["CACHE", signals.totals.cacheHitPct != null ? `${Math.round(signals.totals.cacheHitPct * 100)}%` : "—"],
          ],
          meter: clamp01((signals.totals.cacheHitPct ?? workingRatio)),
          spark: hist.slice(-16),
          accent: PALETTE.secondary,
          width: 1.02,
        });
      }

      // Update anchor positions live using exact non-overlapping slot indices.
      for (let i = 0; i < activeAnchorCount; i++) {
        const slot = anchorEmitterIndices[i];
        if (slot >= 0 && slot < emitters.length) {
          anchorPool[i].position.set(emitters[slot].pos.x, emitters[slot].pos.y + 0.10, emitters[slot].pos.z);
        } else {
          const newestIdx = CARD_COUNT - 1;
          anchorPool[i].position.set(cardXTargets[newestIdx] + cards[newestIdx].slideOffset, CARD_ROW_Y + 0.22, cardZTargets[newestIdx]);
        }
      }

      // Close cinematic high-angle camera filling ~85% of viewport with faster ~3.2s sway/push cadence.
      const pushIn = Math.sin(t * 0.42) * 0.24 + Math.sin(t * 1.05) * 0.10;
      camera.position.set(
        Math.sin(t * 0.34) * 0.34,
        0.92 + Math.cos(t * 0.48) * 0.12,
        5.45 - pushIn,
      );
      camera.lookAt(Math.sin(t * 0.24) * 0.08, -0.08, -0.15);
    },

    onEvent(event: HudEvent) {
      if (event.kind === "action") {
        const emIdx = emitterBySession.get(event.sessionId) ?? 0;
        const em = emitters[emIdx];
        const title = em?.title || event.sessionId;
        pushCardAction(event.sessionId, event.text, title, emIdx, em?.state === "blocked");
      } else if (event.kind === "turn-complete") {
        triggerRipple(event.sessionId);
      } else if (event.kind === "message") {
        triggerJump(event.from, event.to);
      } else if (event.kind === "blocked") {
        const emIdx = emitterBySession.get(event.sessionId);
        if (emIdx !== undefined) {
          emitters[emIdx].boost = 1.0;
          triggerRipple(event.sessionId);
        }
      }
    },

    anchors(): HeroAnchor[] {
      return anchorPool.slice(0, activeAnchorCount);
    },

    setQuality(q: QualityTier) {
      applyQuality(q);
    },

    resize() {
      if (terrain && ctxRef) {
        terrain.sparkMat.uniforms.uDpr.value = ctxRef.dpr;
      }
      if (fgMoteMat && ctxRef) {
        fgMoteMat.uniforms.uDpr.value = ctxRef.dpr;
      }
    },

    focus(): HeroFocus {
      return focusObj;
    },

    dispose() {
      if (ctxRef) {
        for (let i = 0; i < microSprites.length; i++) ctxRef.text.dispose(microSprites[i]);
        microSprites.length = 0;
        for (let i = 0; i < emitters.length; i++) {
          const em = emitters[i];
          if (em.labelSprite) ctxRef.text.dispose(em.labelSprite);
          em.wireMat.dispose();
          em.coreMat.dispose();
          em.beaconMat.dispose();
        }
        for (let i = 0; i < cards.length; i++) {
          const c = cards[i];
          if (c.actionSprite) ctxRef.text.dispose(c.actionSprite);
          if (c.subSprite) ctxRef.text.dispose(c.subSprite);
        }
      }
      for (let i = 0; i < probeGeos.length; i++) probeGeos[i].dispose();
      probeGeos.length = 0;
      coreGeo.dispose();
      beaconGeo.dispose();
      strands?.geometry.dispose();
      strands?.material.dispose();
      jumps?.geometry.dispose();
      jumps?.material.dispose();
      deck?.geometry.dispose();
      deck?.material.dispose();
      deck?.dropGeo.dispose();
      deck?.dropMat.dispose();
      terrain?.heightTex.dispose();
      terrain?.geometry.dispose();
      terrain?.material.dispose();
      terrain?.sparkGeo.dispose();
      terrain?.sparkMat.dispose();
      fgMoteGeo?.dispose();
      fgMoteMat?.dispose();
      for (let i = 0; i < panelHandles.length; i++) panelHandles[i].dispose();
      panelHandles.length = 0;
      fgMotes = null;
      fgMoteGeo = null;
      fgMoteMat = null;
      emitters.length = 0;
      cards.length = 0;
      ctxRef = null;
      camera = null;
      strands = null;
      jumps = null;
      deck = null;
      terrain = null;
      emitterGroup = null;
      cardLabelGroup = null;
    },
  };
};
