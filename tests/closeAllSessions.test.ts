import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { closeAllSessions, summarizeCloseAll } from "../src/lib/closeAllSessions.ts";

const worktree = { path: "C:\\wt" } as never;

describe("summarizeCloseAll", () => {
  it("counts busy agents and worktrees", () => {
    assert.deepEqual(
      summarizeCloseAll(
        [{ id: "a" }, { id: "b", worktree }, { id: "c" }, { id: "d" }],
        { a: "working", b: "blocked", c: null },
      ),
      { total: 4, busy: 2, worktrees: 1 },
    );
  });
});

describe("closeAllSessions", () => {
  it("closes every session, the active one last", async () => {
    const closed: string[] = [];
    const failed = await closeAllSessions(
      [{ id: "a" }, { id: "b" }, { id: "c" }],
      "a",
      async (s) => void closed.push(s.id),
    );
    assert.deepEqual(closed, ["b", "c", "a"]);
    assert.equal(failed, 0);
  });

  it("keeps going when one session fails to close", async () => {
    const closed: string[] = [];
    const failed = await closeAllSessions([{ id: "a" }, { id: "b" }], null, async (s) => {
      if (s.id === "a") throw new Error("nope");
      closed.push(s.id);
    });
    assert.deepEqual(closed, ["b"]);
    assert.equal(failed, 1);
  });
});
