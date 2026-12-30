import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { useT } from "../../i18n";
import { useScrim } from "../../lib/scrim";
import { useBackdropClose } from "../../lib/useBackdropClose";
import { IconButton } from "./IconButton";

export type ModalWidth = "sm" | "md" | "lg" | "xl";

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** One line under the title; wraps to two lines and then clamps (full text via `subtitleTitle`). */
  subtitle?: ReactNode;
  subtitleTitle?: string;
  /** Leading header icon (lucide w-4 h-4, tinted with the accent). */
  icon?: ReactNode;
  /** Extra controls in the header, before the close button (toggles, kbd hint...). */
  headerActions?: ReactNode;
  /** Sticky footer (buttons). Right-aligned by default; pass your own layout if needed. */
  footer?: ReactNode;
  width?: ModalWidth;
  /** Padding of the scrollable body; set false for edge-to-edge content. */
  padded?: boolean;
  bodyClassName?: string;
  /** Close on Escape (default true). Uses a capture listener so terminals do not eat it. */
  closeOnEscape?: boolean;
  /** Close when clicking the backdrop (default true). */
  closeOnBackdrop?: boolean;
  /** Extra classes on the dialog card (e.g. a fixed height). */
  className?: string;
  /** Override the generated id of the title element. */
  titleId?: string;
}

const WIDTH: Record<ModalWidth, string> = {
  sm: "max-w-[440px]",
  md: "max-w-[520px]",
  lg: "max-w-[640px]",
  xl: "max-w-[820px]",
};

/**
 * The single modal language of Velox: backdrop, card, header (icon + title + subtitle +
 * actions + close), scrollable body with edge shadows, optional footer. Centered, never
 * taller than the viewport, on the modal layer of the z-index scale.
 */
export function ModalShell({
  open,
  onClose,
  title,
  subtitle,
  subtitleTitle,
  icon,
  headerActions,
  footer,
  width = "md",
  padded = true,
  bodyClassName = "",
  closeOnEscape = true,
  closeOnBackdrop = true,
  className = "",
  titleId,
  children,
}: ModalShellProps & { children?: ReactNode }) {
  const t = useT();
  const autoId = useId();
  const labelId = titleId ?? `velox-modal-${autoId}`;
  const backdrop = useBackdropClose(onClose);
  useScrim(open);
  const cardRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ top: false, bottom: false });

  useEffect(() => {
    if (!open || !closeOnEscape) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, closeOnEscape, onClose]);

  // Move focus into the dialog and give it back to whatever had it on close.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const card = cardRef.current;
    if (card && !card.contains(document.activeElement)) card.focus({ preventScroll: true });
    return () => {
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, [open]);

  // Scroll-edge fades: recomputed only on scroll/resize of the body (no timers).
  useEffect(() => {
    if (!open) return;
    const body = bodyRef.current;
    if (!body) return;
    const update = () => {
      const top = body.scrollTop > 1;
      const bottom = body.scrollTop + body.clientHeight < body.scrollHeight - 1;
      setEdges((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
    };
    update();
    body.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(body);
    if (body.firstElementChild) ro?.observe(body.firstElementChild);
    return () => {
      body.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[var(--velox-z-modal)] flex items-center justify-center bg-[var(--velox-scrim)] backdrop-blur-[18px] backdrop-saturate-[1.35] p-4 animate-velox-fade-in"
      {...(closeOnBackdrop ? backdrop : {})}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        className={`velox-glass relative flex flex-col w-full ${WIDTH[width]} max-h-[min(86vh,calc(100vh-32px))] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] rounded-[20px] shadow-[var(--velox-shadow-modal)] overflow-hidden outline-none animate-velox-pop-in ${className}`}
      >
        <header className="shrink-0 flex items-start gap-3 px-5 py-3.5 border-b border-[var(--velox-border-subtle)]">
          {icon && (
            <span className="mt-[2px] shrink-0 flex items-center text-[var(--velox-accent-soft)] [&>svg]:w-4 [&>svg]:h-4">
              {icon}
            </span>
          )}
          <div className="flex-1 min-w-0">
            <h2
              id={labelId}
              className="text-[length:var(--velox-text-lg)] font-semibold leading-tight text-[var(--velox-ink)] truncate"
            >
              {title}
            </h2>
            {subtitle && (
              <p
                title={subtitleTitle}
                className="mt-0.5 text-[length:var(--velox-text-sm)] leading-snug text-[var(--velox-ink-muted)] line-clamp-2"
              >
                {subtitle}
              </p>
            )}
          </div>
          {headerActions && <div className="shrink-0 flex items-center gap-1.5">{headerActions}</div>}
          <IconButton label={t("common.close")} onClick={onClose} className="-mr-1.5 -mt-0.5">
            <X className="w-4 h-4" />
          </IconButton>
        </header>

        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={bodyRef}
            data-more-above={edges.top || undefined}
            data-more-below={edges.bottom || undefined}
            className={`velox-scroll-fade flex-1 min-h-0 overflow-y-auto ${padded ? "p-5" : ""} ${bodyClassName}`}
          >
            {children}
          </div>
        </div>

        {footer && (
          <footer className="shrink-0 flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--velox-border-subtle)] bg-[var(--velox-tint-subtle)]">
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
}
