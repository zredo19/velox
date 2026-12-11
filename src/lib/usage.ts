import type { UsageAccount, UsageConfig } from "../types/ipc";
import { t } from "../i18n";
export {
  LEVEL_COLORS,
  pickHighestUsageAccount,
  pickWindow,
  sortAccounts,
  usageLevel,
  visibleAccounts,
  type HighestUsageEntry,
  type UsageLevel,
} from "./usageCore";

export function formatPercent(percent: number): string {
  return `${Math.round(percent)}%`;
}

/** "Claude 2 · trabajo", or the custom name the user gave the account. */
export function accountName(account: UsageAccount, cfg: UsageConfig): string {
  const custom = cfg.labels[account.id]?.trim();
  if (custom) return custom;
  const base = account.groupSize > 1 ? `${account.label} ${account.index}` : account.label;
  return account.profile ? `${base} · ${account.profile}` : base;
}

/** "in 2 h 10 min" / "en 2 h 10 min", "in 3 d 4 h", or "" when unknown. */
export function formatReset(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - now;
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return t("time.resetDone");
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return t("time.inMin", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("time.inHoursMin", { h: hours, m: mins % 60 });
  return t("time.inDaysHours", { d: Math.floor(hours / 24), h: hours % 24 });
}

export function formatAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return "";
  const mins = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(mins)) return "";
  if (mins < 1) return t("time.now");
  if (mins < 60) return t("time.agoMin", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 48) return t("time.agoHours", { n: hours });
  return t("time.agoDays", { n: Math.floor(hours / 24) });
}

/** Multi-line tooltip with every window of the account. */
export function accountTooltip(account: UsageAccount, cfg: UsageConfig): string {
  const lines = [accountName(account, cfg) + (account.account ? ` (${account.account})` : "")];
  for (const w of account.windows) {
    const reset = formatReset(w.resetsAt);
    lines.push(`${w.label}: ${formatPercent(w.usedPercent)}${reset ? ` · ${t("usage.resets", { when: reset })}` : ""}`);
  }
  if (account.status === "stale" && account.message) lines.push(`⚠ ${account.message}`);
  if (account.updatedAt) lines.push(t("usage.measuredTooltip", { ago: formatAgo(account.updatedAt) }));
  lines.push(t("usage.clickToCustomize"));
  return lines.join("\n");
}
