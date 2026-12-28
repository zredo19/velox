import assert from "node:assert/strict";
import test from "node:test";
import { ciProgress, findCiRefs, TestCounter, type CiRun } from "../src/lib/sessionProgress.ts";
import { ciRefs, feedSessionOutput, shellTests } from "../src/lib/sessionProgressStore.ts";

test("cargo: adds up every test binary and survives chunks cut mid-line", () => {
  const c = new TestCounter();
  c.push("   Compiling velox\nrunning 3 tests\ntest a::b ... ok\ntest a::c ... FAI");
  assert.deepEqual(c.read(), { done: 1, failed: 0, total: 3, estimated: false, finished: false });
  c.push("LED\ntest a::d ... ignored\ntest result: FAILED. 1 passed; 1 failed\n");
  assert.deepEqual(c.read(), { done: 3, failed: 1, total: 3, estimated: false, finished: true });
  c.push("\nrunning 2 tests\ntest e ... ok\n");
  assert.deepEqual(c.read(), { done: 4, failed: 1, total: 5, estimated: false, finished: false });
});

test("node: the total is unknown on the first run and estimated on the next", () => {
  const totals = new Map<string, number>();
  const first = new TestCounter(totals);
  first.push("✔ one (1.2ms)\n✖ two (3ms)\n");
  assert.deepEqual(first.read(), { done: 2, failed: 1, total: null, estimated: false, finished: false });
  first.push("ℹ tests 2\nℹ pass 1\nℹ fail 1\n✖ failing tests:\n✖ two (3ms)\n");
  assert.deepEqual(first.read(), { done: 2, failed: 1, total: 2, estimated: false, finished: true });

  const second = new TestCounter(totals);
  second.push("\u001b[32m✔ one (1.2ms)\u001b[39m\r\n");
  assert.deepEqual(second.read(), { done: 1, failed: 0, total: 2, estimated: true, finished: false });
});

test("vitest, jest, pytest and playwright", () => {
  const vitest = new TestCounter();
  vitest.push(" ✓ tests/a.test.ts (12 tests) 5ms\n ❯ tests/b.test.ts (3 tests | 1 failed) 9ms\n");
  assert.equal(vitest.read()?.done, 15);
  assert.equal(vitest.read()?.failed, 1);
  vitest.push("      Tests  1 failed | 14 passed (15)\n");
  assert.equal(vitest.read()?.finished, true);
  assert.equal(vitest.read()?.total, 15);

  const jest = new TestCounter();
  jest.push("PASS a.test.js\nTests:       3 failed, 495 passed, 498 total\n");
  assert.deepEqual(jest.read(), { done: 498, failed: 3, total: 498, estimated: false, finished: true });

  const pytest = new TestCounter();
  pytest.push("collected 200 items\n\ntests/test_a.py ........   [ 45%]\n");
  assert.deepEqual(pytest.read(), { done: 90, failed: 0, total: 200, estimated: false, finished: false });
  pytest.push("======= 2 failed, 198 passed in 3.21s =======\n");
  assert.equal(pytest.read()?.finished, true);
  assert.equal(pytest.read()?.failed, 2);

  const playwright = new TestCounter();
  playwright.push("Running 80 tests using 4 workers\n[12/80] [chromium] › a.spec.ts\n");
  assert.equal(playwright.read()?.done, 12);
  assert.equal(playwright.read()?.total, 80);
});

test("ordinary output is not taken for tests", () => {
  const c = new TestCounter();
  c.push("test x ... ok\nPruebas 320/495\n[12/80] Building\n[ 70%] linking\n✓ built in 2s\n");
  assert.equal(c.read(), null);
});

test("finds PR and run links, without repeats", () => {
  const text =
    "https://github.com/zredo19/velox/pull/14 https://github.com/zredo19/velox/actions/runs/523/job/9 " +
    "https://github.com/Zredo19/velox/pull/14 https://github.com/zredo19/velox/issues/3";
  assert.deepEqual(
    findCiRefs(text).map((r) => [r.kind, r.id]),
    [["run", 523], ["pr", 14]],
  );
});

test("CI percent is estimated, capped while running, and absent without history", () => {
  const start = Date.parse("2026-12-28T15:00:00Z");
  const run: CiRun = {
    id: 1,
    name: "CI",
    status: "in_progress",
    conclusion: null,
    startedAt: "2026-12-28T15:00:00Z",
    updatedAt: "2026-12-28T15:01:00Z",
    typicalMs: 600_000,
    jobs: [
      { name: "Tests", status: "completed", conclusion: "success", step: null },
      { name: "Build", status: "in_progress", conclusion: null, step: "Compile" },
    ],
  };
  const now = ciProgress(run, start + 420_000);
  assert.equal(now.percent, 70);
  assert.equal(now.detail, "Build · Compile");
  assert.equal(ciProgress(run, start + 9_000_000).percent, 95);
  assert.equal(ciProgress({ ...run, typicalMs: null }, start + 420_000).percent, null);
  const done = { ...run, status: "completed" };
  assert.equal(ciProgress({ ...done, conclusion: "success" }, start).outcome, "passed");
  assert.equal(ciProgress({ ...done, conclusion: "cancelled" }, start).outcome, "failed");
});

test("terminal feed joins links split between chunks and counts tests only in shells", () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  feedSessionOutput("agent", bytes("see https://github.com/zredo19/ve"), false);
  feedSessionOutput("agent", bytes("lox/pull/14 \nrunning 2 tests\n"), false);
  assert.deepEqual(ciRefs("agent"), [{ kind: "pr", id: 14, repo: "zredo19/velox" }]);
  assert.equal(shellTests("agent"), null);
  feedSessionOutput("shell", bytes("running 2 tests\ntest a ... ok\n"), true);
  assert.equal(shellTests("shell")?.counter.read()?.done, 1);
});
