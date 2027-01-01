import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentsInUse, isAgentInUse, openAccounts, usageOfOpenAccounts } from "../src/lib/agentsInUse.ts";
import type { AgentKind, SessionStatus, UsageAccount } from "../src/types/ipc.ts";

const titleBar = readFileSync(new URL("../src/components/TitleBar.tsx", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/components/SettingsModal.tsx", import.meta.url), "utf8");

const session = (agentKind: AgentKind, activeAgent: AgentKind | null = null) => ({ agentKind, activeAgent });
const account = (icon: string, usedPercent: number) =>
  ({ id: `${icon}:default`, icon, windows: [{ label: "5h", scope: "short", usedPercent, resetsAt: null }] }) as unknown as UsageAccount;

describe("agents in use", () => {
  it("counts the agent a session was opened with and the one running in it", () => {
    const used = agentsInUse([session("claude"), session("shell", "agy")]);
    assert.equal(isAgentInUse("claude", used), true);
    assert.equal(isAgentInUse("agy", used), true);
    assert.equal(isAgentInUse("codex", used), false);
  });

  it("shows every agent until there is a session with one", () => {
    for (const used of [agentsInUse([]), agentsInUse([session("shell")])]) {
      assert.equal(isAgentInUse("codex", used), true);
      assert.equal(isAgentInUse("opencode", used), true);
    }
  });

  it("keeps a source the user set up, even at zero", () => {
    const custom = { ...account("shell", 0), provider: "custom" } as UsageAccount;
    assert.deepEqual(usageOfOpenAccounts([custom], ["claude:default"]), [custom]);
  });

  const tab = (agentKind: AgentKind, profile: string | null, status: SessionStatus = "idle", activeAgent: AgentKind | null = null) =>
    ({ agentKind, activeAgent, profile, status });
  const meter = (id: string, aliases: string[] = []) =>
    ({ id, provider: id.split(":")[0], aliases, windows: [] }) as unknown as UsageAccount;
  const meters = ["claude:personal", "claude:trabajo", "agy:personal", "agy:trabajo"].map((id) => meter(id));
  const shownFor = (...tabs: ReturnType<typeof tab>[]) =>
    usageOfOpenAccounts(meters, openAccounts(tabs)).map((a) => a.id);

  it("shows the usage of the accounts with an open session, and no other", () => {
    assert.deepEqual(shownFor(tab("claude", "personal")), ["claude:personal"]);
    assert.deepEqual(
      shownFor(tab("claude", "personal"), tab("claude", "trabajo"), tab("claude", "trabajo"), tab("agy", "trabajo", "running", "agy")),
      ["claude:personal", "claude:trabajo", "agy:trabajo"],
    );
    assert.deepEqual(shownFor(tab("claude", "personal"), tab("agy", "trabajo", "sleeping"), tab("agy", "personal", "exited")), ["claude:personal"]);
    assert.deepEqual(shownFor(tab("shell", null)), []);
  });

  it("finds an account through another profile signed in to it", () => {
    assert.equal(usageOfOpenAccounts([meter("claude:default", ["claude:trabajo"])], ["claude:trabajo"]).length, 1);
  });

  it("shows every account of the agent when the one of the session is unknown", () => {
    assert.deepEqual(shownFor(tab("agy", null)), ["agy:personal", "agy:trabajo"]);
  });

  it("does not take the account of the tab for another agent running in it", () => {
    assert.deepEqual(shownFor(tab("claude", "trabajo", "running", "agy")), ["agy:personal", "agy:trabajo"]);
    const withDefault = [meter("claude:default"), meter("claude:trabajo")];
    assert.deepEqual(
      usageOfOpenAccounts(withDefault, openAccounts([tab("shell", null, "running", "claude")])).map((a) => a.id),
      ["claude:default", "claude:trabajo"],
    );
  });
});

describe("title bar layout", () => {
  it("drags the window from the bar and from the gaps between its controls", () => {
    assert.match(titleBar, /<header\s+data-tauri-drag-region/);
    const groups = titleBar.match(/<div\s+data-tauri-drag-region/g) ?? [];
    assert.ok(groups.length >= 4, `left, center and right groups drag too, got ${groups.length}`);
    assert.match(titleBar, /flex-1 h-full min-w-\[\d+px\]/, "there is always free room to grab");
  });

  it("leaves the double click to Tauri, which already maximizes from every drag region", () => {
    assert.doesNotMatch(titleBar, /onDoubleClick/);
  });

  it("leaves out the open session, the MCP counter and the connectors button", () => {
    assert.doesNotMatch(titleBar, /velox-titlebar-crumb|activeSession|useMcpSnapshot|onOpenConnectors/);
    assert.match(settings, /openConnectorsPanel\(\)/, "Settings opens the connectors instead");
  });

  it("shrinks the full control notice instead of cutting it", () => {
    const chip = titleBar.slice(titleBar.indexOf("{fullControlLabel && ("), titleBar.indexOf("<FlowActiveChip"));
    assert.match(chip, /min-w-\[38px\] shrink!/);
    assert.match(chip, /min-w-0 max-w-\[180px\] truncate/);
  });

  it("shows the team only when someone is online or something waits for an answer", () => {
    assert.match(titleBar, /onlinePeers > 0 \|\| pendingIncomingCount > 0/);
    const menu = titleBar.slice(titleBar.indexOf('role="menu"'));
    assert.match(menu, /team\?\.enabled && !showTeam[\s\S]*setTeamPopoverOpen\(true\)/, "the task list stays in the More menu");
  });
});
