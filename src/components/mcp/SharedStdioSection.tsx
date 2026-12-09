import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, RefreshCw, Share2, Undo2 } from "lucide-react";
import { useT } from "../../i18n";
import { veloxApi } from "../../lib/tauri";
import {
  configLabel,
  errorText,
  estimatedSavingsMb,
  formatMemory,
  fullCommand,
  serverKey,
  shortCommand,
  sortServers,
} from "../../lib/sharedMcp";
import type { DetectedMcpServer } from "../../types/ipc";

type Action = "share" | "restore";

const buttonClass =
  "shrink-0 h-7 px-2.5 rounded-md text-[11.5px] font-medium inline-flex items-center gap-1.5 text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-95 border border-[var(--velox-border)] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";

/**
 * "Detected stdio MCP servers" in the MCP drawer: stdio servers declared in the Claude Code
 * configs, how many copies run and how much RAM they take, and Share/Restore. Each action asks
 * for a second, explicit confirmation because it rewrites the agent's config file.
 */
export function SharedStdioSection() {
  const t = useT();
  const [servers, setServers] = useState<DetectedMcpServer[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ key: string; action: Action } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setServers(sortServers(await veloxApi.listStdioMcpServers()));
    } catch (err) {
      setError(t("mcpShare.err.load", { error: errorText(err) }));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (server: DetectedMcpServer, action: Action) => {
    setBusyKey(serverKey(server));
    setError(null);
    setNotice(null);
    try {
      const next =
        action === "share"
          ? await veloxApi.shareStdioMcpServer(server.configPath, server.name)
          : await veloxApi.restoreStdioMcpServer(server.configPath, server.name);
      setServers(sortServers(next));
      setNotice(
        t(action === "share" ? "mcpShare.done.shared" : "mcpShare.done.restored", {
          name: server.name,
        }),
      );
    } catch (err) {
      setError(t("mcpShare.err.action", { name: server.name, error: errorText(err) }));
    } finally {
      setBusyKey(null);
      setConfirm(null);
    }
  };

  const savings = servers ? estimatedSavingsMb(servers) : 0;
  // The profile badge only matters when there is more than one Claude config.
  const showProfiles = servers?.some((s) => s.profile !== null) ?? false;

  return (
    <section
      aria-labelledby="velox-mcp-share-title"
      className="mt-4 pt-3 border-t border-[var(--velox-border-subtle)]"
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <h3
          id="velox-mcp-share-title"
          className="text-[12px] font-medium text-[var(--velox-ink)]"
        >
          {t("mcpShare.title")}
        </h3>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading || busyKey !== null}
          aria-label={t("mcpShare.refresh")}
          title={t("mcpShare.refresh")}
          className="h-6 w-6 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>
      <p className="px-1 mt-1 text-[11.5px] leading-snug text-[var(--velox-ink-muted)]">
        {t("mcpShare.hint")}
      </p>

      {savings > 0 && (
        <div className="mx-1 mt-2 inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/12 text-[var(--velox-success-text)] border border-emerald-500/25">
          {t("mcpShare.savings", { memory: formatMemory(savings) })}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="mt-2 px-3 py-2 rounded-lg bg-sky-500/10 border border-sky-500/25 text-[11.5px] leading-snug text-[var(--velox-info-text)]"
        >
          <div className="font-medium">{notice}</div>
          <div className="mt-0.5">{t("mcpShare.restartNote")}</div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-2 px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11.5px] leading-snug text-[var(--velox-danger-text)] break-words"
        >
          {error}
        </div>
      )}

      <div className="mt-2 space-y-1.5">
        {servers === null ? (
          <div className="px-1 py-3 text-[12px] text-[var(--velox-ink-muted)] inline-flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            {t("mcpShare.loading")}
          </div>
        ) : servers.length === 0 ? (
          <p className="px-1 py-3 text-[12px] text-[var(--velox-ink-muted)]">
            {t("mcpShare.empty")}
          </p>
        ) : (
          servers.map((server) => {
            const key = serverKey(server);
            const action: Action = server.state === "shared" ? "restore" : "share";
            const confirming = confirm?.key === key;
            const busy = busyKey === key;
            return (
              <div
                key={key}
                className="px-3 py-2.5 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)] hover:border-[var(--velox-border-strong)] transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          server.runningInstances > 0
                            ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.65)]"
                            : "bg-[var(--velox-ink-faint)]"
                        }`}
                      />
                      {server.state === "shared" && (
                        <Share2
                          className="w-3 h-3 shrink-0 text-[var(--velox-success-text)]"
                          aria-label={t("mcpShare.badge.shared")}
                        />
                      )}
                      <span className="text-[12.5px] font-medium text-[var(--velox-ink)] truncate">
                        {server.name}
                      </span>
                      {showProfiles && (
                        <span
                          className="shrink-0 px-1.5 py-px rounded border border-[var(--velox-border)] text-[10.5px] text-[var(--velox-ink-soft)]"
                          title={server.configPath}
                        >
                          {server.profile ?? t("mcpShare.profileDefault")}
                        </span>
                      )}
                    </div>
                    <div
                      className="mt-1 pl-3.5 text-[11px] font-mono text-[var(--velox-ink-soft)] truncate"
                      title={fullCommand(server.command, server.args)}
                    >
                      {shortCommand(server.command, server.args)}
                    </div>
                    <div className="mt-0.5 pl-3.5 text-[11px] font-mono tabular-nums text-[var(--velox-ink-muted)]">
                      {statusLine(server, t)}
                    </div>
                  </div>
                  {!confirming && (
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => setConfirm({ key, action })}
                      title={t(
                        action === "share" ? "mcpShare.share.tooltip" : "mcpShare.restore.tooltip",
                      )}
                      className={buttonClass}
                    >
                      {action === "share" ? (
                        <Share2 className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
                      ) : (
                        <Undo2 className="w-3.5 h-3.5" />
                      )}
                      {t(action === "share" ? "mcpShare.share" : "mcpShare.restore")}
                    </button>
                  )}
                </div>

                {confirming && (
                  <div className="mt-2 pl-3.5">
                    <p className="text-[11.5px] leading-snug text-[var(--velox-ink-secondary)]">
                      {t(
                        action === "share" ? "mcpShare.confirm.share" : "mcpShare.confirm.restore",
                        { name: server.name, file: configLabel(server.configPath) },
                      )}
                    </p>
                    <div className="mt-2 flex justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirm(null)}
                        className={buttonClass}
                      >
                        {t("mcpShare.cancel")}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void run(server, action)}
                        className={`${buttonClass} text-[var(--velox-ink)] border-[var(--velox-border-strong)]`}
                        autoFocus
                      >
                        {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        {t(
                          action === "share"
                            ? "mcpShare.confirm.shareButton"
                            : "mcpShare.confirm.restoreButton",
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="mt-3 px-1 flex gap-2 text-[11px] leading-snug text-[var(--velox-ink-muted)]">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px text-amber-500/80" />
        <div className="space-y-1">
          <p>{t("mcpShare.restartNote")}</p>
          <p>{t("mcpShare.stateNote")}</p>
          <p>{t("mcpShare.openNote")}</p>
        </div>
      </div>
    </section>
  );
}

function statusLine(server: DetectedMcpServer, t: ReturnType<typeof useT>): string {
  const memory = formatMemory(server.memoryMb);
  if (server.state === "shared") {
    return server.runningInstances > 0
      ? t("mcpShare.sharedRunning", { memory })
      : t("mcpShare.sharedSleeping");
  }
  if (server.runningInstances === 0) return t("mcpShare.notRunning");
  return server.runningInstances === 1
    ? t("mcpShare.runningOne", { memory })
    : t("mcpShare.runningMany", { count: server.runningInstances, memory });
}
