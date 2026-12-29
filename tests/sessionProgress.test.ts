import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { CiPoller } from "../src/lib/ciPoller.ts";
import { ciProgress, findCiRefs, TestCounter, type CiRef, type CiRun } from "../src/lib/sessionProgress.ts";
import { ciRefs, feedSessionOutput, forgetSessionFeed, onSessionFeed, sessionCiPoller, shellTests } from "../src/lib/sessionProgressStore.ts";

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

const encode = (s: string) => new TextEncoder().encode(s);

test("cargo: a new command starts from zero, the next binary does not", () => {
  const c = new TestCounter();
  c.push("    Finished `test` profile\n     Running unittests src/lib.rs\nrunning 2 tests\n");
  c.push("test a ... ok\ntest b ... FAILED\ntest result: FAILED. 1 passed; 1 failed; 0 ignored\n");
  c.push("   Compiling velox\n    Finished `test` profile\nrunning 2 tests\ntest a ... ok\n");
  assert.deepEqual(c.read(), { done: 1, failed: 0, total: 2, estimated: false, finished: false });
  c.push("test b ... ok\ntest result: ok. 2 passed; 0 failed; 0 ignored\n");
  c.push("     Running tests/it.rs\nrunning 1 test\ntest c ... ok\n");
  assert.equal(c.read()?.total, 3);
});

test("cargo: the result line ends a binary whose tests were not listed", () => {
  const c = new TestCounter();
  c.push("running 495 tests\n......\ntest result: FAILED. 493 passed; 2 failed; 0 ignored; 0 measured\n");
  assert.deepEqual(c.read(), { done: 495, failed: 2, total: 495, estimated: false, finished: true });
});

test("another runner, or the same one again, is counted after a finished run", () => {
  const c = new TestCounter();
  c.push("running 1 test\ntest a ... ok\ntest result: ok. 1 passed; 0 failed\n");
  c.push("✔ one (1ms)\n✔ two (1ms)\nℹ tests 2\nℹ fail 0\n");
  assert.deepEqual(c.read(), { done: 2, failed: 0, total: 2, estimated: false, finished: true });
  c.push("✔ one (1ms)\n");
  assert.equal(c.read()?.finished, false);
  assert.equal(c.read()?.done, 1);
});

test("failures are counted however the summary is written", () => {
  const vitest = new TestCounter();
  vitest.push(" ❯ a.test.ts (3 tests | 3 failed) 9ms\n      Tests  3 failed (3)\n");
  assert.deepEqual(vitest.read(), { done: 3, failed: 3, total: 3, estimated: false, finished: true });
  const mixed = new TestCounter();
  mixed.push(" ✓ a.test.ts (3 tests) 9ms\n      Tests  1 failed | 1 passed | 1 skipped (3)\n");
  assert.equal(mixed.read()?.failed, 1);

  const playwright = new TestCounter();
  playwright.push("Running 80 tests using 4 workers\n[80/80] a\n  2 failed\n    a.spec.ts\n");
  assert.equal(playwright.read()?.finished, true);
  playwright.push("  78 passed (5.0s)\n");
  assert.deepEqual(playwright.read(), { done: 80, failed: 2, total: 80, estimated: false, finished: true });

  const pytest = new TestCounter();
  pytest.push("collected 5 items\n===== 1 failed, 1 passed, 3 errors in 0.50s =====\n");
  assert.equal(pytest.read()?.failed, 4);
});

test("a link cut in the middle of its number is not another pull request", () => {
  feedSessionOutput("cut", encode("https://github.com/zredo19/velox/pull/1"), false);
  assert.deepEqual(ciRefs("cut"), []);
  feedSessionOutput("cut", encode("4\r\n"), false);
  assert.deepEqual(ciRefs("cut").map((r) => r.id), [14]);
});

test("a shell wakes its strip when tests start, and drops a cancelled run", () => {
  let woken = 0;
  onSessionFeed("tab", () => (woken += 1));
  feedSessionOutput("tab", encode("   Compiling a\r\n"), true);
  feedSessionOutput("tab", encode("   Compiling b\r\nrunning 495 tests\r\n"), true);
  assert.equal(woken, 1);
  feedSessionOutput("tab", encode("test a ... ok\r\n"), true);
  assert.equal(woken, 1);
  feedSessionOutput("tab", encode("^C\r\nPS D:\\Workspace\\velox> "), true);
  assert.equal(shellTests("tab")?.counter.read(), null);
});

test("other output does not make an unfinished shell run look recent", async () => {
  feedSessionOutput("quiet", encode("running 5 tests\r\ntest a ... ok\r\n"), true);
  await new Promise((r) => setTimeout(r, 30));
  feedSessionOutput("quiet", encode("something else\r\n"), true);
  assert.ok(shellTests("quiet")!.ageMs >= 25);
});

