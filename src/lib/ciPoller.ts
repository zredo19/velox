import { ciRefKey, type CiRef, type CiRun } from "./sessionProgress.ts";

const ACTIVE_POLL_MS = 20_000;
/** With nothing running, CI is looked at this often, and only while the agent works. */
const IDLE_POLL_MS = 60_000;
/** A run waiting for a person can stay that way for days. */
const WAITING_POLL_MS = 300_000;
/** Links on screen can change often; GitHub is not asked more than once in this time. */
const MIN_GAP_MS = 10_000;
/**
 * GitHub takes a while to start the runs of a pull request that was just opened. Longer than the
 * backend may reuse an answer (`MAX_ANSWER_TTL`), so the last tries get a fresh one.
 */
const NEW_LINK_RETRY_MS = 330_000;
/** A link gone for this long counts as new when it comes back. */
const KNOWN_LINK_MS = 60 * 60_000;
/** After this many failed requests in a row the last known state is dropped. */
const MAX_FAILURES = 5;
/** How long a result stays after it finishes. */
export const RESULT_MS = 20_000;

const isDone = (run: CiRun) => run.status === "completed";
const isActive = (run: CiRun) => !isDone(run) && run.status !== "waiting";

/** Decides when to ask GitHub for a session's runs, and keeps the last answer. */
export class CiPoller {
  private readonly query: (refs: CiRef[]) => Promise<CiRun[]>;
  private runs: CiRun[] = [];
  private askedAt = 0;
  /** The request under way, shared with whoever polls meanwhile. */
  private pending: Promise<CiRun[]> | null = null;
  /** When each link was last present. */
  private knownRefs = new Map<string, number>();
  /** A link nobody has asked about yet. */
  private hasNewRef = false;
  private retryUntil = 0;
  private failures = 0;
  private seenRunning = new Set<number>();
  private finishedAt = new Map<string, number>();

  /** `query` with no links asks for the runs of the folder's own commit. */
  constructor(query: (refs: CiRef[]) => Promise<CiRun[]>) {
    this.query = query;
  }

  /** Whether to keep polling although nothing is running. */
  isPending(now: number): boolean {
    return this.hasNewRef || now < this.retryUntil;
  }

  async poll(refs: CiRef[], working: boolean, now: number): Promise<CiRun[]> {
    for (const [key, at] of this.knownRefs) if (now - at > KNOWN_LINK_MS) this.knownRefs.delete(key);
    for (const key of refs.map(ciRefKey)) {
      if (!this.knownRefs.has(key)) {
        this.hasNewRef = true;
        this.retryUntil = now + NEW_LINK_RETRY_MS;
      }
      this.knownRefs.set(key, now);
    }

    if (this.pending) return this.pending;

    const active = this.runs.some(isActive) || now < this.retryUntil;
    const waiting = !this.runs.every(isDone);
    if (!active && !waiting && !this.hasNewRef && !working) return this.runs;
    const wait = this.hasNewRef
      ? MIN_GAP_MS
      : active
        ? ACTIVE_POLL_MS
        : working
          ? IDLE_POLL_MS
          : WAITING_POLL_MS;
    if (now - this.askedAt < wait) return this.runs;

    this.hasNewRef = false;
    this.askedAt = now;
    this.pending = this.ask(refs).finally(() => (this.pending = null));
    return this.pending;
  }

  private async ask(refs: CiRef[]): Promise<CiRun[]> {
    let linked: CiRun[] = [];
    try {
      if (refs.length > 0) linked = await this.query(refs);
      this.addKnown(linked);
      // The links may be old, or of other repositories: look at the folder's own commit too.
      if (!linked.some(isActive)) {
        const own = await this.query([]);
        this.runs = [...linked, ...own.filter((run) => !linked.some((l) => l.id === run.id))];
      } else this.runs = linked;
      this.failures = 0;
    } catch {
      this.failures += 1;
      if (this.failures >= MAX_FAILURES) {
        this.runs = this.runs.filter((run) => isDone(run) || linked.some((l) => l.id === run.id));
      }
    }
    return this.runs;
  }

  /** The runs to show: unfinished ones, and for a moment the result of those seen running. */
  visible(runs: CiRun[], now: number): CiRun[] {
    return runs.filter((run) => {
      if (!isDone(run)) {
        this.seenRunning.add(run.id);
        return true;
      }
      if (!this.seenRunning.has(run.id)) return false;
      // A re-run keeps the id of the run, but starts at another time.
      const key = `${run.id}@${run.startedAt}`;
      const finishedAt = this.finishedAt.get(key) ?? now;
      this.finishedAt.set(key, finishedAt);
      return now - finishedAt < RESULT_MS;
    });
  }

  /** Updates what is known with a partial answer, in case the rest of it fails. */
  private addKnown(fresh: CiRun[]): void {
    this.runs = [...fresh, ...this.runs.filter((run) => !fresh.some((f) => f.id === run.id))];
  }
}
