/**
 * QuotaGauges panel: compact SVG arc gauges for plan quota, mean context usage, CPU, and
 * active working ratio, plus a honest summary footer (estimate cost, MCP in-flight, RAM).
 */
import { memo, type CSSProperties } from "react";
import type { HudSignals } from "../data/types";
import { avgContextPct, clamp01, formatCostUsd, formatMemoryMb, formatPct } from "./format";
import { PanelTitle } from "./Primitives";

export interface QuotaGaugesProps {
  signals: HudSignals | null;
}

const RADIUS = 20;
const STROKE = 2.6;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
// 240-degree sweep arc starting at 150 deg (bottom-left) to 30 deg (bottom-right).
const ARC_FRACTION = 240 / 360;
const ARC_LEN = CIRCUMFERENCE * ARC_FRACTION;
const TRACK_DASH = `${ARC_LEN.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`;

export const QuotaGauges = memo(function QuotaGauges({ signals }: QuotaGaugesProps) {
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

  const cost = formatCostUsd(signals?.totals.costUsd ?? null);
  const ram = formatMemoryMb(signals?.totals.memoryMb ?? null);
  const mcp = signals ? String(signals.totals.mcpInFlight) : "—";
  const turns = signals ? String(signals.totals.turnsToday) : "—";

  return (
    <section
      className="hud-panel hud-panel-gauges hud-reveal"
      style={{ "--i": 3 } as CSSProperties}
    >
      <PanelTitle title="QUOTA & LOAD" meta={`TRN ${turns}`} />
      <div className="hud-gauge-grid">
        <ArcGauge label="QUOTA" value={quota} warnAt={0.78} badAt={0.92} />
        <ArcGauge label="CONTEXT" value={ctx} warnAt={0.72} badAt={0.88} />
        <ArcGauge label="CPU" value={cpu} warnAt={0.78} badAt={0.92} />
        <ArcGauge label="LOAD" value={load} warnAt={1.1} badAt={1.2} />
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

const TICK_COUNT = 13;
const TICK_ANGLES: number[] = Array.from(
  { length: TICK_COUNT },
  (_, i) => 150 + (240 * i) / (TICK_COUNT - 1),
);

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
      <svg className="hud-gauge-svg" viewBox="0 0 54 48" aria-hidden="true">
        <g transform="translate(27 28)">
          {TICK_ANGLES.map((deg, idx) => {
            const rad = (deg * Math.PI) / 180;
            const r1 = RADIUS + 3.2;
            const r2 = idx % 3 === 0 ? RADIUS + 6.2 : RADIUS + 4.9;
            return (
              <line
                key={deg}
                className={idx % 3 === 0 ? "hud-gauge-tick-major" : "hud-gauge-tick"}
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
        <text x="27" y="29" textAnchor="middle" className="hud-gauge-val">
          {formatPct(value)}
        </text>
      </svg>
      <span className="hud-gauge-label">{label}</span>
    </div>
  );
}
