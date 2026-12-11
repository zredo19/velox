import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { veloxApi } from "../lib/tauri";
import type {
  LocalMessageEvent,
  LocalSessionInfo,
  PeerStatus,
  RemoteSessionInfo,
  SessionRecord,
  TaskTicket,
  TeamSnapshot,
} from "../types/ipc";

function stringArraysEqual(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function remoteSessionsEqual(a: RemoteSessionInfo, b: RemoteSessionInfo): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.agentKind === b.agentKind &&
    a.activeAgent === b.activeAgent &&
    a.status === b.status &&
    a.folder === b.folder &&
    a.lastActiveAt === b.lastActiveAt &&
    a.summary === b.summary &&
    a.cols === b.cols &&
    a.rows === b.rows
  );
}

function localSessionsEqual(a: LocalSessionInfo[], b: LocalSessionInfo[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].shared !== b[i].shared || !remoteSessionsEqual(a[i], b[i])) return false;
  }
  return true;
}

function peerEqual(a: PeerStatus, b: PeerStatus): boolean {
  if (
    a.name !== b.name ||
    a.endpointId !== b.endpointId ||
    a.online !== b.online ||
    a.displayName !== b.displayName ||
    a.lastError !== b.lastError ||
    a.connectionKind !== b.connectionKind ||
    a.rttMs !== b.rttMs ||
    a.localFullControl !== b.localFullControl ||
    a.remoteFullControl !== b.remoteFullControl ||
    a.fullControlActive !== b.fullControlActive ||
    a.sessions.length !== b.sessions.length
  ) {
    return false;
  }
  for (let i = 0; i < a.sessions.length; i += 1) {
    if (!remoteSessionsEqual(a.sessions[i], b.sessions[i])) return false;
  }
  return true;
}

function teamSnapshotsEqual(a: TeamSnapshot | null, b: TeamSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.enabled !== b.enabled ||
    a.displayName !== b.displayName ||
    a.endpointId !== b.endpointId ||
    a.inviteCode !== b.inviteCode ||
    a.endpointReady !== b.endpointReady ||
    a.homeRelayUrl !== b.homeRelayUrl ||
    a.serverError !== b.serverError ||
    a.peers.length !== b.peers.length ||
    !stringArraysEqual(a.watchers, b.watchers) ||
    !stringArraysEqual(a.fullControlPeers, b.fullControlPeers) ||
    !localSessionsEqual(a.localSessions, b.localSessions)
  ) {
    return false;
  }
  for (let i = 0; i < a.peers.length; i += 1) {
    if (!peerEqual(a.peers[i], b.peers[i])) return false;
  }
  return true;
}

function taskListsEqual(a: TaskTicket[], b: TaskTicket[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.requestId !== y.requestId ||
      x.direction !== y.direction ||
      x.peer !== y.peer ||
      x.sessionId !== y.sessionId ||
      x.sessionTitle !== y.sessionTitle ||
      x.fromName !== y.fromName ||
      x.fromSession !== y.fromSession ||
      x.text !== y.text ||
      x.state !== y.state ||
      x.message !== y.message ||
      x.createdAt !== y.createdAt ||
      x.updatedAt !== y.updatedAt
    ) {
      return false;
    }
  }
  return true;
}

function isUnavailableTeamError(err: unknown): boolean {
  const msg = getErrorMessage(err, "").toLowerCase();
  return (
    msg.includes("unknown command") ||
    (msg.includes("command") && msg.includes("not found")) ||
    msg.includes("tauri_internals") ||
    msg.includes("cannot read properties of undefined")
  );
}

function upsertTask(list: TaskTicket[], ticket: TaskTicket): TaskTicket[] {
  const idx = list.findIndex((t) => t.requestId === ticket.requestId);
  if (idx >= 0) {
    const next = [...list];
    next[idx] = ticket;
    return next;
  }
  return [ticket, ...list].slice(0, 50);
}

export interface UseTeamResult {
  team: TeamSnapshot | null;
  tasks: TaskTicket[];
  pendingIncoming: TaskTicket[];
  localMessages: LocalMessageEvent[];
  error: string | null;
  clearError: () => void;
  dismissLocalMessage: (id: string) => void;
  setShared: (sessionId: string, shared: boolean) => Promise<SessionRecord | null>;
  sendTask: (
    peer: string | null,
    sessionId: string,
    text: string,
  ) => Promise<TaskTicket>;
  respond: (requestId: string, accept: boolean) => Promise<TaskTicket>;
  refresh: () => Promise<void>;
}

const LOCAL_MESSAGE_TTL_MS = 5500;
const LOCAL_MESSAGE_QUEUED_TTL_MS = 180_000;
const MAX_LOCAL_MESSAGES = 3;

function upsertLocalMessage(
  list: LocalMessageEvent[],
  incoming: LocalMessageEvent,
): LocalMessageEvent[] {
  const idx = list.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const next = [...list];
    next[idx] = incoming;
    return next;
  }
  return [incoming, ...list].slice(0, MAX_LOCAL_MESSAGES);
}

export interface UseTeamOptions {
  onRemoteAutoMessage?: (ev: LocalMessageEvent) => void;
}

