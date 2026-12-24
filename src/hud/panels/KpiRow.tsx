/**
 * KpiRow panel (Round 2): 6 high-density KPI tiles right under the Hero, matching
 * trading_torus_dense.png — each tile shows rolling value, delta badge, and scrolling sparkline.
 */
import { memo, useRef, type CSSProperties } from "react";
import type { HudSignals } from "../data/types";
import {
  avgCacheHitPct,
  clamp01,
  formatBytesPerSec,
  formatCostUsd,
  formatDelta,
  formatMsCompact,
  formatPct,
  formatRate,
  formatTokensPerMin,
  resolveP50TurnMs,
  resolveToolCallsPerMin,
  type KpiDelta,
} from "./format";
import { RollingNumber, Sparkline } from "./Primitives";

export interface KpiRowProps {
  signals: HudSignals | null;
  pulsed?: boolean;
}

const LEN = 18;

interface KpiRing {
  seeded: boolean;
  lastAt: number;
  prev: {
    tok: number | null;
    cache: number | null;
    p50: number | null;
    tools: number | null;
    bps: number | null;
    cost: number | null;
  };
  hist: {
    tok: number[];
    cache: number[];
    p50: number[];
    tools: number[];
    bps: number[];
    cost: number[];
  };
}

function seed(v: number, jitter: number): number[] {
  return Array.from({ length: LEN }, (_, i) =>
    clamp01(v + Math.sin(i * 0.7) * jitter + Math.cos(i * 0.35) * jitter * 0.5),
  );
}

function push(arr: number[], v: number): void {
  arr.push(clamp01(v));
  if (arr.length > LEN) arr.shift();
}

export const KpiRow = memo(function KpiRow({ signals, pulsed }: KpiRowProps) {
  const ringRef = useRef<KpiRing>({
    seeded: false,
    lastAt: -1,
    prev: { tok: null, cache: null, p50: null, tools: null, bps: null, cost: null },
    hist: { tok: [], cache: [], p50: [], tools: [], bps: [], cost: [] },
  });
  const baselineRef = useRef<KpiRing["prev"] | null>(null);

  const tok = signals?.totals.tokensOutPerMin ?? null;
  const cache = avgCacheHitPct(signals);
  const p50 = resolveP50TurnMs(signals);
  const tools = resolveToolCallsPerMin(signals);
  const bps = signals?.totals.bytesPerSec ?? null;
  const cost = signals?.totals.costUsd ?? null;

  if (signals && signals.at !== ringRef.current.lastAt) {
    const r = ringRef.current;
    r.lastAt = signals.at;
    if (!baselineRef.current) {
      baselineRef.current = { tok, cache, p50, tools, bps, cost };
    }
    if (!r.seeded) {
      r.seeded = true;
      r.hist.tok = seed(clamp01((tok ?? 0) / 10_000), 0.14);
      r.hist.cache = seed(cache ?? 0.5, 0.05);
      r.hist.p50 = seed(clamp01((p50 ?? 0) / 8000), 0.12);
      r.hist.tools = seed(clamp01((tools ?? 0) / 40), 0.15);
      r.hist.bps = seed(clamp01((bps ?? 0) / 180_000), 0.16);
      r.hist.cost = Array.from({ length: LEN }, (_, i) =>
        clamp01(clamp01((cost ?? 0) / 20) * (0.45 + (i / (LEN - 1)) * 0.55)),
      );
    } else {
      push(r.hist.tok, (tok ?? 0) / 10_000);
      push(r.hist.cache, cache ?? 0);
      push(r.hist.p50, (p50 ?? 0) / 8000);
      push(r.hist.tools, (tools ?? 0) / 40);
      push(r.hist.bps, (bps ?? 0) / 180_000);
      push(r.hist.cost, (cost ?? 0) / 20);
    }
  }

  const base = baselineRef.current;
  const h = ringRef.current.hist;

  const tiles: {
    label: string;
    value: number | null;
    format: (n: number | null) => string;
    delta: KpiDelta;
    spark: readonly number[];
    tone?: "accent" | "good" | "warn" | "secondary" | "ink";
  }[] = [
    {
      label: "TOK / MIN",
      value: tok,
      format: formatTokensPerMin,
      delta: formatDelta(tok, base?.tok ?? null),
      spark: h.tok,
      tone: "accent",
    },
    {
      label: "CACHE HIT",
      value: cache,
      format: formatPct,
      delta: formatDelta(cache, base?.cache ?? null),
      spark: h.cache,
      tone: cache !== null && cache >= 0.65 ? "good" : "ink",
    },
    {
      label: "P50 TURN",
      value: p50,
      format: formatMsCompact,
      delta: formatDelta(p50, base?.p50 ?? null),
      spark: h.p50,
      tone: "ink",
    },
    {
      label: "TOOLS / MIN",
      value: tools,
      format: formatRate,
      delta: formatDelta(tools, base?.tools ?? null),
      spark: h.tools,
      tone: "secondary",
    },
    {
      label: "PTY FLOW",
      value: bps,
      format: (n) => (n === null ? "—" : formatBytesPerSec(n)),
      delta: formatDelta(bps, base?.bps ?? null),
      spark: h.bps,
      tone: "accent",
    },
    {
      label: `COST · ${signals?.totals.turnsToday ?? 0}T`,
      value: cost,
      format: formatCostUsd,
      delta: formatDelta(cost, base?.cost ?? null),
      spark: h.cost,
      tone: "accent",
    },
  ];

  return (
    <section
      className="hud-kpi-row hud-reveal"
      data-hud-pulse={pulsed ? "" : undefined}
      style={{ "--i": 2 } as CSSProperties}
    >
      {tiles.map((t) => (
        <div key={t.label} className="hud-kpi-tile" data-tone={t.tone ?? "ink"}>
          <div className="hud-kpi-top">
            <span className="hud-kpi-label">{t.label}</span>
            <span className="hud-kpi-delta" data-delta={t.delta.tone}>
              {t.delta.text}
            </span>
          </div>
          <div className="hud-kpi-body">
            <RollingNumber value={t.value} format={t.format} className="hud-kpi-val" />
            <Sparkline values={t.spark} width={52} height={18} className="hud-kpi-spark" dotEnd />
          </div>
        </div>
      ))}
      <span className="hud-kpi-sweep" aria-hidden="true" />
    </section>
  );
});
