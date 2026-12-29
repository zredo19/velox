import { useEffect, useState } from "react";
import { veloxApi } from "../lib/tauri";
import { CiPoller, RESULT_MS } from "../lib/ciPoller";
import {
  ciProgress,
  TestCounter,
  type CiProgress,
  type CiRun,
  type TaskProgress,
  type TestProgress,
} from "../lib/sessionProgress";
import {
  ciRefs,
  isSessionWorking,
  LINK_TAIL,
  noteCiLinks,
  onSessionFeed,
  previousTestTotals,
  sessionCiPoller,
  shellTests,
} from "../lib/sessionProgressStore";

const OUTPUT_POLL_MS = 2000;
/** Tasks an agent left unfinished and never cleared. */
const TASKS_STALE_MS = 2 * 60 * 60_000;
/** A test run silent for this long is taken as over. */
const SILENT_MS = 180_000;
const MAX_CI_ITEMS = 2;

export interface SessionProgress {
  tests: TestProgress | null;
  ci: CiProgress[];
  tasks: TaskProgress | null;
}

const EMPTY: SessionProgress = { tests: null, ci: [], tasks: null };

/** Progress of a session on screen. Polls only while its agent works or something is running. */
export function useSessionProgress(sessionId: string, enabled: boolean): SessionProgress {
  const [progress, setProgress] = useState<SessionProgress>(EMPTY);

  useEffect(() => {
    if (!enabled) {
      setProgress(EMPTY);
      return;
    }
    let disposed = false;
    let timer = 0;
    let tasksTimer = 0;
    let busy = false;
    let again = false;
    let tests: TestProgress | null = null;
    let ci: CiProgress[] = [];
    let ciBusy = false;
    let ciAgain = false;
    let tasks: TaskProgress | null = null;
    const ciPoller = sessionCiPoller(
      sessionId,
      () => new CiPoller((refs) => veloxApi.progressCi(sessionId, refs)),
    );
    let shown = JSON.stringify(EMPTY);
    const files = new Map<
      string,
      { counter: TestCounter; end: number; ageMs: number; tail: string }
    >();
    const finishedAt = new Map<string, number>();

    const publish = () => {
      if (disposed) return;
      const next: SessionProgress = {
        tests,
        // The elapsed time only matters without an estimate; whole minutes avoid needless renders.
        ci: ci.map((c) => ({ ...c, elapsedMs: Math.floor(c.elapsedMs / 60_000) * 60_000 })),
        tasks,
      };
      const key = JSON.stringify(next);
      if (key === shown) return;
      shown = key;
      setProgress(next);
    };

    /** Keeps a finished result on screen for a moment. */
    const recentlyFinished = (key: string, now: number) => {
      if (!finishedAt.has(key)) finishedAt.set(key, now);
      return now - finishedAt.get(key)! < RESULT_MS;
    };

    const showCi = (runs: CiRun[]) => {
      const now = Date.now();
      ci = ciPoller
        .visible(runs, now)
        .slice(0, MAX_CI_ITEMS)
        .map((r) => ciProgress(r, now));
      publish();
    };
    // GitHub takes seconds to answer: a pane that comes back starts with what was known.
    showCi(ciPoller.known);

    const readTests = async (now: number): Promise<TestProgress | null> => {
      const cursors = Object.fromEntries([...files].map(([id, f]) => [id, f.end]));
      const chunks = await veloxApi.progressOutputs(sessionId, cursors).catch(() => []);
      const alive = new Set(chunks.map((c) => c.id));
      for (const id of files.keys()) if (!alive.has(id)) files.delete(id);
      for (const chunk of chunks) {
        let file = files.get(chunk.id);
        if (!file || chunk.offset !== file.end) {
          const counter = new TestCounter(previousTestTotals(sessionId));
          file = { counter, end: 0, ageMs: 0, tail: "" };
          files.set(chunk.id, file);
        }
        file.end = chunk.endOffset;
        file.ageMs = chunk.ageMs;
        if (!chunk.text) continue;
        file.counter.push(chunk.text);
        noteCiLinks(sessionId, file.tail + chunk.text);
        file.tail = (file.tail + chunk.text).slice(-LINK_TAIL);
      }
      const sources = [...files].map(([id, f]) => ({ id, counter: f.counter, ageMs: f.ageMs }));
      const shell = shellTests(sessionId);
      if (shell) sources.push({ id: "shell", ...shell });
      sources.sort((a, b) => a.ageMs - b.ageMs);
      for (const { id, counter, ageMs } of sources) {
        const tests = counter.read();
        // Each run gets its own time on screen, also when it repeats the last result.
        const run = `${id}#${counter.mark}`;
        if (!tests || ageMs > SILENT_MS) continue;
        if (!tests.finished) {
          return tests;
        }
        if (ageMs < RESULT_MS && recentlyFinished(run, now)) return tests;
      }
      return null;
    };

    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void tick(), OUTPUT_POLL_MS);
    };

    const shouldPoll = () =>
      isSessionWorking(sessionId) ||
      tests !== null ||
      ci.length > 0 ||
      // A command left in the background may start its tests after the agent ends its turn.
      [...files.values()].some((f) => f.ageMs < SILENT_MS) ||
      ciPoller.isPending(Date.now());

    /** Runs beside the tests: GitHub can take many seconds to answer. */
    const refreshCi = async () => {
      if (ciBusy) {
        ciAgain = true;
        return;
      }
      ciBusy = true;
      const runs = await ciPoller.poll(
        ciRefs(sessionId),
        isSessionWorking(sessionId),
        Date.now(),
      );
      ciBusy = false;
      if (disposed) return;
      showCi(runs);
      if (ciAgain) {
        // A link may have appeared meanwhile.
        ciAgain = false;
        void refreshCi();
      } else if (!busy && !timer && shouldPoll()) schedule();
    };

    const tick = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      window.clearTimeout(timer);
      timer = 0;
      if (document.hidden) {
        busy = false;
        schedule();
        return;
      }
      tests = await readTests(Date.now());
      busy = false;
      if (disposed) return;
      publish();
      void refreshCi();
      if (again) {
        again = false;
        void tick();
      } else if (shouldPoll()) schedule();
    };

    const offFeed = onSessionFeed(sessionId, () => void tick());
    const setTasks = (next: TaskProgress | null) => {
      window.clearTimeout(tasksTimer);
      if (next) {
        const keep = next.done >= next.total ? RESULT_MS : TASKS_STALE_MS;
        const left = next.updatedAt + keep - Date.now();
        if (left <= 0) next = null;
        else tasksTimer = window.setTimeout(() => setTasks(null), left);
      }
      tasks = next;
      publish();
    };
    let gotEvent = false;
    const unlisten = veloxApi.onSessionProgress((e) => {
      if (e.sessionId !== sessionId || disposed) return;
      gotEvent = true;
      setTasks(e.progress);
    });
    void veloxApi
      .progressTasks()
      .then((all) => {
        if (!disposed && !gotEvent && all[sessionId]) setTasks(all[sessionId]);
      })
      .catch(() => {});
    void tick();

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearTimeout(tasksTimer);
      offFeed();
      void unlisten.then((off) => off());
    };
  }, [sessionId, enabled]);

  return progress;
}
