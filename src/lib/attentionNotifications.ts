import type { AgentActivity } from "./agentActivity";
import { shouldMarkSessionCompleted } from "./completionSound.ts";
import { format } from "../i18n/core.ts";
import { en } from "../i18n/en.ts";
import type { PrWatchNotice } from "../types/github";
import type { AgentKind } from "../types/ipc";

/** Why an agent wants the user back. */
export type AttentionKind = "blocked" | "finished";

export type AttentionMessageKey =
  | "notify.blocked.title"
  | "notify.finished.title"
  | "notify.blocked.body"
  | "notify.finished.body"
  | "notify.group.blocked"
  | "notify.group.finished"
  | "notify.group.mixed"
  | "notify.pr.ready.title"
  | "notify.pr.ready.body"
  | "notify.pr.exhausted.title"
  | "notify.pr.exhausted.body";

export type AttentionTranslator = (
  key: AttentionMessageKey,
  vars?: Record<string, string | number>,
) => string;

const defaultTranslate: AttentionTranslator = (key, vars) => format(en[key], vars);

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
export function buildAttentionNotification(
  items: ResolvedAttentionItem[],
  translate: AttentionTranslator = defaultTranslate,
): NotificationContent | null {
  if (items.length === 0) return null;
  const line = (item: ResolvedAttentionItem) =>
    translate(item.kind === "blocked" ? "notify.blocked.title" : "notify.finished.title", {
      agent: item.agentLabel,
      title: item.title,
    });
  if (items.length === 1) {
    const [item] = items;
    return {
      title: line(item),
      body: translate(item.kind === "blocked" ? "notify.blocked.body" : "notify.finished.body"),
    };
  }
  const allBlocked = items.every((i) => i.kind === "blocked");
  const allFinished = items.every((i) => i.kind === "finished");
  const title = translate(
    allBlocked
      ? "notify.group.blocked"
      : allFinished
        ? "notify.group.finished"
        : "notify.group.mixed",
    { count: items.length },
  );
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

/** The PR watcher's notice: the PR is ready, or its automatic attempts ran out. */
export function buildPrWatchNotification(
  notice: PrWatchNotice,
  translate: AttentionTranslator = defaultTranslate,
): NotificationContent {
  return notice.kind === "ready"
    ? {
        title: translate("notify.pr.ready.title", { number: notice.number }),
        body: translate("notify.pr.ready.body"),
      }
    : {
        title: translate("notify.pr.exhausted.title", { number: notice.number }),
        body: translate("notify.pr.exhausted.body", { count: notice.attempts }),
      };
}
