/**
 * TEXT TORUS — chunky metallic-charcoal torus wrapped in 22 concentric rings
 * of scrolling monospace text (thousands of instanced glyph quads driven by a
 * crisp OffscreenCanvas ASCII glyph atlas). Displays real tool calls, touched
 * files, actions, and session labels; flashes bright highlights when new tool
 * events arrive.
 *
 * Pure GPU scrolling; zero per-frame allocations. No DOM usage (Worker-safe).
 */
import * as THREE from "three";
import type { HudEvent, HudSignals } from "../../data/types";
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
  bg: "#070709",
  primary: "#f0f0f2",
  secondary: "#ff3d62",
  accent: "#ffffff",
  ink: "#d8d8de",
};

const TIER_SCALE: readonly number[] = [0.28, 0.50, 0.78, 1.0];

const RING_COUNT = 26;
const CHARS_PER_RING = 128;
const MAX_INSTANCES = RING_COUNT * CHARS_PER_RING; // 3,328 dense crisp glyph quads at Q3
const MAX_HIGHLIGHTS = 6;
const MAX_ANCHORS = 5;

const TORUS_R = 2.48;
const TORUS_RX = 1.18;
const TORUS_RY = 0.86;

const ATLAS_COLS = 16;
const ATLAS_ROWS = 6; // 96 printable ASCII chars (32..127)
const CELL_W = 64;
const CELL_H = 84;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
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

function buildGlyphAtlas(dpr: number): THREE.CanvasTexture | THREE.DataTexture {
  if (typeof OffscreenCanvas === "undefined") {
    const fallback = new Uint8Array(4 * 4 * 4).fill(255);
    const tex = new THREE.DataTexture(fallback, 4, 4, THREE.RGBAFormat);
    tex.needsUpdate = true;
    return tex;
  }

  const scale = dpr > 1.25 ? 1 : 1;
  const w = ATLAS_COLS * CELL_W * scale;
  const h = ATLAS_ROWS * CELL_H * scale;
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d");
  if (g) {
    g.clearRect(0, 0, w, h);
    g.fillStyle = "#ffffff";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `600 ${Math.round(CELL_H * 0.66 * scale)}px "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace`;

    for (let idx = 0; idx < ATLAS_COLS * ATLAS_ROWS; idx++) {
      const ch = String.fromCharCode(32 + idx);
      const col = idx % ATLAS_COLS;
      const row = Math.floor(idx / ATLAS_COLS);
      const cx = (col + 0.5) * CELL_W * scale;
      const cy = (row + 0.52) * CELL_H * scale;
      g.fillText(ch, cx, cy);
    }
  }

  const tex = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.flipY = false;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

const SHELL_VERT = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewPos;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vNormal = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;

const SHELL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uEnergy;

  varying vec3 vNormal;
  varying vec3 vViewPos;
  varying vec2 vUv;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(vViewPos);
    float fres = pow(1.0 - max(dot(N, V), 0.0), 2.8);

    // Dark brushed-steel grooved bands aligned with the 22 text rings.
    float ringBand = abs(fract(vUv.y * ${RING_COUNT.toFixed(1)}) - 0.5);
    float groove = smoothstep(0.42, 0.50, ringBand);
    float hairline = smoothstep(0.46, 0.495, ringBand);

    // Subtle specular sheen catching the top and inner edges.
    vec3 L1 = normalize(vec3(0.4, 0.9, 0.6));
    vec3 H1 = normalize(L1 + V);
    float spec = pow(max(dot(N, H1), 0.0), 28.0) * 0.24;

    // Quiet dark crimson-rose accent glint along a few ring seams (matches text_torus.png).
    float redSeam = smoothstep(0.45, 0.495, ringBand) * step(0.76, fract(floor(vUv.y * ${RING_COUNT.toFixed(1)}) * 0.37));
    float scan = 0.72 + 0.28 * sin(vUv.x * 6.28318 * 2.0 - uTime * 1.4);

    vec3 baseCol = vec3(0.015, 0.015, 0.019);
    vec3 col = baseCol * (1.0 - groove * 0.45);
    col += vec3(0.14, 0.14, 0.17) * (fres * 0.45 + spec);
    col += vec3(0.24, 0.24, 0.28) * hairline * 0.38;
    col += vec3(0.95, 0.16, 0.32) * redSeam * scan * (0.34 + uEnergy * 0.28);

    gl_FragColor = vec4(col, 0.96);
  }
