const APERTURE_GLSL_HELPERS = /* glsl */ `
  float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  float computePortalApertureSdf(vec2 fragCoord, vec2 viewportPx, float dpr, float aperture) {
    vec2 cssPx = fragCoord / max(0.5, dpr);
    vec2 p = cssPx - viewportPx * 0.5;
    float easeAp = aperture * aperture * (3.0 - 2.0 * aperture);
    vec2 startHalf = viewportPx * vec2(0.18, 0.11);
    vec2 fullHalf = viewportPx * vec2(0.58, 0.58);
    vec2 halfSize = mix(startHalf, fullHalf, easeAp);
    float radius = mix(28.0, 0.0, smoothstep(0.65, 1.0, aperture));
    return sdRoundedBox(p, halfSize, min(radius, min(halfSize.x, halfSize.y)));
  }
`;

export const portalRingVertexShader = /* glsl */ `
  attribute float aRingIndex;

  uniform float uTime;
  uniform float uProgress;

  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying float vDepth;
  varying float vRingIndex;

  void main() {
    vRingIndex = aRingIndex;

    vec4 localPos = vec4(position, 1.0);
    vec4 instPos = instanceMatrix * localPos;
    vec4 mvPos = viewMatrix * modelMatrix * instPos;

    mat3 instMat3 = mat3(instanceMatrix);
    vNormal = normalize(normalMatrix * (instMat3 * normal));
    vViewDir = normalize(-mvPos.xyz);
    vDepth = -mvPos.z;

    gl_Position = projectionMatrix * mvPos;
  }
`;

export const portalRingFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uTime;
  uniform float uProgress;
  uniform float uFlash;
  uniform float uOpacity;
  uniform float uAudioAmp;
  uniform float uAperture;
  uniform vec2 uViewportPx;
  uniform float uDpr;

  varying vec3 vNormal;
  varying vec3 vViewDir;
  varying float vDepth;
  varying float vRingIndex;

  ${APERTURE_GLSL_HELPERS}

  void main() {
    if (uOpacity <= 0.002) discard;

    float apSdf = computePortalApertureSdf(gl_FragCoord.xy, uViewportPx, uDpr, uAperture);
    float apAa = max(1.0, fwidth(apSdf));
    float apMask = 1.0 - smoothstep(-apAa, apAa, apSdf);
    if (apMask <= 0.002) discard;

    vec3 N = normalize(vNormal);
    vec3 V = normalize(vViewDir);

    vec3 obsidian = vec3(0.043, 0.051, 0.071); // #0B0D12
    vec3 cobalt = vec3(0.102, 0.184, 0.984);   // #1A2FFB
    vec3 ice = vec3(0.89, 0.93, 1.0);

    float ndotv = max(dot(N, V), 0.0);
    float fresnel = pow(1.0 - ndotv, 2.35);

    vec3 keyLight = normalize(vec3(0.15, 0.85, 0.45));
    float key = max(dot(N, keyLight), 0.0);

    float waveCoord = fract(vRingIndex * 3.0 - uProgress * 4.5 - uTime * 0.18);
    float pulse = exp(-pow((waveCoord - 0.5) * 9.0, 2.0));

    float exitBias = smoothstep(0.35, 0.96, vRingIndex);
    vec3 rimCol = mix(cobalt, ice, clamp(exitBias * 0.65 + uFlash * 0.85, 0.0, 1.0));

    vec3 col = obsidian;
    col += vec3(0.06, 0.08, 0.13) * key;
    col += rimCol * fresnel * (0.72 + pulse * 0.65 + uAudioAmp * 0.25);
    col += mix(cobalt, ice, 0.5) * pulse * 0.18;

    float nearFade = smoothstep(0.6, 3.2, vDepth);
    float fogFactor = 1.0 - exp(-vDepth * vDepth * 0.0026);
    vec3 fogColor = mix(vec3(0.043, 0.051, 0.071), vec3(0.957, 0.961, 0.969), uFlash);
    col = mix(col, fogColor, fogFactor);
    col = mix(col, vec3(0.965, 0.972, 0.992), uFlash * 0.82);

    float alpha = nearFade * uOpacity * apMask;
    if (alpha <= 0.002) discard;

    gl_FragColor = vec4(col, alpha);
  }
