// == Lane V3 == Unit tests for updater version comparison, progress formatting, and mock parsing.
import test from "node:test";
import assert from "node:assert/strict";
import {
  closedCardAfter,
  compareVersions,
  computeProgressPercent,
  formatBytes,
  isNewerVersion,
  offerAfterDownload,
  offerAfterFailure,
  offerUpdate,
  parseSemver,
  parseUpdateMockMode,
  summarizeReleaseNotes,
  withdrawOffer,
} from "../src/lib/updaterModel.ts";

test("parseSemver handles plain, v-prefixed, prerelease, and invalid versions", () => {
  assert.deepEqual(parseSemver("0.1.0"), { major: 0, minor: 1, patch: 0, prerelease: null });
  assert.deepEqual(parseSemver("v1.2.3-beta.4"), {
    major: 1,
    minor: 2,
    patch: 3,
    prerelease: "beta.4",
  });
  assert.deepEqual(parseSemver("2.0.0+build.99"), {
    major: 2,
    minor: 0,
    patch: 0,
    prerelease: null,
  });
  assert.equal(parseSemver(""), null);
  assert.equal(parseSemver("not-a-version"), null);
  assert.equal(parseSemver("1.2"), null);
});

test("compareVersions and isNewerVersion follow semver precedence", () => {
  assert.equal(compareVersions("0.1.0", "0.1.0"), 0);
  assert.equal(compareVersions("v0.2.0", "0.1.9"), 1);
  assert.equal(compareVersions("0.1.9", "0.2.0"), -1);
  assert.equal(compareVersions("1.0.0", "1.0.0-rc.1"), 1);
  assert.equal(compareVersions("1.0.0-beta.2", "1.0.0-beta.10"), -1);

  assert.equal(isNewerVersion("0.2.0", "0.1.0"), true);
  assert.equal(isNewerVersion("0.1.0", "0.1.0"), false);
  assert.equal(isNewerVersion("0.1.0-rc.1", "0.1.0"), false);
});

test("formatBytes formats byte sizes cleanly across units", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(-50), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(250 * 1024), "250 KB");
  assert.equal(formatBytes(18.4 * 1024 * 1024), "18.4 MB");
  assert.equal(formatBytes(1.25 * 1024 * 1024 * 1024), "1.25 GB");
});

test("computeProgressPercent clamps values and handles unknown totals", () => {
  assert.equal(computeProgressPercent(50, 100), 50);
  assert.equal(computeProgressPercent(0, 100), 0);
  assert.equal(computeProgressPercent(150, 100), 100);
  assert.equal(computeProgressPercent(-10, 100), 0);
  assert.equal(computeProgressPercent(1024, null), null);
  assert.equal(computeProgressPercent(1024, 0), null);
});

test("summarizeReleaseNotes strips markdown headings, normalizes bullets, and caps lines", () => {
  const md = [
    "## Highlights",
    "",
    "- First feature",
    "* Second feature",
    "  - Third feature",
    "- Fourth feature",
    "- Fifth feature",
  ].join("\n");

  assert.deepEqual(summarizeReleaseNotes(md, 4), [
    "Highlights",
    "• First feature",
    "• Second feature",
    "• Third feature",
  ]);
  assert.deepEqual(summarizeReleaseNotes("", 4), []);
  assert.deepEqual(summarizeReleaseNotes(null, 4), []);
});

test("offerUpdate shows a new version without touching a download or an older offer already done", () => {
  const offer = { kind: "available", version: "0.4.2", canInstall: true, failed: false, staged: null } as const;
  assert.deepEqual(offerUpdate(null, "0.4.2", true), offer);
  assert.deepEqual(offerUpdate({ ...offer, failed: true }, "0.4.2", true), offer);

  const downloading = { kind: "downloading", version: "0.4.1", downloaded: 5, total: 10 } as const;
  assert.equal(offerUpdate(downloading, "0.4.2", true), downloading);

  const ready = { kind: "ready", version: "0.4.2" } as const;
  assert.equal(offerUpdate(ready, "0.4.2", true), ready);
  assert.deepEqual(offerUpdate(ready, "0.4.3", false), {
    ...offer,
    version: "0.4.3",
    canInstall: false,
    staged: "0.4.2",
  });
  assert.deepEqual(offerUpdate({ ...offer, staged: "0.4.1" }, "0.4.3", true), {
    ...offer,
    version: "0.4.3",
    staged: "0.4.1",
  });
});

test("offerAfterFailure offers the newest again and keeps what is already downloaded", () => {
  const offer = { kind: "available", version: "0.4.2", canInstall: true, failed: false, staged: null } as const;
  assert.deepEqual(offerAfterFailure(offer, null), { ...offer, failed: true });
  assert.deepEqual(offerAfterFailure(offer, "0.4.3"), { ...offer, version: "0.4.3", failed: true });
  assert.deepEqual(offerAfterFailure({ ...offer, staged: "0.4.1" }, "0.4.3"), {
    ...offer,
    version: "0.4.3",
    failed: true,
    staged: "0.4.1",
  });
});

test("a finished download never hides a newer offer", () => {
  const offer = { kind: "available", version: "0.4.3", canInstall: true, failed: false, staged: null } as const;
  assert.deepEqual(offerAfterDownload(offer, "0.4.2"), { ...offer, staged: "0.4.2" });
  assert.deepEqual(offerAfterDownload(offer, "0.4.3"), { kind: "ready", version: "0.4.3" });
  assert.deepEqual(offerAfterDownload(null, "0.4.3"), { kind: "ready", version: "0.4.3" });
});

test("withdrawOffer drops the offer but keeps what is already downloaded", () => {
  const offer = { kind: "available", version: "0.4.3", canInstall: true, failed: true, staged: null } as const;
  assert.equal(withdrawOffer(offer), null);
  assert.deepEqual(withdrawOffer({ ...offer, staged: "0.4.2" }), { kind: "ready", version: "0.4.2" });
  const ready = { kind: "ready", version: "0.4.2" } as const;
  assert.equal(withdrawOffer(ready), ready);
});

test("parseUpdateMockMode parses supported query values and ignores unknown ones", () => {
  assert.equal(parseUpdateMockMode("?updateMock=available"), "available");
  assert.equal(parseUpdateMockMode("?foo=1&updateMock=upToDate"), "upToDate");
  assert.equal(parseUpdateMockMode("?updateMock=error"), "error");
  assert.equal(parseUpdateMockMode("?updateMock=unconfigured"), "unconfigured");
  assert.equal(parseUpdateMockMode("?updateMock=downloading"), "downloading");
  assert.equal(parseUpdateMockMode("?updateMock=ready"), "ready");
  assert.equal(parseUpdateMockMode("?updateMock=bogus"), null);
  assert.equal(parseUpdateMockMode(""), null);
});

test("a card closed during the download opens again to offer the restart", () => {
  const downloading = { kind: "downloading", version: "1.1.0", downloaded: 1, total: 2 } as const;
  const ready = { kind: "ready", version: "1.1.0" } as const;
  const newer = { kind: "available", version: "1.2.0", canInstall: true, failed: false, staged: "1.1.0" } as const;
  const failed = { ...newer, version: "1.1.0", failed: true, staged: null };
  assert.equal(closedCardAfter("1.1.0", downloading, ready), null);
  assert.equal(closedCardAfter("1.1.0", downloading, newer), null);
  // Closed again, or after a failed download, it stays closed.
  assert.equal(closedCardAfter("1.1.0", ready, ready), "1.1.0");
  assert.equal(closedCardAfter("1.1.0", downloading, failed), "1.1.0");
});
