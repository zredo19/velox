// == Lane V3 == Pure updater domain helpers (no Tauri/React imports, directly unit-tested).

export interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export type UpdateMockMode =
  | "available"
  | "upToDate"
  | "error"
  | "unconfigured"
  | "downloading"
  | "ready";

export interface UpdaterStatusInfo {
  configured: boolean;
  currentVersion: string;
  endpoint: string;
  configDir: string;
  /** Version already downloaded and waiting for Velox to close. */
  readyVersion: string | null;
  /** Newer version found by the background check. */
  availableVersion: string | null;
}

export interface UpdateCheckResponse {
  status: "unconfigured" | "upToDate" | "available";
  currentVersion: string;
  version: string | null;
  date: string | null;
  body: string | null;
  endpoint: string;
}

export interface UpdateProgressPayload {
  phase: "downloading" | "finished";
  downloaded: number;
  total: number | null;
}

export type UpdaterUiState =
  | { kind: "idle" }
  | { kind: "unconfigured" }
  | { kind: "checking" }
  | { kind: "upToDate"; checkedAt: string }
  | { kind: "available"; version: string; date: string | null; body: string | null }
  | { kind: "downloading"; version: string; downloaded: number; total: number | null }
  | { kind: "ready"; version: string }
  | { kind: "error"; message: string };

/** What the title bar offers. `canInstall` is false in copies built from source. */
export type UpdateNotice =
  | {
      kind: "available";
      version: string;
      canInstall: boolean;
      failed: boolean;
      /** An older version already downloaded: it can be installed without waiting for this one. */
      staged: string | null;
    }
  | { kind: "downloading"; version: string; downloaded: number; total: number | null }
  | { kind: "ready"; version: string };

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Parse a semantic version string (e.g. "0.2.0", "v1.4.2-beta.1"). Returns null if invalid. */
export function parseSemver(raw: string | null | undefined): SemverParts | null {
  if (!raw) return null;
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

/**
 * Compare two semver strings: returns -1 if a < b, 0 if equal, 1 if a > b.
 * Stable release beats prerelease of the same core version (1.0.0 > 1.0.0-rc.1).
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;

  const aIds = pa.prerelease.split(".");
  const bIds = pb.prerelease.split(".");
  const len = Math.max(aIds.length, bIds.length);
  for (let i = 0; i < len; i++) {
    const ai = aIds[i];
    const bi = bIds[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ai !== bi) {
      return ai < bi ? -1 : 1;
    }
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

/** Format byte counts cleanly for download progress labels (B / KB / MB / GB). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

/** A new offer never interrupts a download, nor hides a version that is already downloaded. */
export function offerUpdate(
  current: UpdateNotice | null,
  version: string,
  canInstall: boolean,
): UpdateNotice {
  if (current?.kind === "downloading") return current;
  if (current?.kind === "ready" && !isNewerVersion(version, current.version)) return current;
  const staged =
    current?.kind === "ready"
      ? current.version
      : current?.kind === "available"
        ? current.staged
        : null;
  return { kind: "available", version, canInstall, failed: false, staged };
}

/** The offer again, to retry a failed download. `announced` is a release that came out meanwhile. */
export function offerAfterFailure(
  offer: Extract<UpdateNotice, { kind: "available" }>,
  announced: string | null,
): UpdateNotice {
  const version = announced && isNewerVersion(announced, offer.version) ? announced : offer.version;
  return { ...offer, version, failed: true };
}

/** `version` finished downloading. A newer offer stays, with the download beside it. */
export function offerAfterDownload(current: UpdateNotice | null, version: string): UpdateNotice {
  if (current?.kind === "available" && isNewerVersion(current.version, version)) {
    return { ...current, staged: version };
  }
  return { kind: "ready", version };
}

/**
 * The version whose card stays closed after a step. Closing the card hides the offer and its
 * download, but once downloaded it opens again: the restart is what the user is waiting for.
 */
export function closedCardAfter(
  closed: string | null,
  previous: UpdateNotice | null,
  next: UpdateNotice | null,
): string | null {
  const downloaded =
    next?.kind === "ready" || (next?.kind === "available" && next.staged !== null);
  return previous?.kind === "downloading" && downloaded ? null : closed;
}

/** The server has nothing newer: the offer goes, but what is already downloaded still installs. */
export function withdrawOffer(current: UpdateNotice | null): UpdateNotice | null {
  if (current?.kind !== "available") return current;
  return current.staged ? { kind: "ready", version: current.staged } : null;
}

/** Compute clamped download progress percentage (0..100), or null when total size is unknown. */
export function computeProgressPercent(downloaded: number, total: number | null | undefined): number | null {
  if (total === null || total === undefined || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  if (!Number.isFinite(downloaded) || downloaded <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((downloaded / total) * 100)));
}

/** Extract up to `maxLines` concise plain-text lines from Markdown release notes. */
export function summarizeReleaseNotes(body: string | null | undefined, maxLines = 4): string[] {
  if (!body) return [];
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*#+\s*/, "").replace(/^\s*[-*]\s*/, "• ").trim())
    .filter(Boolean);
  return lines.slice(0, maxLines);
}

const VALID_MOCK_MODES = new Set<string>([
  "available",
  "upToDate",
  "error",
  "unconfigured",
  "downloading",
  "ready",
]);

/** Parse `?updateMock=<mode>` from a query string for local browser testing. */
export function parseUpdateMockMode(search: string | null | undefined): UpdateMockMode | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  const raw = params.get("updateMock")?.trim();
  if (!raw || !VALID_MOCK_MODES.has(raw)) return null;
  return raw as UpdateMockMode;
}
