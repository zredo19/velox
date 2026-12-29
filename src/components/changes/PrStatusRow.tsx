import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, MessageSquare, RefreshCw, Wrench } from "lucide-react";
import { useT } from "../../i18n";
import { getErrorMessage } from "../../lib/errors";
import {
  findPrWatchEntry,
  formatPrFixPrompt,
  prNeedsFix,
} from "../../lib/githubPrompts";
import { veloxApi } from "../../lib/tauri";
import type { GhPrStatus, PrWatchEntry } from "../../types/github";
import type { SessionRecord } from "../../types/ipc";

export interface PrStatusRowProps {
  session: SessionRecord;
  /** Changing it (branch switch, panel refresh) asks the backend watcher to refresh. */
  refreshKey: string;
  onToast: (message: string, durationMs?: number) => void;
}

/**
 * Reads PR status from the backend `pr_watch` service instead of polling on its own.
 * Keeps the manual Fix button so review comments are sent only when the user clicks.
 */
export function PrStatusRow({ session, refreshKey, onToast }: PrStatusRowProps) {
  const t = useT();
  const [entry, setEntry] = useState<PrWatchEntry | null>(null);
  const [status, setStatus] = useState<GhPrStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const hadEntryRef = useRef(false);
  const cwd = session.cwd;

  const applyMatch = useCallback(
    (entries: PrWatchEntry[]) => {
      const match = findPrWatchEntry(entries, cwd);
      if (match) setStatus(match.status);
      // It was merged or closed, or the folder is on another branch.
      else if (hadEntryRef.current) setStatus(null);
      hadEntryRef.current = match !== null;
      setEntry(match);
    },
    [cwd],
  );

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const next = await veloxApi.prWatchRefresh(cwd);
      if (seqRef.current !== seq) return null;
      hadEntryRef.current = next !== null;
      if (next) {
        setEntry(next);
        setStatus(next.status);
        return next.status;
      }
      setEntry(null);
      setStatus(null);
      return null;
    } catch (err) {
      if (seqRef.current === seq) setError(getErrorMessage(err, t("changes.prStatus.failed")));
      return null;
    } finally {
      if (seqRef.current === seq) setLoading(false);
    }
  }, [cwd, t]);

  // Subscribe to backend watcher updates and read its current state on mount.
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    setError(null);
    void veloxApi.prWatchList().then((entries) => {
      if (!active) return;
      applyMatch(entries);
    });
    void veloxApi
      .subscribePrWatchUpdated((entries) => {
        if (!active) return;
        applyMatch(entries);
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      });
    return () => {
      active = false;
      seqRef.current += 1;
      unlisten?.();
    };
  }, [applyMatch]);

  // Trigger a refresh through the backend watcher when the branch or refresh counter changes.
  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  if (!status || status.state === "noPr" || status.state === "notGithub" || status.state === "ghMissing") {
    return null;
  }

  const isShell = (session.activeAgent ?? session.agentKind) === "shell";

  const handleFix = async () => {
    setSending(true);
    setError(null);
    try {
      const fresh = await veloxApi.gitPrStatus(cwd);
      setStatus(fresh);
      if (!prNeedsFix(fresh)) return;
      const logs =
        fresh.failedChecks.length > 0
          ? await veloxApi.gitPrFailedLogs(cwd, fresh.failedChecks)
          : [];
      const prompt = formatPrFixPrompt(fresh, logs, {
        intro: t("changes.prStatus.prompt.intro"),
        warning: t("github.prompt.warning"),
        checks: t("changes.prStatus.prompt.checks"),
        comments: t("changes.prStatus.prompt.comments"),
        noLog: t("changes.prStatus.prompt.noLog"),
        omitted: t("changes.prStatus.prompt.omitted"),
      });
      await veloxApi.sendExternalPromptToSession(session.id, prompt);
      onToast(t("changes.prStatus.sentToast", { title: session.title }), 3000);
    } catch (err) {
      setError(getErrorMessage(err, t("changes.prStatus.failed")));
    } finally {
      setSending(false);
    }
  };

  const problem =
    status.state === "notAuthenticated"
      ? t("github.state.notAuthenticated")
      : status.state === "error"
        ? status.message || t("changes.prStatus.failed")
        : null;

  return (
    <div className="px-3 py-2 border-b border-[var(--velox-border-subtle)] bg-[var(--velox-canvas)]/45 space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11.5px]">
        {problem ? (
          <span role="status" className="min-w-0 flex-1 truncate text-[var(--velox-warning-text)]" title={problem}>
            {problem}
          </span>
        ) : (
          <>
            <a
              href={status.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-[var(--velox-ink)] hover:underline"
            >
              PR #{status.number}
              <ExternalLink className="w-3 h-3" />
            </a>
            <span className="text-[var(--velox-success-text)]">
              {t("changes.prStatus.passed", { count: status.passed })}
            </span>
            <span
              className={status.failed > 0 ? "text-[var(--velox-danger-text)]" : "text-[var(--velox-ink-muted)]"}
            >
              {t("changes.prStatus.failedCount", { count: status.failed })}
            </span>
            <span
              className={status.running > 0 ? "text-[var(--velox-warning-text)]" : "text-[var(--velox-ink-muted)]"}
            >
              {t("changes.prStatus.running", { count: status.running })}
            </span>
            <span
              title={t("changes.prStatus.unresolved")}
              className="inline-flex items-center gap-1 text-[var(--velox-ink-secondary)]"
            >
              <MessageSquare className="w-3 h-3" />
              {status.threadsError ? "?" : `${status.unresolved}${status.moreThreads ? "+" : ""}`}
              <span className="sr-only">{t("changes.prStatus.unresolved")}</span>
            </span>
            {entry && entry.attempts > 0 && (
              <span className="text-[11px] text-[var(--velox-ink-muted)]">
                {t("changes.prStatus.attempts", {
                  attempts: entry.attempts,
                  max: entry.maxAttempts,
                })}
              </span>
            )}
          </>
        )}
        <span className="ml-auto inline-flex items-center gap-1.5">
          {prNeedsFix(status) && !isShell && (
            <button
              type="button"
              disabled={sending}
              onClick={() => void handleFix()}
              className="h-7 px-2.5 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[11.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
            >
              <Wrench className="w-3.5 h-3.5" />
              {sending ? t("changes.review.sending") : t("changes.prStatus.fix")}
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setError(null);
              void refresh();
            }}
            title={t("changes.prStatus.refresh")}
            aria-label={t("changes.prStatus.refresh")}
            className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer disabled:opacity-45"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </span>
      </div>
      {entry?.ready && (
        <p className="inline-flex items-center gap-1 text-[11px] text-[var(--velox-success-text)]">
          <CheckCircle2 className="w-3 h-3" />
          {t("changes.prStatus.ready")}
        </p>
      )}
      {entry?.exhausted && (
        <p className="text-[11px] text-[var(--velox-warning-text)]">
          {t("changes.prStatus.exhausted", { max: entry.maxAttempts })}
        </p>
      )}
      {entry?.waitingForIdle && !entry.exhausted && (
        <p className="text-[11px] text-[var(--velox-ink-muted)]">
          {t("changes.prStatus.waiting")}
        </p>
      )}
      {prNeedsFix(status) && isShell && (
        <p className="text-[11px] text-[var(--velox-ink-muted)]">{t("changes.prStatus.shell")}</p>
      )}
      {status.threadsError && (
        <p className="text-[11px] text-[var(--velox-warning-text)] break-words">
          {t("changes.prStatus.threadsFailed", { error: status.threadsError })}
        </p>
      )}
      {error && (
        <div role="alert" className="text-[11.5px] text-[var(--velox-danger-text)] break-words">
          {error}
        </div>
      )}
    </div>
  );
}
