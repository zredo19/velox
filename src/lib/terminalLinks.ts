/** Terminal link validation and pending-dialog store (pure TS, no React). */

export const MAX_TERMINAL_LINK_LEN = 8192;

const RESERVED_HOSTS = new Set(["tauri.localhost", "ipc.localhost", "asset.localhost"]);
// Match Rust char::is_control for C0, DEL, and C1 control characters.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

export interface TerminalLink {
  url: string;
  host: string;
  protocol: "http:" | "https:";
}

/** Validates a link from terminal output with the same rules as `browser::url::parse_page_url`. */
export function parseTerminalLink(raw: string): TerminalLink | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_TERMINAL_LINK_LEN || CONTROL_CHARS.test(trimmed)) {
    return null;
  }

  // Match Rust's url.username()/url.password() check, including empty credentials like https://:@example.com/.
  if (/^https?:\/\/[^/?#\\]*@/i.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const hostKey = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!hostKey || RESERVED_HOSTS.has(hostKey)) return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.href.length > MAX_TERMINAL_LINK_LEN) return null;

  return {
    url: parsed.href,
    host: parsed.host,
    protocol: parsed.protocol,
  };
}

let pendingLink: TerminalLink | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

export function getPendingLink(): TerminalLink | null {
  return pendingLink;
}

export function subscribePendingLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens the link confirmation dialog when `raw` is a valid http(s) address. */
export function requestOpenLink(raw: string): boolean {
  const next = parseTerminalLink(raw);
  if (!next) return false;
  if (pendingLink?.url === next.url) return true;
  pendingLink = next;
  notify();
  return true;
}

export function dismissPendingLink(): void {
  if (pendingLink === null) return;
  pendingLink = null;
  notify();
}

/** Wait longer than a quick double click so selecting a URL word never opens the dialog. */
export const LINK_CLICK_DELAY_MS = 300;

let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSource: (() => boolean) | null = null;

/** Cancels a queued link click (only when matching `hasSelection`, if passed). */
export function cancelPendingLinkClick(hasSelection?: () => boolean): void {
  if (pendingTimer === null) return;
  if (hasSelection && pendingSource !== hasSelection) return;
  clearTimeout(pendingTimer);
  pendingTimer = null;
  pendingSource = null;
}

/** True while a link click is waiting out the double-click delay or the dialog is open. */
export function isLinkClickPending(): boolean {
  return pendingTimer !== null || pendingLink !== null;
}

/**
 * Shared link activator for xterm OSC 8 `linkHandler` and `WebLinksAddon`.
 * Ignores non-primary buttons, drags with selection, and multi-clicks (`detail > 1`),
 * waiting briefly before opening so a double click can cancel the first click.
 */
export function openLinkFromClick(
  event: Pick<MouseEvent, "button" | "detail">,
  uri: string,
  hasSelection: () => boolean,
  delayMs = LINK_CLICK_DELAY_MS,
): boolean {
  if (event.button !== 0) return false;
  if (event.detail > 1 || hasSelection()) {
    cancelPendingLinkClick();
    return false;
  }
  if (!parseTerminalLink(uri)) return false;
  cancelPendingLinkClick();
  pendingSource = hasSelection;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    pendingSource = null;
    if (!hasSelection()) requestOpenLink(uri);
  }, delayMs);
  return true;
}
