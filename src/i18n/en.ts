/**
 * English UI strings: the source of every message key. Add a key here first; `es.ts` is typed
 * against this object, so a missing translation fails `tsc`.
 * Placeholders use `{name}` and are filled by `t(key, { name })`.
 */
export const en = {
  // Common
  "common.close": "Close",
  "common.cancel": "Cancel",
  "common.save": "Save",

  // Title bar
  "titlebar.ram.tooltip": "Total {total} — App {app} · Agents {agents} · MCP {mcp} (click to inspect)",
  "titlebar.ram.empty": "Memory telemetry",
  "titlebar.mcp.tooltip": "Lazy MCP Gateway controls (Ctrl+Shift+M)",
  "titlebar.mcp.aria": "Toggle Lazy MCP Gateway drawer",
  "titlebar.sidebar.hide": "Hide sidebar (Ctrl+Shift+B)",
  "titlebar.sidebar.show": "Show sidebar (Ctrl+Shift+B)",
  "titlebar.sidebar.aria": "Toggle sidebar",
  "titlebar.new.tooltip": "New agent session (Ctrl+N)",
  "titlebar.new.aria": "New agent session",
  "titlebar.new": "New",
  "titlebar.palette.tooltip": "Command palette (Ctrl+K)",
  "titlebar.palette.aria": "Open command palette",
  "titlebar.search": "Search…",
  "titlebar.copyPath": "Copy path: {path}",
  "titlebar.ready": "Ready",
  "titlebar.fullControl.one": "{peer} has full control",
  "titlebar.fullControl.many": "{peers} have full control",
  "titlebar.fullControl.tooltip": "{label} — click to open Settings → Team and turn it off",
  "titlebar.team.tooltip": "Team tasks",
  "titlebar.team.tooltipWatching": "Team tasks · {count} watching ({names})",
  "titlebar.team.aria": "Toggle team tasks popover",
  "titlebar.team.watching": "· {count} watching",
  "titlebar.themes.tooltip": "Themes & wallpapers (Ctrl+Shift+T)",
  "titlebar.themes.aria": "Open theme picker",
  "titlebar.toLight.tooltip": "Switch to light mode (Ctrl+Shift+L)",
  "titlebar.toDark.tooltip": "Switch to dark mode (Ctrl+Shift+L)",
  "titlebar.toLight.aria": "Switch to light mode",
  "titlebar.toDark.aria": "Switch to dark mode",
  "titlebar.shortcuts.tooltip": "Keyboard shortcuts (Ctrl+/)",
  "titlebar.shortcuts.aria": "Keyboard shortcuts",
  "titlebar.settings.tooltip": "Settings (Ctrl+,)",
  "titlebar.settings.aria": "Open settings",
  "titlebar.window.minimize": "Minimize window",
  "titlebar.window.maximize": "Maximize window",
  "titlebar.window.restore": "Restore window",
  "titlebar.window.close": "Close window",

  // Themes
  "themes.title": "Themes & wallpapers",
  "themes.subtitle": "Switch live between dark or light palettes and per-agent scenes",
  "themes.colorMode": "Color mode",
  "themes.dark": "Dark",
  "themes.light": "Light",
  "themes.animatedOn": "Animated ON",
  "themes.animatedOff": "Animated OFF",
  "themes.close": "Close themes",
  "themes.intensity.title": "Wallpaper intensity",
  "themes.intensity.hint": "Dim the scene so agent output stays easy to read over it",
  "themes.intensity.subtle": "Subtle",
  "themes.intensity.balanced": "Balanced",
  "themes.intensity.vivid": "Vivid",
  "themes.section.dynamic": "Dynamic",
  "themes.section.custom": "Custom themes",
  "themes.section.agents": "Agent themes (pin globally)",
} as const;

export type MessageKey = keyof typeof en;
