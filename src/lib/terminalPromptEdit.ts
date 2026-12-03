import type { Terminal, IBufferCell, IBufferLine } from "@xterm/xterm";
import type { AgentKind } from "../types/ipc";

const HORIZONTAL_RULE_RE = /^\s*[─━═]{8,}/;
const BOX_TOP_BORDER_RE = /^\s*[╭┌][─━]{6,}[╮┐]\s*$/;
const BOX_BOTTOM_BORDER_RE = /^\s*[╰└][─━]{6,}[╯┘]\s*$/;
const BOXED_PROMPT_PREFIX_RE = /^(\s*[>❯›]\s)/;
const NUMBERED_CHOICE_RE = /^\s*[>❯›]\s*\d+\.\s/;
const SHELL_PROMPT_PREFIX_RE =
  /^((?:PS\s+[^\r\n>]*>\s|\s*[>❯›$#%]\s|[^\r\n]{1,72}?[$#%❯›>]\s))/;
const MENU_FOOTER_RE =
  /(?:enter to (?:select|confirm)|to navigate|tab to amend|space to toggle)/i;

const WRITE_PARSED_TIMEOUT_MS = 75;
const MAX_MULTI_DELETE_PASSES = 6;
const MAX_SYNTHETIC_STEPS = 4096;

export interface PromptLine {
  /** Absolute buffer row index (0-based). */
  bufY: number;
  /** First editable column on this row (0-based). */
  contentStartCol: number;
  /** Column immediately after the last editable character on this row (0-based, >= contentStartCol). */
  contentEndCol: number;
}

export interface PromptRegion {
  kind: "boxed" | "shell";
  lines: PromptLine[];
  cursorBufY: number;
  cursorCol: number;
}

interface XtermCoreCursorState {
  coreService?: {
    isCursorHidden?: boolean;
  };
}

function isCursorHidden(term: Terminal): boolean {
  const core = (term as unknown as { _core?: XtermCoreCursorState })._core;
  return Boolean(core?.coreService?.isCursorHidden);
}

function getLineTrimmedEnd(
  line: IBufferLine,
  startCol: number,
  maxCol: number,
  scratch: IBufferCell,
): number {
  let endCol = startCol;
  const limit = Math.min(line.length, maxCol);
  for (let col = startCol; col < limit; col += 1) {
    const cell = line.getCell(col, scratch);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue;
    const ch = cell.getChars();
    if (ch && ch !== " ") {
      endCol = col + width;
    }
  }
  return endCol;
}

/**
 * Counts character steps (cells with width > 0) in `[fromCol, toCol)` on a buffer line.
 */
export function countCellSteps(
  line: IBufferLine,
  fromCol: number,
  toCol: number,
): number {
  const lo = Math.max(0, Math.min(fromCol, toCol));
  const hi = Math.max(lo, Math.min(line.length, Math.max(fromCol, toCol)));
  if (lo >= hi) return 0;
  let steps = 0;
  const scratch = line.getCell(lo);
  for (let col = lo; col < hi; col += 1) {
    const cell = scratch ? line.getCell(col, scratch) : line.getCell(col);
    if (!cell) {
      steps += 1;
      continue;
    }
    const width = cell.getWidth();
    if (width > 0) steps += 1;
  }
  return steps;
}

function arrowSequence(
  dir: "up" | "down" | "left" | "right",
  applicationCursorKeys: boolean,
): string {
  const prefix = applicationCursorKeys ? "\x1bO" : "\x1b[";
  switch (dir) {
    case "up":
      return `${prefix}A`;
    case "down":
      return `${prefix}B`;
    case "right":
      return `${prefix}C`;
    case "left":
      return `${prefix}D`;
  }
}

function isRuleLine(text: string): boolean {
  return (
    HORIZONTAL_RULE_RE.test(text) ||
    BOX_TOP_BORDER_RE.test(text) ||
    BOX_BOTTOM_BORDER_RE.test(text)
  );
}

function isPlaceholderPromptLine(
  line: IBufferLine,
  contentStartCol: number,
  contentEndCol: number,
  cursorCol: number,
): boolean {
  if (contentEndCol <= contentStartCol || cursorCol !== contentStartCol) return false;
  const scratch = line.getCell(contentStartCol);
  if (!scratch) return false;
  let sawChar = false;
  for (let col = contentStartCol; col < contentEndCol; col += 1) {
    const cell = line.getCell(col, scratch);
    if (!cell || cell.getWidth() === 0) continue;
    const ch = cell.getChars();
    if (!ch || ch === " ") continue;
    sawChar = true;
    // Skip the cursor cell itself (virtual cursor often inverts the first placeholder char).
    if (col === cursorCol && cell.isInverse() !== 0) continue;
    if (cell.isDim() === 0) return false;
  }
  return sawChar;
}

function findUniqueInverseCursor(
  term: Terminal,
  startY: number,
  endY: number,
  minColForRow: (bufY: number) => number,
  maxCol: number,
): { bufY: number; col: number } | null {
  const buffer = term.buffer.active;
  let found: { bufY: number; col: number } | null = null;
  let count = 0;

  for (let y = startY; y <= endY; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    const minCol = minColForRow(y);
    const limit = Math.min(line.length, maxCol);
    const scratch = line.getCell(0);
    for (let col = minCol; col < limit; col += 1) {
      const cell = scratch ? line.getCell(col, scratch) : line.getCell(col);
      if (!cell || cell.getWidth() === 0) continue;
      if (cell.isInverse() !== 0) {
        count += 1;
        if (count > 1) return null; // Selection highlight or highlighted menu row, not a single cursor.
        found = { bufY: y, col };
      }
    }
  }
  return count === 1 ? found : null;
}

function detectBoxedPrompt(term: Terminal, agentKind: AgentKind): PromptRegion | null {
  const buffer = term.buffer.active;
  const baseY = buffer.baseY;
  const endScreenY = Math.min(buffer.length - 1, baseY + term.rows - 1);

  const ruleRows: number[] = [];
  const rowTexts = new Map<number, string>();
  for (let y = baseY; y <= endScreenY; y += 1) {
    const text = buffer.getLine(y)?.translateToString(true) ?? "";
    rowTexts.set(y, text);
    if (isRuleLine(text)) ruleRows.push(y);
  }
  if (ruleRows.length < 2) return null;

  const hidden = isCursorHidden(term);
  const hwCursorY = baseY + buffer.cursorY;
  const hwCursorX = buffer.cursorX;

  // Scan bottom-up so an extra horizontal rule below/above does not mask the active prompt box.
  for (let r = ruleRows.length - 2; r >= 0; r -= 1) {
    const topRule = ruleRows[r];
    const bottomRule = ruleRows[r + 1];
    if (bottomRule - topRule <= 1 || bottomRule - topRule > 30) continue;

    // Exclude confirmation / selection menus whose footer advertises arrow-key navigation.
    let footerText = "";
    for (let fy = bottomRule + 1; fy <= Math.min(endScreenY, bottomRule + 4); fy += 1) {
      footerText += `${rowTexts.get(fy) ?? ""}\n`;
    }
    if (MENU_FOOTER_RE.test(footerText)) continue;

    // Detect optional box frame characters `│ ... │` on every row in the box.
    let leftInset = 0;
    let rightLimit = term.cols;
    let allFramed = true;
    for (let y = topRule + 1; y < bottomRule; y += 1) {
      const t = rowTexts.get(y) ?? "";
      if (!/^\s*│/.test(t)) {
        allFramed = false;
        break;
      }
    }
    if (allFramed) {
      const firstT = rowTexts.get(topRule + 1) ?? "";
      const leftIdx = firstT.indexOf("│");
      leftInset = leftIdx + 1;
      const lastBar = firstT.lastIndexOf("│");
      if (lastBar > leftIdx) rightLimit = lastBar;
    }

    // Find the first row inside the box starting with `> `, `❯ `, or `› `.
    let promptFirstRow = -1;
    let promptPrefixWidth = 0;
    for (let y = topRule + 1; y < bottomRule; y += 1) {
      const raw = (rowTexts.get(y) ?? "").slice(leftInset, rightLimit);
      if (!raw.trim()) continue;
      if (NUMBERED_CHOICE_RE.test(raw)) {
        promptFirstRow = -1;
        break;
      }
      const m = raw.match(BOXED_PROMPT_PREFIX_RE);
      if (m) {
        promptFirstRow = y;
        promptPrefixWidth = m[1].length;
      }
      break;
    }
    if (promptFirstRow === -1) continue;

    const firstStartCol = leftInset + promptPrefixWidth;

    // Determine whether continuation rows carry an indented gutter (Claude Code: always 2 spaces;
    // Antigravity Bubble Tea: indented on hard-aligned wraps, col 0 on full-width wraps).
    let continuationStartCol = leftInset + promptPrefixWidth;
    if (agentKind !== "claude") {
      for (let y = promptFirstRow + 1; y < bottomRule; y += 1) {
        const raw = (rowTexts.get(y) ?? "").slice(leftInset, rightLimit);
        if (!raw.trim()) continue;
        const leadingSpaces = raw.match(/^ */)?.[0].length ?? 0;
        if (leadingSpaces < promptPrefixWidth) {
          continuationStartCol = leftInset;
          break;
        }
      }
      if (!hidden && hwCursorY > promptFirstRow && hwCursorY < bottomRule && hwCursorX < continuationStartCol) {
        continuationStartCol = leftInset;
      }
    }

    const startColForRow = (y: number) => (y === promptFirstRow ? firstStartCol : continuationStartCol);

    // Locate the live cursor inside this box: hardware cursor first, then unique inverse cell.
    let cursorBufY = -1;
    let cursorCol = -1;
    if (
      !hidden &&
      hwCursorY >= promptFirstRow &&
      hwCursorY < bottomRule &&
      hwCursorX >= startColForRow(hwCursorY) &&
      hwCursorX <= rightLimit
    ) {
      cursorBufY = hwCursorY;
      cursorCol = hwCursorX;
    } else {
      const inv = findUniqueInverseCursor(
        term,
        promptFirstRow,
        bottomRule - 1,
        startColForRow,
        rightLimit,
      );
      if (inv) {
        cursorBufY = inv.bufY;
        cursorCol = inv.col;
      }
    }

    if (cursorBufY === -1) continue;

    // Trim trailing completely blank lines below both text and cursor.
    let promptLastRow = Math.max(promptFirstRow, cursorBufY);
    for (let y = bottomRule - 1; y > promptLastRow; y -= 1) {
      const raw = (rowTexts.get(y) ?? "").slice(startColForRow(y), rightLimit);
      if (raw.trim().length > 0) {
        promptLastRow = y;
        break;
      }
    }

    const lines: PromptLine[] = [];
    for (let y = promptFirstRow; y <= promptLastRow; y += 1) {
      const line = buffer.getLine(y);
      if (!line) continue;
      const contentStartCol = startColForRow(y);
      const scratch = line.getCell(0);
      let contentEndCol = scratch
        ? getLineTrimmedEnd(line, contentStartCol, rightLimit, scratch)
        : contentStartCol;

      if (
        y === promptFirstRow &&
        promptLastRow === promptFirstRow &&
        isPlaceholderPromptLine(line, contentStartCol, contentEndCol, cursorCol)
      ) {
        contentEndCol = contentStartCol;
      }

      if (y === cursorBufY) {
        contentEndCol = Math.max(contentEndCol, Math.min(cursorCol, rightLimit));
      }

      lines.push({ bufY: y, contentStartCol, contentEndCol });
    }

    if (lines.length === 0) continue;

    return {
      kind: "boxed",
      lines,
      cursorBufY,
      cursorCol,
    };
  }

  return null;
}

function detectShellPrompt(term: Terminal): PromptRegion | null {
  if (isCursorHidden(term)) return null;
  const buffer = term.buffer.active;
  const cursorBufY = buffer.baseY + buffer.cursorY;
  const cursorCol = buffer.cursorX;
  const cursorLine = buffer.getLine(cursorBufY);
  if (!cursorLine) return null;

  // Walk up across soft-wrapped continuation rows to the start of the logical shell line.
  let startY = cursorBufY;
  while (startY > buffer.baseY && buffer.getLine(startY)?.isWrapped) {
    startY -= 1;
  }
  let endY = cursorBufY;
  while (endY + 1 < buffer.length && buffer.getLine(endY + 1)?.isWrapped) {
    endY += 1;
  }

  const firstLine = buffer.getLine(startY);
  if (!firstLine) return null;
  const firstText = firstLine.translateToString(true);
  if (NUMBERED_CHOICE_RE.test(firstText)) return null;
  const match = firstText.match(SHELL_PROMPT_PREFIX_RE);
  if (!match || !match[1]) return null;

  // Never treat an interactive confirmation/selection dialog as a shell prompt.
  const endScreenY = Math.min(buffer.length - 1, buffer.baseY + term.rows - 1);
  for (let y = Math.max(buffer.baseY, endY + 1); y <= Math.min(endScreenY, endY + 5); y += 1) {
    const t = buffer.getLine(y)?.translateToString(true) ?? "";
    if (MENU_FOOTER_RE.test(t)) return null;
  }

  const prefixLen = match[1].length;
  if (startY === cursorBufY && cursorCol < prefixLen) return null;

  const lines: PromptLine[] = [];
  for (let y = startY; y <= endY; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    const contentStartCol = y === startY ? prefixLen : 0;
    const scratch = line.getCell(0);
    let contentEndCol = scratch
      ? getLineTrimmedEnd(line, contentStartCol, term.cols, scratch)
      : contentStartCol;
    if (y === cursorBufY) {
      contentEndCol = Math.max(contentEndCol, Math.min(cursorCol, term.cols));
    }
    lines.push({ bufY: y, contentStartCol, contentEndCol });
  }

  if (lines.length === 0) return null;
  return {
    kind: "shell",
    lines,
    cursorBufY,
    cursorCol,
  };
}

/**
 * Locates the active editable prompt region on the normal terminal buffer, if any.
 * Returns `null` on alternate screens (vim/htop), selection menus, or when no live prompt cursor exists.
 */
export function findEditablePrompt(
  term: Terminal,
  agentKind: AgentKind,
): PromptRegion | null {
  const buffer = term.buffer.active;
  if (buffer.type !== "normal") return null;

  const boxed = detectBoxedPrompt(term, agentKind);
  if (boxed) return boxed;

  return detectShellPrompt(term);
}

function waitForWriteParsed(term: Terminal, timeoutMs = WRITE_PARSED_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sub: { dispose: () => void } | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      sub?.dispose();
      resolve();
    };
    sub = term.onWriteParsed(() => {
      // Wait one micro-tick so consecutive chunks in the same frame settle before re-reading.
      globalThis.clearTimeout(timer);
      timer = globalThis.setTimeout(finish, 14);
    });
    timer = globalThis.setTimeout(finish, timeoutMs);
  });
}

