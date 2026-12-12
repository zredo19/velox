import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activeLineIndex, parseLrc } from "../src/lib/lyrics.ts";

describe("parseLrc", () => {
  it("parses standard [mm:ss.xx] lines, ignores metadata tags, and sorts chronologically", () => {
    const lrc = [
      "\uFEFF[ar:Daft Punk]",
      "[ti:Instant Crush]",
      "[al:Random Access Memories]",
      "[by:Someone]",
      "[length:05:37]",
      "",
      "[00:15.50]Second line",
      "[00:05.25]First line",
      "[01:02.05]Third line",
      "Line without timestamp should be ignored",
    ].join("\r\n");

    assert.deepEqual(parseLrc(lrc), [
      { timeMs: 5_250, text: "First line" },
      { timeMs: 15_500, text: "Second line" },
      { timeMs: 62_050, text: "Third line" },
    ]);
  });

  it("supports multiple timestamps per line and expands them in sorted order", () => {
    const lrc = [
      "[00:10.00]Verse one",
      "[00:20.00][01:10.50][02:00.00]Chorus line",
      "[00:45.00]Verse two",
    ].join("\n");

    assert.deepEqual(parseLrc(lrc), [
      { timeMs: 10_000, text: "Verse one" },
      { timeMs: 20_000, text: "Chorus line" },
      { timeMs: 45_000, text: "Verse two" },
      { timeMs: 70_500, text: "Chorus line" },
      { timeMs: 120_000, text: "Chorus line" },
    ]);
  });

  it("supports fractional variants (.x, .xx, .xxx, :xx, whole seconds) and strips enhanced word tags", () => {
    const lrc = [
      "[0:01]Whole seconds",
      "[00:02.5]Deciseconds",
      "[00:03.25]Centiseconds",
      "[00:04.125]Milliseconds",
      "[00:05:40]Colon centiseconds",
      "[00:06.00]<00:06.00>Enhanced <00:06.50>words",
    ].join("\n");

    assert.deepEqual(parseLrc(lrc), [
      { timeMs: 1_000, text: "Whole seconds" },
      { timeMs: 2_500, text: "Deciseconds" },
      { timeMs: 3_250, text: "Centiseconds" },
      { timeMs: 4_125, text: "Milliseconds" },
      { timeMs: 5_400, text: "Colon centiseconds" },
      { timeMs: 6_000, text: "Enhanced words" },
    ]);
  });

  it("applies positive and negative [offset:] tags and clamps at zero", () => {
    const earlier = parseLrc("[offset:+500]\n[00:00.30]Intro\n[00:10.00]Main");
    assert.deepEqual(earlier, [
      { timeMs: 0, text: "Intro" },
      { timeMs: 9_500, text: "Main" },
    ]);

    const later = parseLrc("[00:10.00]Main\n[OFFSET:-750]");
    assert.deepEqual(later, [{ timeMs: 10_750, text: "Main" }]);
  });

  it("preserves empty timestamped lines for instrumental breaks", () => {
    const lines = parseLrc("[00:05.00]Line one\n[00:12.00]\n[00:30.00]Line two");
    assert.deepEqual(lines, [
      { timeMs: 5_000, text: "Line one" },
      { timeMs: 12_000, text: "" },
      { timeMs: 30_000, text: "Line two" },
    ]);
  });

  it("returns empty array for empty or metadata-only input", () => {
    assert.deepEqual(parseLrc(""), []);
    assert.deepEqual(parseLrc("[ar:Artist]\n[ti:Song]\n"), []);
  });
});

describe("activeLineIndex", () => {
  const sample = parseLrc(
    [
      "[00:05.00]A",
      "[00:10.00]B",
      "[00:10.00]B2",
      "[00:18.50]C",
      "[00:30.00]D",
    ].join("\n"),
  );

  it("returns -1 when empty, before the first timestamp, or non-finite", () => {
    assert.equal(activeLineIndex([], 1000), -1);
    assert.equal(activeLineIndex(sample, -100), -1);
    assert.equal(activeLineIndex(sample, 0), -1);
    assert.equal(activeLineIndex(sample, 4_999), -1);
    assert.equal(activeLineIndex(sample, Number.NaN), -1);
  });

  it("finds exact boundaries, mid-line positions, duplicate timestamps, and end of track", () => {
    assert.equal(activeLineIndex(sample, 5_000), 0);
    assert.equal(activeLineIndex(sample, 9_999), 0);
    assert.equal(activeLineIndex(sample, 10_000), 2);
    assert.equal(activeLineIndex(sample, 18_499), 2);
    assert.equal(activeLineIndex(sample, 18_500), 3);
    assert.equal(activeLineIndex(sample, 29_999), 3);
    assert.equal(activeLineIndex(sample, 30_000), 4);
    assert.equal(activeLineIndex(sample, 999_999), 4);
  });

  it("matches linear scan across a large timeline", () => {
    const lines = Array.from({ length: 500 }, (_, i) => ({
      timeMs: (i + 1) * 1_250,
      text: `Line ${i}`,
    }));
    const linear = (pos: number) => {
      let best = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].timeMs <= pos) best = i;
        else break;
      }
      return best;
    };

    for (const pos of [0, 1_249, 1_250, 1_251, 250_000, 624_999, 625_000, 700_000]) {
      assert.equal(activeLineIndex(lines, pos), linear(pos));
    }
  });
});
