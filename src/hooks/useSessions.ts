import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { onKeepAwakeEvent } from "../lib/keepAwake"; // == Lane S ==
import { uniqueSessionTitle } from "../lib/sessionTitles";
import { getFolderBasename } from "../lib/workspaces";
import { veloxApi } from "../lib/tauri";
import type {
  AgentPreset,
  RemoveWorktreeMode,
  SessionRecord,
  SessionUpdatedEvent,
  VeloxConfig,
} from "../types/ipc";

function upsertSession(
  list: SessionRecord[],
  incoming: SessionRecord,
): SessionRecord[] {
  const idx = list.findIndex((s) => s.id === incoming.id);
  if (idx >= 0) {
    const next = [...list];
    next[idx] = incoming;
    return next;
  }
  return [...list, incoming];
}

export function partitionSessions(sessions: SessionRecord[]) {
  const awake: SessionRecord[] = [];
  const sleeping: SessionRecord[] = [];
  const exited: SessionRecord[] = [];
  for (const s of sessions) {
    if (s.status === "sleeping") sleeping.push(s);
    else if (s.status === "exited") exited.push(s);
    else awake.push(s);
  }
  return { awake, sleeping, exited, visible: [...awake, ...sleeping, ...exited] };
}

function reorderListByIds(
  list: SessionRecord[],
  sessionIds: string[],
): SessionRecord[] {
  const byId = new Map(list.map((s) => [s.id, s]));
  const seen = new Set<string>();
  const next: SessionRecord[] = [];
  for (const id of sessionIds) {
    const item = byId.get(id);
    if (item && !seen.has(id)) {
      seen.add(id);
      next.push(item);
    }
  }
  for (const s of list) {
    if (!seen.has(s.id)) next.push(s);
  }
  return next;
}

