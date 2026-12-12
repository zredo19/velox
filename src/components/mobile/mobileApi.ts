// Tauri bindings of the mobile server, kept out of the shared src/lib/tauri.ts.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { MobilePairingInfo } from "../../types/ipc";
// TODO(integration): import MobileStatus directly from "../../types/ipc" once Lane N merges.
import type { MobileStatusV2 as MobileStatus } from "./mobileSettings";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface MobileApi {
  getStatus(): Promise<MobileStatus>;
  startPairing(): Promise<MobilePairingInfo>;
  revokeDevice(deviceId: string): Promise<MobileStatus>;
  onUpdated(cb: (status: MobileStatus) => void): Promise<UnlistenFn>;
}

const tauriMobileApi: MobileApi = {
  getStatus: () => invoke<MobileStatus>("get_mobile_status"),
  startPairing: () => invoke<MobilePairingInfo>("start_mobile_pairing"),
  revokeDevice: (deviceId) => invoke<MobileStatus>("revoke_mobile_device", { deviceId }),
  onUpdated: (cb) => listen<MobileStatus>("mobile-updated", (e) => cb(e.payload)),
};

/** Browser preview (`pnpm dev`): a running server with one paired phone. */
function createMockMobileApi(): MobileApi {
  const listeners = new Set<(s: MobileStatus) => void>();
  const mockEndpointId = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const mockRelay = "https://use1-1.relay.n0.iroh.link.";
  let status: MobileStatus = {
    enabled: true,
    running: true,
    url: "http://192.168.1.42:43140/mobile",
    listenAddr: "192.168.1.42:43140",
    lanIp: "192.168.1.42",
    error: null,
    machineName: "PC-DEV",
    assetsAvailable: true,
    devices: [
      {
        id: "dev-1",
        name: "iPhone de Dev",
        createdAt: new Date(Date.now() - 86_400_000 * 3).toISOString(),
        lastSeenAt: new Date(Date.now() - 600_000).toISOString(),
      },
    ],
    connectedDeviceIds: ["dev-1"],
    pairingExpired: false,
    remote: {
      state: "online",
      endpointId: mockEndpointId,
      homeRelay: mockRelay,
      error: null,
    },
  };
  const emit = () => listeners.forEach((cb) => cb(status));
  const qr =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/><path d="M1 1h7v7H1zM13 1h7v7h-7zM1 13h7v7H1zM10 10h2v2h-2z" fill="#000"/></svg>';
  return {
    getStatus: async () => status,
    startPairing: async () => {
      if (status.pairingExpired) {
        status = { ...status, pairingExpired: false };
        emit();
      }
      return {
        code: "K7Q2M9XR",
        url: `${status.url}#pair=K7Q2M9XR&pc=${mockEndpointId}&relay=${encodeURIComponent(mockRelay)}&name=${encodeURIComponent(status.machineName)}`,
        qrSvg: qr,
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      };
    },
    revokeDevice: async (deviceId) => {
      status = {
        ...status,
        devices: status.devices.filter((d) => d.id !== deviceId),
        connectedDeviceIds: status.connectedDeviceIds.filter((id) => id !== deviceId),
      };
      emit();
      return status;
    },
    onUpdated: async (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

export const mobileApi: MobileApi =
  typeof import.meta.env !== "undefined" && import.meta.env.DEV && !isTauriRuntime()
    ? createMockMobileApi()
    : tauriMobileApi;