const ciRun = (id: number, status: string): CiRun => ({
  id,
  name: "CI",
  status,
  conclusion: status === "completed" ? "success" : null,
  startedAt: "",
  updatedAt: "",
  typicalMs: null,
  jobs: [],
});
const pr: CiRef = { kind: "pr", id: 11, repo: "zredo19/velox" };

test("CI: a new link is asked about again while GitHub has not started its run", async () => {
  let answer: CiRun[] = [];
  const poller = new CiPoller(async () => answer);
  assert.deepEqual(await poller.poll([pr], false, 1_000_000), []);
  assert.equal(poller.isPending(1_000_000), true);
  answer = [ciRun(1, "queued")];
  assert.deepEqual(await poller.poll([pr], false, 1_005_000), [], "not asked too often");
  assert.equal((await poller.poll([pr], false, 1_020_000)).length, 1);
  answer = [];
  await poller.poll([pr], false, 1_040_000);
  assert.equal(poller.isPending(2_000_000), false);
});

test("CI: an old link does not hide the runs of the folder's commit", async () => {
  const poller = new CiPoller(async (refs) =>
    refs.length > 0 ? [ciRun(1, "completed")] : [ciRun(1, "completed"), ciRun(2, "in_progress")],
  );
  assert.deepEqual((await poller.poll([pr], true, 1_000_000)).map((r) => r.id), [1, 2]);
});

test("CI: a failed request keeps the last state, but not forever", async () => {
  let fail = false;
  const poller = new CiPoller(async () => {
    if (fail) throw new Error("timeout");
    return [ciRun(1, "in_progress")];
  });
  let now = 1_000_000;
  await poller.poll([], true, now);
  fail = true;
  assert.equal((await poller.poll([], false, (now += 20_000))).length, 1);
  for (let i = 0; i < 5; i++) await poller.poll([], false, (now += 20_000));
  assert.deepEqual(await poller.poll([], false, now), []);
});

test("a shell keeps a vitest run whose lines look like a prompt", () => {
  feedSessionOutput("vitest", encode(" ✓ a.test.ts (3 tests) 9ms\r\n ❯ b.test.ts (3 tests | 1 failed) 9ms\r\n"), true);
  feedSessionOutput("vitest", encode(" ❯ src/x.ts:3:5\r\n      Tests  1 failed | 5 passed (6)\r\n"), true);
  const tests = shellTests("vitest")?.counter.read();
  assert.deepEqual(tests, { done: 6, failed: 1, total: 6, estimated: false, finished: true });
});

test("a shell strip wakes for a repeated result and after a long pause", () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    let woken = 0;
    onSessionFeed("again", () => (woken += 1));
    const jest = encode("Tests:       5 passed, 5 total\r\n");
    feedSessionOutput("again", jest, true);
    const mark = shellTests("again")!.counter.mark;
    mock.timers.tick(60_000);
    feedSessionOutput("again", jest, true);
    assert.equal(woken, 2);
    assert.notEqual(shellTests("again")!.counter.mark, mark);
    assert.equal(shellTests("again")!.ageMs, 0);

    feedSessionOutput("again", encode("running 9 tests\r\ntest a ... ok\r\n"), true);
    assert.equal(woken, 3);
    mock.timers.tick(240_000);
    feedSessionOutput("again", encode("test slow ... ok\r\n"), true);
    assert.equal(woken, 4);
  } finally {
    mock.timers.reset();
  }
});

test("CI: the linked result survives a failure of the second request", async () => {
  let linked = ciRun(1, "in_progress");
  const poller = new CiPoller(async (refs) => {
    if (refs.length === 0) throw new Error("timeout");
    return [linked];
  });
  let now = 1_000_000;
  await poller.poll([pr], true, now);
  linked = ciRun(1, "completed");
  for (let i = 0; i < 7; i++) {
    const runs = await poller.poll([pr], true, (now += 60_000));
    assert.deepEqual(runs.map((r) => r.status), ["completed"]);
  }
});

test("CI: a run waiting for approval is asked about slowly, not every 20 s", async () => {
  let asked = 0;
  const poller = new CiPoller(async () => {
    asked += 1;
    return [ciRun(1, "waiting")];
  });
  let now = 1_000_000;
  await poller.poll([], true, now);
  for (let i = 0; i < 30; i++) await poller.poll([], false, (now += 20_000));
  assert.ok(asked >= 2 && asked <= 4, `asked ${asked} times in 10 minutes`);
});

