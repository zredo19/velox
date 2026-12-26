import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  INITIAL_AGENT_INSTALL_STATE,
  dispatchAgentInstall,
  getAgentInstallState,
  installedPresetOf,
  isInstalling,
  missingAgentKinds,
  reduceAgentInstall,
  requestAgentInstall,
  subscribeAgentInstall,
  type AgentInstallAction,
} from "../src/lib/agentInstall.ts";
import type { AgentKind, AgentPreset } from "../src/types/ipc.ts";

const preset = (
  id: string,
  kind: AgentKind,
  installed: boolean,
  profile: string | null = null,
): AgentPreset => ({
  id,
  kind,
  label: id,
  profile,
  description: "",
  accentColor: "#fff",
  command: kind,
  args: [],
  installed,
});

const run = (...actions: AgentInstallAction[]) =>
  actions.reduce(reduceAgentInstall, INITIAL_AGENT_INSTALL_STATE);

const started = { type: "started", kind: "codex", sessionId: "s1" } as const;
const finished = (installed: boolean, sessionId = "s1") =>
  ({ type: "finished", event: { sessionId, kind: "codex", installed } }) as const;

test("installing asks first, then runs, then reports the result", () => {
  const asked = run({ type: "ask", kind: "codex" });
  assert.equal(asked.asking, "codex");
  assert.deepEqual(asked.jobs, [], "nothing runs before the user confirms");

  const running = reduceAgentInstall(asked, started);
  assert.equal(running.asking, null);
  assert.equal(running.startedCount, 1);
  assert.equal(isInstalling(running, "codex"), true);

  assert.equal(reduceAgentInstall(running, finished(true)).jobs[0].phase, "installed");
  assert.equal(reduceAgentInstall(running, finished(false)).jobs[0].phase, "failed");
});

test("cancelling starts nothing", () => {
  assert.deepEqual(run({ type: "ask", kind: "claude" }, { type: "cancel" }), INITIAL_AGENT_INSTALL_STATE);
});

test("PowerShell and an agent already being installed cannot be asked for", () => {
  assert.equal(run({ type: "ask", kind: "shell" }).asking, null);
  assert.equal(run(started, { type: "ask", kind: "codex" }).asking, null);
  assert.equal(run(started, { type: "ask", kind: "claude" }).asking, "claude");
});

test("an end announced before the start call returns is not lost", () => {
  const state = run(finished(false), started);
  assert.deepEqual(state.jobs, [{ kind: "codex", sessionId: "s1", phase: "failed" }]);
});

test("a retry replaces the failed job of the same agent", () => {
  const state = run(started, finished(false), { ...started, sessionId: "s2" });
  assert.deepEqual(state.jobs, [{ kind: "codex", sessionId: "s2", phase: "running" }]);
});

test("checking again turns a failed or running job into installed once detected", () => {
  const failed = run(started, finished(false));
  assert.equal(
    reduceAgentInstall(failed, { type: "detected", presets: [preset("codex", "codex", false)] }),
    failed,
  );
  const presets = [preset("codex", "codex", true)];
  assert.equal(reduceAgentInstall(failed, { type: "detected", presets }).jobs[0].phase, "installed");
  assert.equal(run(started, { type: "detected", presets }).jobs[0].phase, "installed");
});

test("dismiss removes only that agent", () => {
  const state = run(started, { type: "started", kind: "claude", sessionId: "s2" }, { type: "dismiss", kind: "codex" });
  assert.deepEqual(state.jobs.map((j) => j.kind), ["claude"]);
});

test("missing agents are listed once per kind and never include PowerShell", () => {
  assert.deepEqual(
    missingAgentKinds([
      preset("claude-a", "claude", false, "a"),
      preset("claude-b", "claude", false, "b"),
      preset("agy", "agy", true),
      preset("codex", "codex", false),
      preset("shell", "shell", false),
    ]),
    ["claude", "codex"],
  );
});

test("sign-in opens the default account before a named profile", () => {
  const presets = [preset("agy-x", "agy", true, "x"), preset("agy", "agy", true), preset("codex", "codex", false)];
  assert.equal(installedPresetOf(presets, "agy")?.id, "agy");
  assert.equal(installedPresetOf(presets.slice(0, 1), "agy")?.id, "agy-x");
  assert.equal(installedPresetOf(presets, "codex"), null);
});

test("the shared store notifies only on real changes", () => {
  let calls = 0;
  const unsubscribe = subscribeAgentInstall(() => (calls += 1));
  requestAgentInstall("opencode");
  assert.equal(getAgentInstallState().asking, "opencode");
  dispatchAgentInstall({ type: "cancel" });
  dispatchAgentInstall({ type: "cancel" });
  assert.equal(calls, 2);
  unsubscribe();
  requestAgentInstall("opencode");
  assert.equal(calls, 2);
  dispatchAgentInstall({ type: "cancel" });
});

test("the UI never sends a command: only the agent and a tab title cross to Rust", () => {
  const api = readFileSync(new URL("../src/lib/agentInstallApi.ts", import.meta.url), "utf8");
  const call = /invoke<SessionRecord>\("install_agent", \{([^}]*)\}/.exec(api);
  assert.ok(call, "install_agent call not found");
  assert.deepEqual(
    call[1].split(",").map((part) => part.split(":")[0].trim()).filter(Boolean).sort(),
    ["cols", "kind", "rows", "title"],
  );
});
