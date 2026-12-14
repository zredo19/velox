/**
 * Reactive "Aurora" animated theme (dark & light variants).
 *
 * Four layers matching Velox's canvas slot & `sceneIntensity` model:
 *  0. `starfield` (fps: 0)  — static pixel-snapped stars / daylight flecks painted once per resize.
 *  1. `auroraVeil` (fps: 15) — low-res offscreen-buffered aurora curtains + warm blocked wash.
 *  2. `resonanceCore` (fps: 24) — top-right focal harmonic prism (3rd canvas -> dims with sceneIntensity).
 *  3. `motes` (fps: 20) — drifting terminal-area energy motes whose density, speed & tint follow signals.
 *
 * Performance: zero 60 fps layers, no Canvas blur filters, `isDirty` skips repaints in slow mode
 * once state settles, and `paused` stops the loop completely.
 */
import { context2d, createCanvas, type AnyCanvas, type Ctx2D } from "../shared/canvas";
import { mulberry32, smoothstep } from "../shared/dither";
import type { ColorMode, Rect, Scene, SceneAmbientSignals, SceneLayer } from "../types";
import {
  createAuroraState,
  DARK_ATTENTION_RGB,
  evalAuroraVisuals,
  lerpRgb,
  LIGHT_ATTENTION_RGB,
  rgbToCss,
  setAuroraTargets,
  stepAuroraState,
} from "./auroraMath";

const NARROW = 640;
const EMBLEM_X = 0.78;
const EMBLEM_Y = 0.29;
const MOTE_COUNT = 48;
const CURTAIN_SEGMENTS = 28;

const CURTAINS = [
  {
    baseY: 0.23,
    amp1: 0.055,
    amp2: 0.028,
    freq1: 1.85,
    freq2: 3.4,
    speed1: 0.9,
    speed2: 1.35,
    offset1: 0.4,
    offset2: 1.7,
    spreadUp: 0.18,
    spreadDown: 0.24,
    alphaDark: 0.22,
    alphaLight: 0.145,
  },
  {
    baseY: 0.33,
    amp1: 0.062,
    amp2: 0.025,
    freq1: 1.55,
    freq2: 2.9,
    speed1: -0.72,
    speed2: 1.15,
    offset1: 2.3,
    offset2: 0.6,
    spreadUp: 0.16,
    spreadDown: 0.23,
    alphaDark: 0.19,
    alphaLight: 0.13,
  },
  {
    baseY: 0.17,
    amp1: 0.048,
    amp2: 0.022,
    freq1: 2.2,
    freq2: 3.8,
    speed1: 0.62,
    speed2: -0.95,
    offset1: 4.1,
    offset2: 2.9,
    spreadUp: 0.14,
    spreadDown: 0.21,
    alphaDark: 0.17,
    alphaLight: 0.115,
  },
] as const;

interface StaticStar {
  x: number;
  y: number;
  size: number;
  alpha: number;
  colorIdx: number;
  glint: boolean;
  twinkle: boolean;
  phase: number;
  speed: number;
}

interface ConstellationLink {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  alpha: number;
}

interface MoteSeed {
  x0: number;
  y0: number;
  size: number;
  speedY: number;
  driftX: number;
  phase: number;
  colorIdx: 0 | 1 | 2;
  threshold: number;
  warmEligible: boolean;
}

function tryCreateOffscreen(width: number, height: number): AnyCanvas | null {
  if (typeof OffscreenCanvas === "undefined" && typeof document === "undefined") return null;
  return createCanvas(width, height);
}

