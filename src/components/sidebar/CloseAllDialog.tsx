import { useState } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import { useT } from "../../i18n";
import type { CloseAllSummary } from "../../lib/closeAllSessions";
import { ModalShell } from "../ui";

export interface CloseAllDialogProps {
  summary: CloseAllSummary;
  onCancel: () => void;
  /** Resolves once every session was handled; the parent then unmounts the dialog. */
  onConfirm: () => Promise<void>;
}

export function CloseAllDialog({ summary, onCancel, onConfirm }: CloseAllDialogProps) {
  const t = useT();
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = () => {
    if (submitting) return;
    setSubmitting(true);
    void onConfirm();
  };

  return (
    <ModalShell
      open
      onClose={submitting ? () => {} : onCancel}
      closeOnEscape={!submitting}
      closeOnBackdrop={!submitting}
      title={t("sidebar.closeAll.title")}
      icon={<Trash2 />}
      width="sm"
      footer={
        <>
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="h-8 px-3.5 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer disabled:opacity-40"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmit}
            className="h-8 px-4 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] font-semibold bg-[var(--velox-danger)] hover:brightness-110 text-white transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {submitting ? t("sidebar.closeAll.closing") : t("sidebar.closeAll.confirm")}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-[12.5px] text-[var(--velox-ink-secondary)] leading-relaxed">
        <p>{t("sidebar.closeAll.body", { count: summary.total })}</p>
        {summary.busy > 0 && (
          <div className="flex items-start gap-2 rounded-[var(--velox-radius-md)] bg-[var(--velox-warning-bg)] border border-[var(--velox-warning-border)] p-3 text-[length:var(--velox-text-sm)] text-[var(--velox-warning-text)]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{t("sidebar.closeAll.busy", { count: summary.busy })}</span>
          </div>
        )}
        {summary.worktrees > 0 && (
          <p className="text-[11.5px] text-[var(--velox-ink-muted)]">
            {t("sidebar.closeAll.worktrees", { count: summary.worktrees })}
          </p>
        )}
      </div>
    </ModalShell>
  );
}
