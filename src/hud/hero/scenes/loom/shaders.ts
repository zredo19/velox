/**
 * Custom GLSL shaders for the Context Loom scene:
 * 1. Ultra-thin additive copper-to-ivory curves (strictly low per-strand alpha so density
 *    carves glowing silk ribbons on near-black without washing out into a white slab).
 * 2. Crisp 1-2 px drifting dust points across 3 parallax planes.
 * 3. Tight glowing golden-white waist nexus billboard matching loom.jpg.
 */

export const CURVE_VERTEX_SHADER = /* glsl */ `
  attribute float aParam;
  attribute float aPhase;
  attribute float aSpeed;
  attribute float aInput;
  attribute float aWeight;

  uniform float uTime;
  uniform float uEnergy;
  uniform sampler2D tInputGlow;

  varying float vParam;
  varying float vPhase;
  varying float vSpeed;
  varying float vInputGlow;
  varying float vWeight;
  varying float vDepthFade;

  void main() {
    vParam = aParam;
    vPhase = aPhase;
    vSpeed = aSpeed;
    vWeight = aWeight;

    // Single branchless texture fetch from the 18x1 RGBA DataTexture.
    float inputU = (aInput + 0.5) / 18.0;
    vInputGlow = texture2D(tInputGlow, vec2(inputU, 0.5)).r;

    // Subtle organic breathing away from the pinned waist (snappier Round 2 motion).
    float waistPinch = abs(aParam - 0.5) * 2.0;
    float swayAmp = 0.026 * smoothstep(0.0, 0.6, waistPinch) * (0.65 + uEnergy * 0.6);
    vec3 pos = position;
    pos.y += sin(uTime * (0.95 + aSpeed * 0.36) + aPhase * 6.2831 + aParam * 4.5) * swayAmp;
    pos.z += cos(uTime * 0.72 + aPhase * 4.7123 + aParam * 3.2) * swayAmp * 0.9;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vDepthFade = clamp(1.12 - (-mvPos.z - 5.4) * 0.1, 0.48, 1.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const CURVE_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uEnergy;
  uniform float uPacketSpeed;
  uniform float uPacketDensity;
  uniform float uSweepProgress;
  uniform float uBlockedTint;
  uniform float uDensityGain;
  uniform vec3 uColorPrimary;
  uniform vec3 uColorSecondary;
  uniform vec3 uColorAccent;

  varying float vParam;
  varying float vPhase;
  varying float vSpeed;
  varying float vInputGlow;
  varying float vWeight;
  varying float vDepthFade;

  void main() {
    float u = clamp(vParam, 0.0, 1.0);
    float distWaist = abs(u - 0.5);

    // Smooth fade right near left/right endpoints so strands melt cleanly into labels & dots.
    float endFade = smoothstep(0.0, 0.05, u) * smoothstep(1.0, 0.95, u);

    // Color ramp: deep burnt copper across wings -> warm peach -> ivory ONLY right at the waist.
    float w1 = distWaist * 20.833;
    float w2 = distWaist * 4.167;
    float waistHeat = exp(-w1 * w1);
    float warmHeat = exp(-w2 * w2);
    vec3 baseCol = mix(uColorSecondary * 0.85, uColorPrimary, warmHeat * 0.72);
    baseCol = mix(baseCol, uColorAccent, waistHeat * 0.88);

    vec3 warnCol = vec3(1.0, 0.34, 0.22);
    baseCol = mix(baseCol, mix(baseCol, warnCol, 0.52), uBlockedTint * (1.0 - waistHeat * 0.75));

    // Strictly calibrated additive per-strand weight scaled by uDensityGain so Q2/Q3 keep identical richness.
    float isHero = smoothstep(0.75, 0.98, vWeight);
    float silkBase = (0.0013 + (vWeight * vWeight) * 0.0082) * uDensityGain;
    float heroBoost = isHero * 0.14;
    float baseIntensity = (silkBase + heroBoost) * endFade * vDepthFade;
    baseIntensity *= 0.62 + vInputGlow * 0.68;

    // Gentle waist concentration so the nexus stays a crisp golden-white jewel.
    baseIntensity += waistHeat * (0.0014 * uDensityGain + isHero * 0.11) * vDepthFade;

    // Traveling light packets moving left -> right along each strand.
    float travel = u * (1.5 + uPacketDensity * 1.2) - uTime * uPacketSpeed * (0.65 + vSpeed * 0.55) + vPhase * 5.0;
    float pFrac = fract(travel);
    float packetHead = smoothstep(0.89, 0.99, pFrac) * smoothstep(1.0, 0.99, pFrac);
    float tailBase = smoothstep(0.68, 0.985, pFrac);
    float packetTail = tailBase * tailBase * tailBase * 0.35;
    float packetMask = (packetHead * 1.25 + packetTail) * (0.3 + uEnergy * 0.75) * (0.006 + isHero * 0.22) * endFade;

    // Subtle shimmering silk texture.
    float shimmer = 0.88 + 0.12 * sin(u * 22.0 - uTime * 1.3 + vPhase * 12.0);

    // Bright left -> right sweep triggered on turn-start.
    float sweep = 0.0;
    if (uSweepProgress >= -0.05 && uSweepProgress <= 1.25) {
      float sd = u - uSweepProgress;
      float s1 = sd * 23.81;
      float s2 = (sd + 0.05) * 10.526;
      float lead = exp(-s1 * s1);
      float wake = exp(-s2 * s2) * 0.42;
      sweep = (lead + wake) * (0.008 + isHero * 0.36) * endFade;
    }

    vec3 col = baseCol * (baseIntensity * shimmer);
    col += mix(uColorPrimary, uColorAccent, 0.7) * packetMask;
    col += uColorAccent * sweep;

    // Clamp single-fragment contribution tightly so overlapping bundles build smoothly.
    col = min(col, vec3(0.55));
    gl_FragColor = vec4(col, 1.0);
  }
`;

