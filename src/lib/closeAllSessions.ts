import type { SessionRecord } from "../types/ipc";
import type { AgentActivity } from "./agentActivity";

type ClosableSession = Pick<SessionRecord, "id" | "worktree">;

export interface CloseAllSummary {
  total: number;
  /** Agents working or waiting on the user: closing interrupts them. */
  busy: number;
  /** Sessions with a Velox worktree, whose folder and branch are kept. */
  worktrees: number;
}

export function summarizeCloseAll(
  sessions: readonly ClosableSession[],
  activity: Readonly<Record<string, AgentActivity | null>>,
): CloseAllSummary {
  let busy = 0;
  let worktrees = 0;
  for (const s of sessions) {
    const state = activity[s.id];
    if (state === "working" || state === "blocked") busy++;
    if (s.worktree) worktrees++;
  }
  return { total: sessions.length, busy, worktrees };
}

/**
 * Closes every session one by one, the active one last so the view does not jump from tab to
 * tab. A session that fails to close does not stop the rest. Returns how many failed.
 */
export async function closeAllSessions<T extends ClosableSession>(
  sessions: readonly T[],
  activeId: string | null,
  closeOne: (session: T) => Promise<unknown>,
): Promise<number> {
  const ordered = [
    ...sessions.filter((s) => s.id !== activeId),
    ...sessions.filter((s) => s.id === activeId),
  ];
  let failed = 0;
  for (const session of ordered) {
    try {
      await closeOne(session);
    } catch {
      failed++;
    }
  }
  return failed;
}
