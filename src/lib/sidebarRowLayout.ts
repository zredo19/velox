/* Pure helpers for the compact sidebar session row (lane T, round 5).
 * The session name owns the row: badges collapse to short marks before it truncates. */

const BRANCH_PREFIXES = /^(velox|feat|feature|fix|bugfix|hotfix|chore|perf|refactor|docs|test|ci|build|style|wip|release)\//i;

/** Short, recognisable branch label for a tiny chip: drops the conventional type prefix and
 * keeps the last path segment ("feat/ronda5-integracion" → "ronda5-integracion",
 * "user/x/topic" → "topic"). The full branch always lives in the tooltip. */
export function compactBranchLabel(branch: string): string {
  const trimmed = branch.trim();
  if (!trimmed) return trimmed;
  const withoutType = trimmed.replace(BRANCH_PREFIXES, "");
  const last = withoutType.split("/").filter(Boolean).pop();
  return last || trimmed;
}

/** One visible character for the profile mark ("trabajo" → "T", "ñandú" → "Ñ"). */
export function profileInitial(profile: string): string {
  const first = Array.from(profile.trim())[0];
  return first ? first.toLocaleUpperCase() : "?";
}

export type ProfileTone = "work" | "other";

export function profileTone(profile: string): ProfileTone {
  return profile.trim().toLowerCase() === "trabajo" || profile.trim().toLowerCase() === "work"
    ? "work"
    : "other";
}