test("CI: a link that comes back is not new", async () => {
  const other: CiRef = { ...pr, id: 12 };
  const poller = new CiPoller(async () => []);
  await poller.poll([pr], true, 1_000_000);
  await poller.poll([other], true, 1_020_000);
  await poller.poll([pr], true, 1_500_000);
  assert.equal(poller.isPending(1_500_000), false);
});

test("CI: a poll during a request gets its answer, and its new link is not forgotten", async () => {
  let answer = (_: CiRun[]) => {};
  const poller = new CiPoller(() => new Promise((resolve) => (answer = resolve)));
  const first = poller.poll([], true, 1_000_000);
  const second = poller.poll([pr], false, 1_002_000);
  assert.equal(poller.isPending(1_002_000), true);
  answer([ciRun(1, "in_progress")]);
  assert.equal((await first).length, 1);
  assert.equal((await second).length, 1);
});

test("CI: a linked run that waits stays while the second request fails", async () => {
  const poller = new CiPoller(async (refs) => {
    if (refs.length === 0) throw new Error("timeout");
    return [ciRun(1, "waiting")];
  });
  let now = 1_000_000;
  for (let i = 0; i < 8; i++)
    assert.equal((await poller.poll([pr], true, (now += 60_000))).length, 1);
});

test("CI: a re-run of the same run shows its own result", () => {
  const poller = new CiPoller(async () => []);
  const first = { ...ciRun(1, "in_progress"), startedAt: "2026-12-28T10:00:00Z" };
  const second = { ...first, startedAt: "2026-12-28T10:05:00Z" };
  const old = ciRun(2, "completed");
  assert.deepEqual(poller.visible([first, old], 0), [first]);
  assert.equal(poller.visible([{ ...first, status: "completed" }], 10_000).length, 1);
  assert.equal(poller.visible([{ ...first, status: "completed" }], 60_000).length, 1);
  assert.equal(poller.visible([{ ...first, status: "completed" }], 75_000).length, 0);
  assert.equal(poller.visible([second], 80_000).length, 1);
  assert.equal(poller.visible([{ ...second, status: "completed" }], 300_000).length, 1);
});

test("CI: what is known about a session outlives its strip", () => {
  const create = () => new CiPoller(async () => []);
  const poller = sessionCiPoller("tabs", create);
  assert.equal(sessionCiPoller("tabs", create), poller);
  forgetSessionFeed("tabs");
  assert.notEqual(sessionCiPoller("tabs", create), poller);
});

test("a redrawn list of many links wakes the strip only once per link", () => {
  let woken = 0;
  onSessionFeed("many", () => (woken += 1));
  const list = [1, 2, 3, 4, 5, 6].map((id) => `https://github.com/zredo19/velox/pull/${id}\r\n`);
  for (let i = 0; i < 5; i++) for (const line of list) feedSessionOutput("many", encode(line), false);
  assert.equal(woken, 6);
  assert.equal(ciRefs("many").length, 4);
});

test("CI: a run still going is followed after its link is pushed out by newer ones", async () => {
  const other: CiRef = { ...pr, id: 12 };
  const asked: string[] = [];
  let status = "in_progress";
  const poller = new CiPoller(async (refs) => {
    asked.push(refs.map((r) => `${r.kind}${r.id}`).join());
    if (refs.some((r) => r.id === pr.id || r.kind === "run"))
      return [{ ...ciRun(7, status), repo: pr.repo }];
    return [];
  });
  await poller.poll([pr], true, 1_000_000);
  const runs = await poller.poll([other], true, 1_020_000);
  assert.deepEqual(runs.map((r) => r.id), [7]);
  assert.ok(asked.includes("run7"));
  poller.visible(runs, 1_020_000);

  status = "completed";
  const done = await poller.poll([other], true, 1_040_000);
  assert.equal(poller.visible(done, 1_040_000)[0]?.status, "completed");
  const later = await poller.poll([other], true, 1_060_000);
  assert.equal(poller.visible(later, 1_060_000).length, 1, "its result stays for a moment");
});

test("CI: the last answer is there at once when the strip comes back", async () => {
  const poller = new CiPoller(async () => [ciRun(1, "in_progress")]);
  assert.deepEqual(poller.known, []);
  await poller.poll([], true, 1_000_000);
  assert.deepEqual(poller.known.map((r) => r.id), [1]);
});

test("CI: running runs come before finished ones", () => {
  const poller = new CiPoller(async () => []);
  poller.visible([ciRun(1, "in_progress"), ciRun(2, "in_progress")], 0);
  const shown = poller.visible([ciRun(1, "completed"), ciRun(2, "in_progress")], 1_000);
  assert.deepEqual(shown.map((r) => r.id), [2, 1]);
});
