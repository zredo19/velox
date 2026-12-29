/** Finds where Claude Code's status line ends, to write the session's progress after it. */

/** A row of the screen, one string per cell: "" for an empty cell or the tail of a wide one. */
export type CellRow = readonly string[];

export interface FooterSpot {
  row: number;
  /** First free cell after the status line, and how many are free from there. */
  col: number;
  width: number;
}

export interface Footer {
  /** Bottom border of the input box. */
  borderRow: number;
  /** `null` when the status line is not there or leaves no room. */
  spot: FooterSpot | null;
}

const BORDER = /^\s*─{8,}/;
/** Mode lines: `⏵⏵ bypass permissions on`, `⏸ plan mode on`, `? for shortcuts`. */
const MODE_LINE = /^\s*(?:⏵⏵|⏸|\? for shortcuts)/;
/** More rows than this under the input box are a menu or a question, not a status line. */
const MAX_FOOTER_ROWS = 2;
/** Blank cells that separate the status line from what Claude aligns to the right. */
const GAP = 3;
/** Less room than this shows nothing useful. */
const MIN_WIDTH = 14;

const isBlank = (cell: string | undefined) => !cell || cell === " ";
const textOf = (row: CellRow) => row.map((cell) => cell || " ").join("");

/** `rows` are the last ones of the screen, top to bottom, each with one entry per column. */
export function findFooter(rows: readonly CellRow[]): Footer | null {
  const texts = rows.map(textOf);
  const borderRow = texts.map((text) => BORDER.test(text)).lastIndexOf(true);
  if (borderRow < 0) return null;
  const below = texts.flatMap((text, row) => (row > borderRow && text.trim() ? [row] : []));
  const row =
    below.filter((r) => MODE_LINE.test(texts[r])).at(-1) ??
    (below.length <= MAX_FOOTER_ROWS ? below.at(-1) : undefined);
  if (row === undefined) return { borderRow, spot: null };

  const cells = rows[row];
  let end = cells.findIndex((cell) => !isBlank(cell));
  let blanks = 0;
  let next = cells.length;
  for (let col = end; col < cells.length; col++) {
    if (isBlank(cells[col])) {
      blanks += 1;
      continue;
    }
    if (blanks >= GAP) {
      next = col;
      break;
    }
    blanks = 0;
    end = col;
  }
  // One blank after the text, and two before what comes next.
  const col = end + 2;
  const width = (next === cells.length ? next : next - 2) - col;
  return { borderRow, spot: width >= MIN_WIDTH ? { row, col, width } : null };
}
