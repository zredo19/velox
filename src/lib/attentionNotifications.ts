import type { AgentActivity } from "./agentActivity";
import { shouldMarkSessionCompleted } from "./completionSound.ts";
import type { AgentKind } from "../types/ipc";

/** Why an agent wants the user back. */
export type AttentionKind = "blocked" | "finished";

/**
 * UI strings, kept whole (no sentence fragments glued together) so the ES/EN pass can extract
 * them as-is. Placeholders: agent = "Claude", title = session title, count = number of agents.
 */
export const ATTENTION_TEXT = {
  blockedTitle: (agent: string, title: string) => `${agent} · ${title} needs your input`,
  finishedTitle: (agent: string, title: string) => `${agent} · ${title} finished`,
  blockedBody: "Waiting for your permission or answer.",
  finishedBody: "The agent finished its turn.",
  groupBlockedTitle: (count: number) => `${count} agents need your input`,
  groupFinishedTitle: (count: number) => `${count} agents finished`,
  groupMixedTitle: (count: number) => `${count} agents need your attention`,
} as const;

export const AGENT_LABELS: Record<AgentKind, string> = {
  claude: "Claude",
  agy: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
  shell: "Shell",
};

/**
 * Maps one activity transition to a notification reason, or null. "finished" reuses the
 * completion threshold (a real work turn, not a spinner flicker); "blocked" needs an observed
 * transition (`prev !== null`), so a pane that mounts already showing a prompt stays quiet.
 */
export function classifyAttention(
  prev: AgentActivity | null,
  next: AgentActivity | null,
  workingDurationMs: number,
): AttentionKind | null {
  if (next === "blocked" && prev !== null && prev !== "blocked") return "blocked";
  if (shouldMarkSessionCompleted(prev, next, workingDurationMs)) return "finished";
  return null;
}

export interface ViewState {
  windowFocused: boolean;
  activeSessionId: string | null;
  /** A teammate's remote session is shown instead of a local one. */
  remoteSelected: boolean;
  /** Every local session on screen, the active one included (several in the split view). */
  visibleSessionIds?: readonly string[];
}

/** True when the user is already looking at this session: no notification needed. */
export function isSessionInView(view: ViewState, sessionId: string): boolean {
  if (!view.windowFocused || view.remoteSelected) return false;
  return view.activeSessionId === sessionId || (view.visibleSessionIds?.includes(sessionId) ?? false);
}

export interface AttentionItem {
  sessionId: string;
  kind: AttentionKind;
}

export interface ResolvedAttentionItem extends AttentionItem {
  agentLabel: string;
  title: string;
}

export interface NotificationContent {
  title: string;
  body: string;
}

/** One notification for one or several agents that asked for attention at about the same time. */
export function buildAttentionNotification(items: ResolvedAttentionItem[]): NotificationContent | null {
  if (items.length === 0) return null;
  const line = (item: ResolvedAttentionItem) =>
    item.kind === "blocked"
      ? ATTENTION_TEXT.blockedTitle(item.agentLabel, item.title)
      : ATTENTION_TEXT.finishedTitle(item.agentLabel, item.title);
  if (items.length === 1) {
    const [item] = items;
    return {
      title: line(item),
      body: item.kind === "blocked" ? ATTENTION_TEXT.blockedBody : ATTENTION_TEXT.finishedBody,
    };
  }
  const allBlocked = items.every((i) => i.kind === "blocked");
  const allFinished = items.every((i) => i.kind === "finished");
  const title = allBlocked
    ? ATTENTION_TEXT.groupBlockedTitle(items.length)
    : allFinished
      ? ATTENTION_TEXT.groupFinishedTitle(items.length)
      : ATTENTION_TEXT.groupMixedTitle(items.length);
  // Sessions that need input first: they are the ones blocking work.
  const ordered = [...items].sort((a, b) => Number(b.kind === "blocked") - Number(a.kind === "blocked"));
  return { title, body: ordered.map(line).join("\n") };
}

export interface AttentionBatcherOptions {
  /** Items arriving within this window after the first one are sent as one notification. */
  windowMs: number;
  /** The same session is not notified again for the same reason within this time. */
  cooldownMs: number;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  onFlush: (items: AttentionItem[]) => void;
}

export interface AttentionBatcher {
  push: (item: AttentionItem) => void;
  /** Drops queued items of a session (e.g. the user opened it before the batch went out). */
  forget: (sessionId: string) => void;
  dispose: () => void;
}

/**
 * Anti-spam: at most one entry per session per batch (the latest transition wins), a per-session
 * cooldown per reason so a flapping prompt detector cannot repeat itself, and grouping of
 * transitions that land within `windowMs` of each other.
 */
export function createAttentionBatcher(opts: AttentionBatcherOptions): AttentionBatcher {
  const queued = new Map<string, AttentionItem>();
  const lastSent = new Map<string, number>();
  let timer: unknown = null;
  let disposed = false;

  const flush = () => {
    timer = null;
    if (disposed || queued.size === 0) return;
    const items = [...queued.values()];
    queued.clear();
    const at = opts.now();
    for (const item of items) lastSent.set(`${item.sessionId}:${item.kind}`, at);
    opts.onFlush(items);
  };

  return {
    push(item) {
      if (disposed) return;
      const sentAt = lastSent.get(`${item.sessionId}:${item.kind}`);
      if (sentAt !== undefined && opts.now() - sentAt < opts.cooldownMs) return;
      queued.delete(item.sessionId);
      queued.set(item.sessionId, item);
      if (timer === null) timer = opts.setTimer(flush, opts.windowMs);
    },
    forget(sessionId) {
      queued.delete(sessionId);
    },
    dispose() {
      disposed = true;
      queued.clear();
      if (timer !== null) opts.clearTimer(timer);
      timer = null;
    },
  };
}
