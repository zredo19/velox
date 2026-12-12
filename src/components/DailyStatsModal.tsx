import { memo, useEffect, useMemo, useState } from "react";
import {
  Activity,
  BarChart3,
  Clock,
  Headphones,
  Hourglass,
  Layers,
  Terminal,
  Timer,
  X,
} from "lucide-react";
import { useFlow } from "../hooks/useFlow";
import { getLocale, useT, type Locale, type MessageKey } from "../i18n";
import { agentCounts, useAmbient } from "../lib/ambient";
import {
  getDayStats,
  getRecentDays,
  localDayKey,
  MAX_RECOVERY_GAP_MS,
  parseLocalDayKey,
  projectDailyStats,
  type DayStats,
  type RecentDayEntry,
} from "../lib/dailyStats";
import {
  closeDailyStats,
  startDailyStatsRecorder,
  syncFlowSignals,
  toggleDailyStats,
  useDailyStatsOpen,
  useDailyStatsState,
} from "../lib/dailyStatsRecorder";
import { useBackdropClose } from "../lib/useBackdropClose";

type ChartMetric = "agentWorkingMs" | "flowFocusMs" | "musicMs";

const CHART_METRICS: { id: ChartMetric; labelKey: MessageKey }[] = [
  { id: "agentWorkingMs", labelKey: "dailyStats.chart.metric.agents" },
  { id: "flowFocusMs", labelKey: "dailyStats.chart.metric.flow" },
  { id: "musicMs", labelKey: "dailyStats.chart.metric.music" },
];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 min";
  if (ms < MINUTE_MS) return "< 1 min";
  const totalMinutes = Math.floor(ms / MINUTE_MS);
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

function formatAxisTick(ms: number): string {
  if (ms <= 0) return "0";
  if (ms < HOUR_MS) return `${Math.round(ms / MINUTE_MS)}m`;
  const hours = ms / HOUR_MS;
  return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}

/** Picks a clean human-readable ceiling for the Y axis. */
function niceChartCeiling(maxMs: number): number {
  const steps = [
    10 * MINUTE_MS,
    30 * MINUTE_MS,
    HOUR_MS,
    2 * HOUR_MS,
    4 * HOUR_MS,
    6 * HOUR_MS,
    8 * HOUR_MS,
    12 * HOUR_MS,
    16 * HOUR_MS,
    24 * HOUR_MS,
  ];
  for (const step of steps) {
    if (maxMs <= step) return step;
  }
  return Math.ceil(maxMs / (4 * HOUR_MS)) * 4 * HOUR_MS;
}

function formatDayShort(dayKey: string, locale: Locale): string {
  const date = parseLocalDayKey(dayKey);
  if (!date) return dayKey.slice(5);
  return new Intl.DateTimeFormat(locale, { weekday: "short" })
    .format(date)
    .replace(/\.$/, "");
}

function formatDayFull(dayKey: string, locale: Locale): string {
  const date = parseLocalDayKey(dayKey);
  if (!date) return dayKey;
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(date);
}

function StatCard({
  icon,
  label,
  value,
  sublabel,
  accent = false,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sublabel?: string;
  accent?: boolean;
}) {
  return (
    <div className="px-3.5 py-3 rounded-lg bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)] flex flex-col justify-between gap-1.5 min-w-0">
      <div className="flex items-center gap-1.5 text-[11px] text-[var(--velox-ink-muted)] truncate">
        <span className={accent ? "text-[var(--velox-accent-soft)] shrink-0" : "text-[var(--velox-ink-soft)] shrink-0"}>
          {icon}
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div className="text-[19px] font-semibold font-mono tabular-nums tracking-tight text-[var(--velox-ink)] leading-tight">
        {value}
      </div>
      {sublabel && (
        <div className="text-[10.5px] text-[var(--velox-ink-faint)] truncate">{sublabel}</div>
      )}
    </div>
  );
}

