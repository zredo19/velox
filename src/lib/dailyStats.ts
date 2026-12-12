/**
 * Pure reducer, persistence codec, and query helpers for Velox's daily activity stats.
 * Tracks per-local-day agent working time, peak concurrency, unique sessions opened,
 * Flow focus time, music time, and blocked (waiting-on-user) transitions.
 */
import type { AgentActivity } from "./agentActivity";

/** Local calendar day key in `YYYY-MM-DD` format. */
export type LocalDayKey = string;

export const DAILY_STATS_STORAGE_KEY = "velox.dailyStats.v1";
export const DAILY_STATS_RETENTION_DAYS = 30;
/** Upper bound applied when recovering an unclosed span after a crash or long sleep. */
export const MAX_RECOVERY_GAP_MS = 5 * 60 * 1000;

const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface DayStats {
  /** Sum of working time across all working sessions (e.g. 2 agents × 10 min = 20 min). */
  agentWorkingMs: number;
  /** Maximum number of agents working concurrently during this day. */
  peakConcurrent: number;
  /** Count of distinct active session IDs that appeared on this day. */
  sessionsOpened: number;
  /** Time with an active Flow focus session. */
  flowFocusMs: number;
  /** Time with music playing (Spotify or Flow). */
  musicMs: number;
  /** Number of times an agent entered the "blocked" state waiting on the user. */
  blockedCount: number;
  /** Session IDs already counted on this day (prevents double-counting across restarts). */
  seenSessionIds: string[];
}

export interface LiveSignals {
  agents: Record<string, AgentActivity | null>;
  focusActive: boolean;
  musicPlaying: boolean;
}

export interface OpenSpanCheckpoint {
  at: number;
  workingCount: number;
  focusActive: boolean;
  musicPlaying: boolean;
}

export interface DailyStatsState {
  days: Record<LocalDayKey, DayStats>;
  live: LiveSignals;
  lastTickAt: number | null;
}

export interface PersistedDailyStats {
  version: 1;
  days: Record<LocalDayKey, DayStats>;
  /** Set while Velox is running with active signals; cleared on clean close. */
  open: OpenSpanCheckpoint | null;
}

export type DailyStatsEvent =
  | {
      type: "agents";
      agents: Readonly<Record<string, AgentActivity | null>>;
      now: number;
      maxElapsedMs?: number;
    }
  | {
      type: "focus";
      active: boolean;
      now: number;
      maxElapsedMs?: number;
    }
  | {
      type: "music";
      playing: boolean;
      now: number;
      maxElapsedMs?: number;
    }
  | {
      type: "tick";
      now: number;
      maxElapsedMs?: number;
    }
  | {
      type: "close";
      now: number;
      maxElapsedMs?: number;
    };

export interface RecentDayEntry {
  dayKey: LocalDayKey;
  stats: DayStats;
  isToday: boolean;
}

export function emptyDayStats(): DayStats {
  return {
    agentWorkingMs: 0,
    peakConcurrent: 0,
    sessionsOpened: 0,
    flowFocusMs: 0,
    musicMs: 0,
    blockedCount: 0,
    seenSessionIds: [],
  };
}

export function createEmptyDailyStatsState(): DailyStatsState {
  return {
    days: {},
    live: {
      agents: {},
      focusActive: false,
      musicPlaying: false,
    },
    lastTickAt: null,
  };
}

/** Formats an epoch timestamp (ms) into the user's local `YYYY-MM-DD` key. */
export function localDayKey(ts: number): LocalDayKey {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Shifts a timestamp by whole local calendar days, anchored at local noon to stay DST-safe. */
export function shiftLocalDay(ts: number, deltaDays: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + deltaDays, 12, 0, 0, 0).getTime();
}

/** Parses a `YYYY-MM-DD` local day key into a Date at local noon. */
export function parseLocalDayKey(dayKey: LocalDayKey): Date | null {
  if (!DAY_KEY_RE.test(dayKey)) return null;
  const [y, m, d] = dayKey.split("-").map(Number);
  const date = new Date(y, m - 1, d, 12, 0, 0, 0);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    return null;
  }
  return date;
}

function nextLocalMidnight(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

/** Splits `[startMs, endMs]` across local midnight boundaries. */
export function splitByLocalDay(
  startMs: number,
  endMs: number,
): Array<{ dayKey: LocalDayKey; ms: number }> {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return [];
  }
  const segments: Array<{ dayKey: LocalDayKey; ms: number }> = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const boundary = nextLocalMidnight(cursor);
    const segmentEnd = Math.min(endMs, boundary);
    const ms = segmentEnd - cursor;
    if (ms > 0) {
      segments.push({ dayKey: localDayKey(cursor), ms });
    }
    cursor = segmentEnd > cursor ? segmentEnd : endMs;
  }
  return segments;
}

function countWorking(agents: Readonly<Record<string, AgentActivity | null>>): number {
  let count = 0;
  for (const activity of Object.values(agents)) {
    if (activity === "working") count += 1;
  }
  return count;
}

