import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus, X } from "lucide-react";
import { useT } from "../../i18n";
import type { ReviewComment } from "../../lib/gitReview";
import type { GitDiffLine, GitFileDiff } from "../../types/ipc";

export interface DiffViewerProps {
  diff: GitFileDiff | null;
  loading: boolean;
  fontFamily: string;
  comments: ReviewComment[];
  onAddComment: (comment: Omit<ReviewComment, "id">) => void;
  onRemoveComment: (id: string) => void;
}

interface ActiveDraft {
  file: string;
  startLine: number;
  endLine: number;
  side: "new" | "old";
  hunkIdx: number;
  lineIdx: number;
}

function lineAnchor(line: GitDiffLine): { lineNo: number; side: "new" | "old" } | null {
  if (line.kind === "meta") return null;
  if (line.newLine != null) return { lineNo: line.newLine, side: "new" };
  if (line.oldLine != null) return { lineNo: line.oldLine, side: "old" };
  return null;
}

export function DiffViewer({
  diff,
  loading,
  fontFamily,
  comments,
  onAddComment,
  onRemoveComment,
}: DiffViewerProps) {
  const t = useT();
  const [draft, setDraft] = useState<ActiveDraft | null>(null);
  const [draftText, setDraftText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setDraft(null);
    setDraftText("");
  }, [diff?.path]);

  useEffect(() => {
    if (draft) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [draft]);

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--velox-ink-muted)] p-6">
        {t("changes.loadingDiff")}
      </div>
    );
  }

  if (!diff) {
    return (
      <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--velox-ink-muted)] p-6 text-center">
        {t("changes.selectFile")}
      </div>
    );
  }

  if (diff.isBinary) {
    return (
      <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--velox-ink-muted)] p-6 text-center">
        {t("changes.binaryFile")}
      </div>
    );
  }

  if (diff.hunks.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--velox-ink-muted)] p-6 text-center">
        {t("changes.emptyDiff")}
      </div>
    );
  }

  const fileComments = comments.filter((c) => c.file === diff.path);

  const handleLineClick = (
    e: React.MouseEvent,
    hunkIdx: number,
    lineIdx: number,
    line: GitDiffLine,
  ) => {
    const anchor = lineAnchor(line);
    if (!anchor) return;

    // Shift+Click extends the current comment into a line range (e.g. 10-14) on the same side.
    if (e.shiftKey && draft && draft.file === diff.path && draft.side === anchor.side) {
      const lo = Math.min(draft.startLine, anchor.lineNo);
      const hi = Math.max(draft.startLine, anchor.lineNo);
      setDraft({
        ...draft,
        startLine: lo,
        endLine: hi,
        hunkIdx,
        lineIdx,
      });
      return;
    }

    setDraft({
      file: diff.path,
      startLine: anchor.lineNo,
      endLine: anchor.lineNo,
      side: anchor.side,
      hunkIdx,
      lineIdx,
    });
    setDraftText("");
  };

  const commitDraft = () => {
    if (!draft) return;
    const trimmed = draftText.trim();
    if (!trimmed) return;
    onAddComment({
      file: draft.file,
      startLine: draft.startLine,
      endLine: draft.endLine,
      side: draft.side,
      body: trimmed,
    });
    setDraft(null);
    setDraftText("");
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="px-3 py-1.5 border-b border-[var(--velox-border-subtle)] bg-[var(--velox-canvas)]/55 flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-[var(--velox-ink-secondary)] truncate" title={diff.path}>
          {diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path}
        </span>
        <span className="shrink-0 text-[var(--velox-ink-muted)] hidden sm:inline">
          {t("changes.lineComment.hint")}
        </span>
      </div>

      {diff.truncated && (
        <div className="px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/25 text-[11px] text-[var(--velox-warning-text)]">
          {t("changes.truncatedDiff")}
        </div>
      )}

      <div
        className="flex-1 overflow-auto text-[12px] leading-[1.48]"
        style={{ fontFamily }}
      >
        {diff.hunks.map((hunk, hunkIdx) => (
          <div key={`${hunkIdx}:${hunk.header}`} className="border-b border-[var(--velox-border-subtle)] last:border-b-0">
            <div className="px-3 py-1 bg-[var(--velox-elevated)]/75 text-[11px] text-[var(--velox-info-text)] select-none sticky top-0 z-10 border-b border-[var(--velox-border-subtle)]">
              {hunk.header}
            </div>
            <div>
              {hunk.lines.map((line, lineIdx) => {
                const anchor = lineAnchor(line);
                const isDraftHere =
                  draft !== null &&
                  draft.hunkIdx === hunkIdx &&
                  draft.lineIdx === lineIdx;
                const inDraftRange =
                  draft !== null &&
                  anchor !== null &&
                  draft.side === anchor.side &&
                  anchor.lineNo >= Math.min(draft.startLine, draft.endLine) &&
                  anchor.lineNo <= Math.max(draft.startLine, draft.endLine);

                const attachedComments = anchor
                  ? fileComments.filter(
                      (c) =>
                        c.side === anchor.side &&
                        Math.max(c.startLine, c.endLine) === anchor.lineNo,
                    )
                  : [];

                const rowBg = inDraftRange
                  ? "bg-[var(--velox-accent)]/18"
                  : line.kind === "add"
                    ? "bg-emerald-500/12 hover:bg-emerald-500/18"
                    : line.kind === "delete"
                      ? "bg-rose-500/12 hover:bg-rose-500/18"
                      : line.kind === "meta"
                        ? "bg-[var(--velox-canvas)]/60 text-[var(--velox-ink-muted)] italic"
                        : "hover:bg-[var(--velox-hover)]/70";

                const marker =
                  line.kind === "add"
                    ? "+"
                    : line.kind === "delete"
                      ? "-"
                      : line.kind === "context"
                        ? " "
                        : "";

                const markerColor =
                  line.kind === "add"
                    ? "text-[var(--velox-success-text)]"
                    : line.kind === "delete"
                      ? "text-[var(--velox-danger-text)]"
                      : "text-[var(--velox-ink-faint)]";

                return (
                  <div key={`${hunkIdx}:${lineIdx}`}>
                    <div
                      onClick={(e) => handleLineClick(e, hunkIdx, lineIdx, line)}
                      className={`group flex items-stretch min-w-max ${rowBg} ${
                        anchor ? "cursor-pointer" : ""
                      }`}
                    >
                      <span className="w-10 shrink-0 px-1.5 text-right select-none text-[11px] tabular-nums text-[var(--velox-ink-faint)] border-r border-[var(--velox-border-subtle)]">
                        {line.oldLine ?? ""}
                      </span>
                      <span className="w-10 shrink-0 px-1.5 text-right select-none text-[11px] tabular-nums text-[var(--velox-ink-faint)] border-r border-[var(--velox-border-subtle)]">
                        {line.newLine ?? ""}
                      </span>
                      <span
                        className={`w-5 shrink-0 text-center select-none font-semibold ${markerColor}`}
                      >
                        {anchor ? (
                          <span className="inline-flex items-center justify-center w-full">
                            <span className="group-hover:hidden">{marker}</span>
                            <MessageSquarePlus className="hidden group-hover:inline w-3 h-3 text-[var(--velox-accent-soft)]" />
                          </span>
                        ) : (
                          marker
                        )}
                      </span>
                      <pre className="flex-1 pr-3 whitespace-pre text-[var(--velox-ink)] m-0 font-inherit">
                        {line.content}
                      </pre>
                    </div>

                    {attachedComments.map((comment) => {
                      const lo = Math.min(comment.startLine, comment.endLine);
                      const hi = Math.max(comment.startLine, comment.endLine);
                      const ref = lo === hi ? `${lo}` : `${lo}-${hi}`;
                      return (
                        <div
                          key={comment.id}
                          className="mx-3 my-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--velox-active)] border border-[var(--velox-accent)]/40 font-sans flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-[10.5px] font-mono text-[var(--velox-accent-soft)]">
                              L{ref}
                            </div>
                            <div className="text-[12px] text-[var(--velox-ink)] whitespace-pre-wrap break-words">
                              {comment.body}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onRemoveComment(comment.id)}
                            aria-label={t("changes.lineComment.remove")}
                            className="shrink-0 p-0.5 rounded text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}

                    {isDraftHere && draft && (
                      <div className="mx-3 my-1.5 p-2.5 rounded-lg bg-[var(--velox-elevated)] border border-[var(--velox-accent)]/55 font-sans space-y-2">
                        <textarea
                          ref={inputRef}
                          rows={2}
                          value={draftText}
                          onChange={(e) => setDraftText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              setDraft(null);
                            } else if (e.key === "Enter" && (e.ctrlKey || !e.shiftKey)) {
                              e.preventDefault();
                              commitDraft();
                            }
                          }}
                          placeholder={t("changes.lineComment.placeholder", {
                            file: draft.file,
                            line:
                              draft.startLine === draft.endLine
                                ? `${draft.startLine}`
                                : `${draft.startLine}-${draft.endLine}`,
                          })}
                          className="w-full px-2.5 py-1.5 rounded-md bg-[var(--velox-canvas)] border border-[var(--velox-border)] focus:border-[var(--velox-accent)]/60 text-[12px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none resize-none"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDraft(null)}
                            className="h-6.5 px-2.5 rounded-md text-[11.5px] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] cursor-pointer"
                          >
                            {t("changes.lineComment.cancel")}
                          </button>
                          <button
                            type="button"
                            disabled={!draftText.trim()}
                            onClick={commitDraft}
                            className="h-6.5 px-2.5 rounded-md bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[11.5px] font-semibold cursor-pointer disabled:opacity-40"
                          >
                            {t("changes.lineComment.add")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
