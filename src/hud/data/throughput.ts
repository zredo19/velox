/**
 * Per-session PTY throughput meter. Counts byte lengths only (never inspects
 * PTY contents), smooths bytes/sec with a time-constant EMA, and keeps a
 * 60-bucket rolling activity history normalized to 0..1.
 */
import { HUD_HISTORY_BUCKETS } from "./types.ts";
import type { ThroughputSample } from "./signals.ts";

export const DEFAULT_BUCKET_MS = 2000;
export const DEFAULT_EMA_TAU_MS = 2000;
/** Log-scale anchor (~64 B/s ≈ 0.11, ~512 B/s ≈ 0.35, ~4 KB/s ≈ 0.67, >= 32 KB/s = 1.0). */
const KNEE_BPS = 64;
const FULL_SCALE_BPS = 32 * 1024;
const LOG_DENOM = Math.log1p(FULL_SCALE_BPS / KNEE_BPS);

export function normalizeBucketBytes(bucketBytes: number, bucketMs = DEFAULT_BUCKET_MS): number {
  if (bucketBytes <= 0 || bucketMs <= 0) return 0;
  const bps = (bucketBytes * 1000) / bucketMs;
  return Math.min(1, Math.log1p(bps / KNEE_BPS) / LOG_DENOM);
}

interface SessionMeterState {
  emaBps: number;
  pendingBytes: number;
  lastSampleMs: number;
  bucketBytes: number;
  bucketStartMs: number;
  /** Completed buckets (oldest first), length = HUD_HISTORY_BUCKETS - 1. */
  completed: number[];
}

export interface ThroughputMeterOptions {
  bucketMs?: number;
  emaTauMs?: number;
}

export interface ThroughputMeter {
  /** Record `byteLength` bytes emitted by `sessionId` at `nowMs`. */
  record(sessionId: string, byteLength: number, nowMs: number): void;
  /** Advance buckets, update EMAs, and return fresh snapshot values for every tracked session. */
  sample(nowMs: number): Record<string, ThroughputSample>;
  /** Drop sessions no longer present so closed tabs do not leak state. */
  prune(validIds: ReadonlySet<string>): void;
  /** Clear all tracked state. */
  clear(): void;
}

export function createThroughputMeter(options: ThroughputMeterOptions = {}): ThroughputMeter {
  const bucketMs = options.bucketMs ?? DEFAULT_BUCKET_MS;
  const emaTauMs = options.emaTauMs ?? DEFAULT_EMA_TAU_MS;
  const completedCap = HUD_HISTORY_BUCKETS - 1;
  const sessions = new Map<string, SessionMeterState>();

  function getOrCreate(sessionId: string, nowMs: number): SessionMeterState {
    let s = sessions.get(sessionId);
    if (!s) {
      s = {
        emaBps: 0,
        pendingBytes: 0,
        lastSampleMs: nowMs,
        bucketBytes: 0,
        bucketStartMs: nowMs,
        completed: new Array<number>(completedCap).fill(0),
      };
      sessions.set(sessionId, s);
    }
    return s;
  }

  function advanceBuckets(s: SessionMeterState, nowMs: number): void {
    const elapsed = nowMs - s.bucketStartMs;
    if (elapsed < bucketMs) return;
    const steps = Math.floor(elapsed / bucketMs);
    const finished = normalizeBucketBytes(s.bucketBytes, bucketMs);
    if (steps >= HUD_HISTORY_BUCKETS) {
      s.completed.fill(0);
    } else {
      s.completed.push(finished);
      for (let i = 1; i < steps; i += 1) {
        s.completed.push(0);
      }
      if (s.completed.length > completedCap) {
        s.completed.splice(0, s.completed.length - completedCap);
      }
    }
    s.bucketBytes = 0;
    s.bucketStartMs += steps * bucketMs;
  }

  return {
    record(sessionId, byteLength, nowMs) {
      if (byteLength <= 0 || !Number.isFinite(byteLength)) return;
      const s = getOrCreate(sessionId, nowMs);
      advanceBuckets(s, nowMs);
      s.pendingBytes += byteLength;
      s.bucketBytes += byteLength;
    },

    sample(nowMs) {
      const out: Record<string, ThroughputSample> = {};
      for (const [id, s] of sessions) {
        advanceBuckets(s, nowMs);
        const dtMs = nowMs - s.lastSampleMs;
        if (dtMs > 0) {
          const instantBps = (s.pendingBytes * 1000) / dtMs;
          const alpha = 1 - Math.exp(-dtMs / emaTauMs);
          s.emaBps += alpha * (instantBps - s.emaBps);
          if (s.emaBps < 0.01) s.emaBps = 0;
          s.pendingBytes = 0;
          s.lastSampleMs = nowMs;
        }
        const liveBucket = normalizeBucketBytes(s.bucketBytes, bucketMs);
        out[id] = {
          bytesPerSec: s.emaBps,
          history: [...s.completed, liveBucket],
        };
      }
      return out;
    },

    prune(validIds) {
      for (const id of sessions.keys()) {
        if (!validIds.has(id)) sessions.delete(id);
      }
    },

    clear() {
      sessions.clear();
    },
  };
}

