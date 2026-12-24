/**
 * GLSL shaders for the COST SPHERE hero scene: instanced monospace glyph shell,
 * double-rim dial bezel, exploding radial token/cost strands, curved interior orbital
 * arc ribbons, wispy concave filaments, overlapping wire spheres, and parallax dust.
 */
import { ATLAS_COLS, ATLAS_ROWS, SPHERE_CENTER_X, SPHERE_CENTER_Y, SPHERE_CENTER_Z, SPHERE_RADIUS } from "./geometry";

export const GLYPH_VERT = /* glsl */ `
  attribute vec4 aCellMeta; // x: colNorm, y: rowNorm, z: bandSeed, w: brightness
  attribute float aGlyphIdx;

  uniform float uTime;
  uniform float uEnergy;
  uniform float uBlockedRatio;
  uniform float uCostPulse;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float colNorm = aCellMeta.x;
    float rowNorm = aCellMeta.y;
    float seed = aCellMeta.z;
    float bri = aCellMeta.w;

    // Sample glyph tile from 16×4 OffscreenCanvas atlas (row 0 at top -> flip V).
    float gIdx = floor(aGlyphIdx + 0.5);
    float tileX = mod(gIdx, ${ATLAS_COLS.toFixed(1)});
    float tileY = floor(gIdx / ${ATLAS_COLS.toFixed(1)});
    float atlasU = (tileX + uv.x) / ${ATLAS_COLS.toFixed(1)};
    float atlasV = 1.0 - (tileY + (1.0 - uv.y)) / ${ATLAS_ROWS.toFixed(1)};
    vUv = vec2(atlasU, atlasV);

    // Scrolling column data wave sweeping vertically across latitude bands.
    float dir = seed < 0.5 ? 1.0 : -1.0;
    float scroll = fract(rowNorm + uTime * dir * (0.14 + uEnergy * 0.22) * (0.55 + seed * 0.9) + seed * 3.17);
    float wave = 0.52 + 0.48 * sin(scroll * 6.28318 * 2.0 + colNorm * 14.0);
    float tick = step(0.18, fract(sin(floor(uTime * 6.0 + seed * 40.0 + rowNorm * 19.0) * 12.9898) * 43758.5453));

    // Rim enhancement: right outer curved band gleams razor-bright silver-white.
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vec3 toCenter = normalize(worldPos.xyz - vec3(${SPHERE_CENTER_X.toFixed(2)}, ${SPHERE_CENTER_Y.toFixed(2)}, ${SPHERE_CENTER_Z.toFixed(2)}));
    float limb = smoothstep(0.10, 0.92, abs(toCenter.x));
    float frontFace = smoothstep(-0.45, 0.35, toCenter.z);

    // Color coding: crisp monochrome white/silver base, subtle phosphor green, sharp crimson blocked spikes.
    vec3 col = mix(vec3(0.68, 0.74, 0.72), vec3(0.96, 1.00, 0.98), limb * 0.72 + wave * 0.20);
    float isGreenBand = step(0.78, fract(seed * 13.7)) * (0.42 + 0.58 * uEnergy);
    float isRedBand = step(fract(seed * 23.3 + rowNorm * 0.4), uBlockedRatio * 0.48 + uCostPulse * 0.18) *
                      step(0.01, uBlockedRatio + uCostPulse);
    col = mix(col, vec3(0.24, 1.18, 0.48), isGreenBand * 0.72);
    col = mix(col, vec3(1.38, 0.12, 0.18), isRedBand * 0.90);

    vColor = col * (0.62 + uEnergy * 0.22 + uCostPulse * 0.22);
    vAlpha = clamp(bri * wave * (0.42 + 0.58 * tick) * (0.24 + limb * 0.72) * (0.26 + 0.74 * frontFace), 0.0, 0.94);

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

export const GLYPH_FRAG = /* glsl */ `
  uniform sampler2D uAtlas;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float g = texture2D(uAtlas, vUv).a;
    if (g < 0.08 || vAlpha < 0.03) discard;
    gl_FragColor = vec4(vColor, g * vAlpha);
  }
`;

export const RIM_VERT = /* glsl */ `
  attribute vec2 aRimMeta; // x: kind (0 bright, 1 secondary, 2 tick), y: u
  uniform float uTime;
  uniform float uEnergy;
  uniform float uCostPulse;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float kind = aRimMeta.x;
    float u = aRimMeta.y;
    float shimmer = 0.72 + 0.28 * sin(u * 26.0 - uTime * (2.6 + uEnergy * 3.0));
    vec3 col = kind < 0.5
      ? vec3(1.06, 1.12, 1.08)
      : kind < 1.5
        ? vec3(0.46, 0.74, 0.56)
        : vec3(0.84, 0.90, 0.86);
    col += vec3(0.35, 1.1, 0.55) * uCostPulse * 0.4;
    vColor = col;
    vAlpha = (kind < 0.5 ? 0.78 : kind < 1.5 ? 0.36 : 0.44) * shimmer;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const RIM_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.01) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

