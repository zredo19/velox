/**
 * Browser-side album cover pixel reader with URL caching and a Tauri backend fallback
 * when loading the cover image directly onto a canvas is blocked or tainted by CORS.
 */
import { extractAlbumPalette } from "./albumPalette";
import { spotifyApi, spotifyAvailable } from "./spotify";

const SAMPLE_SIZE = 64;
const LOAD_TIMEOUT_MS = 12_000;
const MAX_CACHE_ENTRIES = 128;

const paletteCache = new Map<string, readonly string[]>();
const inFlight = new Map<string, Promise<readonly string[] | null>>();

function loadImage(src: string, useCors: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Cover image timed out"));
    }, LOAD_TIMEOUT_MS);

    img.decoding = "async";
    if (useCors) img.crossOrigin = "anonymous";
    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(new Error("Cover image failed to load"));
    };
    img.src = src;
  });
}

function readPixels(img: HTMLImageElement): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  // Throws SecurityError when the canvas is tainted by a non-CORS image.
  return ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
}

async function extractDirect(url: string): Promise<readonly string[] | null> {
  const img = await loadImage(url, !url.startsWith("data:"));
  const pixels = readPixels(img);
  const palette = extractAlbumPalette(pixels);
  return palette.length > 0 ? palette : null;
}

async function extractViaBackend(url: string): Promise<readonly string[] | null> {
  if (!spotifyAvailable) return null;
  const dataUrl = await spotifyApi.coverDataUrl(url);
  const img = await loadImage(dataUrl, false);
  const pixels = readPixels(img);
  const palette = extractAlbumPalette(pixels);
  return palette.length > 0 ? palette : null;
}

function remember(url: string, palette: readonly string[]) {
  if (paletteCache.size >= MAX_CACHE_ENTRIES && !paletteCache.has(url)) {
    const oldest = paletteCache.keys().next().value;
    if (oldest !== undefined) paletteCache.delete(oldest);
  }
  paletteCache.set(url, palette);
}

/** Synchronous cache lookup; returns `undefined` when not cached yet. */
export function getCachedAlbumPalette(url: string): readonly string[] | undefined {
  return paletteCache.get(url);
}

/**
 * Extracts and caches the 3..5 dominant `#rrggbb` colors for an album cover URL.
 * Falls back to the Rust `spotify_cover_data_url` command if CORS taints the canvas.
 */
export function loadAlbumPalette(url: string): Promise<readonly string[] | null> {
  if (typeof document === "undefined" || !url) return Promise.resolve(null);
  const cached = paletteCache.get(url);
  if (cached) return Promise.resolve(cached);
  const pending = inFlight.get(url);
  if (pending) return pending;

  const task = (async () => {
    try {
      const palette = await extractDirect(url);
      if (palette) {
        remember(url, palette);
        return palette;
      }
    } catch {
      // CORS error or SecurityError on tainted canvas: fall back to backend fetch.
    }
    if (!url.startsWith("data:")) {
      try {
        const palette = await extractViaBackend(url);
        if (palette) {
          remember(url, palette);
          return palette;
        }
      } catch {
        // Offline or unsupported host: leave uncached so a later play can retry.
      }
    }
    return null;
  })().finally(() => {
    inFlight.delete(url);
  });

  inFlight.set(url, task);
  return task;
}
