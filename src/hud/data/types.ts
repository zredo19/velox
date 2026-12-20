/**
 * Shared HUD data contract. Built on the main thread from real Velox state
 * (sessions, agent activity, session graph, telemetry, transcript metrics) and
 * posted to the hero worker and the panels. Pure data: no functions, no DOM,
 * structured-clone safe.
 *
 * OWNER: velox #2 (leader). Changing a field here is a contract change: ask first.
 */

export type HudAgentKind = "claude" | "agy" | "codex" | "opencode" | "shell" | "other";

export type HudSessionState = "working" | "blocked" | "idle" | "sleeping" | "exited";

export interface HudSession {
  id: string;
  title: string;
  agent: HudAgentKind;
  state: HudSessionState;
  /** Leader in the session graph, or null for leaders/standalone sessions. */
  leaderId: string | null;
  /** True for the session the user is looking at. */
  isActive: boolean;
  /** Length of the current working spell in ms; 0 when not working. */
  workingForMs: number;
  /** One-line last action from the transcript, e.g. "Edit hub.rs", "Bash: cargo test". */
  lastAction: string | null;
  /** Cleaned task label from the terminal title. */
  taskTitle: string | null;
  /** Smoothed PTY output throughput, bytes per second. */
  bytesPerSec: number;
  /** Resident memory of the session's process tree, MB. */
  memoryMb: number | null;
  /** Claude-only transcript metrics (null when unknown). */
  model: string | null;
  contextTokens: number | null;
  /** contextTokens / model context window, 0..1. */
  contextPct: number | null;
  tokensOutPerMin: number | null;
  /** Activity level for the last 60 buckets (oldest first), each 0..1. */
  history: number[];
  /* ---- Round 2 (owner velox #7); optional so producers can land incrementally ---- */
  /** Last tool calls, oldest first, max 24. */
  recentTools?: HudToolCall[];
  /** cache_read / (input + cache_read + cache_creation) of the last turn, 0..1 */
  cacheHitPct?: number | null;
  /** Durations of the last completed turns, ms, oldest first, max 12. */
  turnMs?: number[];
  /** Files read/edited recently (repo-relative or basename), max 40. */
  filesTouched?: string[];
  branch?: string | null;
  /** Output tokens per minute for the last 60 buckets, oldest first. */
  tokensHistory?: number[];
}

export interface HudToolCall {
  /** "Read", "Edit", "Bash", ... */
  name: string;
  /** short target: file basename, command head, pattern; never full content */
  target: string;
  at: number;
}

export interface HudLink {
  from: string;
  to: string;
  delivered: number;
  failed: number;
  /** epoch ms of the last message on this link */
  lastAt: number;
}

export interface HudCounts {
  working: number;
  blocked: number;
  idle: number;
  sleeping: number;
  total: number;
}

export interface HudTotals {
  tokensOutPerMin: number;
  bytesPerSec: number;
  memoryMb: number;
  cpuPct: number | null;
  mcpInFlight: number;
  /** Highest plan-usage window, 0..1. */
  quotaPct: number | null;
  /** API-equivalent cost estimate for today, USD. */
  costUsd: number | null;
  /** Agent turns completed today. */
  turnsToday: number;
  /* ---- Round 2 (owner velox #7) ---- */
  p50TurnMs?: number | null;
  cacheHitPct?: number | null;
  toolCallsPerMin?: number;
}

export interface HudSignals {
  /** epoch ms when this snapshot was built */
  at: number;
  /** Ordered: leaders first, then their vassals, then standalone; stable between snapshots. */
  sessions: HudSession[];
  links: HudLink[];
  counts: HudCounts;
  totals: HudTotals;
  music: { playing: boolean; palette: string[] | null };
}

/** Discrete things that happened; the hero turns them into pulses and punches. */
export type HudEvent =
  | { kind: "turn-start"; sessionId: string; at: number }
  | { kind: "turn-complete"; sessionId: string; at: number; durationMs: number }
  | { kind: "blocked"; sessionId: string; at: number }
  | { kind: "message"; from: string; to: string; at: number; preview: string }
  | { kind: "spawn"; from: string; at: number; label: string }
  | { kind: "action"; sessionId: string; at: number; text: string };

export const HUD_HISTORY_BUCKETS = 60;
