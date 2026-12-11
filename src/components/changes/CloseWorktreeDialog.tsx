import { useEffect, useState } from "react";
import { AlertTriangle, GitBranch, GitCommitHorizontal, Trash2, X } from "lucide-react";
import { useT } from "../../i18n";
import { getErrorMessage } from "../../lib/errors";
import { veloxApi } from "../../lib/tauri";
import { useBackdropClose } from "../../lib/useBackdropClose";
import type {
  RemoveWorktreeMode,
  RemoveWorktreeResult,
  SessionRecord,
  WorktreeRemovalPreview,
} from "../../types/ipc";

export interface CloseWorktreeDialogProps {
  session: SessionRecord | null;
  onCancel: () => void;
  onConfirm: (
    sessionId: string,
    mode: RemoveWorktreeMode,
    discardUncommitted: boolean,
    deleteUnmergedBranch: boolean,
  ) => Promise<RemoveWorktreeResult>;
}

export function CloseWorktreeDialog({
  session,
  onCancel,
  onConfirm,
}: CloseWorktreeDialogProps) {
  const t = useT();
  const backdropClose = useBackdropClose(onCancel);
  const [mode, setMode] = useState<RemoveWorktreeMode>("keep");
  const [preview, setPreview] = useState<WorktreeRemovalPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [discardUncommitted, setDiscardUncommitted] = useState(false);
  const [deleteUnmergedBranch, setDeleteUnmergedBranch] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const worktree = session?.worktree ?? null;

  useEffect(() => {
    if (!session || !worktree) return;
    setMode("keep");
    setPreview(null);
    setLoadingPreview(true);
    setPreviewError(null);
    setDiscardUncommitted(false);
    setDeleteUnmergedBranch(false);
    setSubmitting(false);
    setError(null);

    let cancelled = false;
    void veloxApi
      .gitWorktreeRemovalPreview(session.id)
      .then((info) => {
        if (!cancelled) {
          setPreview(info);
          setLoadingPreview(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviewError(getErrorMessage(err, "Failed to inspect worktree"));
          setLoadingPreview(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [session?.id, worktree?.path]);

  useEffect(() => {
    if (!session || !worktree) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [session, worktree, submitting, onCancel]);

  if (!session || !worktree) return null;

  const dirtyFiles = preview?.dirtyFiles ?? 0;
  const unmergedCommits = preview?.unmergedCommits ?? 0;
  const needsDiscardConfirm = mode === "delete" && dirtyFiles > 0;
  const deleteBlockedByPreview =
    mode === "delete" && (loadingPreview || previewError !== null || preview === null);
  const canSubmit =
    !submitting &&
    !deleteBlockedByPreview &&
    (!needsDiscardConfirm || discardUncommitted);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(
        session.id,
        mode,
        needsDiscardConfirm && discardUncommitted,
        mode === "delete" && unmergedCommits > 0 && deleteUnmergedBranch,
      );
    } catch (err) {
      setError(getErrorMessage(err, "Failed to close worktree session"));
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--velox-backdrop)] backdrop-blur-[5px] p-4 animate-velox-fade-in"
      {...backdropClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="velox-close-wt-title"
    >
      <div className="w-full max-w-[476px] rounded-xl bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-modal)] overflow-hidden animate-velox-pop-in">
        <div className="px-5 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <GitBranch className="w-4 h-4 text-[var(--velox-accent-soft)] shrink-0" />
            <h2
              id="velox-close-wt-title"
              className="text-[14px] font-medium text-[var(--velox-ink)] truncate"
            >
              {t("worktree.close.title")}
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            aria-label={t("common.cancel")}
            className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          <p className="text-[12.5px] text-[var(--velox-ink-secondary)] leading-relaxed">
            {t("worktree.close.body", {
              title: session.title,
              branch: worktree.branch,
            })}
          </p>

          <div className="space-y-2">
            <button
              type="button"
              onClick={() => {
                setMode("keep");
                setError(null);
              }}
              className={`w-full text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                mode === "keep"
                  ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/60"
                  : "bg-[var(--velox-canvas)]/70 border-[var(--velox-border)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--velox-ink)]">
                <span
                  className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                    mode === "keep"
                      ? "border-[var(--velox-accent)]"
                      : "border-[var(--velox-border-strong)]"
                  }`}
                >
                  {mode === "keep" && (
                    <span className="w-2 h-2 rounded-full bg-[var(--velox-accent)]" />
                  )}
                </span>
                <span>{t("worktree.close.keep")}</span>
              </div>
              <p className="text-[11.5px] text-[var(--velox-ink-muted)] mt-1 pl-5.5">
                {t("worktree.close.keepHint")}
              </p>
            </button>

            <button
              type="button"
              onClick={() => {
                setMode("delete");
                setError(null);
              }}
              className={`w-full text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                mode === "delete"
                  ? "bg-rose-500/10 border-rose-500/45"
                  : "bg-[var(--velox-canvas)]/70 border-[var(--velox-border)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--velox-ink)]">
                <span
                  className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                    mode === "delete"
                      ? "border-rose-400"
                      : "border-[var(--velox-border-strong)]"
                  }`}
                >
                  {mode === "delete" && (
                    <span className="w-2 h-2 rounded-full bg-rose-400" />
                  )}
                </span>
                <Trash2 className="w-3.5 h-3.5 text-[var(--velox-danger-text)]" />
                <span>{t("worktree.close.delete")}</span>
              </div>
              <p className="text-[11.5px] text-[var(--velox-ink-muted)] mt-1 pl-5.5">
                {t("worktree.close.deleteHint")}
              </p>
            </button>
          </div>

          {mode === "delete" && loadingPreview && (
            <div className="rounded-lg bg-[var(--velox-canvas)]/70 border border-[var(--velox-border)] px-3 py-2 text-[12px] text-[var(--velox-ink-muted)]">
              {t("worktree.close.checking")}
            </div>
          )}

          {mode === "delete" && previewError && (
            <div
              role="alert"
              className="rounded-lg bg-rose-500/12 border border-rose-500/30 px-3 py-2 text-[11.5px] text-[var(--velox-danger-text)] whitespace-pre-wrap"
            >
              {t("worktree.close.previewError", { error: previewError })}
            </div>
          )}

          {needsDiscardConfirm && (
            <div className="rounded-lg bg-amber-500/10 border border-amber-500/35 p-3 space-y-2">
              <div className="flex items-start gap-2 text-[12px] text-[var(--velox-warning-text)]">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{t("worktree.close.dirtyWarning", { count: dirtyFiles })}</span>
              </div>
              <label className="flex items-center gap-2 text-[12px] text-[var(--velox-ink)] cursor-pointer select-none pl-6">
                <input
                  type="checkbox"
                  checked={discardUncommitted}
                  onChange={(e) => setDiscardUncommitted(e.target.checked)}
                  className="accent-rose-500 cursor-pointer"
                />
                <span>{t("worktree.close.confirmDiscard", { count: dirtyFiles })}</span>
              </label>
            </div>
          )}

          {mode === "delete" && preview && unmergedCommits > 0 && (
            <div className="rounded-lg bg-sky-500/10 border border-sky-500/30 p-3 space-y-2">
              <div className="flex items-start gap-2 text-[12px] text-[var(--velox-info-text)]">
                <GitCommitHorizontal className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {t("worktree.close.unmergedInfo", {
                    branch: worktree.branch,
                    base: worktree.baseBranch,
                    count: unmergedCommits,
                  })}
                </span>
              </div>
              <label className="flex items-center gap-2 text-[12px] text-[var(--velox-ink-secondary)] cursor-pointer select-none pl-6">
                <input
                  type="checkbox"
                  checked={deleteUnmergedBranch}
                  onChange={(e) => setDeleteUnmergedBranch(e.target.checked)}
                  className="accent-rose-500 cursor-pointer"
                />
                <span>
                  {t("worktree.close.confirmDeleteBranch", {
                    branch: worktree.branch,
                    count: unmergedCommits,
                  })}
                </span>
              </label>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-lg bg-rose-500/12 border border-rose-500/30 px-3 py-2 text-[11.5px] text-[var(--velox-danger-text)] whitespace-pre-wrap"
            >
              {error}
            </div>
          )}
        </div>

        <div className="px-5 py-3 bg-[var(--velox-canvas)]/60 border-t border-[var(--velox-border-subtle)] flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="h-8 px-3.5 rounded-lg text-[12.5px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
            className={`h-8 px-4 rounded-lg text-[12.5px] font-semibold transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              mode === "delete"
                ? "bg-rose-500 hover:bg-rose-400 text-white"
                : "bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)]"
            }`}
          >
            {submitting
              ? t("worktree.close.deleting")
              : mode === "delete"
                ? t("worktree.close.delete")
                : t("worktree.close.keep")}
          </button>
        </div>
      </div>
    </div>
  );
}
