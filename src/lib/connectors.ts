/** Pure helpers for the Connectors panel (no React, tested in node). */
import type { ConnectorInfo, ConnectorTarget, Localized } from "./connectorsTypes.ts";

/** Window event that opens the panel (Command Palette, Ctrl+Shift+K, future buttons). */
export const OPEN_CONNECTORS_EVENT = "velox:open-connectors";

export function openConnectorsPanel(): void {
  window.dispatchEvent(new CustomEvent(OPEN_CONNECTORS_EVENT));
}

/** Ctrl+Shift+K. */
export function isConnectorsShortcut(ev: Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey" | "key">): boolean {
  return ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && ev.key.toLowerCase() === "k";
}

export const CATEGORY_ORDER = ["code", "projects", "docs", "data", "web", "design", "custom"] as const;
export type ConnectorCategory = (typeof CATEGORY_ORDER)[number];

export function localized(text: Localized, locale: "en" | "es"): string {
  return text[locale] || text.en;
}

function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Every word of `query` must appear in the name, id, category or description (any language). */
export function filterConnectors(
  list: readonly ConnectorInfo[],
  query: string,
  categoryLabel: (category: string) => string = (c) => c,
): ConnectorInfo[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...list];
  return list.filter((c) => {
    const hay = fold(
      [c.name, c.id, c.category, categoryLabel(c.category), c.description.en, c.description.es].join(" "),
    );
    return words.every((w) => hay.includes(w));
  });
}

/** Groups in `CATEGORY_ORDER` (unknown categories last), keeping catalog order inside each. */
export function groupByCategory(
  list: readonly ConnectorInfo[],
): { category: string; items: ConnectorInfo[] }[] {
  const groups = new Map<string, ConnectorInfo[]>();
  for (const c of list) {
    const items = groups.get(c.category) ?? [];
    items.push(c);
    groups.set(c.category, items);
  }
  const rank = (cat: string) => {
    const i = (CATEGORY_ORDER as readonly string[]).indexOf(cat);
    return i === -1 ? CATEGORY_ORDER.length : i;
  };
  return [...groups.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([category, items]) => ({ category, items }));
}

/** Targets checked when the dialog opens: where it is installed, or every detected agent. */
export function defaultTargets(connector: ConnectorInfo, targets: readonly ConnectorTarget[]): string[] {
  const ids = targets.map((t) => t.id);
  if (connector.state !== "off" && connector.installedIn.length > 0) {
    return ids.filter((id) => connector.installedIn.includes(id));
  }
  return ids;
}

/** Values to send: trimmed, empty ones dropped (an empty secret keeps the stored one). */
export function typedValues(values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) {
    const t = v.trim();
    if (t) out[k] = t;
  }
  return out;
}

/** Required fields with no value typed and nothing stored. */
export function missingRequired(connector: ConnectorInfo, values: Record<string, string>): string[] {
  return connector.fields
    .filter((f) => f.required)
    .filter((f) => !(values[f.key] ?? "").trim())
    .filter((f) => !(f.kind === "secret" && connector.storedSecrets.includes(f.key)))
    .map((f) => f.key);
}

/**
 * The exact command line for the current values: `{field}` placeholders of non-secret fields
 * are filled in; secrets never appear (they reach the server through its environment).
 */
export function previewCommand(connector: ConnectorInfo, values: Record<string, string>): string {
  let line = connector.commandLine;
  for (const f of connector.fields) {
    if (f.kind === "secret") continue;
    const v = (values[f.key] ?? connector.fieldValues[f.key] ?? "").trim();
    const quoted = /\s/.test(v) ? `"${v}"` : v;
    line = line.split(`{${f.key}}`).join(v ? quoted : `<${f.key}>`);
  }
  return line;
}

/** Mirrors the backend's `display_command`: args joined, quoted when they contain spaces. */
export function commandLineOf(
  command: string,
  args: readonly string[],
  _fields: readonly { key: string }[] = [],
): string {
  return [command, ...args].map((part) => (part.includes(" ") ? `"${part}"` : part)).join(" ");
}

/** Splits an arguments line like a shell would for simple quoting: `-y "my pkg" x`. */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** Whether installing pulls a package from the internet the first time. */
export function downloadsPackage(connector: Pick<ConnectorInfo, "command">): boolean {
  const program = connector.command.split(/[\\/]/).pop()?.toLowerCase().replace(/\.(cmd|exe)$/, "");
  return program === "npx" || program === "uvx";
}

/** Relative luminance below ~0.08 (near black): such brand colors vanish on dark themes. */
export function isDarkColor(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return false;
  const n = Number.parseInt(m[1], 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return l < 0.08;
}

/** Chips above the grid: "all" plus the categories that have connectors, in order. */
export function categoryChips(list: readonly ConnectorInfo[]): string[] {
  return ["all", ...groupByCategory(list).map((g) => g.category)];
}

/** Connectors of one chip ("all" keeps everything), in category order then catalog order. */
export function inCategory(list: readonly ConnectorInfo[], chip: string): ConnectorInfo[] {
  const ordered = groupByCategory(list).flatMap((g) => g.items);
  return chip === "all" ? ordered : ordered.filter((c) => c.category === chip);
}

/** Counts for the panel header. */
export function connectedCount(list: readonly ConnectorInfo[]): number {
  return list.filter((c) => c.state !== "off").length;
}
