/**
 * Pure grouping and preview helpers for agent worker spawn approval cards (`SpawnInbox`).
 */
import type { SpawnRequestTicket } from "../types/ipc.ts";

export interface SpawnRequestGroup {
  leaderSessionId: string;
  leaderTitle: string;
  requesterLeaderTitle?: string;
  requests: SpawnRequestTicket[];
}

/**
 * Filters pending spawn requests and groups consecutive/same-leader requests into a single
 * card so the user can approve or reject them individually or all at once.
 */
export function groupPendingSpawnRequests(
  tickets: readonly SpawnRequestTicket[],
): SpawnRequestGroup[] {
  const byLeader = new Map<string, SpawnRequestGroup>();
  const ordered: SpawnRequestGroup[] = [];

  for (const ticket of tickets) {
    if (ticket.state !== "pending") continue;
    const key = ticket.fromSessionId || ticket.fromSessionTitle;
    let group = byLeader.get(key);
    if (!group) {
      group = {
        leaderSessionId: ticket.fromSessionId,
        leaderTitle: ticket.fromSessionTitle,
        requesterLeaderTitle: ticket.requesterLeaderTitle,
        requests: [],
      };
      byLeader.set(key, group);
      ordered.push(group);
    }
    group.requests.push(ticket);
  }

  return ordered;
}

/** Compacts a multi-line task into a clean single-line preview for approval cards. */
export function truncateTaskPreview(task: string, maxChars = 96): string {
  const collapsed = task.trim().replace(/\s+/g, " ");
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}
