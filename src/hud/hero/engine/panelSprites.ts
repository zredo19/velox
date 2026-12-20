/**
 * In-world 3D glass data panels (Round 2: ctx.panels).
 * Renders crisp dark-glass HUD cards into OffscreenCanvas 2D CanvasTextures with JetBrains Mono,
 * hairline borders, glowing corner brackets, title bar, tabular rows, optional meter and sparkline.
 * Texture uploads are throttled to <= 4 Hz per panel so scenes can call update() freely.
 */
import * as THREE from "three";
import type { PanelHandle, PanelSpec, PanelSprites } from "../types";

const FONT_FAMILY = "JetBrains Mono";
const PANEL_MIN_INTERVAL_MS = 250; // <= 4 Hz per panel

export interface ManagedPanelSprites extends PanelSprites {
  setDpr(dpr: number): void;
  flush(nowMs: number): void;
  refreshFont(): void;
  disposeAll(): void;
}

interface PanelEntry {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  canvas: OffscreenCanvas;
  texture: THREE.CanvasTexture;
  spec: PanelSpec;
  dirty: boolean;
  lastUploadMs: number;
  lastKey: string;
}

function serializeSpec(spec: PanelSpec): string {
  let rowsKey = "";
  const limit = Math.min(spec.rows.length, 8);
  for (let i = 0; i < limit; i++) {
    rowsKey += `${spec.rows[i][0]}=${spec.rows[i][1]}|`;
  }
  let sparkKey = "";
  if (spec.spark && spec.spark.length > 0) {
    const slen = Math.min(spec.spark.length, 48);
    for (let i = 0; i < slen; i++) {
      sparkKey += Math.round(spec.spark[i] * 100);
      sparkKey += ",";
    }
  }
  const meterKey = spec.meter !== undefined ? Math.round(spec.meter * 100) : "";
  return `${spec.title}|${spec.accent ?? ""}|${spec.width ?? ""}|${meterKey}|${rowsKey}|${sparkKey}`;
}

function drawTrackedUpper(
  ctx: OffscreenCanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  tracking: number,
): void {
  const upper = text.toUpperCase();
  let cx = x;
  for (let i = 0; i < upper.length; i++) {
    const ch = upper[i];
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + tracking;
  }
}