function countLinearDelta(
  term: Terminal,
  prompt: PromptRegion,
  fromY: number,
  fromCol: number,
  toY: number,
  toCol: number,
): number {
  const buffer = term.buffer.active;
  if (fromY === toY) {
    const line = buffer.getLine(fromY);
    if (!line) return 0;
    const steps = countCellSteps(line, fromCol, toCol);
    return toCol >= fromCol ? steps : -steps;
  }

  const forward = toY > fromY;
  const startY = forward ? fromY : toY;
  const startCol = forward ? fromCol : toCol;
  const endY = forward ? toY : fromY;
  const endCol = forward ? toCol : fromCol;

  let total = 0;
  for (const pl of prompt.lines) {
    if (pl.bufY < startY || pl.bufY > endY) continue;
    const line = buffer.getLine(pl.bufY);
    if (!line) continue;
    const segStart = pl.bufY === startY ? startCol : pl.contentStartCol;
    const segEnd = pl.bufY === endY ? endCol : pl.contentEndCol;
    total += countCellSteps(line, segStart, segEnd);
  }
  return forward ? total : -total;
}

/**
 * Moves the prompt cursor to `(targetBufY, targetCol)` when the click lands inside the active
 * editable prompt. Returns `true` if handled (synchronously or via closed-loop navigation),
 * or `false` if the click is outside the editable prompt.
 */
