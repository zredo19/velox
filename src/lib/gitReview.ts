/**
 * Pure frontend helpers for Lane I (worktree branch naming, line review formatting,
 * and idle-triggered Changes panel refresh).
 */
import type { AgentActivity } from "./agentActivity.ts";

export const MAX_BRANCH_SLUG_LEN = 40;

const ACCENT_MAP: Record<string, string> = {
  á: "a", à: "a", ä: "a", â: "a", ã: "a",
  é: "e", è: "e", ë: "e", ê: "e",
  í: "i", ì: "i", ï: "i", î: "i",
  ó: "o", ò: "o", ö: "o", ô: "o", õ: "o",
  ú: "u", ù: "u", ü: "u", û: "u",
  ñ: "n", ç: "c",
};

/**
 * Mirrors Rust `git::slug::slugify`: lowercase ASCII hyphenated slug, max 40 chars.
 */
export function slugifyBranchSegment(raw: string): string {
  const trimmed = raw.trim().replace(/^velox[\\/]/i, "");
  let out = "";
  let prevDash = true;

  for (const ch of trimmed.toLowerCase()) {
    const mapped =
      (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9")
        ? ch
        : ACCENT_MAP[ch] ?? null;

    if (mapped) {
      if (out.length >= MAX_BRANCH_SLUG_LEN) break;
      out += mapped;
      prevDash = false;
    } else if (!prevDash) {
      if (out.length + 1 >= MAX_BRANCH_SLUG_LEN) break;
      out += "-";
      prevDash = true;
    }
  }

  out = out.replace(/-+$/, "");
  return out || "task";
}

/** Prefills `velox/<slug>` from an optional title or fallback label. */
export function buildDefaultBranchName(title: string, fallback = "task"): string {
  const source = title.trim() || fallback.trim() || "task";
  return `velox/${slugifyBranchSegment(source)}`;
}

/** Lightweight client-side check for obvious invalid git branch names before calling Rust. */
export function isBranchNameValid(raw: string): boolean {
  const name = raw.trim();
  if (!name) return false;
  if (name.startsWith("/") || name.endsWith("/") || name.startsWith(".") || name.endsWith(".")) {
    return false;
  }
  if (name.startsWith("-")) return false;
  if (name.includes("..") || name.includes("//") || name.includes("@{")) return false;
  if (name.endsWith(".lock")) return false;
  if (/[\s~^:?*[\]\\]/.test(name)) return false;
  return true;
}

export interface ReviewComment {
  id: string;
  file: string;
  startLine: number;
  endLine: number;
  side: "new" | "old";
  body: string;
}

/**
 * Formats accumulated line review comments into a single concise message ready to send to
 * the session's agent terminal.
 */
export function formatReviewPrompt(
  comments: readonly ReviewComment[],
  header = "Review of your changes:",
): string {
  const valid = comments
    .map((c) => ({ ...c, body: c.body.trim().replace(/\r\n/g, "\n") }))
    .filter((c) => c.body.length > 0);
  if (valid.length === 0) return "";

  const lines = [header.trim()];
  for (const c of valid) {
    const lo = Math.min(c.startLine, c.endLine);
    const hi = Math.max(c.startLine, c.endLine);
    const lineRef = lo === hi ? `${lo}` : `${lo}-${hi}`;
    const sideTag = c.side === "old" ? " (removed)" : "";
    const singleLineBody = c.body.replace(/\n+/g, " ");
    lines.push(`- ${c.file}:${lineRef}${sideTag} — ${singleLineBody}`);
  }
  return lines.join("\n");
}

/**
 * Returns true when an agent finishes a work turn (`working -> idle`), which is when the
 * Changes panel refreshes automatically without any background polling.
 */
export function shouldRefreshChangesOnActivity(
  prev: AgentActivity | null | undefined,
  next: AgentActivity | null | undefined,
): boolean {
  return prev === "working" && next === "idle";
}

/** Short display form for a worktree branch chip (strips redundant `velox/` prefix if long). */
export function formatBranchChipLabel(branch: string): string {
  const trimmed = branch.trim();
  if (trimmed.length <= 22) return trimmed;
  if (trimmed.startsWith("velox/")) {
    return trimmed.slice("velox/".length);
  }
  return trimmed;
}
