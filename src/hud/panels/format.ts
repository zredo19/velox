/**
 * Pure formatting, normalization, and queue helpers for the HUD panels.
 * No DOM or React dependencies so node:test can import this directly.
 */
import {
  HUD_HISTORY_BUCKETS,
  type HudAgentKind,
  type HudEvent,
  type HudLink,
  type HudSession,
  type HudSignals,
  type HudToolCall,
} from "../data/types.ts";

export interface HeatmapGrid {
  rows: number;
  cols: number;
  /** Row-major normalized activity values in [0, 1]. */
  cells: number[];
}

export interface NormalizedSeries {
  ratios: number[];
  peak: number;
}

export interface HandoffRow {
  id: string;
  fromId: string;
  toId: string;
  fromLabel: string;
  toLabel: string;
  preview: string;
  at: number;
  failed: boolean;
  count: number;
}

export type EventTone = "primary" | "secondary" | "accent" | "good" | "warn" | "bad" | "dim";

export interface FormattedEvent {
  kind: HudEvent["kind"];
  tag: string;
  tone: EventTone;
  actor: string;
  text: string;
  at: number;
}

export interface TickerItem {
  id: string;
  sessionId: string;
  actor: string;
  text: string;
  at: number;
}

export interface ToolFeedRow {
  id: string;
  sessionId: string;
  actor: string;
  agent: HudAgentKind;
  name: string;
  target: string;
  at: number;
  isBlocked: boolean;
}

export interface AreaSeries {
  primary: number[];
  blocked: number[];
  peakTokens: number;
}

export interface KpiDelta {
  text: string;
  tone: "up" | "down" | "flat";
}

export interface FileTickerItem {
  id: string;
  kind: "branch" | "file" | "model";
  label: string;
  actor: string;
}

export const DEFAULT_THROUGHPUT_SAMPLES = 48;
export const DEFAULT_TICKER_LIMIT = 18;

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function formatTokensPerMin(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}K`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
  return String(Math.round(value));
}

export function formatBytesPerSec(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "0 B/S";
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/S`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(1)} KB/S`;
  return `${Math.round(bps)} B/S`;
}

export function formatPct(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—";
  return `${Math.round(clamp01(ratio) * 100)}%`;
}

export function formatMemoryMb(mb: number | null): string {
  if (mb === null || !Number.isFinite(mb) || mb < 0) return "—";
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)}G`;
  return `${Math.round(mb)}M`;
}

export function formatCpuPct(cpuPct: number | null): string {
  if (cpuPct === null || !Number.isFinite(cpuPct) || cpuPct < 0) return "—";
  return `${Math.round(Math.min(100, cpuPct))}%`;
}

export function formatCostUsd(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd) || usd < 0) return "—";
  if (usd >= 100) return `≈$${usd.toFixed(0)}`;
  return `≈$${usd.toFixed(2)}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const ss = String(secs).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${ss}`;
  }
  return `${mins}:${ss}`;
}

export function formatMsCompact(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms >= 60_000) {
    const mins = Math.floor(ms / 60_000);
    const secs = Math.round((ms % 60_000) / 1000);
    return `${mins}M${secs > 0 ? String(secs).padStart(2, "0") + "S" : ""}`;
  }
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}S`;
  return `${Math.round(ms)}MS`;
}

export function formatRate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return "—";
  if (value >= 100) return String(Math.round(value));
  if (value >= 10) return value.toFixed(1);
  return value.toFixed(1);
}

export function formatDelta(current: number | null, previous: number | null): KpiDelta {
  if (
    current === null ||
    previous === null ||
    !Number.isFinite(current) ||
    !Number.isFinite(previous) ||
    previous <= 0.0001
  ) {
    return { text: "0.0%", tone: "flat" };
  }
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  if (Math.abs(pct) < 0.2) return { text: "0.0%", tone: "flat" };
  const sign = pct > 0 ? "+" : "";
  const clamped = Math.max(-999, Math.min(999, pct));
  return {
    text: `${sign}${clamped.toFixed(1)}%`,
    tone: pct > 0 ? "up" : "down",
  };
}

export function formatClock(epochMs: number): string {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatAge(atMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - atMs) / 1000));
  if (diffSec < 2) return "NOW";
  if (diffSec < 60) return `${diffSec}S`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}M`;
  return `${Math.floor(mins / 60)}H`;
}