`;

const GLYPH_VERT = /* glsl */ `
  attribute vec4 aRing;  // x: uBase, y: vAngle, z: ringSpeed, w: ringNorm (0..1)
  attribute vec4 aGlyph; // x: charIdx (0..95), y: tintKind (0 normal, 1 bright word, 2 crimson accent, 3 dim), z: charHash, w: ringIdx

  uniform float uTime;
  uniform float uSpeedScale;
  uniform float uHiAngle[${MAX_HIGHLIGHTS}];
  uniform float uHiRing[${MAX_HIGHLIGHTS}];
  uniform float uHiAge[${MAX_HIGHLIGHTS}];

  varying vec2 vAtlasUv;
  varying float vLum;
  varying float vTint;
  varying float vFront;
  varying float vHighlight;

  void main() {
    float uBase = aRing.x;
    float vAng = aRing.y;
    float ringSpeed = aRing.z;
    float ringIdx = aGlyph.w;

    float u = uBase + uTime * ringSpeed * uSpeedScale;
    float cu = cos(u);
    float su = sin(u);
    float cv = cos(vAng);
    float sv = sin(vAng);

    // Subtle lift above the dark torus shell so crisp text floats cleanly without z-fighting.
    float rx = ${(TORUS_RX + 0.022).toFixed(4)};
    float ry = ${(TORUS_RY + 0.022).toFixed(4)};
    float rad = ${TORUS_R.toFixed(3)} + rx * cv;
    vec3 center = vec3(cu * rad, ry * sv, su * rad);

    // Tangent frame aligned strictly along the scrolling ring direction.
    vec3 tangentU = normalize(vec3(-su, 0.0, cu));
    vec3 normalOut = normalize(vec3(cu * cv / rx, sv / ry, su * cv / rx));
    vec3 tangentV = normalize(cross(normalOut, tangentU));

    // Right-side-up AND left-to-right text frame on the front/outer torus face.
    float glyphW = (0.105 + 0.022 * abs(cv)) * (rad / ${TORUS_R.toFixed(3)});
    float glyphH = 0.155;
    vec3 worldPos = center + tangentU * (position.x * glyphW) - tangentV * (position.y * glyphH);

    // Highlight flashes when new tool call / action events hit a ring.
    float hi = 0.0;
    float uMod = mod(u, 6.2831853);
    for (int i = 0; i < ${MAX_HIGHLIGHTS}; i++) {
      float age = uHiAge[i];
      if (age >= 0.0 && age < 1.0 && abs(ringIdx - uHiRing[i]) < 1.5) {
        float d = abs(uMod - mod(uHiAngle[i], 6.2831853));
        d = min(d, 6.2831853 - d);
        float band = exp(-d * d * 18.0) * (1.0 - age);
        hi = max(hi, band);
      }
    }

    // Atlas UV cell lookup.
    float cIdx = floor(aGlyph.x + 0.5);
    float col = mod(cIdx, ${ATLAS_COLS.toFixed(1)});
    float row = floor(cIdx / ${ATLAS_COLS.toFixed(1)});
    // Map glyphs right-side-up and left-to-right on the front face (tangentU points screen-left at +Z).
    vec2 cellUv = vec2(1.0 - uv.x, 1.0 - uv.y);
    vAtlasUv = vec2((col + 0.06 + cellUv.x * 0.88) / ${ATLAS_COLS.toFixed(1)}, (row + 0.06 + cellUv.y * 0.88) / ${ATLAS_ROWS.toFixed(1)});

    // Back-face lighting cues give unmistakable 3D cylindrical volume like text_torus.png.
    vec3 worldNorm = normalize((modelMatrix * vec4(normalOut, 0.0)).xyz);
    vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
    vec3 viewDir = normalize(-mvPos.xyz);
    vec3 viewNorm = normalize(normalMatrix * normalOut);
    float ndv = dot(viewNorm, viewDir);
    vFront = smoothstep(-0.22, 0.25, ndv);

    // Gentle band wave shimmer travelling around the torus.
    float bandWave = 0.72 + 0.28 * sin(u * 3.0 - uTime * 2.2 + aGlyph.z * 6.283);
    float tint = aGlyph.y;
    float baseLum = tint > 2.5 ? 0.24 : tint > 1.5 ? 0.86 : tint > 0.5 ? 1.08 : 0.62;
    vLum = baseLum * bandWave * (0.65 + 0.35 * max(worldNorm.y * 0.6 + 0.5, 0.25));
    vTint = tint;
    vHighlight = hi;

    gl_Position = projectionMatrix * mvPos;
  }
