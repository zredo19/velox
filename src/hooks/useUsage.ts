import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { veloxApi } from "../lib/tauri";
import type { UsageSnapshot } from "../types/ipc";

/** How often the UI asks; the backend only re-measures every `refreshMinutes`. */
const POLL_MS = 60_000;

/**
 * Usage meters for every agent account. Polls while `enabled`; `refresh(true)` measures now.
 * `sourcesKey` changes when custom sources change so their meters appear right away.
 */
export function useUsage(enabled: boolean, sourcesKey: string) {
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const refresh = useCallback(async (force = false) => {
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const next = await veloxApi.getUsage(force);
      if (seq === seqRef.current) {
        setSnapshot(next);
        setError(null);
      }
    } catch (err) {
      if (seq === seqRef.current) setError(getErrorMessage(err, "No se pudo leer el uso"));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, sourcesKey, refresh]);

  return { snapshot, loading, error, refresh };
}
