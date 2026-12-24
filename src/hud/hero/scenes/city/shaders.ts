/**
 * GLSL shaders for the DATA CITY hero scene: crisp dithered point-cloud skyline,
 * 1px wireframe skyscraper edges, heightfield ground grid with lidar ripples,
 * parallax data dust, and pulsing message arcs.
 */
import { MAX_CLUSTERS, MAX_RIPPLES } from "./geometry";

export const CITY_CORE_VERT = /* glsl */ `
  attribute vec4 aCoreMeta; // x: baseX, y: baseZ, z: clusterIdx, w: baseH

  uniform float uClusterScale[${MAX_CLUSTERS}];

  varying float vNormY;

  void main() {
    int cIdx = int(aCoreMeta.z + 0.5);
    float cScale = 1.0;
    for (int i = 0; i < ${MAX_CLUSTERS}; i++) {
      if (i == cIdx) cScale = uClusterScale[i];
    }
    float h = max(0.16, aCoreMeta.w * cScale - 0.015);
    vec4 localPos = vec4(position.x, position.y * h, position.z, 1.0);
    vNormY = position.y;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * localPos;
  }
`;

export const CITY_CORE_FRAG = /* glsl */ `
  varying float vNormY;
  void main() {
    // Deep near-black obsidian skyscraper body so front towers cleanly occlude rear points.
    vec3 col = mix(vec3(0.010, 0.012, 0.016), vec3(0.022, 0.025, 0.032), vNormY);
    gl_FragColor = vec4(col, 0.92);
  }
`;

