import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { HudEvent, HudLink, HudSession } from "../src/hud/data/types.ts";
import {
  agentShortTag,
  aggregateAreaSeries,
  avgCacheHitPct,
  avgContextPct,
  buildSessionTitleMap,
  collectFilesAndBranches,
  collectRecentTools,
  extractHandoffs,
  formatAge,
  formatBytesPerSec,
  formatCostUsd,
  formatCpuPct,
  formatDelta,
  formatDuration,
  formatEventLine,
  formatMemoryMb,
  formatMsCompact,
  formatPct,
  formatTokensPerMin,
  formatToolCallSignature,
  medianMs,
  normalizeHeatmapGrid,
  normalizeSeries,
  parseHexRgb,
  pushTickerQueue,
  pushThroughputSample,
  resolveP50TurnMs,
  resolveToolCallsPerMin,
  truncateText,
} from "../src/hud/panels/format.ts";

function makeSession(overrides: Partial<HudSession> = {}): HudSession {
  return {
    id: "s1",
    title: "velox #2",
    agent: "claude",
    state: "working",
    leaderId: null,
    isActive: false,
    workingForMs: 0,
    lastAction: null,
    taskTitle: null,
    bytesPerSec: 0,
    memoryMb: null,
    model: null,
    contextTokens: null,
    contextPct: null,
    tokensOutPerMin: null,
    history: [],
    ...overrides,
  };
}

describe("hud panel formatting", () => {
  it("formats token rate, throughput, memory, cpu, pct, and cost cleanly", () => {
    assert.equal(formatTokensPerMin(null), "—");
    assert.equal(formatTokensPerMin(0), "0");
    assert.equal(formatTokensPerMin(842), "842");
    assert.equal(formatTokensPerMin(4420), "4.4K");
    assert.equal(formatTokensPerMin(12_400), "12K");
    assert.equal(formatTokensPerMin(1_250_000), "1.3M");

    assert.equal(formatBytesPerSec(0), "0 B/S");
    assert.equal(formatBytesPerSec(512), "512 B/S");
    assert.equal(formatBytesPerSec(1536), "1.5 KB/S");
    assert.equal(formatBytesPerSec(2 * 1024 * 1024), "2.0 MB/S");

    assert.equal(formatPct(null), "—");
    assert.equal(formatPct(0.586), "59%");
    assert.equal(formatPct(1.4), "100%");
    assert.equal(formatPct(-0.2), "0%");

    assert.equal(formatMemoryMb(null), "—");
    assert.equal(formatMemoryMb(642), "642M");
    assert.equal(formatMemoryMb(2048), "2.0G");

    assert.equal(formatCpuPct(null), "—");
    assert.equal(formatCpuPct(48.6), "49%");
    assert.equal(formatCpuPct(140), "100%");

    assert.equal(formatCostUsd(null), "—");
    assert.equal(formatCostUsd(6.84), "≈$6.84");
    assert.equal(formatCostUsd(128.7), "≈$129");
  });

  it("formats durations, ages, truncation, and agent tags", () => {
    assert.equal(formatDuration(0), "0:00");
    assert.equal(formatDuration(8400), "0:08");
    assert.equal(formatDuration(134_000), "2:14");
    assert.equal(formatDuration(3_922_000), "1:05:22");

    assert.equal(formatAge(10_000, 10_500), "NOW");
    assert.equal(formatAge(10_000, 24_000), "14S");
    assert.equal(formatAge(0, 180_000), "3M");
    assert.equal(formatAge(0, 7_200_000), "2H");

    assert.equal(truncateText("Edit hub.rs", 20), "Edit hub.rs");
    assert.equal(truncateText("Bash: cargo test --workspace", 12), "Bash: cargo…");
    assert.equal(agentShortTag("claude"), "CLD");
    assert.equal(agentShortTag("opencode"), "OC");
    assert.equal(agentShortTag("shell"), "SH");
  });

  it("computes mean context pct across non-null sessions only", () => {
    assert.equal(avgContextPct([makeSession({ contextPct: null })]), null);
    const avg = avgContextPct([
      makeSession({ id: "a", contextPct: 0.2 }),
      makeSession({ id: "b", contextPct: null }),
      makeSession({ id: "c", contextPct: 0.6 }),
    ]);
    assert.ok(avg !== null && Math.abs(avg - 0.4) < 1e-9);
  });

  it("parses hex colors with fallback", () => {
    assert.deepEqual(parseHexRgb("#7cf7d4"), [124, 247, 212]);
    assert.deepEqual(parseHexRgb("#f0a"), [255, 0, 170]);
    assert.deepEqual(parseHexRgb("invalid", [1, 2, 3]), [1, 2, 3]);
  });
});