export function movePromptCursorToClick(
  term: Terminal,
  writePty: (data: string) => void,
  agentKind: AgentKind,
  targetBufY: number,
  targetCol: number,
  isCancelled: () => boolean,
): boolean {
  const prompt = findEditablePrompt(term, agentKind);
  if (!prompt) return false;

  const targetLine = prompt.lines.find((l) => l.bufY === targetBufY);
  if (!targetLine) return false;

  // Ignore clicks inside an empty prompt (nothing to navigate to).
  const hasAnyText = prompt.lines.some((l) => l.contentEndCol > l.contentStartCol);
  if (!hasAnyText) return false;

  const clampedCol = Math.max(
    targetLine.contentStartCol,
    Math.min(targetCol, targetLine.contentEndCol),
  );

  if (targetBufY === prompt.cursorBufY && clampedCol === prompt.cursorCol) {
    return true;
  }

  void navigateCursorAsync(
    term,
    writePty,
    agentKind,
    prompt,
    targetBufY,
    clampedCol,
    isCancelled,
  );
  return true;
}

async function navigateCursorAsync(
  term: Terminal,
  writePty: (data: string) => void,
  agentKind: AgentKind,
  initialPrompt: PromptRegion,
  targetBufY: number,
  targetCol: number,
  isCancelled: () => boolean,
  trailingData = "",
): Promise<boolean> {
  const appCursor = term.modes.applicationCursorKeysMode;
  const buffer = term.buffer.active;

  // Shell lines wrap without Up/Down support (Up/Down triggers history!). Use Left/Right only.
  if (initialPrompt.kind === "shell" || targetBufY === initialPrompt.cursorBufY) {
    const delta = countLinearDelta(
      term,
      initialPrompt,
      initialPrompt.cursorBufY,
      initialPrompt.cursorCol,
      targetBufY,
      targetCol,
    );
    const steps = Math.min(MAX_SYNTHETIC_STEPS, Math.abs(delta));
    const arrows =
      steps > 0 ? arrowSequence(delta > 0 ? "right" : "left", appCursor).repeat(steps) : "";
    const payload = arrows + trailingData;
    if (payload) writePty(payload);
    return true;
  }

  // Boxed multi-line TUI: Phase 1 moves vertically within the detected box (never past bounds).
  const targetOffset = targetBufY - initialPrompt.lines[0].bufY;
  const dy = targetBufY - initialPrompt.cursorBufY;
  writePty(arrowSequence(dy > 0 ? "down" : "up", appCursor).repeat(Math.abs(dy)));

  await waitForWriteParsed(term);
  if (isCancelled()) return false;

  // Phase 2: read the real updated cursor position and adjust horizontally to exact cell.
  const updated = findEditablePrompt(term, agentKind);
  if (!updated) return false;

  const curOffset = updated.cursorBufY - updated.lines[0].bufY;
  const updatedTargetLine = updated.lines[targetOffset];
  if (!updatedTargetLine) return false;

  const clampedTargetCol = Math.max(
    updatedTargetLine.contentStartCol,
    Math.min(targetCol, updatedTargetLine.contentEndCol),
  );

  let arrows = "";
  if (curOffset === targetOffset) {
    const line = buffer.getLine(updated.cursorBufY);
    if (line) {
      const steps = Math.min(
        MAX_SYNTHETIC_STEPS,
        countCellSteps(line, updated.cursorCol, clampedTargetCol),
      );
      if (steps > 0) {
        arrows = arrowSequence(
          clampedTargetCol > updated.cursorCol ? "right" : "left",
          appCursor,
        ).repeat(steps);
      }
    }
  } else {
    // Fallback if a TUI ignored vertical arrows across a soft wrap: step linearly with Left/Right.
    const linearDelta = countLinearDelta(
      term,
      updated,
      updated.cursorBufY,
      updated.cursorCol,
      updatedTargetLine.bufY,
      clampedTargetCol,
    );
    const steps = Math.min(MAX_SYNTHETIC_STEPS, Math.abs(linearDelta));
    if (steps > 0) {
      arrows = arrowSequence(linearDelta > 0 ? "right" : "left", appCursor).repeat(steps);
    }
  }

  const payload = arrows + trailingData;
  if (payload) writePty(payload);
  return true;
}

