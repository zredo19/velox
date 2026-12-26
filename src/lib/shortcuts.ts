// "f" (flow music), "d" (changes panel), "k" (connectors), "y" (Your day stats), "e" (HUD mode) and "o" (browser) must be here too: otherwise xterm sends them to the agent.
const VELOX_CTRL_SHIFT_KEYS = new Set(["n", "b", "m", "h", "p", "t", "l", "f", "s", "g", "d", "k", "y", "e", "o", "tab"]);
const VELOX_CTRL_KEYS = new Set([
  "tab",
  "n",
  ",",
  "k",
  "/",
  "0",
  "=",
  "+",
  "-",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
]);

/** Find in terminal. Plain Ctrl+F belongs to Claude Code (agents view find, transcript paging). */
export const FIND_IN_TERMINAL_SHORTCUT = "Ctrl+Alt+F";
/** Toggle between the single view and the split view. */
export const TOGGLE_SPLIT_SHORTCUT = "Ctrl+Shift+S";
/** Toggle the HUD show-off mode. */
export const TOGGLE_HUD_SHORTCUT = "Ctrl+Shift+E";
/** Toggle the interactive session graph view. */
export const TOGGLE_GRAPH_SHORTCUT = "Ctrl+Shift+G";
// == Lane I ==
/** Toggle the right-hand Git Changes & review panel. */
export const TOGGLE_CHANGES_SHORTCUT = "Ctrl+Shift+D";
// == Browser pane ==
/** Toggle the in-app browser beside the terminal. */
export const TOGGLE_BROWSER_SHORTCUT = "Ctrl+Shift+O";

/**
 * Ctrl+Alt+F. Uses `key` (not `code`) so an AltGr layout where AltGr+F types a character
 * (e.g. "[" on Hungarian) keeps typing it.
 */
export function isFindInTerminalShortcut(ev: KeyboardEvent): boolean {
  return ev.ctrlKey && ev.altKey && !ev.shiftKey && !ev.metaKey && ev.key.toLowerCase() === "f";
}

/** Opens Windows voice typing in the focused terminal. */
export const VOICE_TYPING_SHORTCUT = "Ctrl+Shift+U";

export function isVoiceTypingShortcut(ev: KeyboardEvent): boolean {
  return ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && ev.key.toLowerCase() === "u";
}

/**
 * Returns true when `ev` matches a Velox window-level shortcut that must NOT
 * be forwarded to xterm / PTY. Plain Ctrl+B/M/H/W and Ctrl+. stay with the terminal.
 */
export function isVeloxGlobalShortcut(ev: KeyboardEvent): boolean {
  if (isFindInTerminalShortcut(ev) || isVoiceTypingShortcut(ev)) return true;
  if (!ev.ctrlKey || ev.altKey) return false;
  const key = ev.key.toLowerCase();
  return ev.shiftKey
    ? VELOX_CTRL_SHIFT_KEYS.has(key)
    : VELOX_CTRL_KEYS.has(key);
}
