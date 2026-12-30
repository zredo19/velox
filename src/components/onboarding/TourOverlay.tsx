import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useT } from "../../i18n";
import {
  TOUR_STEPS,
  clampTourStepIndex,
  computeTourPlacement,
  markTourCompleted,
  resolveActiveTourSteps,
  type ResolvedTourStep,
  type TourPlacement,
  type TourSide,
  type TourTargetProbe,
} from "../../lib/tourState";

export interface TourOverlayProps {
  open: boolean;
  onClose: () => void;
}

const DEFAULT_BUBBLE_SIZE = { width: 292, height: 128 };
const RING_PAD = 4;

function isElementHidden(el: Element): boolean {
  if (el.closest('[aria-hidden="true"]')) return true;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return true;
  if (Number.parseFloat(style.opacity || "1") === 0) return true;
  return false;
}

function probeSelector(selector: string): TourTargetProbe | null {
  const el = document.querySelector(selector);
  if (!el) return null;
  if (isElementHidden(el)) return { rect: null, hidden: true };
  const r = el.getBoundingClientRect();
  return {
    rect: { top: r.top, left: r.left, width: r.width, height: r.height, right: r.right, bottom: r.bottom },
    hidden: false,
  };
}

function arrowStyle(side: TourSide, offset: number): React.CSSProperties {
  const base: React.CSSProperties = {
    position: "absolute",
    width: 10,
    height: 10,
    transform: "rotate(45deg)",
  };
  if (side === "right") {
    return { ...base, left: -5, top: offset - 5, borderLeft: "1px solid", borderBottom: "1px solid" };
  }
  if (side === "left") {
    return { ...base, right: -5, top: offset - 5, borderRight: "1px solid", borderTop: "1px solid" };
  }
  if (side === "bottom") {
    return { ...base, top: -5, left: offset - 5, borderLeft: "1px solid", borderTop: "1px solid" };
  }
  return { ...base, bottom: -5, left: offset - 5, borderRight: "1px solid", borderBottom: "1px solid" };
}

/**
 * Lightweight, lazy-loaded coach-mark tour that points at real UI elements one at a time.
 * Skips missing/hidden targets automatically and closes cleanly on Skip, Finish, or Esc.
 */
