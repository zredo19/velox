import { useSyncExternalStore } from "react";
import {
  getAgentInstallState,
  subscribeAgentInstall,
  type AgentInstallState,
} from "./agentInstall";

/** Live state of the agent installers. */
export function useAgentInstall(): AgentInstallState {
  return useSyncExternalStore(subscribeAgentInstall, getAgentInstallState);
}