export const DUST_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute float aPlane;

  uniform float uTime;
  uniform float uDpr;
  uniform float uEnergy;

  varying float vAlpha;
  varying float vWarmth;

  void main() {
    vec3 pos = position;
    float speed = 0.06 + aPlane * 0.14;
    pos.x = mod(pos.x + uTime * speed * (0.4 + uEnergy * 0.55) + 9.0, 18.0) - 9.0;
    pos.y += sin(uTime * (0.22 + aPlane * 0.18) + aPhase * 6.2831) * (0.1 + aPlane * 0.1);

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    float dist = max(-mvPos.z, 1.0);
    // Keep dust crisp 1-2 px points rather than blurry bokeh discs.
    gl_PointSize = clamp(aSize * uDpr * (6.2 / dist), 1.0, 3.2);

    float twinkle = 0.5 + 0.5 * sin(uTime * (0.8 + aPhase * 1.4) + aPhase * 19.0);
    vAlpha = (0.07 + aPlane * 0.14) * twinkle;
    vWarmth = aPhase;
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const DUST_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform vec3 uColorPrimary;
  uniform vec3 uColorSecondary;

  varying float vAlpha;
  varying float vWarmth;

  void main() {
    vec2 c = gl_PointCoord - vec2(0.5);
    float r = length(c) * 2.0;
    if (r > 1.0) discard;
    float soft = pow(1.0 - r, 1.6);
    vec3 col = mix(uColorSecondary, uColorPrimary, vWarmth) * soft * vAlpha;
    gl_FragColor = vec4(col, 1.0);
  }
`;

export const WAIST_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const WAIST_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uEnergy;
  uniform float uSweepFlash;
  uniform vec3 uColorPrimary;
  uniform vec3 uColorSecondary;
  uniform vec3 uColorAccent;

  varying vec2 vUv;

  void main() {
    vec2 p = vUv - vec2(0.5);
    float d = length(p) * 2.0;
    if (d > 1.0) discard;

    float pulse = 0.94 + 0.06 * sin(uTime * 2.2) + uEnergy * 0.12 + uSweepFlash * 0.55;

    // Compact glowing golden-white waist dot matching loom.jpg (zero full-frame wash).
    float core = exp(-pow(d / 0.1, 2.0)) * 0.78;
    float mid = exp(-pow(d / 0.26, 2.0)) * 0.18;
    float halo = exp(-pow(d / 0.58, 2.0)) * 0.028;
    float ring = exp(-pow(abs(d - 0.19) / 0.022, 2.0)) * 0.18;

    vec3 col = uColorAccent * (core + ring) + uColorPrimary * mid + uColorSecondary * halo;
    col *= pulse;
    col = min(col, vec3(1.35));
    gl_FragColor = vec4(col, 1.0);
  }
`;
