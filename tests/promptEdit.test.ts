import assert from "node:assert/strict";
import test from "node:test";
import {
  findEditablePrompt,
  movePromptCursorToClick,
  tryDeletePromptSelection,
} from "../src/lib/terminalPromptEdit.ts";

interface FakeCell {
  ch: string;
  width: number;
  inverse: number;
  dim: number;
}

interface FakeLineSpec {
  text: string;
  isWrapped?: boolean;
  inverseCols?: number[];
  dimCols?: number[];
  wideCols?: Record<number, string>;
}

function buildFakeLine(spec: FakeLineSpec, cols: number) {
  const inverseSet = new Set(spec.inverseCols ?? []);
  const dimSet = new Set(spec.dimCols ?? []);
  const cells: FakeCell[] = [];
  let i = 0;
  let col = 0;
  while (col < cols) {
    if (spec.wideCols && spec.wideCols[col]) {
      cells.push({
        ch: spec.wideCols[col],
        width: 2,
        inverse: inverseSet.has(col) ? 1 : 0,
        dim: dimSet.has(col) ? 1 : 0,
      });
      cells.push({ ch: "", width: 0, inverse: 0, dim: 0 });
      col += 2;
      i += 1;
      continue;
    }
    const ch = i < spec.text.length ? spec.text[i] : "";
    cells.push({
      ch,
      width: 1,
      inverse: inverseSet.has(col) ? 1 : 0,
      dim: dimSet.has(col) ? 1 : 0,
    });
    col += 1;
    i += 1;
  }

  return {
    isWrapped: Boolean(spec.isWrapped),
    length: cols,
    translateToString(trimRight?: boolean) {
      const raw = cells.map((c) => (c.width === 0 ? "" : c.ch || " ")).join("");
      return trimRight ? raw.replace(/\s+$/, "") : raw;
    },
    getCell(x: number) {
      const c = cells[x];
      if (!c) return undefined;
      return {
        getChars: () => c.ch,
        getWidth: () => c.width,
        isInverse: () => c.inverse,
        isDim: () => c.dim,
      };
    },
  };
}

function makeFakeTerminal(opts: {
  lines: FakeLineSpec[];
  cols?: number;
  rows?: number;
  baseY?: number;
  viewportY?: number;
  cursorX: number;
  cursorY: number;
  cursorHidden?: boolean;
  bufferType?: "normal" | "alternate";
  applicationCursorKeysMode?: boolean;
  selection?: { start: { x: number; y: number }; end: { x: number; y: number } } | null;
}) {
  const cols = opts.cols ?? 100;
  const rows = opts.rows ?? opts.lines.length;
  const baseY = opts.baseY ?? 0;
  const viewportY = opts.viewportY ?? baseY;
  let lineSpecs = opts.lines;
  let cursorX = opts.cursorX;
  let cursorY = opts.cursorY;
  let selection = opts.selection ?? null;
  let clearedSelection = false;
  const writeParsedListeners = new Set<() => void>();

  const term = {
    cols,
    rows,
    modes: {
      applicationCursorKeysMode: Boolean(opts.applicationCursorKeysMode),
    },
    buffer: {
      active: {
        type: opts.bufferType ?? "normal",
        get baseY() {
          return baseY;
        },
        get viewportY() {
          return viewportY;
        },
        get cursorX() {
          return cursorX;
        },
        get cursorY() {
          return cursorY;
        },
        get length() {
          return lineSpecs.length;
        },
        getLine(y: number) {
          const spec = lineSpecs[y];
          return spec ? buildFakeLine(spec, cols) : undefined;
        },
      },
    },
    _core: {
      coreService: {
        isCursorHidden: Boolean(opts.cursorHidden),
      },
    },
    hasSelection: () => Boolean(selection),
    getSelectionPosition: () => selection ?? undefined,
    clearSelection: () => {
      selection = null;
      clearedSelection = true;
    },
    onWriteParsed: (cb: () => void) => {
      writeParsedListeners.add(cb);
      return {
        dispose: () => {
          writeParsedListeners.delete(cb);
        },
      };
    },
  };

  return {
    term,
    setState(next: { lines?: FakeLineSpec[]; cursorX?: number; cursorY?: number }) {
      if (next.lines) lineSpecs = next.lines;
      if (next.cursorX !== undefined) cursorX = next.cursorX;
      if (next.cursorY !== undefined) cursorY = next.cursorY;
      for (const cb of [...writeParsedListeners]) cb();
    },
    wasSelectionCleared: () => clearedSelection,
  };
}

