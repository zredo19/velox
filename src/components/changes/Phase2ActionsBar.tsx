import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, GitMerge, GitPullRequest } from "lucide-react";
import { useT } from "../../i18n";
import { getErrorMessage } from "../../lib/errors";
import { veloxApi } from "../../lib/tauri";
import type { GitPrInfo, SessionRecord } from "../../types/ipc";

export interface Phase2ActionsBarProps {
  session: SessionRecord;
  currentBranch: string;
  onMerged: () => void;
  onPrCreated: () => void;
  onToast: (message: string, durationMs?: number) => void;
}

export function Phase2ActionsBar({
  session,
  currentBranch,
  onMerged,
  onPrCreated,
  onToast,
}: Phase2ActionsBarProps) {
  const t = useT();
  const worktree = session.worktree ?? null;
  const [prInfo, setPrInfo] = useState<GitPrInfo | null>(null);
  const [confirmKind, setConfirmKind] = useState<"merge" | "pr" | null>(null);
  const [busy, setBusy] = useState<"merge" | "pr" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createdPrUrl, setCreatedPrUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    setConfirmKind(null);
    setError(null);
    setCreatedPrUrl(null);
    setPrInfo(null);

    let cancelled = false;
    void veloxApi
      .gitPrInfo(session.cwd)
      .then((info) => {
        if (!cancelled) setPrInfo(info);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [session.id, session.cwd, currentBranch]);

  const canMerge = Boolean(worktree && worktree.branch && worktree.baseBranch && worktree.branch !== worktree.baseBranch);
  const canCreatePr = Boolean(
    prInfo?.hasGh &&
      prInfo.hasGithubRemote &&
      currentBranch &&
      !currentBranch.startsWith("HEAD ("),
  );

  if (!canMerge && !canCreatePr && !createdPrUrl) return null;

  const runMerge = async () => {
    if (!worktree) return;
    setBusy("merge");
    setError(null);
    try {
      await veloxApi.gitMergeIntoBase(
        worktree.repoRoot,
        worktree.branch,
        worktree.baseBranch,
      );
      setConfirmKind(null);
      onToast(
        t("changes.merge.success", {
          branch: worktree.branch,
          base: worktree.baseBranch,
        }),
        3500,
      );
      onMerged();
    } catch (err) {
      setError(getErrorMessage(err, "Merge failed"));
    } finally {
      setBusy(null);
    }
  };

  const runCreatePr = async () => {
    setBusy("pr");
    setError(null);
    try {
      const res = await veloxApi.gitCreatePr(
        session.cwd,
        worktree?.baseBranch ?? null,
        null,
        null,
      );
      setConfirmKind(null);
      setCreatedPrUrl(res.url);
      onPrCreated();
      onToast(t("changes.pr.created"), 3500);
    } catch (err) {
      setError(getErrorMessage(err, "PR creation failed"));
    } finally {
      setBusy(null);
    }
  };

  const handleCopyPrUrl = () => {
    if (!createdPrUrl) return;
    void navigator.clipboard
      .writeText(createdPrUrl)
      .then(() => {
        setCopiedUrl(true);
        onToast(t("changes.pr.copied"), 2000);
        window.setTimeout(() => setCopiedUrl(false), 1800);
      })
      .catch(() => {});
  };

  return (
    <div className="px-3 py-2 border-b border-[var(--velox-border-subtle)] bg-[var(--velox-canvas)]/45 space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {canMerge && worktree && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => {
              setError(null);
              setConfirmKind((k) => (k === "merge" ? null : "merge"));
            }}
            className="h-7 px-2.5 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[11.5px] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
          >
            <GitMerge className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
            <span>{t("changes.merge.button", { base: worktree.baseBranch })}</span>
          </button>
        )}

        {canCreatePr && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => {
              setError(null);
              setConfirmKind((k) => (k === "pr" ? null : "pr"));
            }}
            className="h-7 px-2.5 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[11.5px] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
          >
            <GitPullRequest className="w-3.5 h-3.5 text-[var(--velox-success-text)]" />
            <span>{t("changes.pr.button")}</span>
          </button>
        )}
      </div>

      {confirmKind === "merge" && worktree && (
        <div className="rounded-lg bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] p-2.5 space-y-2">
          <div className="text-[12px] font-medium text-[var(--velox-ink)]">
            {t("changes.merge.confirmTitle", {
              branch: worktree.branch,
              base: worktree.baseBranch,
            })}
          </div>
          <p className="text-[11px] text-[var(--velox-ink-muted)] leading-snug">
            {t("changes.merge.confirmBody", { repo: worktree.repoRoot })}
          </p>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmKind(null)}
              className="h-6.5 px-2.5 rounded-md text-[11.5px] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] cursor-pointer"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void runMerge()}
              className="h-6.5 px-2.5 rounded-md bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[11.5px] font-semibold cursor-pointer disabled:opacity-45"
            >
              {busy === "merge"
                ? t("changes.merge.merging")
                : t("changes.merge.confirmAction")}
            </button>
          </div>
        </div>
      )}

      {confirmKind === "pr" && prInfo && (
        <div className="rounded-lg bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] p-2.5 space-y-2">
          <div className="text-[12px] font-medium text-[var(--velox-ink)]">
            {t("changes.pr.confirmTitle")}
          </div>
          <p className="text-[11px] text-[var(--velox-ink-muted)] leading-snug">
            {t("changes.pr.confirmBody", {
              branch: currentBranch,
              remote: prInfo.remoteName ?? "origin",
            })}
          </p>
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmKind(null)}
              className="h-6.5 px-2.5 rounded-md text-[11.5px] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] cursor-pointer"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void runCreatePr()}
              className="h-6.5 px-2.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-[#07110c] text-[11.5px] font-semibold cursor-pointer disabled:opacity-45"
            >
              {busy === "pr"
                ? t("changes.pr.creating")
                : t("changes.pr.confirmAction")}
            </button>
          </div>
        </div>
      )}

      {createdPrUrl && (
        <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-2 flex items-center justify-between gap-2">
          <a
            href={createdPrUrl}
            target="_blank"
            rel="noreferrer"
            className="text-[11.5px] font-mono text-[var(--velox-success-text)] hover:underline truncate inline-flex items-center gap-1 min-w-0"
          >
            <ExternalLink className="w-3 h-3 shrink-0" />
            <span className="truncate">{createdPrUrl}</span>
          </a>
          <button
            type="button"
            onClick={handleCopyPrUrl}
            title={t("changes.pr.copyUrl")}
            className="shrink-0 h-6 px-2 rounded bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] text-[11px] text-[var(--velox-ink)] inline-flex items-center gap-1 cursor-pointer"
          >
            {copiedUrl ? <Check className="w-3 h-3 text-[var(--velox-success-text)]" /> : <Copy className="w-3 h-3" />}
            <span>{t("changes.pr.copyUrl")}</span>
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg bg-rose-500/12 border border-rose-500/30 px-2.5 py-2 text-[11.5px] font-mono text-[var(--velox-danger-text)] whitespace-pre-wrap break-words max-h-32 overflow-y-auto"
        >
          {error}
        </div>
      )}
    </div>
  );
}