`;

const GLYPH_FRAG = /* glsl */ `
  uniform sampler2D uAtlas;

  varying vec2 vAtlasUv;
  varying float vLum;
  varying float vTint;
  varying float vFront;
  varying float vHighlight;

  void main() {
    float mask = texture2D(uAtlas, vAtlasUv).a;
    if (mask < 0.08) discard;

    vec3 white = vec3(0.96, 0.96, 0.98);
    vec3 coolSilver = vec3(0.76, 0.78, 0.84);
    vec3 crimson = vec3(1.00, 0.24, 0.42);
    vec3 col = vTint > 1.5 && vTint < 2.5
      ? crimson
      : mix(coolSilver, white, clamp(vLum, 0.0, 1.0));

    // Incandescent pure white flash on live tool-call words.
    col = mix(col, vec3(1.18, 1.16, 1.22), clamp(vHighlight, 0.0, 1.0));

    float alpha = mask * (0.14 + 0.86 * vFront) * clamp(vLum + vHighlight * 0.85, 0.16, 1.0);
    if (alpha < 0.03) discard;

    gl_FragColor = vec4(col, alpha);
  }
`;

const DUST_VERT = /* glsl */ `
  attribute float aSeed;
  uniform float uTime;
  uniform float uDpr;
  varying float vAlpha;
  void main() {
    float ang = uTime * (0.04 + aSeed * 0.05);
    float ca = cos(ang);
    float sa = sin(ang);
    vec3 p = vec3(position.x * ca - position.z * sa, position.y + sin(uTime * 0.35 + aSeed * 12.0) * 0.12, position.x * sa + position.z * ca);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = clamp((0.6 + aSeed * 1.1) * uDpr * 10.0 / max(-mv.z, 1.0), 1.0, 3.8);
    vAlpha = 0.10 + 0.16 * sin(uTime * 1.8 + aSeed * 29.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const DUST_FRAG = /* glsl */ `
  varying float vAlpha;
  void main() {
    vec2 u = gl_PointCoord - 0.5;
    float d = length(u);
    if (d > 0.5) discard;
    gl_FragColor = vec4(vec3(0.82, 0.82, 0.88), exp(-d * d * 24.0) * vAlpha);
  }
`;

function createEllipticalTorusShell(): THREE.BufferGeometry {
  const segU = 112;
  const segV = 44;
  const vertCount = (segU + 1) * (segV + 1);
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  let pPtr = 0;
  let uPtr = 0;
  for (let iv = 0; iv <= segV; iv++) {
    const vNorm = iv / segV;
    const v = vNorm * Math.PI * 2;
    const cv = Math.cos(v);
    const sv = Math.sin(v);
    for (let iu = 0; iu <= segU; iu++) {
      const uNorm = iu / segU;
      const u = uNorm * Math.PI * 2;
      const cu = Math.cos(u);
      const su = Math.sin(u);
      const rad = TORUS_R + TORUS_RX * cv;
      positions[pPtr] = cu * rad;
      positions[pPtr + 1] = TORUS_RY * sv;
      positions[pPtr + 2] = su * rad;

      const nx = (cu * cv) / TORUS_RX;
      const ny = sv / TORUS_RY;
      const nz = (su * cv) / TORUS_RX;
      const nl = Math.hypot(nx, ny, nz) || 1;
      normals[pPtr] = nx / nl;
      normals[pPtr + 1] = ny / nl;
      normals[pPtr + 2] = nz / nl;
      pPtr += 3;

      uvs[uPtr] = uNorm;
      uvs[uPtr + 1] = vNorm;
      uPtr += 2;
    }
  }

  for (let iv = 0; iv < segV; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = iv * (segU + 1) + iu;
      const b = a + segU + 1;
      indices.push(a, b, a + 1);
      indices.push(b, b + 1, a + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function collectRingLines(signals: HudSignals): string[] {
  const tokens: string[] = [];
  for (let i = 0; i < signals.sessions.length; i++) {
    const s = signals.sessions[i];
    if (s.state === "exited") continue;
    const head = `${(s.title || s.id).toUpperCase()} · ${s.state.toUpperCase()}`;
    tokens.push(head);
    if (s.recentTools && s.recentTools.length > 0) {
      for (let j = Math.max(0, s.recentTools.length - 4); j < s.recentTools.length; j++) {
        const tc = s.recentTools[j];
        tokens.push(`${tc.name.toLowerCase()}(${truncateText(tc.target, 20)})`);
      }
    }
    if (s.filesTouched && s.filesTouched.length > 0) {
      for (let j = 0; j < Math.min(4, s.filesTouched.length); j++) {
        tokens.push(truncateText(s.filesTouched[j], 22));
      }
    }
    if (s.lastAction) tokens.push(truncateText(s.lastAction, 26));
    if (s.branch) tokens.push(`git:${truncateText(s.branch, 18)}`);
    if (s.model) tokens.push(truncateText(s.model, 16));
  }

  if (tokens.length < 6) {
    tokens.push(
      `WORKING:${signals.counts.working}`,
      `BLOCKED:${signals.counts.blocked}`,
      `RATE:${formatBytesPerSec(signals.totals.bytesPerSec)}`,
      `TOK/MIN:${Math.round(signals.totals.tokensOutPerMin)}`,
      `TURNS:${signals.totals.turnsToday}`,
      `LINKS:${signals.links.length}`,
      "evidence.required",
      "velox.stream.live",
    );
  }
  return tokens;
}

export const createTorusScene: HeroSceneFactory = (): HeroScene => {
  let ctxRef: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let root: THREE.Group | null = null;
  let shellGeo: THREE.BufferGeometry | null = null;
  let shellMat: THREE.ShaderMaterial | null = null;
  let shellMesh: THREE.Mesh | null = null;
  let atlasTex: THREE.CanvasTexture | THREE.DataTexture | null = null;
  let glyphGeo: THREE.PlaneGeometry | null = null;
  let glyphMat: THREE.ShaderMaterial | null = null;
  let glyphMesh: THREE.InstancedMesh | null = null;
  let ringAttr: THREE.InstancedBufferAttribute | null = null;
  let glyphAttr: THREE.InstancedBufferAttribute | null = null;
  let dustGeo: THREE.BufferGeometry | null = null;
  let dustMat: THREE.ShaderMaterial | null = null;
  let dustPoints: THREE.Points | null = null;
  const microSprites: THREE.Sprite[] = [];
  const panelHandles: PanelHandle[] = [];

  let smoothSpeed = 1.0;
  let smoothEnergy = 0.45;
  let lastDataHash = "";
  let lastPanelUpdateAt = -1;
  let hiCursor = 0;

  const hiAngles = new Float32Array(MAX_HIGHLIGHTS);
  const hiRings = new Float32Array(MAX_HIGHLIGHTS);
  const hiAges = new Float32Array(MAX_HIGHLIGHTS).fill(-1);

  const focusObj: HeroFocus = {
    target: new THREE.Vector3(0, 0.0, 0),
    radius: 6.75,
    minZoom: 0.42,
    maxZoom: 2.2,
  };

  const anchorPool: HeroAnchor[] = Array.from({ length: MAX_ANCHORS }, (_, i) => ({
    id: `torus-anchor-${i}`,
    position: new THREE.Vector3(),
    label: "",
    sub: undefined,
    tone: "primary",
  }));
  const anchorAngles = [0.55, 1.85, 3.15, 4.45, 5.45];
  const anchorVs = [0.18, 0.65, -0.35, 0.48, -0.18];
  let activeAnchorCount = 0;

  function applyQuality(q: QualityTier): void {
    const scale = TIER_SCALE[q] ?? 1;
    if (glyphMesh) {
      // Keep complete concentric rings across the torus body at lower tiers.
      glyphMesh.count = Math.max(400, Math.round(MAX_INSTANCES * scale));
    }
  }

  function flashRing(ringIdx: number, angle: number): void {
    const slot = hiCursor % MAX_HIGHLIGHTS;
    hiCursor++;
    hiAngles[slot] = angle;
    hiRings[slot] = ringIdx % RING_COUNT;
    hiAges[slot] = 0;
  }

  function syncTextData(signals: HudSignals): void {
    let hash = `${signals.counts.working}|${signals.counts.blocked}|${signals.counts.total}|${signals.totals.turnsToday}`;
    for (let i = 0; i < signals.sessions.length && i < 10; i++) {
      const s = signals.sessions[i];
      hash += `;${s.id}:${s.state}:${s.lastAction ?? ""}:${s.recentTools?.length ?? 0}:${s.filesTouched?.length ?? 0}`;
    }
    if (hash === lastDataHash || !glyphAttr || !ringAttr) return;
    lastDataHash = hash;

    const phrases = collectRingLines(signals);
    const glyphData = glyphAttr.array as Float32Array;
    const hasBlocked = signals.counts.blocked > 0;

    for (let r = 0; r < RING_COUNT; r++) {
      // Build one long concatenated scrolling ticker string per ring.
      let line = "";
      let pIdx = r % phrases.length;
      while (line.length < CHARS_PER_RING + 4) {
        line += `${phrases[pIdx % phrases.length]}   ·   `;
        pIdx += 3;
      }

      const isCrimsonRow = hasBlocked && (r === 5 || r === 15) ? true : r === 3 || r === 12 || r === 18;
      let brightWord = false;
      for (let c = 0; c < CHARS_PER_RING; c++) {
        const ch = line.charCodeAt(c);
        const clamped = ch >= 32 && ch <= 127 ? ch - 32 : 0;
        if (ch === 32 || ch === 183) {
          brightWord = ((r * 7 + c * 3) % 11) < 3;
        }
        const tint =
          ch === 183
            ? 2 // crimson dot separator or accent
            : isCrimsonRow && ((r + Math.floor(c / 14)) % 3 === 0)
              ? 2
              : brightWord
                ? 1
                : ((r + c) % 19 === 0)
                  ? 3
                  : 0;
        const i = r * CHARS_PER_RING + c;
        glyphData[i * 4] = clamped;
        glyphData[i * 4 + 1] = tint;
        glyphData[i * 4 + 2] = ((i * 2654435761) >>> 0) / 4294967296;
        glyphData[i * 4 + 3] = r;
      }
    }
    glyphAttr.needsUpdate = true;

    // Populate up to 5 real callout anchors on the torus rim.
    const ranked = signals.sessions.filter((s) => s.state !== "exited").slice(0, MAX_ANCHORS);
    let count = 0;
    for (let i = 0; i < ranked.length && count < MAX_ANCHORS; i++) {
      const s = ranked[i];
      const a = anchorPool[count++];
      a.id = `torus-${s.id}`;
      a.label = `${truncateText(s.title || s.id, 14).toUpperCase()} · ${s.state.toUpperCase()}`;
      const latestTool = s.recentTools && s.recentTools.length > 0 ? s.recentTools[s.recentTools.length - 1] : null;
      a.sub = latestTool
        ? `${latestTool.name}: ${truncateText(latestTool.target, 20)}`
        : s.lastAction
          ? truncateText(s.lastAction, 26)
          : formatBytesPerSec(s.bytesPerSec);
      a.tone = s.state === "blocked" ? "warn" : s.isActive ? "accent" : "primary";
    }
    if (count < 3) {
      const a = anchorPool[count++];
      a.id = "torus-meta-tools";
      a.label = `TOOLS/M · ${(signals.totals.toolCallsPerMin ?? 0).toFixed(1)}`;
      a.sub = `TURNS TODAY · ${signals.totals.turnsToday}`;
      a.tone = "accent";
    }
    if (count < 3) {
      const a = anchorPool[count++];
      a.id = "torus-meta-rate";
      a.label = `FLOW · ${formatBytesPerSec(signals.totals.bytesPerSec)}`;
      a.sub = `${signals.counts.working} WORKING · ${signals.counts.blocked} BLOCKED`;
      a.tone = signals.counts.blocked > 0 ? "warn" : "primary";
    }
    activeAnchorCount = count;
  }

  return {
    id: "torus",
    title: "TEXT TORUS",
    palette: PALETTE,

    init(ctx) {
      ctxRef = ctx;
      camera = ctx.camera;

      root = new THREE.Group();
      root.rotation.x = 0.08;
      root.rotation.z = -0.04;
      ctx.scene.add(root);

      // Dark grooved metallic torus body under the scrolling glyph rings.
      shellGeo = createEllipticalTorusShell();
      shellMat = new THREE.ShaderMaterial({
        vertexShader: SHELL_VERT,
        fragmentShader: SHELL_FRAG,
        transparent: true,
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: 0.45 },
        },
      });
      shellMesh = new THREE.Mesh(shellGeo, shellMat);
      root.add(shellMesh);

      // Crisp OffscreenCanvas ASCII glyph atlas + single instanced draw call.
      atlasTex = buildGlyphAtlas(ctx.dpr);
      glyphGeo = new THREE.PlaneGeometry(1, 1, 1, 1);

      const ringData = new Float32Array(MAX_INSTANCES * 4);
      const glyphData = new Float32Array(MAX_INSTANCES * 4);
      for (let r = 0; r < RING_COUNT; r++) {
        const vAng = (r / RING_COUNT) * Math.PI * 2;
        const dir = r % 2 === 0 ? 1 : -1;
        const speed = (0.14 + ((r * 17) % 9) * 0.025) * dir;
        for (let c = 0; c < CHARS_PER_RING; c++) {
          const i = r * CHARS_PER_RING + c;
          // Negative uBase advances characters left-to-right across the front (+Z) face.
          ringData[i * 4] = -(c / CHARS_PER_RING) * Math.PI * 2;
          ringData[i * 4 + 1] = vAng;
          ringData[i * 4 + 2] = speed;
          ringData[i * 4 + 3] = r / RING_COUNT;

          glyphData[i * 4] = 0;
          glyphData[i * 4 + 1] = 0;
          glyphData[i * 4 + 2] = 0;
          glyphData[i * 4 + 3] = r;
        }
      }
      ringAttr = new THREE.InstancedBufferAttribute(ringData, 4);
      glyphAttr = new THREE.InstancedBufferAttribute(glyphData, 4);
      glyphGeo.setAttribute("aRing", ringAttr);
      glyphGeo.setAttribute("aGlyph", glyphAttr);

      glyphMat = new THREE.ShaderMaterial({
        vertexShader: GLYPH_VERT,
        fragmentShader: GLYPH_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uAtlas: { value: atlasTex },
          uTime: { value: 0 },
          uSpeedScale: { value: 1.0 },
          uHiAngle: { value: hiAngles },
          uHiRing: { value: hiRings },
          uHiAge: { value: hiAges },
        },
      });

      glyphMesh = new THREE.InstancedMesh(glyphGeo, glyphMat, MAX_INSTANCES);
      // Identity matrices (all positioning lives in GPU vertex shader).
      const ident = new THREE.Matrix4();
      for (let i = 0; i < MAX_INSTANCES; i++) glyphMesh.setMatrixAt(i, ident);
      glyphMesh.instanceMatrix.needsUpdate = true;
      glyphMesh.frustumCulled = false;
      glyphMesh.renderOrder = 2;
      root.add(glyphMesh);

      // Subtle monochrome ambient dust for depth parallax.
      const dCount = 1_400;
      const dPos = new Float32Array(dCount * 3);
      const dSeed = new Float32Array(dCount);
      for (let i = 0; i < dCount; i++) {
        const s = ((i * 2654435761) >>> 0) / 4294967296;
        const a = s * Math.PI * 2 * 13.7;
        const r = 4.2 + ((i * 19) % 100) * 0.06;
        dPos[i * 3] = Math.cos(a) * r;
        dPos[i * 3 + 1] = (((i * 73) % 100) / 100 - 0.5) * 4.8;
        dPos[i * 3 + 2] = Math.sin(a) * r;
        dSeed[i] = s;
      }
      dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
      dustGeo.setAttribute("aSeed", new THREE.BufferAttribute(dSeed, 1));
      dustMat = new THREE.ShaderMaterial({
        vertexShader: DUST_VERT,
        fragmentShader: DUST_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 }, uDpr: { value: ctx.dpr } },
      });
      dustPoints = new THREE.Points(dustGeo, dustMat);
      dustPoints.frustumCulled = false;
      ctx.scene.add(dustPoints);

      // Crisp micro labels flanking the torus ring (echoes text_torus.png density).
      const tags: Array<[string, number, number, number, string]> = [
        ["RING BUFFER · 26X128", -2.55, 1.85, -0.35, PALETTE.primary],
        ["GLYPH ATLAS · GPU", 2.55, 1.82, -0.35, PALETTE.ink],
        ["THROAT · LIVE FEED", 0.0, 0.05, 0.0, PALETTE.secondary],
      ];
      for (let i = 0; i < tags.length; i++) {
        const [txt, x, y, z, col] = tags[i];
        const sp = ctx.text.make(txt, { size: 0.082, color: col, background: "rgba(7,7,9,0.74)", hud: true, weight: 600 });
        sp.position.set(x, y, z);
        root.add(sp);
        microSprites.push(sp);
      }

      if (ctx.panels) {
        const pL = ctx.panels.make({
          title: "RING STREAM",
          rows: [["RINGS", `${RING_COUNT}`], ["GLYPHS", `${MAX_INSTANCES}`], ["WORKING", "—"], ["BLOCKED", "—"]],
          meter: 0.6,
          spark: [0.3, 0.6, 0.5, 0.8],
          accent: PALETTE.primary,
          width: 1.18,
        });
        ctx.scene.add(pL.object);
        panelHandles.push(pL);

        const pR = ctx.panels.make({
          title: "TRACE FEED",
          rows: [["TOOLS/M", "—"], ["TURNS", "—"], ["CACHE", "—"], ["P50 TURN", "—"]],
          meter: 0.5,
          spark: [0.2, 0.4, 0.7, 0.6],
          accent: PALETTE.secondary,
          width: 1.18,
        });
        ctx.scene.add(pR.object);
        panelHandles.push(pR);
      }

      camera.fov = 45;
      camera.near = 0.1;
      camera.far = 45;
      camera.position.set(0, 2.85, 5.95);
      camera.lookAt(0, -0.05, 0);
      camera.updateProjectionMatrix();

      applyQuality(ctx.quality);
    },

    update(t, dt, signals) {
      if (!camera || !root || !shellMat || !glyphMat || !dustMat) return;

      syncTextData(signals);

      const total = Math.max(signals.counts.total, 1);
      const workingRatio = clamp01(signals.counts.working / total);
      const targetSpeed = 0.75 + workingRatio * 1.15;
      const lerp = 1 - Math.exp(-dt * 2.8);
      smoothSpeed += (targetSpeed - smoothSpeed) * lerp;
      smoothEnergy += (0.28 + workingRatio * 0.62 - smoothEnergy) * lerp;

      for (let i = 0; i < MAX_HIGHLIGHTS; i++) {
        if (hiAges[i] >= 0) {
          hiAges[i] += dt * 0.78;
          if (hiAges[i] >= 1) hiAges[i] = -1;
        }
      }

      shellMat.uniforms.uTime.value = t;
      shellMat.uniforms.uEnergy.value = smoothEnergy;
      glyphMat.uniforms.uTime.value = t;
      glyphMat.uniforms.uSpeedScale.value = smoothSpeed;
      dustMat.uniforms.uTime.value = t;

      // Chunky dramatic slow roll + faster dynamic push camera filling ~86% width.
      root.rotation.y = t * 0.12;
      root.rotation.x = 0.08 + Math.sin(t * 0.34) * 0.06;
      root.rotation.z = -0.04 + Math.cos(t * 0.28) * 0.03;

      const dolly = Math.sin(t * 0.44) * 0.32 + Math.sin(t * 0.92) * 0.12;
      const radius = 6.75 + dolly;
      const pitch = 0.48 + Math.sin(t * 0.32) * 0.08;
      const yaw = Math.sin(t * 0.22) * 0.32;
      camera.position.set(
        Math.sin(yaw) * Math.cos(pitch) * radius,
        Math.sin(pitch) * radius,
        Math.cos(yaw) * Math.cos(pitch) * radius,
      );
      camera.lookAt(0, -0.04, 0);

      if (panelHandles.length >= 2) {
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);
        panelHandles[0].object.position.set(-rightX * 2.85, 1.42, -rightZ * 2.85);
        panelHandles[0].object.lookAt(camera.position);
        panelHandles[1].object.position.set(rightX * 2.85, 1.25, rightZ * 2.85);
        panelHandles[1].object.lookAt(camera.position);
      }

      // Update world-space callout anchors pinned around the torus rim.
      root.updateMatrixWorld();
      for (let i = 0; i < activeAnchorCount; i++) {
        const u = anchorAngles[i];
        const v = anchorVs[i];
        const r = TORUS_R + (TORUS_RX + 0.08) * Math.cos(v);
        anchorPool[i].position.set(Math.cos(u) * r, (TORUS_RY + 0.08) * Math.sin(v), Math.sin(u) * r);
        anchorPool[i].position.applyMatrix4(root.matrixWorld);
      }

      if (panelHandles.length > 0 && (lastPanelUpdateAt < 0 || t - lastPanelUpdateAt >= 1.0)) {
        lastPanelUpdateAt = t;
        const activeS = signals.sessions.find((s) => s.isActive) ?? signals.sessions[0];
        const hist = activeS?.history ?? [];
        panelHandles[0].update({
          title: "RING STREAM",
          rows: [
            ["RINGS", `${RING_COUNT}`],
            ["GLYPHS", `${glyphMesh?.count ?? MAX_INSTANCES}`],
            ["WORKING", `${signals.counts.working}`],
            ["BLOCKED", `${signals.counts.blocked}`],
          ],
          meter: clamp01(workingRatio),
          spark: hist.slice(-16),
          accent: signals.counts.blocked > 0 ? "#ffb020" : PALETTE.primary,
          width: 1.32,
        });
        panelHandles[1]?.update({
          title: "TRACE FEED",
          rows: [
            ["TOOLS/M", signals.totals.toolCallsPerMin != null ? `${signals.totals.toolCallsPerMin.toFixed(1)}` : "—"],
            ["TURNS", `${signals.totals.turnsToday}`],
            ["CACHE", signals.totals.cacheHitPct != null ? `${Math.round(signals.totals.cacheHitPct * 100)}%` : "—"],
            ["P50 TURN", signals.totals.p50TurnMs != null ? `${Math.round(signals.totals.p50TurnMs)} MS` : "—"],
          ],
          meter: clamp01(signals.totals.cacheHitPct ?? workingRatio),
          spark: hist.slice(-16),
          accent: PALETTE.secondary,
          width: 1.32,
        });
      }
    },

    onEvent(event: HudEvent) {
      if (event.kind === "action" || event.kind === "turn-complete" || event.kind === "message") {
        const key = event.kind === "message" ? event.from : event.sessionId;
        let h = 0;
        for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
        const ring = (h >>> 0) % RING_COUNT;
        const ang = (((h >>> 8) % 628) / 100);
        flashRing(ring, ang);
      } else if (event.kind === "blocked") {
        flashRing(5, 0.8);
        flashRing(15, 3.8);
      }
    },

    anchors(): HeroAnchor[] {
      return anchorPool.slice(0, activeAnchorCount);
    },

    focus(): HeroFocus {
      return focusObj;
    },

    setQuality(q: QualityTier) {
      applyQuality(q);
    },

    resize() {
      if (dustMat && ctxRef) dustMat.uniforms.uDpr.value = ctxRef.dpr;
    },

    dispose() {
      if (ctxRef) {
        for (let i = 0; i < microSprites.length; i++) ctxRef.text.dispose(microSprites[i]);
      }
      microSprites.length = 0;
      for (let i = 0; i < panelHandles.length; i++) panelHandles[i].dispose();
      panelHandles.length = 0;
      shellGeo?.dispose();
      shellMat?.dispose();
      glyphGeo?.dispose();
      glyphMat?.dispose();
      atlasTex?.dispose();
      dustGeo?.dispose();
      dustMat?.dispose();
      ctxRef = null;
      camera = null;
      root = null;
      shellGeo = null;
      shellMat = null;
      shellMesh = null;
      atlasTex = null;
      glyphGeo = null;
      glyphMat = null;
      glyphMesh = null;
      ringAttr = null;
      glyphAttr = null;
      dustGeo = null;
      dustMat = null;
      dustPoints = null;
    },
  };
};
