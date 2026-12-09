import { useEffect, useRef, useState } from "react";
import { Moon, Server, X, Zap } from "lucide-react";
import {
  sleepAllMcps,
  sleepMcpBackend,
  useMcpSnapshot,
  useSystemTelemetrySnapshot,
} from "../hooks/useSystemTelemetry";
import { t, useT } from "../i18n";
import type { McpGatewaySnapshot } from "../types/ipc";
import { useBackdropClose } from "../lib/useBackdropClose";
import { SharedStdioSection } from "./mcp/SharedStdioSection";

export interface McpDrawerProps {
  open: boolean;
  onClose: () => void;
  onSleepIdleSessions: () => Promise<void>;
}

function formatIdleCountdown(ms: number | null): string {
  if (ms === null || ms <= 0) return "";
  const totalSec = Math.ceil(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0) {
    return t("mcp.sleepsInMinSec", { m: mins, s: secs });
  }
  return t("mcp.sleepsInSec", { s: secs });
}

function formatModeLabel(mode: McpGatewaySnapshot["mode"]): {
  label: string;
  className: string;
} {
  switch (mode) {
    case "embedded":
      return {
        label: t("mcp.mode.embedded"),
        className: "bg-emerald-500/15 text-[var(--velox-success-text)] border-emerald-500/28",
      };
    case "externalAttached":
      return {
        label: t("mcp.mode.external"),
        className: "bg-sky-500/15 text-[var(--velox-info-text)] border-sky-500/28",
      };
    case "error":
      return {
        label: t("mcp.mode.error"),
        className: "bg-rose-500/15 text-[var(--velox-danger-text)] border-rose-500/28",
      };
    case "disabled":
      return {
        label: t("mcp.mode.disabled"),
        className: "bg-slate-500/15 text-[var(--velox-ink-secondary)] border-slate-500/28",
      };
  }
}

