/** Pure URL helpers of the in-app browser (no React, tested in node). Rust validates again. */

export const MAX_TYPED_URL = 2048;

const LOCAL_HOST = /^(localhost|[\w-]+\.localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/i;
const NON_WEB_SCHEME =
  /^(javascript|data|file|about|blob|vbscript|view-source|edge|chrome|devtools|ms-[\w-]+|mailto|tel|ftp|ws|wss|tauri|ipc|asset):/i;

/**
 * What the user typed in the address bar → a full http(s) URL, or null when it is not one.
 * Local hosts default to http, everything else to https; a bare port means localhost.
 */
export function normalizeAddress(raw: string): string | null {
  const text = raw.trim();
  if (!text || text.length > MAX_TYPED_URL || /[\s\u0000-\u001f\u007f]/.test(text)) return null;

  let candidate = text;
  const port = /^:?(\d{2,5})(\/.*)?$/.exec(text);
  if (port) {
    candidate = `http://localhost:${port[1]}${port[2] ?? ""}`;
  } else if (!/^https?:\/\//i.test(text)) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || NON_WEB_SCHEME.test(text)) return null;
    const authority = text.replace(/[/?#].*$/, "");
    const host = authority.replace(/:\d+$/, "");
    const hasPort = host !== authority;
    const dotted = host.includes(".");
    // "hello" is a word, not a site: only local or dotted names, or an explicit port.
    if (!LOCAL_HOST.test(host) && !dotted && !hasPort) return null;
    candidate = `${LOCAL_HOST.test(host) || !dotted ? "http" : "https"}://${text}`;
  }

  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

// CSI, OSC and two-character escapes: dev servers print the port in bold.
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
const LOCAL_URL =
  /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d{2,5})?(?:\/[^\s\u0000-\u001f"'`<>()[\]{}│|]*)?/gi;

/** The localhost URL printed last in a terminal's output, or null. */
export function findLastLocalUrl(output: string): string | null {
  const matches = output.replace(ANSI, "").match(LOCAL_URL) ?? [];
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const url = matches[i]
      .replace(/[.,;:!?…]+$/, "")
      .replace(/^(https?:\/\/)(?:0\.0\.0\.0|\[::\])/i, "$1localhost");
    // Tool endpoints, not pages (Velox's own MCP gateway prints these).
    if (/\/(mcp|sse)\/?$/i.test(url)) continue;
    const normalized = normalizeAddress(url);
    if (normalized) return normalized;
  }
  return null;
}

/** Only the end of the scrollback is searched: it can hold megabytes. */
export const SCROLLBACK_TAIL_BYTES = 256 * 1024;

export function findLastLocalUrlInBytes(data: Uint8Array): string | null {
  return findLastLocalUrl(new TextDecoder().decode(data.subarray(-SCROLLBACK_TAIL_BYTES)));
}
