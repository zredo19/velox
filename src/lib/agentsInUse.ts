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

/** The accounts with an awake session, as usage meter ids ("claude:trabajo", "agy:default"). */
export function openAccounts(
  sessions: readonly Pick<SessionRecord, "agentKind" | "activeAgent" | "profile" | "status">[],
): readonly string[] {
  const open = new Set<string>();
  for (const { agentKind, activeAgent, profile, status } of sessions) {
    if (status === "sleeping" || status === "exited") continue;
    const kind = activeAgent && activeAgent !== "shell" ? activeAgent : agentKind;
    if (kind !== "shell") open.add(`${kind}:${profile ?? "default"}`);
  }
  return [...open].sort();
}

/** Only the accounts that are open. A source the user set up always shows. */
export function usageOfOpenAccounts(
  accounts: UsageAccount[],
  open: readonly string[],
): UsageAccount[] {
  const ids = (account: UsageAccount) => [account.id, ...(account.aliases ?? [])];
  const known = new Set(accounts.flatMap(ids));
  // The account of a session can be unknown: then every one of its agent may be the open one.
  const unknownKinds = new Set(open.filter((id) => !known.has(id)).map((id) => id.split(":")[0]));
  return accounts.filter(
    (account) =>
      account.provider === "custom" ||
      ids(account).some((id) => open.includes(id)) ||
      unknownKinds.has(account.provider),
  );
}
