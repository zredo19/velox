/** What each terminal feeds to its progress strip, kept outside React so output never re-renders. */
import type { CiPoller } from "./ciPoller.ts";
import { ciRefKey, findCiRefs, TestCounter, type CiRef } from "./sessionProgress.ts";

/** Links are followed for this long after they were last seen. */
const REF_TTL_MS = 60 * 60_000;
const MAX_REFS = 4;
/** After a pause this long the strip may have stopped polling. */
const WAKE_GAP_MS = 10_000;
/** Enough to join a link split between two chunks. */
export const LINK_TAIL = 200;

interface Feed {
  working: boolean;
  tail: string;
  decoder: TextDecoder;
  refs: Map<string, { ref: CiRef; seenAt: number }>;
  /** When each link was last seen, also those dropped from `refs`: a redraw brings them back. */
  seenLinks: Map<string, number>;
  /** Kept here so that hiding the terminal does not lose its runs. */
  ci: CiPoller | null;
  /** Tests run by hand in a plain shell tab. */
  shell: TestCounter;
  /** When its counts last changed. */
  shellAt: number;
  previousTotals: Map<string, number>;
  listeners: Set<() => void>;
}

const feeds = new Map<string, Feed>();

function feedOf(sessionId: string): Feed {
  let feed = feeds.get(sessionId);
  if (!feed) {
    const previousTotals = new Map<string, number>();
    feed = {
      working: false,
      tail: "",
      decoder: new TextDecoder(),
      refs: new Map(),
      seenLinks: new Map(),
      ci: null,
      shell: new TestCounter(previousTotals),
      shellAt: 0,
      previousTotals,
      listeners: new Set(),
    };
    feeds.set(sessionId, feed);
  }
  return feed;
}

export function setSessionWorking(sessionId: string, working: boolean): void {
  const feed = feedOf(sessionId);
  if (feed.working === working) return;
  feed.working = working;
  for (const cb of feed.listeners) cb();
}

export function isSessionWorking(sessionId: string): boolean {
  return feeds.get(sessionId)?.working ?? false;
}

export function noteCiLinks(sessionId: string, text: string): void {
  const found = findCiRefs(text);
  if (found.length === 0) return;
  const feed = feedOf(sessionId);
  const now = Date.now();
  for (const [key, at] of feed.seenLinks) if (now - at > REF_TTL_MS) feed.seenLinks.delete(key);
  let isNew = false;
  for (const ref of found) {
    const key = ciRefKey(ref);
    if (!feed.seenLinks.has(key)) isNew = true;
    feed.seenLinks.set(key, now);
    feed.refs.delete(key);
    feed.refs.set(key, { ref, seenAt: now });
  }
  while (feed.refs.size > MAX_REFS) feed.refs.delete(feed.refs.keys().next().value!);
  if (isNew) for (const cb of feed.listeners) cb();
}

/** Reads live terminal output: CI links from every session, test counts from plain shells. */
export function feedSessionOutput(sessionId: string, bytes: Uint8Array, isShell: boolean): void {
  const feed = feedOf(sessionId);
  const text = feed.decoder.decode(bytes, { stream: true });
  const joined = feed.tail + text;
  if (joined.includes("github.com/")) noteCiLinks(sessionId, joined);
  feed.tail = joined.slice(-LINK_TAIL);
  if (!isShell) return;
  const before = feed.shell.read();
  const mark = feed.shell.mark;
  feed.shell.pushShell(text);
  const tests = feed.shell.read();
  if (feed.shell.mark === mark && JSON.stringify(tests) === JSON.stringify(before)) return;
  const pause = Date.now() - feed.shellAt;
  feed.shellAt = Date.now();
  // The strip polls while there is something to show; wake it when a run starts or ends at once.
  const wasRunning = before !== null && !before.finished;
  if (tests && (!wasRunning || tests.finished || pause > WAKE_GAP_MS))
    for (const cb of feed.listeners) cb();
}

export function shellTests(sessionId: string): { counter: TestCounter; ageMs: number } | null {
  const feed = feeds.get(sessionId);
  return feed?.shellAt ? { counter: feed.shell, ageMs: Date.now() - feed.shellAt } : null;
}

export function previousTestTotals(sessionId: string): Map<string, number> {
  return feedOf(sessionId).previousTotals;
}

export function ciRefs(sessionId: string): CiRef[] {
  const feed = feeds.get(sessionId);
  if (!feed) return [];
  const limit = Date.now() - REF_TTL_MS;
  for (const [key, entry] of feed.refs) if (entry.seenAt < limit) feed.refs.delete(key);
  return [...feed.refs.values()].map((e) => e.ref);
}

/** The session's CI poller, made on first use. */
export function sessionCiPoller(sessionId: string, create: () => CiPoller): CiPoller {
  return (feedOf(sessionId).ci ??= create());
}

export function onSessionFeed(sessionId: string, cb: () => void): () => void {
  const feed = feedOf(sessionId);
  feed.listeners.add(cb);
  return () => {
    feed.listeners.delete(cb);
  };
}

export function forgetSessionFeed(sessionId: string): void {
  feeds.delete(sessionId);
}
