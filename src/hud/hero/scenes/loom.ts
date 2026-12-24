/**
 * CONTEXT LOOM hero scene — Round 2 (S2, S5, S10, S11, S12).
 * Reference: hud-refs/loom.jpg + r2/panels_in_3d.png.
 * Close-up HD framing filling 85%+ of the viewport, 4 angled in-world 3D glass panels (ctx.panels)
 * wired by hairlines to the spine, 6 layer markers (L1-L6), 18 real context labels, 12 output
 * labels, faster packet flow & turn-start sweep, and focus() for mouse orbit/pan/zoom.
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
  buildDepthGridGeometry,
  buildDustGeometry,
  buildLoomCurvesGeometry,
  buildSpineGeometry,
  getLeftRowY,
  getRightRowY,
  LOOM_INPUT_LABELS,
  LOOM_LEFT_TOP,
  LOOM_LEFT_X,
  LOOM_OUTPUT_SLOTS,
  LOOM_RIGHT_TOP,
  LOOM_RIGHT_X,
  LOOM_WAIST_Y,
  QUALITY_CURVE_COUNT,
  QUALITY_DENSITY_GAIN,
} from "./loom/geometry";
import {
  CURVE_FRAGMENT_SHADER,
  CURVE_VERTEX_SHADER,
  DUST_FRAGMENT_SHADER,
  DUST_VERTEX_SHADER,
  WAIST_FRAGMENT_SHADER,
  WAIST_VERTEX_SHADER,
} from "./loom/shaders";

const PALETTE: HeroPalette = {
  bg: "#07060a",
  primary: "#f2c7a0",
  secondary: "#c8743f",
  accent: "#fff4e6",
  ink: "#e9dccf",
};

const SWEEP_DURATION_SEC = 0.72;
const DEFAULT_CAMERA_Z = 5.85;
const LAYER_XS: readonly number[] = [-2.42, -1.62, -0.82, 0.82, 1.62, 2.42];

function formatCompactNum(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(Math.round(n));
}

export const createLoomScene: HeroSceneFactory = (): HeroScene => {
  let ctx: HeroContext | null = null;
  let camera: THREE.PerspectiveCamera | null = null;

  let curvesGeo: THREE.BufferGeometry | null = null;
  let curvesMat: THREE.ShaderMaterial | null = null;
  let curvesObj: THREE.LineSegments | null = null;

  let spineLinesGeo: THREE.BufferGeometry | null = null;
  let spineLinesMat: THREE.LineBasicMaterial | null = null;
  let spineNodesGeo: THREE.BufferGeometry | null = null;
  let spineNodesMat: THREE.PointsMaterial | null = null;
  let spineLinesObj: THREE.LineSegments | null = null;
  let spineNodesObj: THREE.Points | null = null;

  let tetherGeo: THREE.BufferGeometry | null = null;
  let tetherMat: THREE.LineBasicMaterial | null = null;
  let tetherObj: THREE.LineSegments | null = null;

  let gridGeo: THREE.BufferGeometry | null = null;
  let gridMat: THREE.LineBasicMaterial | null = null;
  let gridObj: THREE.LineSegments | null = null;

  let dustGeo: THREE.BufferGeometry | null = null;
  let dustMat: THREE.ShaderMaterial | null = null;
  let dustObj: THREE.Points | null = null;

  let waistGeo: THREE.PlaneGeometry | null = null;
  let waistMat: THREE.ShaderMaterial | null = null;
  let waistObj: THREE.Mesh | null = null;

  const inputGlowBytes = new Uint8Array(LOOM_INPUT_LABELS.length * 4);
  let inputGlowTex: THREE.DataTexture | null = null;

  const inputSprites: THREE.Sprite[] = [];
  const layerSprites: THREE.Sprite[] = [];
  const outputSprites: (THREE.Sprite | null)[] = new Array(LOOM_OUTPUT_SLOTS).fill(null);
  const outputTexts: string[] = new Array(LOOM_OUTPUT_SLOTS).fill("");

  let panelContext: PanelHandle | null = null;
  let panelTools: PanelHandle | null = null;
  let panelMetrics: PanelHandle | null = null;
  let panelSwarm: PanelHandle | null = null;

  let currentQuality: QualityTier = 3;
  let smoothEnergy = 0.42;
  let smoothBlocked = 0;
  let sweepProgress = -1;
  let sweepFlash = 0;
  let lastWorking = 0;
  let lastBlocked = 0;
  let lastBps = 0;
  let lastActiveLabel = "STANDBY";
  let lastCurveCount = QUALITY_CURVE_COUNT[3];
  let lastSignalUpdateTime = -1;

  const focus: HeroFocus = {
    target: new THREE.Vector3(0, LOOM_WAIST_Y * 0.4, 0),
    radius: DEFAULT_CAMERA_Z,
    minZoom: 0.42,
    maxZoom: 2.5,
  };

  const sparkScratch: number[] = new Array(24).fill(0.2);

  const anchors: HeroAnchor[] = [
    {
      id: "loom-waist",
      position: new THREE.Vector3(0, LOOM_WAIST_Y - 1.56, 0.14),
      label: "CONTEXT / LOADED",
      sub: "6 LAYERS · 6000 LINKS",
      tone: "accent",
    },
    {
      id: "loom-inputs",
      position: new THREE.Vector3(LOOM_LEFT_X - 0.35, LOOM_LEFT_TOP + 0.44, 0),
      label: "INPUTS",
      sub: `${LOOM_INPUT_LABELS.length} SOURCES`,
      tone: "primary",
    },
    {
      id: "loom-outputs",
      position: new THREE.Vector3(LOOM_RIGHT_X + 0.48, LOOM_RIGHT_TOP + 0.36, 0),
      label: "OUTPUTS",
      sub: "STANDBY",
      tone: "primary",
    },
  ];

  const rebuildQualityGeometry = (quality: QualityTier) => {
    if (!ctx) return;
    currentQuality = quality;
    lastCurveCount = QUALITY_CURVE_COUNT[quality];

    if (curvesObj && curvesGeo) {
      curvesGeo.dispose();
      curvesGeo = buildLoomCurvesGeometry(quality);
      curvesObj.geometry = curvesGeo;
    }
    if (curvesMat) {
      curvesMat.uniforms.uDensityGain.value = QUALITY_DENSITY_GAIN[quality];
    }
    if (dustObj && dustGeo) {
      dustGeo.dispose();
      dustGeo = buildDustGeometry(quality);
      dustObj.geometry = dustGeo;
    }
    // Keep all 4 glass cards at Q3/Q2; shed bottom 2 cards only at emergency Q1/Q0.
    const showSecondary = quality >= 2;
    if (panelSwarm) panelSwarm.object.visible = showSecondary;
    if (panelMetrics) panelMetrics.object.visible = showSecondary;
  };

  const syncOutputLabels = (signals: HudSignals) => {
    if (!ctx) return;
    const sessions = signals.sessions;
    const activeCount = sessions.length;

    for (let i = 0; i < LOOM_OUTPUT_SLOTS; i++) {
      let desired = "";
      let color = "#d8c3ad";
      if (activeCount > 0) {
        const s = sessions[i % activeCount];
        if (i < activeCount) {
          desired = s.lastAction || s.taskTitle || s.title;
          color =
            s.state === "blocked"
              ? "#ff8468"
              : s.state === "working"
                ? "#f0dfd0"
                : "#8f7d6e";
        } else {
          desired = `${s.title} · ${s.state === "working" && s.bytesPerSec > 0 ? Math.round(s.bytesPerSec / 1024) + "K" : s.state}`;
          color = s.state === "blocked" ? "#ff8468" : s.state === "working" ? "#a68e7a" : "#705e51";
        }
      }
      const key = `${desired}|${color}`;
      if (outputTexts[i] === key) continue;
      outputTexts[i] = key;

      const old = outputSprites[i];
      if (old) {
        ctx.scene.remove(old);
        ctx.text.dispose(old);
        outputSprites[i] = null;
      }

      if (desired.length > 0) {
        const trimmed = desired.length > 20 ? desired.slice(0, 19) + "…" : desired;
        const sp = ctx.text.make(trimmed, {
          size: 0.118,
          color,
          hud: true,
          weight: 500,
        });
        sp.center.set(0, 0.5);
        sp.position.set(LOOM_RIGHT_X + 0.14, getRightRowY(i), 0);
        sp.material.opacity = i < activeCount ? 0.92 : 0.52;
        ctx.scene.add(sp);
        outputSprites[i] = sp;
      }
    }
  };

  const updatePanels = (signals: HudSignals) => {
    const active =
      signals.sessions.find((s) => s.isActive) ??
      signals.sessions.find((s) => s.state === "working") ??
      signals.sessions[0] ??
      null;

    // Normalize token history or fallback to activity history for sparkline.
    const tokHist = active?.tokensHistory;
    if (tokHist && tokHist.length >= 2) {
      let maxV = 100;
      const start = Math.max(0, tokHist.length - 24);
      for (let i = start; i < tokHist.length; i++) {
        if (tokHist[i] > maxV) maxV = tokHist[i];
      }
      const len = tokHist.length - start;
      for (let i = 0; i < 24; i++) {
        const srcIdx = start + Math.min(len - 1, Math.floor((i / 23) * (len - 1)));
        sparkScratch[i] = Math.min(1, tokHist[srcIdx] / maxV);
      }
    } else if (active?.history && active.history.length >= 2) {
      const h = active.history;
      const start = Math.max(0, h.length - 24);
      const len = h.length - start;
      for (let i = 0; i < 24; i++) {
        const srcIdx = start + Math.min(len - 1, Math.floor((i / 23) * (len - 1)));
        sparkScratch[i] = h[srcIdx];
      }
    }

    if (panelContext) {
      const cachePct = active?.cacheHitPct ?? signals.totals.cacheHitPct;
      panelContext.update({
        title: "CONTEXT // FEED",
        accent: PALETTE.primary,
        width: 1.56,
        meter: active?.contextPct ?? 0.42,
        rows: [
          ["MODEL", active?.model ?? "UNKNOWN"],
          ["BRANCH", active?.branch ?? "DETACHED"],
          ["CACHE", typeof cachePct === "number" ? `${Math.round(cachePct * 100)}%` : "—"],
          ["TOK/MIN", formatCompactNum(active?.tokensOutPerMin ?? signals.totals.tokensOutPerMin)],
        ],
        spark: sparkScratch,
      });
    }

    if (panelTools) {
      const tools = active?.recentTools ?? [];
      const rows: Array<[string, string]> = [];
      if (tools.length > 0) {
        const slice = tools.slice(-4).reverse();
        for (const tc of slice) {
          rows.push([tc.name, tc.target]);
        }
      } else {
        const fallbacks = signals.sessions.slice(0, 4);
        for (const fs of fallbacks) {
          rows.push([fs.title, fs.lastAction ?? fs.state]);
        }
      }
      panelTools.update({
        title: "RECENT TOOLS",
        accent: signals.counts.blocked > 0 ? "#ff7b5c" : "#e5b07a",
        width: 1.66,
        rows,
        spark: active?.history ? active.history.slice(-24) : undefined,
      });
    }

    if (panelMetrics) {
      const p50 = signals.totals.p50TurnMs;
      const tpm = signals.totals.toolCallsPerMin;
      const cost = signals.totals.costUsd;
      panelMetrics.update({
        title: "LOOM // METRICS",
        accent: PALETTE.accent,
        width: 1.58,
        meter: signals.totals.quotaPct ?? 0.5,
        rows: [
          ["ACTIVE", `${signals.counts.working}/${signals.counts.total} · ${signals.counts.blocked} BLK`],
          ["FLOW", `${Math.round(signals.totals.bytesPerSec / 1024)} KB/S`],
          ["P50 TURN", typeof p50 === "number" ? `${(p50 / 1000).toFixed(1)}S` : "—"],
          ["TOOL/MIN", typeof tpm === "number" ? `${tpm.toFixed(1)}` : "—"],
          ["COST", typeof cost === "number" ? `≈$${cost.toFixed(2)}` : "—"],
        ],
      });
    }

    if (panelSwarm) {
      const top = signals.sessions.slice(0, 4);
      const rows: Array<[string, string]> = top.map((s) => [
        s.title,
        s.state === "working" ? `${Math.round(s.bytesPerSec / 1024)}K/S` : s.state.toUpperCase(),
      ]);
      panelSwarm.update({
        title: "SWARM // LINKS",
        accent: signals.counts.blocked > 0 ? "#ff7b5c" : "#d89a66",
        width: 1.5,
        rows,
      });
    }
  };

  return {
    id: "loom",
    title: "CONTEXT LOOM",
    palette: PALETTE,

    focus(): HeroFocus {
      return focus;
    },

    init(heroCtx: HeroContext) {
      ctx = heroCtx;
      camera = heroCtx.camera;
      currentQuality = heroCtx.quality;
      lastCurveCount = QUALITY_CURVE_COUNT[currentQuality];

      camera.fov = 48;
      camera.position.set(0, 0.04, DEFAULT_CAMERA_Z);
      camera.lookAt(focus.target);
      camera.updateProjectionMatrix();

      const colPrimary = new THREE.Color(PALETTE.primary);
      const colSecondary = new THREE.Color(PALETTE.secondary);
      const colAccent = new THREE.Color(PALETTE.accent);

      inputGlowBytes.fill(128);
      inputGlowTex = new THREE.DataTexture(
        inputGlowBytes,
        LOOM_INPUT_LABELS.length,
        1,
        THREE.RGBAFormat,
        THREE.UnsignedByteType,
      );
      inputGlowTex.minFilter = THREE.NearestFilter;
      inputGlowTex.magFilter = THREE.NearestFilter;
      inputGlowTex.generateMipmaps = false;
      inputGlowTex.needsUpdate = true;

      // 1. Subtle perspective depth grid.
      gridGeo = buildDepthGridGeometry();
      gridMat = new THREE.LineBasicMaterial({
        color: new THREE.Color("#4d3020"),
        transparent: true,
        opacity: 0.09,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      gridObj = new THREE.LineSegments(gridGeo, gridMat);
      heroCtx.scene.add(gridObj);

      // 2. Crisp multi-plane dust points (including foreground motes crossing close to lens).
      dustGeo = buildDustGeometry(currentQuality);
      dustMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uDpr: { value: heroCtx.dpr },
          uEnergy: { value: smoothEnergy },
          uColorPrimary: { value: colPrimary },
          uColorSecondary: { value: colSecondary },
        },
        vertexShader: DUST_VERTEX_SHADER,
        fragmentShader: DUST_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      dustObj = new THREE.Points(dustGeo, dustMat);
      heroCtx.scene.add(dustObj);

      // 3. Architectural vertical spine + left feed chevrons + terminal pin dots.
      const spine = buildSpineGeometry();
      spineLinesGeo = spine.lines;
      spineLinesMat = new THREE.LineBasicMaterial({
        color: new THREE.Color("#967860"),
        transparent: true,
        opacity: 0.25,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      spineLinesObj = new THREE.LineSegments(spineLinesGeo, spineLinesMat);
      heroCtx.scene.add(spineLinesObj);

      spineNodesGeo = spine.nodes;
      spineNodesMat = new THREE.PointsMaterial({
        color: colAccent,
        size: 0.036,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      spineNodesObj = new THREE.Points(spineNodesGeo, spineNodesMat);
      heroCtx.scene.add(spineNodesObj);

      // 4. Dense converging low-alpha curves (indexed LineSegments, 1 draw call).
      curvesGeo = buildLoomCurvesGeometry(currentQuality);
      curvesMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: smoothEnergy },
          uPacketSpeed: { value: 0.48 },
          uPacketDensity: { value: 0.75 },
          uSweepProgress: { value: -1 },
          uBlockedTint: { value: 0 },
          uDensityGain: { value: QUALITY_DENSITY_GAIN[currentQuality] },
          tInputGlow: { value: inputGlowTex },
          uColorPrimary: { value: colPrimary },
          uColorSecondary: { value: colSecondary },
          uColorAccent: { value: colAccent },
        },
        vertexShader: CURVE_VERTEX_SHADER,
        fragmentShader: CURVE_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      curvesObj = new THREE.LineSegments(curvesGeo, curvesMat);
      heroCtx.scene.add(curvesObj);

      // 5. Compact glowing golden-white waist dot.
      waistGeo = new THREE.PlaneGeometry(0.56, 0.56);
      waistMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: smoothEnergy },
          uSweepFlash: { value: 0 },
          uColorPrimary: { value: colPrimary },
          uColorSecondary: { value: colSecondary },
          uColorAccent: { value: colAccent },
        },
        vertexShader: WAIST_VERTEX_SHADER,
        fragmentShader: WAIST_FRAGMENT_SHADER,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      waistObj = new THREE.Mesh(waistGeo, waistMat);
      waistObj.position.set(0, LOOM_WAIST_Y, 0.08);
      heroCtx.scene.add(waistObj);

      // 6. Left column Claude Code context source labels.
      for (let i = 0; i < LOOM_INPUT_LABELS.length; i++) {
        const sp = heroCtx.text.make(LOOM_INPUT_LABELS[i], {
          size: 0.118,
          color: PALETTE.ink,
          hud: false,
          weight: i < 4 ? 600 : 400,
        });
        sp.center.set(1, 0.5);
        sp.position.set(LOOM_LEFT_X - 0.22, getLeftRowY(i), 0);
        sp.material.opacity = 0.7;
        heroCtx.scene.add(sp);
        inputSprites.push(sp);
      }

      // 7. Layer guide labels (L1..L6) cleanly below the bottom glass cards.
      for (let i = 0; i < LAYER_XS.length; i++) {
        const sp = heroCtx.text.make(`L${i + 1}`, {
          size: 0.088,
          color: "#b3977f",
          hud: true,
          weight: 500,
        });
        sp.position.set(LAYER_XS[i], -2.18, -0.18);
        sp.material.opacity = 0.62;
        heroCtx.scene.add(sp);
        layerSprites.push(sp);
      }

      // 8. In-world 3D glass panels (ctx.panels) angled symmetrically around the waist.
      if (heroCtx.panels) {
        panelContext = heroCtx.panels.make({
          title: "CONTEXT // FEED",
          accent: PALETTE.primary,
          width: 1.5,
          meter: 0.55,
          rows: [
            ["MODEL", "—"],
            ["BRANCH", "feat/hud-mode"],
            ["CACHE", "—"],
            ["TOK/MIN", "—"],
          ],
          spark: sparkScratch,
        });
        panelContext.object.position.set(-1.72, 1.52, 0.44);
        panelContext.object.rotation.set(0.05, 0.26, 0);
        heroCtx.scene.add(panelContext.object);

        panelTools = heroCtx.panels.make({
          title: "RECENT TOOLS",
          accent: "#e5b07a",
          width: 1.58,
          rows: [
            ["READ", "—"],
            ["EDIT", "—"],
            ["BASH", "—"],
            ["GREP", "—"],
          ],
          spark: sparkScratch,
        });
        panelTools.object.position.set(1.74, 1.54, 0.4);
        panelTools.object.rotation.set(0.05, -0.26, 0);
        heroCtx.scene.add(panelTools.object);

        panelSwarm = heroCtx.panels.make({
          title: "SWARM // LINKS",
          accent: "#d89a66",
          width: 1.46,
          rows: [
            ["LEAD", "—"],
            ["VASSAL", "—"],
            ["VASSAL", "—"],
            ["VASSAL", "—"],
          ],
        });
        panelSwarm.object.position.set(-1.68, -1.32, 0.48);
        panelSwarm.object.rotation.set(-0.05, 0.22, 0);
        panelSwarm.object.visible = currentQuality >= 2;
        heroCtx.scene.add(panelSwarm.object);

        panelMetrics = heroCtx.panels.make({
          title: "LOOM // METRICS",
          accent: PALETTE.accent,
          width: 1.5,
          meter: 0.5,
          rows: [
            ["ACTIVE", "—"],
            ["FLOW", "—"],
            ["P50 TURN", "—"],
            ["TOOL/MIN", "—"],
            ["COST", "—"],
          ],
        });
        panelMetrics.object.position.set(1.7, -1.34, 0.48);
        panelMetrics.object.rotation.set(-0.05, -0.22, 0);
        panelMetrics.object.visible = currentQuality >= 2;
        heroCtx.scene.add(panelMetrics.object);

        const tetherPts = [
          -0.98, 1.38, 0.2, 0, 1.38, 0,
          0.98, 1.4, 0.18, 0, 1.4, 0,
          -0.96, -1.2, 0.22, 0, -1.2, 0,
          0.96, -1.22, 0.22, 0, -1.22, 0,
        ];
        tetherGeo = new THREE.BufferGeometry();
        tetherGeo.setAttribute("position", new THREE.Float32BufferAttribute(tetherPts, 3));
        tetherMat = new THREE.LineBasicMaterial({
          color: new THREE.Color(PALETTE.primary),
          transparent: true,
          opacity: 0.24,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        tetherObj = new THREE.LineSegments(tetherGeo, tetherMat);
        heroCtx.scene.add(tetherObj);
      }
    },

    update(t: number, dt: number, signals: HudSignals) {
      if (!ctx || !camera || !curvesMat || !dustMat || !waistMat || !inputGlowTex) return;

      const working = signals.counts.working;
      const blocked = signals.counts.blocked;
      const totalBps = signals.totals.bytesPerSec;
      const activeSession =
        signals.sessions.find((s) => s.isActive) ??
        signals.sessions.find((s) => s.state === "working") ??
        signals.sessions[0] ??
        null;
      const activeBps = activeSession?.bytesPerSec ?? totalBps;

      const workingFactor = Math.min(1, working / 6);
      const bpsFactor = Math.min(1, Math.log10(Math.max(10, activeBps + totalBps * 0.2)) / 5.0);
      const targetEnergy = Math.min(1.35, 0.24 + workingFactor * 0.62 + bpsFactor * 0.46);
      const lerpK = Math.min(1, dt * 4.5);
      smoothEnergy += (targetEnergy - smoothEnergy) * lerpK;

      const targetBlocked = blocked > 0 ? Math.min(0.6, blocked * 0.2) : 0;
      smoothBlocked += (targetBlocked - smoothBlocked) * Math.min(1, dt * 4.0);

      const hist = activeSession?.history;
      const histLen = hist ? hist.length : 0;
      for (let i = 0; i < LOOM_INPUT_LABELS.length; i++) {
        const histSample =
          hist && histLen > 0
            ? hist[Math.floor((i / LOOM_INPUT_LABELS.length) * (histLen - 1))]
            : 0.35;
        const pulse = 0.5 + 0.5 * Math.sin(t * (2.1 + smoothEnergy * 2.0) - i * 0.42);
        const coreBoost = i === 0 || i === 1 || i === 3 ? 0.18 : 0;
        const level = Math.min(
          1.0,
          0.25 + histSample * 0.44 + pulse * (0.2 + smoothEnergy * 0.18) + coreBoost,
        );
        const byte = Math.round(level * 255);
        const off = i * 4;
        inputGlowBytes[off] = byte;
        inputGlowBytes[off + 1] = byte;
        inputGlowBytes[off + 2] = byte;
        inputGlowBytes[off + 3] = 255;

        const sp = inputSprites[i];
        if (sp) {
          sp.material.opacity = 0.38 + level * 0.6;
        }
      }
      inputGlowTex.needsUpdate = true;

      // Faster, punchier turn-start sweep left -> right.
      if (sweepProgress >= -0.05) {
        sweepProgress += dt / SWEEP_DURATION_SEC;
        const centerDist = Math.abs(sweepProgress - 0.5);
        sweepFlash = Math.exp(-centerDist * centerDist * 48.0);
        if (sweepProgress > 1.28) {
          sweepProgress = -1;
          sweepFlash = 0;
        }
      } else {
        sweepFlash *= Math.max(0, 1 - dt * 6.5);
      }

      // Faster traveling light packets (Round 2 pace).
      curvesMat.uniforms.uTime.value = t;
      curvesMat.uniforms.uEnergy.value = smoothEnergy;
      curvesMat.uniforms.uPacketSpeed.value = 0.42 + smoothEnergy * 0.68;
      curvesMat.uniforms.uPacketDensity.value = 0.62 + Math.min(1.2, bpsFactor * 1.1);
      curvesMat.uniforms.uSweepProgress.value = sweepProgress;
      curvesMat.uniforms.uBlockedTint.value = smoothBlocked;

      dustMat.uniforms.uTime.value = t;
      dustMat.uniforms.uDpr.value = ctx.dpr;
      dustMat.uniforms.uEnergy.value = smoothEnergy;

      waistMat.uniforms.uTime.value = t;
      waistMat.uniforms.uEnergy.value = smoothEnergy;
      waistMat.uniforms.uSweepFlash.value = sweepFlash;

      // Subtle floating hover on the 4 in-world 3D glass panels.
      if (panelContext) panelContext.object.position.y = 1.52 + Math.sin(t * 1.1) * 0.026;
      if (panelTools) panelTools.object.position.y = 1.54 + Math.cos(t * 0.95) * 0.026;
      if (panelSwarm) panelSwarm.object.position.y = -1.32 + Math.cos(t * 1.05) * 0.024;
      if (panelMetrics) panelMetrics.object.position.y = -1.34 + Math.sin(t * 0.9) * 0.024;

      if (lastSignalUpdateTime < 0 || t - lastSignalUpdateTime >= 0.25) {
        lastSignalUpdateTime = t;
        syncOutputLabels(signals);
        updatePanels(signals);
        lastWorking = working;
        lastBlocked = blocked;
        lastBps = activeBps;
        lastActiveLabel = activeSession?.lastAction || activeSession?.title || "STANDBY";

        anchors[0].sub =
          sweepProgress >= -0.05
            ? `SWEEP · ${Math.round(lastBps / 1024)} KB/S`
            : `6 LAYERS · ${lastCurveCount} LINKS`;
        anchors[1].sub = `${LOOM_INPUT_LABELS.length} SOURCES · ${lastWorking} ACTIVE`;
        anchors[2].sub = lastBlocked > 0 ? `BLOCKED · ${lastBlocked}` : lastActiveLabel.toUpperCase();
        anchors[2].tone = lastBlocked > 0 ? "warn" : "primary";
      }

      // Close-up dynamic camera dolly with lively parallax (Round 2 pace).
      camera.position.x = Math.sin(t * 0.28) * 0.62;
      camera.position.y = 0.04 + Math.cos(t * 0.22) * 0.22;
      camera.position.z = DEFAULT_CAMERA_Z + Math.sin(t * 0.17) * 0.36;
      camera.lookAt(Math.sin(t * 0.14) * 0.08, LOOM_WAIST_Y * 0.4, 0);
      if (waistObj) {
        waistObj.quaternion.copy(camera.quaternion);
      }
    },

    onEvent(event: HudEvent) {
      if (event.kind === "turn-start") {
        sweepProgress = -0.04;
      } else if (event.kind === "turn-complete") {
        sweepFlash = Math.max(sweepFlash, 0.8);
      }
    },

    anchors(): HeroAnchor[] {
      return anchors;
    },

    setQuality(quality: QualityTier) {
      if (quality === currentQuality) return;
      rebuildQualityGeometry(quality);
    },

    dispose() {
      if (ctx) {
        for (const sp of inputSprites) {
          ctx.scene.remove(sp);
          ctx.text.dispose(sp);
        }
        inputSprites.length = 0;

        for (const sp of layerSprites) {
          ctx.scene.remove(sp);
          ctx.text.dispose(sp);
        }
        layerSprites.length = 0;

        for (let i = 0; i < outputSprites.length; i++) {
          const sp = outputSprites[i];
          if (sp) {
            ctx.scene.remove(sp);
            ctx.text.dispose(sp);
            outputSprites[i] = null;
          }
        }

        if (panelContext) {
          ctx.scene.remove(panelContext.object);
          panelContext.dispose();
        }
        if (panelTools) {
          ctx.scene.remove(panelTools.object);
          panelTools.dispose();
        }
        if (panelSwarm) {
          ctx.scene.remove(panelSwarm.object);
          panelSwarm.dispose();
        }
        if (panelMetrics) {
          ctx.scene.remove(panelMetrics.object);
          panelMetrics.dispose();
        }
      }

      inputGlowTex?.dispose();
      curvesGeo?.dispose();
      curvesMat?.dispose();
      spineLinesGeo?.dispose();
      spineLinesMat?.dispose();
      spineNodesGeo?.dispose();
      spineNodesMat?.dispose();
      tetherGeo?.dispose();
      tetherMat?.dispose();
      gridGeo?.dispose();
      gridMat?.dispose();
      dustGeo?.dispose();
      dustMat?.dispose();
      waistGeo?.dispose();
      waistMat?.dispose();

      panelContext = null;
      panelTools = null;
      panelMetrics = null;
      panelSwarm = null;
      inputGlowTex = null;
      curvesObj = null;
      spineLinesObj = null;
      spineNodesObj = null;
      tetherObj = null;
      gridObj = null;
      dustObj = null;
      waistObj = null;
      ctx = null;
      camera = null;
    },
  };
};