function SevenDayChart({
  days,
  metric,
  locale,
}: {
  days: RecentDayEntry[];
  metric: ChartMetric;
  locale: Locale;
}) {
  const t = useT();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const values = useMemo(() => days.map((d) => d.stats[metric]), [days, metric]);
  const maxVal = Math.max(0, ...values);
  const ceiling = niceChartCeiling(maxVal);
  const hasAnyData = values.some((v) => v > 0);

  // Logical SVG coordinate system
  const width = 540;
  const height = 168;
  const padLeft = 38;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / days.length;
  const barW = Math.min(34, slotW * 0.52);

  const ticks = [0, 0.5, 1];
  const hovered = hoveredIdx !== null ? days[hoveredIdx] : null;
  const tooltipLeftPct =
    hoveredIdx !== null
      ? Math.min(78, Math.max(22, ((padLeft + slotW * (hoveredIdx + 0.5)) / width) * 100))
      : 50;

  return (
    <div className="relative rounded-lg bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)] px-3 pt-3 pb-2">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto block select-none overflow-visible"
        role="img"
        aria-label={t("dailyStats.chart.aria")}
      >
        {/* Horizontal gridlines + Y-axis labels */}
        {ticks.map((ratio) => {
          const y = padTop + plotH * (1 - ratio);
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="var(--velox-border-subtle)"
                strokeDasharray={ratio === 0 ? undefined : "3 3"}
                strokeWidth={1}
              />
              <text
                x={padLeft - 8}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                fontFamily="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
                fill="var(--velox-ink-faint)"
              >
                {formatAxisTick(ceiling * ratio)}
              </text>
            </g>
          );
        })}

        {/* Day columns + bars */}
        {days.map((entry, idx) => {
          const val = entry.stats[metric];
          const slotX = padLeft + idx * slotW;
          const barX = slotX + (slotW - barW) / 2;
          const barH = val > 0 ? Math.max(4, (val / ceiling) * plotH) : 3;
          const barY = padTop + plotH - barH;
          const isHovered = hoveredIdx === idx;
          const dayLabel = entry.isToday
            ? t("dailyStats.todayShort")
            : formatDayShort(entry.dayKey, locale);

          return (
            <g
              key={entry.dayKey}
              tabIndex={0}
              role="group"
              aria-label={`${formatDayFull(entry.dayKey, locale)}: ${formatDuration(val)}`}
              className="outline-none cursor-pointer"
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx((prev) => (prev === idx ? null : prev))}
              onFocus={() => setHoveredIdx(idx)}
              onBlur={() => setHoveredIdx((prev) => (prev === idx ? null : prev))}
            >
              {/* Full-column hover highlight */}
              <rect
                x={slotX + 3}
                y={padTop - 4}
                width={slotW - 6}
                height={plotH + 8}
                rx={6}
                fill={isHovered ? "var(--velox-tint)" : "transparent"}
              />

              {/* Bar */}
              <rect
                x={barX}
                y={barY}
                width={barW}
                height={barH}
                rx={val > 0 ? 4 : 1.5}
                fill={val > 0 ? "var(--velox-accent)" : "var(--velox-border)"}
                opacity={
                  val === 0
                    ? isHovered
                      ? 0.9
                      : 0.55
                    : isHovered || entry.isToday
                      ? 1
                      : 0.72
                }
              />

              {/* Today accent dot under active bar */}
              {entry.isToday && (
                <circle
                  cx={slotX + slotW / 2}
                  cy={height - 4}
                  r={2}
                  fill="var(--velox-accent-soft)"
                />
              )}

              {/* X-axis label */}
              <text
                x={slotX + slotW / 2}
                y={padTop + plotH + 17}
                textAnchor="middle"
                fontSize="10.5"
                fontWeight={entry.isToday || isHovered ? 600 : 400}
                fill={
                  entry.isToday || isHovered
                    ? "var(--velox-ink)"
                    : "var(--velox-ink-muted)"
                }
              >
                {dayLabel}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Floating hover tooltip */}
      {hovered && (
        <div
          className="pointer-events-none absolute -top-2 z-10 w-[200px] -translate-x-1/2 -translate-y-full rounded-lg bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] px-3 py-2 text-[11px] space-y-1"
          style={{ left: `${tooltipLeftPct}%` }}
        >
          <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--velox-border-subtle)]">
            <span className="font-medium text-[var(--velox-ink)] capitalize">
              {formatDayFull(hovered.dayKey, locale)}
            </span>
            {hovered.isToday && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--velox-accent)]/18 text-[var(--velox-accent-soft)] font-medium">
                {t("dailyStats.todayShort")}
              </span>
            )}
          </div>
          <TooltipRow
            label={t("dailyStats.card.agentHours")}
            value={formatDuration(hovered.stats.agentWorkingMs)}
            highlight={metric === "agentWorkingMs"}
          />
          <TooltipRow
            label={t("dailyStats.card.sessions")}
            value={String(hovered.stats.sessionsOpened)}
          />
          <TooltipRow
            label={t("dailyStats.card.peak")}
            value={String(hovered.stats.peakConcurrent)}
          />
          <TooltipRow
            label={t("dailyStats.card.flow")}
            value={formatDuration(hovered.stats.flowFocusMs)}
            highlight={metric === "flowFocusMs"}
          />
          <TooltipRow
            label={t("dailyStats.card.music")}
            value={formatDuration(hovered.stats.musicMs)}
            highlight={metric === "musicMs"}
          />
          {hovered.stats.blockedCount > 0 && (
            <TooltipRow
              label={t("dailyStats.card.blocked")}
              value={String(hovered.stats.blockedCount)}
            />
          )}
        </div>
      )}

      {!hasAnyData && (
        <p className="mt-1 text-center text-[11px] text-[var(--velox-ink-faint)]">
          {t("dailyStats.emptyHint")}
        </p>
      )}
    </div>
  );
}

