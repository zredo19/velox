/**
 * Pure event derivation from consecutive `HudSignals` snapshots, IPC messages,
 * and spawn requests, plus the bounded ring-buffer append helper.
 */
import type {
  LocalMessageEvent,
  SessionGraphMessage,
  SpawnRequestTicket,
} from "../../types/ipc.ts";
import type { HudEvent, HudSignals } from "./types.ts";

export const HUD_EVENT_LOG_CAP = 200;

/**
 * Derive discrete `HudEvent`s by diffing two consecutive `HudSignals` snapshots.
 * Returns `[]` on the first snapshot (`prev === null`) to avoid spurious startup events.
 */
export function deriveSessionEvents(prev: HudSignals | null, next: HudSignals): HudEvent[] {
  if (!prev) return [];

  const prevById = new Map(prev.sessions.map((s) => [s.id, s]));
  const dt = Math.max(0, next.at - prev.at);
  const events: HudEvent[] = [];

  for (const s of next.sessions) {
    const p = prevById.get(s.id);
    if (!p) {
      if (s.state === "working") {
        events.push({ kind: "turn-start", sessionId: s.id, at: next.at });
      } else if (s.state === "blocked") {
        events.push({ kind: "blocked", sessionId: s.id, at: next.at });
      }
      continue;
    }

    if (p.state !== "working" && s.state === "working") {
      events.push({ kind: "turn-start", sessionId: s.id, at: next.at });
    } else if (p.state === "working" && s.state === "idle") {
      const durationMs = p.workingForMs > 0 ? p.workingForMs + dt : dt;
      events.push({ kind: "turn-complete", sessionId: s.id, at: next.at, durationMs });
    }

    if (p.state !== "blocked" && s.state === "blocked") {
      events.push({ kind: "blocked", sessionId: s.id, at: next.at });
    }

    if (s.lastAction && s.lastAction !== p.lastAction) {
      events.push({ kind: "action", sessionId: s.id, at: next.at, text: s.lastAction });
    }
  }

  return events;
}

function parseTimestamp(raw: string, fallback: number): number {
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Convert a terminal `team-local-message` IPC event; queued intermediates return null. */
export function localMessageToHudEvent(ev: LocalMessageEvent, fallbackAt = Date.now()): HudEvent | null {
  if (ev.status === "queued" || !ev.toSessionId) return null;
  return {
    kind: "message",
    from: ev.fromSessionId ?? ev.fromTitle,
    to: ev.toSessionId,
    at: parseTimestamp(ev.timestamp, fallbackAt),
    preview: ev.preview,
  };
}

export function graphMessageToHudEvent(msg: SessionGraphMessage, fallbackAt = Date.now()): HudEvent {
  return {
    kind: "message",
    from: msg.fromSessionId,
    to: msg.toSessionId,
    at: parseTimestamp(msg.at, fallbackAt),
    preview: msg.preview,
  };
}

export function spawnTicketToHudEvent(ticket: SpawnRequestTicket, fallbackAt = Date.now()): HudEvent {
  return {
    kind: "spawn",
    from: ticket.fromSessionId,
    at: parseTimestamp(ticket.createdAt, fallbackAt),
    label: ticket.title || ticket.branch,
  };
}

/** Append `incoming` to the newest-last ring buffer, retaining at most `cap` events. */
export function appendHudEvents(
  log: readonly HudEvent[],
  incoming: readonly HudEvent[],
  cap = HUD_EVENT_LOG_CAP,
): HudEvent[] {
  if (cap <= 0) return [];
  if (incoming.length === 0) {
    return log.length > cap ? log.slice(log.length - cap) : [...log];
  }
  const merged = log.concat(incoming);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}
