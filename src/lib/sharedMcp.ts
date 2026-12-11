/** Pure helpers for the "Detected stdio MCP servers" section (no React, tested in node). */
import type { DetectedMcpServer } from "../types/ipc.ts";

/** Stable key for one entry: the same server name can live in several profile configs. */
export function serverKey(server: Pick<DetectedMcpServer, "configPath" | "name">): string {
  return `${server.configPath}::${server.name}`;
}

/** Shared entries last; then by name, default profile first. */
export function sortServers(servers: readonly DetectedMcpServer[]): DetectedMcpServer[] {
  return [...servers].sort((a, b) => {
    if (a.state !== b.state) return a.state === "local" ? -1 : 1;
    const byName = a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    return (a.profile ?? "").localeCompare(b.profile ?? "");
  });
}

/** "C:\…\python.exe -m winhands" → "python.exe -m winhands" (the full path goes in a tooltip). */
export function shortCommand(command: string, args: readonly string[]): string {
  const program = command.split(/[\\/]/).pop() || command;
  return [program, ...args].join(" ");
}

export function fullCommand(command: string, args: readonly string[]): string {
  return [command, ...args].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");
}

/** "C:\Users\dev\.claude-trabajo\.claude.json" → ".claude-trabajo\.claude.json". */
export function configLabel(configPath: string): string {
  const parts = configPath.split(/[\\/]/).filter(Boolean);
  const file = parts.pop() ?? configPath;
  const dir = parts.pop();
  return dir && dir.startsWith(".claude") ? `${dir}\\${file}` : file;
}

export function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Rounded MB, or GB with one decimal from 1024 MB. */
export function formatMemory(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${Math.round(mb)} MB`;
}

/**
 * RAM that sharing would free: every running copy but one. The RAM estimate matches processes
 * by command line, so the same command listed in several profiles reports the same processes:
 * it is counted once.
 */
export function estimatedSavingsMb(servers: readonly DetectedMcpServer[]): number {
  const byCommand = new Map<string, { copies: number; mb: number }>();
  for (const s of servers) {
    if (s.state !== "local" || s.runningInstances === 0) continue;
    const key = fullCommand(s.command, s.args).toLowerCase();
    const seen = byCommand.get(key);
    if (!seen || s.runningInstances > seen.copies) {
      byCommand.set(key, { copies: s.runningInstances, mb: s.memoryMb });
    }
  }
  let total = 0;
  for (const { copies, mb } of byCommand.values()) {
    if (copies > 1) total += mb - mb / copies;
  }
  return Math.round(total);
}
