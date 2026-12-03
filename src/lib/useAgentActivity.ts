import { useEffect, useRef, type RefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import type { AgentKind } from "../types/ipc";
import {
  createActivityStabilizer,
  detectActivity,
  type ActivityStabilizer,
  type AgentActivity,
} from "./agentActivity";

const POLL_MS = 500;

export type ReportActivity = (sessionId: string, activity: AgentActivity | null) => void;

function readScreen(term: Terminal): string[] {
  const buffer = term.buffer.active;
  return Array.from(
    { length: term.rows },
    (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? "",
  );
}

interface ActivityEntry {
  sessionId: string;
  kind: AgentKind;
  termRef: RefObject<Terminal | null>;
  titleRef: RefObject<string>;
  report: ReportActivity;
  stabilizer: ActivityStabilizer;
  watched: Terminal | null;
  writeSub: { dispose(): void } | null;
  titleSub: { dispose(): void } | null;
  dirty: boolean;
  lastWriteAt: number;
  lastTitle: string;
  lastReading: AgentActivity | null;
  disposed: boolean;
}

const activeEntries = new Set<ActivityEntry>();
let sharedTimer: number | null = null;

function stopTickerIfEmpty() {
  if (activeEntries.size === 0 && sharedTimer !== null) {
    window.clearInterval(sharedTimer);
    sharedTimer = null;
  }
}

function tickAll() {
  const now = performance.now();
  for (const entry of [...activeEntries]) {
    if (entry.disposed) {
      activeEntries.delete(entry);
      continue;
    }
    const term = entry.termRef.current;
    if (!term) continue;

    if (term !== entry.watched) {
      entry.writeSub?.dispose();
      entry.titleSub?.dispose();
      entry.watched = term;
      entry.writeSub = term.onWriteParsed(() => {
        entry.dirty = true;
        entry.lastWriteAt = performance.now();
        wakeEntry(entry);
      });
      entry.titleSub = term.onTitleChange((title) => {
        entry.titleRef.current = title;
        wakeEntry(entry);
      });
      entry.dirty = true;
    }

    if (entry.dirty || entry.titleRef.current !== entry.lastTitle) {
      entry.dirty = false;
      entry.lastTitle = entry.titleRef.current;
      entry.lastReading = detectActivity(entry.kind, entry.lastTitle, readScreen(term));
    }

    const changed = entry.stabilizer.push(entry.lastReading, now, entry.lastWriteAt);
    if (changed) {
      entry.report(entry.sessionId, changed);
    }

    // Suspend polling for this terminal once the stabilizer has settled in a stable state.
    // The next onWriteParsed or onTitleChange re-arms it immediately.
    const settlingIdle =
      entry.stabilizer.current === "working" && entry.lastReading === "idle";
    if (!entry.dirty && entry.titleRef.current === entry.lastTitle && !settlingIdle) {
      activeEntries.delete(entry);
    }
  }
  stopTickerIfEmpty();
}

function wakeEntry(entry: ActivityEntry) {
  if (entry.disposed) return;
  activeEntries.add(entry);
  if (sharedTimer === null) {
    sharedTimer = window.setInterval(tickAll, POLL_MS);
  }
}

/**
 * Watches one awake terminal and reports when its agent starts working, asks something or
 * goes idle. Returns the ref the terminal must keep its window title in.
 */
export function useAgentActivity(
  sessionId: string,
  kind: AgentKind,
  isMounted: boolean,
  termRef: RefObject<Terminal | null>,
  report: ReportActivity,
): RefObject<string> {
  const titleRef = useRef("");

  useEffect(() => {
    if (!isMounted) {
      titleRef.current = "";
    }
    return () => {
      titleRef.current = "";
    };
  }, [sessionId, isMounted]);

  useEffect(() => {
    if (!isMounted) return;
    if (kind === "shell") {
      report(sessionId, "idle");
      return () => {
        report(sessionId, null);
      };
    }

    const entry: ActivityEntry = {
      sessionId,
      kind,
      termRef,
      titleRef,
      report,
      stabilizer: createActivityStabilizer(kind),
      watched: null,
      writeSub: null,
      titleSub: null,
      dirty: true,
      lastWriteAt: 0,
      lastTitle: "",
      lastReading: null,
      disposed: false,
    };

    wakeEntry(entry);

    return () => {
      entry.disposed = true;
      activeEntries.delete(entry);
      stopTickerIfEmpty();
      entry.writeSub?.dispose();
      entry.titleSub?.dispose();
      report(sessionId, null);
    };
  }, [sessionId, kind, isMounted, termRef, report]);

  return titleRef;
}
