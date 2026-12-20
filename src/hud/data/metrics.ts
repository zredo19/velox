/**
 * Non-overlapping 2 s poller for `get_hud_metrics`. Caller starts it only while
 * the HUD is enabled and calls the returned disposer to stop.
 */
import { veloxApi } from "../../lib/tauri.ts";
import type { HudMetrics } from "../../types/ipc.ts";

export const HUD_METRICS_POLL_MS = 2000;

export interface MetricsPollerOptions {
  getSessionIds: () => string[];
  onMetrics: (metrics: HudMetrics) => void;
  fetchMetrics?: (sessionIds: string[]) => Promise<HudMetrics>;
  intervalMs?: number;
}

export function startMetricsPoller(options: MetricsPollerOptions): () => void {
  const fetchMetrics = options.fetchMetrics ?? ((ids) => veloxApi.getHudMetrics(ids));
  const intervalMs = options.intervalMs ?? HUD_METRICS_POLL_MS;
  let disposed = false;
  let inFlight = false;

  const poll = () => {
    if (disposed || inFlight) return;
    const ids = options.getSessionIds();
    if (ids.length === 0) return;
    inFlight = true;
    void fetchMetrics(ids)
      .then((metrics) => {
        if (!disposed) options.onMetrics(metrics);
      })
      .catch(() => {
        // Ignore transient IPC errors or dev contexts without Tauri backend.
      })
      .finally(() => {
        inFlight = false;
      });
  };

  poll();
  const timer = globalThis.setInterval(poll, intervalMs);

  return () => {
    disposed = true;
    globalThis.clearInterval(timer);
  };
}
