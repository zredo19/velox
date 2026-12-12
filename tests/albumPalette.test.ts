import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  contrastRatio,
  extractAlbumPalette,
  hexToRgb,
  paletteBackdrop,
  readableAccent,
} from "../src/lib/albumPalette.ts";

const HEX_RE = /^#[0-9a-f]{6}$/;

/** Builds an RGBA buffer from weighted `[r, g, b, a?, weight]` bands. */
function makeRgba(
  bands: readonly { rgb: [number, number, number]; alpha?: number; count: number }[],
): Uint8ClampedArray {
  const total = bands.reduce((acc, b) => acc + b.count, 0);
  const buf = new Uint8ClampedArray(total * 4);
  let offset = 0;
  for (const band of bands) {
    const [r, g, b] = band.rgb;
    const a = band.alpha ?? 255;
    for (let i = 0; i < band.count; i++) {
      buf[offset++] = r;
      buf[offset++] = g;
      buf[offset++] = b;
      buf[offset++] = a;
    }
  }
  return buf;
}

function dist(hexA: string, hexB: string): number {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

describe("extractAlbumPalette", () => {
  it("returns empty for empty or fully transparent buffers", () => {
    assert.deepEqual(extractAlbumPalette(new Uint8ClampedArray(0)), []);
    const clear = makeRgba([{ rgb: [200, 50, 50], alpha: 0, count: 64 }]);
    assert.deepEqual(extractAlbumPalette(clear), []);
  });

  it("extracts 3 to 5 hex colors with the dominant color first", () => {
    const buf = makeRgba([
      { rgb: [215, 48, 62], count: 2200 }, // dominant crimson
      { rgb: [38, 118, 224], count: 1000 }, // cobalt blue
      { rgb: [236, 178, 42], count: 600 }, // warm gold
      { rgb: [44, 186, 134], count: 296 }, // emerald
    ]);

    const palette = extractAlbumPalette(buf);
    assert.ok(palette.length >= 3 && palette.length <= 5, `got ${palette.length} colors`);
    for (const hex of palette) {
      assert.match(hex, HEX_RE);
    }
    assert.ok(dist(palette[0], "#d7303e") < 12, `expected dominant crimson first, got ${palette[0]}`);
    assert.ok(palette.some((c) => dist(c, "#2676e0") < 16), "should include cobalt blue");
    assert.ok(palette.some((c) => dist(c, "#ecb22a") < 16), "should include warm gold");
  });

  it("discards near-black, near-white, and desaturated grays when chromatic colors exist", () => {
    const buf = makeRgba([
      { rgb: [8, 8, 10], count: 2400 }, // near-black background
      { rgb: [248, 248, 250], count: 700 }, // near-white text
      { rgb: [128, 130, 132], count: 500 }, // flat gray
      { rgb: [224, 52, 168], count: 320 }, // vivid magenta (dominant chromatic)
      { rgb: [34, 196, 222], count: 176 }, // vivid cyan
    ]);

    const palette = extractAlbumPalette(buf);
    assert.ok(palette.length >= 3 && palette.length <= 5);
    assert.ok(dist(palette[0], "#e034a8") < 16, `expected magenta dominant, got ${palette[0]}`);
    assert.ok(palette.some((c) => dist(c, "#22c4de") < 16), "should include cyan accent");
    for (const hex of palette) {
      assert.ok(dist(hex, "#08080a") > 40, `near-black leaked into palette: ${hex}`);
      assert.ok(dist(hex, "#f8f8fa") > 40, `near-white leaked into palette: ${hex}`);
    }
  });

  it("falls back cleanly on monochrome grayscale covers", () => {
    const buf = makeRgba([
      { rgb: [45, 45, 45], count: 1500 },
      { rgb: [120, 120, 120], count: 1500 },
      { rgb: [200, 200, 200], count: 1096 },
    ]);

    const palette = extractAlbumPalette(buf);
    assert.ok(palette.length >= 3 && palette.length <= 5);
    for (const hex of palette) assert.match(hex, HEX_RE);
  });

  it("pads solid single-color covers to 3 distinct colors with dominant color first", () => {
    const buf = makeRgba([{ rgb: [48, 144, 220], count: 4096 }]);
    const palette = extractAlbumPalette(buf);
    assert.equal(palette.length, 3);
    assert.equal(palette[0], "#3090dc");
    assert.equal(new Set(palette).size, 3);
  });

  it("clamps maxColors to the 3..5 contract range", () => {
    const buf = makeRgba([
      { rgb: [220, 40, 40], count: 800 },
      { rgb: [40, 200, 60], count: 700 },
      { rgb: [40, 90, 220], count: 600 },
      { rgb: [230, 190, 30], count: 500 },
      { rgb: [190, 45, 210], count: 400 },
      { rgb: [40, 200, 200], count: 300 },
    ]);
    assert.equal(extractAlbumPalette(buf, { maxColors: 1 }).length, 3);
    assert.equal(extractAlbumPalette(buf, { maxColors: 3 }).length, 3);
    assert.equal(extractAlbumPalette(buf, { maxColors: 4 }).length, 4);
    assert.equal(extractAlbumPalette(buf, { maxColors: 9 }).length, 5);
  });
});

describe("readableAccent and paletteBackdrop", () => {
  it("guarantees AA+ contrast on dark and light panel surfaces for extreme colors", () => {
    const extremes = ["#0a0f3c", "#1a237e", "#fff59d", "#ffffff", "#000000", "#e53935", "#26c6da"];
    for (const hex of extremes) {
      const darkAccent = readableAccent(hex, "dark");
      const lightAccent = readableAccent(hex, "light");
      assert.match(darkAccent, HEX_RE);
      assert.match(lightAccent, HEX_RE);
      assert.ok(
        contrastRatio(darkAccent, "#1e2230") >= 4.9,
        `dark contrast too low for ${hex} -> ${darkAccent}`,
      );
      assert.ok(
        contrastRatio(lightAccent, "#c3d2e5") >= 4.9,
        `light contrast too low for ${hex} -> ${lightAccent}`,
      );
    }
  });

  it("builds CSS backdrop gradients or returns null when no palette exists", () => {
    assert.equal(paletteBackdrop(null, "dark"), null);
    assert.equal(paletteBackdrop([], "light"), null);
    const bg = paletteBackdrop(["#d7303e", "#2676e0", "#ecb22a"], "dark");
    assert.ok(bg && bg.includes("radial-gradient") && bg.includes("linear-gradient"));
  });
});
