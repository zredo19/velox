import { useEffect, useState } from "react";
import { veloxApi } from "../lib/tauri";
import {
  ciProgress,
  ciRefKey,
  TestCounter,
  type CiProgress,
  type CiRun,
  type TaskProgress,
  type TestProgress,
} from "../lib/sessionProgress";
import {
  ciRefs,
  isSessionWorking,
  noteCiLinks,
  onSessionFeed,
  previousTestTotals,
  shellTests,
} from "../lib/sessionProgressStore";

const OUTPUT_POLL_MS = 2000;
const CI_POLL_MS = 20_000;
/** With nothing running, CI is looked at this often, and only while the agent works. */
const CI_IDLE_POLL_MS = 60_000;
/** How long a result stays after it finishes. */
const RESULT_MS = 20_000;
/** Links on screen can change often; GitHub is not asked more than once in this time. */
const CI_MIN_GAP_MS = 10_000;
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
    let ciPending = false;
    let busy = false;
    let again = false;
    let tasks: TaskProgress | null = null;
    let runs: CiRun[] = [];
    let ciAt = 0;
    let refsKey = "";
    let shown = JSON.stringify(EMPTY);
    const files = new Map<string, { counter: TestCounter; end: number; ageMs: number }>();
    const finishedAt = new Map<string, number>();
    const seenRunning = new Set<number>();

    const publish = (next: SessionProgress) => {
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

    const readTests = async (now: number): Promise<TestProgress | null> => {
      const cursors = Object.fromEntries([...files].map(([id, f]) => [id, f.end]));
      const chunks = await veloxApi.progressOutputs(sessionId, cursors).catch(() => []);
      const alive = new Set(chunks.map((c) => c.id));
      for (const id of files.keys()) if (!alive.has(id)) files.delete(id);
      for (const chunk of chunks) {
        let file = files.get(chunk.id);
        if (!file || chunk.offset !== file.end) {
          file = { counter: new TestCounter(previousTestTotals(sessionId)), end: 0, ageMs: 0 };
          files.set(chunk.id, file);
        }
        file.end = chunk.endOffset;
        file.ageMs = chunk.ageMs;
        if (!chunk.text) continue;
        file.counter.push(chunk.text);
        noteCiLinks(sessionId, chunk.text);
      }
      const sources = [...files].map(([id, f]) => ({ id, counter: f.counter, ageMs: f.ageMs }));
      const shell = shellTests(sessionId);
      if (shell) sources.push({ id: "shell", ...shell });
      sources.sort((a, b) => a.ageMs - b.ageMs);
      for (const { id, counter, ageMs } of sources) {
        const tests = counter.read();
        if (!tests || ageMs > SILENT_MS) continue;
        if (!tests.finished) {
          finishedAt.delete(id);
          return tests;
        }
        if (ageMs < RESULT_MS && recentlyFinished(id, now)) return tests;
      }
      return null;
    };

    const readCi = async (now: number): Promise<CiProgress[]> => {
      const refs = ciRefs(sessionId);
      const key = JSON.stringify(refs.map(ciRefKey).sort());
      const running = runs.some((r) => r.status !== "completed");
      const wait = running ? CI_POLL_MS : CI_IDLE_POLL_MS;
      const due = now - ciAt >= wait && (running || isSessionWorking(sessionId));
      ciPending = key !== refsKey && refs.length > 0;
      if (due || (ciPending && now - ciAt >= CI_MIN_GAP_MS)) {
        ciPending = false;
        ciAt = now;
        refsKey = key;
        try {
          runs = await veloxApi.progressCi(sessionId, refs);
          // Links to other repositories give nothing: fall back to the folder's own commit.
          if (runs.length === 0 && refs.length > 0) runs = await veloxApi.progressCi(sessionId, []);
        } catch {
          // Keep the last known state; the next poll tries again.
        }
      }
      for (const run of runs) if (run.status !== "completed") seenRunning.add(run.id);
      return runs
        .filter(
          (r) =>
            r.status !== "completed" ||
            (seenRunning.has(r.id) && recentlyFinished(`ci-${r.id}`, now)),
        )
        .slice(0, MAX_CI_ITEMS)
        .map((r) => ciProgress(r, now));
    };

    const tick = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      window.clearTimeout(timer);
      if (document.hidden) {
        busy = false;
        timer = window.setTimeout(() => void tick(), OUTPUT_POLL_MS);
        return;
      }
      const now = Date.now();
      const tests = await readTests(now);
      const ci = await readCi(now);
      busy = false;
      if (disposed) return;
      // The elapsed time only matters without an estimate; whole minutes avoid needless renders.
      publish({
        tests,
        ci: ci.map((c) => ({ ...c, elapsedMs: Math.floor(c.elapsedMs / 60_000) * 60_000 })),
        tasks,
      });
      if (again) {
        again = false;
        void tick();
      } else if (isSessionWorking(sessionId) || tests || ci.length > 0 || ciPending) {
        timer = window.setTimeout(() => void tick(), OUTPUT_POLL_MS);
      }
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
      publish({ ...(JSON.parse(shown) as SessionProgress), tasks });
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
