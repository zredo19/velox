/**
 * Throughput panel: scrolling DPR-scaled canvas histogram of total PTY bytes/sec,
 * drawn on the single shared rAF loop (frameLoop.ts) with live rolling readout and peak line.
 */
import { memo, useEffect, useRef, type CSSProperties } from "react";
import type { HudSignals } from "../data/types";
import type { HeroPalette } from "../hero/types";
import { subscribeFrame } from "../shell/frameLoop";
import {
  DEFAULT_THROUGHPUT_SAMPLES,
  formatBytesPerSec,
  formatTokensPerMin,
  normalizeSeries,
  parseHexRgb,
  pushThroughputSample,
} from "./format";
import { PanelTitle, RollingNumber } from "./Primitives";

export interface ThroughputProps {
  signals: HudSignals | null;
  palette: HeroPalette;
}

export const Throughput = memo(function Throughput({ signals, palette }: ThroughputProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const samplesRef = useRef<number[]>(new Array<number>(DEFAULT_THROUGHPUT_SAMPLES).fill(0));
  const seededRef = useRef(false);
  const lastAtRef = useRef(-1);
  const paletteRef = useRef<HeroPalette>(palette);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });

  paletteRef.current = palette;

  if (signals) {
    if (!seededRef.current) {
      seededRef.current = true;
      // Derive initial histogram shape from the real per-session activity history + current bps.
      const baseBps = Math.max(0, signals.totals.bytesPerSec);
      const count = Math.max(1, signals.sessions.length);
      const seeded: number[] = [];
      for (let i = 0; i < DEFAULT_THROUGHPUT_SAMPLES; i++) {
        const idx = Math.max(0, (signals.sessions[0]?.history.length ?? 0) - DEFAULT_THROUGHPUT_SAMPLES + i);
        let sum = 0;
        for (const s of signals.sessions) {
          sum += s.history[idx] ?? 0;
        }
        const ratio = sum / count;
        seeded.push(baseBps > 0 ? Math.round(baseBps * (0.35 + ratio * 1.15)) : 0);
      }
      if (seeded.length > 0) seeded[seeded.length - 1] = baseBps;
      samplesRef.current = seeded;
      lastAtRef.current = signals.at;
    } else if (signals.at !== lastAtRef.current) {
      lastAtRef.current = signals.at;
      samplesRef.current = pushThroughputSample(
        samplesRef.current,
        signals.totals.bytesPerSec,
        DEFAULT_THROUGHPUT_SAMPLES,
      );
    }
  }

  const { peak } = normalizeSeries(samplesRef.current);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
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
      const norm = normalizeSeries(samplesRef.current);
      const count = norm.ratios.length;
      if (count === 0) return;

      const padTop = 6;
      const padBot = 2;
      const plotH = Math.max(8, h - padTop - padBot);

      // Subtle horizontal grid lines.
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      for (const f of [0.25, 0.5, 0.75, 1]) {
        const y = Math.round(padTop + plotH * (1 - f)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      const gap = 2;
      const barW = Math.max(1.5, (w - gap * (count - 1)) / count);
      const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
      grad.addColorStop(0, `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.92)`);
      grad.addColorStop(0.55, `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.52)`);
      grad.addColorStop(1, `rgba(${sec[0]}, ${sec[1]}, ${sec[2]}, 0.18)`);

      let peakIdx = -1;
      let peakRatio = 0;

      for (let i = 0; i < count; i++) {
        const ratio = norm.ratios[i];
        const x = i * (barW + gap);
        const bh = Math.max(ratio > 0 ? 2 : 1, ratio * plotH);
        const y = padTop + plotH - bh;

        if (ratio > peakRatio) {
          peakRatio = ratio;
          peakIdx = i;
        }

        ctx.fillStyle = ratio <= 0.001 ? "rgba(255,255,255,0.06)" : grad;
        ctx.fillRect(x, y, barW, bh);

        // Bright 1px top cap.
        if (ratio > 0.02) {
          const isLive = i === count - 1;
          const pulse = isLive ? 0.8 + 0.2 * Math.sin(now * 0.008) : 0.85;
          ctx.fillStyle = `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, ${pulse.toFixed(3)})`;
          ctx.fillRect(x, y, barW, 1.5);
        }
      }

      // Faint dark horizontal scan dividers through bars for LED/broadcast look.
      ctx.fillStyle = "rgba(7, 8, 12, 0.42)";
      for (let sy = padTop + 4; sy < padTop + plotH; sy += 5) {
        ctx.fillRect(0, sy, w, 1);
      }

      // Peak marker tick.
      if (peakIdx >= 0 && norm.peak > 0) {
        const px = peakIdx * (barW + gap) + barW * 0.5;
        ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
        ctx.fillRect(px - 1.5, padTop - 3, 3, 2);
      }

      // Baseline rule.
      ctx.fillStyle = `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.35)`;
      ctx.fillRect(0, padTop + plotH, w, 1);
    });

    return () => {
      unsub();
      ro.disconnect();
    };
  }, []);

  return (
    <section
      className="hud-panel hud-panel-throughput hud-reveal"
      style={{ "--i": 6 } as CSSProperties}
    >
      <PanelTitle title="THROUGHPUT" meta={`PK ${formatBytesPerSec(peak)}`} />
      <div className="hud-tput-readout">
        <RollingNumber
          value={signals?.totals.bytesPerSec ?? null}
          format={(n) => (n === null ? "—" : formatBytesPerSec(n))}
          className="hud-tput-big"
        />
        <span className="hud-tput-sub">
          <em className="hud-k">TOK/M</em>{" "}
          {formatTokensPerMin(signals?.totals.tokensOutPerMin ?? null)}
        </span>
      </div>
      <div ref={wrapRef} className="hud-canvas-wrap hud-tput-canvas-wrap">
        <canvas ref={canvasRef} className="hud-canvas" />
      </div>
    </section>
  );
});