export function createPanelSprites(
  initialDpr: number,
  maxAnisotropy = 4,
): ManagedPanelSprites {
  let dpr = Math.max(1, Math.min(2, initialDpr));
  const anisotropy = Math.max(1, Math.min(4, maxAnisotropy));
  const entries = new Set<PanelEntry>();

  const renderPanel = (entry: PanelEntry, nowMs: number) => {
    const { spec, canvas, mesh } = entry;
    const rows = spec.rows.slice(0, 8);
    const hasMeter = typeof spec.meter === "number" && Number.isFinite(spec.meter);
    const hasSpark = Array.isArray(spec.spark) && spec.spark.length >= 2;
    const accent = spec.accent ?? "#f2c7a0";
    const worldW = spec.width ?? 2.2;

    // Logical card coordinate system (always crisp even at DPR 1.0).
    const baseW = 360;
    const padX = 16;
    const headerH = 34;
    const meterH = hasMeter ? 20 : 0;
    const rowH = 22;
    const rowsH = rows.length * rowH + (rows.length > 0 ? 10 : 0);
    const sparkH = hasSpark ? 48 : 0;
    const baseH = Math.max(78, headerH + meterH + rowsH + sparkH + 10);

    const scale = Math.max(1.4, Math.min(2.2, dpr * 1.15));
    const pxW = Math.max(512, Math.round(baseW * scale));
    const pxH = Math.round((baseH / baseW) * pxW);

    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
      // Replace the WebGL2 CanvasTexture when dimensions change so immutable mipmapped storage never stays stale.
      const prevTex = entry.texture;
      const freshTex = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
      freshTex.colorSpace = THREE.SRGBColorSpace;
      freshTex.minFilter = THREE.LinearMipmapLinearFilter;
      freshTex.magFilter = THREE.LinearFilter;
      freshTex.generateMipmaps = true;
      freshTex.anisotropy = anisotropy;
      entry.texture = freshTex;
      mesh.material.map = freshTex;
      mesh.material.needsUpdate = true;
      prevTex.dispose();
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    const sx = pxW / baseW;
    ctx.scale(sx, sx);

    // 1. Translucent dark glass backing with subtle top sheen.
    const bgGrad = ctx.createLinearGradient(0, 0, 0, baseH);
    bgGrad.addColorStop(0, "rgba(12, 11, 16, 0.86)");
    bgGrad.addColorStop(1, "rgba(6, 6, 9, 0.80)");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0.5, 0.5, baseW - 1, baseH - 1);

    // Header band tint.
    ctx.fillStyle = "rgba(255, 255, 255, 0.045)";
    ctx.fillRect(1, 1, baseW - 2, headerH - 1);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.16;
    ctx.fillRect(1, 1, baseW - 2, headerH - 1);
    ctx.globalAlpha = 1;

    // Subtle interior horizontal scanline texture.
    ctx.fillStyle = "rgba(255, 255, 255, 0.018)";
    for (let y = 4; y < baseH; y += 6) {
      ctx.fillRect(1, y, baseW - 2, 1);
    }

    // 2. Hairline outer border + top accent bar.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, baseW - 1, baseH - 1);

    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(1, 1, baseW - 2, 2);
    ctx.globalAlpha = 1;

    // Glowing corner brackets.
    const bl = 11;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(1, bl);
    ctx.lineTo(1, 1);
    ctx.lineTo(bl, 1);
    ctx.moveTo(baseW - bl, 1);
    ctx.lineTo(baseW - 1, 1);
    ctx.lineTo(baseW - 1, bl);
    ctx.moveTo(1, baseH - bl);
    ctx.lineTo(1, baseH - 1);
    ctx.lineTo(bl, baseH - 1);
    ctx.moveTo(baseW - bl, baseH - 1);
    ctx.lineTo(baseW - 1, baseH - 1);
    ctx.lineTo(baseW - 1, baseH - bl);
    ctx.stroke();

    // 3. Title bar.
    ctx.fillStyle = accent;
    ctx.fillRect(padX, 13, 6, 6);

    ctx.font = `600 12px "${FONT_FAMILY}", ui-monospace, monospace`;
    ctx.fillStyle = "#e8ddd0";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const titleText = spec.title.length > 26 ? `${spec.title.slice(0, 25)}…` : spec.title;
    drawTrackedUpper(ctx, titleText, padX + 12, headerH * 0.5 + 1, 1.3);

    // Header separator line.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, headerH + 0.5);
    ctx.lineTo(baseW - padX, headerH + 0.5);
    ctx.stroke();

    let cursorY = headerH + 6;

    // 4. Optional meter bar.
    if (hasMeter) {
      const mVal = Math.max(0, Math.min(1, spec.meter as number));
      const barX = padX;
      const barW = baseW - padX * 2 - 44;
      const barY = cursorY + 5;
      const barH = 6;

      ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
      ctx.fillRect(barX, barY, barW, barH);
      ctx.fillStyle = mVal > 0.85 ? "#ff7a5c" : accent;
      ctx.fillRect(barX, barY, Math.max(2, barW * mVal), barH);

      // Subtle segment ticks across bar.
      ctx.fillStyle = "rgba(6, 6, 9, 0.65)";
      for (let t = 1; t < 10; t++) {
        ctx.fillRect(barX + (barW * t) / 10, barY, 1, barH);
      }

      ctx.font = `600 10px "${FONT_FAMILY}", ui-monospace, monospace`;
      ctx.fillStyle = "#dfd4c7";
      ctx.textAlign = "right";
      ctx.fillText(`${Math.round(mVal * 100)}%`, baseW - padX, barY + barH * 0.5 + 0.5);
      cursorY += meterH;
    }

    // 5. Key / value rows.
    for (let i = 0; i < rows.length; i++) {
      const [rawKey, rawVal] = rows[i];
      const ry = cursorY + rowH * 0.5 + 2;
      if (i > 0) {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
        ctx.beginPath();
        ctx.moveTo(padX, cursorY + 1.5);
        ctx.lineTo(baseW - padX, cursorY + 1.5);
        ctx.stroke();
      }

      const key = rawKey.length > 18 ? `${rawKey.slice(0, 17)}…` : rawKey;
      const val = rawVal.length > 22 ? `${rawVal.slice(0, 21)}…` : rawVal;
      const isWarn = /BLOCK|ERR|FAIL/i.test(val);

      ctx.font = `500 10px "${FONT_FAMILY}", ui-monospace, monospace`;
      ctx.fillStyle = "rgba(232, 221, 208, 0.56)";
      ctx.textAlign = "left";
      drawTrackedUpper(ctx, key, padX, ry, 0.9);

      ctx.font = `600 11px "${FONT_FAMILY}", ui-monospace, monospace`;
      ctx.fillStyle = isWarn ? "#ff7d60" : "#e5dad0";
      ctx.textAlign = "right";
      ctx.fillText(val.toUpperCase(), baseW - padX, ry);

      cursorY += rowH;
    }

    // 6. Optional sparkline.
    if (hasSpark) {
      const data = spec.spark as number[];
      const spX = padX;
      const spY = cursorY + 8;
      const spW = baseW - padX * 2;
      const spH = 32;

      ctx.fillStyle = "rgba(255, 255, 255, 0.03)";
      ctx.fillRect(spX, spY, spW, spH);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      ctx.lineWidth = 1;
      ctx.strokeRect(spX + 0.5, spY + 0.5, spW - 1, spH - 1);

      // Baseline reference.
      ctx.beginPath();
      ctx.moveTo(spX, spY + spH * 0.5);
      ctx.lineTo(spX + spW, spY + spH * 0.5);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
      ctx.stroke();

      // Area fill.
      ctx.beginPath();
      for (let i = 0; i < data.length; i++) {
        const px = spX + (i / Math.max(1, data.length - 1)) * spW;
        const v = Math.max(0, Math.min(1, data[i]));
        const py = spY + spH - 3 - v * (spH - 6);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.lineTo(spX + spW, spY + spH - 1);
      ctx.lineTo(spX, spY + spH - 1);
      ctx.closePath();
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.14;
      ctx.fill();
      ctx.globalAlpha = 1;

      // Crisp sparkline stroke.
      ctx.beginPath();
      for (let i = 0; i < data.length; i++) {
        const px = spX + (i / Math.max(1, data.length - 1)) * spW;
        const v = Math.max(0, Math.min(1, data[i]));
        const py = spY + spH - 3 - v * (spH - 6);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Terminal live dot.
      const lastV = Math.max(0, Math.min(1, data[data.length - 1]));
      const lx = spX + spW;
      const ly = spY + spH - 3 - lastV * (spH - 6);
      ctx.fillStyle = "#e8ddd0";
      ctx.fillRect(lx - 2, ly - 2, 4, 4);
    }

    entry.texture.needsUpdate = true;
    const worldH = worldW * (baseH / baseW);
    mesh.scale.set(worldW, worldH, 1);

    entry.dirty = false;
    entry.lastUploadMs = nowMs;
  };

  const make = (spec: PanelSpec): PanelHandle => {
    const canvas = new OffscreenCanvas(512, 256);
    const texture = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = anisotropy;

    const geometry = new THREE.PlaneGeometry(1, 1);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geometry, material);

    const entry: PanelEntry = {
      mesh,
      canvas,
      texture,
      spec: {
        ...spec,
        rows: spec.rows.map(([k, v]) => [k, v] as [string, string]),
        spark: spec.spark ? spec.spark.slice() : undefined,
      },
      dirty: false,
      lastUploadMs: 0,
      lastKey: serializeSpec(spec),
    };

    entries.add(entry);
    renderPanel(entry, performance.now());

    return {
      object: mesh,
      update(nextSpec: PanelSpec) {
        if (!entries.has(entry)) return;
        const key = serializeSpec(nextSpec);
        if (key === entry.lastKey) return;
        entry.lastKey = key;
        entry.spec = {
          ...nextSpec,
          rows: nextSpec.rows.map(([k, v]) => [k, v] as [string, string]),
          spark: nextSpec.spark ? nextSpec.spark.slice() : undefined,
        };
        const now = performance.now();
        if (now - entry.lastUploadMs >= PANEL_MIN_INTERVAL_MS) {
          renderPanel(entry, now);
        } else {
          entry.dirty = true;
        }
      },
      dispose() {
        if (!entries.has(entry)) return;
        entries.delete(entry);
        entry.mesh.geometry.dispose();
        entry.mesh.material.dispose();
        entry.texture.dispose();
      },
    };
  };

  const flush = (nowMs: number) => {
    for (const entry of entries) {
      if (entry.dirty && nowMs - entry.lastUploadMs >= PANEL_MIN_INTERVAL_MS) {
        renderPanel(entry, nowMs);
      }
    }
  };

  const setDpr = (nextDpr: number) => {
    const clamped = Math.max(1, Math.min(2, nextDpr));
    if (Math.abs(clamped - dpr) < 0.25) return;
    dpr = clamped;
    const now = performance.now();
    for (const entry of entries) {
      renderPanel(entry, now);
    }
  };

  const refreshFont = () => {
    const now = performance.now();
    for (const entry of entries) {
      renderPanel(entry, now);
    }
  };

  const disposeAll = () => {
    for (const entry of entries) {
      entry.mesh.geometry.dispose();
      entry.mesh.material.dispose();
      entry.texture.dispose();
    }
    entries.clear();
  };

  return { make, setDpr, flush, refreshFont, disposeAll };
}
