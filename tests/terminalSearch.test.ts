import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSearchHighlightColors,
  cssColorToHex,
  getSearchCounterState,
  isValidSearchRegex,
  mixHex,
  onTerminalSearchRequest,
  requestTerminalSearch,
  SEARCH_HIGHLIGHT_LIMIT,
} from "../src/lib/terminalSearch.ts";
import { isFindInTerminalShortcut, isVeloxGlobalShortcut } from "../src/lib/shortcuts.ts";

test("cssColorToHex normalizes the colour formats getComputedStyle returns", () => {
  assert.equal(cssColorToHex("#4E8DF5"), "#4e8df5");
  assert.equal(cssColorToHex("#abc"), "#aabbcc");
  assert.equal(cssColorToHex("#11223380"), "#112233");
  assert.equal(cssColorToHex("rgb(78, 141, 245)"), "#4e8df5");
  assert.equal(cssColorToHex("rgba(255, 0, 0, 0.5)"), "#ff0000");
  assert.equal(cssColorToHex("rgb(0 128 255 / 40%)"), "#0080ff");
  assert.equal(cssColorToHex("color(srgb 1 0.5 0)"), "#ff8000");
  assert.equal(cssColorToHex("color(srgb 0 0 1 / 0.3)"), "#0000ff");
  assert.equal(cssColorToHex("transparent"), null);
  assert.equal(cssColorToHex(""), null);
  assert.equal(cssColorToHex(undefined), null);
});

test("mixHex blends by the weight of the first colour", () => {
  assert.equal(mixHex("#ffffff", "#000000", 1), "#ffffff");
  assert.equal(mixHex("#ffffff", "#000000", 0), "#000000");
  assert.equal(mixHex("#ff0000", "#0000ff", 0.5), "#800080");
  // Unparseable input leaves the first colour untouched.
  assert.equal(mixHex("#123456", "nope", 0.5), "#123456");
});

test("search highlights are opaque #rrggbb and the active match is stronger", () => {
  for (const mode of ["dark", "light"] as const) {
    const bg = mode === "dark" ? "#0b0d12" : "#e3eaf4";
    const colors = buildSearchHighlightColors("#4e8df5", bg, mode);
    for (const key of ["matchBackground", "activeMatchBackground"] as const) {
      assert.match(colors[key], /^#[0-9a-f]{6}$/);
    }
    const distance = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      const b = parseInt(bg.slice(1), 16);
      return Math.abs((n >> 16) - (b >> 16)) + Math.abs(((n >> 8) & 255) - ((b >> 8) & 255)) +
        Math.abs((n & 255) - (b & 255));
    };
    assert.ok(distance(colors.activeMatchBackground) > distance(colors.matchBackground));
    assert.equal(colors.matchOverviewRuler, "#4e8df5");
  }
});

test("isValidSearchRegex rejects broken patterns", () => {
  assert.equal(isValidSearchRegex("err(or)?"), true);
  assert.equal(isValidSearchRegex("(unclosed"), false);
  assert.equal(isValidSearchRegex("[a-"), false);
});

test("getSearchCounterState covers every counter case", () => {
  assert.deepEqual(getSearchCounterState("", false, null), { kind: "empty" });
  assert.deepEqual(getSearchCounterState("x", true, null), { kind: "invalid" });
  assert.deepEqual(getSearchCounterState("x", false, null), { kind: "none" });
  assert.deepEqual(
    getSearchCounterState("x", false, { resultIndex: -1, resultCount: 0 }),
    { kind: "none" },
  );
  assert.deepEqual(
    getSearchCounterState("x", false, { resultIndex: 2, resultCount: 17 }),
    { kind: "position", current: 3, total: 17 },
  );
  assert.deepEqual(
    getSearchCounterState("x", false, { resultIndex: -1, resultCount: 5 }),
    { kind: "count", total: 5, overLimit: false },
  );
  assert.deepEqual(
    getSearchCounterState("x", false, {
      resultIndex: -1,
      resultCount: SEARCH_HIGHLIGHT_LIMIT,
    }),
    { kind: "count", total: SEARCH_HIGHLIGHT_LIMIT, overLimit: true },
  );
});

test("search requests reach only the terminal they name, until it unsubscribes", () => {
  const calls: string[] = [];
  const offA = onTerminalSearchRequest("a", () => calls.push("a"));
  const offB = onTerminalSearchRequest("b", () => calls.push("b"));

  assert.equal(requestTerminalSearch("a"), true);
  assert.deepEqual(calls, ["a"]);

  offA();
  assert.equal(requestTerminalSearch("a"), false);
  assert.equal(requestTerminalSearch("b"), true);
  assert.deepEqual(calls, ["a", "b"]);
  offB();
  assert.equal(requestTerminalSearch("b"), false);
});

function key(init: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return {
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...init,
  } as KeyboardEvent;
}

test("Ctrl+Alt+F is the find shortcut and never reaches the PTY; plain Ctrl+F does", () => {
  const find = key({ key: "f", ctrlKey: true, altKey: true });
  assert.equal(isFindInTerminalShortcut(find), true);
  assert.equal(isVeloxGlobalShortcut(find), true);
  assert.equal(isFindInTerminalShortcut(key({ key: "F", ctrlKey: true, altKey: true })), true);

  // Plain Ctrl+F stays with the agent (Claude Code uses it in its agents view and transcript).
  const plain = key({ key: "f", ctrlKey: true });
  assert.equal(isFindInTerminalShortcut(plain), false);
  assert.equal(isVeloxGlobalShortcut(plain), false);

  // AltGr layouts where AltGr+F types a character keep typing it.
  assert.equal(isFindInTerminalShortcut(key({ key: "[", ctrlKey: true, altKey: true })), false);
});
