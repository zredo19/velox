import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDefaultBranchName,
  formatBranchChipLabel,
  formatReviewPrompt,
  isBranchNameValid,
  shouldRefreshChangesOnActivity,
  slugifyBranchSegment,
  type ReviewComment,
} from "../src/lib/gitReview.ts";
import { groupSessionsByWorkspace } from "../src/lib/workspaces.ts";
import { isVeloxGlobalShortcut } from "../src/lib/shortcuts.ts";
import {
  accountReasonKey,
  groupPendingSpawnRequests,
  spawnAgentLabel,
  truncateTaskPreview,
} from "../src/lib/spawnInbox.ts";
import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import type {
  AccountReason,
  SessionRecord,
  SpawnRequestTicket,
  WorkspaceConfig,
} from "../src/types/ipc.ts";

test("slugifyBranchSegment normalizes accents, punctuation, velox prefix, and length", () => {
  assert.equal(slugifyBranchSegment("Arreglar Login!"), "arreglar-login");
  assert.equal(slugifyBranchSegment("velox/Añadir página"), "anadir-pagina");
  assert.equal(slugifyBranchSegment("   ///---   "), "task");
  const long = slugifyBranchSegment("this-is-a-very-long-title-that-should-be-capped-at-forty-chars");
  assert.ok(long.length <= 40);
  assert.ok(!long.endsWith("-"));
  assert.equal(buildDefaultBranchName("Arreglar login"), "velox/arreglar-login");
  assert.equal(buildDefaultBranchName("", "velox"), "velox/velox");
});

test("isBranchNameValid rejects spaces, traversal, and lock suffixes", () => {
  assert.equal(isBranchNameValid("velox/fix-auth"), true);
  assert.equal(isBranchNameValid("feat/my_branch.1"), true);
  assert.equal(isBranchNameValid(""), false);
  assert.equal(isBranchNameValid("velox/has space"), false);
  assert.equal(isBranchNameValid("velox/a..b"), false);
  assert.equal(isBranchNameValid("/leading"), false);
  assert.equal(isBranchNameValid("trailing/"), false);
  assert.equal(isBranchNameValid("-dash"), false);
  assert.equal(isBranchNameValid("branch.lock"), false);
});

test("formatReviewPrompt produces clean single-line and range bullets", () => {
  const comments: ReviewComment[] = [
    {
      id: "c1",
      file: "src/foo.ts",
      startLine: 42,
      endLine: 42,
      side: "new",
      body: "esto rompe el caso vacío",
    },
    {
      id: "c2",
      file: "src/bar.rs",
      startLine: 14,
      endLine: 10,
      side: "new",
      body: "usa el helper existente\npor favor",
    },
    {
      id: "c3",
      file: "src/old.ts",
      startLine: 7,
      endLine: 7,
      side: "old",
      body: "no borres este guard",
    },
    {
      id: "c4",
      file: "src/empty.ts",
      startLine: 1,
      endLine: 1,
      side: "new",
      body: "   ",
    },
  ];

  const prompt = formatReviewPrompt(comments, "Revisión de tus cambios:");
  assert.equal(
    prompt,
    [
      "Revisión de tus cambios:",
      "- src/foo.ts:42 — esto rompe el caso vacío",
      "- src/bar.rs:10-14 — usa el helper existente por favor",
      "- src/old.ts:7 (removed) — no borres este guard",
    ].join("\n"),
  );
  assert.equal(formatReviewPrompt([], "Header:"), "");
});

test("shouldRefreshChangesOnActivity triggers only on working -> idle transitions", () => {
  assert.equal(shouldRefreshChangesOnActivity("working", "idle"), true);
  assert.equal(shouldRefreshChangesOnActivity("idle", "idle"), false);
  assert.equal(shouldRefreshChangesOnActivity("idle", "working"), false);
  assert.equal(shouldRefreshChangesOnActivity("blocked", "idle"), false);
  assert.equal(shouldRefreshChangesOnActivity(null, "idle"), false);
});

test("formatBranchChipLabel strips velox/ prefix only when long", () => {
  assert.equal(formatBranchChipLabel("velox/fix-login"), "velox/fix-login");
  assert.equal(
    formatBranchChipLabel("velox/refactor-very-long-branch-name"),
    "refactor-very-long-branch-name",
  );
});

