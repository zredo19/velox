/**
 * HUD top telemetry strip: brand, active scene, live session counts, tokens/ctx/RAM/CPU/MCP,
 * quota/cost, hero FPS + quality tier (read directly from statsRef via frameLoop), clock, and LIVE tag.
 */
import { memo, useEffect, useRef, type RefObject } from "react";
import { Clapperboard, X } from "lucide-react";
import type { HudSignals } from "../data/types";
import type { HeroStats } from "../hero/types";
import { subscribeFrame } from "../shell/frameLoop";
import {
  avgCacheHitPct,
  avgContextPct,
  formatClock,
  formatCostUsd,
  formatCpuPct,
  formatMemoryMb,
  formatPct,
  formatTokensPerMin,
} from "./format";
import { RollingNumber } from "./Primitives";

export interface TopStripProps {
  sceneTitle: string;
  mode: "live" | "slow" | "paused";
  signals: HudSignals | null;
  statsRef: RefObject<HeroStats | null>;
  cinema?: boolean;
  onToggleCinema?: () => void;
  exitLabel: string;
  onExit: () => void;
}

export const TopStrip = memo(function TopStrip({
  sceneTitle,
  mode,
  signals,
  statsRef,
  cinema = false,
  onToggleCinema,
  exitLabel,
  onExit,
}: TopStripProps) {
  const fpsRef = useRef<HTMLSpanElement | null>(null);
  const qualRef = useRef<HTMLSpanElement | null>(null);
  const clockRef = useRef<HTMLSpanElement | null>(null);
  const lastSampleRef = useRef(0);
  const lastSecRef = useRef(-1);

  useEffect(() => {
    const updateClock = (nowMs: number) => {
      const sec = Math.floor(nowMs / 1000);
      if (sec !== lastSecRef.current && clockRef.current) {
        lastSecRef.current = sec;
        clockRef.current.textContent = formatClock(nowMs);
      }
    };
    updateClock(Date.now());

    return subscribeFrame((now) => {
      if (now - lastSampleRef.current < 250) return;
      lastSampleRef.current = now;
      updateClock(Date.now());
      const st = statsRef.current;
      if (fpsRef.current) {
        fpsRef.current.textContent = st ? `${Math.round(st.fps)}` : "—";
      }
      if (qualRef.current) {
        qualRef.current.textContent = st ? `Q${st.quality}` : "Q—";
      }
    });
  }, [statsRef]);

  const counts = signals?.counts;
  const totals = signals?.totals;
  const ctxPct = signals ? avgContextPct(signals.sessions) : null;
  const cachePct = avgCacheHitPct(signals);
  const cleanScene = sceneTitle.replace(/^VELOX\s*\/\/\s*/i, "");

  return (
    <header className="hud-top hud-reveal" style={{ "--i": 1 } as React.CSSProperties}>
      <div className="hud-top-brand-group">
        <span className="hud-brand">VELOX</span>
        <span className="hud-top-sep" aria-hidden="true" />
        <span className="hud-scene-pip" aria-hidden="true" />
        <span className="hud-top-scene">{cleanScene}</span>
      </div>

      <div className="hud-top-metrics">
        <div className="hud-top-cluster">
          <Metric
            label="WRK"
            value={counts?.working ?? null}
            format={formatInt}
            tone="accent"
            dot="working"
          />
          <Metric
            label="BLK"
            value={counts?.blocked ?? null}
            format={formatInt}
            tone={(counts?.blocked ?? 0) > 0 ? "warn" : "dim"}
            dot={(counts?.blocked ?? 0) > 0 ? "blocked" : undefined}
          />
          <Metric label="IDL" value={counts?.idle ?? null} format={formatInt} tone="dim" />
        </div>

        <span className="hud-top-sep" aria-hidden="true" />

        <div className="hud-top-cluster">
          <Metric label="TOK/M" value={totals?.tokensOutPerMin ?? null} format={formatTokensPerMin} />
          <Metric label="CTX" value={ctxPct} format={formatPct} tone={ctxPct !== null && ctxPct > 0.78 ? "warn" : "ink"} />
          <Metric label="CCH" value={cachePct} format={formatPct} tone={cachePct !== null && cachePct >= 0.65 ? "accent" : "dim"} />
        </div>

        <span className="hud-top-sep" aria-hidden="true" />

        <div className="hud-top-cluster">
          <Metric label="RAM" value={totals?.memoryMb ?? null} format={formatMemoryMb} />
          <Metric label="CPU" value={totals?.cpuPct ?? null} format={formatCpuPct} tone={(totals?.cpuPct ?? 0) > 85 ? "warn" : "ink"} />
          <Metric label="MCP" value={totals?.mcpInFlight ?? null} format={formatInt} />
        </div>

        <span className="hud-top-sep" aria-hidden="true" />

        <div className="hud-top-cluster">
          <Metric
            label="QTA"
            value={totals?.quotaPct ?? null}
            format={formatPct}
            tone={(totals?.quotaPct ?? 0) > 0.8 ? "warn" : "ink"}
          />
          <Metric label="COST" value={totals?.costUsd ?? null} format={formatCostUsd} tone="accent" />
        </div>
      </div>

      <span className="hud-top-fill" />

      <div className="hud-top-right">
        <div className="hud-top-fps">
          <span ref={fpsRef} className="hud-top-val">
            —
          </span>
          <span className="hud-top-key">FPS</span>
          <span ref={qualRef} className="hud-top-qual">
            Q—
          </span>
        </div>
        <span className="hud-top-sep" aria-hidden="true" />
        <span ref={clockRef} className="hud-top-clock">
          {formatClock(Date.now())}
        </span>
        <span className="hud-top-live" data-mode={mode}>
          <span className="hud-live-dot" data-mode={mode} />
          {mode.toUpperCase()}
        </span>
        {onToggleCinema && (
          <button
            type="button"
            className="hud-chip-btn hud-cinema-btn"
            onClick={onToggleCinema}
            aria-pressed={cinema}
            title={cinema ? "Exit cinema mode" : "Cinema mode"}
            aria-label={cinema ? "Exit cinema mode" : "Cinema mode"}
          >
            <Clapperboard aria-hidden="true" />
            CINEMA
          </button>
        )}
        <button
          type="button"
          className="hud-icon-btn"
          onClick={onExit}
          title={exitLabel}
          aria-label={exitLabel}
        >
          <X aria-hidden="true" />
        </button>
      </div>
    </header>
  );
});

function formatInt(n: number | null): string {
  return n === null ? "—" : String(Math.round(n));
}

function Metric({
  label,
  value,
  format,
  tone = "ink",
  dot,
}: {
  label: string;
  value: number | null;
  format: (n: number | null) => string;
  tone?: "ink" | "accent" | "warn" | "dim";
  dot?: "working" | "blocked";
}) {
  return (
    <span className="hud-metric" data-tone={tone}>
      {dot && <span className="hud-metric-dot" data-dot={dot} aria-hidden="true" />}
      <span className="hud-top-key">{label}</span>
      <RollingNumber value={value} format={format} className="hud-top-val" />
    </span>
  );
}
