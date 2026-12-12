import {
  MAX_PROMPT_BYTES,
  utf8ByteLength,
  type AttentionKind,
  type MobileSession,
  type SessionStatus,
} from "./protocol.ts";

export interface AttentionRecord {
  sessionId: string;
  kind: AttentionKind;
  title: string;
  at: number;
}

export interface SessionFolderGroup {
  folder: string;
  sessions: MobileSession[];
}

export interface GroupedSessions {
  attention: MobileSession[];
  groups: SessionFolderGroup[];
  attentionCount: number;
}

const STATUS_PRIORITY: Record<SessionStatus, number> = {
  blocked: 0,
  running: 1,
  starting: 2,
  idle: 3,
  sleeping: 4,
  exited: 5,
};

function parseTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function sessionNeedsAttention(
  session: MobileSession,
  unreadAttention: ReadonlyMap<string, AttentionRecord>,
): boolean {
  return session.status === "blocked" || unreadAttention.has(session.id);
}

function compareSessions(
  a: MobileSession,
  b: MobileSession,
  unreadAttention: ReadonlyMap<string, AttentionRecord>,
): number {
  const aBlocked = a.status === "blocked" ? 0 : 1;
  const bBlocked = b.status === "blocked" ? 0 : 1;
  if (aBlocked !== bBlocked) return aBlocked - bBlocked;

  const aAttn = unreadAttention.get(a.id);
  const bAttn = unreadAttention.get(b.id);
  if (aAttn && !bAttn) return -1;
  if (!aAttn && bAttn) return 1;
  if (aAttn && bAttn && aAttn.at !== bAttn.at) return bAttn.at - aAttn.at;

  const pa = STATUS_PRIORITY[a.status] ?? 9;
  const pb = STATUS_PRIORITY[b.status] ?? 9;
  if (pa !== pb) return pa - pb;

  return parseTimestampMs(b.lastActiveAt) - parseTimestampMs(a.lastActiveAt);
}

/**
 * Separates attention-requiring sessions into a dedicated top section and groups the remaining
 * sessions by project folder, ordered by activity and recency.
 */
export function groupSessions(
  sessions: readonly MobileSession[],
  unreadAttention: ReadonlyMap<string, AttentionRecord>,
): GroupedSessions {
  const attention: MobileSession[] = [];
  const byFolder = new Map<string, MobileSession[]>();

  for (const session of sessions) {
    if (sessionNeedsAttention(session, unreadAttention)) {
      attention.push(session);
      continue;
    }
    const folder = session.folder.trim() || "Velox";
    const list = byFolder.get(folder);
    if (list) list.push(session);
    else byFolder.set(folder, [session]);
  }

  attention.sort((a, b) => compareSessions(a, b, unreadAttention));

  const groups: SessionFolderGroup[] = [];
  for (const [folder, list] of byFolder) {
    list.sort((a, b) => compareSessions(a, b, unreadAttention));
    groups.push({ folder, sessions: list });
  }

  // Folders with active sessions come before folders with only sleeping/exited sessions.
  groups.sort((a, b) => {
    const aBest = STATUS_PRIORITY[a.sessions[0]?.status ?? "exited"] ?? 9;
    const bBest = STATUS_PRIORITY[b.sessions[0]?.status ?? "exited"] ?? 9;
    if (aBest !== bBest) return aBest - bBest;
    const aTime = parseTimestampMs(a.sessions[0]?.lastActiveAt ?? "");
    const bTime = parseTimestampMs(b.sessions[0]?.lastActiveAt ?? "");
    if (aTime !== bTime) return bTime - aTime;
    return a.folder.localeCompare(b.folder);
  });

  return {
    attention,
    groups,
    attentionCount: attention.length,
  };
}

/** Exponential backoff in ms: 1s, 2s, 4s, 8s, 16s, capped at 30s. */
export function computeBackoffMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(30_000, 1_000 * 2 ** safeAttempt);
}

export interface RelativeTimeResult {
  key: "sessions.time.now" | "sessions.time.minutes" | "sessions.time.hours" | "sessions.time.days";
  count?: number;
}

export function getRelativeTime(iso: string, nowMs = Date.now()): RelativeTimeResult {
  const then = parseTimestampMs(iso);
  if (!then) return { key: "sessions.time.now" };
  const diffSec = Math.max(0, Math.floor((nowMs - then) / 1000));
  if (diffSec < 60) return { key: "sessions.time.now" };
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return { key: "sessions.time.minutes", count: mins };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { key: "sessions.time.hours", count: hours };
  return { key: "sessions.time.days", count: Math.floor(hours / 24) };
}

export function computeFitScale(availWidth: number, contentWidth: number): number {
  if (availWidth <= 0 || contentWidth <= 0) return 1;
  return Math.min(1, availWidth / contentWidth);
}

export function clampZoom(scale: number, minScale: number, maxScale = 2.5): number {
  const lo = Math.max(0.15, Math.min(minScale, maxScale));
  return Math.max(lo, Math.min(maxScale, scale));
}

export function checkPromptSize(text: string): { ok: boolean; bytes: number } {
  const bytes = utf8ByteLength(text);
  return { ok: bytes <= MAX_PROMPT_BYTES, bytes };
}

export interface QuickKeyDef {
  id: string;
  label: string;
  /** Raw bytes sent via the `input` protocol frame. */
  seq: string;
  tone?: "default" | "accent" | "danger" | "choice";
  /** Optional i18n key for aria-label when label is a symbol. */
  ariaKey?: "keys.upAria" | "keys.downAria" | "keys.leftAria" | "keys.rightAria";
}

/**
 * Thumb-sized quick keys row for controlling interactive TUI agents and permission prompts.
 * Order puts navigation & control keys alongside common 1/2/3/s/n approval keys.
 */
export const QUICK_KEYS: readonly QuickKeyDef[] = [
  { id: "esc", label: "Esc", seq: "\x1b", tone: "default" },
  { id: "tab", label: "Tab", seq: "\t", tone: "default" },
  { id: "up", label: "↑", seq: "\x1b[A", tone: "default", ariaKey: "keys.upAria" },
  { id: "down", label: "↓", seq: "\x1b[B", tone: "default", ariaKey: "keys.downAria" },
  { id: "left", label: "←", seq: "\x1b[D", tone: "default", ariaKey: "keys.leftAria" },
  { id: "right", label: "→", seq: "\x1b[C", tone: "default", ariaKey: "keys.rightAria" },
  { id: "enter", label: "Enter", seq: "\r", tone: "accent" },
  { id: "ctrl-c", label: "Ctrl+C", seq: "\x03", tone: "danger" },
  { id: "1", label: "1", seq: "1", tone: "choice" },
  { id: "2", label: "2", seq: "2", tone: "choice" },
  { id: "3", label: "3", seq: "3", tone: "choice" },
  { id: "s", label: "s", seq: "s", tone: "choice" },
  { id: "n", label: "n", seq: "n", tone: "choice" },
];

const BLOCKED_KEY_ORDER = [
  "1",
  "2",
  "3",
  "s",
  "n",
  "enter",
  "esc",
  "ctrl-c",
  "tab",
  "up",
  "down",
  "left",
  "right",
];

/** Surfaces approval keys (1/2/3/s/n/Enter) first when an agent is waiting for input. */
export function getOrderedQuickKeys(isBlocked: boolean): readonly QuickKeyDef[] {
  if (!isBlocked) return QUICK_KEYS;
  const byId = new Map(QUICK_KEYS.map((k) => [k.id, k]));
  return BLOCKED_KEY_ORDER.map((id) => byId.get(id)!).filter(Boolean);
}
