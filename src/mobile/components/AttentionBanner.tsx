import { memo } from "react";
import { BellRing, CheckCircle2, X } from "lucide-react";
import type { AttentionRecord } from "../helpers.ts";
import { useMobileT } from "../i18n.ts";

export interface AttentionBannerProps {
  alert: AttentionRecord | null;
  onOpen: (sessionId: string) => void;
  onDismiss: () => void;
}

export const AttentionBanner = memo(function AttentionBanner({
  alert,
  onOpen,
  onDismiss,
}: AttentionBannerProps) {
  const t = useMobileT();
  if (!alert) return null;

  const isNeedsInput = alert.kind === "needsInput";
  const text = isNeedsInput
    ? t("attention.needsInput", { title: alert.title })
    : t("attention.finished", { title: alert.title });

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-0 left-0 right-0 z-50 px-3 pt-2 velox-safe-top pointer-events-none"
    >
      <div
        className={`pointer-events-auto mx-auto max-w-md rounded-2xl border px-3.5 py-2.5 flex items-center gap-2.5 shadow-xl ${
          isNeedsInput
            ? "bg-[var(--velox-elevated)] border-rose-500/50"
            : "bg-[var(--velox-elevated)] border-emerald-500/45"
        }`}
      >
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
            isNeedsInput
              ? "bg-rose-500/18 text-[var(--velox-danger-text)]"
              : "bg-emerald-500/18 text-[var(--velox-success-text)]"
          }`}
        >
          {isNeedsInput ? (
            <BellRing className="w-5 h-5" />
          ) : (
            <CheckCircle2 className="w-5 h-5" />
          )}
        </div>

        <button
          type="button"
          onClick={() => onOpen(alert.sessionId)}
          className="min-w-0 flex-1 text-left py-1 cursor-pointer"
        >
          <div className="text-[15px] font-semibold text-[var(--velox-ink)] truncate">
            {text}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpen(alert.sessionId)}
          className="velox-tap shrink-0 min-h-[44px] px-3 rounded-xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] font-semibold text-[14px] cursor-pointer"
        >
          {t("attention.open")}
        </button>

        <button
          type="button"
          onClick={onDismiss}
          aria-label={t("attention.dismissAria")}
          className="velox-tap shrink-0 w-[44px] h-[44px] rounded-xl text-[var(--velox-ink-muted)] flex items-center justify-center cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
});