function TooltipRow({
  label,
  value,
  highlight = false,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[var(--velox-ink-muted)] truncate">{label}</span>
      <span
        className={`font-mono tabular-nums shrink-0 ${
          highlight ? "text-[var(--velox-accent-soft)] font-semibold" : "text-[var(--velox-ink)]"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

export interface DailyStatsModalProps {
  open: boolean;
  onClose: () => void;
}

export function DailyStatsModal({ open, onClose }: DailyStatsModalProps) {
  const t = useT();
  const locale = getLocale();
  const backdropClose = useBackdropClose(onClose);
  const statsState = useDailyStatsState();
  const ambient = useAmbient();
  const [metric, setMetric] = useState<ChartMetric>("agentWorkingMs");
  const [now, setNow] = useState(() => Date.now());

  // Refresh live counters only while the modal is open and visible.
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") setNow(Date.now());
    };
    const timer = window.setInterval(refreshIfVisible, 15_000);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  const projected = useMemo(
    () => projectDailyStats(statsState, now, MAX_RECOVERY_GAP_MS),
    [statsState, now],
  );
  const todayKey = localDayKey(now);
  const today: DayStats = getDayStats(projected, todayKey);
  const recentDays = useMemo(() => getRecentDays(projected, now, 7), [projected, now]);
  const liveCounts = useMemo(() => agentCounts(ambient.agents), [ambient.agents]);
  const weekTotalMs = useMemo(
    () => recentDays.reduce((acc, d) => acc + d.stats[metric], 0),
    [recentDays, metric],
  );

  if (!open) return null;

  const flowMinutesTotal = Math.floor(today.flowFocusMs / MINUTE_MS);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--velox-backdrop)] backdrop-blur-[5px] p-4 animate-velox-fade-in"
      {...backdropClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="velox-daily-stats-title"
    >
      <div className="w-full max-w-[620px] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] rounded-xl shadow-[var(--velox-shadow-modal)] overflow-hidden animate-velox-pop-in flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <BarChart3 className="w-4 h-4 text-[var(--velox-accent-soft)] shrink-0" />
            <h2
              id="velox-daily-stats-title"
              className="text-[14.5px] font-medium text-[var(--velox-ink)] truncate"
            >
              {t("dailyStats.title")}
            </h2>
            <span className="text-[11px] text-[var(--velox-ink-faint)] capitalize truncate">
              {formatDayFull(todayKey, locale)}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--velox-tint)] border border-[var(--velox-border-subtle)] font-mono text-[10px] text-[var(--velox-ink-muted)]">
              Ctrl+Shift+Y
            </kbd>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("common.close")}
              className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 overflow-y-auto">
          {/* Today cards */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                {t("dailyStats.section.today")}
              </h3>
              {liveCounts.working > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--velox-success-text)]">
                  <Activity className="w-3 h-3" />
                  {t("dailyStats.liveWorking", { count: liveCounts.working })}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <StatCard
                icon={<Clock className="w-3.5 h-3.5" />}
                label={t("dailyStats.card.agentHours")}
                value={formatDuration(today.agentWorkingMs)}
                sublabel={t("dailyStats.card.agentHoursSub")}
                accent
              />
              <StatCard
                icon={<Terminal className="w-3.5 h-3.5" />}
                label={t("dailyStats.card.sessions")}
                value={String(today.sessionsOpened)}
                sublabel={t("dailyStats.card.sessionsSub")}
              />
              <StatCard
                icon={<Timer className="w-3.5 h-3.5" />}
                label={t("dailyStats.card.flow")}
                value={formatDuration(today.flowFocusMs)}
                sublabel={
                  flowMinutesTotal >= 60
                    ? t("dailyStats.card.flowMinutesTotal", { count: flowMinutesTotal })
                    : t("dailyStats.card.flowSub")
                }
              />
              <StatCard
                icon={<Layers className="w-3.5 h-3.5" />}
                label={t("dailyStats.card.peak")}
                value={String(today.peakConcurrent)}
                sublabel={t("dailyStats.card.peakSub")}
              />
              <StatCard
                icon={<Headphones className="w-3.5 h-3.5" />}
                label={t("dailyStats.card.music")}
                value={formatDuration(today.musicMs)}
                sublabel={t("dailyStats.card.musicSub")}
              />
              <StatCard
                icon={<Hourglass className="w-3.5 h-3.5" />}
                label={t("dailyStats.card.blocked")}
                value={String(today.blockedCount)}
                sublabel={t("dailyStats.card.blockedSub")}
              />
            </div>
          </section>

          {/* 7-day SVG bar chart */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-[11px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                  {t("dailyStats.section.last7Days")}
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-[var(--velox-ink-faint)]">
                  {t("dailyStats.chart.total", { total: formatDuration(weekTotalMs) })}
                </span>
              </div>
              <div
                className="inline-flex items-center rounded-md bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)] p-0.5"
                role="tablist"
                aria-label={t("dailyStats.chart.metricAria")}
              >
                {CHART_METRICS.map((item) => {
                  const active = metric === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setMetric(item.id)}
                      className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer ${
                        active
                          ? "bg-[var(--velox-accent)]/18 text-[var(--velox-accent-soft)] font-medium"
                          : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
                      }`}
                    >
                      {t(item.labelKey)}
                    </button>
                  );
                })}
              </div>
            </div>

            <SevenDayChart days={recentDays} metric={metric} locale={locale} />
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[var(--velox-border-subtle)] flex items-center justify-between gap-3">
          <span className="text-[11px] text-[var(--velox-ink-faint)]">
            {t("dailyStats.footerNote")}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3.5 rounded-lg text-[12px] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] cursor-pointer"
          >
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Isolated Flow signal reader so `useFlow`'s 1s countdown re-renders never
 * cascade into `App` or `DailyStatsHost`.
 */