`;

export const portalParticleVertexShader = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;

  uniform float uTime;
  uniform float uProgress;
  uniform float uPixelRatio;
  uniform float uBurst;

  varying float vAlpha;
  varying float vTint;

  void main() {
    vec3 pos = position;

    float zSpan = 56.0;
    float z = mod(pos.z + uProgress * 42.0 + uTime * 3.6 + aPhase * zSpan, zSpan) - zSpan + 4.0;
    float radialExpand = 1.0 + uBurst * 1.45 * smoothstep(-28.0, 2.0, z);
    pos.xy *= radialExpand;
    pos.z = z;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    float dist = max(1.0, -mvPos.z);

    gl_PointSize = clamp(aSize * uPixelRatio * (18.0 / dist) * (1.0 + uBurst * 0.45), 1.5, 18.0);
    gl_Position = projectionMatrix * mvPos;

    float depthFade = smoothstep(-52.0, -18.0, z) * smoothstep(3.5, -1.5, z);
    float twinkle = 0.65 + 0.35 * sin(uTime * 3.2 + aPhase * 31.4);
    vAlpha = depthFade * twinkle;
    vTint = aPhase;
  }
`;

export const portalParticleFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uOpacity;
  uniform float uFlash;
  uniform float uAperture;
  uniform vec2 uViewportPx;
  uniform float uDpr;

  varying float vAlpha;
  varying float vTint;

  ${APERTURE_GLSL_HELPERS}

  void main() {
    float apSdf = computePortalApertureSdf(gl_FragCoord.xy, uViewportPx, uDpr, uAperture);
    float apMask = 1.0 - smoothstep(-1.5, 1.5, apSdf);
    if (apMask <= 0.002) discard;

    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float d = length(p);
    if (d > 1.0) discard;

    float soft = pow(1.0 - d, 2.2);
    vec3 col = mix(vec3(0.76, 0.85, 1.0), vec3(1.0, 1.0, 1.0), smoothstep(0.2, 0.8, vTint));
    col = mix(col, vec3(0.23, 0.36, 1.0), uFlash * 0.35);

    float alpha = soft * vAlpha * uOpacity * apMask;
    if (alpha <= 0.002) discard;

    gl_FragColor = vec4(col, alpha);
  }
`;

export const portalBackdropVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.999, 1.0);
  }
`;

export const portalBackdropFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uOpacity;
  uniform float uProgress;
  uniform float uFlash;
  uniform float uAperture;
  uniform vec2 uViewportPx;
  uniform float uDpr;
  uniform vec2 uPointer;

  varying vec2 vUv;

  ${APERTURE_GLSL_HELPERS}

  void main() {
    if (uOpacity <= 0.002) discard;

    float apSdf = computePortalApertureSdf(gl_FragCoord.xy, uViewportPx, uDpr, uAperture);
    float apAa = max(1.0, fwidth(apSdf));
    float apMask = 1.0 - smoothstep(-apAa, apAa, apSdf);
    if (apMask <= 0.002) discard;

    vec2 center = vec2(0.5) + (uPointer - 0.5) * 0.08;
    float d = length((vUv - center) * vec2(1.4, 1.0));

    vec3 darkBg = vec3(0.043, 0.051, 0.071);  // #0B0D12
    vec3 cobaltCore = vec3(0.102, 0.184, 0.984);
    vec3 lightExit = vec3(0.957, 0.961, 0.969); // #F4F5F7

    float portalAperture = exp(-d * d * mix(16.0, 2.4, smoothstep(0.15, 0.92, uProgress)));
    vec3 col = mix(darkBg, cobaltCore * 0.58, portalAperture * (0.65 + uProgress * 0.5));

    float coreFlare = exp(-d * d * mix(28.0, 0.85, uFlash));
    col = mix(col, vec3(0.96, 0.98, 1.0), coreFlare * uFlash * 1.15);
    col = mix(col, lightExit, smoothstep(0.65, 1.0, uFlash));

    // Crisp luminous rim around the expanding rounded portal aperture
    float rim = smoothstep(-2.4, -0.5, apSdf) * (1.0 - smoothstep(-0.2, 0.8, apSdf));
    float rimFade = 1.0 - smoothstep(0.75, 0.98, uAperture);
    col = mix(col, vec3(0.36, 0.54, 1.0), rim * rimFade * 0.55);

    gl_FragColor = vec4(col, uOpacity * apMask);
  }
`;
