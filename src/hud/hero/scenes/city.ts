/**
 * DATA CITY — monochrome dithered point-cloud skyline with surgical crimson accents.
 * Reference: r2/data_city.png + r2/panels_in_3d.png.
 * One skyscraper cluster per session (height = activity/tokens, windows flicker with PTY
 * throughput, blocked clusters ignite crimson hot-spots & rooftop warning reticles),
 * fast lidar scan sweep, inter-session link arcs, 3 in-world 3D glass panels (ctx.panels),
 * floating "SESSION / A" text callouts, and close isometric framing filling 80-90% of the frame.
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
import {
  buildCityCoresGeometry,
  buildCityDustGeometry,
  buildCityLayout,
  buildCityPointsGeometry,
  buildCityWireGeometry,
  buildPulseArcGeometry,
  CITY_TIER_SCALE,
  MAX_ANCHORS,
  MAX_CITY_POINTS,
  MAX_CLUSTERS,
  MAX_DUST_POINTS,
  MAX_PULSE_LINKS,
  MAX_RIPPLES,
  PULSE_SEGS,
  type CityLayout,
} from "./city/geometry";
import {
  CITY_CORE_FRAG,
  CITY_CORE_VERT,
  CITY_DUST_FRAG,
  CITY_DUST_VERT,
  CITY_GROUND_FRAG,
  CITY_GROUND_VERT,
  CITY_POINTS_FRAG,
  CITY_POINTS_VERT,
  CITY_PULSE_FRAG,
  CITY_PULSE_VERT,
  CITY_WIRE_FRAG,
  CITY_WIRE_VERT,
} from "./city/shaders";

const PALETTE: HeroPalette = {
  bg: "#050507",
  primary: "#e8ecef",
  secondary: "#7a828e",
  accent: "#ff2d3a",
  ink: "#eef2f6",
};

const SILVER_COLOR = new THREE.Color("#dde4ec");
const RED_COLOR = new THREE.Color("#ff2d3a");
const WHITE_HDR = new THREE.Color(1.2, 1.24, 1.32);

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function truncate(s: string, maxLen: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatBps(bps: number): string {
  if (bps >= 1_048_576) return `${(bps / 1_048_576).toFixed(1)}M/S`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(1)}K/S`;
  return `${Math.round(bps)}B/S`;
}

interface PulseArc {
  active: boolean;
  fromIdx: number;
  toIdx: number;
  age: number;
  warn: boolean;
}

interface ClusterSlot {
  sessionId: string | null;
  title: string;
  state: HudSession["state"];
  scale: number;
  targetScale: number;
  energy: number;
  targetEnergy: number;
  blocked: number;
  targetBlocked: number;
  pulse: number;
  labelSprite: THREE.Sprite | null;
  labelHash: string;
}

export const createCityScene: HeroSceneFactory = (): HeroScene => {
  let ctxRef: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let layout: CityLayout | null = null;

  let rootGroup: THREE.Group | null = null;
  let coreGeo: THREE.BoxGeometry | null = null;
  let coreMat: THREE.ShaderMaterial | null = null;
  let coreMesh: THREE.InstancedMesh | null = null;

  let cityPointsGeo: THREE.BufferGeometry | null = null;
  let cityPointsMat: THREE.ShaderMaterial | null = null;
  let cityPointsObj: THREE.Points | null = null;

  let wireGeo: THREE.BufferGeometry | null = null;
  let wireMat: THREE.ShaderMaterial | null = null;
  let wireObj: THREE.LineSegments | null = null;

  let groundGeo: THREE.PlaneGeometry | null = null;
  let groundMat: THREE.ShaderMaterial | null = null;
  let groundObj: THREE.Mesh | null = null;

  let dustGeo: THREE.BufferGeometry | null = null;
  let dustMat: THREE.ShaderMaterial | null = null;
  let dustObj: THREE.Points | null = null;

  let pulseGeo: THREE.BufferGeometry | null = null;
  let pulseMat: THREE.ShaderMaterial | null = null;
  let pulseObj: THREE.LineSegments | null = null;
  let pulsePos: Float32Array = new Float32Array(0);
  let pulseCol: Float32Array = new Float32Array(0);

  let beaconGeo: THREE.OctahedronGeometry | null = null;
  let beaconMat: THREE.MeshBasicMaterial | null = null;
  let beaconMesh: THREE.InstancedMesh | null = null;

  let tetherGeo: THREE.BufferGeometry | null = null;
  let tetherMat: THREE.LineBasicMaterial | null = null;
  let tetherObj: THREE.LineSegments | null = null;

  let labelGroup: THREE.Group | null = null;
  const microSprites: THREE.Sprite[] = [];
  const panelHandles: PanelHandle[] = [];

  const clusters: ClusterSlot[] = [];
  const clusterBySession = new Map<string, number>();
  const pulseArcs: PulseArc[] = Array.from({ length: MAX_PULSE_LINKS }, () => ({
    active: false,
    fromIdx: 0,
    toIdx: 1,
    age: 0,
    warn: false,
  }));
  let pulseCursor = 0;
  let rippleCursor = 0;

  let clusterScaleArr = new Float32Array(MAX_CLUSTERS).fill(1);
  let clusterEnergyArr = new Float32Array(MAX_CLUSTERS).fill(0.35);
  let clusterBlockedArr = new Float32Array(MAX_CLUSTERS);
  let clusterPulseArr = new Float32Array(MAX_CLUSTERS);

  const anchorPool: HeroAnchor[] = Array.from({ length: MAX_ANCHORS }, (_, i) => ({
    id: `city-${i}`,
    position: new THREE.Vector3(),
    label: "",
    sub: "",
    tone: "primary" as const,
  }));
  const anchorClusterIdx = new Int8Array(MAX_ANCHORS).fill(-1);
  let activeAnchorCount = 0;

  let currentQuality: QualityTier = 3;
  let smoothEnergy = 0.42;
  let smoothBlockedRatio = 0;
  let lastSignalSyncAt = -1;
  let lastPanelSyncAt = -1;
  let lastLinkEmitAt = -1;

  // Scratch objects reused every frame (zero allocations in update()).
  const scratchMatrix = new THREE.Matrix4();
  const scratchPos = new THREE.Vector3();
  const scratchQuat = new THREE.Quaternion();
  const scratchEuler = new THREE.Euler();
  const scratchScale = new THREE.Vector3();
  const scratchColor = new THREE.Color();
  const sparkBuf: number[] = [];
  const panelRowsA: Array<[string, string]> = [
    ["WORKING", "—"],
    ["BLOCKED", "—"],
    ["RATE", "—"],
    ["TOK/MIN", "—"],
    ["CACHE", "—"],
  ];
  const panelRowsB: Array<[string, string]> = [
    ["COST", "—"],
    ["TURNS", "—"],
    ["P50 TURN", "—"],
    ["TOOLS/M", "—"],
    ["DISTRICTS", "—"],
  ];
  const panelRowsC: Array<[string, string]> = [
    ["01", "—"],
    ["02", "—"],
    ["03", "—"],
    ["04", "—"],
    ["05", "—"],
  ];

  const focusObj: HeroFocus = {
    target: new THREE.Vector3(0, 1.12, -0.25),
    radius: 7.05,
    minZoom: 0.35,
    maxZoom: 2.6,
  };

  function applyQuality(q: QualityTier): void {
    currentQuality = q;
    const scale = CITY_TIER_SCALE[q] ?? 1.0;
    if (cityPointsGeo) {
      cityPointsGeo.setDrawRange(0, Math.max(8_000, Math.floor(MAX_CITY_POINTS * scale)));
    }
    if (dustGeo) {
      dustGeo.setDrawRange(0, Math.max(600, Math.floor(MAX_DUST_POINTS * scale)));
    }
  }

  function triggerPulse(fromIdx: number, toIdx: number, warn = false): void {
    if (fromIdx === toIdx) return;
    const arc = pulseArcs[pulseCursor];
    pulseCursor = (pulseCursor + 1) % MAX_PULSE_LINKS;
    arc.active = true;
    arc.fromIdx = fromIdx;
    arc.toIdx = toIdx;
    arc.age = 0;
    arc.warn = warn;
  }

  function triggerRipple(clusterIdx: number, warn: boolean): void {
    if (!groundMat || !layout) return;
    const cl = layout.clusters[clusterIdx % layout.clusters.length];
    const rPos = groundMat.uniforms.uRipplePos.value as THREE.Vector2[];
    const rAges = groundMat.uniforms.uRippleAge.value as Float32Array;
    const rCols = groundMat.uniforms.uRippleColor.value as THREE.Color[];
    rPos[rippleCursor].set(cl.cx, cl.cz);
    rAges[rippleCursor] = 0;
    rCols[rippleCursor].copy(warn ? RED_COLOR : SILVER_COLOR);
    rippleCursor = (rippleCursor + 1) % MAX_RIPPLES;
    if (clusterIdx >= 0 && clusterIdx < clusters.length) {
      clusters[clusterIdx].pulse = 1.0;
    }
  }

  function updateClusterLabel(slot: ClusterSlot, idx: number, signals: HudSignals, session: HudSession | null): void {
    if (!ctxRef || !labelGroup || !layout) return;
    const cl = layout.clusters[idx];
    const text = session
      ? session.state === "blocked"
        ? `BLK / ${truncate(session.title, 12)}`
        : `${truncate(session.title, 11)} / ${Math.round(session.tokensOutPerMin ?? 0)}`
      : `SECTOR / 0${idx + 1}`;
    const hash = `${text}|${session?.state ?? "idle"}`;
    if (hash === slot.labelHash) return;
    slot.labelHash = hash;

    if (slot.labelSprite) {
      labelGroup.remove(slot.labelSprite);
      ctxRef.text.dispose(slot.labelSprite);
      slot.labelSprite = null;
    }

    const isBlocked = session?.state === "blocked";
    const isWorking = session?.state === "working";
    const sprite = ctxRef.text.make(text, {
      size: idx < 3 ? 0.115 : 0.105,
      color: isBlocked ? "#ff4652" : isWorking ? "#eef4f8" : "#9ea8b6",
      background: isBlocked ? "rgba(26, 5, 8, 0.88)" : "rgba(5, 6, 9, 0.86)",
      weight: isWorking || isBlocked ? 600 : 500,
    });
    sprite.renderOrder = 9;
    sprite.position.set(cl.primaryTowerX, cl.primaryTowerH * slot.scale + 0.48, cl.primaryTowerZ);
    labelGroup.add(sprite);
    slot.labelSprite = sprite;
    void signals;
  }

  function syncSignals(signals: HudSignals, t: number): void {
    clusterBySession.clear();
    const sessions = signals.sessions;
    const total = Math.max(1, signals.counts.total);
    smoothEnergy += (clamp01(0.22 + (signals.counts.working / total) * 0.78) - smoothEnergy) * 0.25;
    smoothBlockedRatio += (clamp01(signals.counts.blocked / total) - smoothBlockedRatio) * 0.25;

    activeAnchorCount = 0;
    for (let i = 0; i < MAX_CLUSTERS; i++) {
      const slot = clusters[i];
      const s = sessions[i] ?? null;
      if (s) {
        clusterBySession.set(s.id, i);
        slot.sessionId = s.id;
        slot.title = s.title;
        slot.state = s.state;
        const tokNorm = clamp01((s.tokensOutPerMin ?? 0) / 1800);
        const bpsNorm = clamp01(Math.log10(s.bytesPerSec + 10) / 5.2);
        const act = Math.max(tokNorm, bpsNorm);
        slot.targetScale = s.state === "working" ? 0.92 + act * 0.36 : s.state === "blocked" ? 1.02 : s.state === "idle" ? 0.72 + act * 0.16 : 0.58;
        slot.targetEnergy = s.state === "working" ? 0.48 + act * 0.52 : s.state === "blocked" ? 0.55 : 0.16;
        slot.targetBlocked = s.state === "blocked" ? 1.0 : 0.0;
        updateClusterLabel(slot, i, signals, s);

        if (activeAnchorCount < MAX_ANCHORS && (s.isActive || s.state === "blocked" || s.state === "working")) {
          const anchor = anchorPool[activeAnchorCount];
          anchor.label = truncate(s.title, 16).toUpperCase();
          anchor.sub = s.state === "blocked" ? "BLOCKED · HOTSPOT" : s.lastAction ? truncate(s.lastAction, 22).toUpperCase() : formatBps(s.bytesPerSec);
          anchor.tone = s.state === "blocked" ? "warn" : s.isActive ? "accent" : "primary";
          anchorClusterIdx[activeAnchorCount] = i;
          activeAnchorCount++;
        }
      } else {
        slot.sessionId = null;
        slot.title = `SEC-${i + 1}`;
        slot.state = "idle";
        slot.targetScale = 0.76;
        slot.targetEnergy = 0.18;
        slot.targetBlocked = 0;
        updateClusterLabel(slot, i, signals, null);
      }
    }

    // Periodically fire subtle ambient transit arcs along real session graph links.
    if (lastLinkEmitAt < 0 || t - lastLinkEmitAt >= 1.1) {
      lastLinkEmitAt = t;
      for (let i = 0; i < Math.min(signals.links.length, 3); i++) {
        const lk = signals.links[(Math.floor(t * 2) + i) % signals.links.length];
        const fromIdx = clusterBySession.get(lk.from);
        const toIdx = clusterBySession.get(lk.to);
        if (fromIdx !== undefined && toIdx !== undefined) {
          triggerPulse(fromIdx, toIdx, lk.failed > 0);
        }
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
      for (let i = 0; i < 12; i++) sparkBuf.push(0.2 + 0.15 * Math.sin(t * 2 + i));
    }

    const tpNorm = clamp01(Math.log10(signals.totals.bytesPerSec + 10) / 5.4);
    const cachePct = signals.totals.cacheHitPct;
    const p50 = signals.totals.p50TurnMs;
    const toolsPm = signals.totals.toolCallsPerMin;

    panelRowsA[0][1] = `${signals.counts.working}/${signals.counts.total}`;
    panelRowsA[1][1] = signals.counts.blocked > 0 ? `${signals.counts.blocked} BLOCK` : "0";
    panelRowsA[2][1] = formatBps(signals.totals.bytesPerSec);
    panelRowsA[3][1] = `${Math.round(signals.totals.tokensOutPerMin)}`;
    panelRowsA[4][1] = cachePct != null ? `${Math.round(cachePct * 100)}%` : "—";

    panelHandles[0].update({
      title: "CITY / TELEMETRY",
      rows: panelRowsA,
      meter: tpNorm,
      spark: sparkBuf,
      accent: signals.counts.blocked > 0 ? "#ff2d3a" : "#e8ecef",
      width: 1.24,
    });

    if (panelHandles[1]) {
      panelRowsB[0][1] = signals.totals.costUsd != null ? `$${signals.totals.costUsd.toFixed(2)}` : "—";
      panelRowsB[1][1] = `${signals.totals.turnsToday}`;
      panelRowsB[2][1] = p50 != null ? `${Math.round(p50)}MS` : "—";
      panelRowsB[3][1] = toolsPm != null ? `${toolsPm.toFixed(1)}` : "—";
      panelRowsB[4][1] = `${Math.min(MAX_CLUSTERS, signals.sessions.length)}`;

      panelHandles[1].update({
        title: "HEIGHT FIELD / COST",
        rows: panelRowsB,
        meter: clamp01(signals.totals.quotaPct ?? cachePct ?? smoothEnergy),
        spark: sparkBuf,
        accent: "#b8c2ce",
        width: 1.20,
      });
    }

    if (panelHandles[2]) {
      // Collect real recent tool calls across active sessions.
      let rowIdx = 0;
      for (let i = 0; i < signals.sessions.length && rowIdx < 5; i++) {
        const s = signals.sessions[i];
        const tools = s.recentTools;
        if (tools && tools.length > 0) {
          const latest = tools[tools.length - 1];
          panelRowsC[rowIdx][0] = truncate(s.title, 9);
          panelRowsC[rowIdx][1] = truncate(`${latest.name} ${latest.target}`, 16);
          rowIdx++;
        } else if (s.lastAction) {
          panelRowsC[rowIdx][0] = truncate(s.title, 9);
          panelRowsC[rowIdx][1] = truncate(s.lastAction, 16);
          rowIdx++;
        }
      }
      while (rowIdx < 5) {
        panelRowsC[rowIdx][0] = `SEC-0${rowIdx + 1}`;
        panelRowsC[rowIdx][1] = "STANDBY";
        rowIdx++;
      }

      panelHandles[2].update({
        title: "EXEC / EVENT STREAM",
        rows: panelRowsC,
        meter: smoothEnergy,
        accent: signals.counts.blocked > 0 ? "#ff2d3a" : "#dde4ec",
        width: 1.26,
      });
    }
  }

  return {
    id: "city",
    title: "DATA CITY",
    palette: PALETTE,

    init(ctx: HeroContext) {
      ctxRef = ctx;
      camera = ctx.camera;
      currentQuality = ctx.quality;
      layout = buildCityLayout();

      rootGroup = new THREE.Group();
      ctx.scene.add(rootGroup);

      // Initialize cluster slots.
      clusters.length = 0;
      for (let i = 0; i < MAX_CLUSTERS; i++) {
        clusters.push({
          sessionId: null,
          title: `SEC-${i + 1}`,
          state: "idle",
          scale: 0.92,
          targetScale: 0.92,
          energy: 0.35,
          targetEnergy: 0.35,
          blocked: 0,
          targetBlocked: 0,
          pulse: 0,
          labelSprite: null,
          labelHash: "",
        });
      }

      // 0. Dark obsidian inner skyscraper cores (depth-writing occlusion prevents milky white wash).
      const coresBuilt = buildCityCoresGeometry(layout);
      coreGeo = coresBuilt.geometry;
      coreMat = new THREE.ShaderMaterial({
        vertexShader: CITY_CORE_VERT,
        fragmentShader: CITY_CORE_FRAG,
        depthWrite: true,
        transparent: false,
        uniforms: {
          uClusterScale: { value: clusterScaleArr },
        },
      });
      coreMesh = new THREE.InstancedMesh(coreGeo, coreMat, coresBuilt.count);
      coreMesh.instanceMatrix.array.set(coresBuilt.matrices);
      coreMesh.instanceMatrix.needsUpdate = true;
      coreMesh.frustumCulled = false;
      coreMesh.renderOrder = 0;
      rootGroup.add(coreMesh);

      // 1. Dithered monochrome point-cloud skyline (1 draw call).
      cityPointsGeo = buildCityPointsGeometry(layout);
      cityPointsMat = new THREE.ShaderMaterial({
        vertexShader: CITY_POINTS_VERT,
        fragmentShader: CITY_POINTS_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uDpr: { value: ctx.dpr },
          uEnergy: { value: 0.42 },
          uScanZ: { value: 0 },
          uClusterScale: { value: clusterScaleArr },
          uClusterEnergy: { value: clusterEnergyArr },
          uClusterBlocked: { value: clusterBlockedArr },
          uClusterPulse: { value: clusterPulseArr },
        },
      });
      cityPointsObj = new THREE.Points(cityPointsGeo, cityPointsMat);
      cityPointsObj.frustumCulled = false;
      cityPointsObj.renderOrder = 2;
      rootGroup.add(cityPointsObj);

      // 2. Crisp 1px architectural wireframe edges & street grid (1 draw call).
      wireGeo = buildCityWireGeometry(layout);
      wireMat = new THREE.ShaderMaterial({
        vertexShader: CITY_WIRE_VERT,
        fragmentShader: CITY_WIRE_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uScanZ: { value: 0 },
          uClusterScale: { value: clusterScaleArr },
          uClusterBlocked: { value: clusterBlockedArr },
          uClusterPulse: { value: clusterPulseArr },
        },
      });
      wireObj = new THREE.LineSegments(wireGeo, wireMat);
      wireObj.frustumCulled = false;
      wireObj.renderOrder = 1;
      rootGroup.add(wireObj);

      // 3. Lidar survey ground grid with turn-complete ripples (1 draw call).
      groundGeo = new THREE.PlaneGeometry(14, 11, 1, 1);
      groundMat = new THREE.ShaderMaterial({
        vertexShader: CITY_GROUND_VERT,
        fragmentShader: CITY_GROUND_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
          uScanZ: { value: 0 },
          uRipplePos: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector2()) },
          uRippleAge: { value: new Float32Array(MAX_RIPPLES).fill(-1) },
          uRippleColor: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Color("#dde4ec")) },
          uHasRipples: { value: 0 },
        },
      });
      groundObj = new THREE.Mesh(groundGeo, groundMat);
      groundObj.rotation.x = -Math.PI / 2;
      groundObj.position.set(0, 0, 0.25);
      groundObj.renderOrder = 0;
      rootGroup.add(groundObj);

      // 4. 3-plane parallax atmospheric dust & foreground scan specks (1 draw call).
      dustGeo = buildCityDustGeometry();
      dustMat = new THREE.ShaderMaterial({
        vertexShader: CITY_DUST_VERT,
        fragmentShader: CITY_DUST_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uDpr: { value: ctx.dpr },
          uEnergy: { value: 0.42 },
          uBlockedRatio: { value: 0 },
        },
      });
      dustObj = new THREE.Points(dustGeo, dustMat);
      dustObj.frustumCulled = false;
      dustObj.renderOrder = 3;
      rootGroup.add(dustObj);

      // 5. Inter-session transit pulse arcs (1 draw call).
      const pulseBuilt = buildPulseArcGeometry();
      pulseGeo = pulseBuilt.geometry;
      pulsePos = pulseBuilt.positions;
      pulseCol = pulseBuilt.colors;
      pulseMat = new THREE.ShaderMaterial({
        vertexShader: CITY_PULSE_VERT,
        fragmentShader: CITY_PULSE_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      pulseObj = new THREE.LineSegments(pulseGeo, pulseMat);
      pulseObj.frustumCulled = false;
      pulseObj.renderOrder = 4;
      rootGroup.add(pulseObj);

      // 6. Instanced rooftop diamond beacons marking active & blocked towers (1 draw call).
      beaconGeo = new THREE.OctahedronGeometry(0.085, 0);
      beaconMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      beaconMesh = new THREE.InstancedMesh(beaconGeo, beaconMat, MAX_CLUSTERS);
      beaconMesh.frustumCulled = false;
      beaconMesh.renderOrder = 4;
      rootGroup.add(beaconMesh);

      // 7. Labels group + static survey micro-markers.
      labelGroup = new THREE.Group();
      rootGroup.add(labelGroup);

      const microSpecs: ReadonlyArray<[string, number, number, number]> = [
        ["LIDAR // 108K PTS", -2.35, 0.34, 2.35],
        ["CITY / ISOMETRIC", 0.05, 0.25, 2.75],
      ];
      for (const [text, mx, my, mz] of microSpecs) {
        const sp = ctx.text.make(text, {
          size: 0.095,
          color: "rgba(214, 224, 236, 0.72)",
          background: "rgba(5, 6, 9, 0.72)",
          weight: 500,
        });
        sp.renderOrder = 9;
        sp.position.set(mx, my, mz);
        labelGroup.add(sp);
        microSprites.push(sp);
      }

      // 8. Three in-world 3D glass panels (ctx.panels) positioned cleanly inside safe viewport margins.
      if (ctx.panels) {
        const p0 = ctx.panels.make({
          title: "CITY / TELEMETRY",
          rows: panelRowsA,
          meter: 0.5,
          spark: [0.3, 0.45, 0.4, 0.6, 0.55, 0.7],
          accent: "#e8ecef",
          width: 1.24,
        });
        p0.object.position.set(-2.36, 2.66, 1.48);
        p0.object.rotation.y = 0.20;
        p0.object.renderOrder = 10;
        rootGroup.add(p0.object);
        panelHandles.push(p0);

        const p1 = ctx.panels.make({
          title: "HEIGHT FIELD / COST",
          rows: panelRowsB,
          meter: 0.42,
          spark: [0.25, 0.35, 0.52, 0.48, 0.62, 0.58],
          accent: "#b8c2ce",
          width: 1.20,
        });
        p1.object.position.set(2.42, 2.52, 0.85);
        p1.object.rotation.y = -0.22;
        p1.object.renderOrder = 10;
        rootGroup.add(p1.object);
        panelHandles.push(p1);

        const p2 = ctx.panels.make({
          title: "EXEC / EVENT STREAM",
          rows: panelRowsC,
          meter: 0.48,
          accent: "#dde4ec",
          width: 1.26,
        });
        p2.object.position.set(2.14, 0.94, 2.18);
        p2.object.rotation.y = -0.20;
        p2.object.renderOrder = 10;
        rootGroup.add(p2.object);
        panelHandles.push(p2);

        // Hairline leader tethers dropping cleanly from panels to the skyline grid.
        const tVerts = new Float32Array([
          -2.36, 2.18, 1.48, -2.05, 1.15, 0.25,
          2.42, 2.04, 0.85, 2.25, 1.18, 0.10,
          2.14, 0.54, 2.18, 1.25, 0.16, 1.35,
        ]);
        tetherGeo = new THREE.BufferGeometry();
        tetherGeo.setAttribute("position", new THREE.BufferAttribute(tVerts, 3));
        tetherMat = new THREE.LineBasicMaterial({
          color: "#a8b4c4",
          transparent: true,
          opacity: 0.30,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        tetherObj = new THREE.LineSegments(tetherGeo, tetherMat);
        rootGroup.add(tetherObj);
      }

      applyQuality(currentQuality);
      camera.position.set(-1.35, 2.95, 6.75);
      camera.lookAt(focusObj.target);
    },

    update(t: number, dt: number, signals: HudSignals) {
      if (!camera || !layout || !cityPointsMat || !wireMat || !groundMat || !dustMat || !beaconMesh) return;

      // Sync session metrics at ~4 Hz so heights/labels stay snappy without rebuilding every frame.
      if (lastSignalSyncAt < 0 || t - lastSignalSyncAt >= 0.25) {
        lastSignalSyncAt = t;
        syncSignals(signals, t);
      }
      if (lastPanelSyncAt < 0 || t - lastPanelSyncAt >= 0.25) {
        lastPanelSyncAt = t;
        syncPanels(signals, t);
      }

      // Smoothly interpolate cluster scales, energies, blocked state, and decay event pulses.
      const k = 1 - Math.exp(-dt * 4.5);
      const pulseDecay = Math.exp(-dt * 2.2);
      for (let i = 0; i < MAX_CLUSTERS; i++) {
        const slot = clusters[i];
        slot.scale += (slot.targetScale - slot.scale) * k;
        slot.energy += (slot.targetEnergy - slot.energy) * k;
        slot.blocked += (slot.targetBlocked - slot.blocked) * k;
        slot.pulse *= pulseDecay;

        clusterScaleArr[i] = slot.scale;
        clusterEnergyArr[i] = slot.energy;
        clusterBlockedArr[i] = slot.blocked;
        clusterPulseArr[i] = slot.pulse;

        const cl = layout.clusters[i];
        const topY = cl.primaryTowerH * slot.scale;
        if (slot.labelSprite) {
          slot.labelSprite.position.y = topY + 0.48 + Math.sin(t * 1.4 + i) * 0.03;
        }

        // Update rooftop diamond beacons.
        const bSpin = t * (slot.blocked > 0.4 ? 4.8 : 1.6) + i;
        const bScale = slot.blocked > 0.4
          ? 1.15 + 0.45 * Math.sin(t * 11.0 + i)
          : slot.state === "working"
            ? 0.85 + 0.25 * Math.sin(t * 3.8 + i)
            : 0.45;
        scratchPos.set(cl.primaryTowerX, topY + 0.34, cl.primaryTowerZ);
        scratchEuler.set(0, bSpin, Math.PI * 0.25);
        scratchQuat.setFromEuler(scratchEuler);
        scratchScale.set(bScale, bScale * 1.35, bScale);
        scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
        beaconMesh.setMatrixAt(i, scratchMatrix);
        if (slot.blocked > 0.4) {
          scratchColor.setRGB(1.55, 0.14, 0.20);
        } else if (slot.state === "working") {
          scratchColor.copy(WHITE_HDR);
        } else {
          scratchColor.setRGB(0.45, 0.50, 0.56);
        }
        beaconMesh.setColorAt(i, scratchColor);
      }
      beaconMesh.instanceMatrix.needsUpdate = true;
      if (beaconMesh.instanceColor) beaconMesh.instanceColor.needsUpdate = true;

      // Keep projected anchor coordinates locked to tower crowns.
      for (let i = 0; i < activeAnchorCount; i++) {
        const ci = anchorClusterIdx[i];
        if (ci >= 0 && ci < MAX_CLUSTERS) {
          const cl = layout.clusters[ci];
          anchorPool[i].position.set(cl.primaryTowerX, cl.primaryTowerH * clusters[ci].scale + 0.28, cl.primaryTowerZ);
        }
      }

      // Fast sweeping lidar plane crossing front-to-back continuously (~3.2s period).
      const scanPeriod = 3.2 - smoothEnergy * 0.8;
      const scanPhase = (t / scanPeriod) % 1;
      const scanZ = -4.2 + scanPhase * 9.0;

      // Update inter-session link arcs arcing overhead between tower tops.
      let pVert = 0;
      for (let i = 0; i < MAX_PULSE_LINKS; i++) {
        const arc = pulseArcs[i];
        if (!arc.active) continue;
        arc.age += dt * 1.25;
        if (arc.age >= 1.0) {
          arc.active = false;
          continue;
        }
        const a = layout.clusters[arc.fromIdx];
        const b = layout.clusters[arc.toIdx];
        const ay = a.primaryTowerH * clusters[arc.fromIdx].scale + 0.18;
        const by = b.primaryTowerH * clusters[arc.toIdx].scale + 0.18;
        const mx = (a.primaryTowerX + b.primaryTowerX) * 0.5;
        const my = Math.max(ay, by) + 0.95;
        const mz = (a.primaryTowerZ + b.primaryTowerZ) * 0.5;
        const env = Math.sin(arc.age * Math.PI);
        const cr = arc.warn ? 1.55 : 1.15;
        const cg = arc.warn ? 0.18 : 1.20;
        const cb = arc.warn ? 0.24 : 1.28;

        for (let s = 0; s < PULSE_SEGS; s++) {
          const u0 = s / PULSE_SEGS;
          const u1 = (s + 1) / PULSE_SEGS;
          const it0 = 1 - u0;
          const it1 = 1 - u1;
          const head0 = Math.max(0, 1 - Math.abs(u0 - arc.age) * 3.6);
          const head1 = Math.max(0, 1 - Math.abs(u1 - arc.age) * 3.6);
          const pOff = pVert * 3;
          const cOff = pVert * 4;
          pulsePos[pOff] = it0 * it0 * a.primaryTowerX + 2 * it0 * u0 * mx + u0 * u0 * b.primaryTowerX;
          pulsePos[pOff + 1] = it0 * it0 * ay + 2 * it0 * u0 * my + u0 * u0 * by;
          pulsePos[pOff + 2] = it0 * it0 * a.primaryTowerZ + 2 * it0 * u0 * mz + u0 * u0 * b.primaryTowerZ;
          pulseCol[cOff] = cr;
          pulseCol[cOff + 1] = cg;
          pulseCol[cOff + 2] = cb;
          pulseCol[cOff + 3] = (0.14 + head0 * 0.86) * env;

          pulsePos[pOff + 3] = it1 * it1 * a.primaryTowerX + 2 * it1 * u1 * mx + u1 * u1 * b.primaryTowerX;
          pulsePos[pOff + 4] = it1 * it1 * ay + 2 * it1 * u1 * my + u1 * u1 * by;
          pulsePos[pOff + 5] = it1 * it1 * a.primaryTowerZ + 2 * it1 * u1 * mz + u1 * u1 * b.primaryTowerZ;
          pulseCol[cOff + 4] = cr;
          pulseCol[cOff + 5] = cg;
          pulseCol[cOff + 6] = cb;
          pulseCol[cOff + 7] = (0.14 + head1 * 0.86) * env;
          pVert += 2;
        }
      }
      if (pulseObj && pulseGeo) {
        pulseObj.visible = pVert > 0;
        if (pVert > 0) {
          pulseGeo.setDrawRange(0, pVert);
          pulseGeo.attributes.position.needsUpdate = true;
          pulseGeo.attributes.aColor.needsUpdate = true;
        }
      }

      // Advance ground lidar ripples.
      let hasRipples = 0;
      const rAges = groundMat.uniforms.uRippleAge.value as Float32Array;
      for (let i = 0; i < MAX_RIPPLES; i++) {
        if (rAges[i] >= 0) {
          rAges[i] += dt * 0.85;
          if (rAges[i] >= 1) rAges[i] = -1;
          else hasRipples = 1;
        }
      }

      cityPointsMat.uniforms.uTime.value = t;
      cityPointsMat.uniforms.uEnergy.value = smoothEnergy;
      cityPointsMat.uniforms.uScanZ.value = scanZ;

      wireMat.uniforms.uTime.value = t;
      wireMat.uniforms.uScanZ.value = scanZ;

      groundMat.uniforms.uTime.value = t;
      groundMat.uniforms.uScanZ.value = scanZ;
      groundMat.uniforms.uHasRipples.value = hasRipples;

      dustMat.uniforms.uTime.value = t;
      dustMat.uniforms.uEnergy.value = smoothEnergy;
      dustMat.uniforms.uBlockedRatio.value = smoothBlockedRatio;

      // Close dramatic isometric 3/4 orbit keeping full crowns & 3D panels framed cleanly.
      const orbitAng = -0.18 + Math.sin(t * 0.24) * 0.28;
      const pushDist = 6.72 - Math.sin(t * 0.52) * 0.34;
      const camY = 2.86 + Math.cos(t * 0.38) * 0.24;
      camera.position.set(
        Math.sin(orbitAng) * pushDist,
        camY,
        Math.cos(orbitAng) * pushDist,
      );
      camera.lookAt(focusObj.target.x + Math.sin(t * 0.28) * 0.12, focusObj.target.y, focusObj.target.z);
    },

    onEvent(event: HudEvent) {
      if (event.kind === "message") {
        const fromIdx = clusterBySession.get(event.from) ?? 0;
        const toIdx = clusterBySession.get(event.to) ?? 1;
        triggerPulse(fromIdx, toIdx, false);
      } else if (event.kind === "blocked") {
        const idx = clusterBySession.get(event.sessionId) ?? 0;
        triggerRipple(idx, true);
      } else if (event.kind === "turn-complete") {
        const idx = clusterBySession.get(event.sessionId) ?? 0;
        triggerRipple(idx, false);
      } else if (event.kind === "action") {
        const idx = clusterBySession.get(event.sessionId);
        if (idx !== undefined) {
          clusters[idx].pulse = Math.max(clusters[idx].pulse, 0.72);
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
      if (!ctxRef) return;
      if (cityPointsMat) cityPointsMat.uniforms.uDpr.value = ctxRef.dpr;
      if (dustMat) dustMat.uniforms.uDpr.value = ctxRef.dpr;
    },

    focus(): HeroFocus {
      return focusObj;
    },

    dispose() {
      if (ctxRef) {
        for (let i = 0; i < microSprites.length; i++) ctxRef.text.dispose(microSprites[i]);
        microSprites.length = 0;
        for (let i = 0; i < clusters.length; i++) {
          if (clusters[i].labelSprite) {
            ctxRef.text.dispose(clusters[i].labelSprite!);
            clusters[i].labelSprite = null;
          }
        }
      }
      for (let i = 0; i < panelHandles.length; i++) panelHandles[i].dispose();
      panelHandles.length = 0;

      coreGeo?.dispose();
      coreMat?.dispose();
      cityPointsGeo?.dispose();
      cityPointsMat?.dispose();
      wireGeo?.dispose();
      wireMat?.dispose();
      groundGeo?.dispose();
      groundMat?.dispose();
      dustGeo?.dispose();
      dustMat?.dispose();
      pulseGeo?.dispose();
      pulseMat?.dispose();
      beaconGeo?.dispose();
      beaconMat?.dispose();
      tetherGeo?.dispose();
      tetherMat?.dispose();

      clusters.length = 0;
      clusterBySession.clear();
      layout = null;
      rootGroup = null;
      coreGeo = null;
      coreMat = null;
      coreMesh = null;
      cityPointsGeo = null;
      cityPointsMat = null;
      cityPointsObj = null;
      wireGeo = null;
      wireMat = null;
      wireObj = null;
      groundGeo = null;
      groundMat = null;
      groundObj = null;
      dustGeo = null;
      dustMat = null;
      dustObj = null;
      pulseGeo = null;
      pulseMat = null;
      pulseObj = null;
      beaconGeo = null;
      beaconMat = null;
      beaconMesh = null;
      tetherGeo = null;
      tetherMat = null;
      tetherObj = null;
      labelGroup = null;
      ctxRef = null;
      camera = null;
    },
  };
};
