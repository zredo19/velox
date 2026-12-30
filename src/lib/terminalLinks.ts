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

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname || RESERVED_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  if (parsed.username || parsed.password) return null;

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

/** xterm `linkHandler` for OSC 8 links; leaves `allowNonHttpProtocols` off. */
export const TERMINAL_LINK_HANDLER = {
  activate: (_event: MouseEvent, uri: string) => {
    requestOpenLink(uri);
  },
};
