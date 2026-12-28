import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pickHighestUsageAccount } from "../src/lib/usageCore.ts";
import type { UsageAccount, UsageConfig } from "../src/types/ipc.ts";

const baseConfig: UsageConfig = {
  enabled: true,
  refreshMinutes: 5,
  display: "max",
  warnPercent: 70,
  criticalPercent: 90,
  showPercent: true,
  hidden: [],
  order: [],
  labels: {},
  sources: [],
};

function makeAccount(
  id: string,
  windows: { label: string; scope: "short" | "long" | "other"; usedPercent: number }[],
): UsageAccount {
  return {
    id,
    provider: "claude",
    icon: "claude",
    label: id,
    profile: null,
    account: "pro",
    index: 1,
    groupSize: 1,
    status: "ok",
    message: null,
    updatedAt: null,
    windows: windows.map((w) => ({ ...w, resetsAt: null })),
  };
}

test("pickHighestUsageAccount selects the visible account with highest usage and classifies level", () => {
  const accounts = [
    makeAccount("a", [{ label: "5h", scope: "short", usedPercent: 34 }]),
    makeAccount("b", [{ label: "5h", scope: "short", usedPercent: 92 }]),
    makeAccount("c", [{ label: "5h", scope: "short", usedPercent: 75 }]),
  ];

  const highest = pickHighestUsageAccount(accounts, baseConfig);
  assert.ok(highest);
  assert.equal(highest.account.id, "b");
  assert.equal(highest.window.usedPercent, 92);
  assert.equal(highest.level, "critical");
});

test("pickHighestUsageAccount skips hidden accounts and respects display window", () => {
  const accounts = [
    makeAccount("a", [
      { label: "5h", scope: "short", usedPercent: 95 },
      { label: "7d", scope: "long", usedPercent: 40 },
    ]),
    makeAccount("b", [
      { label: "5h", scope: "short", usedPercent: 20 },
      { label: "7d", scope: "long", usedPercent: 72 },
    ]),
  ];

  const hiddenHighest = pickHighestUsageAccount(accounts, {
    ...baseConfig,
    hidden: ["a"],
  });
  assert.ok(hiddenHighest);
  assert.equal(hiddenHighest.account.id, "b");
  assert.equal(hiddenHighest.level, "warn");

  const longHighest = pickHighestUsageAccount(accounts, {
    ...baseConfig,
    display: "long",
  });
  assert.ok(longHighest);
  assert.equal(longHighest.account.id, "b");
  assert.equal(longHighest.window.usedPercent, 72);
});

test("pickHighestUsageAccount returns null when no visible account has windows", () => {
  const accounts = [makeAccount("empty", [])];
  assert.equal(pickHighestUsageAccount(accounts, baseConfig), null);
});

test("title bar meters draw every visible account, not only the fullest one", () => {
  const src = readFileSync(new URL("../src/components/UsageMeters.tsx", import.meta.url), "utf8");
  const button = src.slice(src.indexOf("ref={btnRef}"), src.indexOf("{popoverOpen && ("));
  assert.match(button, /\{accounts\.map\(\(account\) => \{/);
  assert.match(
    button,
    /highest\.account\.id\s*\? "flex"\s*: mediumWidthIds\.has\(account\.id\)\s*\? "hidden xl:flex"\s*: "hidden 2xl:flex"/,
  );
  assert.match(button, /\+\{hiddenAtMediumWidth\}/);
});