export function McpDrawer({
  open,
  onClose,
  onSleepIdleSessions,
}: McpDrawerProps) {
  useT();
  const mcp = useMcpSnapshot();
  const telemetry = useSystemTelemetrySnapshot();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const backdropClose = useBackdropClose(onClose);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => drawerRef.current?.focus());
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

  if (!open) return null;

  const modeBadge = mcp
    ? formatModeLabel(mcp.mode)
    : {
      label: t("mcp.mode.offline"),
      className: "bg-slate-500/15 text-slate-400 border-slate-500/25",
    };

  const backends = mcp?.backends ?? [];
  const totalRam = Math.round(telemetry?.totalMemoryMb ?? 0);
  const appRam = Math.round(telemetry?.appMemoryMb ?? 0);
  const agentsRam = Math.round(telemetry?.sessionsMemoryMb ?? 0);
  const mcpRam = Math.round(telemetry?.mcpMemoryMb ?? 0);
  const ramDenom = Math.max(1, appRam + agentsRam + mcpRam);
  const appPct = (appRam / ramDenom) * 100;
  const agentsPct = (agentsRam / ramDenom) * 100;
  const mcpPct = (mcpRam / ramDenom) * 100;

  const activeSessions = telemetry?.activeSessions ?? 0;
  const sleepingSessions = telemetry?.sleepingSessions ?? 0;
  const activeMcps = mcp?.activeBackends ?? 0;
  const totalMcps = mcp?.totalBackends ?? 0;

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    try {
      await fn();
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-[var(--velox-backdrop-soft)] backdrop-blur-[4px] animate-velox-fade-in"
        {...backdropClose}
      />

      {/* Slide-over drawer */}
      <aside
        ref={drawerRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t("mcp.title")}
        className="relative z-10 w-[378px] max-w-[92vw] h-full bg-[var(--velox-modal-bg)] border-l border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-modal)] flex flex-col outline-none animate-velox-slide-in"
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-[var(--velox-accent-soft)] shrink-0" />
              <h2 className="text-[14px] font-medium text-[var(--velox-ink)]">
                {t("mcp.title")}
              </h2>
            </div>
            <div className="flex items-center gap-2 mt-1.5">
              <span
                className={`px-1.5 py-0.5 text-[11px] font-medium rounded border ${modeBadge.className}`}
              >
                {modeBadge.label}
              </span>
              <span className="text-[11.5px] font-mono text-[var(--velox-ink-soft)] truncate">
                {mcp?.listenAddr ?? "127.0.0.1:43111"}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t("mcp.close")}
            className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary metrics */}
        <div className="grid grid-cols-3 border-b border-[var(--velox-border-subtle)] divide-x divide-[var(--velox-border-subtle)] bg-[var(--velox-canvas)]/55">
          <div className="px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--velox-ink-soft)]">{t("mcp.totalRam")}</div>
            <div className="text-[14px] font-mono font-semibold tabular-nums text-[var(--velox-ink)] mt-0.5">
              {totalRam} MB
            </div>
          </div>
          <div className="px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--velox-ink-soft)]">{t("mcp.sessions")}</div>
            <div className="text-[13px] font-mono tabular-nums text-[var(--velox-ink)] mt-0.5">
              {activeSessions}
              <span className="text-[var(--velox-ink-muted)]"> / {sleepingSessions}z</span>
            </div>
          </div>
          <div className="px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--velox-ink-soft)]">{t("mcp.active")}</div>
            <div className="text-[13px] font-mono tabular-nums text-[var(--velox-ink)] mt-0.5">
              {activeMcps}
              <span className="text-[var(--velox-ink-muted)]"> / {totalMcps}</span>
            </div>
          </div>
        </div>

        {/* Visual RAM distribution bar */}
        <div className="px-4 py-2.5 border-b border-[var(--velox-border-subtle)] bg-[var(--velox-canvas)]/35">
          <div className="h-1.5 w-full rounded-full bg-[var(--velox-tint)] overflow-hidden flex gap-px">
            <div
              className="h-full bg-slate-400/75 transition-all duration-300"
              style={{ width: `${appPct}%` }}
              title={t("mcp.ram.appTooltip", { mb: appRam })}
            />
            <div
              className="h-full bg-[var(--velox-accent)] transition-all duration-300"
              style={{ width: `${agentsPct}%` }}
              title={t("mcp.ram.agentsTooltip", { mb: agentsRam })}
            />
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${mcpPct}%` }}
              title={t("mcp.ram.backendsTooltip", { mb: mcpRam })}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10.5px] font-mono tabular-nums text-[var(--velox-ink-muted)]">
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400/75" />
              {t("mcp.ram.appShort", { mb: appRam })}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--velox-accent)]" />
              {t("mcp.ram.agentsShort", { mb: agentsRam })}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              {t("mcp.ram.mcpShort", { mb: mcpRam })}
            </span>
          </div>
        </div>

        {/* Quick power actions */}
        <div className="px-4 py-3 border-b border-[var(--velox-border-subtle)] flex gap-2">
          <button
            type="button"
            disabled={busyKey !== null || activeMcps === 0}
            onClick={() => void runAction("all-mcps", sleepAllMcps)}
            className="flex-1 h-8 px-2.5 rounded-lg text-[12px] font-medium flex items-center justify-center gap-1.5 bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--velox-ink)] border border-[var(--velox-border)] transition-all cursor-pointer"
          >
            <Moon className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
            <span>{t("mcp.sleepAll")}</span>
          </button>
          <button
            type="button"
            disabled={busyKey !== null || activeSessions <= 1}
            onClick={() => void runAction("idle-sessions", onSleepIdleSessions)}
            className="flex-1 h-8 px-2.5 rounded-lg text-[12px] font-medium flex items-center justify-center gap-1.5 bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--velox-ink)] border border-[var(--velox-border)] transition-all cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5 text-[var(--velox-success-text)]" />
            <span>{t("mcp.sleepIdleTabs")}</span>
          </button>
        </div>

        {/* Error banner if any */}
        {mcp?.error && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[12px] text-[var(--velox-danger-text)]">
            {mcp.error}
          </div>
        )}

        {/* Backends list */}
        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1.5">
          {backends.length === 0 ? (
            <div className="py-12 px-4 text-center">
              <p className="text-[13px] text-[var(--velox-ink-secondary)]">
                {t("mcp.empty.title")}
              </p>
              <p className="text-[12px] text-[var(--velox-ink-muted)] mt-1">
                {t("mcp.empty.hint")}
              </p>
            </div>
          ) : (
            backends.map((backend) => {
              const countdown = formatIdleCountdown(backend.remainingIdleMs);
              const isBusy = busyKey === backend.name;

              return (
                <div
                  key={backend.name}
                  className="px-3 py-2.5 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)] hover:border-[var(--velox-border-strong)] transition-colors flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${backend.running
                            ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.65)]"
                            : "bg-[var(--velox-ink-faint)]"
                          }`}
                      />
                      <span className="text-[12.5px] font-medium text-[var(--velox-ink)] truncate">
                        {backend.name}
                      </span>
                    </div>
                    <div className="text-[11.5px] font-mono tabular-nums text-[var(--velox-ink-soft)] mt-1 pl-3.5">
                      {backend.running ? (
                        <>
                          <span className="text-[var(--velox-success-text)]">
                            {t("mcp.backend.active", { mb: Math.round(backend.memoryMb) })}
                          </span>
                          {countdown && (
                            <span className="text-[var(--velox-ink-muted)]"> · {countdown}</span>
                          )}
                        </>
                      ) : (
                        <span>
                          {backend.cachedMethods > 0
                            ? t("mcp.backend.sleepingCached", { count: backend.cachedMethods })
                            : t("mcp.backend.sleeping")}
                        </span>
                      )}
                    </div>
                  </div>

                  {backend.running && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void runAction(backend.name, () =>
                          sleepMcpBackend(backend.name),
                        )
                      }
                      className="shrink-0 h-7 px-2.5 rounded-md text-[11.5px] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-95 border border-[var(--velox-border)] transition-all cursor-pointer disabled:opacity-50"
                    >
                      {isBusy ? "…" : t("mcp.backend.sleep")}
                    </button>
                  )}
                </div>
              );
            })
          )}
          <SharedStdioSection />
        </div>
      </aside>
    </div>
  );
}
