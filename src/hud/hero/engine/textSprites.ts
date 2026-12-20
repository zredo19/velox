/**
 * OffscreenCanvas 2D -> CanvasTexture text sprite helper for the hero worker.
 * Loads JetBrains Mono Variable inside the worker so labels stay razor-sharp at device DPR (cap 2).
 */
import * as THREE from "three";
import jetbrainsMonoUrl from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url";
import type { TextSpriteOptions, TextSprites } from "../types";

const FONT_FAMILY = "JetBrains Mono";
const TRACKING_EM = 0.1;

interface WorkerFontScope {
  fonts?: {
    add(font: FontFace): void;
  };
}

interface SpriteEntry {
  sprite: THREE.Sprite;
  canvas: OffscreenCanvas;
  texture: THREE.CanvasTexture;
  text: string;
  options: TextSpriteOptions;
}

export interface ManagedTextSprites extends TextSprites {
  readonly ready: Promise<void>;
  setDpr(dpr: number): void;
  disposeAll(): void;
}

function measureTrackedText(
  ctx: OffscreenCanvasRenderingContext2D,
  text: string,
  trackingPx: number,
): number {
  if (text.length === 0) return 0;
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    width += ctx.measureText(text[i]).width;
    if (i < text.length - 1) width += trackingPx;
  }
  return width;
}

function drawTrackedText(
  ctx: OffscreenCanvasRenderingContext2D,
  text: string,
  startX: number,
  baselineY: number,
  trackingPx: number,
): void {
  let x = startX;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    ctx.fillText(ch, x, baselineY);
    x += ctx.measureText(ch).width + trackingPx;
  }
}

export function createTextSprites(
  initialDpr: number,
  maxAnisotropy = 4,
): ManagedTextSprites {
  let dpr = Math.max(1.0, Math.min(2, initialDpr));
  const anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  const entries = new Map<THREE.Sprite, SpriteEntry>();

  const renderEntry = (entry: SpriteEntry) => {
    const { text, options, canvas, sprite, texture } = entry;
    const isHud = options.hud !== false;
    const label = isHud ? text.toUpperCase() : text;
    const weight = options.weight ?? 500;
    const color = options.color ?? "#e6dbd0";
    const worldSize = options.size ?? 0.12;
    const hasBg = Boolean(options.background);

    // High-density rasterization so labels stay crisp at 1600x900 and 2560x1440 (cap DPR 2).
    const fontPx = Math.max(44, Math.round(44 * Math.max(1, Math.min(2, dpr))));
    const trackingPx = isHud ? fontPx * TRACKING_EM : 0;
    const padX = hasBg ? Math.round(fontPx * 0.55) : Math.round(fontPx * 0.2);
    const padY = hasBg ? Math.round(fontPx * 0.34) : Math.round(fontPx * 0.24);

    const fontSpec = `${weight} ${fontPx}px "${FONT_FAMILY}", ui-monospace, monospace`;
    const measureCtx = canvas.getContext("2d");
    if (!measureCtx) return;

    measureCtx.font = fontSpec;
    const textWidth = Math.max(1, measureTrackedText(measureCtx, label, trackingPx));
    const width = Math.max(4, Math.ceil(textWidth + padX * 2));
    const height = Math.max(4, Math.ceil(fontPx + padY * 2));

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);

    if (options.background) {
      ctx.fillStyle = options.background;
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = Math.max(1, Math.round(fontPx * 0.04));
      ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
    }

    ctx.font = fontSpec;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;

    const startX = (width - textWidth) * 0.5;
    const midY = height * 0.5 + fontPx * 0.03;
    if (trackingPx > 0) {
      drawTrackedText(ctx, label, startX, midY, trackingPx);
    } else {
      ctx.fillText(label, startX, midY);
    }

    texture.needsUpdate = true;
    const aspect = width / height;
    sprite.scale.set(worldSize * aspect, worldSize, 1);
  };

  const ready = (async () => {
    try {
      const scope = self as unknown as WorkerFontScope;
      if (typeof FontFace !== "undefined" && scope.fonts) {
        const face = new FontFace(FONT_FAMILY, `url(${jetbrainsMonoUrl})`, {
          weight: "100 800",
          style: "normal",
        });
        const loaded = await face.load();
        scope.fonts.add(loaded);
        for (const entry of entries.values()) {
          renderEntry(entry);
        }
      }
    } catch {
      // Fallback to monospace if font fetch or FontFace is unavailable.
    }
  })();

  const make = (text: string, options: TextSpriteOptions = {}): THREE.Sprite => {
    const canvas = new OffscreenCanvas(16, 16);
    const texture = new THREE.CanvasTexture(canvas as unknown as HTMLCanvasElement);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = anisotropy;

    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });

    const sprite = new THREE.Sprite(material);
    const entry: SpriteEntry = { sprite, canvas, texture, text, options: { ...options } };
    entries.set(sprite, entry);
    renderEntry(entry);
    return sprite;
  };

  const dispose = (sprite: THREE.Sprite) => {
    const entry = entries.get(sprite);
    if (entry) {
      entries.delete(sprite);
      entry.texture.dispose();
      entry.sprite.material.dispose();
      return;
    }
    const mat = sprite.material;
    if (mat instanceof THREE.SpriteMaterial) {
      mat.map?.dispose();
      mat.dispose();
    }
  };

  const setDpr = (nextDpr: number) => {
    const clamped = Math.max(1.0, Math.min(2, nextDpr));
    if (Math.abs(clamped - dpr) < 0.25) return;
    dpr = clamped;
    for (const entry of entries.values()) {
      renderEntry(entry);
    }
  };

  const disposeAll = () => {
    for (const entry of entries.values()) {
      entry.texture.dispose();
      entry.sprite.material.dispose();
    }
    entries.clear();
  };

  return { make, dispose, ready, setDpr, disposeAll };
}
