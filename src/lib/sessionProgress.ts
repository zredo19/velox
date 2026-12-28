/**
 * Progress shown under a session's terminal: tests counted from a command's live output, CI runs
 * estimated from how long earlier ones took, and the tasks an agent reports. Pure logic only.
 */

/** New output of a command the session's agent is running (`progress_outputs`). */
export interface OutputChunk {
  id: string;
  offset: number;
  endOffset: number;
  text: string;
  ageMs: number;
}

export interface CiRef {
  kind: "pr" | "run";
  id: number;
  /** `owner/name` of the link; the backend only follows links to the session's own repository. */
  repo: string;
}

export interface CiJob {
  name: string;
  status: string;
  conclusion: string | null;
  step: string | null;
}

export interface CiRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string;
  updatedAt: string;
  typicalMs: number | null;
  jobs: CiJob[];
}

export interface TaskProgress {
  done: number;
  total: number;
  label: string | null;
  updatedAt: number;
}

export interface SessionProgressEvent {
  sessionId: string;
  progress: TaskProgress | null;
}

export interface TestProgress {
  done: number;
  failed: number;
  /** Announced by the runner, or the count of this session's previous run when `estimated`. */
  total: number | null;
  estimated: boolean;
  finished: boolean;
}

type Runner = "cargo" | "node" | "vitest" | "jest" | "pytest" | "playwright";

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
/** A line this long without a break is not a test runner's. */
const MAX_PARTIAL_LINE = 4096;

