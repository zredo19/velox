import { useMemo } from "react";
import { agentsInUse } from "../lib/agentsInUse";
import type { AgentKind, SessionRecord } from "../types/ipc";

/** The agents that have a session. Same array until the set changes, so memoized parts stay put. */
export function useAgentsInUse(sessions: readonly SessionRecord[]): readonly AgentKind[] {
  const key = agentsInUse(sessions).join(",");
  return useMemo(() => (key ? (key.split(",") as AgentKind[]) : []), [key]);
}
