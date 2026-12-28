import { useLayoutEffect, useRef } from "react";

const SLIDE_MS = 380;

/**
 * Keeps the one selection pill of the sidebar under the open session's row.
 * - Another session is opened: the pill slides to it (a CSS transition, so it can be redirected
 *   half way).
 * - The list itself moves (a folder opens, rows are reordered): it jumps along with its row.
 */
export function useSelectionPill(
  listRef: React.RefObject<HTMLElement | null>,
  pillRef: React.RefObject<HTMLElement | null>,
  findRow: (id: string) => HTMLElement | null,
  activeId: string | null,
) {
  const shownId = useRef<string | null>(null);
  const slideUntil = useRef(0);
  const placed = useRef("");

  // On every render: any of them may have moved the rows.
  useLayoutEffect(() => {
    const list = listRef.current;
    const pill = pillRef.current;
    if (!list || !pill) return;
    const row = activeId ? findRow(activeId) : null;

    const place = () => {
      if (!row) {
        // Out of the way too: a hidden box still counts towards the list's scroll height.
        pill.removeAttribute("style");
        pill.removeAttribute("data-slide");
        placed.current = "";
        shownId.current = null;
        return;
      }
      // Offsets, not client rects: a row being pressed is slightly scaled down.
      let x = 0;
      let y = 0;
      for (let el: HTMLElement | null = row; el && el !== list; el = el.offsetParent as HTMLElement | null) {
        x += el.offsetLeft;
        y += el.offsetTop;
      }
      const now = performance.now();
      if (shownId.current !== activeId) {
        slideUntil.current = shownId.current === null ? 0 : now + SLIDE_MS;
        shownId.current = activeId;
      }
      const next = `${x},${y},${row.offsetWidth},${row.offsetHeight}`;
      pill.style.opacity = "1";
      if (placed.current === next) return;
      placed.current = next;
      pill.toggleAttribute("data-slide", now < slideUntil.current);
      pill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      pill.style.width = `${row.offsetWidth}px`;
      pill.style.height = `${row.offsetHeight}px`;
    };

    place();
    if (!row) return;
    // The scrollbar comes and goes without a render.
    const observer = new ResizeObserver(place);
    observer.observe(row);
    return () => observer.disconnect();
  });
}
