import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  MessageSquare,
  RefreshCw,
  Send,
  X,
} from "lucide-react";
import { useT } from "../../i18n";
import type { AgentActivity } from "../../lib/agentActivity";
import { getErrorMessage } from "../../lib/errors";
import {
  formatReviewPrompt,
  shouldRefreshChangesOnActivity,
  type ReviewComment,
} from "../../lib/gitReview";
import { veloxApi } from "../../lib/tauri";
import type {
  GitChangesSnapshot,
  GitFileChange,
  GitFileDiff,
  GitFileStatus,
  SessionRecord,
} from "../../types/ipc";
import { DiffViewer } from "./DiffViewer";
import { Phase2ActionsBar } from "./Phase2ActionsBar";
import { PrStatusRow } from "./PrStatusRow";

export interface ChangesPanelProps {
  open: boolean;
  session: SessionRecord | null;
  sessionActivity: AgentActivity | null;
  fontFamily: string;
  onClose: () => void;
  onToast: (message: string, durationMs?: number) => void;
}

const STATUS_STYLE: Record<GitFileStatus, string> = {
  A: "bg-emerald-500/15 text-[var(--velox-success-text)] border-emerald-500/30",
  M: "bg-sky-500/15 text-[var(--velox-info-text)] border-sky-500/30",
  D: "bg-rose-500/15 text-[var(--velox-danger-text)] border-rose-500/30",
  R: "bg-amber-500/15 text-[var(--velox-warning-text)] border-amber-500/30",
};