export function createAuroraScene(mode: ColorMode = "dark"): Scene {
  const light = mode === "light";
  const attentionRgb = light ? LIGHT_ATTENTION_RGB : DARK_ATTENTION_RGB;
  const state = createAuroraState(mode);

  const rand = mulberry32(light ? 317 : 313);
  const starPalette: readonly string[] = light
    ? ["#FFFFFF", "#F0F7FF", "#FFF9EE"]
    : ["#EEF4FF", "#CFE5FF", "#FFF2DA", "#C7F4EC"];
  const starSeeds = Array.from({ length: light ? 240 : 980 }, () => {
    const tierRoll = rand();
    const beacon = !light && tierRoll < 0.06;
    const big = beacon || tierRoll < 0.22;
    const tintRoll = rand();
    const colorIdx = light
      ? (tintRoll < 0.7 ? 0 : tintRoll < 0.88 ? 1 : 2)
      : (tintRoll < 0.5 ? 0 : tintRoll < 0.72 ? 1 : tintRoll < 0.88 ? 2 : 3);
    return {
      x: rand(),
      y: tierRoll < 0.74 ? Math.pow(rand(), 1.26) : rand(),
      big,
      beacon,
      alpha: light
        ? 0.14 + rand() * 0.18
        : beacon
          ? 0.5 + rand() * 0.34
          : big
            ? 0.28 + rand() * 0.34
            : 0.16 + rand() * 0.26,
      colorIdx,
      twinkle: !light && (beacon ? rand() < 0.6 : rand() < 0.18),
      phase: rand() * Math.PI * 2,
      speed: 0.6 + rand() * 1.4,
    };
  });

  const moteSeeds: MoteSeed[] = Array.from({ length: MOTE_COUNT }, (_, i) => ({
    x0: rand(),
    y0: rand(),
    size: rand() < 0.25 ? 2.5 : 1.75,
    speedY: 0.028 + rand() * 0.048,
    driftX: 0.012 + rand() * 0.022,
    phase: rand() * Math.PI * 2,
    colorIdx: (i % 3) as 0 | 1 | 2,
    // Ordered thresholds so motes fade in smoothly from calm idle (~12) up to peak working (48).
    threshold: i / MOTE_COUNT,
    warmEligible: i % 3 === 0,
  }));

  const topY = new Float32Array(CURTAIN_SEGMENTS + 1);
  const botY = new Float32Array(CURTAIN_SEGMENTS + 1);

  let width = 0;
  let height = 0;
  let left = 0;
  let dpr = 1;
  let radius = 96;

  let cachedCentre = { x: 0, y: 0 };
  let cachedFullBox: Rect = { x: 0, y: 0, width: 0, height: 0 };
  let cachedCoreBox: Rect = { x: 0, y: 0, width: 0, height: 0 };
  let cachedTerminalBox: Rect = { x: 0, y: 0, width: 0, height: 0 };

  let stars: StaticStar[] = [];
  let twinklers: StaticStar[] = [];
  let constellations: ConstellationLink[] = [];
  let starsKey = "";
  let auroraBuf: AnyCanvas | null = null;
  let auroraBufW = 0;
  let auroraBufH = 0;

  let lastSimTime = Number.NaN;
  let revision = 1;
  let veilDrawnRev = -1;
  let coreDrawnRev = -1;
  let motesDrawnRev = -1;

  const snap = (value: number, origin: number) =>
    origin + Math.round((value - origin) * dpr) / dpr;

  /** Advances the reactive simulation at most once per unique timestamp across all layers. */
  const syncSim = (timeSec: number, live: boolean) => {
    if (timeSec === lastSimTime) return;
    const dt = Number.isNaN(lastSimTime) ? 0 : Math.max(0, timeSec - lastSimTime);
    lastSimTime = timeSec;
    if (dt > 0 && stepAuroraState(state, dt, live)) {
      revision += 1;
    }
  };

  const buildStars = () => {
    const density = light ? 0.42 : 1.75;
    const count = Math.min(
      starSeeds.length,
      Math.round(((width * height) / 10000) * density),
    );
    stars = starSeeds.slice(0, count).map((s) => ({
      x: Math.round(s.x * width * dpr) / dpr,
      y: Math.round(s.y * height * dpr) / dpr,
      size: s.big ? 2 : 1,
      alpha: s.alpha,
      colorIdx: s.colorIdx,
      glint: s.beacon,
      twinkle: s.twinkle,
      phase: s.phase,
      speed: s.speed,
    }));
    twinklers = stars.filter((s) => s.twinkle && s.x >= left);

    constellations = [];
    if (!light && width >= NARROW) {
      const anchors = stars.filter((s) => (s.glint || s.size >= 2) && s.y < height * 0.62);
      const used = new Set<number>();
      for (let i = 0; i < anchors.length && constellations.length < 8; i++) {
        const a = anchors[i];
        let bestIdx = -1;
        let bestDist = 170;
        for (let j = i + 1; j < anchors.length; j++) {
          if (used.has(j)) continue;
          const b = anchors[j];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d >= 56 && d < bestDist) {
            bestDist = d;
            bestIdx = j;
          }
        }
        if (bestIdx >= 0) {
          used.add(bestIdx);
          const b = anchors[bestIdx];
          constellations.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, alpha: 0.045 });
        }
      }
    }
  };

  const paintAuroraTo = (ctx: Ctx2D, w: number, h: number) => {
    const visuals = evalAuroraVisuals(state);
    const flow = state.flowPhase;
    const energyLift = state.energy * 0.06;
    const breathAmp = 1 + visuals.musicBreath * 0.22 + state.energy * 0.16;

    ctx.save();
    ctx.globalCompositeOperation = light ? "source-over" : "lighter";

    for (let i = 0; i < CURTAINS.length; i++) {
      const cfg = CURTAINS[i];
      const color = state.currentPalette[i];
      const baseAlpha = (light ? cfg.alphaLight : cfg.alphaDark) * visuals.curtainAlphaScale;
      const peakAlpha = Math.min(light ? 0.2 : 0.3, baseAlpha);

      let minY = h;
      let maxY = 0;

      for (let s = 0; s <= CURTAIN_SEGMENTS; s++) {
        const u = s / CURTAIN_SEGMENTS;
        // Gently rise toward the right side so the upper-right focal zone feels buoyant.
        const tilt = (0.5 - u) * 0.06;
        const w1 = Math.sin(u * Math.PI * cfg.freq1 + flow * cfg.speed1 + cfg.offset1);
        const w2 = Math.sin(u * Math.PI * cfg.freq2 - flow * cfg.speed2 + cfg.offset2);
        const crest = (cfg.baseY + tilt - energyLift + (w1 * cfg.amp1 + w2 * cfg.amp2) * breathAmp) * h;
        const spreadScale = 1 + state.energy * 0.18 + visuals.musicBreath * 0.12;
        const y0 = crest - cfg.spreadUp * h * spreadScale;
        const y1 = crest + cfg.spreadDown * h * spreadScale * (0.92 + 0.14 * w2);
        topY[s] = y0;
        botY[s] = y1;
        if (y0 < minY) minY = y0;
        if (y1 > maxY) maxY = y1;
      }

      const grad = ctx.createLinearGradient(0, minY, 0, Math.max(minY + 1, maxY));
      grad.addColorStop(0, rgbToCss(color, 0));
      grad.addColorStop(0.32, rgbToCss(color, peakAlpha * 0.68));
      grad.addColorStop(0.55, rgbToCss(color, peakAlpha));
      grad.addColorStop(0.82, rgbToCss(color, peakAlpha * 0.3));
      grad.addColorStop(1, rgbToCss(color, 0));

      ctx.beginPath();
      for (let s = 0; s <= CURTAIN_SEGMENTS; s++) {
        const x = (s / CURTAIN_SEGMENTS) * w;
        if (s === 0) ctx.moveTo(x, topY[s]);
        else ctx.lineTo(x, topY[s]);
      }
      for (let s = CURTAIN_SEGMENTS; s >= 0; s--) {
        const x = (s / CURTAIN_SEGMENTS) * w;
        ctx.lineTo(x, botY[s]);
      }
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Soft luminous aurora pool riding the ridge, breathing with music.
      const poolX = w * (0.24 + i * 0.27 + 0.08 * Math.sin(flow * (0.35 + i * 0.12) + i * 1.9));
      const poolY = h * (cfg.baseY + 0.05 * Math.cos(flow * 0.42 + i * 2.1));
      const poolR = Math.max(w, h) * (0.28 + visuals.musicBreath * 0.06 + state.energy * 0.04);
      const poolGrad = ctx.createRadialGradient(poolX, poolY, 0, poolX, poolY, poolR);
      poolGrad.addColorStop(0, rgbToCss(color, peakAlpha * (0.52 + visuals.musicBreath * 0.25)));
      poolGrad.addColorStop(0.6, rgbToCss(color, peakAlpha * 0.16));
      poolGrad.addColorStop(1, rgbToCss(color, 0));
      ctx.fillStyle = poolGrad;
      ctx.fillRect(0, 0, w, h);
    }

    // Gentle warm amber attention wash when one or more agents are blocked waiting for input.
    if (visuals.attentionGlow > 0.01) {
      const att = visuals.attentionGlow;
      const topAlpha = (light ? 0.115 : 0.145) * att;
      const rim = ctx.createLinearGradient(0, 0, 0, h * 0.42);
      rim.addColorStop(0, rgbToCss(attentionRgb, topAlpha));
      rim.addColorStop(0.55, rgbToCss(attentionRgb, topAlpha * 0.32));
      rim.addColorStop(1, rgbToCss(attentionRgb, 0));
      ctx.fillStyle = rim;
      ctx.fillRect(0, 0, w, h * 0.42);

      const cx = (cachedCentre.x / Math.max(1, width)) * w;
      const cy = (cachedCentre.y / Math.max(1, height)) * h;
      const rad = Math.max(w, h) * (0.36 + 0.06 * att);
      const warmPool = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      warmPool.addColorStop(0, rgbToCss(attentionRgb, (light ? 0.13 : 0.17) * att));
      warmPool.addColorStop(0.55, rgbToCss(attentionRgb, (light ? 0.045 : 0.06) * att));
      warmPool.addColorStop(1, rgbToCss(attentionRgb, 0));
      ctx.fillStyle = warmPool;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.restore();
  };

  /* Layer 0: Static celestial stars, beacon glints & subtle constellations painted once per resize. */
  const starfield: SceneLayer = {
    fps: 0,
    box: () => cachedFullBox,
    draw(ctx) {
      if (stars.length === 0) return;
      if (constellations.length > 0) {
        ctx.save();
        ctx.strokeStyle = "#CFE5FF";
        ctx.lineWidth = 0.75;
        for (const link of constellations) {
          ctx.globalAlpha = link.alpha;
          ctx.beginPath();
          ctx.moveTo(link.x1, link.y1);
          ctx.lineTo(link.x2, link.y2);
          ctx.stroke();
        }
        ctx.restore();
      }
      for (const s of stars) {
        if (s.twinkle && s.x >= left) continue;
        const px = s.size / dpr;
        ctx.fillStyle = starPalette[s.colorIdx] ?? "#EEF4FF";
        ctx.globalAlpha = s.alpha;
        ctx.fillRect(s.x, s.y, px, px);
        if (s.glint) {
          const arm = 3 / dpr;
          const thin = Math.max(1 / dpr, px * 0.5);
          const mid = (px - thin) * 0.5;
          ctx.globalAlpha = Math.min(0.42, s.alpha * 0.55);
          ctx.fillRect(s.x - arm, s.y + mid, px + arm * 2, thin);
          ctx.fillRect(s.x + mid, s.y - arm, thin, px + arm * 2);
        }
      }
      ctx.globalAlpha = 1;
    },
  };

  /* Layer 1: Low-res offscreen aurora curtains + warm blocked horizon wash. */
  const auroraVeil: SceneLayer = {
    fps: 30,
    box: () => cachedFullBox,
    isDirty(timeSec, live) {
      syncSim(timeSec, live);
      return live || veilDrawnRev !== revision;
    },
    draw(ctx, timeSec, live) {
      syncSim(timeSec, live);
      veilDrawnRev = revision;
      if (width < 1 || height < 1) return;

      if (auroraBuf) {
        const bctx = context2d(auroraBuf);
        if (bctx) {
          bctx.clearRect(0, 0, auroraBufW, auroraBufH);
          paintAuroraTo(bctx, auroraBufW, auroraBufH);
          ctx.save();
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(auroraBuf, 0, 0, width, height);
          ctx.restore();
          return;
        }
      }
      paintAuroraTo(ctx, width, height);
    },
  };

  /* Layer 2: Top-right focal reactive resonance prism (3rd canvas -> respects sceneIntensity). */
  const resonanceCore: SceneLayer = {
    fps: 36,
    box: () => cachedCoreBox,
    isDirty(timeSec, live) {
      syncSim(timeSec, live);
      return live || coreDrawnRev !== revision;
    },
    draw(ctx, timeSec, live) {
      syncSim(timeSec, live);
      coreDrawnRev = revision;
      if (width < 1 || height < 1) return;

      const visuals = evalAuroraVisuals(state);
      const { x: cx, y: cy } = cachedCentre;
      const r = radius * visuals.coreScale;
      const [c0, c1, c2] = state.currentPalette;
      const flow = state.flowPhase;
      const alphaMul = light ? 0.76 : 0.92;

      ctx.save();

      // 1. Soft breathing inner radial aura.
      const auraR = r * 1.48;
      const aura = ctx.createRadialGradient(cx, cy, r * 0.06, cx, cy, auraR);
      const coreColor =
        visuals.attentionGlow > 0.05
          ? lerpRgb(c0, attentionRgb, visuals.attentionGlow * 0.48)
          : c0;
      aura.addColorStop(0, rgbToCss(coreColor, (0.24 + visuals.musicBreath * 0.1) * alphaMul));
      aura.addColorStop(0.42, rgbToCss(c1, (0.12 + state.energy * 0.06) * alphaMul));
      aura.addColorStop(0.78, rgbToCss(c2, 0.04 * alphaMul));
      aura.addColorStop(1, rgbToCss(c2, 0));
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
      ctx.fill();

      // 2. Dotted orbital compass ring (pixel-crisp Velox aesthetic).
      const dots = 36;
      const dotRingR = r * 0.84;
      const sweepAngle = flow * 0.85;
      for (let i = 0; i < dots; i++) {
        const ang = (i / dots) * Math.PI * 2 + flow * 0.14;
        const alignment = 0.5 + 0.5 * Math.cos(ang - sweepAngle);
        const dotAlpha =
          (0.16 + 0.34 * alignment * alignment + state.energy * 0.14 + visuals.musicBreath * 0.12) *
          alphaMul;
        const baseDotColor = i % 3 === 0 ? c0 : i % 3 === 1 ? c1 : c2;
        const dotColor =
          visuals.attentionGlow > 0.05 && i % 4 === 0
            ? lerpRgb(baseDotColor, attentionRgb, visuals.attentionGlow * 0.65)
            : baseDotColor;
        const size = alignment > 0.78 ? 2.6 : 1.9;
        ctx.fillStyle = rgbToCss(dotColor, Math.min(0.75, dotAlpha));
        ctx.fillRect(
          cx + Math.cos(ang) * dotRingR - size / 2,
          cy + Math.sin(ang) * dotRingR - size / 2,
          size,
          size,
        );
      }

      // 3. Harmonic wave ring that subtly ripples with music breathing & working energy.
      const wavePts = 48;
      const baseWaveR = r * 0.58;
      const waveAmp = r * (0.018 + visuals.musicBreath * 0.048 + state.energy * 0.022);
      ctx.beginPath();
      for (let i = 0; i <= wavePts; i++) {
        const a = (i / wavePts) * Math.PI * 2;
        const harmonic =
          Math.sin(a * 3 + flow * 1.1) * 0.6 +
          Math.cos(a * 5 - flow * 0.75) * 0.4;
        const rr = baseWaveR + harmonic * waveAmp;
        const px = cx + Math.cos(a) * rr;
        const py = cy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = rgbToCss(c1, (0.34 + visuals.musicBreath * 0.22 + state.energy * 0.14) * alphaMul);
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // 4. Twin rotating energy arcs whose span expands smoothly with `working` agents.
      const arcSpan = Math.PI * (0.36 + state.energy * 0.44 + visuals.musicBreath * 0.08);
      const outerR = r * 1.02;
      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";

      ctx.beginPath();
      ctx.arc(cx, cy, outerR, flow * 0.48, flow * 0.48 + arcSpan);
      ctx.strokeStyle = rgbToCss(c0, (0.32 + state.energy * 0.34) * alphaMul);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, outerR * 0.94, Math.PI - flow * 0.36, Math.PI - flow * 0.36 + arcSpan * 0.85);
      ctx.strokeStyle = rgbToCss(c2, (0.28 + state.energy * 0.28) * alphaMul);
      ctx.stroke();

      // 5. Minimalist 4-point celestial aurora prism at the core.
      const starOuter = r * (0.24 + visuals.musicBreath * 0.04 + state.energy * 0.03);
      const starInner = starOuter * 0.32;
      const rot = flow * 0.22;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = rot + (i * Math.PI) / 4;
        const rad = i % 2 === 0 ? starOuter : starInner;
        const px = cx + Math.cos(a) * rad;
        const py = cy + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = rgbToCss(coreColor, (0.36 + visuals.musicBreath * 0.22 + state.energy * 0.14) * alphaMul);
      ctx.fill();
      ctx.strokeStyle = rgbToCss(light ? c1 : { r: 244, g: 248, b: 255 }, 0.38 * alphaMul);
      ctx.lineWidth = 1;
      ctx.stroke();

      // 6. Gentle expanding warm amber attention ripples when any agent is blocked.
      if (state.attention > 0.01) {
        for (let k = 0; k < 2; k++) {
          const p = (state.attentionPhase + k * 0.5) % 1;
          const rippleR = r * (0.42 + p * 1.12);
          const env = Math.sin(p * Math.PI);
          const alpha = env * env * state.attention * (light ? 0.42 : 0.5) * alphaMul;
          if (alpha <= 0.004) continue;
          ctx.beginPath();
          ctx.arc(cx, cy, rippleR, 0, Math.PI * 2);
          ctx.strokeStyle = rgbToCss(attentionRgb, alpha);
          ctx.lineWidth = 1.6 - p * 0.6;
          ctx.stroke();
        }
      }

      ctx.restore();
    },
  };

  /* Layer 3: Drifting energy motes, twinkling stars & rare shooting stars over the terminal area. */
  const motes: SceneLayer = {
    fps: 36,
    box: () => cachedTerminalBox,
    isDirty(timeSec, live) {
      syncSim(timeSec, live);
      return live || motesDrawnRev !== revision;
    },
    draw(ctx, timeSec, live) {
      syncSim(timeSec, live);
      motesDrawnRev = revision;
      const areaWidth = width - left;
      if (areaWidth < 1 || height < 1) return;

      const visuals = evalAuroraVisuals(state);
      const flow = state.flowPhase;
      const maxAlpha = light ? 0.24 : 0.34;
      const shimmerBoost = 1 + visuals.musicBreath * 0.34 + state.energy * 0.18;

      if (!light && twinklers.length > 0) {
        for (const s of twinklers) {
          const wave = 0.5 + 0.5 * Math.sin(timeSec * s.speed + s.phase);
          const alpha = Math.min(0.92, 0.12 + (s.alpha + 0.34) * wave * wave);
          const px = s.size / dpr;
          ctx.fillStyle = starPalette[s.colorIdx] ?? "#EEF4FF";
          ctx.globalAlpha = alpha;
          ctx.fillRect(s.x, s.y, px, px);
          if (s.glint && alpha > 0.45) {
            const arm = 3 / dpr;
            const thin = Math.max(1 / dpr, px * 0.5);
            const mid = (px - thin) * 0.5;
            ctx.globalAlpha = (alpha - 0.42) * 0.7;
            ctx.fillRect(s.x - arm, s.y + mid, px + arm * 2, thin);
            ctx.fillRect(s.x + mid, s.y - arm, thin, px + arm * 2);
          }
        }
        // Occasional gentle shooting star gliding across Aurora's night sky
        const shootPeriod = 11.4;
        const shootDur = 0.74;
        const cycle = Math.floor(timeSec / shootPeriod);
        const local = timeSec - cycle * shootPeriod;
        if (local <= shootDur && areaWidth >= NARROW * 0.7) {
          const h1 = ((Math.imul(cycle + 313, 2654435761) >>> 0) % 1000) / 1000;
          const h2 = ((Math.imul(cycle * 3 + 313, 2246822519) >>> 0) % 1000) / 1000;
          const p = local / shootDur;
          const ease = 1 - Math.pow(1 - p, 2.2);
          const sx0 = left + areaWidth * (0.12 + h1 * 0.55);
          const sy0 = height * (0.06 + h2 * 0.24);
          const travel = Math.min(240, areaWidth * 0.28);
          const hx = sx0 + travel * ease;
          const hy = sy0 + travel * 0.38 * ease;
          const fade = Math.sin(p * Math.PI);
          const px = 2 / dpr;
          ctx.fillStyle = "#EEF6FF";
          for (let i = 0; i < 10; i++) {
            const k = i / 10;
            ctx.globalAlpha = fade * (1 - k) * (1 - k) * 0.65;
            ctx.fillRect(hx - k * 42, hy - k * 16, px * (1 - k * 0.4), px * (1 - k * 0.4));
          }
        }
        ctx.globalAlpha = 1;
      }

      for (const m of moteSeeds) {
        const vis = smoothstep(m.threshold - 0.14, m.threshold + 0.1, visuals.activeMoteFactor);
        if (vis <= 0.01) continue;

        const yNorm = ((m.y0 - flow * m.speedY) % 1 + 1) % 1;
        const xNorm = m.x0 + Math.sin(flow * 0.55 + m.phase) * m.driftX;
        const x = snap(left + Math.max(0.01, Math.min(0.99, xNorm)) * areaWidth, left);
        const y = snap(yNorm * height, 0);

        const twinkle = 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(flow * 1.6 + m.phase));
        const edgeFade = smoothstep(0, 0.08, yNorm) * smoothstep(0, 0.12, 1 - yNorm);
        const alpha = Math.min(maxAlpha, vis * twinkle * edgeFade * maxAlpha * shimmerBoost);
        if (alpha <= 0.006) continue;

        const baseColor = state.currentPalette[m.colorIdx];
        const color =
          m.warmEligible && visuals.attentionGlow > 0.05
            ? lerpRgb(baseColor, attentionRgb, visuals.attentionGlow * 0.72)
            : baseColor;

        ctx.fillStyle = rgbToCss(color, alpha);
        ctx.fillRect(x, y, m.size, m.size);
      }
    },
  };

  return {
    layers: [starfield, auroraVeil, resonanceCore, motes],

    setAmbient(signals: SceneAmbientSignals) {
      if (setAuroraTargets(state, signals, mode)) {
        revision += 1;
      }
    },

    resize(w, h, nextDpr, contentLeft) {
      width = w;
      height = h;
      dpr = nextDpr;
      left = Math.min(Math.max(0, contentLeft), w);
      const area = Math.max(1, width - left);
      radius = area < NARROW ? 64 : Math.min(185, Math.max(88, area * 0.115));

      cachedCentre = { x: left + area * EMBLEM_X, y: height * EMBLEM_Y };
      cachedFullBox = { x: 0, y: 0, width, height };
      cachedTerminalBox = { x: left, y: 0, width: area, height };

      const half = Math.ceil(radius * 1.75 + 12);
      cachedCoreBox = {
        x: Math.floor(cachedCentre.x) - half,
        y: Math.floor(cachedCentre.y) - half,
        width: half * 2,
        height: half * 2,
      };

      const nextStarsKey = `${width}x${height}@${dpr}+${left}`;
      if (nextStarsKey !== starsKey) {
        starsKey = nextStarsKey;
        buildStars();
      }

      const nextBufW = Math.max(96, Math.min(320, Math.round(width / 5)));
      const nextBufH = Math.max(64, Math.min(180, Math.round(height / 5)));
      if (!auroraBuf || nextBufW !== auroraBufW || nextBufH !== auroraBufH) {
        auroraBufW = nextBufW;
        auroraBufH = nextBufH;
        auroraBuf = tryCreateOffscreen(nextBufW, nextBufH);
      }

      revision += 1;
      veilDrawnRev = -1;
      coreDrawnRev = -1;
      motesDrawnRev = -1;
    },

    backdrop() {
      const { x, y } = cachedCentre;
      const reach = Math.round(Math.max(width - left, height) * 0.76);
      if (light) {
        const secReach = Math.round(Math.max(width, height) * 0.68);
        const secX = Math.round(left + (width - left) * 0.16);
        const secY = Math.round(height * 0.86);
        return (
          `linear-gradient(180deg, rgba(255, 255, 255, 0.12) 0%, rgba(255, 255, 255, 0) 34%), ` +
          `radial-gradient(circle ${reach}px at ${Math.round(x)}px ${Math.round(y)}px, rgba(56, 146, 212, 0.14), transparent 72%), ` +
          `radial-gradient(circle ${secReach}px at ${secX}px ${secY}px, rgba(132, 114, 224, 0.11), transparent 74%)`
        );
      }
      return `radial-gradient(circle ${reach}px at ${Math.round(x)}px ${Math.round(y)}px, rgba(58, 114, 184, 0.08), transparent 74%)`;
    },
  };
}
