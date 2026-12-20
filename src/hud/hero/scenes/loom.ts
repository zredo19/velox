/**
 * CONTEXT LOOM hero scene (S2, S5).
 * Reference: hud-refs/loom.jpg.
 * Dense low-alpha additive copper-to-ivory cubic curves thread through 6 converging layers into a
 * bright golden-white waist on near-black, flanked by real Claude Code context source labels on
 * the left and session lastAction labels on the right, with a vertical architectural spine,
 * far dust points, faint depth grid, and slow parallax camera dolly.
 */
import * as THREE from "three";
import type { HudEvent, HudSignals } from "../../data/types";
import type {
  HeroAnchor,
  HeroContext,
  HeroPalette,
  HeroScene,
  HeroSceneFactory,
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

const SWEEP_DURATION_SEC = 1.15;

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
  const outputSprites: (THREE.Sprite | null)[] = new Array(LOOM_OUTPUT_SLOTS).fill(null);
  const outputTexts: string[] = new Array(LOOM_OUTPUT_SLOTS).fill("");

  let currentQuality: QualityTier = 3;
  let smoothEnergy = 0.35;
  let smoothBlocked = 0;
  let sweepProgress = -1;
  let sweepFlash = 0;
  let lastWorking = 0;
  let lastBlocked = 0;
  let lastBps = 0;
  let lastActiveLabel = "STANDBY";
  let lastCurveCount = QUALITY_CURVE_COUNT[3];
  let lastSignalUpdateTime = -1;

  // Placed clear of the left/right text columns and mirroring loom.jpg's bottom focal card.
  const anchors: HeroAnchor[] = [
    {
      id: "loom-waist",
      position: new THREE.Vector3(0, LOOM_WAIST_Y - 1.65, 0.1),
      label: "CONTEXT / LOADED",
      sub: "6 LAYERS · 6000 LINKS",
      tone: "accent",
    },
    {
      id: "loom-inputs",
      position: new THREE.Vector3(LOOM_LEFT_X - 0.3, LOOM_LEFT_TOP + 0.56, 0),
      label: "INPUTS",
      sub: `${LOOM_INPUT_LABELS.length} SOURCES`,
      tone: "primary",
    },
    {
      id: "loom-outputs",
      position: new THREE.Vector3(LOOM_RIGHT_X + 0.55, LOOM_RIGHT_TOP + 0.5, 0),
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
    if (dustObj && dustGeo) {
      dustGeo.dispose();
      dustGeo = buildDustGeometry(quality);
      dustObj.geometry = dustGeo;
    }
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
                ? "#ebd8c4"
                : "#8c7a6b";
        } else {
          desired = `${s.title} · ${s.state === "working" && s.bytesPerSec > 0 ? Math.round(s.bytesPerSec / 1024) + "K" : s.state}`;
          color = s.state === "blocked" ? "#ff8468" : s.state === "working" ? "#9b836f" : "#6b5a4d";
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
        const trimmed = desired.length > 22 ? desired.slice(0, 21) + "…" : desired;
        const sp = ctx.text.make(trimmed, {
          size: 0.132,
          color,
          hud: true,
          weight: 500,
        });
        sp.center.set(0, 0.5);
        sp.position.set(LOOM_RIGHT_X + 0.16, getRightRowY(i), 0);
        sp.material.opacity = i < activeCount ? 0.86 : 0.44;
        ctx.scene.add(sp);
        outputSprites[i] = sp;
      }
    }
  };

  return {
    id: "loom",
    title: "CONTEXT LOOM",
    palette: PALETTE,

    init(heroCtx: HeroContext) {
      ctx = heroCtx;
      camera = heroCtx.camera;
      currentQuality = heroCtx.quality;
      lastCurveCount = QUALITY_CURVE_COUNT[currentQuality];

      camera.fov = 44;
      camera.position.set(0, 0.08, 7.8);
      camera.lookAt(0, LOOM_WAIST_Y * 0.45, 0);
      camera.updateProjectionMatrix();

      const colPrimary = new THREE.Color(PALETTE.primary);
      const colSecondary = new THREE.Color(PALETTE.secondary);
      const colAccent = new THREE.Color(PALETTE.accent);

      // 18x1 RGBA DataTexture carrying per-input activity without a shader loop.
      inputGlowBytes.fill(120);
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
        opacity: 0.08,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      gridObj = new THREE.LineSegments(gridGeo, gridMat);
      heroCtx.scene.add(gridObj);

      // 2. Crisp 1-2 px multi-plane dust points.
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

      // 3. Architectural center vertical spine + left feed chevrons + terminal pin dots.
      const spine = buildSpineGeometry();
      spineLinesGeo = spine.lines;
      spineLinesMat = new THREE.LineBasicMaterial({
        color: new THREE.Color("#8a6d56"),
        transparent: true,
        opacity: 0.22,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      spineLinesObj = new THREE.LineSegments(spineLinesGeo, spineLinesMat);
      heroCtx.scene.add(spineLinesObj);

      spineNodesGeo = spine.nodes;
      spineNodesMat = new THREE.PointsMaterial({
        color: colAccent,
        size: 0.042,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      spineNodesObj = new THREE.Points(spineNodesGeo, spineNodesMat);
      heroCtx.scene.add(spineNodesObj);

      // 4. Dense converging low-alpha curves (single additive draw call).
      curvesGeo = buildLoomCurvesGeometry(currentQuality);
      curvesMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uEnergy: { value: smoothEnergy },
          uPacketSpeed: { value: 0.26 },
          uPacketDensity: { value: 0.6 },
          uSweepProgress: { value: -1 },
          uBlockedTint: { value: 0 },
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

      // 5. Compact glowing golden-white waist dot (sized tight so background stays velvet black).
      waistGeo = new THREE.PlaneGeometry(0.64, 0.64);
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
          size: 0.132,
          color: PALETTE.ink,
          hud: false,
          weight: i < 4 ? 600 : 400,
        });
        sp.center.set(1, 0.5);
        sp.position.set(LOOM_LEFT_X - 0.25, getLeftRowY(i), 0);
        sp.material.opacity = 0.65;
        heroCtx.scene.add(sp);
        inputSprites.push(sp);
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
      const targetEnergy = Math.min(1.3, 0.2 + workingFactor * 0.58 + bpsFactor * 0.44);
      const lerpK = Math.min(1, dt * 3.5);
      smoothEnergy += (targetEnergy - smoothEnergy) * lerpK;

      const targetBlocked = blocked > 0 ? Math.min(0.6, blocked * 0.2) : 0;
      smoothBlocked += (targetBlocked - smoothBlocked) * Math.min(1, dt * 3.0);

      // Pack per-input glow levels into the 18x1 RGBA DataTexture.
      const hist = activeSession?.history;
      const histLen = hist ? hist.length : 0;
      for (let i = 0; i < LOOM_INPUT_LABELS.length; i++) {
        const histSample =
          hist && histLen > 0
            ? hist[Math.floor((i / LOOM_INPUT_LABELS.length) * (histLen - 1))]
            : 0.3;
        const pulse = 0.5 + 0.5 * Math.sin(t * (1.2 + smoothEnergy * 1.4) - i * 0.42);
        const coreBoost = i === 0 || i === 1 || i === 3 ? 0.16 : 0;
        const level = Math.min(
          1.0,
          0.22 + histSample * 0.44 + pulse * (0.18 + smoothEnergy * 0.18) + coreBoost,
        );
        const byte = Math.round(level * 255);
        const off = i * 4;
        inputGlowBytes[off] = byte;
        inputGlowBytes[off + 1] = byte;
        inputGlowBytes[off + 2] = byte;
        inputGlowBytes[off + 3] = 255;

        const sp = inputSprites[i];
        if (sp) {
          sp.material.opacity = 0.32 + level * 0.62;
        }
      }
      inputGlowTex.needsUpdate = true;

      // Advance left -> right turn-start sweep.
      if (sweepProgress >= -0.05) {
        sweepProgress += dt / SWEEP_DURATION_SEC;
        const centerDist = Math.abs(sweepProgress - 0.5);
        sweepFlash = Math.exp(-centerDist * centerDist * 48.0);
        if (sweepProgress > 1.28) {
          sweepProgress = -1;
          sweepFlash = 0;
        }
      } else {
        sweepFlash *= Math.max(0, 1 - dt * 5.0);
      }

      curvesMat.uniforms.uTime.value = t;
      curvesMat.uniforms.uEnergy.value = smoothEnergy;
      curvesMat.uniforms.uPacketSpeed.value = 0.22 + smoothEnergy * 0.42;
      curvesMat.uniforms.uPacketDensity.value = 0.45 + Math.min(1.1, bpsFactor);
      curvesMat.uniforms.uSweepProgress.value = sweepProgress;
      curvesMat.uniforms.uBlockedTint.value = smoothBlocked;

      dustMat.uniforms.uTime.value = t;
      dustMat.uniforms.uDpr.value = ctx.dpr;
      dustMat.uniforms.uEnergy.value = smoothEnergy;

      waistMat.uniforms.uTime.value = t;
      waistMat.uniforms.uEnergy.value = smoothEnergy;
      waistMat.uniforms.uSweepFlash.value = sweepFlash;

      if (lastSignalUpdateTime < 0 || t - lastSignalUpdateTime >= 0.25) {
        lastSignalUpdateTime = t;
        syncOutputLabels(signals);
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

      // Slow cinematic camera dolly with 3D parallax.
      camera.position.x = Math.sin(t * 0.14) * 0.56;
      camera.position.y = 0.06 + Math.cos(t * 0.11) * 0.2;
      camera.position.z = 7.8 + Math.sin(t * 0.085) * 0.34;
      camera.lookAt(Math.sin(t * 0.07) * 0.08, LOOM_WAIST_Y * 0.42, 0);
      if (waistObj) {
        waistObj.quaternion.copy(camera.quaternion);
      }
    },

    onEvent(event: HudEvent) {
      if (event.kind === "turn-start") {
        sweepProgress = -0.04;
      } else if (event.kind === "turn-complete") {
        sweepFlash = Math.max(sweepFlash, 0.72);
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

        for (let i = 0; i < outputSprites.length; i++) {
          const sp = outputSprites[i];
          if (sp) {
            ctx.scene.remove(sp);
            ctx.text.dispose(sp);
            outputSprites[i] = null;
          }
        }
      }

      inputGlowTex?.dispose();
      curvesGeo?.dispose();
      curvesMat?.dispose();
      spineLinesGeo?.dispose();
      spineLinesMat?.dispose();
      spineNodesGeo?.dispose();
      spineNodesMat?.dispose();
      gridGeo?.dispose();
      gridMat?.dispose();
      dustGeo?.dispose();
      dustMat?.dispose();
      waistGeo?.dispose();
      waistMat?.dispose();

      inputGlowTex = null;
      curvesObj = null;
      spineLinesObj = null;
      spineNodesObj = null;
      gridObj = null;
      dustObj = null;
      waistObj = null;
      ctx = null;
      camera = null;
    },
  };
};
