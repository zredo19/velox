import assert from "node:assert/strict";
import test from "node:test";
import { findFooter } from "../src/lib/claudeFooter.ts";

const COLS = 80;
const screen = (...lines: string[]) => lines.map((line) => [...line.padEnd(COLS)]);
const border = "─".repeat(COLS);

test("the progress goes right after Claude's status line", () => {
  const line = "  ⏵⏵ bypass permissions on · 1 shell";
  const footer = findFooter(screen("text", border, "❯ ", border, line));
  assert.deepEqual(footer, {
    borderRow: 3,
    spot: { row: 4, col: line.length + 1, width: COLS - line.length - 1 },
  });
});

test("it stops before what Claude aligns to the right", () => {
  const line = "  ⏸ plan mode on".padEnd(60) + "42% context left";
  const { spot } = findFooter(screen(border, "❯ ", border, line))!;
  assert.deepEqual(spot, { row: 3, col: 17, width: 41 });
});

test("a status line of the user above the mode line is left alone", () => {
  const footer = findFooter(screen(border, "❯ ", border, "  Opus · main", "  ? for shortcuts"));
  assert.equal(footer?.spot?.row, 4);
});

test("no room, a menu or no input box give no spot", () => {
  const long = `  ⏵⏵ ${"x".repeat(COLS - 10)}`;
  assert.equal(findFooter(screen(border, "❯ ", border, long))?.spot, null);
  assert.equal(findFooter(screen(border, "❯ /", border, "  /a", "  /b", "  /c"))?.spot, null);
  assert.equal(findFooter(screen(border, "❯ ", border))?.spot, null);
  assert.equal(findFooter(screen("plain output", "more")), null);
});