function accrueSpan(
  days: Record<LocalDayKey, DayStats>,
  fromMs: number,
  toMs: number,
  workingCount: number,
  focusActive: boolean,
  musicPlaying: boolean,
): Record<LocalDayKey, DayStats> {
  if (toMs <= fromMs || (workingCount <= 0 && !focusActive && !musicPlaying)) {
    return days;
  }
  const segments = splitByLocalDay(fromMs, toMs);
  if (segments.length === 0) return days;

  const nextDays: Record<LocalDayKey, DayStats> = { ...days };
  for (const { dayKey, ms } of segments) {
    const prev = nextDays[dayKey] ?? emptyDayStats();
    nextDays[dayKey] = {
      ...prev,
      agentWorkingMs: prev.agentWorkingMs + workingCount * ms,
      peakConcurrent: workingCount > 0 ? Math.max(prev.peakConcurrent, workingCount) : prev.peakConcurrent,
      flowFocusMs: prev.flowFocusMs + (focusActive ? ms : 0),
      musicMs: prev.musicMs + (musicPlaying ? ms : 0),
    };
  }
  return nextDays;
}

/** Drops entries older than `DAILY_STATS_RETENTION_DAYS` relative to `referenceNow`. */
export function pruneDailyStats(
  days: Record<LocalDayKey, DayStats>,
  referenceNow: number,
  retentionDays = DAILY_STATS_RETENTION_DAYS,
): Record<LocalDayKey, DayStats> {
  const keys = Object.keys(days);
  if (keys.length === 0) return days;

  const cutoffKey = localDayKey(shiftLocalDay(referenceNow, -(retentionDays - 1)));
  const validKeys = keys.filter((k) => DAY_KEY_RE.test(k) && k >= cutoffKey).sort();
  const keptKeys = validKeys.length > retentionDays ? validKeys.slice(-retentionDays) : validKeys;

  if (keptKeys.length === keys.length) return days;

  const pruned: Record<LocalDayKey, DayStats> = {};
  for (const k of keptKeys) {
    pruned[k] = days[k];
  }
  return pruned;
}

function boundedEnd(fromMs: number, now: number, maxElapsedMs?: number): number {
  if (now <= fromMs) return fromMs;
  if (maxElapsedMs === undefined) return now;
  const cap = Math.max(0, maxElapsedMs);
  return fromMs + Math.min(now - fromMs, cap);
}

/** Pure state transition function for daily stats. */
export function reduceDailyStats(
  state: DailyStatsState,
  event: DailyStatsEvent,
): DailyStatsState {
  if (!Number.isFinite(event.now)) return state;

  let days = state.days;
  if (state.lastTickAt !== null && event.now > state.lastTickAt) {
    const endMs = boundedEnd(state.lastTickAt, event.now, event.maxElapsedMs);
    days = accrueSpan(
      days,
      state.lastTickAt,
      endMs,
      countWorking(state.live.agents),
      state.live.focusActive,
      state.live.musicPlaying,
    );
  }

  let live = state.live;
  let lastTickAt: number | null = event.now;

  switch (event.type) {
    case "agents": {
      const todayKey = localDayKey(event.now);
      const prevDay = days[todayKey] ?? emptyDayStats();
      const seenSet = new Set(prevDay.seenSessionIds);
      let sessionsOpened = prevDay.sessionsOpened;
      let blockedCount = prevDay.blockedCount;
      let mutatedDay = false;

      for (const [id, nextActivity] of Object.entries(event.agents)) {
        if (nextActivity === null) continue;
        if (!seenSet.has(id)) {
          seenSet.add(id);
          sessionsOpened = Math.max(sessionsOpened + 1, seenSet.size);
          mutatedDay = true;
        }
        if (nextActivity === "blocked" && state.live.agents[id] !== "blocked") {
          blockedCount += 1;
          mutatedDay = true;
        }
      }

      const nextWorkingCount = countWorking(event.agents);
      const nextPeak =
        nextWorkingCount > 0
          ? Math.max(prevDay.peakConcurrent, nextWorkingCount)
          : prevDay.peakConcurrent;
      if (nextPeak !== prevDay.peakConcurrent) {
        mutatedDay = true;
      }

      if (mutatedDay) {
        days = {
          ...days,
          [todayKey]: {
            ...prevDay,
            sessionsOpened,
            blockedCount,
            peakConcurrent: nextPeak,
            seenSessionIds: [...seenSet],
          },
        };
      }

      live = {
        ...live,
        agents: { ...event.agents },
      };
      break;
    }

    case "focus": {
      live = { ...live, focusActive: event.active };
      break;
    }

    case "music": {
      live = { ...live, musicPlaying: event.playing };
      break;
    }

    case "tick": {
      break;
    }

    case "close": {
      live = { agents: {}, focusActive: false, musicPlaying: false };
      lastTickAt = null;
      break;
    }
  }

  days = pruneDailyStats(days, event.now);
  return { days, live, lastTickAt };
}

