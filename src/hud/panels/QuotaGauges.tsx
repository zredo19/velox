/**
 * QuotaGauges panel (Round 2): bold needle LOAD/RISK gauge (inspired by trading_torus_dense.png)
 * paired with three crisp radial arc gauges (QUOTA, CTX, CPU) and an honest summary footer.
 */
import { memo, type CSSProperties } from "react";
import type { HudSignals } from "../data/types";
import { avgContextPct, clamp01, formatCostUsd, formatMemoryMb, formatPct } from "./format";
import { PanelTitle } from "./Primitives";

export interface QuotaGaugesProps {
  signals: HudSignals | null;
  pulsed?: boolean;
}

const RADIUS = 18;
const STROKE = 2.4;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const ARC_FRACTION = 240 / 360;
const ARC_LEN = CIRCUMFERENCE * ARC_FRACTION;
const TRACK_DASH = `${ARC_LEN.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`;
const TICK_COUNT = 11;
const TICK_ANGLES: number[] = Array.from(
  { length: TICK_COUNT },
  (_, i) => 150 + (240 * i) / (TICK_COUNT - 1),
);

const NEEDLE_R = 25;
const NEEDLE_CIRC = 2 * Math.PI * NEEDLE_R;
const NEEDLE_ARC = NEEDLE_CIRC * (180 / 360);

export const QuotaGauges = memo(function QuotaGauges({ signals, pulsed }: QuotaGaugesProps) {
  const quota = signals?.totals.quotaPct ?? null;
  const ctx = signals ? avgContextPct(signals.sessions) : null;
  const cpu =
    signals?.totals.cpuPct !== null && signals?.totals.cpuPct !== undefined
      ? clamp01(signals.totals.cpuPct / 100)
      : null;
  const load =
    signals && signals.counts.total > 0
      ? clamp01(signals.counts.working / signals.counts.total)
      : null;
  const blocked = signals?.counts.blocked ?? 0;

  const cost = formatCostUsd(signals?.totals.costUsd ?? null);
  const ram = formatMemoryMb(signals?.totals.memoryMb ?? null);
  const mcp = signals ? String(signals.totals.mcpInFlight) : "—";
  const turns = signals ? String(signals.totals.turnsToday) : "—";

  return (
    <section
      className="hud-panel hud-panel-gauges hud-reveal"
      data-hud-pulse={pulsed ? "" : undefined}
      style={{ "--i": 3 } as CSSProperties}
    >
      <PanelTitle title="RISK & QUOTA" meta={`TRN ${turns}`} />
      <div className="hud-gauge-layout">
        <NeedleGauge load={load} blocked={blocked} />
        <div className="hud-gauge-minis">
          <ArcGauge label="QUOTA" value={quota} warnAt={0.78} badAt={0.92} />
          <ArcGauge label="CTX" value={ctx} warnAt={0.72} badAt={0.88} />
          <ArcGauge label="CPU" value={cpu} warnAt={0.78} badAt={0.92} />
        </div>
      </div>
      <div className="hud-gauge-foot">
        <span>
          <em className="hud-k">EST</em> {cost}
        </span>
        <span>
          <em className="hud-k">MCP</em> {mcp}
        </span>
        <span>
          <em className="hud-k">RAM</em> {ram}
        </span>
      </div>
    </section>
  );
});

function NeedleGauge({ load, blocked }: { load: number | null; blocked: number }) {
  const ratio = load === null ? 0 : clamp01(load);
  // Semicircle from -90 deg (left) to +90 deg (right).
  const angle = -90 + ratio * 180;
  const status =
    blocked > 0 ? "HOLD" : ratio >= 0.8 ? "HIGH" : ratio >= 0.45 ? "MED" : "LOW";
  const tone =
    blocked > 0 ? "warn" : ratio >= 0.85 ? "bad" : "accent";

  return (
    <div className="hud-needle-wrap" data-tone={tone}>
      <svg className="hud-needle-svg" viewBox="0 0 68 46" aria-hidden="true">
        <g transform="translate(34 36)">
          <circle
            className="hud-gauge-track"
            r={NEEDLE_R}
            fill="none"
            strokeWidth={3}
            strokeDasharray={`${NEEDLE_ARC.toFixed(1)} ${NEEDLE_CIRC.toFixed(1)}`}
            transform="rotate(180)"
          />
          <circle
            className="hud-gauge-fill"
            r={NEEDLE_R}
            fill="none"
            strokeWidth={3}
            strokeDasharray={`${(NEEDLE_ARC * ratio).toFixed(1)} ${NEEDLE_CIRC.toFixed(1)}`}
            transform="rotate(180)"
          />
          <g
            className="hud-needle-arm"
            style={{ transform: `rotate(${angle.toFixed(1)}deg)` }}
          >
            <line x1="0" y1="2" x2="0" y2={-(NEEDLE_R - 4)} strokeWidth={1.6} />
          </g>
          <circle r="2.6" className="hud-needle-hub" />
        </g>
        <text x="34" y="45" textAnchor="middle" className="hud-needle-status">
          {status} · {formatPct(load)}
        </text>
      </svg>
    </div>
  );
}

function ArcGauge({
  label,
  value,
  warnAt,
  badAt,
}: {
  label: string;
  value: number | null;
  warnAt: number;
  badAt: number;
}) {
  const ratio = value === null ? 0 : clamp01(value);
  const fillLen = ARC_LEN * ratio;
  const tone =
    value === null ? "dim" : ratio >= badAt ? "bad" : ratio >= warnAt ? "warn" : "accent";

  return (
    <div className="hud-gauge" data-tone={tone}>
      <svg className="hud-gauge-svg" viewBox="0 0 50 44" aria-hidden="true">
        <g transform="translate(25 25)">
          {TICK_ANGLES.map((deg, idx) => {
            const rad = (deg * Math.PI) / 180;
            const r1 = RADIUS + 3;
            const r2 = idx % 5 === 0 ? RADIUS + 5.6 : RADIUS + 4.4;
            return (
              <line
                key={deg}
                className={idx % 5 === 0 ? "hud-gauge-tick-major" : "hud-gauge-tick"}
                x1={(Math.cos(rad) * r1).toFixed(2)}
                y1={(Math.sin(rad) * r1).toFixed(2)}
                x2={(Math.cos(rad) * r2).toFixed(2)}
                y2={(Math.sin(rad) * r2).toFixed(2)}
              />
            );
          })}
          <g transform="rotate(150)">
            <circle
              className="hud-gauge-track"
              r={RADIUS}
              fill="none"
              strokeWidth={STROKE}
              strokeDasharray={TRACK_DASH}
              strokeLinecap="butt"
            />
            <circle
              className="hud-gauge-fill"
              r={RADIUS}
              fill="none"
              strokeWidth={STROKE}
              strokeDasharray={`${fillLen.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`}
              strokeLinecap="butt"
            />
          </g>
        </g>
        <text x="25" y="27" textAnchor="middle" className="hud-gauge-val">
          {formatPct(value)}
        </text>
      </svg>
      <span className="hud-gauge-label">{label}</span>
    </div>
  );
}