export const RAY_VERT = /* glsl */ `
  attribute vec4 aRayMeta; // x: endFlag (0 base, 1 tip), y: lenBase, z: speed, w: colorKind (0 white, 1 green, 2 red)

  uniform sampler2D uHistTex;
  uniform float uTime;
  uniform float uEnergy;
  uniform float uBlockedRatio;
  uniform float uCostPulse;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float phi = position.x;
    float bucket01 = position.y;
    float seed = position.z;

    float endFlag = aRayMeta.x;
    float lenBase = aRayMeta.y;
    float speed = aRayMeta.z;
    float colorKind = aRayMeta.w;

    float histVal = texture2D(uHistTex, vec2(bucket01, 0.5)).r;
    float wave = 0.62 + 0.38 * sin(uTime * speed * (1.8 + uEnergy * 2.2) + seed * 31.4);
    float burst = 1.0 + uCostPulse * 0.45 * (0.4 + seed * 0.6);

    // Anchor ray origins cleanly on the right curved sphere bezel and blast horizontally right.
    float cosP = cos(phi);
    float sinT = sin(1.38);
    float cosT = cos(1.38);
    vec3 origin = vec3(
      ${SPHERE_CENTER_X.toFixed(2)} + (${(SPHERE_RADIUS + 0.14).toFixed(2)}) * cosP * sinT,
      ${SPHERE_CENTER_Y.toFixed(2)} + (${(SPHERE_RADIUS + 0.14).toFixed(2)}) * sin(phi),
      ${SPHERE_CENTER_Z.toFixed(2)} + (${(SPHERE_RADIUS + 0.14).toFixed(2)}) * cosP * cosT + (seed - 0.5) * 0.38
    );

    float rayLen = lenBase * (0.42 + histVal * 0.95) * wave * burst * (0.78 + uEnergy * 0.35);
    vec3 dir = normalize(vec3(1.0, sin(phi) * 0.24 + (seed - 0.5) * 0.08, (seed - 0.5) * 0.22));
    vec3 worldPos = origin + dir * (endFlag * rayLen);

    // Color scheme straight from cost_sphere.png: razor-crisp white, phosphor green, crimson red against black void.
    vec3 col;
    if (colorKind > 1.5) {
      float redScale = clamp(0.55 + uBlockedRatio * 1.4, 0.55, 1.0);
      col = mix(vec3(0.92, 0.16, 0.20), vec3(1.38, 0.12, 0.16), redScale);
    } else if (colorKind > 0.5) {
      col = vec3(0.18, 1.08, 0.44);
    } else {
      col = vec3(0.84, 0.90, 0.86);
    }

    // Balanced crisp green/white/red burst strands visible against dark void without washing out panels.
    float fadeEnd = endFlag < 0.5 ? 0.76 : 0.04;
    float sparkle = 0.68 + 0.32 * sin(uTime * 8.0 * speed + seed * 50.0);

    vColor = col * (0.76 + uEnergy * 0.26 + histVal * 0.28);
    vAlpha = clamp(fadeEnd * sparkle * (0.22 + histVal * 0.30) * (colorKind > 1.5 ? (0.56 + uBlockedRatio * 0.52) : 0.74), 0.0, 0.52);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

export const RAY_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.01) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

export const RIBBON_VERT = /* glsl */ `
  attribute vec4 aArcMeta; // x: ribbonIdx, y: colorKind (0 white, 1 green, 2 red), z: speed, w: seed

  varying vec2 vUv;
  varying vec4 vMeta;

  void main() {
    vUv = uv;
    vMeta = aArcMeta;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const RIBBON_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uEnergy;
  uniform float uBlockedRatio;
  uniform float uArcFlash;

  varying vec2 vUv;
  varying vec4 vMeta;

  void main() {
    float idx = vMeta.x;
    float colorKind = vMeta.y;
    float speed = vMeta.z;
    float seed = vMeta.w;

    float u = vUv.x;
    float v = vUv.y * 2.0 - 1.0;

    // Bright razor core spine with glowing soft feathered ribbon wings.
    float spine = exp(-v * v * 12.0);
    float glow = exp(-v * v * 3.0) * 0.48;
    float ends = smoothstep(0.0, 0.14, u) * smoothstep(1.0, 0.86, u);

    // Racing comet pulse traveling back and forth across each sweeping orbital arc.
    float pulsePos = fract(uTime * abs(speed) * (0.65 + uEnergy * 0.75) + seed * 4.3);
    if (speed < 0.0) pulsePos = 1.0 - pulsePos;
    float dPulse = abs(u - pulsePos);
    float comet = exp(-dPulse * dPulse * 28.0);

    vec3 col;
    float alphaBoost = 1.0;
    if (colorKind > 1.5) {
      // Vivid crimson-red blocked crescent arc (kept saturated without white washout!).
      col = mix(vec3(1.38, 0.09, 0.14), vec3(1.62, 0.22, 0.20), comet * 0.45);
      alphaBoost = 0.82 + uBlockedRatio * 0.75 + 0.24 * sin(uTime * 6.5 + idx);
    } else if (colorKind > 0.5) {
      // Saturated emerald-green active stream arc.
      col = mix(vec3(0.14, 1.02, 0.40), vec3(0.45, 1.28, 0.62), comet * 0.45);
      alphaBoost = 0.66 + uEnergy * 0.38 + uArcFlash * 0.4;
    } else {
      // Crisp silver-white arc.
      col = mix(vec3(0.80, 0.86, 0.82), vec3(1.18, 1.22, 1.18), comet * 0.45);
      alphaBoost = 0.56 + uArcFlash * 0.38;
    }

    float intensity = (spine * 0.96 + glow * 0.72) * ends * (0.48 + comet * 0.72);
    float a = clamp(intensity * alphaBoost * 0.72, 0.0, 0.92);
    if (a < 0.01) discard;
    gl_FragColor = vec4(col * (0.85 + comet * 0.45), a);
  }
`;

export const FILAMENT_VERT = /* glsl */ `
  attribute vec3 aFilMeta; // x: u, y: seed, z: colorMix

  uniform float uTime;
  uniform float uEnergy;
  uniform float uBlockedRatio;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float u = aFilMeta.x;
    float seed = aFilMeta.y;
    float cm = aFilMeta.z;

    vec3 p = position;
    p.x += sin(uTime * (0.45 + seed * 0.6) + u * 5.0 + seed * 12.0) * 0.08;
    p.z += cos(uTime * 0.38 + u * 4.2 + seed * 9.0) * 0.06;

    float ends = smoothstep(0.0, 0.16, u) * smoothstep(1.0, 0.84, u);
    float shimmer = 0.45 + 0.55 * sin(u * 16.0 - uTime * (1.8 + seed * 2.5) + seed * 20.0);

    vec3 col = mix(vec3(0.20, 0.68, 0.34), vec3(0.76, 0.84, 0.78), step(0.68, cm));
    if (cm > 0.90 && uBlockedRatio > 0.02) {
      col = vec3(1.18, 0.18, 0.22);
    }

    vColor = col;
    vAlpha = clamp(ends * shimmer * (0.14 + uEnergy * 0.12), 0.0, 0.36);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

export const FILAMENT_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.008) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

