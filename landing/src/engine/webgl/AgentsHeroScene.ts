import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { clamp, damp, smoothstep } from "../dynamics";

export type AgentKind = "velox" | "claude" | "agy" | "codex" | "shell" | "opencode";

export interface AgentsHeroUpdateParams {
  renderer: THREE.WebGLRenderer;
  dt: number;
  time: number;
  viewportW: number;
  viewportH: number;
  frustumW: number;
  frustumH: number;
  dpr: number;
  pointerClientX: number;
  pointerClientY: number;
  pointerActive: boolean;
  heroEnterProgress: number;
  scrollY: number;
  scrollVelocity: number;
  audioAmp: number;
  reducedMotion: boolean;
}

interface AgentBody {
  kind: AgentKind;
  root: THREE.Group;
  eyeGroup: THREE.Group | null;
  eyeRestPos: THREE.Vector3;
  blinkParts: THREE.Object3D[];
  haloGroup: THREE.Group | null;
  orbitBead: THREE.Mesh | null;
  sparkMesh: THREE.Mesh | null;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  homeOffset: THREE.Vector3;
  baseRot: THREE.Euler;
  rotOffset: THREE.Vector3;
  angVel: THREE.Vector3;
  lookYaw: number;
  lookPitch: number;
  eyeOffsetX: number;
  eyeOffsetY: number;
  radius: number;
  mass: number;
  baseScale: number;
  phase: number;
  bobSpeed: number;
  blinkCooldown: number;
  blinkAge: number;
  doubleBlinkQueued: boolean;
  jumpAge: number;
  jumpDelay: number;
  spinImpulseY: number;
  spinImpulseX: number;
}

interface SpotlightSpec {
  kind: AgentKind;
  glowHex: string;
}

const HERO_CAMERA_FOV = 28;
const HERO_CAMERA_Z = 10.6;
const HERO_CORNER_RADIUS_PX = 20.0;

const SPOTLIGHT_CYCLE: readonly SpotlightSpec[] = [
  { kind: "velox", glowHex: "#C9A4F5" },
  { kind: "claude", glowHex: "#E89A7E" },
  { kind: "agy", glowHex: "#F2A3D5" },
  { kind: "codex", glowHex: "#E3D6FC" },
  { kind: "shell", glowHex: "#A9B8F5" },
  { kind: "opencode", glowHex: "#B894F2" },
];

const BACKDROP_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.9999, 1.0);
  }
`;

const BACKDROP_FRAG = /* glsl */ `
  precision highp float;

  uniform vec3 uEdgeColor;
  uniform vec3 uCenterColor;
  uniform vec3 uGlowColor;
  uniform float uGlowStrength;
  uniform vec2 uLightOffset;

  varying vec2 vUv;

  void main() {
    vec2 centered = (vUv - 0.5) * 2.0;
    vec2 shifted = centered - uLightOffset * 0.25;
    float distCenter = length(centered * vec2(0.88, 1.08));
    float radialGrad = smoothstep(1.32, 0.0, distCenter);

    vec3 col = mix(uEdgeColor, uCenterColor, radialGrad);

    // Soft lavender studio key glow behind the central Velox hero
    float softBloom = exp(-dot(shifted, shifted) * 1.65);
    col += uGlowColor * softBloom * uGlowStrength;

    // Gentle lower plum depth anchor so glossy bottoms pop cleanly
    float bottomShade = smoothstep(0.35, -1.05, centered.y);
    col *= 1.0 - bottomShade * 0.14;

    gl_FragColor = vec4(col, 1.0);
  }
