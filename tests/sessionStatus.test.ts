import assert from "node:assert/strict";
import test from "node:test";
import { resolveSessionStatus } from "../src/lib/sessionStatus.ts";

test("resolveSessionStatus maps working, waiting, idle, sleeping, error, and exited", () => {
  assert.deepEqual(
    resolveSessionStatus({ status: "running", exitCode: null, activity: "working", isCompleted: true }),
    { state: "working", hasUnreadDone: false },
  );
  assert.deepEqual(
    resolveSessionStatus({ status: "running", exitCode: null, activity: "blocked", isCompleted: true }),
    { state: "waiting", hasUnreadDone: false },
  );
  assert.deepEqual(
    resolveSessionStatus({ status: "blocked", exitCode: null, activity: null, isCompleted: false }),
    { state: "waiting", hasUnreadDone: false },
  );
  assert.deepEqual(
    resolveSessionStatus({ status: "running", exitCode: null, activity: "idle", isCompleted: false }),
    { state: "idle", hasUnreadDone: false },
  );
  assert.deepEqual(
    resolveSessionStatus({ status: "running", exitCode: null, activity: "idle", isCompleted: true }),
    { state: "idle", hasUnreadDone: true },
  );
  assert.deepEqual(
    resolveSessionStatus({ status: "sleeping", exitCode: null, activity: "working", isCompleted: true }),
    { state: "sleeping", hasUnreadDone: false },
  );
  assert.deepEqual(
    resolveSessionStatus({ status: "exited", exitCode: 1, activity: null, isCompleted: false }),
    { state: "error", hasUnreadDone: false },
  );
  assert.deepEqual(
    resolveSessionStatus({ status: "exited", exitCode: 0, activity: null, isCompleted: false }),
    { state: "exited", hasUnreadDone: false },
  );
});