export const CITY_POINTS_VERT = /* glsl */ `
  attribute vec4 aBuilding; // x: baseX, y: baseZ, z: clusterIdx, w: towerSeed
  attribute vec4 aStyle;    // x: kind (0 win, 1 edge, 2 roof, 3 street, 4 ant), y: baseHeight, z: phase, w: size

  uniform float uTime;
  uniform float uDpr;
  uniform float uEnergy;
  uniform float uScanZ;
  uniform float uClusterScale[${MAX_CLUSTERS}];
  uniform float uClusterEnergy[${MAX_CLUSTERS}];
  uniform float uClusterBlocked[${MAX_CLUSTERS}];
  uniform float uClusterPulse[${MAX_CLUSTERS}];

  varying vec3 vColor;
  varying float vAlpha;
  varying float vSharp;

  void main() {
    float bx = aBuilding.x;
    float bz = aBuilding.y;
    int cIdx = int(aBuilding.z + 0.5);
    float seed = aBuilding.w;

    float kind = aStyle.x;
    float baseH = aStyle.y;
    float phase = aStyle.z;
    float size = aStyle.w;

    float cScale = 1.0;
    float cEnergy = 0.35;
    float cBlocked = 0.0;
    float cPulse = 0.0;
    for (int i = 0; i < ${MAX_CLUSTERS}; i++) {
      if (i == cIdx) {
        cScale = uClusterScale[i];
        cEnergy = uClusterEnergy[i];
        cBlocked = uClusterBlocked[i];
        cPulse = uClusterPulse[i];
      }
    }

    vec3 worldPos;
    if (kind > 2.5 && kind < 3.5) {
      // Street / canyon stipple stays on ground plane.
      worldPos = vec3(bx, 0.015, bz);
    } else {
      float h = max(0.18, baseH * cScale);
      worldPos = vec3(bx + position.x, position.y * h, bz + position.z);
    }

    // Razor-crisp lidar scanning sweep traveling diagonally across the skyline.
    float scanCoord = worldPos.z * 0.88 + worldPos.x * 0.24;
    float scanBand = exp(-pow((scanCoord - uScanZ) * 6.5, 2.0));
    float scanHair = exp(-pow((scanCoord - uScanZ) * 28.0, 2.0));

    // Vertical floor pulse rising up active/evented towers.
    float pulseWave = 0.0;
    if (cPulse > 0.01 && kind < 2.5) {
      float front = 1.0 - cPulse;
      pulseWave = exp(-pow((position.y - front) * 8.0, 2.0)) * cPulse;
    }

    // High-frequency quantized window flicker driven by PTY throughput.
    float stepClock = floor(uTime * (3.2 + cEnergy * 7.5) + phase * 31.0);
    float rnd = fract(sin(stepClock * 12.9898 + seed * 78.233 + phase * 43.17) * 43758.5453);
    float windowOn = 1.0;
    if (kind < 0.5) {
      // Authentic dense dithered stipple matrix on building facades (matching data_city.png).
      float litDensity = 0.58 + cEnergy * 0.28 + position.y * 0.08;
      windowOn = step(1.0 - litDensity, rnd) * (0.46 + 0.54 * rnd);
    }

    // Monochrome silver-white base kept crisp below bloom fog so stipple dots pop razor-sharp!
    float heightGrad = clamp(worldPos.y / 2.4, 0.0, 1.0);
    vec3 col = mix(vec3(0.56, 0.60, 0.66), vec3(0.96, 0.99, 1.02), heightGrad);

    if (kind > 0.5 && kind < 1.5) {
      // Crisp structural edges.
      col = mix(col, vec3(0.92, 0.96, 1.00), 0.45);
    } else if (kind > 1.5 && kind < 2.5) {
      // Rooftops catch clean overhead rim highlight.
      col = mix(col, vec3(0.96, 0.99, 1.02), 0.52);
    } else if (kind > 2.5 && kind < 3.5) {
      // Ground stipple slightly cooler and dimmer so towers pop sharply.
      col *= 0.48;
    } else if (kind > 3.5) {
      // Antenna tips / beacons.
      col = vec3(1.18, 1.22, 1.28);
    }

    // Blocked clusters ignite surgical pure crimson-red hot-spots & rooftop beacons.
    float redMask = 0.0;
    if (cBlocked > 0.05) {
      float blink = 0.68 + 0.32 * sin(uTime * 11.0 + seed * 19.0);
      if (kind > 3.5) {
        redMask = 1.0;
      } else if (kind > 1.5 && kind < 2.5) {
        redMask = 0.92 * cBlocked * blink;
      } else if (kind > 0.5 && kind < 1.5) {
        redMask = 0.78 * cBlocked;
      } else if (rnd > 0.60) {
        redMask = 0.96 * cBlocked * blink;
      }
      col = mix(col, vec3(1.38, 0.08, 0.12), redMask);
    } else if (kind > 3.5 && position.y > 1.06) {
      // Occasional tiny red aviation warning lights on tallest non-blocked towers.
      float warnBlink = step(0.68, fract(seed * 7.3)) * (0.4 + 0.6 * step(0.35, sin(uTime * 4.6 + seed * 14.0)));
      col = mix(col, vec3(1.32, 0.10, 0.14), warnBlink * 0.9);
    }

    // Lidar scan sweep + event pulse flash crisp silver-white without milky fog.
    col += vec3(0.62, 0.68, 0.76) * (scanBand * 0.24 + scanHair * 0.58 + pulseWave * 0.75);

    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    float dist = max(-mvPos.z, 0.8);

    // Distance fade keeps far horizon readable without white wash.
    float farFade = smoothstep(14.5, 4.8, dist);
    float baseAlpha = kind < 0.5 ? 0.86 : kind < 1.5 ? 0.88 : kind < 2.5 ? 0.82 : kind < 3.5 ? 0.34 : 0.96;
    float heightMask = kind < 2.5 ? (0.34 + 0.66 * smoothstep(0.0, 0.22, position.y)) : 1.0;

    vColor = col * (0.72 + uEnergy * 0.16 + cEnergy * 0.12);
    vAlpha = clamp(
      baseAlpha * windowOn * heightMask * farFade * (1.0 + scanBand * 0.35 + pulseWave * 0.6 + redMask * 0.35),
      0.0,
      0.98
    );
    vSharp = kind > 3.5 ? 0.0 : 1.0; // crisp micro-squares for city dither, glowing dot for antenna tips

    float ptPx = size * uDpr * (9.5 / dist);
    gl_PointSize = clamp(ptPx * (1.0 + scanHair * 0.22 + pulseWave * 0.28), 1.0, kind > 3.5 ? 5.2 : 3.1);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const CITY_POINTS_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  varying float vSharp;

  void main() {
    if (vAlpha <= 0.02) discard;
    vec2 p = gl_PointCoord - 0.5;
    float mask;
    if (vSharp > 0.5) {
      // Crisp micro-square pixel dot for authentic dithered lidar look.
      float d = max(abs(p.x), abs(p.y));
      if (d > 0.48) discard;
      mask = smoothstep(0.48, 0.26, d);
    } else {
      // Glowing antenna beacon dot.
      float r = length(p);
      if (r > 0.5) discard;
      mask = exp(-r * r * 14.0);
    }
    gl_FragColor = vec4(vColor, vAlpha * mask);
  }
`;

