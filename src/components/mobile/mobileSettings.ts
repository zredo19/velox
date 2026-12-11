// Pure helpers for the desktop "Mobile" settings section (tested in tests/mobileSettings.test.ts).
import type { MobileConfig, MobileDeviceInfo, MobileStatus } from "../../types/ipc";

export const DEFAULT_MOBILE_CONFIG: MobileConfig = {
  enabled: false,
  port: 43140,
  bindHost: "",
  machineName: "",
  tailscaleServe: false,
  serveHttpsPort: 8443,
};

export type MobileStatusKind =
  | "off"
  | "starting"
  | "running"
  | "noTailscale"
  | "unsafeBind"
  | "error";

/**
 * Collapses the backend status into what the section shows. `configEnabled` is the saved switch:
 * when it is off the section never says "ready", even if a stale status still does.
 */
export function classifyMobileStatus(
  status: MobileStatus | null,
  configEnabled = true,
): MobileStatusKind {
  if (!configEnabled || !status || !status.enabled) return "off";
  if (status.running) return "running";
  const err = status.error ?? "";
  if (!err) return "starting";
  if (/tailscale not detected/i.test(err)) return "noTailscale";
  if (/unspecified address/i.test(err)) return "unsafeBind";
  return "error";
}

/** Validates the advanced fields; returns the normalized config or an error key. */
export function validateMobileConfig(
  draft: MobileConfig,
): { ok: true; value: MobileConfig } | { ok: false; error: "port" | "bindHost" | "servePort" } {
  const port = Math.trunc(Number(draft.port));
  if (!Number.isFinite(port) || port < 1024 || port > 65535) {
    return { ok: false, error: "port" };
  }
  const bindHost = draft.bindHost.trim();
  if (bindHost === "0.0.0.0" || bindHost === "::" || bindHost === "[::]") {
    return { ok: false, error: "bindHost" };
  }
  const servePort = Math.trunc(Number(draft.serveHttpsPort));
  if (!Number.isFinite(servePort) || servePort < 1 || servePort > 65535) {
    return { ok: false, error: "servePort" };
  }
  return {
    ok: true,
    value: {
      ...draft,
      port,
      bindHost,
      machineName: draft.machineName.trim(),
      serveHttpsPort: servePort,
    },
  };
}

/** Most recently used first. */
export function sortDevices(devices: readonly MobileDeviceInfo[]): MobileDeviceInfo[] {
  return [...devices].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

/** True when a phone paired after the pairing window opened (the QR can be closed). */
export function pairedSince(
  before: readonly MobileDeviceInfo[],
  after: readonly MobileDeviceInfo[],
): MobileDeviceInfo | null {
  const known = new Set(before.map((d) => d.id));
  return after.find((d) => !known.has(d.id)) ?? null;
}

/** QR SVG as an <img> source (no innerHTML). */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// The command palette asks the section to start pairing as soon as it mounts.
let pendingPairing = false;

export function requestMobilePairing(): void {
  pendingPairing = true;
}

export function hasMobilePairingRequest(): boolean {
  return pendingPairing;
}

export function takeMobilePairingRequest(): boolean {
  const pending = pendingPairing;
  pendingPairing = false;
  return pending;
}
