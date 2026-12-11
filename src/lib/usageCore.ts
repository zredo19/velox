import type { UsageAccount, UsageConfig, UsageDisplay, UsageWindow } from "../types/ipc";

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
  ok: "var(--velox-success-text)",
  warn: "var(--velox-warning-text)",
  critical: "var(--velox-danger-text)",
};

export interface HighestUsageEntry {
  account: UsageAccount;
  window: UsageWindow;
  level: UsageLevel;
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

/** Picks the visible account with the highest percentage for the compact titlebar chip. */
export function pickHighestUsageAccount(
  accounts: UsageAccount[],
  cfg: UsageConfig,
): HighestUsageEntry | null {
  let best: HighestUsageEntry | null = null;
  for (const account of visibleAccounts(accounts, cfg)) {
    const win = pickWindow(account, cfg.display);
    if (!win) continue;
    if (!best || win.usedPercent > best.window.usedPercent) {
      best = {
        account,
        window: win,
        level: usageLevel(win.usedPercent, cfg),
      };
    }
  }
  return best;
}
