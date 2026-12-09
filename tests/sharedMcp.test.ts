import assert from "node:assert/strict";
import test from "node:test";
import {
  configLabel,
  errorText,
  estimatedSavingsMb,
  formatMemory,
  fullCommand,
  serverKey,
  shortCommand,
  sortServers,
} from "../src/lib/sharedMcp.ts";
import type { DetectedMcpServer } from "../src/types/ipc.ts";

const server = (over: Partial<DetectedMcpServer>): DetectedMcpServer => ({
  name: "winhands",
  configPath: "C:\\Users\\dev\\.claude.json",
  profile: null,
  command: "C:\\tools\\python.exe",
  args: ["-m", "winhands"],
  state: "local",
  backend: null,
  runningInstances: 0,
  memoryMb: 0,
  ...over,
});

test("serverKey tells the same server apart across profile configs", () => {
  const a = server({});
  const b = server({ configPath: "C:\\Users\\dev\\.claude-trabajo\\.claude.json", profile: "trabajo" });
  assert.notEqual(serverKey(a), serverKey(b));
});

test("sortServers puts local servers first, then by name and profile", () => {
  const sorted = sortServers([
    server({ name: "zeta", state: "shared" }),
    server({ name: "winhands", profile: "trabajo" }),
    server({ name: "github" }),
    server({ name: "winhands" }),
  ]);
  assert.deepEqual(
    sorted.map((s) => `${s.state}:${s.name}:${s.profile ?? ""}`),
    ["local:github:", "local:winhands:", "local:winhands:trabajo", "shared:zeta:"],
  );
});

test("commands are shortened for display and quoted in full for tooltips", () => {
  assert.equal(shortCommand("C:\\tools\\python.exe", ["-m", "winhands"]), "python.exe -m winhands");
  assert.equal(shortCommand("npx", ["-y", "pkg"]), "npx -y pkg");
  assert.equal(
    fullCommand("C:\\Program Files\\node.exe", ["--db", "C:\\my data\\x.db"]),
    '"C:\\Program Files\\node.exe" --db "C:\\my data\\x.db"',
  );
});

test("configLabel keeps the profile folder", () => {
  assert.equal(configLabel("C:\\Users\\dev\\.claude.json"), ".claude.json");
  assert.equal(
    configLabel("C:\\Users\\dev\\.claude-trabajo\\.claude.json"),
    ".claude-trabajo\\.claude.json",
  );
  assert.equal(configLabel("/home/dev/.claude.json"), ".claude.json");
});

test("formatMemory switches to GB from 1024 MB", () => {
  assert.equal(formatMemory(419.4), "419 MB");
  assert.equal(formatMemory(1257), "1.2 GB");
  assert.equal(formatMemory(0), "0 MB");
});

test("estimatedSavingsMb keeps one copy and counts a command listed in two profiles once", () => {
  const servers = [
    server({ runningInstances: 3, memoryMb: 1200 }),
    // Same command in another profile: the RAM estimate saw the same three processes.
    server({ profile: "trabajo", configPath: "C:\\Users\\dev\\.claude-trabajo\\.claude.json", runningInstances: 3, memoryMb: 1200 }),
    server({ name: "github", command: "npx", args: ["-y", "gh"], runningInstances: 1, memoryMb: 110 }),
    server({ name: "shared", state: "shared", runningInstances: 1, memoryMb: 400 }),
  ];
  assert.equal(estimatedSavingsMb(servers), 800);
  assert.equal(estimatedSavingsMb([]), 0);
});

test("errorText handles Tauri string errors and Error objects", () => {
  assert.equal(errorText("MCP gateway error: boom"), "MCP gateway error: boom");
  assert.equal(errorText(new Error("bad")), "bad");
  assert.equal(errorText(42), "42");
});
