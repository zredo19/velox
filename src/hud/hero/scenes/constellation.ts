/**
 * SWARM CONSTELLATION — warm copper/peach depth-of-field bokeh particle cloud
 * framing a deterministic leader -> vassal session graph, glowing bokeh nodes
 * with bright rims, geodesic cluster wireframes, curved hot-pink message arcs,
 * animated message pulses, and ~8 crisp sprite labels.
 *
 * GPU dust DoF + instanced bokeh billboards; zero per-frame allocations inside
 * update(). No DOM usage (Worker-safe).
 */
import * as THREE from "three";
import type { HudEvent, HudLink, HudSession, HudSignals } from "../../data/types";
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
  bg: "#08060a",
  primary: "#ffb38a",
  secondary: "#ff3d7f",
  accent: "#ffe9d6",
  ink: "#efe2d8",
};

const TIER_SCALE: readonly number[] = [0.12, 0.28, 0.50, 0.85];

const MAX_DUST = 20_000;
const MAX_NODES = 64;
const MAX_LINKS = 128;
const ARC_SEGMENTS = 20;
const MAX_PULSES = 14;
const PULSE_TAIL_SEGS = 12;
const MAX_LABELS = 8;
const MAX_ANCHORS = 5;
const MAX_CAGE_CLUSTERS = 8;
const CAGE_LINES_PER_CLUSTER = 72;

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h / 4294967296;
}

function truncateText(value: string, maxLen: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1))}…`;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// -----------------------------------------------------------------------------
// Depth-of-field bokeh dust cloud (20k motes, 1 draw call)
// -----------------------------------------------------------------------------

const DUST_VERT = /* glsl */ `
  attribute vec4 aDust; // x: baseSize, y: hueMix (0 copper -> 1 peach/cream, >0.88 pink spark), z: speed, w: seed

  uniform float uTime;
  uniform float uFocusDist;
  uniform float uEnergy;
  uniform float uDpr;

  varying float vCoc;
  varying float vAlpha;
  varying float vHue;
  varying float vSeed;

  void main() {
    float baseSize = aDust.x;
    float hueMix = aDust.y;
    float speed = aDust.z;
    float seed = aDust.w;

    // Gentle orbital breathing so the whole volume feels suspended in space.
    float ang = uTime * speed * 0.045;
    float ca = cos(ang);
    float sa = sin(ang);
    vec3 p = vec3(
      position.x * ca - position.z * sa,
      position.y + sin(uTime * (0.28 + speed * 0.2) + seed * 12.566) * 0.14,
      position.x * sa + position.z * ca
    );

    vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
    float viewDist = max(-mvPos.z, 0.6);

    // Fake photographic depth of field centered on the active session focal plane.
    float coc = clamp(abs(viewDist - uFocusDist) / 4.2, 0.0, 1.0);
    float twinkle = 0.65 + 0.35 * sin(uTime * (1.4 + seed * 3.8) + seed * 41.3);

    // Pinpoint motes at the focal plane; delicate bokeh disks when defocused (no screen-filling blobs).
    float isHeroOrb = step(0.965, seed);
    float focalPx = baseSize * (7.5 / viewDist);
    float bokehPx = baseSize * (isHeroOrb > 0.5 ? (16.0 + coc * 32.0) : (6.5 + coc * 13.0)) * (1.0 / max(viewDist * 0.65, 1.0));
    gl_PointSize = clamp(mix(focalPx, bokehPx, coc) * uDpr, 1.0, isHeroOrb > 0.5 ? 20.0 : 8.0);

    // Energy-conserving brightness drop keeps dark negative space rich and cinematic.
    float energyKeep = 1.0 / (1.0 + coc * coc * 11.5);
    vCoc = coc;
    float baseA = isHeroOrb > 0.5 ? 0.068 : 0.052;
    vAlpha = clamp((baseA + energyKeep * 0.28) * twinkle * (0.76 + uEnergy * 0.28), 0.01, 0.42);
    vHue = hueMix;
    vSeed = seed;

    gl_Position = projectionMatrix * mvPos;
  }
`;

const DUST_FRAG = /* glsl */ `
  varying float vCoc;
  varying float vAlpha;
  varying float vHue;
  varying float vSeed;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;

    // Sharp Gaussian when in focus; skip bokeh rim math for sharp pinpoint motes.
    float shape;
    if (vCoc < 0.08) {
      shape = exp(-d * d * 28.0);
    } else {
      float sharp = exp(-d * d * 28.0);
      float disc = smoothstep(0.50, 0.39, d);
      float rim = exp(-pow((d - 0.37) * 14.0, 2.0)) * 0.62;
      shape = mix(sharp, disc * 0.52 + rim, smoothstep(0.08, 0.62, vCoc));
    }

    vec3 deepCopper = vec3(0.74, 0.34, 0.16);
    vec3 peach      = vec3(1.00, 0.68, 0.48);
    vec3 cream      = vec3(1.00, 0.90, 0.78);
    vec3 hotPink    = vec3(1.00, 0.24, 0.50);

    vec3 col = mix(deepCopper, peach, smoothstep(0.0, 0.65, vHue));
    col = mix(col, cream, smoothstep(0.60, 0.88, vHue));
    if (vHue > 0.88) {
      col = mix(col, hotPink, 0.82);
    }

    // Subtle hue warmth shift on far out-of-focus orbs.
    col *= 0.85 + 0.15 * sin(vSeed * 19.3);

    float alpha = shape * vAlpha;
    gl_FragColor = vec4(col * 0.72, alpha);
  }
