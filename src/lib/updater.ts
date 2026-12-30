// == Lane V3 == Frontend bridge for Velox auto-updater & config-folder opener.
// Uses native Rust commands in Tauri and a rich URL-driven mock in browser dev mode
// (`?updateMock=available|upToDate|error|unconfigured|downloading|ready`).
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  parseUpdateMockMode,
  type UpdateCheckResponse,
  type UpdateMockMode,
  type UpdateProgressPayload,
  type UpdaterStatusInfo,
} from "./updaterModel";

export * from "./updaterModel";

const EVT_UPDATER_PROGRESS = "updater-progress";
const EVT_UPDATER_READY = "updater-ready";
const EVT_UPDATER_RELEASE = "updater-release";
const DEFAULT_ENDPOINT =
  "https://github.com/zredo19/velox/releases/latest/download/latest.json";
const FALLBACK_VERSION = "0.1.0";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function getActiveUpdateMockMode(): UpdateMockMode | null {
  if (isTauriRuntime() || typeof window === "undefined") return null;
  return parseUpdateMockMode(window.location.search);
}

const MOCK_RELEASE_BODY = [
  "• Always-awake sessions with coffee pin & RAM summary",
  "• First-class Settings with Ctrl+F search and JSON export",
  "• Faster startup and lower idle memory footprint",
].join("\n");

export async function getUpdaterStatus(): Promise<UpdaterStatusInfo> {
  if (isTauriRuntime()) {
    return invoke<UpdaterStatusInfo>("get_updater_status");
  }
  const mock = getActiveUpdateMockMode();
  return {
    configured: mock !== "unconfigured",
    currentVersion: FALLBACK_VERSION,
    endpoint: DEFAULT_ENDPOINT,
    configDir: "C:\\Users\\dev\\AppData\\Roaming\\velox",
    readyVersion: mock === "ready" ? "0.2.0" : null,
    availableVersion: mock === "available" || mock === "downloading" ? "0.2.0" : null,
  };
}

export async function checkForUpdate(): Promise<UpdateCheckResponse> {
  if (isTauriRuntime()) {
    return invoke<UpdateCheckResponse>("check_for_update");
  }
  const mock = getActiveUpdateMockMode();
  await new Promise((r) => setTimeout(r, 280));

  if (mock === "unconfigured") {
    return {
      status: "unconfigured",
      currentVersion: FALLBACK_VERSION,
      version: null,
      date: null,
      body: null,
      endpoint: DEFAULT_ENDPOINT,
    };
  }
  if (mock === "error") {
    throw new Error("Could not reach github.com (simulated network timeout)");
  }
  if (mock === "available" || mock === "downloading" || mock === "ready") {
    return {
      status: "available",
      currentVersion: FALLBACK_VERSION,
      version: "0.2.0",
      date: "2026-12-13",
      body: MOCK_RELEASE_BODY,
      endpoint: DEFAULT_ENDPOINT,
    };
  }
  return {
    status: "upToDate",
    currentVersion: FALLBACK_VERSION,
    version: null,
    date: null,
    body: null,
    endpoint: DEFAULT_ENDPOINT,
  };
}

/** Calls `onReady` when an update finished downloading. It installs when Velox closes. */
export function onUpdateReady(onReady: (version: string) => void): () => void {
  if (!isTauriRuntime()) return () => {};
  const unlisten = listen<string>(EVT_UPDATER_READY, (event) => onReady(event.payload));
  return () => {
    void unlisten.then((stop) => stop());
  };
}

/** Calls `onRelease` when the background check finds a newer published release. */
export function onReleaseAvailable(onRelease: (version: string) => void): () => void {
  if (!isTauriRuntime()) return () => {};
  const unlisten = listen<string>(EVT_UPDATER_RELEASE, (event) => onRelease(event.payload));
  return () => {
    void unlisten.then((stop) => stop());
  };
}

export async function openReleasesPage(): Promise<void> {
  if (isTauriRuntime()) await invoke<void>("open_releases_page");
}

export async function downloadUpdate(
  onProgress: (ev: UpdateProgressPayload) => void,
): Promise<{ version: string; ready: boolean }> {
  if (isTauriRuntime()) {
    let unlisten: UnlistenFn | undefined;
    try {
      unlisten = await listen<UpdateProgressPayload>(EVT_UPDATER_PROGRESS, (event) => {
        onProgress(event.payload);
      });
      return await invoke<{ version: string; ready: boolean }>("download_update");
    } finally {
      unlisten?.();
    }
  }

  // Dev browser simulation: smooth progress across 18.4 MB.
  const totalBytes = Math.round(18.4 * 1024 * 1024);
  const steps = 20;
  for (let i = 1; i <= steps; i++) {
    await new Promise((r) => setTimeout(r, 120));
    onProgress({
      phase: "downloading",
      downloaded: Math.round((totalBytes * i) / steps),
      total: totalBytes,
    });
  }
  onProgress({ phase: "finished", downloaded: totalBytes, total: totalBytes });
  return { version: "0.2.0", ready: true };
}

export async function restartForUpdate(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>("restart_for_update");
    return;
  }
  window.location.reload();
}

export async function openConfigDir(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("open_config_dir");
  }
  return "C:\\Users\\dev\\AppData\\Roaming\\velox";
}
