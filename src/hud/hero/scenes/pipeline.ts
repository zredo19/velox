/**
 * DECISION PIPELINE — full-frame glass wall of 5 session columns x 6 stacked
 * tool/action cards (1 InstancedMesh draw call), glowing silver/hot-pink
 * vertical strand bundles weaving down every column gutter, cross-column
 * event filaments, a traveling hot-pink focus pulse to the newest event, and
 * crisp top KPI sprites + column headers + optional 3D panels.
 *
 * GPU vertex animation; zero per-frame allocations. No DOM (Worker-safe).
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
  bg: "#060609",
  primary: "#ff3d7f",
  secondary: "#e4e6f2",
  accent: "#ffcf4d",
  ink: "#dfe2ef",
};

const TIER_SCALE: readonly number[] = [0.20, 0.38, 0.65, 1.0];

const COLS = 5;
const ROWS = 6;
const TOTAL_CARDS = COLS * ROWS; // 30 cards in 1 draw call
const MAX_GUTTER_STRANDS = 960;
const GUTTER_SEGS = 8;
const MAX_CROSS_LINES = 96;
const CROSS_SEGS = 12;
const MAX_SPARKS = 900;
const MAX_ANCHORS = 5;

const CARD_W = 1.38;
const CARD_H = 0.56;
const COL_STEP = 1.66;
const ROW_STEP = 0.67;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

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

function colX(c: number): number {
  return (c - (COLS - 1) * 0.5) * COL_STEP;
}

function rowY(r: number): number {
  return ((ROWS - 1) * 0.5 - r) * ROW_STEP - 0.14;
}

function cardZ(c: number): number {
  const norm = (c - (COLS - 1) * 0.5) / ((COLS - 1) * 0.5);
  return norm * norm * 0.42;
}

// -----------------------------------------------------------------------------
// Instanced glass decision cards (1 draw call for all 30 cards)
// -----------------------------------------------------------------------------

const CARD_VERT = /* glsl */ `
  attribute vec4 aCardMeta; // x: fill (0..1), y: highlight (0..1 hot pink), z: warn (0/1 amber), w: seed

  varying vec2 vUv;
  varying vec4 vMeta;

  void main() {
    vUv = uv;
    vMeta = aCardMeta;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const CARD_FRAG = /* glsl */ `
  uniform float uTime;

  varying vec2 vUv;
  varying vec4 vMeta;

  void main() {
    vec2 uv = vUv;
    float fill = vMeta.x;
    float hi = vMeta.y;
    float warn = vMeta.z;
    float seed = vMeta.w;

    vec3 pink = vec3(1.00, 0.22, 0.52);
    vec3 amber = vec3(1.00, 0.72, 0.20);
    vec3 coolBorder = vec3(0.46, 0.50, 0.62);
    vec3 accent = warn > 0.5 ? amber : mix(coolBorder, pink, hi);

    // Smoked glass body with subtle hot-pink wash on the active focused card.
    vec3 body = vec3(0.022, 0.022, 0.032);
    body += pink * hi * (0.16 + 0.12 * smoothstep(0.0, 1.0, uv.y));
    body += amber * warn * 0.11;

    // Hairline border + thicker bright hot-pink frame on focused card.
    float bx = min(uv.x, 1.0 - uv.x);
    float by = min(uv.y, 1.0 - uv.y);
    float bw = mix(0.012, 0.028, hi);
    float bh = mix(0.026, 0.056, hi);
    float border = max(step(bx, bw), step(by, bh));

    // Tiny corner ticks + header rule line.
    float headerRule = exp(-pow((uv.y - 0.72) * 140.0, 2.0)) * step(0.05, uv.x) * step(uv.x, 0.95) * 0.32;
    float topBar = step(0.90, uv.y) * step(0.05, uv.x) * step(uv.x, 0.05 + clamp(fill, 0.08, 0.90) * 0.90);

    // Tiny mini pill & dot meter at bottom-left/right.
    float barY = step(0.14, uv.y) * step(uv.y, 0.23) * step(0.06, uv.x) * step(uv.x, 0.58);
    float cell = fract((uv.x - 0.06) * 18.0);
    float lit = barY * step(0.28, cell) * step((uv.x - 0.06) / 0.52, clamp(fill, 0.1, 1.0));
    float dim = barY * step(0.28, cell) * (1.0 - step((uv.x - 0.06) / 0.52, clamp(fill, 0.1, 1.0)));

    // Scanning highlight sweep moving across cards quickly.
    float scanX = fract(uTime * (0.28 + seed * 0.25) + seed * 4.3);
    float scan = exp(-pow((uv.x - scanX) * 14.0, 2.0)) * (0.04 + hi * 0.18);

    vec3 col = body + accent * (scan + headerRule * 0.7);
    col += mix(coolBorder, accent, 0.6 + hi * 0.4) * topBar * (0.45 + hi * 0.55);
    col += accent * lit * (0.55 + hi * 0.5);
    col += vec3(0.24, 0.26, 0.34) * dim * 0.35;
    col += accent * border * (0.28 + hi * 0.92 + warn * 0.45);

    // Subtle tiny status dot top-left.
    float dotD = length((uv - vec2(0.075, 0.82)) * vec2(2.4, 1.0));
    col += (warn > 0.5 ? amber : hi > 0.2 ? pink : vec3(0.84, 0.86, 0.94)) * exp(-dotD * dotD * 900.0) * 1.1;

    float alpha = 0.84 + border * 0.16;
    gl_FragColor = vec4(col, alpha);
  }
