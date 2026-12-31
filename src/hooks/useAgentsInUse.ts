import { useMemo } from "react";
import { agentsInUse, openAccounts } from "../lib/agentsInUse";
import type { AgentKind, SessionRecord } from "../types/ipc";

/** The agents that have a session. Same array until the set changes, so memoized parts stay put. */
export function useAgentsInUse(sessions: readonly SessionRecord[]): readonly AgentKind[] {
  const key = agentsInUse(sessions).join(",");
  return useMemo(() => (key ? (key.split(",") as AgentKind[]) : []), [key]);
}

/** The accounts with an awake session. Same array until the set changes. */
export function useOpenAccounts(sessions: readonly SessionRecord[]): readonly string[] {
  const key = openAccounts(sessions).join(",");
  return useMemo(() => (key ? key.split(",") : []), [key]);
}