export function truncateText(text: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  if (maxLen <= 1) return "…";
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function agentShortTag(agent: HudAgentKind): string {
  switch (agent) {
    case "claude":
      return "CLD";
    case "agy":
      return "AGY";
    case "codex":
      return "CDX";
    case "opencode":
      return "OC";
    case "shell":
      return "SH";
    default:
      return "OTH";
  }
}

export function avgContextPct(sessions: readonly HudSession[]): number | null {
  let sum = 0;
  let count = 0;
  for (const s of sessions) {
    if (s.contextPct !== null && Number.isFinite(s.contextPct)) {
      sum += clamp01(s.contextPct);
      count++;
    }
  }
  return count === 0 ? null : sum / count;
}

export function avgCacheHitPct(signals: HudSignals | null): number | null {
  if (!signals) return null;
  if (signals.totals.cacheHitPct !== undefined && signals.totals.cacheHitPct !== null) {
    return clamp01(signals.totals.cacheHitPct);
  }
  let sum = 0;
  let count = 0;
  for (const s of signals.sessions) {
    if (s.cacheHitPct !== undefined && s.cacheHitPct !== null && Number.isFinite(s.cacheHitPct)) {
      sum += clamp01(s.cacheHitPct);
      count++;
    }
  }
  return count === 0 ? null : sum / count;
}

export function medianMs(values: readonly number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  if (valid.length % 2 === 1) return valid[mid];
  return (valid[mid - 1] + valid[mid]) / 2;
}

export function resolveP50TurnMs(signals: HudSignals | null): number | null {
  if (!signals) return null;
  if (signals.totals.p50TurnMs !== undefined && signals.totals.p50TurnMs !== null) {
    return signals.totals.p50TurnMs;
  }
  const all: number[] = [];
  for (const s of signals.sessions) {
    if (!s.turnMs) continue;
    for (const ms of s.turnMs) all.push(ms);
  }
  return medianMs(all);
}

export function resolveToolCallsPerMin(signals: HudSignals | null): number | null {
  if (!signals) return null;
  if (signals.totals.toolCallsPerMin !== undefined && Number.isFinite(signals.totals.toolCallsPerMin)) {
    return signals.totals.toolCallsPerMin;
  }
  const windowStart = signals.at - 60_000;
  let count = 0;
  let sawField = false;
  for (const s of signals.sessions) {
    if (!s.recentTools) continue;
    sawField = true;
    for (const tc of s.recentTools) {
      if (tc.at >= windowStart) count++;
    }
  }
  return sawField ? count : null;
}

export function buildSessionTitleMap(sessions: readonly HudSession[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of sessions) {
    map.set(s.id, s.title);
  }
  return map;
}

/**
 * Produces a rectangular row-major heatmap grid (oldest bucket left, newest right).
 * Short histories are left-padded with 0; long histories keep the most recent `cols` values.
 */
export function normalizeHeatmapGrid(
  sessions: readonly HudSession[],
  cols = HUD_HISTORY_BUCKETS,
): HeatmapGrid {
  const width = Math.max(1, Math.floor(cols));
  const rows = sessions.length;
  const cells = new Array<number>(rows * width).fill(0);

  for (let r = 0; r < rows; r++) {
    const history = sessions[r].history;
    const take = Math.min(width, history.length);
    const srcStart = history.length - take;
    const dstStart = r * width + (width - take);
    for (let i = 0; i < take; i++) {
      cells[dstStart + i] = clamp01(history[srcStart + i]);
    }
  }

  return { rows, cols: width, cells };
}

/**
 * Aggregates per-session token histories (or activity histories when tokensHistory is absent)
 * into a 0..1 primary area curve plus a concurrent blocked-share overlay curve.
 */
export function aggregateAreaSeries(
  sessions: readonly HudSession[],
  cols = HUD_HISTORY_BUCKETS,
): AreaSeries {
  const width = Math.max(2, Math.floor(cols));
  const primary = new Array<number>(width).fill(0);
  const blocked = new Array<number>(width).fill(0);
  if (sessions.length === 0) return { primary, blocked, peakTokens: 0 };

  const hasTokensHistory = sessions.some((s) => (s.tokensHistory?.length ?? 0) > 0);
  for (const s of sessions) {
    const src = hasTokensHistory ? (s.tokensHistory ?? []) : s.history;
    const take = Math.min(width, src.length);
    const srcStart = src.length - take;
    const dstStart = width - take;
    for (let i = 0; i < take; i++) {
      const val = Number.isFinite(src[srcStart + i]) && src[srcStart + i] > 0 ? src[srcStart + i] : 0;
      primary[dstStart + i] += val;
      if (s.state === "blocked") {
        blocked[dstStart + i] += val;
      }
    }
  }

  let peak = 0;
  for (const v of primary) if (v > peak) peak = v;
  if (peak <= 0) return { primary, blocked, peakTokens: 0 };
  return {
    primary: primary.map((v) => clamp01(v / peak)),
    blocked: blocked.map((v) => clamp01(v / peak)),
    peakTokens: peak,
  };
}

/**
 * Merges recent tool calls across sessions (newest first), falling back to parsed `lastAction`
 * entries so the ToolCodePanel stays meaningful even before Round 2 transcript data arrives.
 */
export function collectRecentTools(
  sessions: readonly HudSession[],
  maxItems = 14,
  nowMs = Date.now(),
): ToolFeedRow[] {
  const rows: ToolFeedRow[] = [];
  for (const s of sessions) {
    const list: readonly HudToolCall[] | undefined = s.recentTools;
    if (!list || list.length === 0) continue;
    for (let i = 0; i < list.length; i++) {
      const tc = list[i];
      rows.push({
        id: `${s.id}-${tc.at}-${tc.name}-${i}`,
        sessionId: s.id,
        actor: s.title,
        agent: s.agent,
        name: tc.name,
        target: tc.target,
        at: tc.at,
        isBlocked: s.state === "blocked",
      });
    }
  }
  if (rows.length > 0) {
    rows.sort((a, b) => b.at - a.at);
    return rows.slice(0, maxItems);
  }

  // Fallback: derive pseudo tool calls from `lastAction` ("Edit hub.rs" / "Bash: cargo test").
  const fallback: ToolFeedRow[] = [];
  for (let i = 0; i < sessions.length && fallback.length < maxItems; i++) {
    const s = sessions[i];
    if (!s.lastAction) continue;
    const colon = s.lastAction.indexOf(":");
    const space = s.lastAction.indexOf(" ");
    const splitAt = colon > 0 ? colon : space;
    const name = splitAt > 0 ? s.lastAction.slice(0, splitAt).trim() : "Action";
    const target = splitAt > 0 ? s.lastAction.slice(splitAt + 1).trim() : s.lastAction;
    fallback.push({
      id: `fb-${s.id}`,
      sessionId: s.id,
      actor: s.title,
      agent: s.agent,
      name,
      target,
      at: nowMs - i * 1000,
      isBlocked: s.state === "blocked",
    });
  }
  return fallback;
}

/**
 * Collects unique branches, models, and touched files for the secondary micro-ticker.
 */
export function collectFilesAndBranches(
  sessions: readonly HudSession[],
  maxFiles = 18,
): FileTickerItem[] {
  const items: FileTickerItem[] = [];
  const seenBranches = new Set<string>();
  const seenModels = new Set<string>();
  const seenFiles = new Set<string>();

  for (const s of sessions) {
    if (s.branch && !seenBranches.has(s.branch)) {
      seenBranches.add(s.branch);
      items.push({ id: `br-${s.branch}`, kind: "branch", label: s.branch, actor: s.title });
    }
    if (s.model && !seenModels.has(s.model)) {
      seenModels.add(s.model);
      items.push({ id: `md-${s.model}`, kind: "model", label: s.model, actor: s.title });
    }
  }

  let fileCount = 0;
  for (const s of sessions) {
    if (!s.filesTouched) continue;
    for (const file of s.filesTouched) {
      if (fileCount >= maxFiles) break;
      const clean = file.trim();
      if (!clean || seenFiles.has(clean)) continue;
      seenFiles.add(clean);
      fileCount++;
      items.push({ id: `fl-${clean}`, kind: "file", label: clean, actor: s.title });
    }
    if (fileCount >= maxFiles) break;
  }

  return items;
}

export function formatToolCallSignature(row: ToolFeedRow): string {
  const safeTarget = truncateText(row.target, 28);
  return `${row.name}("${safeTarget}")`;
}

export function pushThroughputSample(
  samples: readonly number[],
  value: number,
  maxSamples = DEFAULT_THROUGHPUT_SAMPLES,
): number[] {
  const safeVal = Number.isFinite(value) && value > 0 ? value : 0;
  const cap = Math.max(1, Math.floor(maxSamples));
  const next = samples.length >= cap ? samples.slice(samples.length - cap + 1) : samples.slice();
  next.push(safeVal);
  return next;
}

export function normalizeSeries(values: readonly number[]): NormalizedSeries {
  let peak = 0;
  for (const v of values) {
    if (Number.isFinite(v) && v > peak) peak = v;
  }
  if (peak <= 0) {
    return { ratios: values.map(() => 0), peak: 0 };
  }
  return {
    ratios: values.map((v) => clamp01(v / peak)),
    peak,
  };
}

export function extractHandoffs(
  log: readonly HudEvent[],
  links: readonly HudLink[],
  titles: ReadonlyMap<string, string>,
  maxItems = 6,
): HandoffRow[] {
  const rows: HandoffRow[] = [];
  for (let i = log.length - 1; i >= 0 && rows.length < maxItems; i--) {
    const ev = log[i];
    if (ev.kind !== "message") continue;
    rows.push({
      id: `msg-${ev.at}-${ev.from}-${ev.to}-${i}`,
      fromId: ev.from,
      toId: ev.to,
      fromLabel: titles.get(ev.from) ?? ev.from,
      toLabel: titles.get(ev.to) ?? ev.to,
      preview: ev.preview,
      at: ev.at,
      failed: false,
      count: 1,
    });
  }
  if (rows.length > 0) return rows;

  const sortedLinks = links.slice().sort((a, b) => b.lastAt - a.lastAt);
  for (let i = 0; i < sortedLinks.length && rows.length < maxItems; i++) {
    const l = sortedLinks[i];
    const parts = [`${l.delivered} SENT`];
    if (l.failed > 0) parts.push(`${l.failed} FAIL`);
    rows.push({
      id: `link-${l.from}-${l.to}`,
      fromId: l.from,
      toId: l.to,
      fromLabel: titles.get(l.from) ?? l.from,
      toLabel: titles.get(l.to) ?? l.to,
      preview: parts.join(" · "),
      at: l.lastAt,
      failed: l.failed > 0,
      count: l.delivered + l.failed,
    });
  }
  return rows;
}

export function formatEventLine(
  ev: HudEvent,
  titles: ReadonlyMap<string, string>,
): FormattedEvent {
  switch (ev.kind) {
    case "turn-start":
      return {
        kind: ev.kind,
        tag: "START",
        tone: "primary",
        actor: titles.get(ev.sessionId) ?? ev.sessionId,
        text: "TURN INITIATED",
        at: ev.at,
      };
    case "turn-complete":
      return {
        kind: ev.kind,
        tag: "DONE",
        tone: "good",
        actor: titles.get(ev.sessionId) ?? ev.sessionId,
        text: `TURN COMPLETE · ${formatDuration(ev.durationMs)}`,
        at: ev.at,
      };
    case "blocked":
      return {
        kind: ev.kind,
        tag: "BLOCK",
        tone: "warn",
        actor: titles.get(ev.sessionId) ?? ev.sessionId,
        text: "AWAITING INPUT",
        at: ev.at,
      };
    case "message": {
      const from = titles.get(ev.from) ?? ev.from;
      const to = titles.get(ev.to) ?? ev.to;
      return {
        kind: ev.kind,
        tag: "MSG",
        tone: "secondary",
        actor: `${from} → ${to}`,
        text: ev.preview,
        at: ev.at,
      };
    }
    case "spawn":
      return {
        kind: ev.kind,
        tag: "SPAWN",
        tone: "accent",
        actor: titles.get(ev.from) ?? ev.from,
        text: `WORKER · ${ev.label}`,
        at: ev.at,
      };
    case "action":
      return {
        kind: ev.kind,
        tag: "ACT",
        tone: "dim",
        actor: titles.get(ev.sessionId) ?? ev.sessionId,
        text: ev.text,
        at: ev.at,
      };
  }
}

/**
 * Appends recent `action` events into a bounded ticker queue, skipping back-to-back duplicates
 * for the same session and text, and trimming oldest items past `maxItems`.
 */
export function pushTickerQueue(
  queue: readonly TickerItem[],
  events: readonly HudEvent[],
  titles: ReadonlyMap<string, string>,
  maxItems = DEFAULT_TICKER_LIMIT,
): TickerItem[] {
  const cap = Math.max(1, Math.floor(maxItems));
  const next = queue.slice();
  for (const ev of events) {
    if (ev.kind !== "action") continue;
    const text = ev.text.trim();
    if (!text) continue;
    const prev = next[next.length - 1];
    if (prev && prev.sessionId === ev.sessionId && prev.text === text) continue;
    next.push({
      id: `${ev.sessionId}-${ev.at}-${next.length}`,
      sessionId: ev.sessionId,
      actor: titles.get(ev.sessionId) ?? ev.sessionId,
      text,
      at: ev.at,
    });
  }
  return next.length > cap ? next.slice(next.length - cap) : next;
}

export function rollingStep(current: number, target: number, dtSec: number, rate = 13): number {
  if (!Number.isFinite(target)) return current;
  if (!Number.isFinite(current)) return target;
  const k = 1 - Math.exp(-Math.max(0, dtSec) * rate);
  const next = current + (target - current) * k;
  return Math.abs(target - next) < 0.001 ? target : next;
}

export function parseHexRgb(hex: string, fallback: [number, number, number] = [124, 247, 212]): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  return fallback;
}
