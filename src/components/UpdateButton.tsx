import { memo } from "react";
import { Download, RotateCcw } from "lucide-react";
import { useT } from "../i18n";
import { installUpdate, useUpdateCardOpen, useUpdateNotice } from "../lib/updateNotice";
import { computeProgressPercent } from "../lib/updaterModel";

const PILL =
  "velox-primary-pill h-8 pl-2.5 pr-3.5 mr-1.5 flex items-center gap-1.5 rounded-full text-[length:var(--velox-text-sm)] font-semibold active:scale-[0.97] cursor-pointer shrink-0";

/**
 * Update → download bar → restart, in one place of the title bar. Absent while Velox is current and
 * while the corner card (`UpdateNoticeCard`) shows the same.
 */
export const UpdateButton = memo(function UpdateButton({
  cornerBusy,
  onRestart,
}: {
  cornerBusy: boolean;
  onRestart: () => void;
}) {
  const t = useT();
  const notice = useUpdateNotice();
  const cardOpen = useUpdateCardOpen();
  if (!notice || (cardOpen && !cornerBusy)) return null;
  const { version } = notice;

  if (notice.kind === "downloading") {
    const percent = computeProgressPercent(notice.downloaded, notice.total);
    return (
      <div
        role="progressbar"
        aria-label={t("updater.downloadingDesc", { version })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        title={t("updater.downloadingDesc", { version })}
        className="velox-capsule relative h-8 w-[168px] mr-1.5 px-3 flex items-center justify-between gap-2 rounded-full overflow-hidden text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink)] shrink-0"
      >
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 bg-[var(--velox-accent)]/35 transition-[width] duration-200"
          style={{ width: `${percent ?? 0}%` }}
        />
        <span className="relative">{t("updater.button.downloading")}</span>
        <span className="relative font-mono tabular-nums text-[length:var(--velox-text-xs)]">
          {percent === null ? "…" : `${percent}%`}
        </span>
      </div>
    );
  }

  // Also beside a newer offer: what is already downloaded can be installed without waiting for it.
  const downloaded = notice.kind === "ready" ? version : notice.staged;
  const restart = downloaded && (
    <button
      type="button"
      onClick={onRestart}
      title={t("updater.button.restartTooltip", { version: downloaded })}
      className={PILL}
    >
      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
      <span>{t("updater.action.restart")}</span>
    </button>
  );
  if (notice.kind === "ready") return restart;

  const update = (
    <button
      type="button"
      onClick={() => {
        // A failed download comes back as an offer to retry.
        void installUpdate().catch(() => {});
      }}
      title={
        notice.failed
          ? t("updater.err.download")
          : notice.canInstall
            ? t("updater.button.updateTooltip", { version })
            : t("updater.button.pageTooltip", { version })
      }
      className={PILL}
    >
      <Download className="w-3.5 h-3.5" aria-hidden="true" />
      <span>{notice.failed ? t("updater.button.retry") : t("updater.button.update")}</span>
    </button>
  );
  return (
    <>
      {update}
      {restart}
    </>
  );
});
