import { useEffect, useState } from "react";
import type { Terminal } from "@xterm/xterm";
import { findFooter, type CellRow } from "./claudeFooter";

/** Pixels, relative to the box that holds the terminal. */
export interface OverlaySpot {
  /** Right after the status line; otherwise it goes to the right edge. */
  inline: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Rows read above the last one with text; a menu under the input box takes some of them. */
const SCANNED_ROWS = 16;
const REFRESH_MS = 60;
/** Claude redraws its status line often: it must be gone for this long before the text moves. */
const MISSING_MS = 400;

/** Last row of the screen with text: a new session does not fill the screen yet. */
function lastTextRow(term: Terminal): number {
  const buffer = term.buffer.active;
  let row = term.rows - 1;
  while (row > 0 && !buffer.getLine(buffer.baseY + row)?.translateToString(true).trim()) row -= 1;
  return row;
}

function readRows(term: Terminal, first: number, last: number): CellRow[] {
  const buffer = term.buffer.active;
  const cell = buffer.getNullCell();
  const rows: CellRow[] = [];
  for (let row = first; row <= last; row++) {
    const line = buffer.getLine(buffer.baseY + row);
    rows.push(
      Array.from({ length: term.cols }, (_, col) => {
        const read = line?.getCell(col, cell);
        // The second half of a wide character is not free.
        return read ? (read.getWidth() === 0 ? "\u2060" : read.getChars()) : "";
      }),
    );
  }
  return rows;
}

/** `settled` is false while the status line is missing, which may only be a redraw. */
function measure(term: Terminal): { spot: OverlaySpot; settled: boolean } | null {
  const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
  if (!screen || screen.clientHeight === 0) return null;
  const height = screen.clientHeight / term.rows;
  const cellWidth = screen.clientWidth / term.cols;
  // Offsets, not client rects: the HUD may scale the terminal.
  let x = 0;
  let y = 0;
  const box = term.element!.closest("[data-terminal-box]");
  for (let el: HTMLElement | null = screen; el && el !== box; el = el.offsetParent as HTMLElement | null) {
    x += el.offsetLeft;
    y += el.offsetTop;
  }

  const buffer = term.buffer.active;
  const last = lastTextRow(term);
  const first = Math.max(0, last - SCANNED_ROWS + 1);
  const scrolled = buffer.baseY - buffer.viewportY;
  const footer = findFooter(readRows(term, first, last));
  const at = (row: number) => y + (first + row + scrolled) * height;
  const isOnScreen = (row: number) => first + row + scrolled < term.rows;

  if (footer?.spot && isOnScreen(footer.spot.row)) {
    const { row, col, width } = footer.spot;
    return {
      spot: {
        inline: true,
        left: x + col * cellWidth,
        top: at(row),
        width: width * cellWidth,
        height,
      },
      settled: true,
    };
  }
  // Without room it sits on the border of the input box, where it covers no text.
  const top =
    footer && isOnScreen(footer.borderRow) ? at(footer.borderRow) : y + (term.rows - 1) * height;
  return { spot: { inline: false, left: 0, top, width: 0, height }, settled: scrolled > 0 };
}

/** Follows the agent's status line while `enabled`. */
export function useFooterSpot(term: Terminal, enabled: boolean): OverlaySpot | null {
  const [spot, setSpot] = useState<OverlaySpot | null>(null);

  useEffect(() => {
    if (!enabled) {
      setSpot(null);
      return;
    }
    let timer = 0;
    let missingSince = 0;
    let shown = "";
    const update = () => {
      timer = 0;
      const found = measure(term);
      if (!found) return;
      if (found.settled) missingSince = 0;
      else {
        missingSince ||= performance.now();
        const left = missingSince + MISSING_MS - performance.now();
        if (left > 0) {
          timer = window.setTimeout(update, left);
          return;
        }
      }
      const key = JSON.stringify(found.spot);
      if (key === shown) return;
      shown = key;
      setSpot(found.spot);
    };
    const schedule = () => {
      if (!timer) timer = window.setTimeout(update, REFRESH_MS);
    };
    update();
    // Covers output, scrolling and resizing.
    const rendered = term.onRender(schedule);
    return () => {
      rendered.dispose();
      window.clearTimeout(timer);
    };
  }, [term, enabled]);

  return spot;
}