test("groupSessionsByWorkspace groups worktree sessions under their repoRoot workspace", () => {
  const workspaces: WorkspaceConfig[] = [
    { id: "ws-velox", name: "velox", path: "C:\\Projects\\velox" },
  ];
  const session: SessionRecord = {
    id: "wt-1",
    title: "fix-login",
    agentKind: "claude",
    activeAgent: "claude",
    presetId: "claude-default",
    profile: null,
    cwd: "C:\\Users\\dev\\.velox\\worktrees\\velox\\fix-login",
    status: "running",
    agentSessionId: null,
    pid: 1234,
    memoryMb: 100,
    createdAt: "2026-12-11T00:00:00Z",
    lastActiveAt: "2026-12-11T00:00:00Z",
    exitCode: null,
    shared: false,
    worktree: {
      repoRoot: "C:\\Projects\\velox",
      path: "C:\\Users\\dev\\.velox\\worktrees\\velox\\fix-login",
      branch: "velox/fix-login",
      baseBranch: "main",
    },
  };

  const grouped = groupSessionsByWorkspace([session], workspaces);
  assert.equal(grouped.workspaceGroups[0].sessions.length, 1);
  assert.equal(grouped.workspaceGroups[0].sessions[0].id, "wt-1");
  assert.equal(grouped.ungrouped.length, 0);
});

test("Ctrl+Shift+D is treated as a Velox global shortcut while plain Ctrl+D stays with the terminal", () => {
  assert.equal(
    isVeloxGlobalShortcut({
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      key: "D",
    } as KeyboardEvent),
    true,
  );
  assert.equal(
    isVeloxGlobalShortcut({
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      key: "d",
    } as KeyboardEvent),
    false,
  );
});

test("groupPendingSpawnRequests groups same-leader pending requests and ignores resolved ones", () => {
  const mk = (
    requestId: string,
    fromSessionId: string,
    fromSessionTitle: string,
    state: SpawnRequestTicket["state"],
    requesterLeaderTitle?: string,
  ): SpawnRequestTicket => ({
    requestId,
    state,
    fromSessionId,
    fromSessionTitle,
    requesterLeaderTitle,
    presetId: "claude-default",
    presetLabel: "Claude Code",
    repoRoot: "C:\\Projects\\velox",
    branch: `velox/${requestId}`,
    baseBranch: "main",
    title: requestId,
    task: `Task for ${requestId}`,
    createdAt: "2026-12-11T00:00:00Z",
    updatedAt: "2026-12-11T00:00:00Z",
  });

  const groups = groupPendingSpawnRequests([
    mk("r1", "lead-1", "srdip", "pending"),
    mk("r2", "lead-1", "srdip", "approved"),
    mk("r3", "worker-1", "fix-auth", "pending", "srdip"),
    mk("r4", "lead-1", "srdip", "pending"),
    mk("r5", "lead-2", "other", "rejected"),
  ]);

  assert.equal(groups.length, 2);
  assert.equal(groups[0].leaderSessionId, "lead-1");
  assert.deepEqual(
    groups[0].requests.map((r) => r.requestId),
    ["r1", "r4"],
  );
  assert.equal(groups[1].leaderSessionId, "worker-1");
  assert.equal(groups[1].requesterLeaderTitle, "srdip");
  assert.equal(truncateTaskPreview("  fix\n  the   login  ", 12), "fix the log…");
  assert.equal(truncateTaskPreview("short", 12), "short");
});

test("approval cards name the account and have a text for every reason", () => {
  const ticket = { presetLabel: "Claude" } as SpawnRequestTicket;
  assert.equal(spawnAgentLabel(ticket), "Claude");
  ticket.account = { name: "trabajo", reason: "fewestWorkers" };
  assert.equal(spawnAgentLabel(ticket), "Claude (trabajo)");
  const reasons: AccountReason[] = [
    "requested",
    "onlyAccount",
    "othersExhausted",
    "mostLeft",
    "fewestWorkers",
    "lowerWeekly",
    "lowerShort",
    "resetsSooner",
    "tie",
    "allExhausted",
  ];
  for (const reason of reasons) {
    assert.ok(accountReasonKey(reason) in en && accountReasonKey(reason) in es, reason);
  }
});