/** Projects the current state forward to `now` without mutating it (for live UI display). */
export function projectDailyStats(
  state: DailyStatsState,
  now: number,
  maxElapsedMs?: number,
): DailyStatsState {
  return reduceDailyStats(state, { type: "tick", now, maxElapsedMs });
}

function nonNegativeFinite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function sanitizeDayStats(raw: unknown): DayStats {
  if (!raw || typeof raw !== "object") return emptyDayStats();
  const obj = raw as Record<string, unknown>;
  const seenSessionIds = Array.isArray(obj.seenSessionIds)
    ? [...new Set(obj.seenSessionIds.filter((x): x is string => typeof x === "string" && x.length > 0))]
    : [];
  const rawSessions = Math.floor(nonNegativeFinite(obj.sessionsOpened));
  return {
    agentWorkingMs: nonNegativeFinite(obj.agentWorkingMs),
    peakConcurrent: Math.floor(nonNegativeFinite(obj.peakConcurrent)),
    sessionsOpened: Math.max(rawSessions, seenSessionIds.length),
    flowFocusMs: nonNegativeFinite(obj.flowFocusMs),
    musicMs: nonNegativeFinite(obj.musicMs),
    blockedCount: Math.floor(nonNegativeFinite(obj.blockedCount)),
    seenSessionIds,
  };
}

function sanitizeOpenCheckpoint(raw: unknown): OpenSpanCheckpoint | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.at !== "number" || !Number.isFinite(obj.at)) return null;
  const workingCount = Math.floor(nonNegativeFinite(obj.workingCount));
  const focusActive = obj.focusActive === true;
  const musicPlaying = obj.musicPlaying === true;
  if (workingCount === 0 && !focusActive && !musicPlaying) return null;
  return { at: obj.at, workingCount, focusActive, musicPlaying };
}

/** Serializes state to JSON, including an open-span checkpoint if signals are still active. */
export function serializeDailyStats(state: DailyStatsState): string {
  const workingCount = countWorking(state.live.agents);
  const hasOpen =
    state.lastTickAt !== null &&
    (workingCount > 0 || state.live.focusActive || state.live.musicPlaying);

  const payload: PersistedDailyStats = {
    version: 1,
    days: state.days,
    open: hasOpen
      ? {
          at: state.lastTickAt!,
          workingCount,
          focusActive: state.live.focusActive,
          musicPlaying: state.live.musicPlaying,
        }
      : null,
  };
  return JSON.stringify(payload);
}

/**
 * Restores persisted state from JSON.
 * If the previous session terminated uncleanly with an open span, settles it up to
 * `min(now, open.at + maxRecoveryGapMs)` so crashes never fabricate multi-hour spans.
 */
export function deserializeDailyStats(
  raw: string | null,
  now: number,
  maxRecoveryGapMs = MAX_RECOVERY_GAP_MS,
): DailyStatsState {
  if (!raw) return createEmptyDailyStatsState();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return createEmptyDailyStatsState();
  }
  if (!parsed || typeof parsed !== "object") return createEmptyDailyStatsState();
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1 || !obj.days || typeof obj.days !== "object") {
    return createEmptyDailyStatsState();
  }

  let days: Record<LocalDayKey, DayStats> = {};
  for (const [key, val] of Object.entries(obj.days as Record<string, unknown>)) {
    if (!DAY_KEY_RE.test(key)) continue;
    days[key] = sanitizeDayStats(val);
  }

  const open = sanitizeOpenCheckpoint(obj.open);
  if (open && Number.isFinite(now) && now > open.at) {
    const recoveredEnd = boundedEnd(open.at, now, maxRecoveryGapMs);
    days = accrueSpan(
      days,
      open.at,
      recoveredEnd,
      open.workingCount,
      open.focusActive,
      open.musicPlaying,
    );
  }

  if (Number.isFinite(now)) {
    days = pruneDailyStats(days, now);
  }

  return {
    days,
    live: { agents: {}, focusActive: false, musicPlaying: false },
    lastTickAt: null,
  };
}

/** Returns stats for a given local day, or zeroed stats if absent. */
export function getDayStats(state: DailyStatsState, dayKey: LocalDayKey): DayStats {
  return state.days[dayKey] ?? emptyDayStats();
}

/** Returns the last `count` local days in chronological order (oldest first, today last). */
export function getRecentDays(
  state: DailyStatsState,
  now: number,
  count = 7,
): RecentDayEntry[] {
  const todayKey = localDayKey(now);
  const entries: RecentDayEntry[] = [];
  for (let offset = -(count - 1); offset <= 0; offset += 1) {
    const dayKey = localDayKey(shiftLocalDay(now, offset));
    entries.push({
      dayKey,
      stats: getDayStats(state, dayKey),
      isToday: dayKey === todayKey,
    });
  }
  return entries;
}