export const CITY_WIRE_VERT = /* glsl */ `
  attribute vec4 aWireMeta; // x: baseX, y: baseZ, z: clusterIdx, w: baseH
  attribute float aWireKind; // 0: building edge, 1: street grid, 2: antenna

  uniform float uClusterScale[${MAX_CLUSTERS}];
  uniform float uClusterBlocked[${MAX_CLUSTERS}];
  uniform float uClusterPulse[${MAX_CLUSTERS}];
  uniform float uScanZ;
  uniform float uTime;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    int cIdx = int(aWireMeta.z + 0.5);
    float cScale = 1.0;
    float cBlocked = 0.0;
    float cPulse = 0.0;
    for (int i = 0; i < ${MAX_CLUSTERS}; i++) {
      if (i == cIdx) {
        cScale = uClusterScale[i];
        cBlocked = uClusterBlocked[i];
        cPulse = uClusterPulse[i];
      }
    }

    vec3 worldPos;
    if (aWireKind > 0.5 && aWireKind < 1.5) {
      worldPos = vec3(aWireMeta.x + position.x, 0.008, aWireMeta.y + position.z);
    } else {
      float h = max(0.18, aWireMeta.w * cScale);
      worldPos = vec3(aWireMeta.x + position.x, position.y * h, aWireMeta.y + position.z);
    }

    float scanCoord = worldPos.z * 0.88 + worldPos.x * 0.24;
    float scanHit = exp(-pow((scanCoord - uScanZ) * 4.5, 2.0));

    vec3 baseCol = aWireKind > 0.5 && aWireKind < 1.5
      ? vec3(0.24, 0.27, 0.32)
      : vec3(0.46, 0.50, 0.58);
    if (cBlocked > 0.05 && abs(aWireKind - 1.0) > 0.25) {
      float pulse = 0.6 + 0.4 * sin(uTime * 10.0);
      baseCol = mix(baseCol, vec3(1.22, 0.09, 0.13), cBlocked * pulse);
    }
    baseCol += vec3(0.55, 0.60, 0.68) * (scanHit * 0.48 + cPulse * 0.45);

    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    float dist = max(-mvPos.z, 1.0);
    float fade = smoothstep(14.0, 4.5, dist);

    float alpha = aWireKind > 0.5 && aWireKind < 1.5 ? 0.15 : aWireKind > 1.5 ? 0.52 : 0.18;
    alpha += cBlocked * 0.24 * (abs(aWireKind - 1.0) > 0.25 ? 1.0 : 0.0) + scanHit * 0.22 + cPulse * 0.26;

    vColor = baseCol;
    vAlpha = clamp(alpha * fade, 0.0, 0.85);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const CITY_WIRE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.01) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

export const CITY_GROUND_VERT = /* glsl */ `
  varying vec2 vWorldXZ;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldXZ = wp.xz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const CITY_GROUND_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uScanZ;
  uniform vec2 uRipplePos[${MAX_RIPPLES}];
  uniform float uRippleAge[${MAX_RIPPLES}];
  uniform vec3 uRippleColor[${MAX_RIPPLES}];
  uniform float uHasRipples;

  varying vec2 vWorldXZ;
  varying vec2 vUv;

  void main() {
    float edgeFade = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x) *
                     smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.82, vUv.y);
    if (edgeFade <= 0.005) discard;

    // Fine 1px monochrome survey grid & cross-ticks.
    vec2 g = abs(fract(vWorldXZ * 1.25) - 0.5);
    float fineLine = max(smoothstep(0.025, 0.004, g.x), smoothstep(0.025, 0.004, g.y)) * 0.16;
    vec2 gm = abs(fract(vWorldXZ * 0.3125) - 0.5);
    float majorLine = max(smoothstep(0.015, 0.003, gm.x), smoothstep(0.015, 0.003, gm.y)) * 0.24;

    float scanCoord = vWorldXZ.y * 0.88 + vWorldXZ.x * 0.24;
    float scanLine = exp(-pow((scanCoord - uScanZ) * 26.0, 2.0)) * 0.42;
    float scanTrail = exp(-pow((scanCoord - uScanZ + 0.22) * 5.0, 2.0)) * 0.07;

    vec3 col = vec3(0.38, 0.42, 0.48) * (fineLine + majorLine) + vec3(0.84, 0.88, 0.94) * (scanLine + scanTrail);

    if (uHasRipples > 0.5) {
      for (int i = 0; i < ${MAX_RIPPLES}; i++) {
        float age = uRippleAge[i];
        if (age >= 0.0 && age < 1.0) {
          float d = length(vWorldXZ - uRipplePos[i]);
          float front = age * 5.2;
          float ring = exp(-pow((d - front) * 4.5, 2.0)) * (1.0 - age);
          col += uRippleColor[i] * ring * 0.72;
        }
      }
    }

    float a = clamp((fineLine + majorLine + scanLine + scanTrail + 0.02) * edgeFade, 0.0, 0.72);
    gl_FragColor = vec4(col * edgeFade, a);
  }