const CARGO_START = /^running (\d+) tests?$/;
const CARGO_TEST = /^test .+ \.\.\. (ok|FAILED|ignored)\b/;
const CARGO_END = /^test result: /;
const NODE_TEST = /^\s*([✔✖]) .+ \(\d+(?:\.\d+)?ms\)/;
const NODE_END = /^ℹ (tests|fail) (\d+)$/;
const VITEST_FILE = /^\s*([✓❯×]) .+ \((\d+) tests?(?: \| (\d+) failed)?/;
const VITEST_END = /^\s*Tests\s+(?:(\d+) failed \| )?(?:(\d+) passed)?.*\((\d+)\)$/;
const JEST_END = /^Tests:\s+(?:(\d+) failed, )?.*?(\d+) total$/;
const PYTEST_START = /^collected (\d+) items?/;
const PYTEST_PERCENT = /\[\s*(\d{1,3})%\]$/;
const PYTEST_END = /^=+ .*\b\d+ (?:passed|failed|skipped|errors?)\b.* in [\d.]+s.*=+$/;
const PLAYWRIGHT_START = /^Running (\d+) tests? using \d+ workers?$/;
const PLAYWRIGHT_TEST = /^(?:\[(\d+)\/\d+\]|\s*[✓✘ok-]+\s+(\d+) )/;
const PLAYWRIGHT_END = /^\s+\d+ passed \(/;

/** Counts tests as a command's output arrives. Reports nothing until it recognizes a runner. */
export class TestCounter {
  private runner: Runner | null = null;
  private partial = "";
  private done = 0;
  private failed = 0;
  private total: number | null = null;
  private finished = false;
  private readonly previousTotals: Map<string, number>;

  /** `previousTotals` outlives the counter, so the next run without a total can be estimated. */
  constructor(previousTotals: Map<string, number> = new Map()) {
    this.previousTotals = previousTotals;
  }

  push(text: string): void {
    const lines = (this.partial + text).replace(ANSI, "").split(/\r\n|\n|\r/);
    this.partial = (lines.pop() ?? "").slice(-MAX_PARTIAL_LINE);
    for (const line of lines) this.readLine(line);
  }

  read(): TestProgress | null {
    if (!this.runner) return null;
    if (this.total !== null) {
      return {
        done: Math.min(this.done, this.total),
        failed: this.failed,
        total: this.total,
        estimated: false,
        finished: this.finished,
      };
    }
    const previous = this.previousTotals.get(this.runner) ?? null;
    // Past the previous count it says nothing about how much is left.
    const total = previous !== null && this.done <= previous ? previous : null;
    return {
      done: this.done,
      failed: this.failed,
      total,
      estimated: total !== null,
      finished: this.finished,
    };
  }

  private start(runner: Runner, total: number | null): void {
    if (this.runner !== runner || this.finished) {
      // Another suite in the same output, unless cargo is moving on to its next binary.
      if (!(runner === "cargo" && this.runner === "cargo")) {
        this.done = 0;
        this.failed = 0;
        this.total = null;
      }
    }
    this.runner = runner;
    this.finished = false;
    if (total !== null) this.total = (this.total ?? 0) + total;
  }

  private finish(total: number, failed: number): void {
    this.total = total;
    this.done = total;
    this.failed = failed;
    this.finished = true;
    if (this.runner && total > 0) this.previousTotals.set(this.runner, total);
  }

  private readLine(line: string): void {
    let m: RegExpExecArray | null;
    if ((m = CARGO_START.exec(line))) return this.start("cargo", Number(m[1]));
    if ((m = PYTEST_START.exec(line))) return this.start("pytest", Number(m[1]));
    if ((m = PLAYWRIGHT_START.exec(line))) return this.start("playwright", Number(m[1]));

    if (this.runner === "cargo") {
      if ((m = CARGO_TEST.exec(line))) {
        this.done += 1;
        if (m[1] === "FAILED") this.failed += 1;
      } else if (CARGO_END.test(line)) {
        this.finished = this.done >= (this.total ?? 0);
      }
      return;
    }
    if (this.runner === "pytest" && !this.finished) {
      if ((m = PYTEST_PERCENT.exec(line))) {
        this.done = Math.round(((this.total ?? 0) * Math.min(100, Number(m[1]))) / 100);
      } else if (PYTEST_END.test(line)) {
        this.finish(this.total ?? 0, Number(/(\d+) failed/.exec(line)?.[1] ?? 0));
      }
      return;
    }
    if (this.runner === "playwright" && !this.finished) {
      if (PLAYWRIGHT_END.test(line)) this.finish(this.total ?? 0, this.failed);
      else if ((m = PLAYWRIGHT_TEST.exec(line))) {
        this.done = Math.max(this.done, Number(m[1] ?? m[2]));
      }
      return;
    }

    if ((m = NODE_TEST.exec(line))) {
      // The summary repeats the failed tests after the totals.
      if (this.runner === "node" && this.finished) return;
      if (this.runner !== "node") this.start("node", null);
      this.done += 1;
      if (m[1] === "✖") this.failed += 1;
    } else if (this.runner === "node" && (m = NODE_END.exec(line))) {
      if (m[1] === "tests") this.finish(Number(m[2]), this.failed);
      else this.failed = Number(m[2]);
    } else if ((m = VITEST_FILE.exec(line))) {
      if (this.runner !== "vitest" || this.finished) this.start("vitest", null);
      this.done += Number(m[2]);
      this.failed += Number(m[3] ?? 0);
    } else if (this.runner === "vitest" && (m = VITEST_END.exec(line))) {
      this.finish(Number(m[3]), Number(m[1] ?? 0));
    } else if ((m = JEST_END.exec(line))) {
      this.runner = "jest";
      this.finish(Number(m[2]), Number(m[1] ?? 0));
    }
  }
}

const GITHUB_LINK = /github\.com\/([\w.-]+\/[\w.-]+)\/(pull|actions\/runs)\/(\d{1,15})(?!\d)/g;

/** Pull request and workflow run links in terminal text, oldest first and without repeats. */
export function findCiRefs(text: string): CiRef[] {
  const refs = new Map<string, CiRef>();
  for (const [, repo, path, id] of text.matchAll(GITHUB_LINK)) {
    const ref: CiRef = { kind: path === "pull" ? "pr" : "run", id: Number(id), repo };
    const key = ciRefKey(ref);
    refs.delete(key);
    refs.set(key, ref);
  }
  return [...refs.values()];
}

export function ciRefKey(ref: CiRef): string {
  return `${ref.repo.toLowerCase()}/${ref.kind}/${ref.id}`;
}

export interface CiProgress {
  name: string;
  /** Estimated, never 100 while it runs. `null` when no earlier run tells how long it takes. */
  percent: number | null;
  elapsedMs: number;
  /** What is running now: `job · step`. */
  detail: string | null;
  outcome: "running" | "passed" | "failed";
}

const MAX_RUNNING_PERCENT = 95;

export function ciProgress(run: CiRun, now: number): CiProgress {
  const done = run.status === "completed";
  const started = Date.parse(run.startedAt);
  const end = done ? Date.parse(run.updatedAt) : now;
  const elapsedMs = Number.isFinite(started) && Number.isFinite(end) ? Math.max(0, end - started) : 0;
  const job = run.jobs.find((j) => j.status === "in_progress");
  const ok = ["success", "neutral", "skipped"].includes(run.conclusion ?? "");
  return {
    name: run.name,
    percent: done
      ? 100
      : run.typicalMs && run.typicalMs > 0
        ? Math.min(MAX_RUNNING_PERCENT, Math.round((elapsedMs / run.typicalMs) * 100))
        : null,
    elapsedMs,
    detail: job ? (job.step ? `${job.name} · ${job.step}` : job.name) : null,
    outcome: done ? (ok ? "passed" : "failed") : "running",
  };
}
