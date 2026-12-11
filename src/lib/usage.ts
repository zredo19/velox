import type { UsageAccount, UsageConfig, UsageDisplay, UsageWindow } from "../types/ipc";
import { t } from "../i18n";

/** The window a meter shows for the chosen display mode (falls back to the fullest one). */
export function pickWindow(account: UsageAccount, display: UsageDisplay): UsageWindow | null {
  if (account.windows.length === 0) return null;
  const fullest = account.windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  if (display === "max") return fullest;
  return account.windows.find((w) => w.scope === display) ?? fullest;
}

export type UsageLevel = "ok" | "warn" | "critical";

export function usageLevel(percent: number, cfg: UsageConfig): UsageLevel {
  if (percent >= cfg.criticalPercent) return "critical";
  if (percent >= cfg.warnPercent) return "warn";
  return "ok";
}

export const LEVEL_COLORS: Record<UsageLevel, string> = {
  ok: "#22C55E",
  warn: "#F59E0B",
  critical: "#F43F5E",
};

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

/** Accounts in the user's order (unlisted ones keep detection order, after the listed ones). */
export function sortAccounts(accounts: UsageAccount[], cfg: UsageConfig): UsageAccount[] {
  const rank = new Map(cfg.order.map((id, i) => [id, i]));
  return accounts
    .map((a, i) => ({ a, i }))
    .sort((x, y) => {
      const rx = rank.get(x.a.id) ?? cfg.order.length + x.i;
      const ry = rank.get(y.a.id) ?? cfg.order.length + y.i;
      return rx - ry;
    })
    .map(({ a }) => a);
}

/** Meters drawn in the title bar: accounts with numbers that the user did not hide. */
export function visibleAccounts(accounts: UsageAccount[], cfg: UsageConfig): UsageAccount[] {
  const hidden = new Set(cfg.hidden);
  return sortAccounts(accounts, cfg).filter((a) => a.windows.length > 0 && !hidden.has(a.id));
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