const FlowStatsBridge = memo(function FlowStatsBridge() {
  const flow = useFlow();
  const focusActive = flow.focusEndsAt !== null;
  const flowPlaying = flow.playing;

  useEffect(() => {
    syncFlowSignals(focusActive, flowPlaying);
  }, [focusActive, flowPlaying]);

  return null;
});

/**
 * Self-contained host mounted once in `App.tsx`:
 * - Boots the daily stats recorder
 * - Bridges Flow focus & music state
 * - Listens for Ctrl+Shift+Y (capturing before xterm so the key never reaches the PTY)
 * - Renders `DailyStatsModal` when open
 */
export const DailyStatsHost = memo(function DailyStatsHost() {
  const open = useDailyStatsOpen();

  useEffect(() => {
    startDailyStatsRecorder();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const inTerminal =
        e.target instanceof HTMLElement &&
        e.target.classList.contains("xterm-helper-textarea");
      const inInput =
        !inTerminal &&
        (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement);
      if (inInput) return;

      if (
        e.ctrlKey &&
        e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.repeat &&
        e.key.toLowerCase() === "y"
      ) {
        e.preventDefault();
        e.stopPropagation();
        toggleDailyStats();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <>
      <FlowStatsBridge />
      {open && <DailyStatsModal open={open} onClose={closeDailyStats} />}
    </>
  );
});
