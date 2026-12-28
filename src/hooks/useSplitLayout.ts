import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionRecord } from "../types/ipc";
import {
  applySplitDrop,
  clampSplitRatio,
  getVisiblePaneIds,
  isSplitShown,
  openInSplit as openInSplitLayout,
  parseSplitLayout,
  pickSplitPartner,
  pruneSplitLayout,
  removeFromSplit as removeFromSplitLayout,
  replaceSplitSession,
  serializeSplitLayout,
  SPLIT_LAYOUT_STORAGE_KEY,
  toggleSplit as toggleSplitLayout,
  type SplitChange,
  type SplitDropZone,
  type SplitLayout,
  type SplitRatio,
} from "../lib/splitLayout";

function loadSplitLayout(): SplitLayout {
  try {
    return parseSplitLayout(window.localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY));
  } catch {
    return parseSplitLayout(null);
  }
}

export interface UseSplitLayoutOptions {
  sessions: SessionRecord[];
  /** Sessions in sidebar order: used to pick the session a new split pairs with. */
  orderedSessions: SessionRecord[];
  loading: boolean;
  activeSessionId: string | null;
  /** Makes a session the active one without waking it. */
  focusSession: (id: string) => void;
  /** A split was asked for but there is no other session to show. */
  onNothingToSplit?: () => void;
}

/** Split view state: which sessions share the terminal area, persisted in localStorage. */
export function useSplitLayout({
  sessions,
  orderedSessions,
  loading,
  activeSessionId,
  focusSession,
  onNothingToSplit,
}: UseSplitLayoutOptions) {
  const [stored, setStored] = useState<SplitLayout>(loadSplitLayout);

  const sessionIds = useMemo(() => new Set(sessions.map((s) => s.id)), [sessions]);
  // Sessions that no longer exist leave the layout (not while the list is still loading).
  const layout = useMemo(
    () => (loading ? stored : pruneSplitLayout(stored, sessionIds)),
    [loading, stored, sessionIds],
  );

  useEffect(() => {
    if (loading) return;
    try {
      window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, serializeSplitLayout(layout));
    } catch {
      // Storage unavailable: the layout just won't survive a restart.
    }
  }, [layout, loading]);

  const visibleIds = useMemo(
    () => getVisiblePaneIds(layout, activeSessionId),
    [layout, activeSessionId],
  );
  const splitShown = isSplitShown(layout, activeSessionId);

  // The session viewed before the current one: the natural partner for a new split.
  const recentRef = useRef({ current: activeSessionId, previous: null as string | null });
  useEffect(() => {
    const recent = recentRef.current;
    if (activeSessionId !== recent.current) {
      recent.previous = recent.current;
      recent.current = activeSessionId;
    }
  }, [activeSessionId]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const activeRef = useRef(activeSessionId);
  activeRef.current = activeSessionId;
  const orderedRef = useRef(orderedSessions);
  orderedRef.current = orderedSessions;
  const focusRef = useRef(focusSession);
  focusRef.current = focusSession;
  const nothingToSplitRef = useRef(onNothingToSplit);
  nothingToSplitRef.current = onNothingToSplit;

  const partnerExcluding = useCallback(
    (exclude: Array<string | null>) =>
      pickSplitPartner(
        orderedRef.current.map((s) => ({
          id: s.id,
          awake: s.status !== "sleeping" && s.status !== "exited",
        })),
        exclude,
        recentRef.current.previous,
      ),
    [],
  );

  const commit = useCallback((change: SplitChange | null) => {
    if (!change) {
      nothingToSplitRef.current?.();
      return;
    }
    setStored(change.layout);
    if (change.focusId && change.focusId !== activeRef.current) {
      focusRef.current(change.focusId);
    }
  }, []);

  const openInSplit = useCallback(
    (sessionId: string) => {
      const active = activeRef.current;
      commit(
        openInSplitLayout(
          layoutRef.current,
          sessionId,
          active,
          partnerExcluding([active, sessionId]),
        ),
      );
    },
    [commit, partnerExcluding],
  );

  const toggleSplit = useCallback(() => {
    const active = activeRef.current;
    commit(toggleSplitLayout(layoutRef.current, active, partnerExcluding([active])));
  }, [commit, partnerExcluding]);

  const removeFromSplit = useCallback(
    (sessionId: string) => {
      const change = removeFromSplitLayout(layoutRef.current, sessionId, activeRef.current);
      if (change) commit(change);
    },
    [commit],
  );

  const dropSession = useCallback(
    (sessionId: string, zone: SplitDropZone) => {
      const change = applySplitDrop(layoutRef.current, sessionId, activeRef.current, zone);
      if (change) commit(change);
    },
    [commit],
  );

  /** A fresh session took over the work of another: it takes its pane as well. */
  const replaceSession = useCallback((oldId: string, newId: string) => {
    setStored((prev) => replaceSplitSession(prev, oldId, newId));
  }, []);

  const setRatio = useCallback((ratio: SplitRatio) => {
    setStored((prev) => ({
      ...prev,
      ratio: { x: clampSplitRatio(ratio.x), y: clampSplitRatio(ratio.y) },
    }));
  }, []);

  return {
    layout,
    visibleIds,
    splitShown,
    openInSplit,
    toggleSplit,
    removeFromSplit,
    dropSession,
    replaceSession,
    setRatio,
  };
}