interface TokenBucketState {
  current: number;
  bucketStartMs: number;
  /** Completed buckets (oldest first), length = HUD_HISTORY_BUCKETS - 1. */
  completed: number[];
}

export interface TokensHistoryTracker {
  /** Record the latest output tokens/min rate for `sessionId` at `nowMs`. */
  record(sessionId: string, tokensOutPerMin: number, nowMs: number): void;
  /** Advance buckets and return a 60-element oldest-first array per tracked session. */
  sample(nowMs: number): Record<string, number[]>;
  /** Drop closed sessions so state does not leak. */
  prune(validIds: ReadonlySet<string>): void;
  /** Clear all tracked history. */
  clear(): void;
}

export function createTokensHistory(bucketMs = DEFAULT_BUCKET_MS): TokensHistoryTracker {
  const completedCap = HUD_HISTORY_BUCKETS - 1;
  const sessions = new Map<string, TokenBucketState>();

  function getOrCreate(sessionId: string, nowMs: number): TokenBucketState {
    let s = sessions.get(sessionId);
    if (!s) {
      s = {
        current: 0,
        bucketStartMs: nowMs,
        completed: new Array<number>(completedCap).fill(0),
      };
      sessions.set(sessionId, s);
    }
    return s;
  }

  function advanceBuckets(s: TokenBucketState, nowMs: number): void {
    const elapsed = nowMs - s.bucketStartMs;
    if (elapsed < bucketMs) return;
    const steps = Math.floor(elapsed / bucketMs);
    if (steps >= HUD_HISTORY_BUCKETS) {
      s.completed.fill(0);
    } else {
      s.completed.push(s.current);
      for (let i = 1; i < steps; i += 1) {
        s.completed.push(0);
      }
      if (s.completed.length > completedCap) {
        s.completed.splice(0, s.completed.length - completedCap);
      }
    }
    s.current = 0;
    s.bucketStartMs += steps * bucketMs;
  }

  return {
    record(sessionId, tokensOutPerMin, nowMs) {
      if (!Number.isFinite(tokensOutPerMin)) return;
      const s = getOrCreate(sessionId, nowMs);
      advanceBuckets(s, nowMs);
      s.current = Math.max(0, tokensOutPerMin);
    },

    sample(nowMs) {
      const out: Record<string, number[]> = {};
      for (const [id, s] of sessions) {
        advanceBuckets(s, nowMs);
        out[id] = [...s.completed, s.current];
      }
      return out;
    },

    prune(validIds) {
      for (const id of sessions.keys()) {
        if (!validIds.has(id)) sessions.delete(id);
      }
    },

    clear() {
      sessions.clear();
    },
  };
}