test("findEditablePrompt detects Antigravity boxed multi-line prompt and moves cursor on click", async () => {
  const writes: string[] = [];
  const fake = makeFakeTerminal({
    lines: [
      { text: "Assistant previous message" },
      { text: "────────────────────────────────────────" },
      { text: "> hello world from velox" },
      { text: "  second line of prompt" },
      { text: "────────────────────────────────────────" },
      { text: "Gemini 4 Neon · xhigh" },
    ],
    cursorX: 10,
    cursorY: 2,
  });

  const prompt = findEditablePrompt(fake.term as never, "agy");
  assert.ok(prompt);
  assert.equal(prompt.kind, "boxed");
  assert.equal(prompt.lines.length, 2);
  assert.equal(prompt.lines[0].bufY, 2);
  assert.equal(prompt.lines[0].contentStartCol, 2);
  assert.equal(prompt.lines[1].bufY, 3);
  assert.equal(prompt.lines[1].contentStartCol, 2);

  // Clicking on old output above the rule does nothing
  assert.equal(
    movePromptCursorToClick(fake.term as never, (d) => writes.push(d), "agy", 0, 5, () => false),
    false,
  );
  assert.equal(writes.length, 0);

  // Same-row click to the left (col 10 -> col 4 = 6 Left arrows)
  assert.equal(
    movePromptCursorToClick(fake.term as never, (d) => writes.push(d), "agy", 2, 4, () => false),
    true,
  );
  assert.deepEqual(writes, ["\x1b[D".repeat(6)]);

  // Cross-row click (row 2 col 10 -> row 3 col 15): Phase 1 sends Down, Phase 2 adjusts horizontally
  writes.length = 0;
  const moved = movePromptCursorToClick(
    fake.term as never,
    (d) => {
      writes.push(d);
      if (d === "\x1b[B") {
        // Simulate Bubble Tea moving cursor down to row 3 col 10
        setTimeout(() => fake.setState({ cursorX: 10, cursorY: 3 }), 2);
      }
    },
    "agy",
    3,
    15,
    () => false,
  );
  assert.equal(moved, true);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(writes, ["\x1b[B", "\x1b[C".repeat(5)]);
});

test("findEditablePrompt detects Claude Code virtual inverse cursor and ignores selection menus", () => {
  const claude = makeFakeTerminal({
    lines: [
      { text: "────────────────────────────────────────" },
      { text: "❯ fix light mode", inverseCols: [6] },
      { text: "────────────────────────────────────────" },
    ],
    cursorX: 0,
    cursorY: 2,
    cursorHidden: true,
  });

  const prompt = findEditablePrompt(claude.term as never, "claude");
  assert.ok(prompt);
  assert.equal(prompt.cursorBufY, 1);
  assert.equal(prompt.cursorCol, 6);

  // Menu dialog with "Enter to select" footer must NOT be treated as an editable text prompt
  const menu = makeFakeTerminal({
    lines: [
      { text: "────────────────────────────────────────" },
      { text: "❯ 1. Yes, allow", inverseCols: [2] },
      { text: "  2. No" },
      { text: "────────────────────────────────────────" },
      { text: "Esc to cancel · Enter to select · ↑/↓ to navigate" },
    ],
    cursorX: 2,
    cursorY: 1,
  });
  assert.equal(findEditablePrompt(menu.term as never, "claude"), null);

  // Dim placeholder text is treated as an empty prompt (clicks ignored)
  const placeholder = makeFakeTerminal({
    lines: [
      { text: "────────────────────────────────────────" },
      { text: "❯ Type a message...", inverseCols: [2], dimCols: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18] },
      { text: "────────────────────────────────────────" },
    ],
    cursorX: 2,
    cursorY: 1,
    cursorHidden: true,
  });
  const writes: string[] = [];
  assert.equal(
    movePromptCursorToClick(placeholder.term as never, (d) => writes.push(d), "claude", 1, 10, () => false),
    false,
  );
  assert.equal(writes.length, 0);
});

test("tryDeletePromptSelection deletes single-line prompt selection atomically and ignores history selections", () => {
  const writes: string[] = [];
  const fake = makeFakeTerminal({
    lines: [
      { text: "Some output line" },
      { text: "────────────────────────────────────────" },
      { text: "> hello broken world" },
      { text: "────────────────────────────────────────" },
    ],
    cursorX: 20, // at end of "world"
    cursorY: 2,
    // Select "broken " -> cols [8, 15) on row 2
    selection: { start: { x: 8, y: 2 }, end: { x: 15, y: 2 } },
  });

  const handled = tryDeletePromptSelection(
    fake.term as never,
    (d) => writes.push(d),
    "agy",
    () => false,
  );
  assert.equal(handled, true);
  assert.equal(fake.wasSelectionCleared(), true);
  // Cursor moves left 5 (col 20 -> col 15) and sends 7 backspaces in ONE atomic write
  assert.deepEqual(writes, ["\x1b[D".repeat(5) + "\x7f".repeat(7)]);

  // Selection in old output above prompt is ignored (never deletes prompt text)
  const historySel = makeFakeTerminal({
    lines: [
      { text: "Some output line" },
      { text: "────────────────────────────────────────" },
      { text: "> keep me" },
      { text: "────────────────────────────────────────" },
    ],
    cursorX: 9,
    cursorY: 2,
    selection: { start: { x: 0, y: 0 }, end: { x: 11, y: 0 } },
  });
  const historyWrites: string[] = [];
  assert.equal(
    tryDeletePromptSelection(historySel.term as never, (d) => historyWrites.push(d), "agy", () => false),
    false,
  );
  assert.equal(historyWrites.length, 0);
});