export function ChangesPanel({
  open,
  session,
  sessionActivity,
  fontFamily,
  onClose,
  onToast,
}: ChangesPanelProps) {
  const t = useT();
  const [snapshot, setSnapshot] = useState<GitChangesSnapshot | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [diff, setDiff] = useState<GitFileDiff | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  // Per-session accumulated review comments
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [sendingReview, setSendingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const [commitMessage, setCommitMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [commitFeedback, setCommitFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  const [prRefresh, setPrRefresh] = useState(0);
  const prevActivityRef = useRef<AgentActivity | null>(sessionActivity);
  const requestSeqRef = useRef(0);
  const diffSeqRef = useRef(0);

  const cwd = session?.cwd ?? "";

  const loadDiff = useCallback(async (targetCwd: string, file: string) => {
    const seq = ++diffSeqRef.current;
    setLoadingDiff(true);
    setDiffError(null);
    try {
      const result = await veloxApi.gitFileDiff(targetCwd, file);
      if (diffSeqRef.current !== seq) return;
      setDiff(result);
    } catch (err) {
      if (diffSeqRef.current !== seq) return;
      setDiff(null);
      setDiffError(getErrorMessage(err, "Failed to load file diff"));
    } finally {
      if (diffSeqRef.current === seq) {
        setLoadingDiff(false);
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!cwd) {
      setSnapshot(null);
      setSelectedFile(null);
      setDiff(null);
      return;
    }
    const seq = ++requestSeqRef.current;
    setLoadingList(true);
    setListError(null);
    try {
      const next = await veloxApi.gitChanges(cwd);
      if (requestSeqRef.current !== seq) return;
      setSnapshot(next);

      if (!next.isRepo || next.files.length === 0) {
        setSelectedFile(null);
        setDiff(null);
        return;
      }

      setSelectedFile((prev) => {
        const keep = prev && next.files.some((f) => f.path === prev);
        const chosen = keep ? prev : next.files[0].path;
        void loadDiff(cwd, chosen);
        return chosen;
      });
    } catch (err) {
      if (requestSeqRef.current !== seq) return;
      setListError(getErrorMessage(err, "Failed to read git changes"));
    } finally {
      if (requestSeqRef.current === seq) {
        setLoadingList(false);
      }
    }
  }, [cwd, loadDiff]);

  // == Lane T == Publish the docked width so floating inboxes sit left of the panel
  // instead of covering the commit box.
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = asideRef.current;
    if (!open || !el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--velox-right-dock", `${el.offsetWidth}px`);
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--velox-right-dock");
    };
  }, [open]);

  // Reset per-session review state when switching sessions.
  useEffect(() => {
    setComments([]);
    setReviewError(null);
    setCommitMessage("");
    setCommitFeedback(null);
    setSelectedFile(null);
    setDiff(null);
    prevActivityRef.current = sessionActivity;
  }, [session?.id]);

  // Refresh on open or session change.
  useEffect(() => {
    if (!open) return;
    void refresh();
  }, [open, session?.id, cwd, refresh]);

  // Refresh automatically when the active session transitions working -> idle (no polling).
  useEffect(() => {
    const prev = prevActivityRef.current;
    prevActivityRef.current = sessionActivity;
    if (open && shouldRefreshChangesOnActivity(prev, sessionActivity)) {
      void refresh();
    }
  }, [open, sessionActivity, refresh]);

  const handleSelectFile = (file: GitFileChange) => {
    setSelectedFile(file.path);
    if (cwd) void loadDiff(cwd, file.path);
  };

  const handleAddComment = useCallback((draft: Omit<ReviewComment, "id">) => {
    setComments((prev) => [...prev, { ...draft, id: crypto.randomUUID() }]);
    setReviewError(null);
  }, []);

  const handleRemoveComment = useCallback((id: string) => {
    setComments((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const handleSendReview = async () => {
    if (!session || comments.length === 0) return;
    const text = formatReviewPrompt(comments, t("changes.review.header"));
    if (!text) return;
    setSendingReview(true);
    setReviewError(null);
    try {
      await veloxApi.sendReviewToSession(session.id, text);
      const count = comments.length;
      setComments([]);
      onToast(t("changes.review.sentToast", { count, title: session.title }), 3000);
    } catch (err) {
      setReviewError(getErrorMessage(err, "Failed to send review to session"));
    } finally {
      setSendingReview(false);
    }
  };

  const handleCommit = async () => {
    if (!cwd || !commitMessage.trim()) return;
    setCommitting(true);
    setCommitFeedback(null);
    try {
      const res = await veloxApi.gitCommit(cwd, commitMessage.trim());
      setCommitMessage("");
      const successMsg = t("changes.commit.success", {
        hash: res.commitHash || "HEAD",
        summary: res.summary,
      });
      setCommitFeedback({
        kind: "ok",
        text: successMsg,
      });
      onToast(successMsg, 3500);
      await refresh();
    } catch (err) {
      setCommitFeedback({
        kind: "error",
        text: getErrorMessage(err, "git commit failed"),
      });
    } finally {
      setCommitting(false);
    }
  };

  if (!open) return null;

  const files = snapshot?.files ?? [];
  const fileCountLabel =
    files.length === 1
      ? t("changes.fileCountOne")
      : t("changes.fileCountMany", { count: files.length });

  const commentCountByFile = new Map<string, number>();
  for (const c of comments) {
    commentCountByFile.set(c.file, (commentCountByFile.get(c.file) ?? 0) + 1);
  }

  return (
    <aside
      ref={asideRef}
      aria-label={t("changes.title")}
      className="relative z-20 w-[540px] max-w-[56vw] shrink-0 h-full bg-[var(--velox-surface)] border-l border-[var(--velox-border)] flex flex-col overflow-hidden"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-[var(--velox-border-subtle)] flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-2">
          <FileDiff className="w-4 h-4 text-[var(--velox-accent-soft)] shrink-0" />
          <h2 className="text-[13.5px] font-medium text-[var(--velox-ink)] shrink-0">
            {t("changes.title")}
          </h2>
          {snapshot?.isRepo && snapshot.branch && (
            <span
              title={snapshot.branch}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--velox-tint)] border border-[var(--velox-border-subtle)] text-[11px] font-mono text-[var(--velox-ink-secondary)] truncate max-w-[180px]"
            >
              <GitBranch className="w-3 h-3 text-[var(--velox-accent-soft)] shrink-0" />
              <span className="truncate">{snapshot.branch}</span>
            </span>
          )}
          {snapshot?.isRepo && (
            <span className="text-[11px] text-[var(--velox-ink-muted)] shrink-0">
              {fileCountLabel}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {snapshot?.isRepo && (snapshot.totalAdditions > 0 || snapshot.totalDeletions > 0) && (
            <span className="text-[11px] font-mono tabular-nums mr-1">
              <span className="text-[var(--velox-success-text)]">+{snapshot.totalAdditions}</span>
              {" "}
              <span className="text-[var(--velox-danger-text)]">-{snapshot.totalDeletions}</span>
            </span>
          )}
          <button
            type="button"
            disabled={loadingList}
            onClick={() => {
              setPrRefresh((n) => n + 1);
              void refresh();
            }}
            title={t("changes.refresh")}
            aria-label={t("changes.refresh")}
            className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer disabled:opacity-45"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            title={t("changes.close")}
            aria-label={t("changes.close")}
            className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Phase 2 actions: Merge into base & Create PR */}
      {session && snapshot?.isRepo && (
        <Phase2ActionsBar
          session={session}
          currentBranch={snapshot.branch}
          onMerged={() => void refresh()}
          onPrCreated={() => setPrRefresh((n) => n + 1)}
          onToast={onToast}
        />
      )}

      {session && snapshot?.isRepo && (
        <PrStatusRow
          key={session.id}
          session={session}
          refreshKey={`${snapshot.branch}:${prRefresh}`}
          onToast={onToast}
        />
      )}

      {/* Body */}
      {!session ? (
        <div className="flex-1 flex items-center justify-center p-6 text-[12.5px] text-[var(--velox-ink-muted)] text-center">
          {t("changes.noSession")}
        </div>
      ) : listError ? (
        <div className="p-4">
          <div
            role="alert"
            className="rounded-lg bg-rose-500/12 border border-rose-500/30 p-3 text-[12px] font-mono text-[var(--velox-danger-text)] whitespace-pre-wrap"
          >
            {listError}
          </div>
        </div>
      ) : loadingList && !snapshot ? (
        <div className="flex-1 flex items-center justify-center p-6 text-[12.5px] text-[var(--velox-ink-muted)]">
          {t("changes.loading")}
        </div>
      ) : snapshot && !snapshot.isRepo ? (
        <div className="flex-1 flex items-center justify-center p-6 text-[12.5px] text-[var(--velox-ink-muted)] text-center">
          {t("changes.notRepo")}
        </div>
      ) : files.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-[12.5px] text-[var(--velox-ink-muted)] text-center">
          <CheckCircle2 className="w-5 h-5 text-[var(--velox-success-text)] opacity-80" />
          <span>{t("changes.clean")}</span>
          {commitFeedback && (
            <div
              role={commitFeedback.kind === "error" ? "alert" : "status"}
              className={`mt-2 max-w-full rounded-lg px-2.5 py-1.5 text-[11.5px] font-mono whitespace-pre-wrap break-words border ${
                commitFeedback.kind === "ok"
                  ? "bg-emerald-500/12 border-emerald-500/30 text-[var(--velox-success-text)]"
                  : "bg-rose-500/12 border-rose-500/30 text-[var(--velox-danger-text)]"
              }`}
            >
              {commitFeedback.text}
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Changed files list */}
          <div className="max-h-[30%] min-h-[72px] overflow-y-auto border-b border-[var(--velox-border)] p-1.5 space-y-0.5 bg-[var(--velox-canvas)]/35">
            {files.map((file) => {
              const active = file.path === selectedFile;
              const fileCommentCount = commentCountByFile.get(file.path) ?? 0;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => handleSelectFile(file)}
                  title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                  className={`w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                      : "text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)]"
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span
                      className={`w-4.5 h-4.5 rounded border text-[10px] font-mono font-semibold flex items-center justify-center shrink-0 ${STATUS_STYLE[file.status]}`}
                    >
                      {file.status}
                    </span>
                    <span className="text-[12px] font-mono truncate">
                      {file.path}
                    </span>
                  </div>
                  <div className="shrink-0 flex items-center gap-2 text-[11px] font-mono tabular-nums">
                    {fileCommentCount > 0 && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-[var(--velox-accent)]/20 text-[var(--velox-accent-soft)]">
                        <MessageSquare className="w-2.5 h-2.5" />
                        {fileCommentCount}
                      </span>
                    )}
                    {file.isBinary ? (
                      <span className="text-[var(--velox-ink-faint)]">bin</span>
                    ) : (
                      <span>
                        {file.additions > 0 && (
                          <span className="text-[var(--velox-success-text)]">+{file.additions}</span>
                        )}
                        {file.additions > 0 && file.deletions > 0 && " "}
                        {file.deletions > 0 && (
                          <span className="text-[var(--velox-danger-text)]">-{file.deletions}</span>
                        )}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Diff viewer */}
          {diffError ? (
            <div className="flex-1 p-4">
              <div
                role="alert"
                className="rounded-lg bg-rose-500/12 border border-rose-500/30 p-3 text-[12px] font-mono text-[var(--velox-danger-text)] whitespace-pre-wrap"
              >
                {diffError}
              </div>
            </div>
          ) : (
            <DiffViewer
              diff={diff}
              loading={loadingDiff}
              fontFamily={fontFamily}
              comments={comments}
              onAddComment={handleAddComment}
              onRemoveComment={handleRemoveComment}
            />
          )}
        </div>
      )}

      {/* Pending review comments bar */}
      {comments.length > 0 && (
        <div className="px-3 py-2 border-t border-[var(--velox-border)] bg-[var(--velox-elevated)]/85 space-y-1.5">
          {reviewError && (
            <div
              role="alert"
              className="text-[11.5px] text-[var(--velox-danger-text)]"
            >
              {reviewError}
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={sendingReview}
              onClick={() => setComments([])}
              className="h-7 px-2.5 rounded-lg text-[11.5px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              {t("changes.review.clear")}
            </button>
            <button
              type="button"
              disabled={sendingReview}
              onClick={() => void handleSendReview()}
              className="h-7 px-3 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-45"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {sendingReview
                  ? t("changes.review.sending")
                  : t("changes.review.send", { count: comments.length })}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Commit footer */}
      {session && snapshot?.isRepo && files.length > 0 && (
        <div className="p-3 border-t border-[var(--velox-border)] bg-[var(--velox-canvas)]/60 space-y-2">
          {commitFeedback && (
            <div
              role={commitFeedback.kind === "error" ? "alert" : "status"}
              className={`rounded-lg px-2.5 py-1.5 text-[11.5px] font-mono whitespace-pre-wrap break-words max-h-28 overflow-y-auto border ${
                commitFeedback.kind === "ok"
                  ? "bg-emerald-500/12 border-emerald-500/30 text-[var(--velox-success-text)]"
                  : "bg-rose-500/12 border-rose-500/30 text-[var(--velox-danger-text)]"
              }`}
            >
              {commitFeedback.text}
            </div>
          )}
          <div className="flex gap-2">
            <input
              type="text"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && commitMessage.trim() && !committing) {
                  e.preventDefault();
                  void handleCommit();
                }
              }}
              placeholder={t("changes.commit.placeholder")}
              className="flex-1 h-8 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] focus:border-[var(--velox-accent)]/60 text-[12px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none"
            />
            <button
              type="button"
              disabled={committing || !commitMessage.trim()}
              onClick={() => void handleCommit()}
              className="h-8 px-3 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border-strong)] text-[12px] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
            >
              <GitCommitHorizontal className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
              <span>
                {committing ? t("changes.commit.committing") : t("changes.commit.button")}
              </span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
