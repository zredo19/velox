// Pure helpers for the desktop "Mobile" settings section (tested in tests/mobileSettings.test.ts).
import { isValidRelayUrl } from "../../lib/teamInvite.ts";
import type { MobileDeviceInfo } from "../../types/ipc";

// TODO(integration): replace these local contract types with MobileConfig / MobileStatus
// from "../../types/ipc" once Lane N merges the updated IPC types.
export type MobileRemoteState = "off" | "starting" | "online" | "error";

export interface MobileRemoteStatus {
  state: MobileRemoteState;
  endpointId: string | null;
  homeRelay: string | null;
  error: string | null;
}

export interface MobileConfigV2 {
  enabled: boolean;
  port: number;
  /** "" = automatic local LAN IP. Never 0.0.0.0 / ::. */
  bindHost: string;
  /** "" = this PC's name. */
  machineName: string;
  /** Accept remote iroh connections (default true). */
  remote: boolean;
  /** Published HTTPS PWA URL; "" = LAN only. */
  webAppUrl: string;
  /** Optional custom iroh relay URL; "" = public n0 relays. */
  relayUrl: string;
}

export interface MobileStatusV2 {
  enabled: boolean;
  running: boolean;
  url: string | null;
  listenAddr: string | null;
  lanIp: string | null;
  error: string | null;
  machineName: string;
  /** False when this build has no mobile app (dev build). */
  assetsAvailable: boolean;
  devices: MobileDeviceInfo[];
  connectedDeviceIds: string[];
  /** True when the active pairing code was burned after 10 failed attempts (cleared on new code). */
  pairingExpired?: boolean;
  remote: MobileRemoteStatus;
}

export const DEFAULT_MOBILE_CONFIG: MobileConfigV2 = {
  enabled: false,
  port: 43140,
  bindHost: "",
  machineName: "",
  remote: true,
  webAppUrl: "",
  relayUrl: "",
};

/** Fills missing fields when loading a legacy config (e.g. before Lane N fields exist). */
export function normalizeMobileConfig(
  raw: Partial<MobileConfigV2> | null | undefined,
): MobileConfigV2 {
  return {
    enabled: raw?.enabled ?? DEFAULT_MOBILE_CONFIG.enabled,
    port: raw?.port ?? DEFAULT_MOBILE_CONFIG.port,
    bindHost: raw?.bindHost ?? DEFAULT_MOBILE_CONFIG.bindHost,
    machineName: raw?.machineName ?? DEFAULT_MOBILE_CONFIG.machineName,
    remote: raw?.remote ?? DEFAULT_MOBILE_CONFIG.remote,
    webAppUrl: raw?.webAppUrl ?? DEFAULT_MOBILE_CONFIG.webAppUrl,
    relayUrl: raw?.relayUrl ?? DEFAULT_MOBILE_CONFIG.relayUrl,
  };
}

export type MobileStatusKind = "off" | "starting" | "running" | "unsafeBind" | "error";

/**
 * Collapses the backend status into what the section shows. `configEnabled` is the saved switch:
 * when it is off the section never says "ready", even if a stale status still does.
 */
export function classifyMobileStatus(
  status: MobileStatusV2 | null,
  configEnabled = true,
): MobileStatusKind {
  if (!configEnabled || !status || !status.enabled) return "off";
  if (status.running) return "running";
  const err = status.error ?? "";
  if (!err) return "starting";
  if (/unspecified address/i.test(err)) return "unsafeBind";
  return "error";
}

/** Collapses the remote iroh transport state, respecting the saved toggles. */
export function classifyMobileRemoteStatus(
  status: MobileStatusV2 | null,
  configEnabled = true,
  remoteEnabled = true,
): MobileRemoteState {
  if (!configEnabled || !remoteEnabled || !status || !status.enabled) return "off";
  return status.remote?.state ?? "off";
}

/** Empty (LAN only) or a valid https:// URL without a fragment. */
export function isValidWebAppUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.hostname.length > 0 && !parsed.hash;
  } catch {
    return false;
  }
}

export type MobileConfigError = "port" | "bindHost" | "webAppUrl" | "relayUrl";

/** Validates mobile config fields; returns the normalized config or an error key. */
export function validateMobileConfig(
  draft: MobileConfigV2,
): { ok: true; value: MobileConfigV2 } | { ok: false; error: MobileConfigError } {
  const port = Math.trunc(Number(draft.port));
  if (!Number.isFinite(port) || port < 1024 || port > 65535) {
    return { ok: false, error: "port" };
  }
  const bindHost = draft.bindHost.trim();
  if (bindHost === "0.0.0.0" || bindHost === "::" || bindHost === "[::]") {
    return { ok: false, error: "bindHost" };
  }
  const webAppUrl = draft.webAppUrl.trim();
  if (!isValidWebAppUrl(webAppUrl)) {
    return { ok: false, error: "webAppUrl" };
  }
  const relayUrl = draft.relayUrl.trim();
  if (!isValidRelayUrl(relayUrl)) {
    return { ok: false, error: "relayUrl" };
  }
  return {
    ok: true,
    value: {
      enabled: Boolean(draft.enabled),
      port,
      bindHost,
      machineName: draft.machineName.trim(),
      remote: Boolean(draft.remote),
      webAppUrl,
      relayUrl,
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
