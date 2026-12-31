import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertCircle, Check, Copy, ExternalLink, Globe } from "lucide-react";
import { useT } from "../i18n";
import { browserApi } from "../lib/browserApi";
import { ignoreClicksOn } from "../lib/clickGuard";
import { getErrorMessage } from "../lib/errors";
import {
  dismissPendingLink,
  getPendingLink,
  subscribePendingLink,
  type TerminalLink,
} from "../lib/terminalLinks";
import { copyTextToClipboard } from "../lib/terminalSelectionCopy";
import { Badge, ModalShell } from "./ui";

const COPY_FEEDBACK_MS = 1800;

/** Single confirmation dialog for links clicked in desktop terminals. */
export function TerminalLinkDialog() {
  const link = useSyncExternalStore(subscribePendingLink, getPendingLink);
  if (!link) return null;
  return <TerminalLinkCard key={link.url} link={link} />;
}

function TerminalLinkCard({ link }: { link: TerminalLink }) {
  const t = useT();
  const openBtnRef = useRef<HTMLButtonElement>(null);
  const openingRef = useRef(false);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);
  const [opening, setOpening] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    // Block stray clicks from a double click on the terminal link itself.
    ignoreClicksOn("[data-terminal-link-dialog]");
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    // Focus after ModalShell records previous activeElement so close returns focus to the terminal.
    const frame = requestAnimationFrame(() => {
      openBtnRef.current?.focus({ preventScroll: true });
    });
    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(frame);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleOpen = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError(null);
    try {
      await browserApi.openExternal(link.url);
      if (mountedRef.current) dismissPendingLink();
    } catch (err) {
      if (mountedRef.current) {
        setError(getErrorMessage(err, t("terminalLink.err.open")));
        setOpening(false);
      }
      openingRef.current = false;
    }
  };

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(link.url);
    if (!mountedRef.current) return;
    if (!ok) {
      setError(t("terminalLink.err.copy"));
      return;
    }
    setError((prev) => (prev === t("terminalLink.err.copy") ? null : prev));
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current) setCopied(false);
    }, COPY_FEEDBACK_MS);
  };

  return (
    <div
      data-terminal-link-dialog=""
      onKeyDown={(e) => {
        if (e.key === "Tab") {
          const dialog = e.currentTarget.querySelector<HTMLElement>('[role="dialog"] > div');
          const buttons = dialog
            ? [...dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")]
            : [];
          if (buttons.length === 0) return;
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          const active = document.activeElement;
          if (e.shiftKey && (active === first || !dialog?.contains(active) || active === dialog)) {
            e.preventDefault();
            last.focus({ preventScroll: true });
          } else if (!e.shiftKey && (active === last || !dialog?.contains(active))) {
            e.preventDefault();
            first.focus({ preventScroll: true });
          }
          return;
        }
        if (
          e.key === "Enter" &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey &&
          !(e.target instanceof HTMLButtonElement)
        ) {
          e.preventDefault();
          void handleOpen();
        }
      }}
    >
      <ModalShell
        open
        onClose={opening ? () => {} : dismissPendingLink}
        closeOnEscape={!opening}
        closeOnBackdrop={!opening}
        title={t("terminalLink.title")}
        subtitle={t("terminalLink.subtitle")}
        icon={<ExternalLink />}
        width="sm"
        footer={
          <div className="w-full flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="h-8 px-3 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-[var(--velox-success-text)]" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{copied ? t("terminalLink.copied") : t("terminalLink.copy")}</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={opening}
                onClick={dismissPendingLink}
                className="h-8 px-3.5 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {t("common.cancel")}
              </button>
              <button
                ref={openBtnRef}
                type="button"
                disabled={opening}
                onClick={() => void handleOpen()}
                className="velox-primary-pill h-8 pl-3 pr-3.5 inline-flex items-center gap-1.5 rounded-full text-[length:var(--velox-text-sm)] font-semibold active:scale-[0.97] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{opening ? t("terminalLink.opening") : t("terminalLink.open")}</span>
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="rounded-[var(--velox-radius-lg)] border border-[var(--velox-border)] bg-[var(--velox-tint-subtle)] overflow-hidden">
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 border-b border-[var(--velox-border-subtle)]">
              <span className="mt-0.5 w-7 h-7 shrink-0 rounded-[var(--velox-radius-md)] bg-[var(--velox-tint)] border border-[var(--velox-border)] flex items-center justify-center text-[var(--velox-accent-soft)]">
                <Globe className="w-3.5 h-3.5" aria-hidden="true" />
              </span>
              <span
                className="flex-1 min-w-0 max-h-24 overflow-y-auto pt-0.5 text-[13.5px] font-semibold leading-snug text-[var(--velox-ink)] break-all"
                title={link.host}
              >
                {link.host}
              </span>
              <Badge className="mt-1" tone={link.protocol === "https:" ? "neutral" : "warning"} size="xs" mono>
                {link.protocol === "https:" ? "HTTPS" : "HTTP"}
              </Badge>
            </div>
            <div className="px-3.5 py-2.5 max-h-28 overflow-y-auto font-mono text-[11.5px] leading-relaxed break-all select-all text-[var(--velox-ink-secondary)]">
              {link.url}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[var(--velox-radius-md)] border border-[var(--velox-danger-border)] bg-[var(--velox-danger-bg)] px-3 py-2 text-[length:var(--velox-text-sm)] text-[var(--velox-danger-text)]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          )}
        </div>
      </ModalShell>
    </div>
  );
}
