/**
 * LeftStatColumn panel (Round 2): narrow telemetry stack with big tabular numbers + live
 * sparklines on top, and a DPR-scaled SessionArea curve canvas driven by the shared rAF loop.
 */
import { memo, useEffect, useRef, type CSSProperties } from "react";
import { HUD_HISTORY_BUCKETS, type HudSignals } from "../data/types";
import type { HeroPalette } from "../hero/types";
import { subscribeFrame } from "../shell/frameLoop";
import {
  aggregateAreaSeries,
  avgCacheHitPct,
  avgContextPct,
  clamp01,
  formatCostUsd,
  formatMsCompact,
  formatPct,
  formatRate,
  formatTokensPerMin,
  parseHexRgb,
  resolveP50TurnMs,
  resolveToolCallsPerMin,
} from "./format";
import { PanelTitle, RollingNumber, Sparkline } from "./Primitives";

export interface LeftStatColumnProps {
  signals: HudSignals | null;
  palette: HeroPalette;
  pulsed?: boolean;
}

const SPARK_LEN = 20;
const WARN_RGB: [number, number, number] = [255, 179, 71];

function pushBounded(ring: number[], value: number, maxLen = SPARK_LEN): void {
  ring.push(value);
  if (ring.length > maxLen) ring.splice(0, ring.length - maxLen);
}

function seedRing(target: number, spread = 0.14): number[] {
  const out: number[] = [];
  for (let i = 0; i < SPARK_LEN; i++) {
    const wave = Math.sin(i * 0.65) * 0.5 + Math.cos(i * 0.28) * 0.5;
    out.push(clamp01(target + wave * spread));
  }
  return out;
}