`;

// -----------------------------------------------------------------------------
// Vertical gutter light strands weaving between columns (1 draw call)
// -----------------------------------------------------------------------------

const GUTTER_VERT = /* glsl */ `
  attribute vec4 aGutter; // x: s (0 bottom -> 1 top), y: gutterIdx (0..COLS), z: seed, w: pinkFlag

  uniform float uTime;
  uniform float uEnergy;
  uniform float uGutterBoost[${COLS + 1}];

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float s = aGutter.x;
    int gIdx = int(aGutter.y + 0.5);
    float seed = aGutter.z;
    float isPink = aGutter.w;

    float gX = (${(-COLS * COL_STEP * 0.5).toFixed(3)}) + aGutter.y * ${COL_STEP.toFixed(3)};
    float norm = (aGutter.y / ${COLS.toFixed(1)}) * 2.0 - 1.0;
    float gZ = norm * norm * 0.42 + (seed - 0.5) * 0.24 + 0.08;

    float boost = 0.0;
    for (int i = 0; i <= ${COLS}; i++) {
      if (i == gIdx) boost = uGutterBoost[i];
    }

    float y = mix(-2.45, 2.25, s);
    float wave1 = sin(s * 9.0 - uTime * (1.8 + fract(seed * 7.3) * 1.4) + seed * 12.56) * (0.045 + fract(seed * 3.1) * 0.12);
    float wave2 = cos(s * 17.0 + uTime * 2.2 + seed * 29.0) * 0.032;
    // Slight pinch/knot points evoking decision_pipeline.png's braided vertical lightning!
    float knot = 0.42 + 0.58 * abs(sin(s * 6.283 + float(gIdx) * 1.1));
    vec3 pos = vec3(gX + (wave1 + wave2) * knot, y, gZ);

    float pulse = 0.55 + 0.45 * sin(s * 12.0 - uTime * (3.6 + fract(seed * 11.7) * 2.8) + seed * 31.0);
    float endFade = smoothstep(0.0, 0.08, s) * smoothstep(1.0, 0.90, s);

    vec3 silver = vec3(0.86, 0.88, 0.98);
    vec3 pink = vec3(1.08, 0.26, 0.58);
    vec3 col = mix(silver, pink, isPink * 0.85 + boost * 0.55);

    vColor = col * (0.85 + boost * 0.72);
    vAlpha = clamp((0.082 + boost * 0.14) * pulse * endFade * (0.78 + uEnergy * 0.38), 0.0, 0.58);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const LINE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.002) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

const CROSS_VERT = /* glsl */ `
  attribute vec4 aColor;
  varying vec4 vColor;
  void main() {
    vColor = aColor;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CROSS_FRAG = /* glsl */ `
  varying vec4 vColor;
  void main() {
    if (vColor.a <= 0.002) discard;
    gl_FragColor = vec4(vColor.rgb, vColor.a);
  }
`;

const SPARK_VERT = /* glsl */ `
  attribute vec3 aSpark; // x: speed, y: size, z: seed

  uniform float uTime;
  uniform float uDpr;

  varying float vAlpha;
  varying float vPink;

  void main() {
    float spd = aSpark.x;
    float sz = aSpark.y;
    float seed = aSpark.z;

    float y = mod(position.y + uTime * spd * (seed > 0.5 ? 1.0 : -1.0) + 2.4, 4.8) - 2.4;
    vec3 p = vec3(position.x + sin(uTime * 1.4 + seed * 19.0) * 0.08, y, position.z);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = clamp(sz * uDpr * 10.0 / max(-mv.z, 1.0), 1.0, 6.0);
    vAlpha = (0.28 + 0.52 * fract(sin(uTime * 5.0 + seed * 91.0) * 43.0));
    vPink = step(0.55, seed);
    gl_Position = projectionMatrix * mv;
  }
`;

const SPARK_FRAG = /* glsl */ `
  varying float vAlpha;
  varying float vPink;
  void main() {
    vec2 u = gl_PointCoord - 0.5;
    float d = length(u);
    if (d > 0.5) discard;
    vec3 col = mix(vec3(0.92, 0.94, 1.0), vec3(1.12, 0.28, 0.58), vPink);
    gl_FragColor = vec4(col, exp(-d * d * 20.0) * vAlpha);
  }