`;

// -----------------------------------------------------------------------------
// Instanced bokeh session nodes (billboarded quads, 1 draw call)
// -----------------------------------------------------------------------------

const NODE_VERT = /* glsl */ `
  attribute vec4 aNodeMeta; // x: state (0 sleep, 1 idle, 2 working, 3 blocked), y: isActive, z: phase, w: radius

  uniform float uTime;

  varying vec2 vUv;
  varying float vState;
  varying float vActive;
  varying float vPhase;

  void main() {
    vUv = uv;
    vState = aNodeMeta.x;
    vActive = aNodeMeta.y;
    vPhase = aNodeMeta.z;

    float radius = aNodeMeta.w;
    if (radius <= 0.001) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    // Working nodes breathe larger; active node gets a wider halo canvas for flare streak.
    float pulse = vState > 1.5 && vState < 2.5
      ? 1.0 + 0.16 * sin(uTime * 3.4 + vPhase * 6.28318)
      : vState > 2.5
        ? 1.0 + 0.12 * sin(uTime * 4.8 + vPhase * 6.28318)
        : 1.0;

    float quadScale = radius * pulse * (vActive > 0.5 ? 3.1 : 2.1);

    // Camera-facing billboard using instanceMatrix translation column.
    vec3 center = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 worldPos = center + (camRight * position.x + camUp * position.y) * quadScale;

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const NODE_FRAG = /* glsl */ `
  uniform float uTime;

  varying vec2 vUv;
  varying float vState;
  varying float vActive;
  varying float vPhase;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;

    // Inner glowing bokeh core + crisp bright aperture rim.
    float coreR = vActive > 0.5 ? 0.24 : 0.34;
    float disc = smoothstep(coreR + 0.08, coreR - 0.06, r);
    float rim = exp(-pow((r - coreR) * (vActive > 0.5 ? 24.0 : 18.0), 2.0));
    float halo = exp(-r * r * (vActive > 0.5 ? 4.8 : 6.5));
    float hotspot = exp(-r * r * 28.0);

    // Subtle expanding ping ring on working and blocked nodes.
    float ping = 0.0;
    if (vState > 1.5) {
      float cycle = fract(uTime * (vState > 2.5 ? 0.9 : 0.55) + vPhase);
      float ringR = coreR + cycle * 0.56;
      ping = exp(-pow((r - ringR) * 26.0, 2.0)) * (1.0 - cycle) * 0.72;
    }

    // Active node horizontal anamorphic lens flare (echoes constellation_bokeh.jpg).
    float flare = 0.0;
    if (vActive > 0.5) {
      flare = exp(-abs(p.y) * 58.0) * exp(-abs(p.x) * 2.1) * 0.85;
      flare += exp(-pow((r - 0.44) * 32.0, 2.0)) * 0.25;
    }

    vec3 copper  = vec3(1.00, 0.66, 0.46);
    vec3 cream   = vec3(1.22, 1.04, 0.88);
    vec3 amber   = vec3(1.18, 0.68, 0.14);
    vec3 hotPink = vec3(1.05, 0.26, 0.54);
    vec3 sleepC  = vec3(0.46, 0.28, 0.24);

    vec3 baseCol = copper;
    float bright = 0.72;
    if (vState < 0.5) {
      // Sleeping: dim warm plum-copper.
      baseCol = sleepC;
      bright = 0.28;
    } else if (vState > 2.5) {
      // Blocked: crisp amber warning beacon.
      baseCol = amber;
      bright = 0.94;
    } else if (vState > 1.5) {
      // Working: glowing peach-cream with crisp rim.
      baseCol = mix(copper, cream, 0.38);
      bright = 0.88;
    }

    if (vActive > 0.5) {
      baseCol = mix(baseCol, cream, 0.34);
      bright = max(bright, 0.96);
    }

    vec3 col = baseCol * (disc * 0.28 + halo * 0.38) +
               mix(baseCol, cream, 0.58) * (rim * 0.96 + hotspot * 0.78) +
               mix(baseCol, vState > 2.5 ? amber : hotPink, 0.62) * ping +
               cream * flare * 0.75;

    float alpha = clamp((disc * 0.42 + halo * 0.36 + rim * 0.86 + hotspot * 0.72 + ping * 0.85 + flare * 0.75) * bright, 0.0, 0.96);
    if (alpha < 0.004 || r > 1.0) discard;

    gl_FragColor = vec4(col, alpha);
  }
`;

// -----------------------------------------------------------------------------
// Curved links & message pulses (1 draw call each)
// -----------------------------------------------------------------------------

const LINK_VERT = /* glsl */ `
  attribute vec4 aColor; // rgb + alpha

  varying vec4 vColor;

  void main() {
    vColor = aColor;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const LINK_FRAG = /* glsl */ `
  varying vec4 vColor;
  void main() {
    if (vColor.a <= 0.002) discard;
    gl_FragColor = vec4(vColor.rgb, vColor.a);
  }
`;

interface NodeLayout {
  id: string;
  title: string;
  agent: string;
  state: HudSession["state"];
  leaderId: string | null;
  isActive: boolean;
  bytesPerSec: number;
  lastAction: string | null;
  taskTitle: string | null;
  isLeader: boolean;
  basePos: THREE.Vector3;
  pos: THREE.Vector3;
  orbitCenter: THREE.Vector3;
  orbitR: number;
  orbitSpeed: number;
  orbitAngle: number;
  orbitTilt: number;
  orbitPhase: number;
  radius: number;
}

interface ActivePulse {
  from: THREE.Vector3;
  to: THREE.Vector3;
  ctrl: THREE.Vector3;
  age: number;
  active: boolean;
}

function buildDust(dpr: number): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.Points;
} {
  const rng = createRng(0x557e11);
  const positions = new Float32Array(MAX_DUST * 3);
  const attrs = new Float32Array(MAX_DUST * 4);

  for (let i = 0; i < MAX_DUST; i++) {
    const bucket = rng();
    let x = 0;
    let y = 0;
    let z = 0;
    let size = 1.0;

    if (bucket < 0.42) {
      // Mid constellation nebula shell wrapping the cluster volume.
      const u = rng() * Math.PI * 2;
      const cosPhi = 2 * rng() - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      const r = 1.2 + Math.pow(rng(), 0.72) * 3.8;
      x = r * sinPhi * Math.cos(u) * 1.3;
      y = r * cosPhi * 0.78;
      z = r * sinPhi * Math.sin(u) * 1.1;
      size = 0.75 + rng() * 1.15;
    } else if (bucket < 0.72) {
      // Lower sweeping warm bokeh mist plane echoing constellation_bokeh.jpg.
      const u = rng() * Math.PI * 2;
      const r = Math.pow(rng(), 0.65) * 6.8;
      x = Math.cos(u) * r * 1.2;
      y = -1.25 - rng() * 1.85 + Math.sin(u * 2.0) * 0.35;
      z = Math.sin(u) * r * 0.95;
      size = 0.95 + rng() * 1.45;
    } else if (bucket < 0.88) {
      // Foreground out-of-focus bokeh orbs for cinema depth of field.
      x = (rng() - 0.5) * 9.5;
      y = (rng() - 0.5) * 5.2;
      z = 3.2 + rng() * 3.6;
      size = 1.3 + rng() * 2.0;
    } else {
      // Far warm space haze.
      const u = rng() * Math.PI * 2;
      const cosPhi = 2 * rng() - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      const r = 6.2 + rng() * 7.0;
      x = r * sinPhi * Math.cos(u);
      y = r * cosPhi * 0.75;
      z = r * sinPhi * Math.sin(u);
      size = 0.7 + rng() * 1.2;
    }

    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;

    attrs[i * 4] = size;
    // Skew warm copper/peach/cream with ~10% hot-pink sparks.
    attrs[i * 4 + 1] = rng() < 0.08 ? 0.92 + rng() * 0.08 : rng() * 0.86;
    attrs[i * 4 + 2] = 0.4 + rng() * 1.1;
    attrs[i * 4 + 3] = rng();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aDust", new THREE.BufferAttribute(attrs, 4));
  geometry.setDrawRange(0, MAX_DUST);

  const material = new THREE.ShaderMaterial({
    vertexShader: DUST_VERT,
    fragmentShader: DUST_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uFocusDist: { value: 6.5 },
      uEnergy: { value: 0.4 },
      uDpr: { value: dpr },
    },
  });

  const object = new THREE.Points(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 0;
  return { geometry, material, object };
}

function buildNodes(): {
  geometry: THREE.PlaneGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.InstancedMesh;
  metaAttr: THREE.InstancedBufferAttribute;
} {
  const geometry = new THREE.PlaneGeometry(1, 1, 1, 1);
  const metaData = new Float32Array(MAX_NODES * 4);
  const metaAttr = new THREE.InstancedBufferAttribute(metaData, 4);
  geometry.setAttribute("aNodeMeta", metaAttr);

  const material = new THREE.ShaderMaterial({
    vertexShader: NODE_VERT,
    fragmentShader: NODE_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
    },
  });

  const object = new THREE.InstancedMesh(geometry, material, MAX_NODES);
  object.count = 0;
  object.frustumCulled = false;
  object.renderOrder = 3;
  return { geometry, material, object, metaAttr };
}

function buildClusterCages(): {
  geometry: THREE.BufferGeometry;
  material: THREE.LineBasicMaterial;
  object: THREE.LineSegments;
  positions: Float32Array;
  template: Float32Array;
} {
  const rng = createRng(0xcafe12);
  const template = new Float32Array(CAGE_LINES_PER_CLUSTER * 2 * 3);
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < 24; i++) {
    const u = rng() * Math.PI * 2;
    const c = 2 * rng() - 1;
    const s = Math.sqrt(Math.max(0, 1 - c * c));
    const r = 0.55 + rng() * 0.65;
    points.push(new THREE.Vector3(r * s * Math.cos(u), r * c * 0.85, r * s * Math.sin(u)));
  }

  let ptr = 0;
  for (let i = 0; i < CAGE_LINES_PER_CLUSTER; i++) {
    const a = points[i % points.length];
    const b = points[(i * 7 + 3 + (i % 5)) % points.length];
    template[ptr++] = a.x;
    template[ptr++] = a.y;
    template[ptr++] = a.z;
    template[ptr++] = b.x;
    template[ptr++] = b.y;
    template[ptr++] = b.z;
  }

  const positions = new Float32Array(MAX_CAGE_CLUSTERS * CAGE_LINES_PER_CLUSTER * 2 * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setDrawRange(0, 0);

  const material = new THREE.LineBasicMaterial({
    color: new THREE.Color("#e6a868"),
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const object = new THREE.LineSegments(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 1;
  return { geometry, material, object, positions, template };
}

function buildLinkLines(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.LineSegments;
  positions: Float32Array;
  colors: Float32Array;
} {
  const maxVerts = MAX_LINKS * ARC_SEGMENTS * 2;
  const positions = new Float32Array(maxVerts * 3);
  const colors = new Float32Array(maxVerts * 4);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 4));
  geometry.setDrawRange(0, 0);

  const material = new THREE.ShaderMaterial({
    vertexShader: LINK_VERT,
    fragmentShader: LINK_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const object = new THREE.LineSegments(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 2;
  return { geometry, material, object, positions, colors };
}

function buildPulseLines(): {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  object: THREE.LineSegments;
  positions: Float32Array;
  colors: Float32Array;
} {
  const maxVerts = MAX_PULSES * PULSE_TAIL_SEGS * 2;
  const positions = new Float32Array(maxVerts * 3);
  const colors = new Float32Array(maxVerts * 4);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 4));
  geometry.setDrawRange(0, 0);

  const material = new THREE.ShaderMaterial({
    vertexShader: LINK_VERT,
    fragmentShader: LINK_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const object = new THREE.LineSegments(geometry, material);
  object.frustumCulled = false;
  object.renderOrder = 4;
  return { geometry, material, object, positions, colors };
}

export const createConstellationScene: HeroSceneFactory = (): HeroScene => {
  let ctxRef: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let dust: ReturnType<typeof buildDust> | null = null;
  let nodesMesh: ReturnType<typeof buildNodes> | null = null;
  let cages: ReturnType<typeof buildClusterCages> | null = null;
  let linksLines: ReturnType<typeof buildLinkLines> | null = null;
  let pulseLines: ReturnType<typeof buildPulseLines> | null = null;
  let labelGroup: THREE.Group | null = null;
  const microSprites: THREE.Sprite[] = [];
  const panelHandles: PanelHandle[] = [];
  let lastPanelUpdateAt = -1;
  const focusObj: HeroFocus = {
    target: new THREE.Vector3(0, 0.08, 0),
    radius: 6.45,
    minZoom: 0.42,
    maxZoom: 2.2,
  };

  let smoothEnergy = 0.4;
  let smoothFocusDist = 6.5;
  let lastLayoutHash = "";
  let lastLabelHash = "";
  let lastSignalsAt = 0;

  const nodeLayouts: NodeLayout[] = [];
  const nodeById = new Map<string, NodeLayout>();
  const activeLinks: { from: NodeLayout; to: NodeLayout; brightness: number; isHierarchy: boolean; hot: number }[] = [];
  const pulses: ActivePulse[] = Array.from({ length: MAX_PULSES }, () => ({
    from: new THREE.Vector3(),
    to: new THREE.Vector3(),
    ctrl: new THREE.Vector3(),
    age: 0,
    active: false,
  }));
  let pulseCursor = 0;

  // Managed sprite label pool (disposed via ctx.text.dispose).
  const activeSprites: { nodeId: string; sprite: THREE.Sprite }[] = [];

  // Reusable scratch objects (zero per-frame allocations).
  const scratchMatrix = new THREE.Matrix4();
  const scratchTarget = new THREE.Vector3();
  const smoothTarget = new THREE.Vector3(0, 0, 0);
  const scratchPosA = new THREE.Vector3();
  const scratchPosB = new THREE.Vector3();
  const scratchCtrl = new THREE.Vector3();
  const scratchMid = new THREE.Vector3();
  const anchorPool: HeroAnchor[] = Array.from({ length: MAX_ANCHORS }, (_, i) => ({
    id: `const-anchor-${i}`,
    position: new THREE.Vector3(),
    label: "",
    sub: undefined,
    tone: "primary",
  }));
  const anchorNodeIds: string[] = [];
  let activeAnchorCount = 0;

  function clearSprites(): void {
    if (!ctxRef || !labelGroup) return;
    for (let i = 0; i < activeSprites.length; i++) {
      labelGroup.remove(activeSprites[i].sprite);
      ctxRef.text.dispose(activeSprites[i].sprite);
    }
    activeSprites.length = 0;
  }

  function applyQuality(q: QualityTier): void {
    const scale = TIER_SCALE[q] ?? 1;
    if (dust) {
      dust.geometry.setDrawRange(0, Math.max(1500, Math.round(MAX_DUST * scale)));
    }
  }

  function nodePriority(n: NodeLayout): number {
    if (n.isActive) return 5;
    if (n.state === "blocked") return 4;
    if (n.state === "working") return 3;
    if (n.isLeader) return 2;
    if (n.state === "idle") return 1;
    return 0;
  }

  function fireMessagePulse(fromId: string, toId: string): void {
    const fromNode = nodeById.get(fromId);
    const toNode = nodeById.get(toId);
    if (!fromNode || !toNode) return;
    const p = pulses[pulseCursor % MAX_PULSES];
    pulseCursor++;
    p.from.copy(fromNode.pos);
    p.to.copy(toNode.pos);
    p.ctrl.copy(fromNode.pos).add(toNode.pos).multiplyScalar(0.5);
    const dist = fromNode.pos.distanceTo(toNode.pos);
    p.ctrl.y += 0.35 + Math.min(1.4, dist * 0.28);
    p.age = 0;
    p.active = true;
  }

  function evalQuadratic(a: THREE.Vector3, c: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): void {
    const it = 1 - t;
    out.set(
      it * it * a.x + 2 * it * t * c.x + t * t * b.x,
      it * it * a.y + 2 * it * t * c.y + t * t * b.y,
      it * it * a.z + 2 * it * t * c.z + t * t * b.z,
    );
  }

  function rebuildLayout(signals: HudSignals): void {
    let aliveCount = 0;
    let hash = `${signals.links.length}`;
    for (let i = 0; i < signals.sessions.length && aliveCount < MAX_NODES; i++) {
      const s = signals.sessions[i];
      if (s.state === "exited") continue;
      aliveCount++;
      hash += `;${s.id}:${s.leaderId ?? ""}:${s.state}:${s.isActive ? 1 : 0}:${s.title}:${s.lastAction ?? ""}`;
    }
    hash = `${aliveCount}|${hash}`;
    for (let i = 0; i < signals.links.length && i < 24; i++) {
      const l = signals.links[i];
      hash += `|${l.from}>${l.to}:${l.delivered}`;
    }

    if (hash === lastLayoutHash) return;
    lastLayoutHash = hash;
    lastSignalsAt = signals.at;

    const sessions = signals.sessions.filter((s) => s.state !== "exited").slice(0, MAX_NODES);

    // Identify leaders (nodes that have at least one vassal pointing to them).
    const leaderSet = new Set<string>();
    const vassalsByLeader = new Map<string, HudSession[]>();
    for (let i = 0; i < sessions.length; i++) {
      const s = sessions[i];
      if (s.leaderId && sessions.some((other) => other.id === s.leaderId)) {
        leaderSet.add(s.leaderId);
        let list = vassalsByLeader.get(s.leaderId);
        if (!list) {
          list = [];
          vassalsByLeader.set(s.leaderId, list);
        }
        list.push(s);
      }
    }

    const leaders = sessions.filter((s) => leaderSet.has(s.id));
    const standalones = sessions.filter((s) => !leaderSet.has(s.id) && !(s.leaderId && leaderSet.has(s.leaderId)));

    // Keep previous live positions when nodes persist to avoid abrupt pops.
    const prevPos = new Map<string, THREE.Vector3>();
    for (let i = 0; i < nodeLayouts.length; i++) {
      prevPos.set(nodeLayouts[i].id, nodeLayouts[i].pos.clone());
    }

    nodeLayouts.length = 0;
    nodeById.clear();

    // Place leaders deterministically at cluster centers.
    const clusterR = leaders.length <= 1 ? 0 : 1.75 + Math.min(1.1, leaders.length * 0.22);
    for (let i = 0; i < leaders.length; i++) {
      const s = leaders[i];
      const h = hashString(s.id);
      const ang = leaders.length === 1 ? 0 : (i / leaders.length) * Math.PI * 2 + 0.35;
      const cx = Math.cos(ang) * clusterR;
      const cz = Math.sin(ang) * clusterR * 0.85;
      const cy = leaders.length === 1 ? 0.12 : (h - 0.5) * 1.1;
      const basePos = new THREE.Vector3(cx, cy, cz);
      const layout: NodeLayout = {
        id: s.id,
        title: s.title || s.id,
        agent: s.agent,
        state: s.state,
        leaderId: null,
        isActive: s.isActive,
        bytesPerSec: s.bytesPerSec,
        lastAction: s.lastAction,
        taskTitle: s.taskTitle,
        isLeader: true,
        basePos,
        pos: prevPos.get(s.id) ?? basePos.clone(),
        orbitCenter: basePos.clone(),
        orbitR: 0.08,
        orbitSpeed: 0.18 + h * 0.12,
        orbitAngle: h * Math.PI * 2,
        orbitTilt: (h - 0.5) * 0.4,
        orbitPhase: h,
        radius: s.state === "working" ? 0.34 : s.state === "blocked" ? 0.32 : s.state === "sleeping" ? 0.16 : 0.27,
      };
      nodeLayouts.push(layout);
      nodeById.set(s.id, layout);

      // Place this leader's vassals on deterministic inclined orbits around their leader.
      const vassals = vassalsByLeader.get(s.id) ?? [];
      for (let v = 0; v < vassals.length; v++) {
        const vs = vassals[v];
        const vh = hashString(vs.id);
        const orbitR = 1.18 + (v % 3) * 0.34 + vh * 0.22;
        const startAng = (v / Math.max(vassals.length, 1)) * Math.PI * 2 + vh * 0.8;
        const vLayout: NodeLayout = {
          id: vs.id,
          title: vs.title || vs.id,
          agent: vs.agent,
          state: vs.state,
          leaderId: s.id,
          isActive: vs.isActive,
          bytesPerSec: vs.bytesPerSec,
          lastAction: vs.lastAction,
          taskTitle: vs.taskTitle,
          isLeader: false,
          basePos: new THREE.Vector3(),
          pos: prevPos.get(vs.id) ?? basePos.clone(),
          orbitCenter: layout.pos,
          orbitR,
          orbitSpeed: (0.14 + vh * 0.16) * (v % 2 === 0 ? 1 : -1),
          orbitAngle: startAng,
          orbitTilt: ((v % 4) - 1.5) * 0.28 + (vh - 0.5) * 0.2,
          orbitPhase: vh,
          radius: vs.state === "working" ? 0.24 : vs.state === "blocked" ? 0.23 : vs.state === "sleeping" ? 0.11 : 0.17,
        };
        nodeLayouts.push(vLayout);
        nodeById.set(vs.id, vLayout);
      }
    }

    // Place standalone sessions cleanly around the periphery ring.
    const periphR = leaders.length > 0 ? 3.15 : 2.15;
    for (let i = 0; i < standalones.length; i++) {
      const s = standalones[i];
      const h = hashString(s.id);
      const ang = (i / Math.max(standalones.length, 1)) * Math.PI * 2 + h * 0.45;
      const r = periphR + (h - 0.5) * 0.9;
      const cx = Math.cos(ang) * r;
      const cz = Math.sin(ang) * r * 0.82;
      const cy = (h - 0.5) * 1.9;
      const basePos = new THREE.Vector3(cx, cy, cz);
      const sLayout: NodeLayout = {
        id: s.id,
        title: s.title || s.id,
        agent: s.agent,
        state: s.state,
        leaderId: null,
        isActive: s.isActive,
        bytesPerSec: s.bytesPerSec,
        lastAction: s.lastAction,
        taskTitle: s.taskTitle,
        isLeader: false,
        basePos,
        pos: prevPos.get(s.id) ?? basePos.clone(),
        orbitCenter: basePos.clone(),
        orbitR: 0.14,
        orbitSpeed: 0.08 + h * 0.1,
        orbitAngle: h * Math.PI * 2,
        orbitTilt: (h - 0.5) * 0.5,
        orbitPhase: h,
        radius: s.state === "working" ? 0.23 : s.state === "blocked" ? 0.22 : s.state === "sleeping" ? 0.11 : 0.16,
      };
      nodeLayouts.push(sLayout);
      nodeById.set(s.id, sLayout);
    }

    // Rebuild combined links: real message links + leader -> vassal hierarchy threads.
    activeLinks.length = 0;
    const seenPairs = new Set<string>();

    const pushLink = (link: HudLink) => {
      const a = nodeById.get(link.from);
      const b = nodeById.get(link.to);
      if (!a || !b || a === b || activeLinks.length >= MAX_LINKS) return;
      const ageSec = Math.max(0, (lastSignalsAt - link.lastAt) / 1000);
      const recency = link.lastAt > 0 ? Math.exp(-ageSec / 180) : 0.25;
      const isHierarchy = a.leaderId === b.id || b.leaderId === a.id;
      const key = `${a.id}->${b.id}`;
      seenPairs.add(key);
      activeLinks.push({
        from: a,
        to: b,
        brightness: Math.max(isHierarchy ? 0.42 : 0.18, 0.24 + recency * 0.72),
        isHierarchy,
        hot: link.delivered > 0 ? clamp01(0.35 + recency * 0.65) : 0.2,
      });
    };

    for (let i = 0; i < signals.links.length; i++) {
      pushLink(signals.links[i]);
    }
    for (let i = 0; i < nodeLayouts.length && activeLinks.length < MAX_LINKS; i++) {
      const n = nodeLayouts[i];
      if (!n.leaderId) continue;
      const leader = nodeById.get(n.leaderId);
      if (!leader) continue;
      if (seenPairs.has(`${leader.id}->${n.id}`) || seenPairs.has(`${n.id}->${leader.id}`)) continue;
      activeLinks.push({
        from: leader,
        to: n,
        brightness: n.state === "working" ? 0.56 : 0.30,
        isHierarchy: true,
        hot: n.state === "working" ? 0.75 : 0.35,
      });
    }

    // Refresh up to 5 floating DOM callout anchors FIRST so sprite labels never duplicate them.
    const topNodes = nodeLayouts
      .slice()
      .sort((a, b) => nodePriority(b) - nodePriority(a) || b.bytesPerSec - a.bytesPerSec);
    anchorNodeIds.length = 0;
    const anchorNodes = topNodes.slice(0, MAX_ANCHORS);
    const anchoredSet = new Set<string>();
    for (let i = 0; i < anchorNodes.length; i++) {
      const n = anchorNodes[i];
      const a = anchorPool[i];
      a.id = `const-${n.id}`;
      a.label = `${truncateText(n.title, 18).toUpperCase()}${n.isLeader ? " · LEAD" : ""}`;
      a.sub = n.lastAction
        ? truncateText(n.lastAction, 32)
        : n.taskTitle
          ? truncateText(n.taskTitle, 32)
          : `${n.agent.toUpperCase()} · ${n.state.toUpperCase()}`;
      a.tone = n.state === "blocked" ? "warn" : n.isActive ? "accent" : "primary";
      anchorNodeIds.push(n.id);
      anchoredSet.add(n.id);
    }
    activeAnchorCount = anchorNodes.length;

    // 3D sprite labels ONLY for non-anchored nodes -> strictly ONE label per node!
    const labelNodes = topNodes.filter((n) => !anchoredSet.has(n.id)).slice(0, MAX_LABELS);
    let labelHash = "";
    for (let i = 0; i < labelNodes.length; i++) {
      labelHash += `${labelNodes[i].id}:${labelNodes[i].title}:${labelNodes[i].state}:${labelNodes[i].isActive ? 1 : 0}|`;
    }

    if (labelHash !== lastLabelHash && ctxRef && labelGroup) {
      lastLabelHash = labelHash;
      clearSprites();
      for (let i = 0; i < labelNodes.length; i++) {
        const n = labelNodes[i];
        const text = truncateText(n.title, 18);
        const color = n.state === "blocked" ? "#ffc658" : n.isActive ? "#ffe9d6" : "#f0d7c4";
        const sprite = ctxRef.text.make(text, {
          size: n.isActive || n.isLeader ? 0.125 : 0.102,
          color,
          background: "rgba(10,6,12,0.72)",
          hud: true,
          weight: n.isActive || n.isLeader ? 600 : 500,
        });
        sprite.renderOrder = 5;
        labelGroup.add(sprite);
        activeSprites.push({ nodeId: n.id, sprite });
      }
    }
  }

  return {
    id: "constellation",
    title: "SWARM CONSTELLATION",
    palette: PALETTE,

    init(ctx) {
      ctxRef = ctx;
      camera = ctx.camera;

      dust = buildDust(ctx.dpr);
      nodesMesh = buildNodes();
      cages = buildClusterCages();
      linksLines = buildLinkLines();
      pulseLines = buildPulseLines();
      labelGroup = new THREE.Group();

      ctx.scene.add(dust.object);
      ctx.scene.add(cages.object);
      ctx.scene.add(linksLines.object);
      ctx.scene.add(nodesMesh.object);
      ctx.scene.add(pulseLines.object);
      ctx.scene.add(labelGroup);

      // Subtle copper telemetry tags tucked cleanly inside the frame.
      const microSpecs: Array<[string, number, number, number, string]> = [
        ["TOPOLOGY · LIVE", -2.25, 1.38, -0.35, PALETTE.primary],
        ["LINKS · RECENCY", 2.25, 1.34, -0.35, PALETTE.secondary],
        ["DOF · F/1.4", -2.25, -1.28, 0.25, PALETTE.accent],
        ["GRAPH · SYNC", 2.25, -1.22, 0.25, PALETTE.primary],
      ];
      for (let i = 0; i < microSpecs.length; i++) {
        const [txt, x, y, z, col] = microSpecs[i];
        const sp = ctx.text.make(txt, { size: 0.068, color: col, background: "rgba(8,6,10,0.72)", hud: true, weight: 600 });
        sp.position.set(x, y, z);
        sp.renderOrder = 5;
        ctx.scene.add(sp);
        microSprites.push(sp);
      }

      if (ctx.panels) {
        const pHub = ctx.panels.make({
          title: "SWARM HUB",
          rows: [["SESSIONS", "—"], ["LINKS", "—"], ["WORKING", "—"], ["BLOCKED", "—"]],
          meter: 0.5,
          spark: [0.3, 0.5, 0.4, 0.6],
          accent: PALETTE.primary,
          width: 1.12,
        });
        ctx.scene.add(pHub.object);
        panelHandles.push(pHub);

        const pLinks = ctx.panels.make({
          title: "GRAPH ACTIVITY",
          rows: [["TOK/MIN", "—"], ["TOOLS/M", "—"], ["CACHE", "—"], ["COST", "—"]],
          meter: 0.45,
          spark: [0.2, 0.6, 0.5, 0.8],
          accent: PALETTE.secondary,
          width: 1.12,
        });
        ctx.scene.add(pLinks.object);
        panelHandles.push(pLinks);
      }

      camera.fov = 44;
      camera.near = 0.1;
      camera.far = 45;
      camera.position.set(0, 1.35, 6.45);
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();

      applyQuality(ctx.quality);
    },

    update(t, dt, signals) {
      if (!camera || !dust || !nodesMesh || !cages || !linksLines || !pulseLines) return;

      rebuildLayout(signals);

      const total = Math.max(signals.counts.total, 1);
      const workingRatio = clamp01(signals.counts.working / total);
      const lerp = 1 - Math.exp(-dt * 2.5);
      smoothEnergy += (0.28 + workingRatio * 0.62 - smoothEnergy) * lerp;

      // Update live orbiting node positions (leaders first, then vassals orbit them).
      let activeFocus: NodeLayout | null = null;
      const meta = nodesMesh.metaAttr.array as Float32Array;
      let cageCount = 0;
      const cagePos = cages.positions;
      const cageTpl = cages.template;

      for (let i = 0; i < nodeLayouts.length; i++) {
        const n = nodeLayouts[i];
        const ang = n.orbitAngle + t * n.orbitSpeed;
        const cx = n.leaderId ? (nodeById.get(n.leaderId)?.pos.x ?? 0) : n.orbitCenter.x;
        const cy = n.leaderId ? (nodeById.get(n.leaderId)?.pos.y ?? 0) : n.orbitCenter.y;
        const cz = n.leaderId ? (nodeById.get(n.leaderId)?.pos.z ?? 0) : n.orbitCenter.z;

        const tx = cx + Math.cos(ang) * n.orbitR;
        const tz = cz + Math.sin(ang) * n.orbitR * 0.92;
        const ty = cy + Math.sin(ang + n.orbitTilt * 3.0) * n.orbitR * Math.abs(n.orbitTilt) + Math.sin(t * 0.6 + n.orbitPhase * 6.28) * 0.06;

        n.pos.x += (tx - n.pos.x) * Math.min(1, dt * 6.0);
        n.pos.y += (ty - n.pos.y) * Math.min(1, dt * 6.0);
        n.pos.z += (tz - n.pos.z) * Math.min(1, dt * 6.0);

        if (n.isActive) activeFocus = n;

        scratchMatrix.makeTranslation(n.pos.x, n.pos.y, n.pos.z);
        nodesMesh.object.setMatrixAt(i, scratchMatrix);

        meta[i * 4] = n.state === "blocked" ? 3 : n.state === "working" ? 2 : n.state === "idle" ? 1 : 0;
        meta[i * 4 + 1] = n.isActive ? 1 : 0;
        meta[i * 4 + 2] = n.orbitPhase;
        meta[i * 4 + 3] = n.radius;

        // Place delicate geodesic copper wireframe cage around each leader cluster.
        if (n.isLeader && cageCount < MAX_CAGE_CLUSTERS) {
          const offset = cageCount * CAGE_LINES_PER_CLUSTER * 2 * 3;
          const rot = t * 0.08 + n.orbitPhase * 6.28;
          const cr = Math.cos(rot);
          const sr = Math.sin(rot);
          for (let k = 0; k < CAGE_LINES_PER_CLUSTER * 2 * 3; k += 3) {
            const lx = cageTpl[k];
            const ly = cageTpl[k + 1];
            const lz = cageTpl[k + 2];
            cagePos[offset + k] = n.pos.x + lx * cr - lz * sr;
            cagePos[offset + k + 1] = n.pos.y + ly;
            cagePos[offset + k + 2] = n.pos.z + lx * sr + lz * cr;
          }
          cageCount++;
        }
      }

      nodesMesh.object.count = nodeLayouts.length;
      nodesMesh.object.instanceMatrix.needsUpdate = true;
      nodesMesh.metaAttr.needsUpdate = true;
      nodesMesh.material.uniforms.uTime.value = t;

      cages.geometry.setDrawRange(0, cageCount * CAGE_LINES_PER_CLUSTER * 2);
      cages.geometry.attributes.position.needsUpdate = true;

      // Update curved Bezier links (leader -> vassal hot pink, lateral warm copper-rose).
      let lVert = 0;
      const lp = linksLines.positions;
      const lc = linksLines.colors;
      for (let i = 0; i < activeLinks.length; i++) {
        const lk = activeLinks[i];
        scratchCtrl.copy(lk.from.pos).add(lk.to.pos).multiplyScalar(0.5);
        const dist = lk.from.pos.distanceTo(lk.to.pos);
        scratchCtrl.y += 0.25 + Math.min(1.2, dist * 0.22);

        const rCol = lk.isHierarchy ? 1.05 : 0.96;
        const gCol = lk.isHierarchy ? 0.24 + (1 - lk.hot) * 0.26 : 0.58;
        const bCol = lk.isHierarchy ? 0.54 : 0.40;

        for (let s = 0; s < ARC_SEGMENTS; s++) {
          const u0 = s / ARC_SEGMENTS;
          const u1 = (s + 1) / ARC_SEGMENTS;
          evalQuadratic(lk.from.pos, scratchCtrl, lk.to.pos, u0, scratchPosA);
          evalQuadratic(lk.from.pos, scratchCtrl, lk.to.pos, u1, scratchPosB);

          const fade0 = 0.42 + 0.58 * Math.sin(u0 * Math.PI);
          const fade1 = 0.42 + 0.58 * Math.sin(u1 * Math.PI);
          const pOff = lVert * 3;
          const cOff = lVert * 4;

          lp[pOff] = scratchPosA.x;
          lp[pOff + 1] = scratchPosA.y;
          lp[pOff + 2] = scratchPosA.z;
          lc[cOff] = rCol;
          lc[cOff + 1] = gCol;
          lc[cOff + 2] = bCol;
          lc[cOff + 3] = Math.min(0.95, lk.brightness * fade0 * 0.92);

          lp[pOff + 3] = scratchPosB.x;
          lp[pOff + 4] = scratchPosB.y;
          lp[pOff + 5] = scratchPosB.z;
          lc[cOff + 4] = rCol;
          lc[cOff + 5] = gCol;
          lc[cOff + 6] = bCol;
          lc[cOff + 7] = Math.min(0.95, lk.brightness * fade1 * 0.92);

          lVert += 2;
        }
      }
      linksLines.geometry.setDrawRange(0, lVert);
      linksLines.geometry.attributes.position.needsUpdate = true;
      linksLines.geometry.attributes.aColor.needsUpdate = true;

      // Update hot-pink message comet pulses traveling along arcs.
      let pVert = 0;
      const pp = pulseLines.positions;
      const pc = pulseLines.colors;
      for (let i = 0; i < MAX_PULSES; i++) {
        const pl = pulses[i];
        if (!pl.active) continue;
        pl.age += dt * 0.78;
        if (pl.age >= 1.0) {
          pl.active = false;
          continue;
        }
        const tailSpan = 0.28;
        for (let s = 0; s < PULSE_TAIL_SEGS; s++) {
          const f0 = s / PULSE_TAIL_SEGS;
          const f1 = (s + 1) / PULSE_TAIL_SEGS;
          const t0 = Math.max(0, pl.age - (1 - f0) * tailSpan);
          const t1 = Math.max(0, pl.age - (1 - f1) * tailSpan);
          evalQuadratic(pl.from, pl.ctrl, pl.to, t0, scratchPosA);
          evalQuadratic(pl.from, pl.ctrl, pl.to, t1, scratchPosB);

          const pOff = pVert * 3;
          const cOff = pVert * 4;
          const fadeIn = Math.sin(pl.age * Math.PI);
          pp[pOff] = scratchPosA.x;
          pp[pOff + 1] = scratchPosA.y;
          pp[pOff + 2] = scratchPosA.z;
          pc[cOff] = 1.25;
          pc[cOff + 1] = 0.24 + f0 * 0.45;
          pc[cOff + 2] = 0.56 + f0 * 0.25;
          pc[cOff + 3] = Math.pow(f0, 1.8) * fadeIn * 0.95;

          pp[pOff + 3] = scratchPosB.x;
          pp[pOff + 4] = scratchPosB.y;
          pp[pOff + 5] = scratchPosB.z;
          pc[cOff + 4] = 1.35;
          pc[cOff + 5] = 0.35 + f1 * 0.48;
          pc[cOff + 6] = 0.66 + f1 * 0.28;
          pc[cOff + 7] = Math.pow(f1, 1.8) * fadeIn * 0.95;

          pVert += 2;
        }
      }
      pulseLines.geometry.setDrawRange(0, pVert);
      pulseLines.geometry.attributes.position.needsUpdate = true;
      pulseLines.geometry.attributes.aColor.needsUpdate = true;

      // Update floating sprite label positions right above their nodes.
      for (let i = 0; i < activeSprites.length; i++) {
        const entry = activeSprites[i];
        const node = nodeById.get(entry.nodeId);
        if (!node) continue;
        entry.sprite.position.set(node.pos.x + node.radius * 0.65, node.pos.y + node.radius * 0.95 + 0.14, node.pos.z);
      }

      // Update floating DOM callout anchors.
      for (let i = 0; i < activeAnchorCount; i++) {
        const node = nodeById.get(anchorNodeIds[i]);
        if (node) anchorPool[i].position.copy(node.pos);
      }

      // Smoothly orbit camera around the active cluster center (or origin).
      if (activeFocus) {
        if (activeFocus.leaderId) {
          const leader = nodeById.get(activeFocus.leaderId);
          scratchMid.copy(leader ? leader.pos : activeFocus.pos).lerp(activeFocus.pos, 0.35);
          scratchTarget.copy(scratchMid);
        } else {
          scratchTarget.copy(activeFocus.pos).multiplyScalar(0.55);
        }
      } else {
        scratchTarget.set(0, 0.08, 0);
      }
      smoothTarget.lerp(scratchTarget, 1 - Math.exp(-dt * 1.4));

      // Balanced orbit framing cluster + orbiting vassals + micro labels + panels cleanly inside frame.
      const orbitR = 6.45 + Math.sin(t * 0.42) * 0.38;
      const yaw = t * 0.16;
      const pitch = 0.22 + Math.sin(t * 0.30) * 0.10;
      camera.position.set(
        smoothTarget.x + Math.sin(yaw) * Math.cos(pitch) * orbitR,
        smoothTarget.y + Math.sin(pitch) * orbitR,
        smoothTarget.z + Math.cos(yaw) * Math.cos(pitch) * orbitR,
      );
      camera.lookAt(smoothTarget);
      focusObj.target.copy(smoothTarget);
      focusObj.radius = 6.45;

      // Keep 3D glass panels anchored smoothly to camera-facing flanks (never backwards or cropped!).
      if (panelHandles.length >= 2) {
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);
        panelHandles[0].object.position.set(smoothTarget.x - rightX * 3.15, smoothTarget.y + 0.55, smoothTarget.z - rightZ * 3.15);
        panelHandles[0].object.lookAt(camera.position);
        panelHandles[1].object.position.set(smoothTarget.x + rightX * 3.15, smoothTarget.y - 0.45, smoothTarget.z + rightZ * 3.15);
        panelHandles[1].object.lookAt(camera.position);
      }

      if (panelHandles.length > 0 && (lastPanelUpdateAt < 0 || t - lastPanelUpdateAt >= 0.4)) {
        lastPanelUpdateAt = t;
        const activeS = signals.sessions.find((s) => s.isActive) ?? signals.sessions[0];
        const hist = activeS?.history ?? [];
        panelHandles[0].update({
          title: "SWARM HUB",
          rows: [
            ["SESSIONS", `${signals.counts.total}`],
            ["LINKS", `${signals.links.length}`],
            ["WORKING", `${signals.counts.working}`],
            ["BLOCKED", `${signals.counts.blocked}`],
          ],
          meter: clamp01(workingRatio),
          spark: hist.slice(-16),
          accent: signals.counts.blocked > 0 ? "#ffb020" : PALETTE.primary,
          width: 1.25,
        });
        panelHandles[1]?.update({
          title: "GRAPH ACTIVITY",
          rows: [
            ["TOK/MIN", `${Math.round(signals.totals.tokensOutPerMin)}`],
            ["TOOLS/M", signals.totals.toolCallsPerMin != null ? `${signals.totals.toolCallsPerMin.toFixed(1)}` : "—"],
            ["CACHE", signals.totals.cacheHitPct != null ? `${Math.round(signals.totals.cacheHitPct * 100)}%` : "—"],
            ["COST", signals.totals.costUsd != null ? `≈$${signals.totals.costUsd.toFixed(2)}` : "—"],
          ],
          meter: clamp01(signals.totals.cacheHitPct ?? workingRatio),
          spark: hist.slice(-16),
          accent: PALETTE.secondary,
          width: 1.25,
        });
      }

      // Update depth-of-field focal distance to the active session node.
      const focusNode = activeFocus ? activeFocus.pos : smoothTarget;
      const targetFocusDist = camera.position.distanceTo(focusNode);
      smoothFocusDist += (targetFocusDist - smoothFocusDist) * (1 - Math.exp(-dt * 2.5));

      dust.material.uniforms.uTime.value = t;
      dust.material.uniforms.uFocusDist.value = smoothFocusDist;
      dust.material.uniforms.uEnergy.value = smoothEnergy;
    },

    onEvent(event: HudEvent) {
      if (event.kind === "message") {
        fireMessagePulse(event.from, event.to);
      } else if (event.kind === "spawn") {
        // Fan brief pink ping to nearby vassals or self.
        const from = nodeById.get(event.from);
        if (from) {
          for (let i = 0; i < activeLinks.length; i++) {
            if (activeLinks[i].from === from) {
              fireMessagePulse(from.id, activeLinks[i].to.id);
              break;
            }
          }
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
      clearSprites();
      dust?.geometry.dispose();
      dust?.material.dispose();
      nodesMesh?.geometry.dispose();
      nodesMesh?.material.dispose();
      cages?.geometry.dispose();
      cages?.material.dispose();
      linksLines?.geometry.dispose();
      linksLines?.material.dispose();
      pulseLines?.geometry.dispose();
      pulseLines?.material.dispose();
      nodeLayouts.length = 0;
      nodeById.clear();
      activeLinks.length = 0;
      ctxRef = null;
      camera = null;
      dust = null;
      nodesMesh = null;
      cages = null;
      linksLines = null;
      pulseLines = null;
      labelGroup = null;
    },
  };
};