export function useTeam(options?: UseTeamOptions): UseTeamResult {
  const [team, setTeam] = useState<TeamSnapshot | null>(null);
  const [tasks, setTasks] = useState<TaskTicket[]>([]);
  const [localMessages, setLocalMessages] = useState<LocalMessageEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const messageTimersRef = useRef<Map<string, number>>(new Map());
  const onRemoteAutoMessageRef = useRef(options?.onRemoteAutoMessage);
  onRemoteAutoMessageRef.current = options?.onRemoteAutoMessage;

  const clearError = useCallback(() => setError(null), []);

  const dismissLocalMessage = useCallback((id: string) => {
    const existing = messageTimersRef.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      messageTimersRef.current.delete(id);
    }
    setLocalMessages((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [statusResult, tasksResult] = await Promise.allSettled([
        veloxApi.getTeamStatus(),
        veloxApi.listTeamTasks(),
      ]);

      if (statusResult.status === "fulfilled") {
        setTeam((prev) =>
          teamSnapshotsEqual(prev, statusResult.value) ? prev : statusResult.value,
        );
        setError((prev) => (prev === null ? prev : null));
      } else if (isUnavailableTeamError(statusResult.reason)) {
        setTeam(null);
        setTasks((prev) => (prev.length === 0 ? prev : []));
        setError((prev) => (prev === null ? prev : null));
        return;
      } else {
        setError(getErrorMessage(statusResult.reason, "Failed to load team status"));
      }

      if (tasksResult.status === "fulfilled") {
        setTasks((prev) =>
          taskListsEqual(prev, tasksResult.value) ? prev : tasksResult.value,
        );
      } else if (isUnavailableTeamError(tasksResult.reason)) {
        setTasks((prev) => (prev.length === 0 ? prev : []));
      }
    } catch (err) {
      if (isUnavailableTeamError(err)) {
        setTeam(null);
        setTasks((prev) => (prev.length === 0 ? prev : []));
        setError((prev) => (prev === null ? prev : null));
        return;
      }
      setError(getErrorMessage(err, "Failed to load team status"));
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    let unlistenTeam: (() => void) | undefined;
    let unlistenTasks: (() => void) | undefined;
    let unlistenLocalMsg: (() => void) | undefined;
    const timers = messageTimersRef.current;

    void (async () => {
      await refresh();
      if (!mounted) return;

      try {
        const [uTeam, uTasks, uLocal] = await Promise.all([
          veloxApi.onTeamUpdated((ev) => {
            if (mounted) {
              setTeam((prev) => (teamSnapshotsEqual(prev, ev) ? prev : ev));
              setError((prev) => (prev === null ? prev : null));
            }
          }),
          veloxApi.onTeamTasksUpdated((ev) => {
            if (mounted) {
              setTasks((prev) => (taskListsEqual(prev, ev) ? prev : ev));
            }
          }),
          veloxApi.onTeamLocalMessage((ev) => {
            if (!mounted) return;
            setLocalMessages((prev) => upsertLocalMessage(prev, ev));
            if (ev.isRemote) {
              onRemoteAutoMessageRef.current?.(ev);
            }
            const prevTimer = timers.get(ev.id);
            if (prevTimer !== undefined) {
              window.clearTimeout(prevTimer);
            }
            const ttl =
              ev.status === "queued"
                ? LOCAL_MESSAGE_QUEUED_TTL_MS
                : LOCAL_MESSAGE_TTL_MS;
            const nextTimer = window.setTimeout(() => {
              timers.delete(ev.id);
              if (mounted) {
                setLocalMessages((prev) => prev.filter((m) => m.id !== ev.id));
              }
            }, ttl);
            timers.set(ev.id, nextTimer);
          }),
        ]);
        if (mounted) {
          unlistenTeam = uTeam;
          unlistenTasks = uTasks;
          unlistenLocalMsg = uLocal;
        } else {
          uTeam();
          uTasks();
          uLocal();
        }
      } catch {
        // Ignore event listener failures outside Tauri runtime or when disabled
      }
    })();

    return () => {
      mounted = false;
      unlistenTeam?.();
      unlistenTasks?.();
      unlistenLocalMsg?.();
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, [refresh]);

  const pendingIncoming = useMemo(
    () =>
      tasks.filter(
        (t) => t.direction === "incoming" && t.state === "pending",
      ),
    [tasks],
  );

  const setShared = useCallback(
    async (sessionId: string, shared: boolean): Promise<SessionRecord | null> => {
      try {
        setError(null);
        const updated = await veloxApi.setSessionShared(sessionId, shared);
        setTeam((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            localSessions: prev.localSessions.map((s) =>
              s.id === sessionId ? { ...s, shared } : s,
            ),
          };
        });
        return updated;
      } catch (err) {
        if (!isUnavailableTeamError(err)) {
          setError(getErrorMessage(err, "Failed to update session sharing"));
        }
        return null;
      }
    },
    [],
  );

  const sendTask = useCallback(
    async (
      peer: string | null,
      sessionId: string,
      text: string,
    ): Promise<TaskTicket> => {
      const ticket = await veloxApi.sendTeamTask(peer, sessionId, text);
      setTasks((prev) => upsertTask(prev, ticket));
      return ticket;
    },
    [],
  );

  const respond = useCallback(
    async (requestId: string, accept: boolean): Promise<TaskTicket> => {
      const ticket = await veloxApi.respondTeamTask(requestId, accept);
      setTasks((prev) => upsertTask(prev, ticket));
      return ticket;
    },
    [],
  );

  return {
    team,
    tasks,
    pendingIncoming,
    localMessages,
    error,
    clearError,
    dismissLocalMessage,
    setShared,
    sendTask,
    respond,
    refresh,
  };
}
