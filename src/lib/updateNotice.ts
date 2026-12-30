// The update on offer, shared by the title bar button and Settings → About: whoever starts the
// download, both show the same progress.
import { useSyncExternalStore } from "react";
import {
  downloadUpdate,
  getActiveUpdateMockMode,
  getUpdaterStatus,
  onReleaseAvailable,
  onUpdateReady,
  openReleasesPage,
  offerUpdate,
  type UpdateNotice,
} from "./updater";

let notice: UpdateNotice | null = null;
let canInstall = false;
const listeners = new Set<() => void>();

function setNotice(next: UpdateNotice | null): void {
  if (next === notice) return;
  notice = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUpdateNotice(): UpdateNotice | null {
  return useSyncExternalStore(subscribe, () => notice);
}

/** Calls `onDownloaded` when a download that was on screen ends, not for one found already done. */
export function onUpdateDownloaded(onDownloaded: (version: string) => void): () => void {
  let previous = notice;
  return subscribe(() => {
    const wasDownloading = previous?.kind === "downloading";
    previous = notice;
    if (wasDownloading && notice?.kind === "ready") onDownloaded(notice.version);
  });
}

export function announceUpdate(version: string): void {
  setNotice(offerUpdate(notice, version, canInstall));
}

/** Follows the background check. It only announces: nothing downloads until the user asks. */
export function startUpdateNotices(): () => void {
  let stopped = false;
  const stopRelease = onReleaseAvailable(announceUpdate);
  const stopReady = onUpdateReady((version) => setNotice({ kind: "ready", version }));
  void getUpdaterStatus()
    .then((status) => {
      if (stopped) return;
      canInstall = status.configured;
      if (status.readyVersion) setNotice({ kind: "ready", version: status.readyVersion });
      const known = status.availableVersion ?? (notice?.kind === "available" ? notice.version : null);
      if (known) announceUpdate(known);
      if (getActiveUpdateMockMode() === "downloading") void installUpdate().catch(() => {});
    })
    .catch(() => {
      // Without the status there is nothing to offer yet: the next check announces again.
    });
  return () => {
    stopped = true;
    stopRelease();
    stopReady();
  };
}

/**
 * Downloads the update on offer and leaves it ready to restart. A copy built from source cannot
 * replace itself, so it opens the download page. Throws when the download fails, after putting
 * the offer back so it can be tried again.
 */
export async function installUpdate(): Promise<void> {
  const offer = notice;
  if (offer?.kind !== "available") return;
  if (!offer.canInstall) {
    await openReleasesPage();
    return;
  }
  const { version } = offer;
  setNotice({ kind: "downloading", version, downloaded: 0, total: null });
  try {
    const result = await downloadUpdate((progress) => {
      if (progress.phase !== "downloading" || notice?.kind !== "downloading") return;
      setNotice({
        kind: "downloading",
        version,
        downloaded: progress.downloaded,
        total: progress.total,
      });
    });
    setNotice(result.ready ? { kind: "ready", version: result.version } : null);
  } catch (err) {
    setNotice({ ...offer, failed: true });
    throw err;
  }
}
