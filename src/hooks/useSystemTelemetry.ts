import { useCallback, useEffect, useState } from "react";
import type { McpGatewaySnapshot, SystemTelemetry } from "../types/ipc";
import { veloxApi } from "../lib/tauri";

function sameTelemetryDisplay(a: SystemTelemetry | null, b: SystemTelemetry): boolean {
  if (!a) return false;
  if (
    a.activeSessions !== b.activeSessions ||
    a.sleepingSessions !== b.sleepingSessions ||
    Math.round(a.totalMemoryMb) !== Math.round(b.totalMemoryMb) ||
    Math.round(a.appMemoryMb) !== Math.round(b.appMemoryMb) ||
    Math.round(a.sessionsMemoryMb) !== Math.round(b.sessionsMemoryMb) ||
    Math.round(a.mcpMemoryMb) !== Math.round(b.mcpMemoryMb)
  ) {
    return false;
  }
  const aKeys = Object.keys(a.sessionRam);
  const bKeys = Object.keys(b.sessionRam);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of bKeys) {
    if (Math.round(a.sessionRam[k] ?? -1) !== Math.round(b.sessionRam[k])) return false;
  }
  return true;
}

function sameMcpDisplay(a: McpGatewaySnapshot | null, b: McpGatewaySnapshot): boolean {
  if (!a) return false;
  if (
    a.mode !== b.mode ||
    a.listenAddr !== b.listenAddr ||
    a.totalBackends !== b.totalBackends ||
    a.activeBackends !== b.activeBackends ||
    Math.round(a.totalMemoryMb) !== Math.round(b.totalMemoryMb) ||
    a.error !== b.error ||
    a.backends.length !== b.backends.length
  ) {
    return false;
  }
  for (let i = 0; i < b.backends.length; i += 1) {
    const x = a.backends[i];
    const y = b.backends[i];
    // Bucket countdown by 10s so idle MCP timers don't re-render App every tick.
    const xRem = x.remainingIdleMs == null ? -1 : Math.floor(x.remainingIdleMs / 10_000);
    const yRem = y.remainingIdleMs == null ? -1 : Math.floor(y.remainingIdleMs / 10_000);
    if (
      x.name !== y.name ||
      x.running !== y.running ||
      x.pid !== y.pid ||
      Math.round(x.memoryMb) !== Math.round(y.memoryMb) ||
      x.inFlight !== y.inFlight ||
      x.cachedMethods !== y.cachedMethods ||
      xRem !== yRem
    ) {
      return false;
    }
  }
  return true;
}

export function useSystemTelemetry() {
  const [telemetry, setTelemetry] = useState<SystemTelemetry | null>(null);
  const [mcp, setMcp] = useState<McpGatewaySnapshot | null>(null);
  const [loadingMcp, setLoadingMcp] = useState(false);

  useEffect(() => {
    let mounted = true;
    let telemetryUnlisten: (() => void) | undefined;
    let mcpUnlisten: (() => void) | undefined;

    void (async () => {
      try {
        const [tel, snap] = await Promise.all([
          veloxApi.getTelemetry(),
          veloxApi.getMcpStatus(),
        ]);
        if (mounted) {
          setTelemetry(tel);
          setMcp(snap);
        }
      } catch {
        // Ignore outside Tauri runtime
      }

      try {
        const u1 = await veloxApi.onTelemetryUpdated((ev) => {
          if (mounted) {
            setTelemetry((prev) => (sameTelemetryDisplay(prev, ev) ? prev : ev));
          }
        });
        if (mounted) telemetryUnlisten = u1;
        else u1();

        const u2 = await veloxApi.onMcpUpdated((ev) => {
          if (mounted) {
            setMcp((prev) => (sameMcpDisplay(prev, ev) ? prev : ev));
          }
        });
        if (mounted) mcpUnlisten = u2;
        else u2();
      } catch {
        // Ignore outside Tauri runtime
      }
    })();

    return () => {
      mounted = false;
      telemetryUnlisten?.();
      mcpUnlisten?.();
    };
  }, []);

  const sleepMcpBackend = useCallback(async (name: string) => {
    setLoadingMcp(true);
    try {
      const updated = await veloxApi.sleepMcpBackend(name);
      setMcp(updated);
    } finally {
      setLoadingMcp(false);
    }
  }, []);

  const sleepAllMcps = useCallback(async () => {
    setLoadingMcp(true);
    try {
      const updated = await veloxApi.sleepAllMcps();
      setMcp(updated);
    } finally {
      setLoadingMcp(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoadingMcp(true);
    try {
      const [tel, snap] = await Promise.all([
        veloxApi.getTelemetry(),
        veloxApi.getMcpStatus(),
      ]);
      setTelemetry(tel);
      setMcp(snap);
    } finally {
      setLoadingMcp(false);
    }
  }, []);

  return {
    telemetry,
    mcp,
    loadingMcp,
    sleepMcpBackend,
    sleepAllMcps,
    refresh,
  };
}
