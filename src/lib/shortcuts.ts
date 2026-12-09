// "f" (flow music) must be here too: otherwise xterm also sends Ctrl+F to the agent.
const VELOX_CTRL_SHIFT_KEYS = new Set(["n", "b", "m", "h", "p", "t", "l", "f", "tab"]);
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

/**
 * Returns true when `ev` matches a Velox window-level shortcut that must NOT
 * be forwarded to xterm / PTY. Plain Ctrl+B/M/H/W and Ctrl+. stay with the terminal.
 */
export function isVeloxGlobalShortcut(ev: KeyboardEvent): boolean {
  if (!ev.ctrlKey || ev.altKey) return false;
  const key = ev.key.toLowerCase();
  return ev.shiftKey
    ? VELOX_CTRL_SHIFT_KEYS.has(key)
    : VELOX_CTRL_KEYS.has(key);
}
