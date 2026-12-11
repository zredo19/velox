import { memo } from "react";
import { Gauge } from "lucide-react";
import {
  accountTooltip,
  formatPercent,
  LEVEL_COLORS,
  pickWindow,
  usageLevel,
  visibleAccounts,
} from "../lib/usage";
import type { UsageAccount, UsageConfig, UsageSnapshot } from "../types/ipc";
import { AgentIcon } from "./icons/AgentIcons";
import { t, useT } from "../i18n";

/** Agent icon with its account number (1, 2, ...) when several accounts share the icon. */
export const NumberedAgentIcon = memo(function NumberedAgentIcon({
  account,
  className = "w-3.5 h-3.5",
  dimmed = false,
}: {
  account: UsageAccount;
  className?: string;
  dimmed?: boolean;
}) {
  useT(); // re-render on language change: the label below comes from t()
  return (
    <span className="relative inline-flex shrink-0">
      <AgentIcon kind={account.icon} className={className} active={!dimmed} />
      {account.groupSize > 1 && (
        <span
          aria-label={t("usage.meter.accountBadge", { n: account.index })}
          className="absolute -bottom-1 -right-1.5 min-w-[11px] h-[11px] px-[2px] rounded-full bg-[var(--velox-ink)] text-[var(--velox-surface)] text-[8.5px] font-bold leading-[11px] text-center tabular-nums ring-1 ring-[var(--velox-surface)]"
        >
          {account.index}
        </span>
      )}
    </span>
  );
});

function MeterRing({ percent, color }: { percent: number; color: string }) {
  const r = 5;
  const c = 2 * Math.PI * r;
  const filled = Math.min(100, Math.max(0, percent)) / 100;
  return (
    <svg viewBox="0 0 14 14" className="w-3 h-3 -rotate-90 shrink-0" aria-hidden="true">
      <circle cx="7" cy="7" r={r} fill="none" stroke="var(--velox-border-strong)" strokeWidth="2" />
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={`${filled * c} ${c}`}
      />
    </svg>
  );
}

const UsageMeter = memo(function UsageMeter({
  account,
  cfg,
  onClick,
}: {
  account: UsageAccount;
  cfg: UsageConfig;
  onClick: () => void;
}) {
  useT(); // the tooltip and label are built with t()
  const win = pickWindow(account, cfg.display);
  if (!win) return null;
  const color = LEVEL_COLORS[usageLevel(win.usedPercent, cfg)];
  const stale = account.status === "stale";

  return (
    <button
      type="button"
      onClick={onClick}
      title={accountTooltip(account, cfg)}
      aria-label={t("usage.meter.aria", {
        label: account.label,
        index: account.index,
        percent: formatPercent(win.usedPercent),
      })}
      className={`h-6 pl-1.5 pr-2 shrink-0 flex items-center gap-1.5 rounded-md hover:bg-[var(--velox-hover)] text-[11.5px] font-mono tabular-nums transition-colors cursor-pointer ${
        stale ? "opacity-60" : ""
      }`}
    >
      <NumberedAgentIcon account={account} />
      {cfg.showPercent ? (
        <span style={{ color }} className="ml-0.5">
          {formatPercent(win.usedPercent)}
        </span>
      ) : (
        <MeterRing percent={win.usedPercent} color={color} />
      )}
    </button>
  );
});

export const UsageMeters = memo(function UsageMeters({
  snapshot,
  config,
  onOpen,
}: {
  snapshot: UsageSnapshot | null;
  config: UsageConfig;
  onOpen: () => void;
}) {
  useT();
  const accounts = snapshot ? visibleAccounts(snapshot.accounts, config) : [];

  if (accounts.length === 0) {
    return (
      <button
        type="button"
        onClick={onOpen}
        title={t("usage.meters.tooltip")}
        aria-label={t("usage.meters.aria")}
        className="h-6 w-6 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
      >
        <Gauge className="w-3.5 h-3.5" />
      </button>
    );
  }

  return (
    <div
      style={{ boxShadow: "var(--velox-pill-shadow)" }}
      className="h-6 shrink-0 flex items-center rounded-md bg-[var(--velox-pill-bg)] border border-[var(--velox-pill-border)] overflow-hidden"
    >
      {accounts.map((account) => (
        <UsageMeter key={account.id} account={account} cfg={config} onClick={onOpen} />
      ))}
    </div>
  );
});
