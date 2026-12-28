import { ciRefKey, type CiRef, type CiRun } from "./sessionProgress.ts";

const ACTIVE_POLL_MS = 20_000;
/** With nothing running, CI is looked at this often, and only while the agent works. */
const IDLE_POLL_MS = 60_000;
/** Links on screen can change often; GitHub is not asked more than once in this time. */
const MIN_GAP_MS = 10_000;
/** GitHub takes a while to start the runs of a pull request that was just opened. */
const NEW_LINK_RETRY_MS = 120_000;
/** After this many failed requests in a row the last known state is dropped. */
const MAX_FAILURES = 5;

const isActive = (run: CiRun) => run.status !== "completed";

/** Decides when to ask GitHub for a session's runs, and keeps the last answer. */
export class CiPoller {
  private readonly query: (refs: CiRef[]) => Promise<CiRun[]>;
  private runs: CiRun[] = [];
  private askedAt = 0;
  private knownRefs = new Set<string>();
  /** A link nobody has asked about yet. */
  private hasNewRef = false;
  private retryUntil = 0;
  private failures = 0;

  /** `query` with no links asks for the runs of the folder's own commit. */
  constructor(query: (refs: CiRef[]) => Promise<CiRun[]>) {
    this.query = query;
  }

  /** Whether to keep polling although nothing is running. */
  isPending(now: number): boolean {
    return this.hasNewRef || now < this.retryUntil;
  }

  async poll(refs: CiRef[], working: boolean, now: number): Promise<CiRun[]> {
    const keys = refs.map(ciRefKey);
    if (keys.some((key) => !this.knownRefs.has(key))) {
      this.hasNewRef = true;
      this.retryUntil = now + NEW_LINK_RETRY_MS;
    }
    this.knownRefs = new Set(keys);

    const active = this.runs.some(isActive) || now < this.retryUntil;
    if (!active && !this.hasNewRef && !working) return this.runs;
    const wait = this.hasNewRef ? MIN_GAP_MS : active ? ACTIVE_POLL_MS : IDLE_POLL_MS;
    if (now - this.askedAt < wait) return this.runs;

    this.hasNewRef = false;
    this.askedAt = now;
    try {
      const linked = refs.length > 0 ? await this.query(refs) : [];
      this.addKnown(linked);
      // The links may be old, or of other repositories: look at the folder's own commit too.
      if (!linked.some(isActive)) {
        const own = await this.query([]);
        this.runs = [...linked, ...own.filter((run) => !linked.some((l) => l.id === run.id))];
      } else this.runs = linked;
      this.failures = 0;
    } catch {
      this.failures += 1;
      if (this.failures >= MAX_FAILURES) this.runs = this.runs.filter((run) => !isActive(run));
    }
    return this.runs;
  }

  /** Updates what is known with a partial answer, in case the rest of it fails. */
  private addKnown(fresh: CiRun[]): void {
    this.runs = [...fresh, ...this.runs.filter((run) => !fresh.some((f) => f.id === run.id))];
  }
}
