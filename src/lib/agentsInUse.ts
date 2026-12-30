import type { AgentKind, SessionRecord, UsageAccount } from "../types/ipc";

/** The agents that have a session, awake or asleep. Empty: none yet, so nothing is ruled out. */
export function agentsInUse(
  sessions: readonly Pick<SessionRecord, "agentKind" | "activeAgent">[],
): readonly AgentKind[] {
  const used = new Set<AgentKind>();
  for (const { agentKind, activeAgent } of sessions) {
    used.add(agentKind);
    if (activeAgent) used.add(activeAgent);
  }
  used.delete("shell");
  return [...used].sort();
}

export function isAgentInUse(kind: string, used: readonly AgentKind[]): boolean {
  return used.length === 0 || (used as readonly string[]).includes(kind);
}

/** An agent nobody opens here and that has spent nothing takes no room in the title bar. A source
 *  the user set up always shows. */
export function usageWorthShowing(
  accounts: UsageAccount[],
  used: readonly AgentKind[],
): UsageAccount[] {
  return accounts.filter(
    (account) =>
      account.provider === "custom" ||
      isAgentInUse(account.icon, used) || account.windows.some((win) => win.usedPercent > 0),
  );
}
