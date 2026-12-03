import { useCallback, useEffect, useSyncExternalStore } from "react";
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
    // Bucket countdown by 10s so idle MCP timers don't re-render leaf pills every tick.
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

let telemetrySnapshot: SystemTelemetry | null = null;
let mcpSnapshot: McpGatewaySnapshot | null = null;
const telemetryListeners = new Set<() => void>();
const mcpListeners = new Set<() => void>();

let lifecycleRefs = 0;
let lifecycleGeneration = 0;
let telemetryUnlisten: (() => void) | undefined;
let mcpUnlisten: (() => void) | undefined;

function emitTelemetry() {
  for (const listener of telemetryListeners) listener();
}

function emitMcp() {
  for (const listener of mcpListeners) listener();
}

function setTelemetryIfChanged(next: SystemTelemetry) {
  if (sameTelemetryDisplay(telemetrySnapshot, next)) return;
  telemetrySnapshot = next;
  emitTelemetry();
}

function setMcpIfChanged(next: McpGatewaySnapshot) {
  if (sameMcpDisplay(mcpSnapshot, next)) return;
  mcpSnapshot = next;
  emitMcp();
}

/**
 * Starts the shared telemetry + MCP subscription once (refcounted) without subscribing
 * the caller to reactive updates, so App never re-renders on 6s RAM/MCP ticks.
 */
export function ensureTelemetryStore(): () => void {
  lifecycleRefs += 1;
  if (lifecycleRefs === 1) {
    const gen = ++lifecycleGeneration;
    const fetches = Promise.allSettled([
      veloxApi.getTelemetry(),
      veloxApi.getMcpStatus(),
    ]).then(([telRes, snapRes]) => {
      if (lifecycleGeneration !== gen) return;
      if (telRes.status === "fulfilled" && !telemetrySnapshot) {
        setTelemetryIfChanged(telRes.value);
      }
      if (snapRes.status === "fulfilled" && !mcpSnapshot) {
        setMcpIfChanged(snapRes.value);
      }
    });

    const listens = Promise.all([
      veloxApi.onTelemetryUpdated((ev) => {
        if (lifecycleGeneration === gen) setTelemetryIfChanged(ev);
      }),
      veloxApi.onMcpUpdated((ev) => {
        if (lifecycleGeneration === gen) setMcpIfChanged(ev);
      }),
    ])
      .then(([u1, u2]) => {
        if (lifecycleGeneration !== gen) {
          u1();
          u2();
          return;
        }
        telemetryUnlisten = u1;
        mcpUnlisten = u2;
      })
      .catch(() => {
        // Ignore outside Tauri runtime
      });

    void Promise.all([fetches, listens]);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    lifecycleRefs = Math.max(0, lifecycleRefs - 1);
    if (lifecycleRefs === 0) {
      lifecycleGeneration += 1;
      telemetryUnlisten?.();
      mcpUnlisten?.();
      telemetryUnlisten = undefined;
      mcpUnlisten = undefined;
    }
  };
}

export function useTelemetryStoreLifecycle(): void {
  useEffect(() => ensureTelemetryStore(), []);
}

function subscribeTelemetry(listener: () => void): () => void {
  telemetryListeners.add(listener);
  return () => {
    telemetryListeners.delete(listener);
  };
}

function subscribeMcp(listener: () => void): () => void {
  mcpListeners.add(listener);
  return () => {
    mcpListeners.delete(listener);
  };
}

const getTelemetrySnapshot = () => telemetrySnapshot;
const getMcpSnapshot = () => mcpSnapshot;

export function useSystemTelemetrySnapshot(): SystemTelemetry | null {
  return useSyncExternalStore(
    subscribeTelemetry,
    getTelemetrySnapshot,
    getTelemetrySnapshot,
  );
}

export function useMcpSnapshot(): McpGatewaySnapshot | null {
  return useSyncExternalStore(subscribeMcp, getMcpSnapshot, getMcpSnapshot);
}

export function useSessionMemoryMb(
  sessionId: string,
  fallbackMb: number,
  isAsleep: boolean,
): number {
  const getSnapshot = useCallback(() => {
    if (isAsleep) return 0;
    const raw = telemetrySnapshot?.sessionRam[sessionId] ?? fallbackMb;
    return raw < 0.5 ? 0 : Math.round(raw);
  }, [sessionId, fallbackMb, isAsleep]);

  return useSyncExternalStore(subscribeTelemetry, getSnapshot, getSnapshot);
}

export async function sleepMcpBackend(name: string): Promise<void> {
  const updated = await veloxApi.sleepMcpBackend(name);
  setMcpIfChanged(updated);
}

export async function sleepAllMcps(): Promise<void> {
  const updated = await veloxApi.sleepAllMcps();
  setMcpIfChanged(updated);
}
