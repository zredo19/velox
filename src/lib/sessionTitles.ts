import type { AgentKind } from "../types/ipc";

/** Human-readable agent names, used when a session's folder adds nothing to its title. */
export const AGENT_DISPLAY_NAMES: Record<AgentKind, string> = {
  claude: "Claude Code",
  agy: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
  shell: "PowerShell",
};

const COPY_SUFFIX = /\s#\d+$/;

/** Drops a trailing ` #<n>` copy marker added by {@link uniqueSessionTitle}. */
export function stripCopySuffix(title: string): string {
  return title.replace(COPY_SUFFIX, "").trim();
}

/**
 * Returns `base` when no session uses it yet, otherwise `base #2`, `base #3`… (first free number).
 * A `#n` marker already on `base` is dropped first, so duplicating "api #2" gives "api #3",
 * never "api #2 #2". `#` is used instead of "(2)" because folders are often named "x (2)".
 */
export function uniqueSessionTitle(base: string, existingTitles: Iterable<string>): string {
  const root = stripCopySuffix(base) || base.trim();
  const taken = new Set<string>();
  for (const t of existingTitles) taken.add(t.trim().toLowerCase());
  if (!taken.has(root.toLowerCase())) return root;
  for (let n = 2; ; n++) {
    const candidate = `${root} #${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

// Leading status glyphs agents put in the window title: braille spinners, ◐-◓, ✳ ✶ ✻ ✽ ✢ · * etc.
const LEADING_GLYPHS = /^[^\p{L}\p{N}]+/u;
const GENERIC_TITLES = new Set([
  "claude",
  "claude code",
  "codex",
  "openai codex",
  "opencode",
  "antigravity",
  "agy",
  "gemini",
  "powershell",
  "windows powershell",
  "pwsh",
  "cmd",
  "command prompt",
  "símbolo del sistema",
  "node",
  "bash",
  "terminal",
]);
const MAX_TASK_TITLE = 80;

/**
 * Turns the window title an agent sets via OSC 0/2 (Claude Code uses "✳ <task summary>")
 * into a short task label, or `null` when it carries nothing beyond what the row already shows:
 * an app name, an executable or folder path, the session title or the folder name.
 */
export function cleanAgentTitle(
  raw: string,
  context: { sessionTitle?: string; cwd?: string } = {},
): string | null {
  const visible = raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/^(administrator|administrador):\s*/i, "")
    .trim();
  // Paths first: "~" and "/" would otherwise be stripped as leading glyphs.
  if (/^[a-z]:[\\/]/i.test(visible) || visible.startsWith("/") || visible.startsWith("~")) return null;
  const title = visible.replace(LEADING_GLYPHS, "").trim();
  if (!title) return null;

  const lower = title.toLowerCase();
  if (GENERIC_TITLES.has(lower)) return null;
  if (/\.(exe|cmd|bat|ps1)$/i.test(title)) return null;
  if (/^[a-z]:[\\/]/i.test(title)) return null;

  const sessionTitle = context.sessionTitle?.trim().toLowerCase();
  if (sessionTitle && (lower === sessionTitle || lower === stripCopySuffix(sessionTitle))) {
    return null;
  }
  if (context.cwd) {
    const cwd = context.cwd.replace(/[\\/]+$/, "");
    const base = cwd.split(/[\\/]/).pop()?.toLowerCase();
    if (lower === cwd.toLowerCase() || (base && lower === base)) return null;
  }

  return title.length > MAX_TASK_TITLE ? `${title.slice(0, MAX_TASK_TITLE - 1).trimEnd()}…` : title;
}
