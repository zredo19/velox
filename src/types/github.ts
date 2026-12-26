// Mirrors `src-tauri/src/git/github.rs`.

export type GhState =
  | "ok"
  | "ghMissing"
  | "notAuthenticated"
  | "notGithub"
  | "noPr"
  | "error";

export interface GhPrCheck {
  name: string;
  url: string;
  outcome: "passed" | "failed" | "running" | "skipped";
}

export interface GhReviewThread {
  path: string;
  line: number | null;
  url: string;
  comments: { author: string; body: string }[];
}

export interface GhPrStatus {
  state: GhState;
  message: string | null;
  number: number;
  url: string;
  passed: number;
  failed: number;
  running: number;
  failedChecks: GhPrCheck[];
  threads: GhReviewThread[];
  unresolved: number;
  moreThreads: boolean;
  threadsError: string | null;
}

export interface GhFailedCheckLog {
  name: string;
  url: string;
  log: string;
  note: string | null;
}

export interface GhIssueSummary {
  number: number;
  title: string;
  labels: string[];
}

export interface GhIssueList {
  state: GhState;
  message: string | null;
  issues: GhIssueSummary[];
}

export interface GhIssueDetail {
  number: number;
  title: string;
  url: string;
  body: string;
  bodyTruncated: boolean;
}
