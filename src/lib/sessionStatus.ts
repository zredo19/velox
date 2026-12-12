import type { SessionStatus } from "../types/ipc";
import type { AgentActivity } from "./agentActivity";

/**
 * Unified session display states matching the mobile app vocabulary:
 * Working / Waiting for you / Idle / Sleeping / Error (plus normal exit).
 */
export type DisplaySessionState =
  | "working"
  | "waiting"
  | "idle"
  | "sleeping"
  | "error"
  | "exited";

export interface ResolvedSessionStatus {
  state: DisplaySessionState;
  /** True when an idle session completed a work turn and hasn't been viewed yet. */
  hasUnreadDone: boolean;
}

export function resolveSessionStatus(input: {
  status: SessionStatus;
  exitCode: number | null;
  activity: AgentActivity | null;
  isCompleted: boolean;
}): ResolvedSessionStatus {
  const { status, exitCode, activity, isCompleted } = input;

  if (status === "sleeping") {
    return { state: "sleeping", hasUnreadDone: false };
  }
  if (status === "exited") {
    const failed = exitCode !== null && exitCode !== 0;
    return { state: failed ? "error" : "exited", hasUnreadDone: false };
  }
  if (status === "blocked" || activity === "blocked") {
    return { state: "waiting", hasUnreadDone: false };
  }
  if (activity === "working") {
    return { state: "working", hasUnreadDone: false };
  }
  return { state: "idle", hasUnreadDone: Boolean(isCompleted) };
}
