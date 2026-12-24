/**
 * EvidenceMatrix panel: DPR-scaled canvas heatmap of sessions x 60 activity buckets.
 * Rendered on the single shared rAF loop (frameLoop.ts) with zero per-frame React renders.
 */
import { memo, useEffect, useRef, type CSSProperties } from "react";
import { HUD_HISTORY_BUCKETS, type HudSession } from "../data/types";
import type { HeroPalette } from "../hero/types";
import { subscribeFrame } from "../shell/frameLoop";
import { normalizeHeatmapGrid, parseHexRgb, truncateText } from "./format";
import { PanelTitle } from "./Primitives";

export interface EvidenceMatrixProps {
  sessions: readonly HudSession[];
  palette: HeroPalette;
}

const WARN_RGB: [number, number, number] = [255, 179, 71];
const FONT_FAMILY = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';

export const EvidenceMatrix = memo(function EvidenceMatrix({
  sessions,
  palette,
}: EvidenceMatrixProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionsRef = useRef<readonly HudSession[]>(sessions);
  const paletteRef = useRef<HeroPalette>(palette);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });

  sessionsRef.current = sessions;
  paletteRef.current = palette;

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
      // Smooth ~30 Hz canvas refresh without starving the hero worker.
      if (now - lastDraw < 32) return;
      lastDraw = now;

      const { w, h, dpr } = sizeRef.current;
      if (w < 4 || h < 4) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const list = sessionsRef.current;
      const pal = paletteRef.current;
      const prim = parseHexRgb(pal.primary, [124, 247, 212]);
      const sec = parseHexRgb(pal.secondary, [192, 132, 252]);
      const acc = parseHexRgb(pal.accent, [255, 95, 162]);

      const grid = normalizeHeatmapGrid(list, HUD_HISTORY_BUCKETS);
      if (grid.rows === 0) {
        ctx.fillStyle = "rgba(230,233,239,0.28)";
        ctx.font = `500 8.5px ${FONT_FAMILY}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("NO SIGNAL HISTORY", w / 2, h / 2);
        return;
      }

      const labelW = Math.min(72, Math.max(52, Math.floor(w * 0.22)));
      const matX = labelW + 6;
      const matW = Math.max(10, w - matX - 1);
      const axisH = 12;
      const matH = Math.max(10, h - axisH);

      const rowGap = 2;
      const colGap = 1;
      const cellH = Math.max(3, (matH - rowGap * (grid.rows - 1)) / grid.rows);
      const cellW = Math.max(1, (matW - colGap * (grid.cols - 1)) / grid.cols);

      // Faint vertical grid ticks every 10 buckets.
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      for (let c = 0; c <= grid.cols; c += 15) {
        const gx = Math.round(matX + c * (cellW + colGap) - colGap * 0.5) + 0.5;
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, matH);
        ctx.stroke();
      }

      const pulsePhase = now * 0.0028;
      ctx.font = `500 8px ${FONT_FAMILY}`;
      ctx.textBaseline = "middle";

      for (let r = 0; r < grid.rows; r++) {
        const s = list[r];
        const y = r * (cellH + rowGap);

        // Session label on the left.
        ctx.textAlign = "left";
        if (s.state === "blocked") {
          ctx.fillStyle = "rgba(255, 179, 71, 0.92)";
        } else if (s.isActive) {
          ctx.fillStyle = `rgb(${prim[0]}, ${prim[1]}, ${prim[2]})`;
        } else if (s.state === "working") {
          ctx.fillStyle = "rgba(230, 233, 239, 0.72)";
        } else {
          ctx.fillStyle = "rgba(230, 233, 239, 0.34)";
        }
        ctx.fillText(truncateText(s.title, 12).toUpperCase(), 0, y + cellH * 0.5 + 0.5);

        const rowBase = r * grid.cols;
        const isBlocked = s.state === "blocked";
        const isWorking = s.state === "working";
        const useAccent = r % 3 === 1;
        const useSec = r % 3 === 2;

        for (let c = 0; c < grid.cols; c++) {
          const val = grid.cells[rowBase + c];
          const x = matX + c * (cellW + colGap);

          if (val <= 0.025) {
            ctx.fillStyle = "rgba(255,255,255,0.032)";
            ctx.fillRect(x, y, cellW, cellH);
            continue;
          }

          let rCh: number;
          let gCh: number;
          let bCh: number;
          if (isBlocked) {
            rCh = WARN_RGB[0];
            gCh = WARN_RGB[1];
            bCh = WARN_RGB[2];
          } else if (val > 0.78) {
            const mix = (val - 0.78) / 0.22;
            const hi = useAccent ? acc : prim;
            rCh = hi[0] + (255 - hi[0]) * mix * 0.42;
            gCh = hi[1] + (255 - hi[1]) * mix * 0.42;
            bCh = hi[2] + (255 - hi[2]) * mix * 0.42;
          } else if (useSec) {
            rCh = sec[0] * (1 - val * 0.4) + prim[0] * (val * 0.4);
            gCh = sec[1] * (1 - val * 0.4) + prim[1] * (val * 0.4);
            bCh = sec[2] * (1 - val * 0.4) + prim[2] * (val * 0.4);
          } else if (useAccent) {
            rCh = sec[0] * (1 - val) + acc[0] * val;
            gCh = sec[1] * (1 - val) + acc[1] * val;
            bCh = sec[2] * (1 - val) + acc[2] * val;
          } else {
            rCh = sec[0] * (0.65 - val * 0.65) + prim[0] * (0.35 + val * 0.65);
            gCh = sec[1] * (0.65 - val * 0.65) + prim[1] * (0.35 + val * 0.65);
            bCh = sec[2] * (0.65 - val * 0.65) + prim[2] * (0.35 + val * 0.65);
          }

          let alpha = 0.16 + val * 0.82;
          if (isWorking && c === grid.cols - 1) {
            alpha = Math.min(1, alpha + 0.12 + 0.08 * Math.sin(pulsePhase + r));
          }
          ctx.fillStyle = `rgba(${rCh | 0}, ${gCh | 0}, ${bCh | 0}, ${alpha.toFixed(3)})`;
          ctx.fillRect(x, y, cellW, cellH);
        }
      }

      // Subtle animated sweep column highlighting the live edge.
      const sweepCol = Math.floor((now * 0.012) % grid.cols);
      const sx = matX + sweepCol * (cellW + colGap);
      ctx.fillStyle = `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.08)`;
      ctx.fillRect(sx, 0, Math.max(1.5, cellW), matH);

      const nowX = matX + (grid.cols - 1) * (cellW + colGap) + cellW + 0.5;
      ctx.fillStyle = `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.85)`;
      ctx.fillRect(nowX - 1, 0, 1, matH);

      // Subtle hairline border framing the matrix field.
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.lineWidth = 1;
      ctx.strokeRect(matX - 0.5, 0.5, matW + 1, Math.max(1, matH - 1));

      // Bottom time axis labels.
      ctx.fillStyle = "rgba(230, 233, 239, 0.36)";
      ctx.font = `500 7.5px ${FONT_FAMILY}`;
      ctx.textBaseline = "bottom";
      ctx.textAlign = "left";
      ctx.fillText(`-${grid.cols}B`, matX, h);
      ctx.textAlign = "center";
      ctx.fillText(`-${Math.floor(grid.cols / 2)}B`, matX + matW * 0.5, h);
      ctx.textAlign = "right";
      ctx.fillStyle = `rgba(${prim[0]}, ${prim[1]}, ${prim[2]}, 0.78)`;
      ctx.fillText("NOW", matX + matW, h);
    });

    return () => {
      unsub();
      ro.disconnect();
    };
  }, []);

  return (
    <section
      className="hud-panel hud-panel-matrix hud-reveal"
      style={{ "--i": 4 } as CSSProperties}
    >
      <PanelTitle title="EVIDENCE MATRIX" meta={`${sessions.length}×${HUD_HISTORY_BUCKETS}`} />
      <div ref={wrapRef} className="hud-canvas-wrap">
        <canvas ref={canvasRef} className="hud-canvas" />
      </div>
    </section>
  );
});