export interface NormalizedSelection {
  startY: number;
  startCol: number;
  endY: number;
  endCol: number;
}

export function normalizeSelectionRange(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): NormalizedSelection {
  if (startY < endY || (startY === endY && startX <= endX)) {
    return { startY, startCol: startX, endY, endCol: endX };
  }
  return { startY: endY, startCol: endX, endY: startY, endCol: startX };
}

/**
 * Deletes the currently selected text inside the active editable prompt when the user presses
 * Backspace or Delete. Returns `true` if the selection belonged to the active prompt and
 * deletion was initiated, or `false` if the selection is outside the prompt (so normal
 * terminal Backspace/Delete proceeds untouched).
 */
export function tryDeletePromptSelection(
  term: Terminal,
  writePty: (data: string) => void,
  agentKind: AgentKind,
  isCancelled: () => boolean,
): boolean {
  if (!term.hasSelection()) return false;
  const pos = term.getSelectionPosition();
  if (!pos) return false;

  const prompt = findEditablePrompt(term, agentKind);
  if (!prompt || prompt.lines.length === 0) return false;

  const sel = normalizeSelectionRange(pos.start.x, pos.start.y, pos.end.x, pos.end.y);
  const firstPromptY = prompt.lines[0].bufY;
  const lastPromptY = prompt.lines[prompt.lines.length - 1].bufY;

  // Guard: never synthesize multi-delete if selection touches anything outside the prompt box.
  if (sel.startY < firstPromptY || sel.endY > lastPromptY) return false;

  const startLine = prompt.lines.find((l) => l.bufY === sel.startY);
  const endLine = prompt.lines.find((l) => l.bufY === sel.endY);
  if (!startLine || !endLine) return false;

  const clampedStartCol = Math.max(
    startLine.contentStartCol,
    Math.min(sel.startCol, startLine.contentEndCol),
  );
  const clampedEndCol = Math.max(
    endLine.contentStartCol,
    Math.min(sel.endCol, endLine.contentEndCol),
  );

  if (sel.startY === sel.endY && clampedEndCol <= clampedStartCol) return false;

  const minVisibleChars = countLinearDelta(
    term,
    prompt,
    sel.startY,
    clampedStartCol,
    sel.endY,
    clampedEndCol,
  );
  if (minVisibleChars <= 0 && sel.startY === sel.endY) return false;

  const targetLineOffset = sel.startY - firstPromptY;
  term.clearSelection();

  void deleteSelectionAsync(
    term,
    writePty,
    agentKind,
    prompt,
    targetLineOffset,
    clampedStartCol,
    sel.endY,
    clampedEndCol,
    Math.max(1, Math.min(MAX_SYNTHETIC_STEPS, minVisibleChars)),
    sel.startY === sel.endY,
    isCancelled,
  );
  return true;
}

