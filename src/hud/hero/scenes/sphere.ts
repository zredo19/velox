/**
 * COST SPHERE — huge half-sphere of scrolling monospace text/bit-cells filling the left 2/3
 * of the frame, exploding radial token/cost strands bursting rightward, green/white/red orbital
 * arcs sweeping through the dark concavity (red = blocked), overlapping background wireframe
 * spheres, and 3 tethered 3D glass panels (ctx.panels) in the outer strand field.
 * References: r2/cost_sphere.png + r2/wire_spheres.png + r2/panels_in_3d.png.
 *
 * GPU animation; zero per-frame allocations in update(). No DOM (Worker-safe).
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
import {
  buildArcRibbonsGeometry,
  buildBackgroundWireSpheresGeometry,
  buildGlyphAtlasTexture,
  buildGlyphShellMesh,
  buildInteriorFilamentsGeometry,
  buildRadialRaysGeometry,
  buildSphereDustGeometry,
  buildSphereRimGeometry,
  charToGlyphIndex,
  GLYPHS_PER_COL,
  HISTORY_TEX_W,
  MAX_ANCHORS,
  MAX_DUST_POINTS,
  MAX_GLYPH_CELLS,
  MAX_GLYPH_COLS,
  MAX_RAYS,
  SPHERE_CENTER_X,
  SPHERE_CENTER_Y,
  SPHERE_CENTER_Z,
  SPHERE_RADIUS,
  SPHERE_TIER_SCALE,
} from "./sphere/geometry";
import {
  FILAMENT_FRAG,
  FILAMENT_VERT,
  GLYPH_FRAG,
  GLYPH_VERT,
  RAY_FRAG,
  RAY_VERT,
  RIBBON_FRAG,
  RIBBON_VERT,
  RIM_FRAG,
  RIM_VERT,
  SPHERE_DUST_FRAG,
  SPHERE_DUST_VERT,
  WIRE_SPHERES_FRAG,
  WIRE_SPHERES_VERT,
} from "./sphere/shaders";

const PALETTE: HeroPalette = {
  bg: "#050706",
  primary: "#e6ece8",
  secondary: "#3eff84",
  accent: "#ff3040",
  ink: "#e4ebe6",
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function truncate(s: string, maxLen: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, Math.max(0, maxLen - 1))}…`;
}

function shortModel(model: string | null): string {
  if (!model) return "LOCAL";
  return model.replace(/^claude-/, "").replace(/^gemini-/, "GEM-").toUpperCase();
}

export const createSphereScene: HeroSceneFactory = (): HeroScene => {
  let ctxRef: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let rootGroup: THREE.Group | null = null;

  let atlasTex: THREE.CanvasTexture | null = null;
  let glyphMesh: THREE.InstancedMesh | null = null;
  let glyphMat: THREE.ShaderMaterial | null = null;
  let glyphAttr: THREE.InstancedBufferAttribute | null = null;

  let rimGeo: THREE.BufferGeometry | null = null;
  let rimMat: THREE.ShaderMaterial | null = null;
  let rimObj: THREE.LineSegments | null = null;

  let histData: Uint8Array | null = null;
  let histTex: THREE.DataTexture | null = null;
  let rayGeo: THREE.BufferGeometry | null = null;
  let rayMat: THREE.ShaderMaterial | null = null;
  let rayObj: THREE.LineSegments | null = null;

  let ribbonGeo: THREE.BufferGeometry | null = null;
  let ribbonMat: THREE.ShaderMaterial | null = null;
  let ribbonObj: THREE.Mesh | null = null;

  let filGeo: THREE.BufferGeometry | null = null;
  let filMat: THREE.ShaderMaterial | null = null;
  let filObj: THREE.LineSegments | null = null;

  let wireGeo: THREE.BufferGeometry | null = null;
  let wireMat: THREE.ShaderMaterial | null = null;
  let wireObj: THREE.LineSegments | null = null;

  let dustGeo: THREE.BufferGeometry | null = null;
  let dustMat: THREE.ShaderMaterial | null = null;
  let dustObj: THREE.Points | null = null;

  let tetherGeo: THREE.BufferGeometry | null = null;
  let tetherMat: THREE.LineBasicMaterial | null = null;
  let tetherObj: THREE.LineSegments | null = null;

  const staticSprites: THREE.Sprite[] = [];
  const dynamicSprites: THREE.Sprite[] = [];
  const panelHandles: PanelHandle[] = [];

  const anchorPool: HeroAnchor[] = Array.from({ length: MAX_ANCHORS }, (_, i) => ({
    id: `sphere-${i}`,
    position: new THREE.Vector3(),
    label: "",
    sub: "",
    tone: "primary" as const,
  }));
  let activeAnchorCount = 0;

  let currentQuality: QualityTier = 3;
  let smoothEnergy = 0.44;
  let smoothBlockedRatio = 0;
  let costPulse = 0;
  let arcFlash = 0;
  let lastSignalSyncAt = -1;
  let lastPanelSyncAt = -1;
  let lastGlyphHash = "";
  let lastLabelHash = "";

  // Reused scratch buffers (zero allocations per frame).
  const sparkBuf: number[] = [];
  const panelRowsCost: Array<[string, string]> = [
    ["COST TODAY", "—"],
    ["TOK/MIN", "—"],
    ["CACHE HIT", "—"],
    ["P50 TURN", "—"],
    ["QUOTA", "—"],
  ];
  const panelRowsModels: Array<[string, string]> = [
    ["01", "—"],
    ["02", "—"],
    ["03", "—"],
    ["04", "—"],
  ];
  const panelRowsStreams: Array<[string, string]> = [
    ["01", "—"],
    ["02", "—"],
    ["03", "—"],
    ["04", "—"],
    ["05", "—"],
  ];
  const modelCounts = new Map<string, { sessions: number; tokens: number; blocked: number }>();

  const focusObj: HeroFocus = {
    target: new THREE.Vector3(-0.75, 0.0, 0.0),
    radius: 6.45,
    minZoom: 0.35,
    maxZoom: 2.6,
  };

  function applyQuality(q: QualityTier): void {
    currentQuality = q;
    const scale = SPHERE_TIER_SCALE[q] ?? 1.0;
    if (glyphMesh) {
      glyphMesh.count = Math.max(1_800, Math.floor(MAX_GLYPH_CELLS * scale));
    }
    if (rayGeo) {
      rayGeo.setDrawRange(0, Math.max(400, Math.floor(MAX_RAYS * scale)) * 2);
    }
    if (dustGeo) {
      dustGeo.setDrawRange(0, Math.max(500, Math.floor(MAX_DUST_POINTS * scale)));
    }
  }

  /**
   * Bakes real session model names, token counts, costs, tool names, and hex telemetry
   * directly into the sphere's instanced glyph index attribute whenever snapshots change.
   */
  function updateGlyphText(signals: HudSignals): void {
    if (!glyphAttr) return;
    const hash = `${signals.counts.working}|${signals.counts.blocked}|${Math.round(signals.totals.tokensOutPerMin / 100)}|${signals.sessions.map((s) => `${s.id}:${s.state}`).join(",")}`;
    if (hash === lastGlyphHash) return;
    lastGlyphHash = hash;

    const lines: string[] = [];
    const costStr = signals.totals.costUsd != null ? `$${signals.totals.costUsd.toFixed(2)}` : "$0.00";
    lines.push(`COST ${costStr}  TURNS ${signals.totals.turnsToday}  TOK/M ${Math.round(signals.totals.tokensOutPerMin)}  `);
    for (let i = 0; i < signals.sessions.length; i++) {
      const s = signals.sessions[i];
      const tok = s.tokensOutPerMin ?? 0;
      const cache = s.cacheHitPct != null ? `${Math.round(s.cacheHitPct * 100)}%` : "--%";
      const stateTag = s.state === "blocked" ? "BLK" : s.state === "working" ? "WRK" : "IDL";
      lines.push(`${shortModel(s.model)} ${truncate(s.title, 9)} ${stateTag} ${tok} ${cache}  `);
      if (s.recentTools && s.recentTools.length > 0) {
        const t = s.recentTools[s.recentTools.length - 1];
        lines.push(`${t.name}:${truncate(t.target, 12)}  `);
      }
    }
    if (lines.length === 0) lines.push("VELOX COST SPHERE STANDBY 0000  ");

    const arr = glyphAttr.array as Float32Array;
    for (let col = 0; col < MAX_GLYPH_COLS; col++) {
      const line = lines[col % lines.length];
      const len = Math.max(1, line.length);
      for (let row = 0; row < GLYPHS_PER_COL; row++) {
        const idx = col * GLYPHS_PER_COL + row;
        // Keep ~14% solid block cells for the unmistakable dithered stipple texture of cost_sphere.png.
        if (((col * 17 + row * 31) % 29) < 3) {
          arr[idx] = 56 + ((col + row) % 4); // ▓▒░█
        } else {
          arr[idx] = charToGlyphIndex(line[(row + col * 3) % len]);
        }
      }
    }
    glyphAttr.needsUpdate = true;
  }

  function updateHistoryTexture(signals: HudSignals): void {
    if (!histData || !histTex) return;
    // Blend active sessions' token/activity history across the 64-texel ray spectrum.
    for (let i = 0; i < HISTORY_TEX_W; i++) {
      let acc = 0.08;
      let count = 0;
      for (let sIdx = 0; sIdx < signals.sessions.length; sIdx++) {
        const s = signals.sessions[sIdx];
        const h = s.history;
        if (h.length > 0) {
          const bi = Math.min(h.length - 1, Math.floor((i / HISTORY_TEX_W) * h.length));
          acc += h[bi] * (s.state === "working" ? 1.2 : s.state === "blocked" ? 0.95 : 0.35);
          count++;
        }
      }
      const norm = count > 0 ? clamp01(acc / Math.max(1, count * 0.85)) : 0.35;
      const byte = Math.round(norm * 255);
      histData[i * 4] = byte;
      histData[i * 4 + 1] = byte;
      histData[i * 4 + 2] = byte;
      histData[i * 4 + 3] = 255;
    }
    histTex.needsUpdate = true;
  }

  function updateCalloutsAndAnchors(signals: HudSignals): void {
    if (!ctxRef || !rootGroup) return;
    const sessions = signals.sessions;
    const labelKey = sessions.slice(0, 5).map((s) => `${s.id}:${s.state}:${Math.round((s.tokensOutPerMin ?? 0) / 50)}`).join("|") + `|${signals.totals.costUsd ?? 0}`;
    if (labelKey === lastLabelHash) return;
    lastLabelHash = labelKey;

    for (let i = 0; i < dynamicSprites.length; i++) {
      rootGroup.remove(dynamicSprites[i]);
      ctxRef.text.dispose(dynamicSprites[i]);
    }
    dynamicSprites.length = 0;

    activeAnchorCount = 0;
    const rimSlots: ReadonlyArray<[number, number, number]> = [
      [0.54, 1.38, 1.0],
      [0.20, 1.38, 1.0],
      [-0.14, 1.38, 1.0],
      [-0.46, 1.38, 1.0],
      [0.78, 0.96, 1.0],
    ];

    for (let i = 0; i < Math.min(4, sessions.length); i++) {
      const s = sessions[i];
      const [phi, theta] = rimSlots[i];
      const r = SPHERE_RADIUS + 0.24;
      const x = SPHERE_CENTER_X + r * Math.cos(phi) * Math.sin(theta);
      const y = SPHERE_CENTER_Y + r * Math.sin(phi);
      const z = SPHERE_CENTER_Z + r * Math.cos(phi) * Math.cos(theta) + 0.24;

      const isBlocked = s.state === "blocked";
      const text = isBlocked
        ? `BLK · ${truncate(s.title, 11)}`
        : `${shortModel(s.model)} · ${Math.round(s.tokensOutPerMin ?? 0)}/M`;
      const sp = ctxRef.text.make(text, {
        size: isBlocked ? 0.115 : 0.098,
        color: isBlocked ? "#ff4652" : s.state === "working" ? "#7cffaa" : "#d8e2dc",
        background: isBlocked ? "rgba(28, 5, 9, 0.90)" : "rgba(5, 8, 6, 0.86)",
        weight: isBlocked || s.isActive ? 600 : 500,
      });
      sp.renderOrder = 9;
      sp.position.set(x - 0.55, y + 0.24, z + 0.12);
      rootGroup.add(sp);
      dynamicSprites.push(sp);

      if (activeAnchorCount < MAX_ANCHORS) {
        const anchor = anchorPool[activeAnchorCount];
        anchor.position.set(x - 0.22, y - 0.12, z);
        anchor.label = truncate(s.title, 14).toUpperCase();
        anchor.sub = isBlocked ? "BLOCKED · ARC ALERT" : `${shortModel(s.model)} · ${s.tokensOutPerMin ?? 0} TOK/M`;
        anchor.tone = isBlocked ? "warn" : s.isActive ? "accent" : "primary";
        activeAnchorCount++;
      }
    }
  }

  function syncPanels(signals: HudSignals, t: number): void {
    if (panelHandles.length === 0) return;

    const activeS = signals.sessions.find((s) => s.isActive) ?? signals.sessions[0];
    const hist = activeS?.history;
    sparkBuf.length = 0;
    if (hist && hist.length > 0) {
      const start = Math.max(0, hist.length - 18);
      for (let i = start; i < hist.length; i++) sparkBuf.push(hist[i]);
    } else {
      for (let i = 0; i < 12; i++) sparkBuf.push(0.25 + 0.2 * Math.sin(t * 2 + i));
    }

    const totals = signals.totals;
    panelRowsCost[0][1] = totals.costUsd != null ? `$${totals.costUsd.toFixed(2)}` : "—";
    panelRowsCost[1][1] = `${Math.round(totals.tokensOutPerMin)}`;
    panelRowsCost[2][1] = totals.cacheHitPct != null ? `${Math.round(totals.cacheHitPct * 100)}%` : "—";
    panelRowsCost[3][1] = totals.p50TurnMs != null ? `${Math.round(totals.p50TurnMs)}MS` : "—";
    panelRowsCost[4][1] = totals.quotaPct != null ? `${Math.round(totals.quotaPct * 100)}%` : "—";

    panelHandles[0].update({
      title: "COST LAB / TOTALS",
      rows: panelRowsCost,
      meter: clamp01(totals.quotaPct ?? smoothEnergy),
      spark: sparkBuf,
      accent: signals.counts.blocked > 0 ? "#ff3040" : "#3eff84",
      width: 1.24,
    });

    if (panelHandles[1]) {
      modelCounts.clear();
      for (let i = 0; i < signals.sessions.length; i++) {
        const s = signals.sessions[i];
        const key = shortModel(s.model);
        const cur = modelCounts.get(key) ?? { sessions: 0, tokens: 0, blocked: 0 };
        cur.sessions++;
        cur.tokens += s.tokensOutPerMin ?? 0;
        if (s.state === "blocked") cur.blocked++;
        modelCounts.set(key, cur);
      }
      let idx = 0;
      for (const [m, info] of modelCounts) {
        if (idx >= 4) break;
        panelRowsModels[idx][0] = truncate(m, 12);
        panelRowsModels[idx][1] = info.blocked > 0 ? `${info.tokens}/M BLK` : `${info.tokens}/M · ${info.sessions}`;
        idx++;
      }
      while (idx < 4) {
        panelRowsModels[idx][0] = "IDLE";
        panelRowsModels[idx][1] = "—";
        idx++;
      }
      panelHandles[1].update({
        title: "MODEL ALLOCATION",
        rows: panelRowsModels,
        meter: clamp01(totals.cacheHitPct ?? 0.6),
        accent: "#e6ece8",
        width: 1.24,
      });
    }

    if (panelHandles[2]) {
      let r = 0;
      for (let i = 0; i < signals.sessions.length && r < 5; i++) {
        const s = signals.sessions[i];
        const tag = s.state === "blocked" ? "BLOCKED" : `${s.tokensOutPerMin ?? 0}/M`;
        panelRowsStreams[r][0] = truncate(s.title, 10);
        panelRowsStreams[r][1] = tag;
        r++;
      }
      while (r < 5) {
        panelRowsStreams[r][0] = `CH-0${r + 1}`;
        panelRowsStreams[r][1] = "—";
        r++;
      }
      panelHandles[2].update({
        title: "ACTIVE STREAMS",
        rows: panelRowsStreams,
        meter: smoothEnergy,
        spark: sparkBuf,
        accent: signals.counts.blocked > 0 ? "#ff3040" : "#3eff84",
        width: 1.24,
      });
    }
  }

  return {
    id: "sphere",
    title: "COST SPHERE",
    palette: PALETTE,

    init(ctx: HeroContext) {
      ctxRef = ctx;
      camera = ctx.camera;
      currentQuality = ctx.quality;

      rootGroup = new THREE.Group();
      ctx.scene.add(rootGroup);

      // 1. Background overlapping wireframe spheres (wire_spheres.png depth layer).
      wireGeo = buildBackgroundWireSpheresGeometry();
      wireMat = new THREE.ShaderMaterial({
        vertexShader: WIRE_SPHERES_VERT,
        fragmentShader: WIRE_SPHERES_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
        },
      });
      wireObj = new THREE.LineSegments(wireGeo, wireMat);
      wireObj.frustumCulled = false;
      wireObj.renderOrder = 0;
      rootGroup.add(wireObj);

      // 2. Wispy emerald/silver vertical filaments inside the dark concave bowl.
      filGeo = buildInteriorFilamentsGeometry();
      filMat = new THREE.ShaderMaterial({
        vertexShader: FILAMENT_VERT,
        fragmentShader: FILAMENT_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: 0.44 },
          uBlockedRatio: { value: 0 },
        },
      });
      filObj = new THREE.LineSegments(filGeo, filMat);
      filObj.frustumCulled = false;
      filObj.renderOrder = 1;
      rootGroup.add(filObj);

      // 3. Monospace glyph shell wrapping the huge half-sphere (1 InstancedMesh draw call).
      atlasTex = buildGlyphAtlasTexture();
      glyphMat = new THREE.ShaderMaterial({
        vertexShader: GLYPH_VERT,
        fragmentShader: GLYPH_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uAtlas: { value: atlasTex },
          uTime: { value: 0 },
          uEnergy: { value: 0.44 },
          uBlockedRatio: { value: 0 },
          uCostPulse: { value: 0 },
        },
      });
      const builtShell = buildGlyphShellMesh(glyphMat);
      glyphMesh = builtShell.mesh;
      glyphAttr = builtShell.glyphAttr;
      rootGroup.add(glyphMesh);

      // 4. Twin razor-sharp outer meridian rims + degree ticks.
      rimGeo = buildSphereRimGeometry();
      rimMat = new THREE.ShaderMaterial({
        vertexShader: RIM_VERT,
        fragmentShader: RIM_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: 0.44 },
          uCostPulse: { value: 0 },
        },
      });
      rimObj = new THREE.LineSegments(rimGeo, rimMat);
      rimObj.frustumCulled = false;
      rimObj.renderOrder = 3;
      rootGroup.add(rimObj);

      // 5. Exploding radial cost/token light strands bursting straight rightward.
      histData = new Uint8Array(HISTORY_TEX_W * 4);
      histData.fill(140);
      histTex = new THREE.DataTexture(histData, HISTORY_TEX_W, 1, THREE.RGBAFormat);
      histTex.minFilter = THREE.LinearFilter;
      histTex.magFilter = THREE.LinearFilter;
      histTex.wrapS = THREE.ClampToEdgeWrapping;
      histTex.wrapT = THREE.ClampToEdgeWrapping;
      histTex.needsUpdate = true;

      rayGeo = buildRadialRaysGeometry();
      rayMat = new THREE.ShaderMaterial({
        vertexShader: RAY_VERT,
        fragmentShader: RAY_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uHistTex: { value: histTex },
          uTime: { value: 0 },
          uEnergy: { value: 0.44 },
          uBlockedRatio: { value: 0 },
          uCostPulse: { value: 0 },
        },
      });
      rayObj = new THREE.LineSegments(rayGeo, rayMat);
      rayObj.frustumCulled = false;
      rayObj.renderOrder = 2;
      rootGroup.add(rayObj);

      // 6. Sweeping tapered orbital arc ribbons inside the concavity (green/white/red).
      ribbonGeo = buildArcRibbonsGeometry();
      ribbonMat = new THREE.ShaderMaterial({
        vertexShader: RIBBON_VERT,
        fragmentShader: RIBBON_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: 0.44 },
          uBlockedRatio: { value: 0 },
          uArcFlash: { value: 0 },
        },
      });
      ribbonObj = new THREE.Mesh(ribbonGeo, ribbonMat);
      ribbonObj.frustumCulled = false;
      ribbonObj.renderOrder = 4;
      rootGroup.add(ribbonObj);

      // 7. 3-plane parallax ambient dust & sparks.
      dustGeo = buildSphereDustGeometry();
      dustMat = new THREE.ShaderMaterial({
        vertexShader: SPHERE_DUST_VERT,
        fragmentShader: SPHERE_DUST_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uDpr: { value: ctx.dpr },
          uEnergy: { value: 0.44 },
          uBlockedRatio: { value: 0 },
        },
      });
      dustObj = new THREE.Points(dustGeo, dustMat);
      dustObj.frustumCulled = false;
      dustObj.renderOrder = 3;
      rootGroup.add(dustObj);

      // 8. Static dial / coordinate markers cleanly clear of top/bottom chrome.
      const microSpecs: ReadonlyArray<[string, number, number, number]> = [
        ["COST SHELL // R2.92", -2.92, 1.55, 1.05],
        ["ARC FIELD // LIVE", -2.85, -1.52, 1.05],
      ];
      for (const [label, mx, my, mz] of microSpecs) {
        const sp = ctx.text.make(label, {
          size: 0.095,
          color: "rgba(218, 232, 222, 0.74)",
          background: "rgba(5, 8, 6, 0.76)",
          weight: 500,
        });
        sp.renderOrder = 9;
        sp.position.set(mx, my, mz);
        rootGroup.add(sp);
        staticSprites.push(sp);
      }

      // 9. Three floating 3D glass panels (ctx.panels) neatly framed inside the right third.
      if (ctx.panels) {
        const p0 = ctx.panels.make({
          title: "COST LAB / TOTALS",
          rows: panelRowsCost,
          meter: 0.48,
          spark: [0.3, 0.4, 0.55, 0.48, 0.72, 0.65],
          accent: "#3eff84",
          width: 1.24,
        });
        p0.object.position.set(1.94, 1.34, 1.22);
        p0.object.rotation.y = -0.14;
        p0.object.renderOrder = 10;
        rootGroup.add(p0.object);
        panelHandles.push(p0);

        const p1 = ctx.panels.make({
          title: "MODEL ALLOCATION",
          rows: panelRowsModels,
          meter: 0.78,
          accent: "#e6ece8",
          width: 1.24,
        });
        p1.object.position.set(2.04, 0.02, 1.15);
        p1.object.rotation.y = -0.18;
        p1.object.renderOrder = 10;
        rootGroup.add(p1.object);
        panelHandles.push(p1);

        const p2 = ctx.panels.make({
          title: "ACTIVE STREAMS",
          rows: panelRowsStreams,
          meter: 0.52,
          spark: [0.22, 0.38, 0.46, 0.62, 0.58, 0.76],
          accent: "#3eff84",
          width: 1.24,
        });
        p2.object.position.set(1.94, -1.24, 1.24);
        p2.object.rotation.y = -0.14;
        p2.object.renderOrder = 10;
        rootGroup.add(p2.object);
        panelHandles.push(p2);

        // Thin leader tethers linking the 3D glass panels cleanly back to the sphere bezel.
        const tVerts = new Float32Array([
          1.30, 1.34, 1.22, 0.56, 1.18, 0.62,
          1.40, 0.02, 1.15, 0.68, 0.00, 0.62,
          1.30, -1.24, 1.24, 0.55, -1.14, 0.62,
        ]);
        tetherGeo = new THREE.BufferGeometry();
        tetherGeo.setAttribute("position", new THREE.BufferAttribute(tVerts, 3));
        tetherMat = new THREE.LineBasicMaterial({
          color: "#6ad88e",
          transparent: true,
          opacity: 0.32,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        tetherObj = new THREE.LineSegments(tetherGeo, tetherMat);
        rootGroup.add(tetherObj);
      }

      applyQuality(currentQuality);
      camera.position.set(0.32, 0.14, 6.42);
      camera.lookAt(focusObj.target);
    },

    update(t: number, dt: number, signals: HudSignals) {
      if (!camera || !glyphMat || !rimMat || !rayMat || !ribbonMat || !filMat || !wireMat || !dustMat) return;

      const total = Math.max(1, signals.counts.total);
      smoothEnergy += (clamp01(0.24 + (signals.counts.working / total) * 0.76) - smoothEnergy) * (1 - Math.exp(-dt * 4));
      smoothBlockedRatio += (clamp01(signals.counts.blocked / total) - smoothBlockedRatio) * (1 - Math.exp(-dt * 4));
      costPulse *= Math.exp(-dt * 2.4);
      arcFlash *= Math.exp(-dt * 2.8);

      if (lastSignalSyncAt < 0 || t - lastSignalSyncAt >= 0.35) {
        lastSignalSyncAt = t;
        updateGlyphText(signals);
        updateHistoryTexture(signals);
        updateCalloutsAndAnchors(signals);
      }
      if (lastPanelSyncAt < 0 || t - lastPanelSyncAt >= 0.25) {
        lastPanelSyncAt = t;
        syncPanels(signals, t);
      }

      glyphMat.uniforms.uTime.value = t;
      glyphMat.uniforms.uEnergy.value = smoothEnergy;
      glyphMat.uniforms.uBlockedRatio.value = smoothBlockedRatio;
      glyphMat.uniforms.uCostPulse.value = costPulse;

      rimMat.uniforms.uTime.value = t;
      rimMat.uniforms.uEnergy.value = smoothEnergy;
      rimMat.uniforms.uCostPulse.value = costPulse;

      rayMat.uniforms.uTime.value = t;
      rayMat.uniforms.uEnergy.value = smoothEnergy;
      rayMat.uniforms.uBlockedRatio.value = smoothBlockedRatio;
      rayMat.uniforms.uCostPulse.value = costPulse;

      ribbonMat.uniforms.uTime.value = t;
      ribbonMat.uniforms.uEnergy.value = smoothEnergy;
      ribbonMat.uniforms.uBlockedRatio.value = smoothBlockedRatio;
      ribbonMat.uniforms.uArcFlash.value = arcFlash;

      filMat.uniforms.uTime.value = t;
      filMat.uniforms.uEnergy.value = smoothEnergy;
      filMat.uniforms.uBlockedRatio.value = smoothBlockedRatio;

      wireMat.uniforms.uTime.value = t;

      dustMat.uniforms.uTime.value = t;
      dustMat.uniforms.uEnergy.value = smoothEnergy;
      dustMat.uniforms.uBlockedRatio.value = smoothBlockedRatio;

      // Subtle living breathing sway on the huge curved half-sphere assembly.
      if (ribbonObj) {
        ribbonObj.rotation.y = Math.sin(t * 0.32) * 0.06;
      }

      // Close dramatic framing: huge half-sphere fills left 2/3, exploding strands + panels cleanly inside right 1/3.
      const pushIn = Math.sin(t * 0.48) * 0.28;
      camera.position.set(
        0.34 + Math.sin(t * 0.26) * 0.22,
        0.14 + Math.cos(t * 0.34) * 0.18,
        6.40 - pushIn,
      );
      camera.lookAt(
        focusObj.target.x + 0.18 + Math.sin(t * 0.22) * 0.06,
        focusObj.target.y,
        focusObj.target.z,
      );
    },

    onEvent(event: HudEvent) {
      if (event.kind === "turn-complete") {
        costPulse = 1.0;
        arcFlash = 0.85;
      } else if (event.kind === "message") {
        arcFlash = Math.max(arcFlash, 1.0);
      } else if (event.kind === "blocked") {
        costPulse = 1.0;
        arcFlash = 1.0;
      } else if (event.kind === "action") {
        costPulse = Math.max(costPulse, 0.55);
      }
    },

    anchors(): HeroAnchor[] {
      return anchorPool.slice(0, activeAnchorCount);
    },

    setQuality(q: QualityTier) {
      applyQuality(q);
    },

    resize() {
      if (dustMat && ctxRef) {
        dustMat.uniforms.uDpr.value = ctxRef.dpr;
      }
    },

    focus(): HeroFocus {
      return focusObj;
    },

    dispose() {
      if (ctxRef) {
        for (let i = 0; i < staticSprites.length; i++) ctxRef.text.dispose(staticSprites[i]);
        staticSprites.length = 0;
        for (let i = 0; i < dynamicSprites.length; i++) ctxRef.text.dispose(dynamicSprites[i]);
        dynamicSprites.length = 0;
      }
      for (let i = 0; i < panelHandles.length; i++) panelHandles[i].dispose();
      panelHandles.length = 0;

      atlasTex?.dispose();
      histTex?.dispose();
      glyphMesh?.geometry.dispose();
      glyphMat?.dispose();
      rimGeo?.dispose();
      rimMat?.dispose();
      rayGeo?.dispose();
      rayMat?.dispose();
      ribbonGeo?.dispose();
      ribbonMat?.dispose();
      filGeo?.dispose();
      filMat?.dispose();
      wireGeo?.dispose();
      wireMat?.dispose();
      dustGeo?.dispose();
      dustMat?.dispose();
      tetherGeo?.dispose();
      tetherMat?.dispose();

      modelCounts.clear();
      rootGroup = null;
      atlasTex = null;
      glyphMesh = null;
      glyphMat = null;
      glyphAttr = null;
      rimGeo = null;
      rimMat = null;
      rimObj = null;
      histData = null;
      histTex = null;
      rayGeo = null;
      rayMat = null;
      rayObj = null;
      ribbonGeo = null;
      ribbonMat = null;
      ribbonObj = null;
      filGeo = null;
      filMat = null;
      filObj = null;
      wireGeo = null;
      wireMat = null;
      wireObj = null;
      dustGeo = null;
      dustMat = null;
      dustObj = null;
      tetherGeo = null;
      tetherMat = null;
      tetherObj = null;
      ctxRef = null;
      camera = null;
    },
  };
};
