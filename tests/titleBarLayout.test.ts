import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agentsInUse, isAgentInUse, usageWorthShowing } from "../src/lib/agentsInUse.ts";
import type { AgentKind, UsageAccount } from "../src/types/ipc.ts";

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
    assert.deepEqual(usageWorthShowing([custom], agentsInUse([session("claude")])), [custom]);
  });

  it("drops the usage of an agent with no sessions only while it is at zero", () => {
    const used = agentsInUse([session("claude")]);
    const shown = usageWorthShowing([account("claude", 0), account("codex", 0), account("agy", 6)], used);
    assert.deepEqual(shown.map((a) => a.icon), ["claude", "agy"]);
  });
});

describe("title bar layout", () => {
  it("drags the window from the bar and from the gaps between its controls", () => {
    assert.match(titleBar, /<header\s+data-tauri-drag-region/);
    const groups = titleBar.match(/<div\s+data-tauri-drag-region/g) ?? [];
    assert.ok(groups.length >= 4, `left, center and right groups drag too, got ${groups.length}`);
    assert.match(titleBar, /flex-1 h-full min-w-\[\d+px\]/, "there is always free room to grab");
  });

  it("leaves out the open session, the MCP counter and the connectors button", () => {
    assert.doesNotMatch(titleBar, /velox-titlebar-crumb|activeSession|useMcpSnapshot|onOpenConnectors/);
    assert.match(settings, /openConnectorsPanel\(\)/, "Settings opens the connectors instead");
  });

  it("shows the team only when someone is online or something waits for an answer", () => {
    assert.match(titleBar, /onlinePeers > 0 \|\| pendingIncomingCount > 0/);
    const menu = titleBar.slice(titleBar.indexOf('role="menu"'));
    assert.match(menu, /team\?\.enabled && !showTeam[\s\S]*setTeamPopoverOpen\(true\)/, "the task list stays in the More menu");
  });
});