export function TourOverlay({ open, onClose }: TourOverlayProps) {
  const t = useT();
  const titleId = useId();
  const bodyId = useId();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [resolved, setResolved] = useState<ResolvedTourStep[]>([]);
  const [placement, setPlacement] = useState<TourPlacement | null>(null);

  const finish = useCallback(() => {
    markTourCompleted();
    onClose();
  }, [onClose]);

  const measureSteps = useCallback(() => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const next = resolveActiveTourSteps(TOUR_STEPS, probeSelector, viewport);
    setResolved(next);
    setStepIndex((prev) => clampTourStepIndex(prev, next.length));
  }, []);

  // Capture focus on open and restore it on close.
  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    setStepIndex(0);
    measureSteps();
    const raf = window.requestAnimationFrame(() => {
      cardRef.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(raf);
      const prev = prevFocusRef.current;
      if (prev && document.contains(prev)) prev.focus({ preventScroll: true });
    };
  }, [open, measureSteps]);

  // If no valid UI targets exist at all, close gracefully instead of pointing at nothing.
  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const next = resolveActiveTourSteps(TOUR_STEPS, probeSelector, viewport);
      if (next.length === 0) {
        finish();
      } else {
        setResolved(next);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, finish]);

  // Recompute target rects on resize or scroll (debounced via rAF).
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        measureSteps();
      });
    };
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [open, measureSteps]);

  const current = resolved[clampTourStepIndex(stepIndex, resolved.length)] ?? null;
  const total = resolved.length;
  const safeIndex = clampTourStepIndex(stepIndex, total);
  const isFirst = safeIndex === 0;
  const isLast = safeIndex >= total - 1;

  // Measure bubble size after render and position it with its arrow pointing at the target.
  useLayoutEffect(() => {
    if (!open || !current) {
      setPlacement(null);
      return;
    }
    const card = cardRef.current;
    const bubble = card
      ? { width: card.offsetWidth || DEFAULT_BUBBLE_SIZE.width, height: card.offsetHeight || DEFAULT_BUBBLE_SIZE.height }
      : DEFAULT_BUBBLE_SIZE;
    setPlacement(
      computeTourPlacement({
        target: current.rect,
        bubble,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        preferredSide: current.step.preferredSide,
      }),
    );
  }, [open, current]);

  // Esc skips the tour from anywhere. Arrow keys step when focus is inside the bubble.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish();
      } else if (e.key === "ArrowRight" && cardRef.current?.contains(document.activeElement)) {
        e.preventDefault();
        if (isLast) finish();
        else setStepIndex((i) => clampTourStepIndex(i + 1, total));
      } else if (e.key === "ArrowLeft" && cardRef.current?.contains(document.activeElement)) {
        e.preventDefault();
        setStepIndex((i) => clampTourStepIndex(i - 1, total));
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, finish, isLast, total]);

  if (!open || !current) return null;

  const targetRect = current.rect;
  const stepId = current.step.id;
  const effectivePlacement = placement ?? {
    top: 16,
    left: 16,
    side: current.step.preferredSide,
    arrowOffset: 24,
  };

  return (
    <div className="fixed inset-0 z-[var(--velox-z-popover)] pointer-events-none">
      {/* Subtle highlight ring around the active UI target */}
      <div
        aria-hidden="true"
        className="fixed rounded-[10px] border-2 border-[var(--velox-accent)] shadow-[0_0_0_4px_color-mix(in_srgb,var(--velox-accent)_18%,transparent)] transition-[top,left,width,height] duration-[var(--velox-dur-base)] ease-[var(--velox-ease-out)] motion-reduce:transition-none"
        style={{
          top: Math.max(0, targetRect.top - RING_PAD),
          left: Math.max(0, targetRect.left - RING_PAD),
          width: targetRect.width + RING_PAD * 2,
          height: targetRect.height + RING_PAD * 2,
        }}
      />

      {/* Coach-mark bubble */}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className="velox-glass pointer-events-auto fixed w-[292px] max-w-[calc(100vw-24px)] rounded-[var(--velox-radius-lg)] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] p-3.5 text-[var(--velox-ink)] transition-[top,left] duration-[var(--velox-dur-base)] ease-[var(--velox-ease-out)] motion-reduce:transition-none animate-velox-pop-in motion-reduce:animate-none focus:outline-none"
        style={{
          top: effectivePlacement.top,
          left: effectivePlacement.left,
        }}
      >
        <span
          aria-hidden="true"
          className="bg-[var(--velox-modal-bg)] border-[var(--velox-border-strong)]"
          style={arrowStyle(effectivePlacement.side, effectivePlacement.arrowOffset)}
        />

        <div className="flex items-start justify-between gap-2">
          <h2
            id={titleId}
            className="text-[length:var(--velox-text-md)] font-semibold tracking-[-0.01em] text-[var(--velox-ink)]"
          >
            {t(`tour.step.${stepId}.title`)}
          </h2>
          <span className="shrink-0 text-[length:var(--velox-text-xs)] font-mono tabular-nums text-[var(--velox-ink-muted)]">
            {t("tour.counter", { current: safeIndex + 1, total })}
          </span>
        </div>

        <p
          id={bodyId}
          className="mt-1 text-[length:var(--velox-text-sm)] leading-relaxed text-[var(--velox-ink-secondary)]"
        >
          {t(`tour.step.${stepId}.body`)}
        </p>

        <div className="mt-3 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={finish}
            className="h-7 px-2 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            {t("tour.skip")}
          </button>

          <div className="flex items-center gap-1.5">
            {!isFirst && (
              <button
                type="button"
                onClick={() => setStepIndex((i) => clampTourStepIndex(i - 1, total))}
                className="h-7 px-2.5 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3 h-3" aria-hidden="true" />
                <span>{t("tour.back")}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (isLast) finish();
                else setStepIndex((i) => clampTourStepIndex(i + 1, total));
              }}
              className="h-7 px-3 rounded-[var(--velox-radius-sm)] bg-[var(--velox-accent)] hover:brightness-110 active:scale-[0.98] text-[var(--velox-accent-fg)] text-[length:var(--velox-text-xs)] font-semibold inline-flex items-center gap-1 transition-all motion-reduce:transition-none cursor-pointer"
            >
              <span>{isLast ? t("tour.done") : t("tour.next")}</span>
              {!isLast && <ArrowRight className="w-3 h-3" aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