export const WIRE_SPHERES_VERT = /* glsl */ `
  attribute vec4 aColor;
  attribute float aSphereId;

  uniform float uTime;
  varying vec4 vColor;

  void main() {
    // Gentle independent rotation around each background sphere's center via subtle phase wobble.
    vec3 p = position;
    float s = aSphereId;
    p.x += sin(uTime * (0.22 + s * 0.07) + s * 2.1) * 0.14;
    p.y += cos(uTime * (0.18 + s * 0.05) + s * 1.4) * 0.10;
    vColor = aColor;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

export const WIRE_SPHERES_FRAG = /* glsl */ `
  varying vec4 vColor;
  void main() {
    if (vColor.a <= 0.005) discard;
    gl_FragColor = vColor;
  }
`;

export const SPHERE_DUST_VERT = /* glsl */ `
  attribute vec4 aDust; // x: size, y: plane, z: speed, w: seed

  uniform float uTime;
  uniform float uDpr;
  uniform float uEnergy;
  uniform float uBlockedRatio;

  varying float vAlpha;
  varying float vHue;

  void main() {
    float size = aDust.x;
    float plane = aDust.y;
    float speed = aDust.z;
    float seed = aDust.w;

    vec3 p = position;
    if (plane > 0.5 && plane < 1.5) {
      p.x += mod(uTime * speed * 0.42 + seed * 10.0, 9.5) - 4.75;
    } else if (plane > 1.5) {
      p.x = mod(p.x + uTime * speed * 0.55 + 4.25, 8.5) - 4.25;
      p.y += sin(uTime * 0.5 + seed * 11.0) * 0.16;
    } else {
      p.y += sin(uTime * 0.14 + seed * 18.0) * 0.20;
    }

    vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
    float dist = max(-mvPos.z, 0.7);
    float twinkle = 0.52 + 0.48 * sin(uTime * (1.8 + seed * 4.5) + seed * 36.0);
    vAlpha = (plane < 0.5 ? 0.16 : plane < 1.5 ? 0.26 : 0.20) * twinkle * (0.75 + uEnergy * 0.35);
    vHue = fract(seed * 11.3);
    if (vHue > 0.86 && uBlockedRatio > 0.02) vHue = 2.0;

    gl_PointSize = clamp(size * uDpr * (plane > 1.5 ? 16.0 : 11.0) / dist, 1.0, plane > 1.5 ? 6.0 : 3.2);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const SPHERE_DUST_FRAG = /* glsl */ `
  varying float vAlpha;
  varying float vHue;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float mask = exp(-d * d * 18.0);
    vec3 col = vHue > 1.5
      ? vec3(1.42, 0.18, 0.24)
      : vHue > 0.58
        ? vec3(0.32, 1.18, 0.54)
        : vec3(0.86, 0.92, 0.88);
    gl_FragColor = vec4(col, vAlpha * mask);
  }
`;