describe("hud heatmap normalisation", () => {
  it("right-aligns short history, trims long history, and clamps into [0, 1]", () => {
    const grid = normalizeHeatmapGrid(
      [
        makeSession({ id: "a", history: [-0.4, 0.5, 1.8] }),
        makeSession({ id: "b", history: [0.1, 0.2, 0.3, 0.4, 0.5, Number.NaN] }),
      ],
      4,
    );
    assert.equal(grid.rows, 2);
    assert.equal(grid.cols, 4);
    assert.deepEqual(grid.cells, [
      0, 0, 0.5, 1,
      0.3, 0.4, 0.5, 0,
    ]);
  });

  it("handles an empty session list", () => {
    const grid = normalizeHeatmapGrid([], 60);
    assert.equal(grid.rows, 0);
    assert.equal(grid.cols, 60);
    assert.deepEqual(grid.cells, []);
  });
});

describe("hud throughput series", () => {
  it("bounds rolling throughput samples and normalizes ratios against the peak", () => {
    let ring: number[] = [];
    ring = pushThroughputSample(ring, 100, 3);
    ring = pushThroughputSample(ring, 200, 3);
    ring = pushThroughputSample(ring, -50, 3);
    ring = pushThroughputSample(ring, 400, 3);
    assert.deepEqual(ring, [200, 0, 400]);

    const norm = normalizeSeries(ring);
    assert.equal(norm.peak, 400);
    assert.deepEqual(norm.ratios, [0.5, 0, 1]);

    const zero = normalizeSeries([0, 0]);
    assert.equal(zero.peak, 0);
    assert.deepEqual(zero.ratios, [0, 0]);
  });
});

describe("hud ticker queue, handoffs, and event formatting", () => {
  const titles = buildSessionTitleMap([
    makeSession({ id: "v2", title: "velox #2" }),
    makeSession({ id: "v8", title: "velox #8" }),
  ]);

  it("keeps only action events, skips adjacent duplicates, and caps queue length", () => {
    const events: HudEvent[] = [
      { kind: "turn-start", sessionId: "v2", at: 1 },
      { kind: "action", sessionId: "v2", at: 2, text: "Read App.tsx" },
      { kind: "action", sessionId: "v2", at: 3, text: "Read App.tsx" },
      { kind: "message", from: "v2", to: "v8", at: 4, preview: "T6 assigned" },
      { kind: "action", sessionId: "v8", at: 5, text: "Edit hud.css" },
      { kind: "action", sessionId: "v8", at: 6, text: "Write format.ts" },
    ];
    const q = pushTickerQueue([], events, titles, 2);
    assert.equal(q.length, 2);
    assert.equal(q[0].actor, "velox #8");
    assert.equal(q[0].text, "Edit hud.css");
    assert.equal(q[1].text, "Write format.ts");
  });

  it("prefers recent message events for handoffs and falls back to graph links", () => {
    const links: HudLink[] = [
      { from: "v2", to: "v8", delivered: 5, failed: 1, lastAt: 100 },
    ];
    const fallback = extractHandoffs([], links, titles, 4);
    assert.equal(fallback.length, 1);
    assert.equal(fallback[0].fromLabel, "velox #2");
    assert.equal(fallback[0].toLabel, "velox #8");
    assert.equal(fallback[0].failed, true);
    assert.equal(fallback[0].preview, "5 SENT · 1 FAIL");

    const withMsg = extractHandoffs(
      [{ kind: "message", from: "v2", to: "v8", at: 200, preview: "Check TopStrip" }],
      links,
      titles,
      4,
    );
    assert.equal(withMsg.length, 1);
    assert.equal(withMsg[0].preview, "Check TopStrip");
    assert.equal(withMsg[0].failed, false);
  });

  it("formats events with kind-specific tags and tones", () => {
    const done = formatEventLine(
      { kind: "turn-complete", sessionId: "v8", at: 10, durationMs: 65_000 },
      titles,
    );
    assert.equal(done.tag, "DONE");
    assert.equal(done.tone, "good");
    assert.equal(done.actor, "velox #8");
    assert.equal(done.text, "TURN COMPLETE · 1:05");

    const blocked = formatEventLine({ kind: "blocked", sessionId: "v2", at: 11 }, titles);
    assert.equal(blocked.tag, "BLOCK");
    assert.equal(blocked.tone, "warn");
  });
});