`;

const HERO_COMPOSITE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HERO_COMPOSITE_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uHeroTex;
  uniform vec2 uSizePx;
  uniform float uRadiusPx;
  uniform float uOpacity;
  uniform float uPulseGlow;
  uniform vec3 uAccentGlow;

  varying vec2 vUv;

  float roundedBoxSDF(vec2 p, vec2 halfSize, float radius) {
    vec2 q = abs(p) - halfSize + vec2(radius);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;
  }

  void main() {
    vec2 halfSize = uSizePx * 0.5;
    vec2 pxCoord = (vUv - 0.5) * uSizePx;
    float radius = min(uRadiusPx, min(halfSize.x, halfSize.y));
    float sdf = roundedBoxSDF(pxCoord, halfSize, radius);
    float aa = max(0.75, fwidth(sdf));
    float mask = 1.0 - smoothstep(-aa, aa, sdf);

    if (mask <= 0.002 || uOpacity <= 0.002) discard;

    vec4 tex = texture2D(uHeroTex, vUv);

    // Subtle deep-plum studio vignette & interactive pulse backlight
    vec2 centered = (vUv - 0.5) * 2.0;
    float radial = dot(centered, centered);
    float vig = 1.0 - smoothstep(0.45, 1.65, radial) * 0.22;

    vec3 linearCol = tex.rgb * vig;
    linearCol += uAccentGlow * exp(-radial * 2.0) * uPulseGlow * 0.11;

    // Crisp hairline lilac-tinted glass rim along the 20px rounded perimeter
    float border = smoothstep(-2.2, -0.5, sdf) * (1.0 - smoothstep(-0.15, 0.75, sdf));
    linearCol = mix(linearCol, vec3(0.20, 0.14, 0.32), border * 0.62);

    gl_FragColor = vec4(linearCol, mask * uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/* -------------------------------------------------------------------------- */
/* Procedural geometry helpers (shared across instances, zero external assets) */
/* -------------------------------------------------------------------------- */

function mergeColoredGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const normalized = parts.map((src) => {
    const g = src.index ? src.toNonIndexed() : src.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.color) {
      const count = g.attributes.position.count;
      const white = new Float32Array(count * 3).fill(1);
      g.setAttribute("color", new THREE.BufferAttribute(white, 3));
    }
    totalVerts += g.attributes.position.count;
    return g;
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const g of normalized) {
    const pos = g.attributes.position as THREE.BufferAttribute;
    const norm = g.attributes.normal as THREE.BufferAttribute;
    const col = g.attributes.color as THREE.BufferAttribute;
    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    colors.set(col.array as Float32Array, offset * 3);
    offset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

function paintVertexColors(
  geom: THREE.BufferGeometry,
  painter: (x: number, y: number, z: number, nx: number, ny: number, nz: number, out: THREE.Color) => void,
): void {
  if (!geom.attributes.normal) geom.computeVertexNormals();
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const norm = geom.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    painter(
      pos.getX(i),
      pos.getY(i),
      pos.getZ(i),
      norm.getX(i),
      norm.getY(i),
      norm.getZ(i),
      tmp,
    );
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * 1. Claude ("Claudito") — chunky voxel-toy crab mascot matching Claude Code's silhouette:
 *    wide rounded torso, two short stubby side arms, four cute legs underneath.
 */
function createClaudeBodyGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  const torso = new RoundedBoxGeometry(1.02, 0.64, 0.50, 3, 0.095);
  torso.translate(0, 0.07, 0);
  parts.push(torso);

  // Two short stubby side arms
  for (const side of [-1, 1]) {
    const arm = new RoundedBoxGeometry(0.24, 0.21, 0.29, 2, 0.058);
    arm.translate(side * 0.56, 0.02, 0);
    parts.push(arm);
  }

  // Four little legs in two distinct pairs underneath (...X.X..X.X...)
  for (const lx of [-0.34, -0.155, 0.155, 0.34]) {
    const leg = new RoundedBoxGeometry(0.135, 0.24, 0.21, 2, 0.05);
    leg.translate(lx, -0.32, 0);
    parts.push(leg);
  }

  const merged = mergeColoredGeometries(parts);
  for (const p of parts) p.dispose();

  const topCol = new THREE.Color("#F5AE91");
  const midCol = new THREE.Color("#E79374");
  const botCol = new THREE.Color("#C2694C");

  paintVertexColors(merged, (x, y, z, _nx, ny, _nz, out) => {
    const t = clamp((y + 0.44) / 0.84, 0, 1);
    if (t > 0.5) {
      out.copy(midCol).lerp(topCol, (t - 0.5) * 2);
    } else {
      out.copy(botCol).lerp(midCol, t * 2);
    }
    // Soft crevice AO at leg joins and armpits
    const legCrevice = Math.exp(-Math.pow((y + 0.23) / 0.09, 2)) * (Math.abs(x) < 0.42 ? 0.14 : 0);
    const armCrevice = Math.exp(-Math.pow((Math.abs(x) - 0.48) / 0.06, 2)) * Math.exp(-Math.pow((y - 0.02) / 0.14, 2)) * 0.10;
    const backAO = z < -0.12 ? 0.94 : 1.0;
    const shade = (1 - legCrevice - armCrevice) * backAO * (0.94 + ny * 0.06);
    out.multiplyScalar(clamp(shade, 0.72, 1.08));
  });

  return merged;
}

/**
 * 2. Antigravity ("Agy") — chunky extruded beveled A-arch (inverted horseshoe)
 *    with iridescent blue-lilac -> pink -> peach vertex color gradient.
 */
function createAgyArchGeometry(): THREE.BufferGeometry {
  const samples = 40;
  const capSegs = 10;

  // Smooth bell-arch centerline matching Antigravity's hovering horseshoe silhouette
  const centerAt = (t: number): [number, number] => [
    0.38 * t * (1 + 0.32 * t * t),
    0.35 - 0.78 * Math.pow(Math.abs(t), 1.95),
  ];

  // Thicker crown bridge so the two eyes sit snugly on the upper crossbar
  const halfWidthAt = (t: number): number => 0.215 - 0.058 * (t * t);

  const outerPts: THREE.Vector2[] = [];
  const innerPts: THREE.Vector2[] = [];

  const eps = 0.005;
  for (let i = 0; i <= samples; i++) {
    const t = -1 + (2 * i) / samples;
    const [cx, cy] = centerAt(t);
    const [x1, y1] = centerAt(Math.min(1, t + eps));
    const [x0, y0] = centerAt(Math.max(-1, t - eps));
    let tx = x1 - x0;
    let ty = y1 - y0;
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    // Left-hand normal points outward/upward along the arch
    const nx = -ty;
    const ny = tx;
    const hw = halfWidthAt(t);
    outerPts.push(new THREE.Vector2(cx + nx * hw, cy + ny * hw));
    innerPts.push(new THREE.Vector2(cx - nx * hw, cy - ny * hw));
  }

  const contour: THREE.Vector2[] = [];
  for (const p of outerPts) contour.push(p);

  // Rounded semicircular cap at the right hovering foot (t = +1)
  {
    const [cx, cy] = centerAt(1);
    const hw = halfWidthAt(1);
    const outEnd = outerPts[outerPts.length - 1];
    const inEnd = innerPts[innerPts.length - 1];
    const aStart = Math.atan2(outEnd.y - cy, outEnd.x - cx);
    let aEnd = Math.atan2(inEnd.y - cy, inEnd.x - cx);
    while (aEnd > aStart) aEnd -= Math.PI * 2;
    for (let k = 1; k < capSegs; k++) {
      const a = aStart + ((aEnd - aStart) * k) / capSegs;
      contour.push(new THREE.Vector2(cx + Math.cos(a) * hw, cy + Math.sin(a) * hw));
    }
  }

  for (let i = innerPts.length - 1; i >= 0; i--) {
    contour.push(innerPts[i]);
  }

  // Rounded semicircular cap at the left hovering foot (t = -1)
  {
    const [cx, cy] = centerAt(-1);
    const hw = halfWidthAt(-1);
    const inStart = innerPts[0];
    const outStart = outerPts[0];
    const aStart = Math.atan2(inStart.y - cy, inStart.x - cx);
    let aEnd = Math.atan2(outStart.y - cy, outStart.x - cx);
    while (aEnd > aStart) aEnd -= Math.PI * 2;
    for (let k = 1; k < capSegs; k++) {
      const a = aStart + ((aEnd - aStart) * k) / capSegs;
      contour.push(new THREE.Vector2(cx + Math.cos(a) * hw, cy + Math.sin(a) * hw));
    }
  }

  const shape = new THREE.Shape(contour);
  const rawGeom = new THREE.ExtrudeGeometry(shape, {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.11,
    bevelSize: 0.062,
    bevelSegments: 6,
    curveSegments: 20,
  });
  rawGeom.translate(0, 0, -0.12);
  rawGeom.deleteAttribute("uv");
  rawGeom.deleteAttribute("normal");
  const geom = mergeVertices(rawGeom, 1e-4);
  rawGeom.dispose();
  geom.computeVertexNormals();

  // Iridescent gradient via vertex colors: periwinkle-lilac blue -> pastel pink -> warm peach
  const colBlueLilac = new THREE.Color("#7EA4FF");
  const colLilac = new THREE.Color("#C494FA");
  const colPink = new THREE.Color("#F59BD4");
  const colPeach = new THREE.Color("#FFB88C");

  paintVertexColors(geom, (x, y, _z, _nx, ny, _nz, out) => {
    const u = clamp((x + 0.62) / 1.24, 0, 1);
    const v = clamp((y + 0.56) / 1.18, 0, 1);
    const diag = clamp(u * 0.8 + (1 - v) * 0.2, 0, 1);

    if (diag < 0.33) {
      out.copy(colBlueLilac).lerp(colLilac, diag / 0.33);
    } else if (diag < 0.66) {
      out.copy(colLilac).lerp(colPink, (diag - 0.33) / 0.33);
    } else {
      out.copy(colPink).lerp(colPeach, (diag - 0.66) / 0.34);
    }

    // Gentle under-arch AO so the vault reads with plush volume
    const underVault = ny < -0.2 && Math.abs(x) < 0.34 ? 0.86 : 1.0;
    out.multiplyScalar(underVault * (0.95 + v * 0.07));
  });

  return geom;
}

/**
 * 3. Codex — unmistakable plump vinyl-toy cloud sculpted via smooth-min SDF projection
 *    onto a subdivided icosahedron (zero seams, distinct scalloped cloud puffs).
 */
function createCodexCloudGeometry(): THREE.BufferGeometry {
  const lobes: readonly [number, number, number, number][] = [
    [0.0, -0.06, 0.09, 0.34], // smooth plush front face cheek (zero forehead crease)
    [0.0, -0.10, -0.02, 0.34], // central core
    [0.02, 0.23, -0.02, 0.33], // tall iconic top-center puff
    [-0.36, 0.06, -0.01, 0.28], // upper-left cloud puff
    [0.36, 0.05, -0.01, 0.27], // upper-right cloud puff
    [-0.45, -0.14, 0.0, 0.25], // far-left lower cloud bump
    [0.45, -0.14, 0.0, 0.25], // far-right lower cloud bump
    [-0.20, -0.18, 0.02, 0.26], // soft lower-left belly
    [0.20, -0.18, 0.02, 0.26], // soft lower-right belly
  ];

  const evalCloudSDF = (px: number, py: number, pz: number): number => {
    let d = 1e6;
    for (let i = 0; i < lobes.length; i++) {
      const [lx, ly, lz, lr] = lobes[i];
      const sd = Math.hypot(px - lx, py - ly, pz - lz) - lr;
      d = i === 0 ? sd : smin(d, sd, 0.135);
    }
    return d;
  };

  // Detail 9 => 20 * 10^2 = 2,000 tris: crisp scalloped vinyl cloud puffs
  const geom = new THREE.IcosahedronGeometry(1, 9);
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const normals = new Float32Array(pos.count * 3);
  const zSquash = 0.84;
  const gradEps = 0.004;

  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i);
    const dy = pos.getY(i);
    const dz = pos.getZ(i);
    const invLen = 1 / (Math.hypot(dx, dy, dz) || 1);
    const rx = dx * invLen;
    const ry = dy * invLen;
    const rz = dz * invLen;

    // Binary search along ray for the exact isosurface SDF(dir * r) = 0
    let lo = 0.12;
    let hi = 1.05;
    for (let iter = 0; iter < 16; iter++) {
      const mid = (lo + hi) * 0.5;
      if (evalCloudSDF(rx * mid, ry * mid, rz * mid) < 0) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const r = (lo + hi) * 0.5;
    const sx = rx * r;
    const sy = ry * r;
    const sz = rz * r;

    // Analytical SDF gradient normal, adjusted for non-uniform Z squash
    let gx = evalCloudSDF(sx + gradEps, sy, sz) - evalCloudSDF(sx - gradEps, sy, sz);
    let gy = evalCloudSDF(sx, sy + gradEps, sz) - evalCloudSDF(sx, sy - gradEps, sz);
    let gz =
      (evalCloudSDF(sx, sy, sz + gradEps) - evalCloudSDF(sx, sy, sz - gradEps)) / zSquash;
    const gLen = Math.hypot(gx, gy, gz) || 1;
    gx /= gLen;
    gy /= gLen;
    gz /= gLen;

    pos.setXYZ(i, sx, sy, sz * zSquash);
    normals[i * 3] = gx;
    normals[i * 3 + 1] = gy;
    normals[i * 3 + 2] = gz;
  }

  geom.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geom.computeBoundingSphere();

  const pearlTop = new THREE.Color("#FCF9FF");
  const pearlMid = new THREE.Color("#F3EEFC");
  const pearlShadow = new THREE.Color("#D4C2F4");

  paintVertexColors(geom, (_x, y, _z, _nx, ny, _nz, out) => {
    const t = clamp((y + 0.44) / 0.96, 0, 1);
    if (t > 0.52) {
      out.copy(pearlMid).lerp(pearlTop, (t - 0.52) / 0.48);
    } else {
      out.copy(pearlShadow).lerp(pearlMid, t / 0.52);
    }
    const softShade = 0.94 + ny * 0.06;
    out.multiplyScalar(clamp(softShade, 0.85, 1.04));
  });

  return geom;
}

/**
 * 3b. Codex raised terminal face `>_` in glossy dark plum relief.
 */
function createCodexTerminalFaceGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Bold `>` chevron on the left
  const topArm = new RoundedBoxGeometry(0.215, 0.068, 0.082, 2, 0.028);
  topArm.rotateZ(-0.56);
  topArm.translate(-0.155, 0.062, 0);
  parts.push(topArm);

  const botArm = new RoundedBoxGeometry(0.215, 0.068, 0.082, 2, 0.028);
  botArm.rotateZ(0.56);
  botArm.translate(-0.155, -0.048, 0);
  parts.push(botArm);

  // Smooth corner cap at the tip of `>`
  const tip = new THREE.SphereGeometry(0.039, 10, 8);
  tip.translate(-0.072, 0.007, 0);
  parts.push(tip);

  // Chunky `_` underscore bar on the right
  const underscore = new RoundedBoxGeometry(0.225, 0.07, 0.082, 2, 0.028);
  underscore.translate(0.165, -0.078, 0);
  parts.push(underscore);

  const merged = mergeColoredGeometries(parts);
  for (const p of parts) p.dispose();
  return merged;
}

const SHELL_SHEAR_X = 0.24;

/**
 * 4. PowerShell ("shell") — chunky beveled slanted parallelogram terminal slab
 *    (italicized rounded tile inspired by PowerShell's iconic silhouette) in glossy
 *    lilac-indigo vinyl (#9FA8F0 -> #C9A6F2).
 */
function createShellTileGeometry(): THREE.BufferGeometry {
  const slab = new RoundedBoxGeometry(0.96, 0.78, 0.44, 5, 0.125);
  const geom = slab.index ? slab.toNonIndexed() : slab.clone();
  slab.dispose();

  // Apply clean italic parallelogram shear (x' = x + k * y) and exact inverse-transpose normals
  const pos = geom.attributes.position as THREE.BufferAttribute;
  const norm = geom.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    pos.setXYZ(i, x + y * SHELL_SHEAR_X, y, z);

    const nx = norm.getX(i);
    const ny = norm.getY(i) - SHELL_SHEAR_X * nx;
    const nz = norm.getZ(i);
    const len = Math.hypot(nx, ny, nz) || 1;
    norm.setXYZ(i, nx / len, ny / len, nz / len);
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  geom.computeBoundingSphere();

  const colIndigo = new THREE.Color("#8E9BF0");
  const colPeriwinkle = new THREE.Color("#A4B0F4");
  const colLilac = new THREE.Color("#C2A4F2");
  const colOrchid = new THREE.Color("#D4B0F5");

  paintVertexColors(geom, (x, y, z, _nx, ny, _nz, out) => {
    const diag = clamp((x - y) * 0.45 + 0.5, 0, 1);
    if (diag < 0.35) {
      out.copy(colIndigo).lerp(colPeriwinkle, diag / 0.35);
    } else if (diag < 0.72) {
      out.copy(colPeriwinkle).lerp(colLilac, (diag - 0.35) / 0.37);
    } else {
      out.copy(colLilac).lerp(colOrchid, (diag - 0.72) / 0.28);
    }
    const shade = (0.91 + ny * 0.07) * (z < -0.1 ? 0.93 : 1.0);
    out.multiplyScalar(clamp(shade, 0.78, 1.06));
  });

  return geom;
}

/**
 * 4b. PowerShell raised light `>_` prompt relief aligned to the slanted tile face.
 */
function createShellPromptGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Bold italicized `>` chevron on the left
  const topArm = new RoundedBoxGeometry(0.185, 0.056, 0.068, 2, 0.022);
  topArm.rotateZ(-0.56);
  topArm.translate(-0.145, 0.044, 0);
  parts.push(topArm);

  const botArm = new RoundedBoxGeometry(0.185, 0.056, 0.068, 2, 0.022);
  botArm.rotateZ(0.56);
  botArm.translate(-0.145, -0.044, 0);
  parts.push(botArm);

  const tip = new THREE.SphereGeometry(0.032, 10, 8);
  tip.translate(-0.074, 0.0, 0);
  parts.push(tip);

  // Crisp `_` underscore bar on the right
  const underscore = new RoundedBoxGeometry(0.195, 0.058, 0.068, 2, 0.024);
  underscore.translate(0.145, -0.064, 0);
  parts.push(underscore);

  const merged = mergeColoredGeometries(parts);
  for (const p of parts) p.dispose();

  // Gently shear the prompt glyphs to match the PowerShell italic parallelogram slant
  const pos = merged.attributes.position as THREE.BufferAttribute;
  const norm = merged.attributes.normal as THREE.BufferAttribute;
  const glyphShear = SHELL_SHEAR_X * 0.75;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    pos.setXYZ(i, x + y * glyphShear, y, z);

    const nx = norm.getX(i);
    const ny = norm.getY(i) - glyphShear * nx;
    const nz = norm.getZ(i);
    const len = Math.hypot(nx, ny, nz) || 1;
    norm.setXYZ(i, nx / len, ny / len, nz / len);
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  merged.computeBoundingSphere();

  return merged;
}

/**
 * 5. OpenCode — glossy deep plum rounded cube (#241A36) with piano-lacquer finish.
 */
function createOpenCodeBodyGeometry(): THREE.BufferGeometry {
  const cube = new RoundedBoxGeometry(0.84, 0.84, 0.74, 5, 0.185);
  const geom = cube.index ? cube.toNonIndexed() : cube.clone();
  cube.dispose();
  geom.computeVertexNormals();

  const topPlum = new THREE.Color("#3A2A58");
  const midPlum = new THREE.Color("#251A39");
  const botPlum = new THREE.Color("#171026");

  paintVertexColors(geom, (_x, y, _z, _nx, ny, _nz, out) => {
    const t = clamp((y + 0.42) / 0.84, 0, 1);
    if (t > 0.5) {
      out.copy(midPlum).lerp(topPlum, (t - 0.5) * 2);
    } else {
      out.copy(botPlum).lerp(midPlum, t * 2);
    }
    out.multiplyScalar(0.95 + ny * 0.06);
  });

  return geom;
}

/**
 * 5b. OpenCode raised lilac `[ ]` brackets in crisp beveled 3D relief.
 */
function createOpenCodeBracketsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const barT = 0.064;
  const barD = 0.075;
  const h = 0.38;
  const serif = 0.135;

  for (const side of [-1, 1]) {
    const xSpine = side * 0.225;
    const spine = new RoundedBoxGeometry(barT, h, barD, 2, 0.024);
    spine.translate(xSpine, 0, 0);
    parts.push(spine);

    const topCap = new RoundedBoxGeometry(serif, barT, barD, 2, 0.024);
    topCap.translate(xSpine - side * (serif * 0.5 - barT * 0.5), h * 0.5 - barT * 0.5, 0);
    parts.push(topCap);

    const botCap = new RoundedBoxGeometry(serif, barT, barD, 2, 0.024);
    botCap.translate(xSpine - side * (serif * 0.5 - barT * 0.5), -h * 0.5 + barT * 0.5, 0);
    parts.push(botCap);
  }

  const merged = mergeColoredGeometries(parts);
  for (const p of parts) p.dispose();
  return merged;
}

/**
 * 6. Velox protagonist — bold sculptural beveled "V" in glossy violet (#A987E6).
 */
function createVeloxVGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  // Clean geometric bold V with slightly softened tips so bevels stay silky and artifact-free
  shape.moveTo(-0.52, 0.44);
  shape.lineTo(-0.24, 0.44);
  shape.lineTo(0.0, -0.05);
  shape.lineTo(0.24, 0.44);
  shape.lineTo(0.52, 0.44);
  shape.lineTo(0.125, -0.46);
  shape.quadraticCurveTo(0.0, -0.54, -0.125, -0.46);
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: 0.28,
    bevelEnabled: true,
    bevelThickness: 0.095,
    bevelSize: 0.062,
    bevelSegments: 5,
    curveSegments: 16,
  });
  geom.translate(0, 0.02, -0.14);
  geom.computeVertexNormals();

  const topViolet = new THREE.Color("#C7A7F8");
  const midViolet = new THREE.Color("#A987E6");
  const deepViolet = new THREE.Color("#7E59D1");

  paintVertexColors(geom, (_x, y, _z, _nx, ny, _nz, out) => {
    const t = clamp((y + 0.52) / 1.04, 0, 1);
    if (t > 0.52) {
      out.copy(midViolet).lerp(topViolet, (t - 0.52) / 0.48);
    } else {
      out.copy(deepViolet).lerp(midViolet, t / 0.52);
    }
    out.multiplyScalar(0.95 + ny * 0.06);
  });

  return geom;
}

/**
 * Shared dark plum & lavender vinyl-toy studio lightbox environment (single PMREM texture).
 */
function createVinylStudioEnv(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color("#140D22");

  const addPanel = (
    w: number,
    h: number,
    color: string,
    pos: [number, number, number],
    look: [number, number, number],
  ) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    mesh.position.set(...pos);
    mesh.lookAt(...look);
    envScene.add(mesh);
  };

  // Overhead warm-white vinyl softbox strip
  addPanel(14, 4.2, "#FFF8F2", [0, 7.8, 3.0], [0, 0, 0]);
  // Upper-left warm key softbox
  addPanel(7.5, 8.5, "#FFF4EC", [-8.2, 4.5, 5.2], [0, 0, 0]);
  // Right luminous lilac rim card
  addPanel(6.5, 11.0, "#D6BCFF", [8.6, 1.8, -2.2], [0, 0, 0]);
  // Front-right pastel pink accent reflector
  addPanel(5.0, 5.5, "#F6B0DC", [5.2, -2.5, 6.2], [0, 0, 0]);
  // Soft lavender under-bounce so glossy dark toys (OpenCode) stay readable underneath
  addPanel(13.0, 4.5, "#5B4485", [0, -7.4, 3.2], [0, 0, 0]);
  // Crisp small specular catchlight panel front-upper-left
  addPanel(2.2, 2.2, "#FFFFFF", [-3.8, 4.2, 8.5], [0, 0, 0]);

  const rt = pmrem.fromScene(envScene, 0.032);
  pmrem.dispose();

  for (const child of envScene.children) {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
  }

  return rt.texture;
}

/**
 * Hero 3D living AI Agent gang inside a deep-plum rounded studio window (20px SDF corners).
 * Drop-in replacement for HeroNodesScene with identical public API:
 * - Velox centerpiece ("V" + glowing pink orbital halo + floating node)
 * - Claude ("Claudito"), Antigravity ("Agy"), Codex, PowerShell ("shell"), OpenCode vinyl-toy figurines
 * - Cursor eye-tracking, random blinking, elastic n-body collisions, radial squash-and-stretch pulse
 */
export class AgentsHeroScene {
  private readonly offscreenScene = new THREE.Scene();
  private readonly heroCamera = new THREE.PerspectiveCamera(HERO_CAMERA_FOV, 16 / 9, 0.2, 60);
  private readonly clusterGroup = new THREE.Group();

  readonly compositeScene = new THREE.Scene();
  private readonly compositeMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly compositeMaterial: THREE.ShaderMaterial;

  private readonly backdropMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly backdropMaterial: THREE.ShaderMaterial;

  private renderTarget: THREE.WebGLRenderTarget;
  private readonly useHalfFloat: boolean;
  private rtW = 1024;
  private rtH = 576;

  private readonly bodies: AgentBody[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly bodyMaterials: Record<AgentKind, THREE.MeshPhysicalMaterial>;
  private readonly baseEmissiveIntensity: Record<AgentKind, number>;
  private readonly haloMaterial: THREE.MeshPhysicalMaterial;
  private readonly envTexture: THREE.Texture;

  private readonly raycaster = new THREE.Raycaster();
  private readonly interactionPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private readonly rayHit = new THREE.Vector3();
  private readonly prevRayHit = new THREE.Vector3();
  private readonly pointerVelWorld = new THREE.Vector3();
  private readonly tmpPointerNdc = new THREE.Vector2();
  private readonly tmpDelta = new THREE.Vector3();
  private readonly tmpForce = new THREE.Vector3();
  private readonly tmpClearColor = new THREE.Color();
  private readonly targetGlowColor = new THREE.Color(SPOTLIGHT_CYCLE[0].glowHex);
  private readonly currentGlowColor = new THREE.Color(SPOTLIGHT_CYCLE[0].glowHex);

  private spotlightIndex = 0;
  private spotlightStrength = 0;
  private pulseGlow = 0;

  private anchorEl: HTMLElement | null = null;
  private hasPrevRay = false;
  private visibilityAlpha = 1;

  constructor(renderer: THREE.WebGLRenderer) {
    this.useHalfFloat = Boolean(
      renderer.capabilities.isWebGL2 && renderer.extensions.has("EXT_color_buffer_float"),
    );

    this.envTexture = createVinylStudioEnv(renderer);
    this.offscreenScene.environment = this.envTexture;
    this.offscreenScene.background = new THREE.Color("#160F24");

    // Deep-plum studio backdrop gradient with soft lilac center glow
    this.backdropMaterial = new THREE.ShaderMaterial({
      vertexShader: BACKDROP_VERT,
      fragmentShader: BACKDROP_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uEdgeColor: { value: new THREE.Color("#160F24") },
        uCenterColor: { value: new THREE.Color("#291C42") },
        uGlowColor: { value: new THREE.Color("#A987E6") },
        uGlowStrength: { value: 0.21 },
        uLightOffset: { value: new THREE.Vector2(0, 0) },
      },
    });
    const backdropGeo = new THREE.PlaneGeometry(2, 2);
    this.geometries.push(backdropGeo);
    this.materials.push(this.backdropMaterial);
    this.backdropMesh = new THREE.Mesh(backdropGeo, this.backdropMaterial);
    this.backdropMesh.frustumCulled = false;
    this.backdropMesh.renderOrder = -10;
    this.offscreenScene.add(this.backdropMesh);

    this.offscreenScene.add(this.clusterGroup);

    this.heroCamera.position.set(0, 0, HERO_CAMERA_Z);
    this.heroCamera.lookAt(0, 0, 0);

    this.setupLighting();

    // Shared glossy vinyl-toy physical materials (one per agent species + eyes/accents)
    const veloxMat = new THREE.MeshPhysicalMaterial({
      color: "#FFFFFF",
      vertexColors: true,
      roughness: 0.13,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      emissive: "#6A43C8",
      emissiveIntensity: 0.22,
      envMapIntensity: 1.6,
    });

    const claudeMat = new THREE.MeshPhysicalMaterial({
      color: "#FFFFFF",
      vertexColors: true,
      roughness: 0.19,
      metalness: 0.02,
      clearcoat: 0.92,
      clearcoatRoughness: 0.08,
      emissive: "#7A341C",
      emissiveIntensity: 0.14,
      envMapIntensity: 1.38,
    });

    const agyMat = new THREE.MeshPhysicalMaterial({
      color: "#FFFFFF",
      vertexColors: true,
      roughness: 0.14,
      metalness: 0.06,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      iridescence: 0.65,
      iridescenceIOR: 1.34,
      iridescenceThicknessRange: [180, 420],
      emissive: "#5E327C",
      emissiveIntensity: 0.14,
      envMapIntensity: 1.55,
    });

    const codexMat = new THREE.MeshPhysicalMaterial({
      color: "#FFFFFF",
      vertexColors: true,
      roughness: 0.15,
      metalness: 0.02,
      clearcoat: 0.96,
      clearcoatRoughness: 0.07,
      sheen: 0.32,
      sheenColor: new THREE.Color("#DEC9FC"),
      emissive: "#483372",
      emissiveIntensity: 0.09,
      envMapIntensity: 1.42,
    });

    const shellMat = new THREE.MeshPhysicalMaterial({
      color: "#FFFFFF",
      vertexColors: true,
      roughness: 0.13,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      iridescence: 0.45,
      iridescenceIOR: 1.32,
      iridescenceThicknessRange: [160, 380],
      emissive: "#4E3E94",
      emissiveIntensity: 0.17,
      envMapIntensity: 1.52,
    });

    const opencodeMat = new THREE.MeshPhysicalMaterial({
      color: "#FFFFFF",
      vertexColors: true,
      roughness: 0.09,
      metalness: 0.16,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      emissive: "#342058",
      emissiveIntensity: 0.16,
      envMapIntensity: 1.9,
    });

    this.haloMaterial = new THREE.MeshPhysicalMaterial({
      color: "#F5B0DC",
      roughness: 0.16,
      metalness: 0.06,
      clearcoat: 0.95,
      clearcoatRoughness: 0.06,
      emissive: "#EE8FC8",
      emissiveIntensity: 0.78,
      envMapIntensity: 1.3,
    });

    this.bodyMaterials = {
      velox: veloxMat,
      claude: claudeMat,
      agy: agyMat,
      codex: codexMat,
      shell: shellMat,
      opencode: opencodeMat,
    };

    this.baseEmissiveIntensity = {
      velox: veloxMat.emissiveIntensity,
      claude: claudeMat.emissiveIntensity,
      agy: agyMat.emissiveIntensity,
      codex: codexMat.emissiveIntensity,
      shell: shellMat.emissiveIntensity,
      opencode: opencodeMat.emissiveIntensity,
    };

    this.materials.push(
      veloxMat,
      claudeMat,
      agyMat,
      codexMat,
      shellMat,
      opencodeMat,
      this.haloMaterial,
    );

    this.buildAgents();

    this.renderTarget = this.createHeroTarget(this.rtW, this.rtH);

    this.compositeMaterial = new THREE.ShaderMaterial({
      vertexShader: HERO_COMPOSITE_VERT,
      fragmentShader: HERO_COMPOSITE_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uHeroTex: { value: this.renderTarget.texture },
        uSizePx: { value: new THREE.Vector2(1024, 576) },
        uRadiusPx: { value: HERO_CORNER_RADIUS_PX },
        uOpacity: { value: 1 },
        uPulseGlow: { value: 0 },
        uAccentGlow: { value: new THREE.Color(SPOTLIGHT_CYCLE[0].glowHex) },
      },
    });

    this.compositeMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.compositeMaterial);
    this.compositeMesh.frustumCulled = false;
    this.compositeScene.add(this.compositeMesh);
  }

  private createHeroTarget(w: number, h: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: this.useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
      samples: 4,
    });
  }

  private ensureTargetSize(pixelW: number, pixelH: number): void {
    const targetW = clamp(Math.round(pixelW), 256, 2048);
    const targetH = clamp(Math.round(pixelH), 180, 1400);
    if (Math.abs(targetW - this.rtW) < 24 && Math.abs(targetH - this.rtH) < 24) return;

    this.rtW = targetW;
    this.rtH = targetH;
    this.renderTarget.dispose();
    this.renderTarget = this.createHeroTarget(this.rtW, this.rtH);
    this.compositeMaterial.uniforms.uHeroTex.value = this.renderTarget.texture;
  }

  setAnchor(el: HTMLElement | null): void {
    this.anchorEl = el;
  }

  /**
   * Radial physics explosion + playful spin + staggered squash-and-stretch jump across all agents,
   * cycling which agent species lights up with an emissive spotlight on every click.
   */
  triggerPulse(): void {
    this.spotlightIndex = (this.spotlightIndex + 1) % SPOTLIGHT_CYCLE.length;
    this.targetGlowColor.set(SPOTLIGHT_CYCLE[this.spotlightIndex].glowHex);
    this.spotlightStrength = 1.0;
    this.pulseGlow = 1.0;

    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      this.tmpDelta.copy(b.position);
      if (this.tmpDelta.lengthSq() < 0.02) {
        this.tmpDelta.set(Math.cos(i * 1.3), Math.sin(i * 1.7), 0.35);
      }
      this.tmpDelta.normalize();

      const radialBoost = b.kind === "velox" ? 1.5 : 3.0 + (i % 4) * 0.45;
      b.velocity.addScaledVector(this.tmpDelta, radialBoost);
      b.velocity.y += 1.2 + (i % 3) * 0.28;
      b.velocity.z += (i % 2 === 0 ? 1 : -1) * 0.9;

      // Playful spin burst that springs back to front-facing
      const dir = i % 2 === 0 ? 1 : -1;
      b.spinImpulseY = dir * (Math.PI * 2);
      b.spinImpulseX = (Math.sin(i * 2.3) * 0.65);
      b.angVel.set(
        Math.sin(i * 2.1) * 2.8,
        dir * 5.2,
        Math.cos(i * 1.7) * 2.2,
      );

      // Staggered squash & stretch hop
      b.jumpDelay = b.kind === "velox" ? 0 : (i % 6) * 0.028;
      b.jumpAge = -b.jumpDelay;
    }
  }

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight("#EFE6FF", "#1C1330", 0.68);
    this.offscreenScene.add(hemi);

    // Warm-white key light carving crisp glossy vinyl speculars
    const key = new THREE.DirectionalLight("#FFF8F2", 2.45);
    key.position.set(-4.8, 6.6, 8.2);
    this.offscreenScene.add(key);

    // Luminous lilac rim light separating every silhouette from deep plum
    const rim = new THREE.DirectionalLight("#C9B2F5", 2.15);
    rim.position.set(7.2, 3.0, -4.6);
    this.offscreenScene.add(rim);

    // Soft pastel pink fill light for toy warmth on shadow sides
    const pinkFill = new THREE.DirectionalLight("#F2A3D5", 0.92);
    pinkFill.position.set(-5.6, -3.4, 5.2);
    this.offscreenScene.add(pinkFill);

    // Subtle overhead violet kick light for clean crown edges
    const topKick = new THREE.DirectionalLight("#A987E6", 0.8);
    topKick.position.set(0.6, 5.8, -6.2);
    this.offscreenScene.add(topKick);
  }

  private buildAgents(): void {
    // Build shared procedural geometries ONCE
    const claudeBodyGeo = createClaudeBodyGeometry();
    const agyArchGeo = createAgyArchGeometry();
    const codexBodyGeo = createCodexCloudGeometry();
    const codexFaceGeo = createCodexTerminalFaceGeometry();
    const shellBodyGeo = createShellTileGeometry();
    const shellPromptGeo = createShellPromptGeometry();
    const opencodeBodyGeo = createOpenCodeBodyGeometry();
    const opencodeBracketsGeo = createOpenCodeBracketsGeometry();
    const veloxVGeo = createVeloxVGeometry();

    // Shared detail geometries (eyes, catchlights, halo, floating spark)
    const claudeEyeGeo = new RoundedBoxGeometry(0.105, 0.215, 0.088, 2, 0.038);
    const pillEyeGeo = new THREE.CapsuleGeometry(0.048, 0.064, 6, 10);
    pillEyeGeo.scale(1, 1, 0.72);
    const opencodeEyeGeo = new RoundedBoxGeometry(0.056, 0.125, 0.068, 2, 0.024);
    const catchlightGeo = new THREE.SphereGeometry(0.021, 8, 6);
    const haloTorusGeo = new THREE.TorusGeometry(0.78, 0.04, 16, 64);
    const orbitBeadGeo = new THREE.SphereGeometry(0.062, 12, 10);
    const sparkGeo = new THREE.OctahedronGeometry(0.11, 0);

    this.geometries.push(
      claudeBodyGeo,
      agyArchGeo,
      codexBodyGeo,
      codexFaceGeo,
      shellBodyGeo,
      shellPromptGeo,
      opencodeBodyGeo,
      opencodeBracketsGeo,
      veloxVGeo,
      claudeEyeGeo,
      pillEyeGeo,
      opencodeEyeGeo,
      catchlightGeo,
      haloTorusGeo,
      orbitBeadGeo,
      sparkGeo,
    );

    // Shared facial detail materials
    const darkEyeMat = new THREE.MeshPhysicalMaterial({
      color: "#140D20",
      roughness: 0.06,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.7,
    });

    const codexFaceMat = new THREE.MeshPhysicalMaterial({
      color: "#1E1530",
      roughness: 0.12,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      emissive: "#2D1C4D",
      emissiveIntensity: 0.25,
      envMapIntensity: 1.5,
    });

    const lilacFaceMat = new THREE.MeshPhysicalMaterial({
      color: "#DEC6FF",
      roughness: 0.15,
      metalness: 0.04,
      clearcoat: 0.92,
      clearcoatRoughness: 0.06,
      emissive: "#A987E6",
      emissiveIntensity: 0.62,
      envMapIntensity: 1.35,
    });

    const shellPromptMat = new THREE.MeshPhysicalMaterial({
      color: "#FBF8FF",
      roughness: 0.12,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      emissive: "#EFE8FF",
      emissiveIntensity: 0.55,
      envMapIntensity: 1.35,
    });

    const catchlightMat = new THREE.MeshBasicMaterial({ color: "#FFFFFF" });

    const sparkMat = new THREE.MeshPhysicalMaterial({
      color: "#F69CD8",
      roughness: 0.1,
      metalness: 0.14,
      clearcoat: 1.0,
      emissive: "#E86EC0",
      emissiveIntensity: 0.45,
      envMapIntensity: 1.65,
    });

    this.materials.push(darkEyeMat, codexFaceMat, lilacFaceMat, shellPromptMat, catchlightMat, sparkMat);

    // 14 spaciously staged vinyl-toy agents: Velox centerpiece with clean breathing room,
    // surrounded by the 5 supported Velox agents (Claude, Antigravity, Codex, OpenCode, PowerShell)
    const specs: readonly {
      kind: AgentKind;
      scale: number;
      home: [number, number, number];
      rot: [number, number, number];
      radius: number;
    }[] = [
      // Centerpiece protagonist: Velox V + tilted glowing pink orbital halo
      { kind: "velox", scale: 1.24, home: [0.0, 0.14, 0.46], rot: [0.04, -0.04, 0.0], radius: 0.84 },

      // Primary inner studio gallery (every agent face cleanly readable, zero halo overlap)
      { kind: "claude", scale: 1.06, home: [-1.74, 0.16, 0.24], rot: [0.04, 0.18, 0.03], radius: 0.64 },
      { kind: "agy", scale: 1.06, home: [1.74, 0.18, 0.24], rot: [0.04, -0.18, -0.03], radius: 0.62 },
      { kind: "codex", scale: 0.98, home: [-1.14, 1.08, -0.04], rot: [0.07, 0.14, 0.04], radius: 0.60 },
      { kind: "shell", scale: 0.98, home: [1.14, 1.06, -0.04], rot: [0.06, -0.14, -0.04], radius: 0.60 },
      { kind: "opencode", scale: 0.98, home: [1.14, -0.98, 0.18], rot: [-0.06, -0.16, 0.03], radius: 0.58 },
      { kind: "claude", scale: 0.94, home: [-1.12, -1.00, 0.16], rot: [-0.06, 0.16, -0.03], radius: 0.58 },

      // Wide outer flanking gang filling desktop 16:9 / 92vw×70vh evenly
      { kind: "shell", scale: 0.94, home: [-3.22, -0.04, -0.04], rot: [0.04, 0.22, 0.05], radius: 0.56 },
      { kind: "codex", scale: 0.96, home: [3.22, -0.04, -0.04], rot: [0.04, -0.22, -0.04], radius: 0.58 },
      { kind: "agy", scale: 0.90, home: [-2.50, -1.02, -0.12], rot: [-0.05, 0.20, 0.05], radius: 0.54 },
      { kind: "claude", scale: 0.88, home: [2.68, 1.00, -0.16], rot: [0.08, -0.20, -0.05], radius: 0.52 },
      { kind: "opencode", scale: 0.92, home: [-2.68, 1.00, -0.16], rot: [0.08, 0.20, -0.04], radius: 0.54 },
      { kind: "shell", scale: 0.88, home: [2.50, -1.02, -0.12], rot: [-0.05, -0.20, 0.05], radius: 0.52 },
      { kind: "agy", scale: 0.86, home: [0.0, -1.14, -0.08], rot: [-0.06, 0.04, 0.02], radius: 0.50 },
    ];

    const addEyePair = (
      eyeGroup: THREE.Group,
      eyeGeo: THREE.BufferGeometry,
      eyeMat: THREE.Material,
      spreadX: number,
      catchOffsetZ: number,
      catchOffsetY: number,
      addCatchlight: boolean,
    ): THREE.Object3D[] => {
      const blinkParts: THREE.Object3D[] = [];
      for (const side of [-1, 1]) {
        const eyePivot = new THREE.Group();
        eyePivot.position.set(side * spreadX, 0, 0);

        const eyeMesh = new THREE.Mesh(eyeGeo, eyeMat);
        eyePivot.add(eyeMesh);

        if (addCatchlight) {
          const dot = new THREE.Mesh(catchlightGeo, catchlightMat);
          dot.position.set(-0.017, catchOffsetY, catchOffsetZ);
          eyePivot.add(dot);
        }

        eyeGroup.add(eyePivot);
        blinkParts.push(eyePivot);
      }
      return blinkParts;
    };

    specs.forEach((spec, idx) => {
      const root = new THREE.Group();
      const pos = new THREE.Vector3(...spec.home);
      root.position.copy(pos);
      root.scale.setScalar(spec.scale);

      const baseRot = new THREE.Euler(...spec.rot);
      root.rotation.copy(baseRot);

      let eyeGroup: THREE.Group | null = null;
      const eyeRestPos = new THREE.Vector3();
      let blinkParts: THREE.Object3D[] = [];
      let haloGroup: THREE.Group | null = null;
      let orbitBead: THREE.Mesh | null = null;
      let sparkMesh: THREE.Mesh | null = null;

      switch (spec.kind) {
        case "velox": {
          const vMesh = new THREE.Mesh(veloxVGeo, this.bodyMaterials.velox);
          root.add(vMesh);

          haloGroup = new THREE.Group();
          haloGroup.rotation.set(0.98, -0.34, 0.22);
          const halo = new THREE.Mesh(haloTorusGeo, this.haloMaterial);
          haloGroup.add(halo);

          orbitBead = new THREE.Mesh(orbitBeadGeo, sparkMat);
          orbitBead.position.set(0.78, 0, 0);
          haloGroup.add(orbitBead);
          root.add(haloGroup);

          sparkMesh = new THREE.Mesh(sparkGeo, sparkMat);
          sparkMesh.position.set(0, 0.36, 0.04);
          sparkMesh.rotation.set(0.45, 0.65, 0.0);
          root.add(sparkMesh);
          break;
        }

        case "claude": {
          const bodyMesh = new THREE.Mesh(claudeBodyGeo, this.bodyMaterials.claude);
          root.add(bodyMesh);

          eyeGroup = new THREE.Group();
          eyeRestPos.set(0, 0.12, 0.252);
          eyeGroup.position.copy(eyeRestPos);
          blinkParts = addEyePair(eyeGroup, claudeEyeGeo, darkEyeMat, 0.23, 0.042, 0.055, true);
          root.add(eyeGroup);
          break;
        }

        case "agy": {
          const archMesh = new THREE.Mesh(agyArchGeo, this.bodyMaterials.agy);
          root.add(archMesh);

          eyeGroup = new THREE.Group();
          eyeRestPos.set(0, 0.31, 0.228);
          eyeGroup.position.copy(eyeRestPos);
          blinkParts = addEyePair(eyeGroup, pillEyeGeo, darkEyeMat, 0.145, 0.036, 0.032, true);
          root.add(eyeGroup);
          break;
        }

        case "codex": {
          const cloudMesh = new THREE.Mesh(codexBodyGeo, this.bodyMaterials.codex);
          root.add(cloudMesh);

          eyeGroup = new THREE.Group();
          eyeRestPos.set(0, -0.03, 0.346);
          eyeGroup.position.copy(eyeRestPos);
          const facePivot = new THREE.Group();
          const faceMesh = new THREE.Mesh(codexFaceGeo, codexFaceMat);
          facePivot.add(faceMesh);
          eyeGroup.add(facePivot);
          blinkParts = [facePivot];
          root.add(eyeGroup);
          break;
        }

        case "shell": {
          const tileMesh = new THREE.Mesh(shellBodyGeo, this.bodyMaterials.shell);
          root.add(tileMesh);

          // Crisp raised light `>_` prompt sitting cleanly on the lower half of the slanted slab
          const promptMesh = new THREE.Mesh(shellPromptGeo, shellPromptMat);
          promptMesh.position.set(-0.035, -0.145, 0.224);
          root.add(promptMesh);

          // Expressive glossy eyes in the upper half tracking cursor & blinking
          eyeGroup = new THREE.Group();
          eyeRestPos.set(0.035, 0.145, 0.224);
          eyeGroup.position.copy(eyeRestPos);
          blinkParts = addEyePair(eyeGroup, pillEyeGeo, darkEyeMat, 0.155, 0.036, 0.032, true);
          root.add(eyeGroup);
          break;
        }

        case "opencode": {
          const cubeMesh = new THREE.Mesh(opencodeBodyGeo, this.bodyMaterials.opencode);
          root.add(cubeMesh);

          eyeGroup = new THREE.Group();
          eyeRestPos.set(0, 0.0, 0.372);
          eyeGroup.position.copy(eyeRestPos);

          const brackets = new THREE.Mesh(opencodeBracketsGeo, lilacFaceMat);
          eyeGroup.add(brackets);

          blinkParts = addEyePair(eyeGroup, opencodeEyeGeo, lilacFaceMat, 0.072, 0.034, 0.024, false);
          root.add(eyeGroup);
          break;
        }
      }

      this.clusterGroup.add(root);

      const colliderRadius = spec.radius * spec.scale;
      this.bodies.push({
        kind: spec.kind,
        root,
        eyeGroup,
        eyeRestPos,
        blinkParts,
        haloGroup,
        orbitBead,
        sparkMesh,
        position: pos,
        velocity: new THREE.Vector3(),
        homeOffset: new THREE.Vector3(...spec.home),
        baseRot,
        rotOffset: new THREE.Vector3(),
        angVel: new THREE.Vector3(),
        lookYaw: 0,
        lookPitch: 0,
        eyeOffsetX: 0,
        eyeOffsetY: 0,
        radius: colliderRadius,
        mass: (spec.kind === "velox" ? 1.55 : 0.92) + colliderRadius * 0.72,
        baseScale: spec.scale,
        phase: idx * 0.87 + 0.3,
        bobSpeed: 0.72 + (idx % 5) * 0.11,
        blinkCooldown: 1.4 + ((idx * 1.37) % 3.6),
        blinkAge: -1,
        doubleBlinkQueued: false,
        jumpAge: 99,
        jumpDelay: 0,
        spinImpulseY: 0,
        spinImpulseX: 0,
      });
    });
  }

  updateAndRender(params: AgentsHeroUpdateParams): boolean {
    const {
      renderer,
      dt,
      time,
      viewportW,
      viewportH,
      frustumW,
      frustumH,
      dpr,
      pointerClientX,
      pointerClientY,
      pointerActive,
      heroEnterProgress,
      scrollY,
      scrollVelocity,
      audioAmp,
      reducedMotion,
    } = params;

    // Resolve hero window bounds in viewport CSS pixels
    let left = viewportW * 0.04;
    let top = viewportH * 0.28 - scrollY;
    let width = viewportW * 0.92;
    let height = viewportH * 0.58;

    if (this.anchorEl && this.anchorEl.isConnected) {
      const rect = this.anchorEl.getBoundingClientRect();
      left = rect.left;
      top = rect.top;
      width = rect.width;
      height = rect.height;
    }

    const pad = 120;
    const inViewport =
      width > 12 &&
      height > 12 &&
      top + height > -pad &&
      top < viewportH + pad &&
      left + width > -pad &&
      left < viewportW + pad;

    const exitFade = heroEnterProgress > 0 ? 1 - smoothstep(0.86, 1.0, heroEnterProgress) : 1;
    const targetAlpha = inViewport ? exitFade : 0;
    this.visibilityAlpha = damp(this.visibilityAlpha, targetAlpha, 12, dt);

    if (!inViewport || this.visibilityAlpha < 0.008) {
      return false;
    }

    // Smooth spotlight & pulse transitions
    this.pulseGlow = damp(this.pulseGlow, 0, 2.3, dt);
    this.spotlightStrength = damp(this.spotlightStrength, 0, 1.35, dt);
    const colorLerp = 1 - Math.exp(-5.0 * dt);
    this.currentGlowColor.lerp(this.targetGlowColor, colorLerp);

    const activeKind = SPOTLIGHT_CYCLE[this.spotlightIndex].kind;
    for (const kind of Object.keys(this.bodyMaterials) as AgentKind[]) {
      const mat = this.bodyMaterials[kind];
      const targetBoost = kind === activeKind ? this.spotlightStrength * 0.42 : 0;
      const audioBoost = kind === "velox" ? audioAmp * 0.16 : audioAmp * 0.05;
      mat.emissiveIntensity = damp(
        mat.emissiveIntensity,
        this.baseEmissiveIntensity[kind] + targetBoost + audioBoost,
        8,
        dt,
      );
    }
    this.haloMaterial.emissiveIntensity = damp(
      this.haloMaterial.emissiveIntensity,
      0.78 + this.pulseGlow * 0.55 + audioAmp * 0.32,
      8,
      dt,
    );

    // Match offscreen camera aspect to the exact hero window aspect
    const boxAspect = Math.max(0.45, width / Math.max(1, height));
    if (Math.abs(this.heroCamera.aspect - boxAspect) > 0.004) {
      this.heroCamera.aspect = boxAspect;
      this.heroCamera.updateProjectionMatrix();
    }

    // Keep offscreen MSAA render target crisp at window pixel resolution * dpr
    this.ensureTargetSize(width * dpr, height * dpr);

    // Fit the 14-agent cluster generously inside desktop & portrait mobile frames without edge clipping
    const halfFovRad = THREE.MathUtils.degToRad(HERO_CAMERA_FOV * 0.5);
    const visH = 2 * Math.tan(halfFovRad) * HERO_CAMERA_Z;
    const visW = visH * boxAspect;
    const fitScale = clamp(Math.min(visW / 7.95, visH / 3.75), 0.54, 1.28);
    const clusterScale = fitScale * (1 + audioAmp * 0.022);
    this.clusterGroup.scale.setScalar(clusterScale);

    // Raycast pointer inside hero window NDC space
    let pointerInLocal = false;
    let localNdcX = 0;
    let localNdcY = 0;

    if (pointerActive && !reducedMotion) {
      localNdcX = ((pointerClientX - left) / Math.max(1, width)) * 2 - 1;
      localNdcY = -(((pointerClientY - top) / Math.max(1, height)) * 2 - 1);
      if (Math.abs(localNdcX) <= 1.25 && Math.abs(localNdcY) <= 1.25) {
        this.tmpPointerNdc.set(localNdcX, localNdcY);
        this.raycaster.setFromCamera(this.tmpPointerNdc, this.heroCamera);
        if (this.raycaster.ray.intersectPlane(this.interactionPlane, this.rayHit)) {
          this.rayHit.divideScalar(Math.max(0.1, clusterScale));
          if (this.hasPrevRay) {
            this.pointerVelWorld
              .subVectors(this.rayHit, this.prevRayHit)
              .divideScalar(Math.max(0.008, dt));
            this.pointerVelWorld.clampLength(0, 15);
          } else {
            this.pointerVelWorld.set(0, 0, 0);
            this.hasPrevRay = true;
          }
          this.prevRayHit.copy(this.rayHit);
          pointerInLocal = true;
        }
      } else {
        this.hasPrevRay = false;
      }
    } else {
      this.hasPrevRay = false;
      this.pointerVelWorld.set(0, 0, 0);
    }

    // Subtle studio backlight parallax following cursor
    const lightUniform = this.backdropMaterial.uniforms.uLightOffset.value as THREE.Vector2;
    lightUniform.x = damp(lightUniform.x, pointerInLocal ? clamp(localNdcX, -1, 1) : 0, 3.2, dt);
    lightUniform.y = damp(lightUniform.y, pointerInLocal ? clamp(localNdcY, -1, 1) : 0, 3.2, dt);
    (this.backdropMaterial.uniforms.uGlowColor.value as THREE.Color).copy(this.currentGlowColor);
    this.backdropMaterial.uniforms.uGlowStrength.value = 0.21 + this.pulseGlow * 0.13 + audioAmp * 0.04;

    // N-body elastic physics step
    const stepDt = Math.min(dt, 0.033);
    const substeps = reducedMotion ? 1 : 2;
    const h = stepDt / substeps;
    const motionScale = reducedMotion ? 0.1 : 1.0;

    // Adapt home spread smoothly to container aspect ratio (wide constellation -> tall portrait reflow)
    const spreadX = clamp(boxAspect / 1.98, 0.5, 1.15);
    const spreadY = clamp(1.94 / Math.max(0.6, boxAspect), 0.78, 2.05);

    for (let s = 0; s < substeps; s++) {
      for (const b of this.bodies) {
        const bobAmp = b.kind === "velox" ? 0.065 : 0.095;
        const ox = b.homeOffset.x * spreadX + Math.sin(time * b.bobSpeed * 0.72 + b.phase) * bobAmp * motionScale;
        const oy = b.homeOffset.y * spreadY + Math.cos(time * b.bobSpeed + b.phase * 1.2) * bobAmp * motionScale;
        const oz = b.homeOffset.z + Math.sin(time * 0.48 + b.phase * 0.8) * 0.075 * motionScale;

        // Cohesive spring pulling softly back to studio composition (minimal center crush so faces stay clear)
        const stiffness = b.kind === "velox" ? 10.5 : 8.2;
        this.tmpForce.set(ox - b.position.x, oy - b.position.y, oz - b.position.z).multiplyScalar(stiffness);
        this.tmpForce.addScaledVector(b.position, b.kind === "velox" ? -0.2 : -0.32);

        // Gentle vertical scroll inertia
        this.tmpForce.y += clamp(scrollVelocity * 0.024, -2.2, 2.2) * motionScale;

        // Cursor raycast repulsion + playful wobble torque
        if (pointerInLocal) {
          this.tmpDelta.subVectors(b.position, this.rayHit);
          const distSq = this.tmpDelta.lengthSq();
          const repelRadius = (b.kind === "velox" ? 1.15 : 1.5) + b.radius;
          if (distSq < repelRadius * repelRadius && distSq > 1e-5) {
            const dist = Math.sqrt(distSq);
            const falloff = 1 - dist / repelRadius;
            const speedBoost = this.pointerVelWorld.length() * 1.35;
            const push = falloff * falloff * ((b.kind === "velox" ? 14.0 : 25.0) + speedBoost);
            this.tmpDelta.divideScalar(dist);
            this.tmpForce.addScaledVector(this.tmpDelta, push);
            this.tmpForce.z += (b.position.z >= 0 ? 1 : -1) * falloff * 3.2;

            // Gentle playful tilt from cursor nudge (never uncontrolled tumbling)
            b.angVel.x += -this.tmpDelta.y * falloff * h * 4.2;
            b.angVel.y += this.tmpDelta.x * falloff * h * 4.6;
            b.angVel.z += (this.tmpDelta.x * this.pointerVelWorld.y - this.tmpDelta.y * this.pointerVelWorld.x) * falloff * h * 0.14;
          }
        }

        b.velocity.addScaledVector(this.tmpForce, h / b.mass);
        b.velocity.multiplyScalar(Math.exp(-3.6 * h));
        b.position.addScaledVector(b.velocity, h);
      }

      // Pairwise elastic collisions keep all 14 vinyl figurines crisp and non-clipping
      const count = this.bodies.length;
      for (let i = 0; i < count; i++) {
        const a = this.bodies[i];
        for (let j = i + 1; j < count; j++) {
          const b = this.bodies[j];
          this.tmpDelta.subVectors(b.position, a.position);
          const minDist = a.radius + b.radius + 0.03;
          const distSq = this.tmpDelta.lengthSq();
          if (distSq < minDist * minDist && distSq > 1e-6) {
            const dist = Math.sqrt(distSq);
            const nx = this.tmpDelta.x / dist;
            const ny = this.tmpDelta.y / dist;
            const nz = this.tmpDelta.z / dist;
            const overlap = minDist - dist;

            const invMassA = 1 / a.mass;
            const invMassB = 1 / b.mass;
            const invSum = invMassA + invMassB;

            const sep = (overlap * 0.8) / invSum;
            a.position.x -= nx * sep * invMassA;
            a.position.y -= ny * sep * invMassA;
            a.position.z -= nz * sep * invMassA;
            b.position.x += nx * sep * invMassB;
            b.position.y += ny * sep * invMassB;
            b.position.z += nz * sep * invMassB;

            const rvx = b.velocity.x - a.velocity.x;
            const rvy = b.velocity.y - a.velocity.y;
            const rvz = b.velocity.z - a.velocity.z;
            const velAlongNormal = rvx * nx + rvy * ny + rvz * nz;
            if (velAlongNormal < 0) {
              const restitution = 0.52;
              const jImp = (-(1 + restitution) * velAlongNormal) / invSum;
              a.velocity.x -= nx * jImp * invMassA;
              a.velocity.y -= ny * jImp * invMassA;
              a.velocity.z -= nz * jImp * invMassA;
              b.velocity.x += nx * jImp * invMassB;
              b.velocity.y += ny * jImp * invMassB;
              b.velocity.z += nz * jImp * invMassB;

              const wobbleKick = Math.min(1.4, Math.abs(velAlongNormal) * 0.36);
              a.angVel.x += ny * wobbleKick;
              a.angVel.y -= nx * wobbleKick;
              b.angVel.x -= ny * wobbleKick;
              b.angVel.y += nx * wobbleKick;
            }
          }
        }
      }
    }

    // Apply transforms, front-facing spring wobble, cursor eye-tracking, blinking & squash-stretch
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      b.root.position.copy(b.position);

      // Rotational spring pulls wobble offsets cleanly back to front-facing
      b.angVel.x += -b.rotOffset.x * 16.0 * stepDt;
      b.angVel.y += -b.rotOffset.y * 16.0 * stepDt;
      b.angVel.z += -b.rotOffset.z * 16.0 * stepDt;
      const angDamp = Math.exp(-5.4 * stepDt);
      b.angVel.multiplyScalar(angDamp);
      b.rotOffset.addScaledVector(b.angVel, stepDt);
      b.rotOffset.x = clamp(b.rotOffset.x, -0.58, 0.58);
      b.rotOffset.y = clamp(b.rotOffset.y, -0.78, 0.78);
      b.rotOffset.z = clamp(b.rotOffset.z, -0.48, 0.48);

      // Smoothly decay celebratory click spin back toward 0 (full 360 twirl lands upright!)
      b.spinImpulseY = damp(b.spinImpulseY, 0, 5.2, stepDt);
      b.spinImpulseX = damp(b.spinImpulseX, 0, 6.0, stepDt);

      // Cursor look-at (body turns curiously + eyes dart toward the raycast point)
      let targetLookYaw = Math.sin(time * 0.42 + b.phase) * 0.08 * motionScale;
      let targetLookPitch = Math.cos(time * 0.36 + b.phase * 1.3) * 0.05 * motionScale;
      let targetEyeX = Math.sin(time * 0.65 + b.phase * 1.7) * 0.014 * motionScale;
      let targetEyeY = Math.cos(time * 0.52 + b.phase * 0.9) * 0.008 * motionScale;

      if (pointerInLocal) {
        const dx = this.rayHit.x - b.position.x;
        const dy = this.rayHit.y - b.position.y;
        const dz = 2.6 - b.position.z * 0.35;
        const maxYaw = b.kind === "velox" ? 0.24 : 0.38;
        const maxPitch = b.kind === "velox" ? 0.18 : 0.26;
        targetLookYaw = clamp(Math.atan2(dx, dz) * 0.68, -maxYaw, maxYaw);
        targetLookPitch = clamp(-Math.atan2(dy, dz) * 0.58, -maxPitch, maxPitch);

        const dist2d = Math.hypot(dx, dy) + 0.65;
        targetEyeX = clamp((dx / dist2d) * 0.042, -0.036, 0.036);
        targetEyeY = clamp((dy / dist2d) * 0.032, -0.026, 0.026);
      }

      b.lookYaw = damp(b.lookYaw, targetLookYaw, 6.5, stepDt);
      b.lookPitch = damp(b.lookPitch, targetLookPitch, 6.5, stepDt);

      // Gentle idle float wobble (never spinning out of control)
      const idlePitch = Math.sin(time * b.bobSpeed * 0.85 + b.phase) * 0.065 * motionScale;
      const idleYaw = Math.cos(time * b.bobSpeed * 0.62 + b.phase * 1.4) * 0.085 * motionScale;
      const idleRoll = Math.sin(time * b.bobSpeed * 0.74 + b.phase * 0.7) * 0.06 * motionScale;

      b.root.rotation.set(
        b.baseRot.x + idlePitch + b.lookPitch + b.rotOffset.x + b.spinImpulseX,
        b.baseRot.y + idleYaw + b.lookYaw + b.rotOffset.y + b.spinImpulseY,
        b.baseRot.z + idleRoll + b.rotOffset.z,
      );

      // Squash & stretch hop curve on click pulse + subtle audio pulse
      let squashY = 1.0;
      let squashXZ = 1.0;
      if (b.jumpAge < 0.85) {
        b.jumpAge += stepDt;
        if (b.jumpAge > 0) {
          const jt = b.jumpAge;
          // Damped elastic bounce: brief squash -> lively stretch -> settle
          const env = Math.exp(-5.8 * jt);
          const wave = Math.sin(jt * 19.0 - 0.55);
          squashY = 1 + wave * env * 0.22;
          squashXZ = 1 / Math.sqrt(Math.max(0.65, squashY));
        }
      }

      const audioPulse = 1 + audioAmp * 0.038 * (0.65 + 0.35 * Math.sin(time * 4.2 + b.phase));
      const highlightBoost = b.kind === activeKind ? 1 + this.spotlightStrength * 0.045 : 1;
      const s = b.baseScale * audioPulse * highlightBoost;
      b.root.scale.set(s * squashXZ, s * squashY, s * squashXZ);

      // Eye tracking + random organic blinking (~125ms)
      if (b.eyeGroup) {
        b.eyeOffsetX = damp(b.eyeOffsetX, targetEyeX, 11, stepDt);
        b.eyeOffsetY = damp(b.eyeOffsetY, targetEyeY, 11, stepDt);
        b.eyeGroup.position.set(
          b.eyeRestPos.x + b.eyeOffsetX,
          b.eyeRestPos.y + b.eyeOffsetY,
          b.eyeRestPos.z,
        );

        let blinkScaleY = 1.0;
        let blinkScaleX = 1.0;
        if (!reducedMotion && b.blinkParts.length > 0) {
          if (b.blinkAge >= 0) {
            b.blinkAge += stepDt;
            const blinkDur = 0.13;
            if (b.blinkAge < blinkDur) {
              const p = b.blinkAge / blinkDur;
              const closeAmt = Math.sin(p * Math.PI);
              const shaped = closeAmt * closeAmt;
              blinkScaleY = 1 - shaped * 0.9; // down to 0.1 at peak blink
              blinkScaleX = 1 + shaped * 0.08;
            } else {
              b.blinkAge = -1;
              if (b.doubleBlinkQueued) {
                b.doubleBlinkQueued = false;
                b.blinkCooldown = 0.14;
              } else {
                // Deterministic-feeling organic interval (2.2s - 5.4s)
                const jitter = Math.abs(Math.sin(time * 1.7 + b.phase * 3.1));
                b.blinkCooldown = 2.2 + jitter * 3.2;
                b.doubleBlinkQueued = jitter > 0.84;
              }
            }
          } else {
            b.blinkCooldown -= stepDt;
            if (b.blinkCooldown <= 0) {
              b.blinkAge = 0;
            }
          }
        }

        for (const part of b.blinkParts) {
          part.scale.set(blinkScaleX, blinkScaleY, 1);
        }
      }

      // Velox centerpiece: graceful Saturn-tilted orbital pink halo + floating inner spark jewel
      if (b.haloGroup) {
        const orbitRate = motionScale * (0.64 + this.pulseGlow * 1.5);
        b.haloGroup.rotation.z += orbitRate * stepDt;
        b.haloGroup.rotation.x = 0.98 + Math.sin(time * 0.68) * 0.14 * motionScale;
        b.haloGroup.rotation.y = -0.34 + Math.cos(time * 0.54) * 0.16 * motionScale;
      }
      if (b.sparkMesh) {
        b.sparkMesh.position.y = 0.36 + Math.sin(time * 2.1) * 0.04 * motionScale;
        b.sparkMesh.rotation.y += 1.25 * motionScale * stepDt;
        b.sparkMesh.rotation.x = 0.36 + Math.sin(time * 1.4) * 0.16 * motionScale;
      }
    }

    // 1. Render 3D agents into MSAA offscreen target (preserving renderer clear state)
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevClearColor = renderer.getClearColor(this.tmpClearColor);
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.autoClear = true;
    renderer.setRenderTarget(this.renderTarget);
    renderer.render(this.offscreenScene, this.heroCamera);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClearColor, prevClearAlpha);
    renderer.autoClear = prevAutoClear;

    // 2. Align rounded-rect composite quad pixel-for-pixel to heroAnchor DOMRect at z = 0
    const worldW = (width / Math.max(1, viewportW)) * frustumW;
    const worldH = (height / Math.max(1, viewportH)) * frustumH;
    const worldX = ((left + width * 0.5) / Math.max(1, viewportW) - 0.5) * frustumW;
    const worldY = (0.5 - (top + height * 0.5) / Math.max(1, viewportH)) * frustumH;

    this.compositeMesh.position.set(worldX, worldY, 0);
    this.compositeMesh.scale.set(worldW, worldH, 1);

    this.compositeMaterial.uniforms.uSizePx.value.set(width, height);
    this.compositeMaterial.uniforms.uOpacity.value = clamp(this.visibilityAlpha, 0, 1);
    this.compositeMaterial.uniforms.uPulseGlow.value = this.pulseGlow;
    this.compositeMaterial.uniforms.uAccentGlow.value.copy(this.currentGlowColor);

    return true;
  }

  dispose(): void {
    for (const geo of this.geometries) geo.dispose();
    for (const mat of this.materials) mat.dispose();
    this.envTexture.dispose();
    this.renderTarget.dispose();
    this.compositeMesh.geometry.dispose();
    this.compositeMaterial.dispose();
  }
}