`;

export const CITY_DUST_VERT = /* glsl */ `
  attribute vec4 aDust; // x: size, y: plane (0 far, 1 mid, 2 near), z: speed, w: seed

  uniform float uTime;
  uniform float uDpr;
  uniform float uEnergy;
  uniform float uBlockedRatio;

  varying float vAlpha;
  varying float vIsRed;

  void main() {
    float size = aDust.x;
    float plane = aDust.y;
    float speed = aDust.z;
    float seed = aDust.w;

    vec3 p = position;
    if (plane > 0.5 && plane < 1.5) {
      // Mid drifting telemetry snow / vertical rise.
      p.y = mod(p.y + uTime * speed * 0.35, 5.4);
      p.x += sin(uTime * 0.55 + seed * 12.0) * 0.18;
    } else if (plane > 1.5) {
      // Near foreground parallax motes sliding horizontally past camera lens.
      p.x = mod(p.x + uTime * speed * 0.48 + 4.25, 8.5) - 4.25;
      p.y += cos(uTime * 0.42 + seed * 9.0) * 0.14;
    } else {
      p.x += sin(uTime * 0.08 + seed * 20.0) * 0.25;
    }

    vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
    float dist = max(-mvPos.z, 0.6);
    float twinkle = 0.55 + 0.45 * sin(uTime * (1.8 + seed * 4.5) + seed * 42.0);
    float baseA = plane < 0.5 ? 0.18 : plane < 1.5 ? 0.28 : 0.22;

    vAlpha = baseA * twinkle * (0.75 + uEnergy * 0.35);
    vIsRed = step(fract(seed * 37.1), uBlockedRatio * 0.42) * step(0.01, uBlockedRatio);

    gl_PointSize = clamp(size * uDpr * (plane > 1.5 ? 16.0 : 10.0) / dist, 1.0, plane > 1.5 ? 6.0 : 3.2);
    gl_Position = projectionMatrix * mvPos;
  }
`;

export const CITY_DUST_FRAG = /* glsl */ `
  varying float vAlpha;
  varying float vIsRed;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;
    float mask = exp(-d * d * 18.0);
    vec3 col = mix(vec3(0.84, 0.88, 0.94), vec3(1.38, 0.18, 0.24), vIsRed);
    gl_FragColor = vec4(col, vAlpha * mask);
  }
`;

export const CITY_PULSE_VERT = /* glsl */ `
  attribute vec4 aColor;
  varying vec4 vColor;
  void main() {
    vColor = aColor;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const CITY_PULSE_FRAG = /* glsl */ `
  varying vec4 vColor;
  void main() {
    if (vColor.a <= 0.004) discard;
    gl_FragColor = vColor;
  }
`;