`;

interface CrossArc {
  from: THREE.Vector3;
  to: THREE.Vector3;
  age: number;
  isPink: boolean;
  alive: boolean;
}

export const createPipelineScene: HeroSceneFactory = (): HeroScene => {
  let ctxRef: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;

  let cardGeo: THREE.PlaneGeometry | null = null;
  let cardMat: THREE.ShaderMaterial | null = null;
  let cardMesh: THREE.InstancedMesh | null = null;
  let metaAttr: THREE.InstancedBufferAttribute | null = null;

  let gutterGeo: THREE.BufferGeometry | null = null;
  let gutterMat: THREE.ShaderMaterial | null = null;
  let gutterLines: THREE.LineSegments | null = null;

  let crossGeo: THREE.BufferGeometry | null = null;
  let crossMat: THREE.ShaderMaterial | null = null;
  let crossLines: THREE.LineSegments | null = null;
  let crossPos: Float32Array | null = null;
  let crossCol: Float32Array | null = null;

  let sparkGeo: THREE.BufferGeometry | null = null;
  let sparkMat: THREE.ShaderMaterial | null = null;
  let sparks: THREE.Points | null = null;

  let pulseOrbGeo: THREE.SphereGeometry | null = null;
  let pulseOrbMat: THREE.MeshBasicMaterial | null = null;
  let pulseOrb: THREE.Mesh | null = null;

  let labelGroup: THREE.Group | null = null;
  const textSprites: THREE.Sprite[] = [];
  const kpiSprites: THREE.Sprite[] = [];
  const panelHandles: PanelHandle[] = [];

  const gutterBoost = new Float32Array(COLS + 1);
  const cardHi = new Float32Array(TOTAL_CARDS);
  const cardFill = new Float32Array(TOTAL_CARDS);
  const cardWarn = new Float32Array(TOTAL_CARDS);
  const cardPos: THREE.Vector3[] = [];
  const colSessionIds: string[] = Array.from({ length: COLS }, () => "");

  const crossArcs: CrossArc[] = Array.from({ length: 16 }, () => ({
    from: new THREE.Vector3(),
    to: new THREE.Vector3(),
    age: 0,
    isPink: true,
    alive: false,
  }));
  let crossCursor = 0;

  let focusCardIdx = 2 * ROWS + 2;
  const orbPos = new THREE.Vector3(colX(2), rowY(2), 0.25);
  const orbTarget = new THREE.Vector3(colX(2), rowY(2), 0.25);

  let smoothEnergy = 0.45;
  let lastDataHash = "";
  let lastLabelRebuildAt = -99;
  let lastPanelUpdateAt = -1;
  let lastAutoPulseAt = 0;

  const focusObj: HeroFocus = {
    target: new THREE.Vector3(0, -0.02, 0.05),
    radius: 6.85,
    minZoom: 0.42,
    maxZoom: 2.2,
  };

  const anchorPool: HeroAnchor[] = Array.from({ length: MAX_ANCHORS }, (_, i) => ({
    id: `pipe-anchor-${i}`,
    position: new THREE.Vector3(),
    label: "",
    sub: undefined,
    tone: "primary",
  }));
  let activeAnchorCount = 0;

  function clearSprites(arr: THREE.Sprite[]): void {
    if (!ctxRef || !labelGroup) return;
    for (let i = 0; i < arr.length; i++) {
      labelGroup.remove(arr[i]);
      ctxRef.text.dispose(arr[i]);
    }
    arr.length = 0;
  }

  function applyQuality(q: QualityTier): void {
    const scale = TIER_SCALE[q] ?? 1;
    if (gutterGeo) {
      const count = Math.max(180, Math.round(MAX_GUTTER_STRANDS * scale));
      gutterGeo.setDrawRange(0, count * GUTTER_SEGS * 2);
    }
    if (sparkGeo) {
      sparkGeo.setDrawRange(0, Math.max(140, Math.round(MAX_SPARKS * scale)));
    }
  }

  function fireCrossArc(fromIdx: number, toIdx: number, isPink = true): void {
    const a = cardPos[fromIdx];
    const b = cardPos[toIdx];
    if (!a || !b) return;
    const arc = crossArcs[crossCursor % crossArcs.length];
    crossCursor++;
    arc.from.copy(a);
    arc.to.copy(b);
    arc.age = 0;
    arc.isPink = isPink;
    arc.alive = true;
  }

  function focusCard(idx: number): void {
    const safe = Math.max(0, Math.min(TOTAL_CARDS - 1, idx));
    const prev = focusCardIdx;
    focusCardIdx = safe;
    cardHi[safe] = 1.0;
    orbTarget.set(cardPos[safe].x, cardPos[safe].y, cardPos[safe].z + 0.12);
    const col = Math.floor(safe / ROWS);
    gutterBoost[col] = Math.min(1.0, gutterBoost[col] + 0.85);
    gutterBoost[col + 1] = Math.min(1.0, gutterBoost[col + 1] + 0.85);
    if (prev !== safe) fireCrossArc(prev, safe, true);
  }

  function rebuildLabels(signals: HudSignals, t: number): void {
    if (!ctxRef || !labelGroup) return;

    // Throttle full sprite-sheet rebuilds to <= 0.4 Hz so OffscreenCanvas font rasterization
    // never stalls the render loop when mock telemetry ticks at 4 Hz!
    if (lastLabelRebuildAt >= 0 && t - lastLabelRebuildAt < 2.5) return;

    let hash = `${signals.counts.working}|${signals.counts.blocked}|${signals.totals.turnsToday}`;
    for (let i = 0; i < signals.sessions.length && i < COLS; i++) {
      const s = signals.sessions[i];
      hash += `;${s.id}:${s.state}:${s.lastAction ?? ""}:${s.recentTools?.length ?? 0}`;
    }
    if (hash === lastDataHash) return;
    lastDataHash = hash;
    lastLabelRebuildAt = t;

    clearSprites(textSprites);
    clearSprites(kpiSprites);

    const ranked = signals.sessions
      .filter((s) => s.state !== "exited")
      .slice()
      .sort((a, b) => {
        const sc = (s: HudSession) =>
          s.isActive ? 5 : s.state === "working" ? 4 : s.state === "blocked" ? 3 : s.state === "idle" ? 2 : 1;
        return sc(b) - sc(a) || b.bytesPerSec - a.bytesPerSec;
      });

    // Top KPI banner strip echoing decision_pipeline.png big numbers.
    const kpis: Array<[string, string, number]> = [
      [`${Math.round(signals.totals.tokensOutPerMin)} TOK/M`, PALETTE.secondary, -2.95],
      [signals.totals.p50TurnMs != null ? `~${Math.round(signals.totals.p50TurnMs)} MS` : `~${signals.links.length} LINKS`, "#ffffff", -1.0],
      [signals.totals.costUsd != null ? `≈ $${signals.totals.costUsd.toFixed(2)}` : `${signals.totals.turnsToday} TURNS`, PALETTE.primary, 1.0],
      [signals.totals.cacheHitPct != null ? `${Math.round(signals.totals.cacheHitPct * 100)}% CACHE` : `${signals.counts.working} LIVE`, PALETTE.accent, 2.95],
    ];
    for (let i = 0; i < kpis.length; i++) {
      const [txt, col, x] = kpis[i];
      const sp = ctxRef.text.make(txt, { size: 0.165, color: col, background: "rgba(6,6,9,0.72)", hud: true, weight: 700 });
      sp.position.set(x, 2.18, 0.25);
      sp.renderOrder = 6;
      labelGroup.add(sp);
      kpiSprites.push(sp);
    }

    let aIdx = 0;
    for (let c = 0; c < COLS; c++) {
      const s = ranked[c];
      const cx = colX(c);
      const cz = cardZ(c);
      colSessionIds[c] = s?.id ?? "";

      const headTxt = s
        ? `${truncateText(s.title || s.id, 13).toUpperCase()} · ${s.state.toUpperCase()}`
        : `LANE 0${c + 1} · STANDBY`;
      const headCol = s?.state === "blocked" ? PALETTE.accent : s?.isActive ? PALETTE.primary : PALETTE.secondary;
      const headSp = ctxRef.text.make(headTxt, {
        size: 0.088,
        color: headCol,
        background: "rgba(6,6,9,0.78)",
        hud: true,
        weight: 600,
      });
      headSp.position.set(cx, rowY(0) + 0.44, cz + 0.05);
      headSp.renderOrder = 5;
      labelGroup.add(headSp);
      textSprites.push(headSp);

      for (let r = 0; r < ROWS; r++) {
        const idx = c * ROWS + r;
        const tool = s?.recentTools && s.recentTools.length > r
          ? s.recentTools[s.recentTools.length - 1 - r]
          : null;
        const file = s?.filesTouched && s.filesTouched.length > r
          ? s.filesTouched[r]
          : null;
        const label = tool
          ? `${tool.name}: ${truncateText(tool.target, 12)}`
          : r === 0 && s?.lastAction
            ? truncateText(s.lastAction, 16)
            : file
              ? truncateText(file, 16)
              : s
                ? `${s.agent.toUpperCase()} · ${r + 1}`
                : `IDLE · 0${r + 1}`;
        const sub = tool
          ? formatBytesPerSec(s?.bytesPerSec ?? 0)
          : s?.branch && r === 0
            ? truncateText(s.branch, 16)
            : "";

        cardFill[idx] = s
          ? clamp01(0.28 + Math.log10(s.bytesPerSec + 10) / 5.4 - r * 0.08)
          : 0.14;
        cardWarn[idx] = s?.state === "blocked" && r === 0 ? 1 : 0;

        // Render crisp text sprite on top 4 rows (keeps sprite count lean and ultra-readable).
        if (r < 4) {
          const sp = ctxRef.text.make(label.toUpperCase(), {
            size: 0.070,
            color: cardWarn[idx] > 0.5 ? PALETTE.accent : r === 0 ? "#ffffff" : "#cfd3e6",
            hud: true,
            weight: r === 0 ? 600 : 500,
          });
          sp.position.set(cx, rowY(r) + 0.03, cz + 0.05);
          sp.renderOrder = 5;
          labelGroup.add(sp);
          textSprites.push(sp);

          if (sub && r === 0) {
            const subSp = ctxRef.text.make(sub.toUpperCase(), {
              size: 0.054,
              color: "#989db4",
              hud: true,
              weight: 500,
            });
            subSp.position.set(cx, rowY(r) - 0.14, cz + 0.05);
            subSp.renderOrder = 5;
            labelGroup.add(subSp);
            textSprites.push(subSp);
          }
        }
      }

      if (s && aIdx < MAX_ANCHORS - 1 && (c === 0 || c === 2 || c === 4)) {
        const a = anchorPool[aIdx++];
        a.id = `pipe-col-${s.id}`;
        a.label = `${truncateText(s.title || s.id, 14).toUpperCase()} · ${s.state.toUpperCase()}`;
        a.sub = s.lastAction ? truncateText(s.lastAction, 20) : formatBytesPerSec(s.bytesPerSec);
        a.tone = s.state === "blocked" ? "warn" : s.isActive ? "accent" : "primary";
        a.position.set(cx, rowY(0) + 0.56, cz + 0.12);
      }
    }

    if (aIdx < MAX_ANCHORS) {
      const a = anchorPool[aIdx++];
      a.id = "pipe-focus-card";
      a.label = `FOCUS · ${ranked[Math.floor(focusCardIdx / ROWS)]?.title.toUpperCase() ?? "PIPELINE"}`;
      a.sub = `${signals.counts.working} WORKING · ${signals.links.length} LINKS`;
      a.tone = "accent";
      a.position.copy(orbPos);
    }
    activeAnchorCount = aIdx;
  }

  return {
    id: "pipeline",
    title: "DECISION PIPELINE",
    palette: PALETTE,

    init(ctx) {
      ctxRef = ctx;
      camera = ctx.camera;

      labelGroup = new THREE.Group();
      ctx.scene.add(labelGroup);

      // 30 glass decision cards in 1 single InstancedMesh.
      cardGeo = new THREE.PlaneGeometry(CARD_W, CARD_H, 1, 1);
      const metaData = new Float32Array(TOTAL_CARDS * 4);
      metaAttr = new THREE.InstancedBufferAttribute(metaData, 4);
      cardGeo.setAttribute("aCardMeta", metaAttr);

      cardMat = new THREE.ShaderMaterial({
        vertexShader: CARD_VERT,
        fragmentShader: CARD_FRAG,
        transparent: true,
        depthWrite: false,
        uniforms: { uTime: { value: 0 } },
      });

      cardMesh = new THREE.InstancedMesh(cardGeo, cardMat, TOTAL_CARDS);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const e = new THREE.Euler();
      const sc = new THREE.Vector3(1, 1, 1);
      cardPos.length = 0;

      for (let c = 0; c < COLS; c++) {
        const cx = colX(c);
        const cz = cardZ(c);
        const yaw = -((c - (COLS - 1) * 0.5) / ((COLS - 1) * 0.5)) * 0.16;
        e.set(0, yaw, 0);
        q.setFromEuler(e);
        for (let r = 0; r < ROWS; r++) {
          const idx = c * ROWS + r;
          const cy = rowY(r);
          const p = new THREE.Vector3(cx, cy, cz);
          cardPos.push(p);
          m.compose(p, q, sc);
          cardMesh.setMatrixAt(idx, m);
          metaData[idx * 4] = 0.4;
          metaData[idx * 4 + 1] = idx === focusCardIdx ? 1.0 : 0.0;
          metaData[idx * 4 + 2] = 0.0;
          metaData[idx * 4 + 3] = ((idx * 17) % 31) / 31;
        }
      }
      cardMesh.instanceMatrix.needsUpdate = true;
      cardMesh.frustumCulled = false;
      cardMesh.renderOrder = 2;
      ctx.scene.add(cardMesh);

      // Vertical glowing gutter light strands weaving down between columns.
      const rng = createRng(0x919e11);
      const gVerts = MAX_GUTTER_STRANDS * GUTTER_SEGS * 2;
      const gPos = new Float32Array(gVerts * 3);
      const gAttr = new Float32Array(gVerts * 4);
      let gPtr = 0;
      for (let i = 0; i < MAX_GUTTER_STRANDS; i++) {
        const gutterIdx = i % (COLS + 1);
        const seed = rng();
        const isPink = rng() < 0.36 ? 1.0 : 0.0;
        for (let s = 0; s < GUTTER_SEGS; s++) {
          const t0 = s / GUTTER_SEGS;
          const t1 = (s + 1) / GUTTER_SEGS;
          gAttr[gPtr * 4] = t0;
          gAttr[gPtr * 4 + 1] = gutterIdx;
          gAttr[gPtr * 4 + 2] = seed;
          gAttr[gPtr * 4 + 3] = isPink;
          gPtr++;
          gAttr[gPtr * 4] = t1;
          gAttr[gPtr * 4 + 1] = gutterIdx;
          gAttr[gPtr * 4 + 2] = seed;
          gAttr[gPtr * 4 + 3] = isPink;
          gPtr++;
        }
      }
      gutterGeo = new THREE.BufferGeometry();
      gutterGeo.setAttribute("position", new THREE.BufferAttribute(gPos, 3));
      gutterGeo.setAttribute("aGutter", new THREE.BufferAttribute(gAttr, 4));
      gutterMat = new THREE.ShaderMaterial({
        vertexShader: GUTTER_VERT,
        fragmentShader: LINE_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: 0.45 },
          uGutterBoost: { value: gutterBoost },
        },
      });
      gutterLines = new THREE.LineSegments(gutterGeo, gutterMat);
      gutterLines.frustumCulled = false;
      gutterLines.renderOrder = 3;
      ctx.scene.add(gutterLines);

      // Cross-column pulse arcs.
      crossPos = new Float32Array(MAX_CROSS_LINES * CROSS_SEGS * 2 * 3);
      crossCol = new Float32Array(MAX_CROSS_LINES * CROSS_SEGS * 2 * 4);
      crossGeo = new THREE.BufferGeometry();
      crossGeo.setAttribute("position", new THREE.BufferAttribute(crossPos, 3));
      crossGeo.setAttribute("aColor", new THREE.BufferAttribute(crossCol, 4));
      crossGeo.setDrawRange(0, 0);
      crossMat = new THREE.ShaderMaterial({
        vertexShader: CROSS_VERT,
        fragmentShader: CROSS_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      crossLines = new THREE.LineSegments(crossGeo, crossMat);
      crossLines.frustumCulled = false;
      crossLines.renderOrder = 4;
      ctx.scene.add(crossLines);

      // Rising/falling gutter sparks.
      const sPos = new Float32Array(MAX_SPARKS * 3);
      const sAttr = new Float32Array(MAX_SPARKS * 3);
      for (let i = 0; i < MAX_SPARKS; i++) {
        const gIdx = i % (COLS + 1);
        const gx = -COLS * COL_STEP * 0.5 + gIdx * COL_STEP;
        sPos[i * 3] = gx + (rng() - 0.5) * 0.24;
        sPos[i * 3 + 1] = (rng() - 0.5) * 4.8;
        sPos[i * 3 + 2] = 0.08 + (rng() - 0.5) * 0.4;
        sAttr[i * 3] = 0.45 + rng() * 1.15;
        sAttr[i * 3 + 1] = 0.6 + rng() * 1.2;
        sAttr[i * 3 + 2] = rng();
      }
      sparkGeo = new THREE.BufferGeometry();
      sparkGeo.setAttribute("position", new THREE.BufferAttribute(sPos, 3));
      sparkGeo.setAttribute("aSpark", new THREE.BufferAttribute(sAttr, 3));
      sparkMat = new THREE.ShaderMaterial({
        vertexShader: SPARK_VERT,
        fragmentShader: SPARK_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 }, uDpr: { value: ctx.dpr } },
      });
      sparks = new THREE.Points(sparkGeo, sparkMat);
      sparks.frustumCulled = false;
      sparks.renderOrder = 4;
      ctx.scene.add(sparks);

      // Traveling hot-pink focus orb gliding across the glass deck.
      pulseOrbGeo = new THREE.SphereGeometry(0.068, 12, 12);
      pulseOrbMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color("#ff4d94"),
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      pulseOrb = new THREE.Mesh(pulseOrbGeo, pulseOrbMat);
      pulseOrb.position.copy(orbPos);
      pulseOrb.renderOrder = 5;
      ctx.scene.add(pulseOrb);

      if (ctx.panels) {
        const pL = ctx.panels.make({
          title: "PIPELINE STATE",
          rows: [["COLUMNS", `${COLS}`], ["CARDS", `${TOTAL_CARDS}`], ["WORKING", "—"], ["BLOCKED", "—"]],
          meter: 0.5,
          spark: [0.3, 0.5, 0.8, 0.6],
          accent: PALETTE.primary,
          width: 1.22,
        });
        pL.object.position.set(-3.65, -1.78, 1.25);
        pL.object.rotation.set(-0.18, 0.26, 0);
        pL.object.renderOrder = 6;
        ctx.scene.add(pL.object);
        panelHandles.push(pL);

        const pR = ctx.panels.make({
          title: "THROUGHPUT",
          rows: [["RATE", "—"], ["TOK/MIN", "—"], ["TOOLS/M", "—"], ["CACHE", "—"]],
          meter: 0.5,
          spark: [0.4, 0.3, 0.6, 0.9],
          accent: PALETTE.accent,
          width: 1.22,
        });
        pR.object.position.set(3.65, -1.78, 1.25);
        pR.object.rotation.set(-0.18, -0.26, 0);
        pR.object.renderOrder = 6;
        ctx.scene.add(pR.object);
        panelHandles.push(pR);
      }

      camera.fov = 47;
      camera.near = 0.1;
      camera.far = 40;
      camera.position.set(0, 0.14, 6.85);
      camera.lookAt(0, -0.02, 0.05);
      camera.updateProjectionMatrix();

      applyQuality(ctx.quality);
    },

    update(t, dt, signals) {
      if (!camera || !cardMat || !metaAttr || !gutterMat || !sparkMat || !pulseOrb || !crossGeo || !crossPos || !crossCol || !crossLines) return;

      rebuildLabels(signals, t);

      const total = Math.max(signals.counts.total, 1);
      const workingRatio = clamp01(signals.counts.working / total);
      smoothEnergy += (0.30 + workingRatio * 0.65 - smoothEnergy) * (1 - Math.exp(-dt * 2.5));

      // Periodically hop the glowing hot-pink focus card for lively rhythm.
      if (t - lastAutoPulseAt > 2.8) {
        lastAutoPulseAt = t;
        focusCard((focusCardIdx + ROWS + 1) % TOTAL_CARDS);
      }

      // Decay card focus highlights and gutter boosts.
      const meta = metaAttr.array as Float32Array;
      for (let i = 0; i < TOTAL_CARDS; i++) {
        const targetHi = i === focusCardIdx ? 0.95 : 0.0;
        cardHi[i] += (targetHi - cardHi[i]) * (1 - Math.exp(-dt * 4.5));
        meta[i * 4] = cardFill[i];
        meta[i * 4 + 1] = cardHi[i];
        meta[i * 4 + 2] = cardWarn[i];
      }
      metaAttr.needsUpdate = true;

      for (let i = 0; i <= COLS; i++) {
        gutterBoost[i] *= Math.exp(-dt * 2.2);
      }

      // Glide glowing focus orb smoothly to newest event card.
      orbPos.lerp(orbTarget, 1 - Math.exp(-dt * 6.5));
      pulseOrb.position.copy(orbPos);
      const orbS = 0.85 + 0.35 * Math.sin(t * 7.2);
      pulseOrb.scale.set(orbS, orbS, orbS);
      if (activeAnchorCount > 0) {
        anchorPool[activeAnchorCount - 1].position.copy(orbPos);
      }

      // Update cross-column arc pulses.
      let vPtr = 0;
      for (let i = 0; i < crossArcs.length; i++) {
        const arc = crossArcs[i];
        if (!arc.alive) continue;
        arc.age += dt * 1.15;
        if (arc.age >= 1) {
          arc.alive = false;
          continue;
        }
        const env = Math.sin(arc.age * Math.PI);
        const mx = (arc.from.x + arc.to.x) * 0.5;
        const my = (arc.from.y + arc.to.y) * 0.5 + 0.32;
        const mz = Math.max(arc.from.z, arc.to.z) + 0.42;
        const cr = arc.isPink ? 1.15 : 0.9;
        const cg = arc.isPink ? 0.25 : 0.9;
        const cb = arc.isPink ? 0.56 : 1.0;
        for (let s = 0; s < CROSS_SEGS; s++) {
          const u0 = s / CROSS_SEGS;
          const u1 = (s + 1) / CROSS_SEGS;
          const it0 = 1 - u0;
          const it1 = 1 - u1;
          const head0 = Math.max(0, 1 - Math.abs(u0 - arc.age) * 3.4);
          const head1 = Math.max(0, 1 - Math.abs(u1 - arc.age) * 3.4);
          const pOff = vPtr * 3;
          const cOff = vPtr * 4;
          crossPos[pOff] = it0 * it0 * arc.from.x + 2 * it0 * u0 * mx + u0 * u0 * arc.to.x;
          crossPos[pOff + 1] = it0 * it0 * arc.from.y + 2 * it0 * u0 * my + u0 * u0 * arc.to.y;
          crossPos[pOff + 2] = it0 * it0 * arc.from.z + 2 * it0 * u0 * mz + u0 * u0 * arc.to.z;
          crossCol[cOff] = cr;
          crossCol[cOff + 1] = cg;
          crossCol[cOff + 2] = cb;
          crossCol[cOff + 3] = (0.14 + head0 * 0.86) * env;

          crossPos[pOff + 3] = it1 * it1 * arc.from.x + 2 * it1 * u1 * mx + u1 * u1 * arc.to.x;
          crossPos[pOff + 4] = it1 * it1 * arc.from.y + 2 * it1 * u1 * my + u1 * u1 * arc.to.y;
          crossPos[pOff + 5] = it1 * it1 * arc.from.z + 2 * it1 * u1 * mz + u1 * u1 * arc.to.z;
          crossCol[cOff + 4] = cr;
          crossCol[cOff + 5] = cg;
          crossCol[cOff + 6] = cb;
          crossCol[cOff + 7] = (0.14 + head1 * 0.86) * env;
          vPtr += 2;
        }
      }
      crossLines.visible = vPtr > 0;
      if (vPtr > 0) {
        crossGeo.setDrawRange(0, vPtr);
        crossGeo.attributes.position.needsUpdate = true;
        crossGeo.attributes.aColor.needsUpdate = true;
      }

      cardMat.uniforms.uTime.value = t;
      gutterMat.uniforms.uTime.value = t;
      gutterMat.uniforms.uEnergy.value = smoothEnergy;
      sparkMat.uniforms.uTime.value = t;

      // Heroic sweep framing all 5 columns, KPI strip, and flanking 3D panels inside viewport.
      const push = Math.sin(t * 0.45) * 0.28 + Math.sin(t * 1.02) * 0.10;
      camera.position.set(
        Math.sin(t * 0.34) * 0.55,
        0.14 + Math.cos(t * 0.40) * 0.18,
        6.85 - push,
      );
      camera.lookAt(Math.sin(t * 0.28) * 0.14, -0.02, 0.05);

      if (panelHandles.length > 0 && (lastPanelUpdateAt < 0 || t - lastPanelUpdateAt >= 1.0)) {
        lastPanelUpdateAt = t;
        const activeS = signals.sessions.find((s) => s.isActive) ?? signals.sessions[0];
        const hist = activeS?.history ?? [];
        panelHandles[0].update({
          title: "PIPELINE STATE",
          rows: [
            ["COLUMNS", `${COLS}`],
            ["CARDS", `${TOTAL_CARDS}`],
            ["WORKING", `${signals.counts.working}`],
            ["BLOCKED", `${signals.counts.blocked}`],
          ],
          meter: clamp01(workingRatio),
          spark: hist.slice(-16),
          accent: PALETTE.primary,
          width: 1.22,
        });
        panelHandles[1]?.update({
          title: "THROUGHPUT",
          rows: [
            ["RATE", formatBytesPerSec(signals.totals.bytesPerSec)],
            ["TOK/MIN", `${Math.round(signals.totals.tokensOutPerMin)}`],
            ["TOOLS/M", signals.totals.toolCallsPerMin != null ? `${signals.totals.toolCallsPerMin.toFixed(1)}` : "—"],
            ["CACHE", signals.totals.cacheHitPct != null ? `${Math.round(signals.totals.cacheHitPct * 100)}%` : "—"],
          ],
          meter: clamp01(signals.totals.cacheHitPct ?? workingRatio),
          spark: hist.slice(-16),
          accent: PALETTE.accent,
          width: 1.22,
        });
      }
    },

    onEvent(event: HudEvent) {
      if (event.kind === "action" || event.kind === "turn-complete" || event.kind === "blocked") {
        const c = colSessionIds.indexOf(event.sessionId);
        const col = c >= 0 ? c : Math.floor((event.at / 100) % COLS);
        const row = event.kind === "blocked" ? 0 : Math.floor((event.at / 17) % 4);
        focusCard(col * ROWS + row);
        lastAutoPulseAt = 0; // keep alive
      } else if (event.kind === "message") {
        const cf = colSessionIds.indexOf(event.from);
        const ct = colSessionIds.indexOf(event.to);
        const a = (cf >= 0 ? cf : 0) * ROWS + 1;
        const b = (ct >= 0 ? ct : 2) * ROWS + 2;
        fireCrossArc(a, b, true);
        gutterBoost[Math.max(0, cf)] = 1.0;
        gutterBoost[Math.max(0, ct)] = 1.0;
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
      if (sparkMat && ctxRef) sparkMat.uniforms.uDpr.value = ctxRef.dpr;
    },

    dispose() {
      clearSprites(textSprites);
      clearSprites(kpiSprites);
      for (let i = 0; i < panelHandles.length; i++) panelHandles[i].dispose();
      panelHandles.length = 0;
      cardGeo?.dispose();
      cardMat?.dispose();
      gutterGeo?.dispose();
      gutterMat?.dispose();
      crossGeo?.dispose();
      crossMat?.dispose();
      sparkGeo?.dispose();
      sparkMat?.dispose();
      pulseOrbGeo?.dispose();
      pulseOrbMat?.dispose();
      ctxRef = null;
      camera = null;
      cardGeo = null;
      cardMat = null;
      cardMesh = null;
      metaAttr = null;
      gutterGeo = null;
      gutterMat = null;
      gutterLines = null;
      crossGeo = null;
      crossMat = null;
      crossLines = null;
      crossPos = null;
      crossCol = null;
      sparkGeo = null;
      sparkMat = null;
      sparks = null;
      pulseOrbGeo = null;
      pulseOrbMat = null;
      pulseOrb = null;
      labelGroup = null;
    },
  };
};
