import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Gauge, SlidersHorizontal } from "lucide-react";
import {
  accountName,
  formatPercent,
  formatReset,
  LEVEL_COLORS,
  pickHighestUsageAccount,
  pickWindow,
  usageLevel,
  visibleAccounts,
} from "../lib/usage";
import { usageOfOpenAccounts } from "../lib/agentsInUse";
import type { UsageAccount, UsageConfig, UsageSnapshot } from "../types/ipc";
import { AgentIcon } from "./icons/AgentIcons";
import { ProfileMark } from "./sidebar/RowMarks";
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

const LEVEL_BAR_COLORS = {
  ok: "var(--velox-success)",
  warn: "var(--velox-warning)",
  critical: "var(--velox-danger)",
} as const;

/** The title bar has other controls: up to `xl` it shows one account, up to `2xl` this many. */
const MEDIUM_WIDTH_METERS = 4;

/** The accounts with an awake session and their usage in the title bar, the fullest ones first to stay when it is narrow;
 *  hover shows the details, click opens UsageModal. */
export const UsageMeters = memo(function UsageMeters({
  snapshot,
  config,
  openAccounts,
  onOpen,
}: {
  snapshot: UsageSnapshot | null;
  config: UsageConfig;
  openAccounts: readonly string[];
  onOpen: () => void;
}) {
  useT();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [anchorRight, setAnchorRight] = useState(12);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const hoverTimerRef = useRef<number | undefined>(undefined);
  const closeTimerRef = useRef<number | undefined>(undefined);

  const relevant = snapshot ? usageOfOpenAccounts(snapshot.accounts, openAccounts) : [];
  const accounts = visibleAccounts(relevant, config);
  const highest = pickHighestUsageAccount(relevant, config);

  const mediumWidthIds = new Set(
    accounts
      .map((account) => ({
        id: account.id,
        // The one that is always there takes one of the places.
        used:
          account.id === highest?.account.id
            ? Infinity
            : (pickWindow(account, config.display)?.usedPercent ?? -1),
      }))
      .sort((a, b) => b.used - a.used)
      .slice(0, MEDIUM_WIDTH_METERS)
      .map((entry) => entry.id),
  );
  const hiddenAtMediumWidth = accounts.length - mediumWidthIds.size;

  const clearTimers = useCallback(() => {
    window.clearTimeout(hoverTimerRef.current);
    window.clearTimeout(closeTimerRef.current);
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const scheduleOpen = useCallback(() => {
    clearTimers();
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (rect) {
        setAnchorRight(Math.max(12, window.innerWidth - rect.right));
      }
      setPopoverOpen(true);
    }, 120);
  }, [clearTimers]);

  const scheduleClose = useCallback(() => {
    clearTimers();
    closeTimerRef.current = window.setTimeout(() => {
      setPopoverOpen(false);
    }, 160);
  }, [clearTimers]);

  const handleClick = useCallback(() => {
    clearTimers();
    setPopoverOpen(false);
    onOpen();
  }, [clearTimers, onOpen]);

  if (!highest || accounts.length === 0) {
    return (
      <button
        type="button"
        onClick={onOpen}
        title={t("usage.meters.tooltip")}
        aria-label={t("usage.meters.aria")}
        className="velox-round h-7 w-7 flex items-center justify-center rounded-full cursor-pointer"
      >
        <Gauge className="w-3.5 h-3.5" />
      </button>
    );
  }

  return (
    <div
      className="relative flex shrink-0 items-center"
      onMouseEnter={scheduleOpen}
      onMouseLeave={scheduleClose}
    >
      <button
        ref={btnRef}
        type="button"
        onClick={handleClick}
        aria-label={accounts
          .map((account) =>
            t("usage.meter.aria", {
              label: account.label,
              index: account.profile ?? account.index,
              percent: formatPercent(pickWindow(account, config.display)?.usedPercent ?? 0),
            }),
          )
          .join(", ")}
        aria-expanded={popoverOpen}
        data-soft=""
        className="velox-round h-7 px-2.5 flex items-center gap-3 rounded-full text-[length:var(--velox-text-xs)] font-mono tabular-nums cursor-pointer hover:bg-[var(--velox-tint-strong)]"
      >
        {accounts.map((account) => {
          const win = pickWindow(account, config.display);
          if (!win) return null;
          const level = usageLevel(win.usedPercent, config);
          const color = level === "ok" ? "var(--velox-ink-secondary)" : LEVEL_COLORS[level];
          return (
            <span
              key={account.id}
              className={`items-center gap-1 ${
                account.id === highest.account.id
                  ? "flex"
                  : mediumWidthIds.has(account.id)
                    ? "hidden xl:flex"
                    : "hidden 2xl:flex"
              } ${account.status === "stale" ? "opacity-65" : ""}`}
            >
              <AgentIcon kind={account.icon} className="w-3.5 h-3.5" />
              {account.groupSize > 1 &&
                (account.profile ? (
                  <ProfileMark profile={account.profile} />
                ) : (
                  <span className="text-[10px] text-[var(--velox-ink-muted)]">{account.index}</span>
                ))}
              {config.showPercent ? (
                <span style={{ color }} className="font-medium">
                  {formatPercent(win.usedPercent)}
                </span>
              ) : (
                <MeterRing percent={win.usedPercent} color={LEVEL_COLORS[level]} />
              )}
            </span>
          );
        })}
        {hiddenAtMediumWidth > 0 && (
          <span className="hidden xl:inline 2xl:hidden text-[var(--velox-ink-muted)]">
            +{hiddenAtMediumWidth}
          </span>
        )}
      </button>

      {popoverOpen && (
        <div
          role="tooltip"
          onMouseEnter={clearTimers}
          onMouseLeave={scheduleClose}
          style={{ right: anchorRight }}
          className="fixed top-12 z-[var(--velox-z-popover)] w-[308px] max-w-[calc(100vw-24px)] rounded-[var(--velox-radius-lg)] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] p-3 space-y-2.5 animate-velox-pop-in"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink)] whitespace-nowrap">
              {t("usage.compact.title", { count: accounts.length })}
            </span>
            <button
              type="button"
              onClick={handleClick}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] text-[var(--velox-accent-soft)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <SlidersHorizontal className="w-3 h-3 shrink-0" />
              <span>{t("usage.compact.customize")}</span>
            </button>
          </div>

          <div className="space-y-2">
            {accounts.map((account) => {
              const win = pickWindow(account, config.display);
              if (!win) return null;
              const lvl = usageLevel(win.usedPercent, config);
              const pctColor = LEVEL_COLORS[lvl];
              const barColor = LEVEL_BAR_COLORS[lvl];
              const reset = formatReset(win.resetsAt);
              return (
                <div
                  key={account.id}
                  className="px-2.5 py-2 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/75 border border-[var(--velox-border-subtle)] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <NumberedAgentIcon account={account} className="w-3.5 h-3.5" />
                      <span className="text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink)] truncate">
                        {accountName(account, config)}
                      </span>
                    </div>
                    <span
                      style={{ color: pctColor }}
                      className="text-[length:var(--velox-text-xs)] font-mono font-medium tabular-nums shrink-0"
                    >
                      {formatPercent(win.usedPercent)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)] shrink-0">
                      {win.label}
                    </span>
                    <div className="flex-1 h-1.5 rounded-full bg-[var(--velox-tint-strong)] overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(0, win.usedPercent))}%`,
                          backgroundColor: barColor,
                        }}
                      />
                    </div>
                    {reset && (
                      <span className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-faint)] truncate max-w-[96px]">
                        {reset}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
