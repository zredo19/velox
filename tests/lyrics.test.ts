import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  activeLineAtTime,
  activeLineIndex,
  computeCenteredScrollTop,
  interpolatedPositionMs,
  parseLrc,
} from "../src/lib/lyrics.ts";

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

describe("interpolatedPositionMs & activeLineAtTime", () => {
  const losBunkersLrc = [
    "[00:32.03] No calculé mis intenciones",
    "[00:37.69] No estaba listo para hablar",
    "[00:42.93] Me di el permiso de hasta fracasar",
    "[00:48.30] Con tal de nunca más mirar atrás",
    "[00:54.12] ¿Y quién va a reponer lo muerto de esta habitación?",
    "[01:04.73] ¿Y quién va a sostener los miedos entre tú y yo?",
    "[01:14.18] Si estás pensando mal de mí",
    "[01:19.47] Manténlo bien guardado para ti",
    "[01:24.85] Si estás pensando mal de mí",
    "[01:29.99] Al menos no lo vuelvas a decir",
    "[01:36.23] Me declaraste incompetente",
    "[01:41.77] Un aspirante a conseguir",
    "[01:47.06] El galardón de la felicidad",
    "[02:40.31] ",
    "[03:02.11] ¿Y quién va a despertar los miedos entre tú y yo?",
  ].join("\n");

  it("advances active line smoothly as interpolated playback time moves forward", () => {
    const lines = parseLrc(losBunkersLrc);
    const t0 = 1_700_000_000_000;
    const clock = { playing: true, positionMs: 30_000, positionAt: t0, durationMs: 266_000 };

    // Before first line (0:30)
    assert.equal(activeLineAtTime(lines, clock, t0), -1);
    // Line 0 at 0:35
    assert.equal(activeLineAtTime(lines, clock, t0 + 5_000), 0);
    assert.equal(lines[0].text, "No calculé mis intenciones");
    // At 1:45 (105,000 ms) — exact moment from the bug report — must be line 11, not stuck at 0
    const idxAt145 = activeLineAtTime(lines, clock, t0 + 75_000);
    assert.equal(idxAt145, 11);
    assert.equal(lines[idxAt145].text, "Un aspirante a conseguir");
    // Advances to line 12 at 1:48
    assert.equal(activeLineAtTime(lines, clock, t0 + 78_000), 12);
    // Hits instrumental break at 2:45
    assert.equal(activeLineAtTime(lines, clock, t0 + 135_000), 13);
    assert.equal(lines[13].text, "");
    // Resumes vocals at 3:05
    assert.equal(activeLineAtTime(lines, clock, t0 + 155_000), 14);
  });

  it("freezes position when paused, clamps to duration, and ignores uninitialized positionAt", () => {
    const t0 = 1_700_000_000_000;
    assert.equal(
      interpolatedPositionMs({ playing: false, positionMs: 45_000, positionAt: t0, durationMs: 200_000 }, t0 + 30_000),
      45_000,
    );
    assert.equal(
      interpolatedPositionMs({ playing: true, positionMs: 190_000, positionAt: t0, durationMs: 200_000 }, t0 + 50_000),
      200_000,
    );
    // Uninitialized positionAt = 0 must not jump to durationMs
    assert.equal(
      interpolatedPositionMs({ playing: true, positionMs: 12_000, positionAt: 0, durationMs: 200_000 }, t0),
      12_000,
    );
  });
});

describe("computeCenteredScrollTop", () => {
  it("centers a mid-song row vertically and clamps top and bottom bounds", () => {
    const containerTop = 200;
    const containerHeight = 360;
    const scrollHeight = 1_240;

    // Row 11 sits at content Y = 480 (height 36); at scrollTop = 0 its viewport top is 200 + 480.
    const centered = computeCenteredScrollTop({
      containerTop,
      containerHeight,
      scrollTop: 0,
      scrollHeight,
      rowTop: containerTop + 480,
      rowHeight: 36,
    });
    assert.equal(centered, 318); // 480 - (360 - 36) / 2

    // Row 0 near top clamps to 0.
    assert.equal(
      computeCenteredScrollTop({
        containerTop,
        containerHeight,
        scrollTop: 0,
        scrollHeight,
        rowTop: containerTop + 48,
        rowHeight: 36,
      }),
      0,
    );

    // Last row near bottom clamps to maxScroll = scrollHeight - containerHeight = 880.
    assert.equal(
      computeCenteredScrollTop({
        containerTop,
        containerHeight,
        scrollTop: 0,
        scrollHeight,
        rowTop: containerTop + 1_150,
        rowHeight: 36,
      }),
      880,
    );
  });

  it("re-centers the active row from any manually scrolled position (Follow lyrics button)", () => {
    const containerTop = 200;
    const containerHeight = 360;
    const scrollHeight = 1_240;
    const rowContentY = 480;
    const rowHeight = 36;

    // User scrolled way down to scrollTop = 760, pushing row 11 above the viewport (rowTop < containerTop).
    const scrolledDown = 760;
    const targetFromBelow = computeCenteredScrollTop({
      containerTop,
      containerHeight,
      scrollTop: scrolledDown,
      scrollHeight,
      rowTop: containerTop + (rowContentY - scrolledDown),
      rowHeight,
    });
    assert.equal(targetFromBelow, 318);

    // User scrolled up to top (scrollTop = 0) -> same target.
    const targetFromAbove = computeCenteredScrollTop({
      containerTop,
      containerHeight,
      scrollTop: 0,
      scrollHeight,
      rowTop: containerTop + rowContentY,
      rowHeight,
    });
    assert.equal(targetFromAbove, 318);
  });

  it("returns 0 when content fits without vertical overflow", () => {
    assert.equal(
      computeCenteredScrollTop({
        containerTop: 200,
        containerHeight: 360,
        scrollTop: 0,
        scrollHeight: 200,
        rowTop: 248,
        rowHeight: 36,
      }),
      0,
    );
  });
});

describe("SpotifyPanel lyrics layout invariants", () => {
  it("resets inherited header whitespace-nowrap and stacks lyric buttons vertically without horizontal overflow", () => {
    // FlowPanel mounts inside TitleBar's <header class="... whitespace-nowrap">.
    // Without whitespace-normal + block/flex-col + overflow-x-hidden, all inline-block <button>
    // lyric rows line up horizontally on one row and break vertical scroll & Follow lyrics.
    const src = readFileSync(new URL("../src/components/SpotifyPanel.tsx", import.meta.url), "utf8");
    const lyricsStart = src.indexOf("function LyricsView(");
    const lyricsEnd = src.indexOf("type Tab =", lyricsStart);
    assert.ok(lyricsStart > 0 && lyricsEnd > lyricsStart, "LyricsView should exist");
    const body = src.slice(lyricsStart, lyricsEnd);

    assert.match(body, /overflow-y-auto overflow-x-hidden whitespace-normal/);
    assert.match(body, /flex flex-col gap-1/);
    assert.match(body, /block w-full shrink-0 text-left whitespace-normal break-words/);
  });
});