async function deleteSelectionAsync(
  term: Terminal,
  writePty: (data: string) => void,
  agentKind: AgentKind,
  initialPrompt: PromptRegion,
  targetLineOffset: number,
  targetStartCol: number,
  endBufY: number,
  endCol: number,
  minVisibleChars: number,
  singleLine: boolean,
  isCancelled: () => boolean,
): Promise<void> {
  // Step 1 + 2 (atomic write): move cursor to selection end and immediately send bulk backspaces
  // in the same PTY write so IPC calls can never reorder arrows after backspaces.
  const moved = await navigateCursorAsync(
    term,
    writePty,
    agentKind,
    initialPrompt,
    endBufY,
    endCol,
    isCancelled,
    "\x7f".repeat(minVisibleChars),
  );
  if (!moved || isCancelled()) return;

  if (singleLine) return;

  // Step 3 (multi-line): closed-loop polish to remove any remaining line-wrap spaces or newlines,
  // stopping at the exact prompt-relative anchor `(targetLineOffset, targetStartCol)`.
  for (let pass = 0; pass < MAX_MULTI_DELETE_PASSES; pass += 1) {
    await waitForWriteParsed(term);
    if (isCancelled()) return;

    const cur = findEditablePrompt(term, agentKind);
    if (!cur || cur.lines.length === 0) return;

    const curLineOffset = cur.cursorBufY - cur.lines[0].bufY;
    const anchorLine = cur.lines[targetLineOffset];
    if (!anchorLine) return;
    const anchorCol = Math.max(anchorLine.contentStartCol, targetStartCol);

    if (curLineOffset < targetLineOffset) return;
    if (curLineOffset === targetLineOffset && cur.cursorCol <= anchorCol) return;

    let remaining: number;
    if (curLineOffset === targetLineOffset) {
      const line = term.buffer.active.getLine(cur.cursorBufY);
      remaining = line ? countCellSteps(line, anchorCol, cur.cursorCol) : 0;
    } else {
      const visibleBetween = countLinearDelta(
        term,
        cur,
        anchorLine.bufY,
        anchorCol,
        cur.cursorBufY,
        cur.cursorCol,
      );
      // At least 1 backspace to cross the newline/wrap boundary when cursor sits at column 0 of the next row.
      remaining = Math.max(1, visibleBetween);
    }

    const bounded = Math.min(MAX_SYNTHETIC_STEPS, remaining);
    if (bounded <= 0) return;
    writePty("\x7f".repeat(bounded));
  }
}
