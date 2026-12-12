import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createEmptyDailyStatsState,
  DAILY_STATS_RETENTION_DAYS,
  deserializeDailyStats,
  getDayStats,
  getRecentDays,
  localDayKey,
  MAX_RECOVERY_GAP_MS,
  projectDailyStats,
  reduceDailyStats,
  serializeDailyStats,
  splitByLocalDay,
} from "../src/lib/dailyStats.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;

function localTime(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

describe("dailyStats reducer", () => {
  it("tracks working agent sum, peak concurrency, unique sessions, and blocked transitions", () => {
    const t0 = localTime(2026, 12, 11, 10, 0);
    let s = createEmptyDailyStatsState();

    // Two sessions appear: s1 starts working, s2 starts idle.
    s = reduceDailyStats(s, {
      type: "agents",
      agents: { s1: "working", s2: "idle" },
      now: t0,
    });

    // 10 min later: s2 starts working too (peak becomes 2).
    s = reduceDailyStats(s, {
      type: "agents",
      agents: { s1: "working", s2: "working" },
      now: t0 + 10 * MIN,
    });

    // 15 min later: s1 becomes blocked, s2 stays working (2 agents × 15 min = 30 min added).
    s = reduceDailyStats(s, {
      type: "agents",
      agents: { s1: "blocked", s2: "working" },
      now: t0 + 25 * MIN,
    });

    // 5 min later: s3 joins idle while s1 stays blocked (must NOT double-count blocked for s1).
    s = reduceDailyStats(s, {
      type: "agents",
      agents: { s1: "blocked", s2: "working", s3: "idle" },
      now: t0 + 30 * MIN,
    });

    // 5 min later: s1 goes back to working, then blocked again; s2 finishes.
    s = reduceDailyStats(s, {
      type: "agents",
      agents: { s1: "working", s2: "idle", s3: null },
      now: t0 + 35 * MIN,
    });
    s = reduceDailyStats(s, {
      type: "agents",
      agents: { s1: "blocked", s2: "idle", s3: null },
      now: t0 + 40 * MIN,
    });

    const today = getDayStats(s, localDayKey(t0));
    // Working ms: [0..10]=1*10m + [10..25]=2*15m + [25..35]=1*10m + [35..40]=1*5m = 55 min
    assert.equal(today.agentWorkingMs, 55 * MIN);
    assert.equal(today.peakConcurrent, 2);
    assert.equal(today.sessionsOpened, 3);
    assert.equal(today.blockedCount, 2);
  });

  it("ignores null session entries when counting opened sessions on a new day", () => {
    const day1 = localTime(2026, 12, 10, 18, 0);
    const day2 = localTime(2026, 12, 11, 9, 0);
    let s = createEmptyDailyStatsState();

    s = reduceDailyStats(s, { type: "agents", agents: { s1: "idle" }, now: day1 });
    s = reduceDailyStats(s, { type: "agents", agents: { s1: null }, now: day1 + 5 * MIN });

    // On day 2, closed s1 still lingers as null in the activity map while s2 opens.
    s = reduceDailyStats(s, { type: "agents", agents: { s1: null, s2: "working" }, now: day2 });

    assert.equal(getDayStats(s, localDayKey(day1)).sessionsOpened, 1);
    assert.equal(getDayStats(s, localDayKey(day2)).sessionsOpened, 1);
  });

  it("tracks Flow focus and music independently", () => {
    const t0 = localTime(2026, 12, 11, 14, 0);
    let s = createEmptyDailyStatsState();

    s = reduceDailyStats(s, { type: "focus", active: true, now: t0 });
    s = reduceDailyStats(s, { type: "music", playing: true, now: t0 + 10 * MIN });
    s = reduceDailyStats(s, { type: "focus", active: false, now: t0 + 30 * MIN });
    s = reduceDailyStats(s, { type: "music", playing: false, now: t0 + 45 * MIN });

    const today = getDayStats(s, localDayKey(t0));
    assert.equal(today.flowFocusMs, 30 * MIN);
    assert.equal(today.musicMs, 35 * MIN);
  });

  it("splits spans crossing local midnight between both days", () => {
    const start = localTime(2026, 12, 11, 23, 45);
    const end = localTime(2026, 12, 12, 0, 20);

    const segments = splitByLocalDay(start, end);
    assert.deepEqual(segments, [
      { dayKey: "2026-12-11", ms: 15 * MIN },
      { dayKey: "2026-12-12", ms: 20 * MIN },
    ]);

    let s = createEmptyDailyStatsState();
    s = reduceDailyStats(s, {
      type: "agents",
      agents: { a1: "working", a2: "working" },
      now: start,
    });
    s = reduceDailyStats(s, { type: "focus", active: true, now: start });
    s = reduceDailyStats(s, { type: "music", playing: true, now: start });

    // All stop after midnight.
    s = reduceDailyStats(s, {
      type: "agents",
      agents: { a1: "idle", a2: "idle" },
      now: end,
    });
    s = reduceDailyStats(s, { type: "focus", active: false, now: end });
    s = reduceDailyStats(s, { type: "music", playing: false, now: end });

    const day1 = getDayStats(s, "2026-12-11");
    const day2 = getDayStats(s, "2026-12-12");

    assert.equal(day1.agentWorkingMs, 2 * 15 * MIN);
    assert.equal(day1.peakConcurrent, 2);
    assert.equal(day1.flowFocusMs, 15 * MIN);
    assert.equal(day1.musicMs, 15 * MIN);

    assert.equal(day2.agentWorkingMs, 2 * 20 * MIN);
    assert.equal(day2.peakConcurrent, 2);
    assert.equal(day2.flowFocusMs, 20 * MIN);
    assert.equal(day2.musicMs, 20 * MIN);
  });

  it("cuts open spans on clean close so reopening hours later accrues zero phantom time", () => {
    const start = localTime(2026, 12, 11, 18, 0);
    const closeAt = start + 20 * MIN;
    const reopenAt = localTime(2026, 12, 12, 9, 0);

    let s = createEmptyDailyStatsState();
    s = reduceDailyStats(s, { type: "agents", agents: { a1: "working" }, now: start });
    s = reduceDailyStats(s, { type: "focus", active: true, now: start });
    s = reduceDailyStats(s, { type: "music", playing: true, now: start });

    // Clean shutdown via beforeunload.
    s = reduceDailyStats(s, { type: "close", now: closeAt });
    const raw = serializeDailyStats(s);

    // Next morning restart.
    const restored = deserializeDailyStats(raw, reopenAt);
    const afterTick = projectDailyStats(restored, reopenAt + 10 * MIN);

    assert.equal(getDayStats(afterTick, "2026-12-11").agentWorkingMs, 20 * MIN);
    assert.equal(getDayStats(afterTick, "2026-12-11").flowFocusMs, 20 * MIN);
    assert.equal(getDayStats(afterTick, "2026-12-11").musicMs, 20 * MIN);
    assert.equal(getDayStats(afterTick, "2026-12-12").agentWorkingMs, 0);
    assert.equal(getDayStats(afterTick, "2026-12-12").flowFocusMs, 0);
    assert.equal(getDayStats(afterTick, "2026-12-12").musicMs, 0);
  });

  it("caps recovered spans on unclean crash/kill when Velox reopens much later", () => {
    const start = localTime(2026, 12, 11, 18, 0);
    const lastFlush = start + 10 * MIN;
    const reopenNextDay = localTime(2026, 12, 12, 9, 0);

    let s = createEmptyDailyStatsState();
    s = reduceDailyStats(s, { type: "agents", agents: { a1: "working", a2: "working" }, now: start });
    s = reduceDailyStats(s, { type: "music", playing: true, now: start });
    s = reduceDailyStats(s, { type: "tick", now: lastFlush });

    // Persisted without calling "close" (simulates crash or process kill).
    const raw = serializeDailyStats(s);
    const restored = deserializeDailyStats(raw, reopenNextDay);

    const day1 = getDayStats(restored, "2026-12-11");
    const day2 = getDayStats(restored, "2026-12-12");

    // 10 min before flush + capped MAX_RECOVERY_GAP_MS (5 min) after flush, never 15 hours!
    assert.equal(day1.agentWorkingMs, 2 * (10 * MIN + MAX_RECOVERY_GAP_MS));
    assert.equal(day1.musicMs, 10 * MIN + MAX_RECOVERY_GAP_MS);
    assert.equal(day2.agentWorkingMs, 0);
    assert.equal(day2.musicMs, 0);
    // Recovered state starts with no active open spans.
    assert.equal(restored.lastTickAt, null);
  });

  it("bounds live sleep gaps when maxElapsedMs is supplied", () => {
    const start = localTime(2026, 12, 11, 12, 0);
    let s = createEmptyDailyStatsState();
    s = reduceDailyStats(s, { type: "agents", agents: { a1: "working" }, now: start });

    // Simulate laptop waking after 6 hours of sleep.
    s = reduceDailyStats(s, {
      type: "tick",
      now: start + 6 * HOUR,
      maxElapsedMs: MAX_RECOVERY_GAP_MS,
    });

    assert.equal(getDayStats(s, "2026-12-11").agentWorkingMs, MAX_RECOVERY_GAP_MS);
  });

  it("retains only the last 30 days", () => {
    let s = createEmptyDailyStatsState();
    // Populate 35 consecutive days starting 2026-11-07 through 2026-12-11.
    const firstDay = localTime(2026, 11, 7, 10, 0);
    for (let i = 0; i < 35; i += 1) {
      const t = new Date(2026, 10, 7 + i, 10, 0, 0, 0).getTime();
      s = reduceDailyStats(s, { type: "agents", agents: { [`s-${i}`]: "working" }, now: t });
      s = reduceDailyStats(s, { type: "agents", agents: { [`s-${i}`]: "idle" }, now: t + 5 * MIN });
    }

    const keys = Object.keys(s.days).sort();
    assert.equal(keys.length, DAILY_STATS_RETENTION_DAYS);
    assert.equal(keys[0], "2026-11-12");
    assert.equal(keys[keys.length - 1], "2026-12-11");
    assert.equal(s.days[localDayKey(firstDay)], undefined);
  });

  it("does not double-count restored sessions across same-day restarts", () => {
    const morning = localTime(2026, 12, 11, 9, 0);
    let s = createEmptyDailyStatsState();
    s = reduceDailyStats(s, { type: "agents", agents: { s1: "idle", s2: "working" }, now: morning });
    s = reduceDailyStats(s, { type: "close", now: morning + 10 * MIN });

    const restored = deserializeDailyStats(serializeDailyStats(s), morning + 20 * MIN);
    const next = reduceDailyStats(restored, {
      type: "agents",
      agents: { s1: "idle", s2: "idle", s3: "working" },
      now: morning + 20 * MIN,
    });

    assert.equal(getDayStats(next, "2026-12-11").sessionsOpened, 3);
  });

  it("handles corrupted storage JSON gracefully and returns 7 chronological recent days", () => {
    const now = localTime(2026, 12, 11, 15, 0);
    assert.deepEqual(deserializeDailyStats("{bad json", now), createEmptyDailyStatsState());
    assert.deepEqual(deserializeDailyStats(JSON.stringify({ version: 99 }), now), createEmptyDailyStatsState());

    const empty = createEmptyDailyStatsState();
    const recent = getRecentDays(empty, now, 7);
    assert.equal(recent.length, 7);
    assert.equal(recent[0].dayKey, "2026-12-05");
    assert.equal(recent[6].dayKey, "2026-12-11");
    assert.equal(recent[6].isToday, true);
    assert.equal(recent[5].isToday, false);
  });

  it("ignores backwards clock jumps without producing negative durations", () => {
    const t0 = localTime(2026, 12, 11, 12, 0);
    let s = createEmptyDailyStatsState();
    s = reduceDailyStats(s, { type: "agents", agents: { a1: "working" }, now: t0 });
    s = reduceDailyStats(s, { type: "tick", now: t0 - 10 * MIN });
    s = reduceDailyStats(s, { type: "agents", agents: { a1: "idle" }, now: t0 - 5 * MIN });

    assert.equal(getDayStats(s, "2026-12-11").agentWorkingMs, 5 * MIN);
  });

  it("splits capped crash recovery cleanly when the crash happened right before midnight", () => {
    const beforeMidnight = localTime(2026, 12, 11, 23, 58);
    const nextMorning = localTime(2026, 12, 12, 8, 0);

    let s = createEmptyDailyStatsState();
    s = reduceDailyStats(s, { type: "agents", agents: { a1: "working" }, now: beforeMidnight });
    const raw = serializeDailyStats(s);

    // 5-min recovery cap spans 23:58 -> 00:03 => 2 min on Dec 11 and 3 min on Dec 12.
    const restored = deserializeDailyStats(raw, nextMorning);
    assert.equal(getDayStats(restored, "2026-12-11").agentWorkingMs, 2 * MIN);
    assert.equal(getDayStats(restored, "2026-12-12").agentWorkingMs, 3 * MIN);
  });
});