describe("hud round 2 helpers", () => {
  it("formats compact durations and percentage deltas", () => {
    assert.equal(formatMsCompact(null), "—");
    assert.equal(formatMsCompact(420), "420MS");
    assert.equal(formatMsCompact(2450), "2.5S");
    assert.equal(formatMsCompact(72_000), "1M12S");
    assert.equal(formatMsCompact(60_000), "1M");

    assert.deepEqual(formatDelta(104, 100), { text: "+4.0%", tone: "up" });
    assert.deepEqual(formatDelta(90, 100), { text: "-10.0%", tone: "down" });
    assert.deepEqual(formatDelta(100, 100), { text: "0.0%", tone: "flat" });
    assert.deepEqual(formatDelta(50, null), { text: "0.0%", tone: "flat" });
  });

  it("computes median turn duration, cache hit, and tool calls/min with fallbacks", () => {
    assert.equal(medianMs([]), null);
    assert.equal(medianMs([500, 100, 300]), 300);
    assert.equal(medianMs([100, 200, 300, 400]), 250);

    const signals = {
      at: 100_000,
      sessions: [
        makeSession({
          id: "a",
          cacheHitPct: 0.8,
          turnMs: [1000, 3000],
          recentTools: [
            { name: "Read", target: "a.ts", at: 90_000 },
            { name: "Edit", target: "b.ts", at: 20_000 },
          ],
        }),
        makeSession({
          id: "b",
          cacheHitPct: 0.6,
          turnMs: [5000],
          recentTools: [{ name: "Bash", target: "cargo test", at: 95_000 }],
        }),
      ],
      links: [],
      counts: { working: 2, blocked: 0, idle: 0, sleeping: 0, total: 2 },
      totals: {
        tokensOutPerMin: 1000,
        bytesPerSec: 1000,
        memoryMb: 512,
        cpuPct: 40,
        mcpInFlight: 1,
        quotaPct: 0.5,
        costUsd: 2.5,
        turnsToday: 10,
      },
      music: { playing: false, palette: null },
    };

    const cache = avgCacheHitPct(signals);
    assert.ok(cache !== null && Math.abs(cache - 0.7) < 1e-9);
    assert.equal(resolveP50TurnMs(signals), 3000);
    assert.equal(resolveToolCallsPerMin(signals), 2);
  });

  it("merges recentTools newest-first and falls back to lastAction", () => {
    const withTools = collectRecentTools(
      [
        makeSession({
          id: "a",
          title: "v2",
          recentTools: [{ name: "Read", target: "App.tsx", at: 10 }],
        }),
        makeSession({
          id: "b",
          title: "v8",
          recentTools: [{ name: "Edit", target: "hud.css", at: 20 }],
        }),
      ],
      5,
    );
    assert.equal(withTools.length, 2);
    assert.equal(withTools[0].actor, "v8");
    assert.equal(formatToolCallSignature(withTools[0]), 'Edit("hud.css")');

    const fallback = collectRecentTools([makeSession({ id: "c", lastAction: "Bash: cargo test" })], 5, 5000);
    assert.equal(fallback.length, 1);
    assert.equal(fallback[0].name, "Bash");
    assert.equal(fallback[0].target, "cargo test");
  });

  it("aggregates area series and deduplicates branches/models/files", () => {
    const area = aggregateAreaSeries(
      [
        makeSession({ id: "a", state: "working", tokensHistory: [100, 300, 200] }),
        makeSession({ id: "b", state: "blocked", tokensHistory: [0, 100, 0] }),
      ],
      4,
    );
    assert.equal(area.peakTokens, 400);
    assert.deepEqual(area.primary, [0, 0.25, 1, 0.5]);
    assert.deepEqual(area.blocked, [0, 0, 0.25, 0]);

    const meta = collectFilesAndBranches(
      [
        makeSession({ id: "a", branch: "feat/hud-mode", model: "claude-opus-4-6", filesTouched: ["a.ts", "b.ts"] }),
        makeSession({ id: "b", branch: "feat/hud-mode", model: "claude-opus-4-6", filesTouched: ["b.ts", "c.ts"] }),
      ],
      10,
    );
    assert.equal(meta.filter((x) => x.kind === "branch").length, 1);
    assert.equal(meta.filter((x) => x.kind === "model").length, 1);
    assert.deepEqual(
      meta.filter((x) => x.kind === "file").map((x) => x.label),
      ["a.ts", "b.ts", "c.ts"],
    );
  });
});
