/**
 * Pure helpers for the GitHub features: prompts built from text other people wrote (quoted and
 * stripped of control bytes), issue branch names and filtering, and PR polling rules.
 */
import type {
  GhFailedCheckLog,
  GhIssueDetail,
  GhIssueSummary,
  GhPrStatus,
  PrWatchEntry,
} from "../types/github.ts";
import { slugifyBranchSegment } from "./gitReview.ts";
import { INVISIBLE } from "./untrustedText.ts";

export const PR_POLL_MS = 30_000;
/** GitHub takes a while to register the checks of a new pull request or push. */
export const PR_WAIT_FOR_CHECKS_MS = 5 * 60_000;
/** Budget for all review comment text in one prompt. Logs are bounded by the backend. */
export const MAX_PROMPT_COMMENT_CHARS = 16_000;

// CSI, OSC (never past the end of its line), then any leftover ESC.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b\n]*(?:\x07|\x1b\\)?|\x1b/g;
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

export function sanitizeExternal(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").replace(ANSI, "").replace(CONTROLS, "").replace(INVISIBLE, "");
}

const oneLine = (raw: string) => sanitizeExternal(raw).replace(/\s+/g, " ").trim();

/** Every line gets a `>` prefix, so nothing inside can pose as text of ours. */
export function quoteBlock(raw: string): string {
  return sanitizeExternal(raw)
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

export interface PrPromptLabels {
  intro: string;
  warning: string;
  checks: string;
  comments: string;
  noLog: string;
  /** Contains `{count}`. */
  omitted: string;
}

export function formatPrFixPrompt(
  status: GhPrStatus,
  logs: readonly GhFailedCheckLog[],
  labels: PrPromptLabels,
): string {
  const out = [`${labels.intro} ${oneLine(status.url)}`, labels.warning];

  if (logs.length > 0) {
    out.push("", `${labels.checks}:`);
    for (const check of logs) {
      out.push(`- ${oneLine(check.name)} (${oneLine(check.url)})`);
      out.push(
        check.log.trim()
          ? quoteBlock(check.log.trimEnd())
          : `${labels.noLog}${check.note ? `: ${oneLine(check.note)}` : ""}`,
      );
    }
  }

  if (status.threads.length > 0) {
    out.push("", `${labels.comments}:`);
    let budget = MAX_PROMPT_COMMENT_CHARS;
    let included = 0;
    for (const thread of status.threads) {
      const text = thread.comments.map((c) => `${oneLine(c.author)}: ${c.body.trim()}`).join("\n");
      if (text.length > budget && included > 0) break;
      const where = thread.line === null ? thread.path : `${thread.path}:${thread.line}`;
      out.push(`- ${oneLine(where)} (${oneLine(thread.url)})`, quoteBlock(text.slice(0, budget)));
      budget = Math.max(0, budget - text.length);
      included += 1;
    }
    const omitted = status.unresolved - included;
    if (omitted > 0) out.push(labels.omitted.replace("{count}", String(omitted)));
  }

  return out.join("\n");
}

export interface IssuePromptLabels {
  intro: string;
  warning: string;
  truncated: string;
  empty: string;
}

export function formatIssuePrompt(issue: GhIssueDetail, labels: IssuePromptLabels): string {
  const body = issue.body.trim() || labels.empty;
  const out = [
    `${labels.intro} ${oneLine(issue.url)}`,
    labels.warning,
    "",
    quoteBlock(`#${issue.number} ${oneLine(issue.title)}\n\n${body}`),
  ];
  if (issue.bodyTruncated) out.push(labels.truncated);
  return out.join("\n");
}

export function buildIssueBranchName(number: number, title: string): string {
  return slugifyBranchSegment(`issue-${number}-${title}`);
}

/** Every word of the query must appear in the number, title or labels. */
export function filterIssues(
  issues: readonly GhIssueSummary[],
  query: string,
): GhIssueSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return issues.filter((issue) => {
    const haystack = `#${issue.number} ${issue.title} ${issue.labels.join(" ")}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

export function prNeedsFix(status: GhPrStatus): boolean {
  return status.state === "ok" && (status.failed > 0 || status.unresolved > 0);
}

/**
 * Poll only while someone is looking and there is something left to finish: running checks, a
 * failed fetch, or checks that may still appear. `watchedMs`: time since this PR was first shown.
 */
export function shouldPollPr(
  status: GhPrStatus | null,
  visible: boolean,
  watchedMs: number,
): boolean {
  if (!visible || !status) return false;
  if (status.state === "error") return true;
  if (status.state !== "ok") return false;
  const noChecks = status.passed + status.failed + status.running === 0;
  return status.running > 0 || (noChecks && watchedMs < PR_WAIT_FOR_CHECKS_MS);
}

/** Matches a backend PR watcher entry to the session shown in `PrStatusRow`. */
export function findPrWatchEntry(
  entries: readonly PrWatchEntry[],
  cwd: string,
  branch?: string | null,
): PrWatchEntry | null {
  const normPath = (p: string) =>
    p.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const targetCwd = normPath(cwd);
  if (targetCwd) {
    const byCwd = entries.find((e) => normPath(e.cwd) === targetCwd);
    if (byCwd) return byCwd;
  }
  const targetBranch = branch?.trim();
  if (targetBranch) {
    const byBranch = entries.find((e) => e.branch === targetBranch);
    if (byBranch) return byBranch;
  }
  return null;
}
