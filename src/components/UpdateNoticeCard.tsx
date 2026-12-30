import { useLayoutEffect, useRef, useState } from "react";
import { Download, RotateCcw, X } from "lucide-react";
import { useT } from "../i18n";
import { createCardPressGuard, ignoreClicksOn } from "../lib/clickGuard";
import {
  closeUpdateCard,
  installUpdate,
  useUpdateCardOpen,
  useUpdateNotice,
} from "../lib/updateNotice";
import { computeProgressPercent, type UpdateNotice } from "../lib/updaterModel";

const ACTION =
  "velox-primary-pill h-8 pl-2.5 pr-3.5 inline-flex items-center gap-1.5 rounded-full text-[length:var(--velox-text-sm)] font-semibold active:scale-[0.97] cursor-pointer";

/**
 * The update, bottom right: offer → download bar → restart. Closed, or while another notice needs
 * the corner (`cornerBusy`), the same steps go on in the title bar (`UpdateButton`).
 */
export function UpdateNoticeCard({
  cornerBusy,
  onRestart,
}: {
  cornerBusy: boolean;
  onRestart: () => void;
}) {
  const notice = useUpdateNotice();
  const open = useUpdateCardOpen();
  if (!notice || !open || cornerBusy) return null;
  return <Card notice={notice} onRestart={onRestart} />;
}

function Card({ notice, onRestart }: { notice: UpdateNotice; onRestart: () => void }) {
  const t = useT();
  const cardRef = useRef<HTMLElement>(null);
  const [presses] = useState(createCardPressGuard);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const onPress = (event: PointerEvent) => {
      const { left, top, right, bottom } = card.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      presses.press({
        overCard: x >= left && x <= right && y >= top && y <= bottom,
        onCard: card.contains(event.target as Node),
        at: performance.now(),
      });
    };
    window.addEventListener("pointerdown", onPress, true);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      // A request can take this corner at any moment, with its Accept button right here.
      ignoreClicksOn("[data-corner-notice]");
    };
  }, [presses]);

  // Restart can show up where Update was, or the whole card under a click already on its way.
  const canRestart = notice.kind === "ready" || (notice.kind === "available" && !!notice.staged);
  useLayoutEffect(() => presses.hold(performance.now()), [presses, canRestart]);

  const { version } = notice;
  const percent =
    notice.kind === "downloading" ? computeProgressPercent(notice.downloaded, notice.total) : null;
  const downloaded =
    notice.kind === "ready" ? version : notice.kind === "available" ? notice.staged : null;

  const title =
    notice.kind === "downloading"
      ? t("updater.card.downloading")
      : notice.kind === "ready"
        ? t("updater.card.ready")
        : t("updater.card.available");
  const description =
    notice.kind === "downloading"
      ? t("updater.downloadingDesc", { version })
      : notice.kind === "ready"
        ? t("app.toast.updateReady", { version })
        : notice.failed
          ? t("updater.err.download")
          : notice.canInstall
            ? t("updater.card.availableDesc", { version })
            : t("updater.button.pageTooltip", { version });

  return (
    <section
      ref={cardRef}
      onClickCapture={(event) => {
        // A click that was not meant for the card must not restart Velox.
        if (event.detail > 0 && presses.blocked()) event.stopPropagation();
      }}
      aria-label={t("updater.title")}
      // Left of a docked right panel: the browser page covers any HTML.
      style={{ right: "calc(var(--velox-right-dock, 0px) + 1rem)" }}
      className="fixed bottom-4 z-[var(--velox-z-toast)] w-[320px] max-w-[calc(100vw-2rem)] p-3.5 space-y-2.5 rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] animate-velox-pop-in"
    >
      <div className="flex items-start justify-between gap-2">
        <p
          role="status"
          className="text-[length:var(--velox-text-sm)] font-semibold text-[var(--velox-ink)]"
        >
          {title}
        </p>
        <button
          type="button"
          onClick={closeUpdateCard}
          title={t("updater.card.close")}
          aria-label={t("updater.card.close")}
          className="-mt-1 -mr-1 h-6 w-6 shrink-0 inline-flex items-center justify-center rounded-md text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="flex items-center justify-between gap-2 text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)]">
        <span>{description}</span>
        {notice.kind === "downloading" && (
          <span className="font-mono tabular-nums">{percent === null ? "…" : `${percent}%`}</span>
        )}
      </div>

      {notice.kind === "downloading" ? (
        <div
          role="progressbar"
          aria-label={t("updater.downloadingDesc", { version })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          className="h-1.5 rounded-full overflow-hidden bg-[var(--velox-border-strong)]"
        >
          <div
            className="h-full rounded-full bg-[var(--velox-accent)] transition-[width] duration-200"
            style={{ width: `${percent ?? 0}%` }}
          />
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          {downloaded && (
            <button
              type="button"
              onClick={onRestart}
              title={t("updater.button.restartTooltip", { version: downloaded })}
              className={ACTION}
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t("updater.action.restart")}</span>
            </button>
          )}
          {notice.kind === "available" && (
            <button
              type="button"
              onClick={() => {
                // A failed download comes back as an offer to retry.
                void installUpdate().catch(() => {});
              }}
              className={ACTION}
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{notice.failed ? t("updater.button.retry") : t("updater.button.update")}</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
}