export function useSessions() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [presets, setPresets] = useState<AgentPreset[]>([]);
  const [recentDirs, setRecentDirs] = useState<string[]>([]);
  const [config, setConfig] = useState<VeloxConfig | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const sessionsRef = useRef<SessionRecord[]>([]);
  sessionsRef.current = sessions;

  const configRef = useRef<VeloxConfig | null>(null);
  configRef.current = config;

  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeSessionId;

  useEffect(() => {
    let mounted = true;
    let unlistenSession: (() => void) | undefined;
    let unlistenSpawnFailed: (() => void) | undefined;

    async function init() {
      try {
        setLoading(true);
        setError(null);
        const [sessionsData, presetsData, recentDirsData, configData] =
          await Promise.all([
            veloxApi.listSessions(),
            veloxApi.listAgentPresets(),
            veloxApi.listRecentDirs(),
            veloxApi.getConfig(),
          ]);

        if (!mounted) return;
        setSessions(sessionsData);
        setPresets(presetsData);
        setRecentDirs(recentDirsData);
        setConfig(configData);

        if (sessionsData.length > 0 && !activeIdRef.current) {
          const firstAwake = sessionsData.find(
            (s) => s.status !== "sleeping" && s.status !== "exited",
          );
          setActiveSessionId(firstAwake?.id ?? sessionsData[0].id);
        }
      } catch (err) {
        if (!mounted) return;
        setError(getErrorMessage(err, "Failed to load Velox state"));
      } finally {
        if (mounted) setLoading(false);
      }

      if (!mounted) return;

      try {
        // create/wake return as soon as the tab exists; a spawn that then fails is reported here.
        const [uSession, uSpawnFailed] = await Promise.all([
          veloxApi.onSessionUpdated((ev: SessionUpdatedEvent) => {
            if (!mounted) return;
            setSessions((prev) => upsertSession(prev, ev.session));
          }),
          veloxApi.onSessionSpawnFailed((ev) => {
            if (!mounted) return;
            setError(ev.message || "Failed to start session");
            if (!ev.removed) return;
            setSessions((prev) => {
              const next = prev.filter((s) => s.id !== ev.sessionId);
              if (activeIdRef.current === ev.sessionId) {
                const awake = next.find(
                  (s) => s.status !== "sleeping" && s.status !== "exited",
                );
                setActiveSessionId(awake?.id ?? next[next.length - 1]?.id ?? null);
              }
              return next;
            });
          }),
        ]);
        if (!mounted) {
          uSession();
          uSpawnFailed();
          return;
        }
        unlistenSession = uSession;
        unlistenSpawnFailed = uSpawnFailed;
      } catch {
        // Ignore event subscription failures outside Tauri runtime
      }
    }

    void init();

    return () => {
      mounted = false;
      unlistenSession?.();
      unlistenSpawnFailed?.();
    };
  }, []);

  // == Lane S == "always awake" toggles made from the sidebar, menu, palette or settings.
  useEffect(
    () =>
      onKeepAwakeEvent((ev) => {
        if ("session" in ev) setSessions((prev) => upsertSession(prev, ev.session));
        else setError(ev.error);
      }),
    [],
  );

  const refreshRecentDirs = useCallback(async () => {
    try {
      const dirs = await veloxApi.listRecentDirs();
      setRecentDirs(dirs);
      setConfig((prev) => (prev ? { ...prev, recentDirs: dirs } : prev));
    } catch {
      // Ignore
    }
  }, []);

  const createSession = useCallback(
    async (presetId: string, cwd?: string, title?: string) => {
      try {
        setError(null);
        // Several tabs in one folder all used to be called after it ("portafolio" x5), which made
        // them hard to tell apart and ambiguous for `velox msg`: number repeats ("portafolio #2").
        const explicit = title?.trim();
        const folder = getFolderBasename(cwd || configRef.current?.defaultCwd || "");
        // A drive root has no folder name: the backend falls back to the agent's label there.
        const base = explicit || (/^[a-z]:$/i.test(folder) ? "" : folder);
        const unique = base
          ? uniqueSessionTitle(base, sessionsRef.current.map((s) => s.title))
          : undefined;
        const session = await veloxApi.createSession({
          presetId,
          cwd,
          // Without an explicit title the backend names the tab after its folder; only override
          // that when the name is already taken.
          title: explicit || unique !== base ? unique : undefined,
          cols: 120,
          rows: 34,
        });
        setSessions((prev) => upsertSession(prev, session));
        setActiveSessionId(session.id);
        void refreshRecentDirs();
        return session;
      } catch (err) {
        const msg = getErrorMessage(err, "Failed to launch agent session");
        setError(msg);
        throw err;
      }
    },
    [refreshRecentDirs],
  );

  /** Shows a tab that another command already created (an agent installer). */
  const adoptSession = useCallback((session: SessionRecord) => {
    setSessions((prev) =>
      // Its first `session-updated` may have arrived already and is newer than this copy.
      prev.some((s) => s.id === session.id) ? prev : [...prev, session],
    );
    setActiveSessionId(session.id);
  }, []);

  // == Lane I ==
  const createWorktreeSession = useCallback(
    async (
      presetId: string,
      repoPath: string,
      branchName: string,
      baseBranch: string,
      title?: string,
    ) => {
      try {
        setError(null);
        const explicit = title?.trim();
        const fallback = branchName.trim().replace(/^velox\//, "");
        const base = explicit || fallback;
        const unique = base
          ? uniqueSessionTitle(base, sessionsRef.current.map((s) => s.title))
          : undefined;
        const session = await veloxApi.createWorktreeSession({
          presetId,
          repoPath,
          branchName,
          baseBranch,
          title: unique,
          cols: 120,
          rows: 34,
        });
        setSessions((prev) => upsertSession(prev, session));
        setActiveSessionId(session.id);
        void refreshRecentDirs();
        return session;
      } catch (err) {
        const msg = getErrorMessage(err, "Failed to create worktree session");
        setError(msg);
        throw err;
      }
    },
    [refreshRecentDirs],
  );

  const closeWorktreeSession = useCallback(
    async (
      id: string,
      mode: RemoveWorktreeMode,
      discardUncommitted = false,
      deleteUnmergedBranch = false,
    ) => {
      setError(null);
      const result = await veloxApi.removeSessionWorktree(
        id,
        mode,
        discardUncommitted,
        deleteUnmergedBranch,
      );
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id);
        if (activeIdRef.current === id) {
          const awake = next.find(
            (s) => s.status !== "sleeping" && s.status !== "exited",
          );
          setActiveSessionId(awake?.id ?? next[next.length - 1]?.id ?? null);
        }
        return next;
      });
      return result;
    },
    [],
  );

  const wakeSession = useCallback(async (id: string, cols = 120, rows = 34) => {
    try {
      setError(null);
      const session = await veloxApi.wakeSession(id, cols, rows);
      setSessions((prev) => upsertSession(prev, session));
      setActiveSessionId(session.id);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to wake session"));
      throw err;
    }
  }, []);

  const selectSession = useCallback(
    async (id: string) => {
      const target = sessionsRef.current.find((s) => s.id === id);
      if (!target) return;
      setActiveSessionId(id);
      if (target.status === "sleeping") {
        await wakeSession(id);
      }
    },
    [wakeSession],
  );

  /** Makes a session the active one without waking it (a sleeping pane of the split view). */
  const focusSession = useCallback((id: string) => {
    if (sessionsRef.current.some((s) => s.id === id)) setActiveSessionId(id);
  }, []);

  const sleepSession = useCallback(async (id: string) => {
    try {
      setError(null);
      const session = await veloxApi.sleepSession(id);
      setSessions((prev) => upsertSession(prev, session));
    } catch (err) {
      setError(getErrorMessage(err, "Failed to sleep session"));
      throw err;
    }
  }, []);

  const sleepIdleSessions = useCallback(async () => {
    try {
      setError(null);
      const updated = await veloxApi.sleepIdleSessions(activeIdRef.current);
      setSessions(updated);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to hibernate idle tabs"));
      throw err;
    }
  }, []);

  const closeSession = useCallback(async (id: string) => {
    try {
      setError(null);
      await veloxApi.closeSession(id);
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id);
        if (activeIdRef.current === id) {
          const awake = next.find(
            (s) => s.status !== "sleeping" && s.status !== "exited",
          );
          setActiveSessionId(awake?.id ?? next[next.length - 1]?.id ?? null);
        }
        return next;
      });
    } catch (err) {
      setError(getErrorMessage(err, "Failed to close session"));
      throw err;
    }
  }, []);

  const renameSession = useCallback(async (id: string, title: string) => {
    try {
      setError(null);
      const session = await veloxApi.renameSession(id, title);
      setSessions((prev) => upsertSession(prev, session));
    } catch (err) {
      setError(getErrorMessage(err, "Failed to rename session"));
      throw err;
    }
  }, []);

  const moveSessionCwd = useCallback(
    async (id: string, cwd: string) => {
      try {
        setError(null);
        const session = await veloxApi.moveSessionCwd(id, cwd);
        setSessions((prev) => upsertSession(prev, session));
        void refreshRecentDirs();
        return session;
      } catch (err) {
        setError(getErrorMessage(err, "Failed to move session folder"));
        throw err;
      }
    },
    [refreshRecentDirs],
  );

  const reorderSessions = useCallback(async (sessionIds: string[]) => {
    const previous = sessionsRef.current;
    setSessions((prev) => reorderListByIds(prev, sessionIds));
    try {
      setError(null);
      const ordered = await veloxApi.reorderSessions(sessionIds);
      setSessions(ordered);
    } catch (err) {
      setSessions(previous);
      setError(getErrorMessage(err, "Failed to reorder sessions"));
    }
  }, []);

  const updateConfig = useCallback(async (nextConfig: VeloxConfig) => {
    try {
      setError(null);
      const saved = await veloxApi.updateConfig(nextConfig);
      setConfig(saved);
      setRecentDirs(saved.recentDirs);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to save settings"));
      throw err;
    }
  }, []);

  const applyLoadedConfig = useCallback((saved: VeloxConfig) => {
    setConfig(saved);
    setRecentDirs(saved.recentDirs);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ?? null;

  return {
    sessions,
    presets,
    recentDirs,
    config,
    activeSessionId,
    activeSession,
    loading,
    error,
    clearError,
    createSession,
    // == Lane I ==
    createWorktreeSession,
    closeWorktreeSession,
    selectSession,
    focusSession,
    wakeSession,
    sleepSession,
    sleepIdleSessions,
    closeSession,
    renameSession,
    moveSessionCwd,
    reorderSessions,
    updateConfig,
    applyLoadedConfig,
    adoptSession,
    setPresets,
  };
}
