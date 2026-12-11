import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  ChevronRight,
  Folder,
  GitBranch,
  Globe,
  LogOut,
  Plus,
  RefreshCw,
} from "lucide-react";
import { AgentIcon, VeloxLogo } from "../../components/icons/AgentIcons.tsx";
import type { ConnectionSnapshot } from "../connection.ts";
import {
  getRelativeTime,
  groupSessions,
  type AttentionRecord,
} from "../helpers.ts";
import { getMobileLocale, toggleMobileLocale, useMobileT } from "../i18n.ts";
import type { MobileSession } from "../protocol.ts";
import { ConnectionBadge, SessionStatusBadge } from "./StatusPill.tsx";

export interface SessionsViewProps {
  conn: ConnectionSnapshot;
  sessions: readonly MobileSession[];
  unreadAttention: ReadonlyMap<string, AttentionRecord>;
  isMock: boolean;
  canEnableNotifications: boolean;
  notificationsEnabled: boolean;
  onEnableNotifications: () => void;
  onSelectSession: (session: MobileSession) => void;
  onOpenNewSession: () => void;
  onRefresh: () => void;
  onUnpair: () => void;
}

const PULL_THRESHOLD = 68;
const PULL_MAX = 110;

const SessionRow = memo(function SessionRow({
  session,
  attention,
  showFolder,
  nowMs,
  onSelect,
}: {
  session: MobileSession;
  attention?: AttentionRecord;
  showFolder: boolean;
  nowMs: number;
  onSelect: (session: MobileSession) => void;
}) {
  const t = useMobileT();
  const kind = session.activeAgent ?? session.agentKind;
  const isBlocked = session.status === "blocked" || attention?.kind === "needsInput";
  const isSleeping = session.status === "sleeping";
  const isExited = session.status === "exited";
  const rel = getRelativeTime(session.lastActiveAt, nowMs);
  const relText = rel.count !== undefined ? t(rel.key, { count: rel.count }) : t(rel.key);

  const summaryText =
    session.summary?.trim() ||
    (isSleeping
      ? t("sessions.sleepingSummary")
      : isExited
        ? t("sessions.exitedSummary")
        : t("sessions.noSummary"));

  return (
    <button
      type="button"
      onClick={() => onSelect(session)}
      className={`velox-tap w-full text-left rounded-2xl border px-4 py-3.5 flex items-start gap-3.5 cursor-pointer ${
        isBlocked
          ? "bg-[var(--velox-elevated)] border-rose-500/40"
          : attention
            ? "bg-[var(--velox-elevated)] border-emerald-500/35"
            : "bg-[var(--velox-surface)] border-[var(--velox-border)]"
      }`}
    >
      <div
        className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 mt-0.5 border ${
          isBlocked
            ? "bg-rose-500/15 border-rose-500/30"
            : isSleeping
              ? "bg-[var(--velox-tint)] border-[var(--velox-border-subtle)]"
              : "bg-[var(--velox-elevated)] border-[var(--velox-border)]"
        }`}
      >
        <AgentIcon
          kind={kind}
          className="w-6 h-6"
          active={!isSleeping && !isExited}
          blocked={isBlocked}
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[16px] font-semibold text-[var(--velox-ink)] truncate">
            {session.title}
          </span>
          <span className="text-[14px] text-[var(--velox-ink-muted)] tabular-nums shrink-0">
            {relText}
          </span>
        </div>

        <p className="mt-1 text-[15px] leading-snug text-[var(--velox-ink-secondary)] truncate">
          {summaryText}
        </p>

        <div className="mt-2.5 flex items-center flex-wrap gap-2">
          <SessionStatusBadge status={session.status} compact />

          {showFolder && (
            <span className="inline-flex items-center gap-1 text-[13px] text-[var(--velox-ink-muted)] bg-[var(--velox-tint)] border border-[var(--velox-border-subtle)] rounded-full px-2.5 py-0.5 max-w-[140px] truncate">
              <Folder className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{session.folder}</span>
            </span>
          )}

          {session.worktreeBranch && (
            <span className="inline-flex items-center gap-1 text-[13px] font-mono text-[var(--velox-ink-soft)] bg-[var(--velox-tint)] border border-[var(--velox-border-subtle)] rounded-full px-2.5 py-0.5 max-w-[165px] truncate">
              <GitBranch className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{session.worktreeBranch}</span>
            </span>
          )}
        </div>
      </div>

      <ChevronRight className="w-5 h-5 text-[var(--velox-ink-faint)] shrink-0 self-center" />
    </button>
  );
});

export const SessionsView = memo(function SessionsView({
  conn,
  sessions,
  unreadAttention,
  isMock,
  canEnableNotifications,
  notificationsEnabled,
  onEnableNotifications,
  onSelectSession,
  onOpenNewSession,
  onRefresh,
  onUnpair,
}: SessionsViewProps) {
  const t = useMobileT();
  const locale = getMobileLocale();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pullStartYRef = useRef<number | null>(null);
  const [pullPx, setPullPx] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [confirmUnpair, setConfirmUnpair] = useState(false);

  // Refresh relative timestamps lazily every 30 s while the list is mounted.
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const grouped = useMemo(
    () => groupSessions(sessions, unreadAttention),
    [sessions, unreadAttention],
  );

  const handleTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0 || e.touches.length !== 1) {
      pullStartYRef.current = null;
      return;
    }
    pullStartYRef.current = e.touches[0].clientY;
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (pullStartYRef.current === null || e.touches.length !== 1) return;
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0) {
      pullStartYRef.current = null;
      setPullPx(0);
      return;
    }
    const delta = e.touches[0].clientY - pullStartYRef.current;
    if (delta > 6) {
      setPullPx(Math.min(PULL_MAX, Math.round(delta * 0.55)));
    } else {
      setPullPx(0);
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    if (pullStartYRef.current === null) return;
    pullStartYRef.current = null;
    if (pullPx >= PULL_THRESHOLD) {
      setRefreshing(true);
      setPullPx(0);
      onRefresh();
      window.setTimeout(() => setRefreshing(false), 700);
    } else {
      setPullPx(0);
    }
  }, [pullPx, onRefresh]);

  const handleUnpairClick = useCallback(() => {
    if (confirmUnpair) {
      setConfirmUnpair(false);
      onUnpair();
    } else {
      setConfirmUnpair(true);
    }
  }, [confirmUnpair, onUnpair]);

  return (
    <div className="h-full w-full flex flex-col bg-[var(--velox-canvas)] text-[var(--velox-ink)]">
      {/* Sticky header with machine status & thumb-sized actions */}
      <header className="velox-safe-top shrink-0 bg-[var(--velox-surface)] border-b border-[var(--velox-border)] px-4 pt-3 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <VeloxLogo className="w-7 h-7 shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-[18px] font-semibold tracking-[-0.01em] text-[var(--velox-ink)] truncate">
                  {conn.machineName || t("app.title")}
                </h1>
                {isMock && (
                  <span className="text-[12px] font-medium px-2 py-0.5 rounded-full bg-[var(--velox-accent)]/18 text-[var(--velox-accent-soft)] border border-[var(--velox-accent)]/30">
                    {t("app.mockBadge")}
                  </span>
                )}
                {grouped.attentionCount > 0 && (
                  <span
                    aria-label={t("sessions.attentionCountAria", { count: grouped.attentionCount })}
                    className="inline-flex items-center justify-center min-w-[24px] h-6 px-1.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-[13px] font-semibold text-[var(--velox-danger-text)] tabular-nums"
                  >
                    {grouped.attentionCount}
                  </span>
                )}
              </div>
              <div className="mt-1">
                <ConnectionBadge state={conn.state} onTapRetry={onRefresh} />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleMobileLocale}
              aria-label={t("conn.language")}
              className="velox-tap min-w-[44px] h-[44px] px-2.5 rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[14px] font-semibold text-[var(--velox-ink-secondary)] flex items-center justify-center gap-1 cursor-pointer"
            >
              <Globe className="w-4 h-4" />
              <span>{locale.toUpperCase()}</span>
            </button>

            {canEnableNotifications && (
              <button
                type="button"
                onClick={onEnableNotifications}
                aria-label={notificationsEnabled ? t("notify.enabled") : t("notify.enable")}
                className={`velox-tap w-[44px] h-[44px] rounded-xl border flex items-center justify-center cursor-pointer ${
                  notificationsEnabled
                    ? "bg-emerald-500/15 border-emerald-500/35 text-[var(--velox-success-text)]"
                    : "bg-[var(--velox-elevated)] border-[var(--velox-border)] text-[var(--velox-ink-secondary)]"
                }`}
              >
                {notificationsEnabled ? (
                  <Bell className="w-5 h-5" />
                ) : (
                  <BellOff className="w-5 h-5" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={onOpenNewSession}
              aria-label={t("sessions.newAria")}
              className="velox-tap h-[44px] px-3.5 rounded-xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] font-semibold text-[15px] flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-5 h-5 stroke-[2.4]" />
              <span>{t("sessions.new")}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Scrollable list with pull-to-refresh */}
      <div
        ref={scrollRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="flex-1 velox-mobile-scroll px-4 pt-3 pb-6 velox-safe-bottom"
      >
        {/* Pull-to-refresh indicator */}
        {(pullPx > 12 || refreshing) && (
          <div
            className="flex items-center justify-center gap-2 text-[14px] text-[var(--velox-ink-secondary)] overflow-hidden transition-all duration-150"
            style={{ height: refreshing ? 40 : Math.min(48, pullPx) }}
          >
            <RefreshCw className="w-4 h-4 text-[var(--velox-accent-soft)]" />
            <span>
              {refreshing
                ? t("sessions.refreshing")
                : pullPx >= PULL_THRESHOLD
                  ? t("sessions.releaseToRefresh")
                  : t("sessions.pullToRefresh")}
            </span>
          </div>
        )}

        {sessions.length === 0 ? (
          <div className="mt-14 mx-auto max-w-sm rounded-2xl bg-[var(--velox-surface)] border border-[var(--velox-border)] p-6 text-center">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] flex items-center justify-center">
              <VeloxLogo className="w-8 h-8" />
            </div>
            <h2 className="mt-4 text-[18px] font-semibold text-[var(--velox-ink)]">
              {t("sessions.emptyTitle")}
            </h2>
            <p className="mt-2 text-[15px] text-[var(--velox-ink-secondary)]">
              {t("sessions.emptyBody")}
            </p>
            <button
              type="button"
              onClick={onOpenNewSession}
              className="velox-tap mt-5 w-full min-h-[48px] rounded-xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] font-semibold text-[16px] flex items-center justify-center gap-2 cursor-pointer"
            >
              <Plus className="w-5 h-5" />
              <span>{t("sessions.emptyCta")}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Attention-first section */}
            {grouped.attention.length > 0 && (
              <section aria-label={t("sessions.attentionHeading", { count: grouped.attention.length })}>
                <div className="flex items-center justify-between mb-2.5 px-1">
                  <h2 className="text-[14px] font-semibold uppercase tracking-[0.04em] text-[var(--velox-danger-text)]">
                    {t("sessions.attentionHeading", { count: grouped.attention.length })}
                  </h2>
                </div>
                <div className="space-y-2.5">
                  {grouped.attention.map((s) => (
                    <SessionRow
                      key={s.id}
                      session={s}
                      attention={unreadAttention.get(s.id)}
                      showFolder
                      nowMs={nowMs}
                      onSelect={onSelectSession}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Project folder groups */}
            {grouped.groups.map((group) => (
              <section key={group.folder} aria-label={group.folder}>
                <div className="flex items-center gap-2 mb-2.5 px-1">
                  <Folder className="w-4 h-4 text-[var(--velox-ink-muted)] shrink-0" />
                  <h2 className="text-[15px] font-semibold text-[var(--velox-ink-secondary)] truncate">
                    {group.folder}
                  </h2>
                  <span className="text-[14px] text-[var(--velox-ink-muted)] tabular-nums">
                    {group.sessions.length}
                  </span>
                </div>
                <div className="space-y-2.5">
                  {group.sessions.map((s) => (
                    <SessionRow
                      key={s.id}
                      session={s}
                      showFolder={false}
                      nowMs={nowMs}
                      onSelect={onSelectSession}
                    />
                  ))}
                </div>
              </section>
            ))}

            {/* Footer unpair control (subtle, out of the way of main session cards) */}
            <div className="pt-4 pb-2 flex items-center justify-center">
              {confirmUnpair ? (
                <div className="w-full rounded-2xl bg-[var(--velox-surface)] border border-rose-500/35 p-3.5 flex items-center justify-between gap-3">
                  <span className="text-[15px] text-[var(--velox-ink)]">
                    {t("conn.unpairConfirm", { machine: conn.machineName || "Velox" })}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmUnpair(false)}
                      className="velox-tap min-h-[44px] px-3.5 rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[15px] text-[var(--velox-ink-secondary)] cursor-pointer"
                    >
                      {t("newSession.closeAria")}
                    </button>
                    <button
                      type="button"
                      onClick={handleUnpairClick}
                      className="velox-tap min-h-[44px] px-3.5 rounded-xl bg-rose-500/20 border border-rose-500/40 text-[15px] font-semibold text-[var(--velox-danger-text)] cursor-pointer"
                    >
                      {t("conn.unpair")}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleUnpairClick}
                  className="velox-tap min-h-[44px] px-4 rounded-xl text-[15px] text-[var(--velox-ink-muted)] flex items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>{t("conn.unpair")}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