test("tryDeletePromptSelection handles multi-line prompt selection with closed-loop wrap polish", async () => {
  const writes: string[] = [];
  let deletedWrapSpace = false;

  const fake = makeFakeTerminal({
    lines: [
      { text: "────────────────────────────────────────" },
      { text: "> alpha beta" },
      { text: "  gamma delta" },
      { text: "────────────────────────────────────────" },
    ],
    cursorX: 13, // end of "delta"
    cursorY: 2,
    // Select entire 2 lines from col 2 on row 1 to col 13 on row 2
    // Row 1 visible: "alpha beta" (10 chars), Row 2 visible: "gamma delta" (11 chars) => minVisible = 21.
    // Suppose there is 1 hidden wrap space between "beta" and "gamma" (true total = 22).
    selection: { start: { x: 2, y: 1 }, end: { x: 13, y: 2 } },
  });

  const handled = tryDeletePromptSelection(
    fake.term as never,
    (d) => {
      writes.push(d);
      if (d === "\x7f".repeat(21)) {
        // Simulate TUI collapsing 2 rows -> 1 row (box shifted down by 1 row!) with 1 leftover char "a"
        setTimeout(() => {
          fake.setState({
            lines: [
              { text: "" },
              { text: "────────────────────────────────────────" },
              { text: "> a" },
              { text: "────────────────────────────────────────" },
            ],
            cursorX: 3,
            cursorY: 2,
          });
        }, 2);
      } else if (d === "\x7f" && !deletedWrapSpace) {
        deletedWrapSpace = true;
        setTimeout(() => {
          fake.setState({
            lines: [
              { text: "" },
              { text: "────────────────────────────────────────" },
              { text: "> " },
              { text: "────────────────────────────────────────" },
            ],
            cursorX: 2,
            cursorY: 2,
          });
        }, 2);
      }
    },
    "agy",
    () => false,
  );

  assert.equal(handled, true);
  await new Promise((r) => setTimeout(r, 90));
  // First burst deleted 21 visible chars, then closed-loop pass deleted the 1 remaining char and stopped!
  assert.deepEqual(writes, ["\x7f".repeat(21), "\x7f"]);
});

test("shell wrapped prompt navigates strictly with Left/Right and never sends Up/Down", () => {
  const writes: string[] = [];
  const shell = makeFakeTerminal({
    cols: 30,
    lines: [
      { text: "PS D:\\> echo first_part_of_lin" },
      { text: "e_wrapped_here", isWrapped: true },
    ],
    cursorX: 14,
    cursorY: 1,
  });

  const prompt = findEditablePrompt(shell.term as never, "shell");
  assert.ok(prompt);
  assert.equal(prompt.kind, "shell");
  assert.equal(prompt.lines[0].contentStartCol, 8);
  assert.equal(prompt.lines[1].contentStartCol, 0);

  // Clicking on row 0 col 13 moves 17 chars on row 0 + 14 chars on row 1 = 31 Left arrows (no Up!)
  assert.equal(
    movePromptCursorToClick(shell.term as never, (d) => writes.push(d), "shell", 0, 13, () => false),
    true,
  );
  assert.deepEqual(writes, ["\x1b[D".repeat(31)]);
});

test("alternate screen buffer disables prompt editing completely", () => {
  const vim = makeFakeTerminal({
    lines: [
      { text: "────────────────────────────────────────" },
      { text: "> inside vim" },
      { text: "────────────────────────────────────────" },
    ],
    cursorX: 8,
    cursorY: 1,
    bufferType: "alternate",
    selection: { start: { x: 2, y: 1 }, end: { x: 8, y: 1 } },
  });
  assert.equal(findEditablePrompt(vim.term as never, "shell"), null);
  assert.equal(
    tryDeletePromptSelection(vim.term as never, () => {}, "shell", () => false),
    false,
  );
});