export const LeftStatColumn = memo(function LeftStatColumn({
  signals,
  palette,
  pulsed,
}: LeftStatColumnProps) {
  const areaWrapRef = useRef<HTMLDivElement | null>(null);
  const areaCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const signalsRef = useRef<HudSignals | null>(signals);
  const paletteRef = useRef<HeroPalette>(palette);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });

  signalsRef.current = signals;
  paletteRef.current = palette;

  const ringsRef = useRef<{
    seeded: boolean;
    lastAt: number;
    tok: number[];
    ctx: number[];
    cache: number[];
    p50: number[];
    tools: number[];
    cost: number[];
  }>({
    seeded: false,
    lastAt: -1,
    tok: [],
    ctx: [],
    cache: [],
    p50: [],
    tools: [],
    cost: [],
  });

  const tokPerMin = signals?.totals.tokensOutPerMin ?? null;
  const ctxPct = signals ? avgContextPct(signals.sessions) : null;
  const cachePct = avgCacheHitPct(signals);
  const p50Ms = resolveP50TurnMs(signals);
  const toolsPerMin = resolveToolCallsPerMin(signals);
  const costUsd = signals?.totals.costUsd ?? null;

  const area = aggregateAreaSeries(signals?.sessions ?? [], HUD_HISTORY_BUCKETS);

  if (signals && signals.at !== ringsRef.current.lastAt) {
    const r = ringsRef.current;
    r.lastAt = signals.at;
    const tokNorm = clamp01((tokPerMin ?? 0) / 10_000);
    const ctxNorm = ctxPct ?? 0;
    const cacheNorm = cachePct ?? 0;
    const p50Norm = clamp01((p50Ms ?? 0) / 10_000);
    const toolsNorm = clamp01((toolsPerMin ?? 0) / 40);
    const costNorm = clamp01((costUsd ?? 0) / 20);
    if (!r.seeded) {
      r.seeded = true;
      r.tok = area.primary.length >= SPARK_LEN ? area.primary.slice(-SPARK_LEN) : seedRing(tokNorm);
      r.ctx = seedRing(ctxNorm, 0.06);
      r.cache = seedRing(cacheNorm, 0.05);
      r.p50 = seedRing(p50Norm, 0.12);
      r.tools = seedRing(toolsNorm, 0.14);
      r.cost = Array.from({ length: SPARK_LEN }, (_, i) =>
        clamp01(costNorm * (0.45 + (i / (SPARK_LEN - 1)) * 0.55)),
      );
    } else {
      pushBounded(r.tok, tokNorm);
      pushBounded(r.ctx, ctxNorm);
      pushBounded(r.cache, cacheNorm);
      pushBounded(r.p50, p50Norm);
      pushBounded(r.tools, toolsNorm);
      pushBounded(r.cost, costNorm);
    }
  }

  useEffect(() => {
    const wrap = areaWrapRef.current;
    const canvas = areaCanvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      sizeRef.current.w = w;
      sizeRef.current.h = h;
      sizeRef.current.dpr = dpr;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    let lastDraw = 0;
    const unsub = subscribeFrame((now) => {
      if (now - lastDraw < 32) return;
      lastDraw = now;

      const { w, h, dpr } = sizeRef.current;
      if (w < 4 || h < 4) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const pal = paletteRef.current;
      const prim = parseHexRgb(pal.primary, [124, 247, 212]);
      const sec = parseHexRgb(pal.secondary, [192, 132, 252]);
      const series = aggregateAreaSeries(signalsRef.current?.sessions ?? [], HUD_HISTORY_BUCKETS);

      const padTop = 6;
      const padBot = 12;
      const plotH = Math.max(10, h - padTop - padBot);
      const count = series.primary.length;
      if (count < 2) return;

      // Subtle hairline horizontal grid.
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      for (const f of [0.25, 0.5, 0.75, 1]) {
        const y = Math.round(padTop + plotH * (1 - f)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      const stepX = w / (count - 1);

      // Primary filled area curve.
      const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
      grad.addColorStop(0, `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.52)`);
      grad.addColorStop(0.55, `rgba(${sec[0]}, ${sec[1]}, ${sec[2]}, 0.24)`);
      grad.addColorStop(1, `rgba(${sec[0]}, ${sec[1]}, ${sec[2]}, 0.02)`);

      ctx.beginPath();
      ctx.moveTo(0, padTop + plotH);
      for (let i = 0; i < count; i++) {
        ctx.lineTo(i * stepX, padTop + (1 - series.primary[i]) * plotH);
      }
      ctx.lineTo(w, padTop + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Glowing crisp ridge line.
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const x = i * stepX;
        const y = padTop + (1 - series.primary[i]) * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.92)`;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      // Blocked share overlay.
      let hasBlocked = false;
      for (let i = 0; i < count; i++) {
        if (series.blocked[i] > 0.01) {
          hasBlocked = true;
          break;
        }
      }
      if (hasBlocked) {
        ctx.beginPath();
        ctx.moveTo(0, padTop + plotH);
        for (let i = 0; i < count; i++) {
          ctx.lineTo(i * stepX, padTop + (1 - series.blocked[i]) * plotH);
        }
        ctx.lineTo(w, padTop + plotH);
        ctx.closePath();
        ctx.fillStyle = `rgba(${WARN_RGB[0]}, ${WARN_RGB[1]}, ${WARN_RGB[2]}, 0.24)`;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const x = i * stepX;
          const y = padTop + (1 - series.blocked[i]) * plotH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = `rgba(${WARN_RGB[0]}, ${WARN_RGB[1]}, ${WARN_RGB[2]}, 0.85)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Live vertical scan sweep.
      const scanX = ((now * 0.045) % w);
      ctx.fillStyle = `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.14)`;
      ctx.fillRect(scanX, padTop, 1.5, plotH);

      // Axis ticks.
      ctx.fillStyle = "rgba(230,233,239,0.34)";
      ctx.font = '500 7.5px "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = "bottom";
      ctx.textAlign = "left";
      ctx.fillText("-60B", 0, h);
      ctx.textAlign = "center";
      ctx.fillText("-30B", w * 0.5, h);
      ctx.textAlign = "right";
      ctx.fillStyle = `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.8)`;
      ctx.fillText("LIVE", w, h);
    });

    return () => {
      unsub();
      ro.disconnect();
    };
  }, []);

  const r = ringsRef.current;

  return (
    <aside className="hud-left">
      <section
        className="hud-panel hud-panel-stats hud-reveal"
        data-hud-pulse={pulsed ? "" : undefined}
        style={{ "--i": 1 } as CSSProperties}
      >
        <PanelTitle title="TELEMETRY" meta="LIVE" />
        <div className="hud-stat-stack">
          <StatRow
            label="TOKENS / MIN"
            value={tokPerMin}
            format={formatTokensPerMin}
            spark={r.tok}
            tone="accent"
          />
          <StatRow
            label="CTX AVG"
            value={ctxPct}
            format={formatPct}
            spark={r.ctx}
            tone={ctxPct !== null && ctxPct > 0.78 ? "warn" : "ink"}
          />
          <StatRow
            label="CACHE HIT"
            value={cachePct}
            format={formatPct}
            spark={r.cache}
            tone={cachePct !== null && cachePct > 0.65 ? "good" : "ink"}
          />
          <StatRow
            label="P50 TURN"
            value={p50Ms}
            format={formatMsCompact}
            spark={r.p50}
            tone="ink"
          />
          <StatRow
            label="TOOLS / MIN"
            value={toolsPerMin}
            format={formatRate}
            spark={r.tools}
            tone="secondary"
          />
          <StatRow
            label="COST DAY"
            value={costUsd}
            format={formatCostUsd}
            spark={r.cost}
            tone="accent"
          />
        </div>
      </section>

      <section
        className="hud-panel hud-panel-area hud-reveal"
        style={{ "--i": 2 } as CSSProperties}
      >
        <PanelTitle
          title="SIGNAL AREA"
          meta={area.peakTokens > 0 ? `PK ${formatTokensPerMin(area.peakTokens)}` : "60B"}
        />
        <div ref={areaWrapRef} className="hud-canvas-wrap">
          <canvas ref={areaCanvasRef} className="hud-canvas" />
        </div>
      </section>
    </aside>
  );
});

function StatRow({
  label,
  value,
  format,
  spark,
  tone,
}: {
  label: string;
  value: number | null;
  format: (n: number | null) => string;
  spark: readonly number[];
  tone: "ink" | "accent" | "secondary" | "good" | "warn";
}) {
  return (
    <div className="hud-stat-row" data-tone={tone}>
      <div className="hud-stat-copy">
        <span className="hud-stat-label">{label}</span>
        <RollingNumber value={value} format={format} className="hud-stat-val" />
      </div>
      <Sparkline values={spark} width={64} height={22} className="hud-stat-spark" dotEnd />
    </div>
  );
}
