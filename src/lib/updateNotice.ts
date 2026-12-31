// The update on offer, shared by the title bar button and Settings → About: whoever starts the
// download, both show the same progress.
import { useSyncExternalStore } from "react";
import {
  closedCardAfter,
  downloadUpdate,
  getActiveUpdateMockMode,
  getUpdaterStatus,
  onReleaseAvailable,
  onUpdateReady,
  openReleasesPage,
  offerAfterDownload,
  offerAfterFailure,
  offerUpdate,
  restartForUpdate,
  withdrawOffer,
  type UpdateNotice,
} from "./updater";

let notice: UpdateNotice | null = null;
/** Null until the backend answers: not knowing is not the same as a copy that cannot update. */
let canInstall: boolean | null = null;
/** A release announced during a download. The backend announces each one once, so it is kept. */
let announcedMeanwhile: string | null = null;
/** The version whose corner card was closed: it shows in the title bar instead. */
let closedVersion: string | null = null;
let restartHandler: () => void = () => void restartForUpdate();
const listeners = new Set<() => void>();

function setNotice(next: UpdateNotice | null): void {
  if (next === notice) return;
  closedVersion = closedCardAfter(closedVersion, notice, next);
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

/** Closing the card holds for that version until it is downloaded; a newer one opens it again. */
export function isUpdateCardOpen(): boolean {
  return notice !== null && notice.version !== closedVersion;
}

export function useUpdateCardOpen(): boolean {
  return useSyncExternalStore(subscribe, isUpdateCardOpen);
}

export function closeUpdateCard(): void {
  closedVersion = notice?.version ?? null;
  for (const listener of [...listeners]) listener();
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
  if (notice?.kind === "downloading") announcedMeanwhile = version;
  setNotice(offerUpdate(notice, version, canInstall ?? false));
}

/** A check found nothing newer, so an earlier offer (a release since withdrawn) no longer stands. */
export function withdrawUpdate(): void {
  setNotice(withdrawOffer(notice));
}

async function readCanInstall(): Promise<boolean> {
  canInstall ??= (await getUpdaterStatus()).configured;
  return canInstall;
}

/** The window decides how to restart, so every restart button warns about agents at work. */
export function onRestartRequested(handler: () => void): () => void {
  restartHandler = handler;
  return () => {
    if (restartHandler === handler) restartHandler = () => void restartForUpdate();
  };
}

export function requestRestart(): void {
  restartHandler();
}

/** Follows the background check. It only announces: nothing downloads until the user asks. */
export function startUpdateNotices(): () => void {
  let stopped = false;
  const stopRelease = onReleaseAvailable((version) => {
    void readCanInstall()
      .catch(() => false)
      .then(() => {
        if (!stopped) announceUpdate(version);
      });
  });
  const stopReady = onUpdateReady((version) =>
    // It can arrive after the download call has already answered.
    setNotice(offerAfterDownload(notice, version)),
  );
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
 * the offer back so it can be tried again. Resolves to "current" when there was nothing newer, and
 * to "elsewhere" when this call did not download anything.
 */
export async function installUpdate(): Promise<"ready" | "current" | "elsewhere"> {
  const offer = notice;
  if (offer?.kind !== "available") return "elsewhere";
  let installable: boolean;
  try {
    installable = await readCanInstall();
  } catch (err) {
    if (notice === offer) setNotice({ ...offer, failed: true });
    throw err;
  }
  // Pressed twice while waiting: the first press is already on it.
  if (notice !== offer) return "elsewhere";
  if (!installable) {
    await openReleasesPage();
    return "elsewhere";
  }
  const { version } = offer;
  announcedMeanwhile = null;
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
    if (!result.ready) {
      setNotice(withdrawOffer(offer));
      return "current";
    }
    setNotice(offerAfterDownload(notice, result.version));
    if (announcedMeanwhile) announceUpdate(announcedMeanwhile);
    return "ready";
  } catch (err) {
    setNotice(offerAfterFailure(offer, announcedMeanwhile));
    throw err;
  }
}
