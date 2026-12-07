import { useMemo, useState, type CSSProperties } from "react";
import {
  SANDBOX_MCP_BACKENDS,
  SANDBOX_SESSIONS,
  SANDBOX_THEMES,
  type SandboxThemeId,
} from "../data/veloxContent";
import { AgentBrandMark, VeloxLogo } from "./VeloxMarks";

interface VeloxThemeSandboxProps {
  compact?: boolean;
}

export function VeloxThemeSandbox({ compact = false }: VeloxThemeSandboxProps) {
  const [themeId, setThemeId] = useState<SandboxThemeId>("default");
  const [colorMode, setColorMode] = useState<"dark" | "light">("dark");
  const [activeTabId, setActiveTabId] = useState<string>(SANDBOX_SESSIONS[0].id);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [awakeMap, setAwakeMap] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const session of SANDBOX_SESSIONS) {
      initial[session.id] = session.initialAwake;
    }
    return initial;
  });

  const themeSpec = useMemo(
    () => SANDBOX_THEMES.find((item) => item.id === themeId) ?? SANDBOX_THEMES[0],
    [themeId],
  );
  const palette = colorMode === "light" ? themeSpec.light : themeSpec.dark;
  const activeSession =
    SANDBOX_SESSIONS.find((session) => session.id === activeTabId) ?? SANDBOX_SESSIONS[0];
  const isActiveAwake = Boolean(awakeMap[activeSession.id]);

  const { awakeCount, sleepingCount, totalRamMb } = useMemo(() => {
    let awake = 0;
    let sleeping = 0;
    let ram = 0;
    for (const session of SANDBOX_SESSIONS) {
      if (awakeMap[session.id]) {
        awake += 1;
        ram += session.awakeRamMb;
      } else {
        sleeping += 1;
      }
    }
    return { awakeCount: awake, sleepingCount: sleeping, totalRamMb: ram };
  }, [awakeMap]);

  const handleSelectTab = (id: string) => {
    setActiveTabId(id);
    // Clicking a sleeping session in Velox wakes it in place via its native resume flag
    setAwakeMap((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
  };

  const handleToggleSleep = (id: string) => {
    setAwakeMap((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleSleepAllIdle = () => {
    setAwakeMap((prev) => {
      const next: Record<string, boolean> = {};
      for (const session of SANDBOX_SESSIONS) {
        next[session.id] = session.id === activeSession.id ? prev[session.id] : false;
      }
      return next;
    });
  };

  const frameVars = {
    "--sb-bg": palette.bg,
    "--sb-chrome": palette.chrome,
    "--sb-elevated": palette.elevated,
    "--sb-hover": palette.hover,
    "--sb-active": palette.active,
    "--sb-border": palette.border,
    "--sb-fg": palette.fg,
    "--sb-cursor": palette.cursor,
    "--sb-accent": palette.accent,
    "--sb-green": palette.green,
    "--sb-yellow": palette.yellow,
    "--sb-cyan": palette.cyan,
  } as CSSProperties;

  const lineColor = (tone: "muted" | "accent" | "green" | "cyan" | "normal"): string => {
    switch (tone) {
      case "accent":
        return palette.accent;
      case "green":
        return palette.green;
      case "cyan":
        return palette.cyan;
      case "muted":
        return colorMode === "light" ? "rgba(21, 29, 48, 0.58)" : "rgba(230, 234, 242, 0.56)";
      default:
        return palette.fg;
    }
  };

  const isLight = colorMode === "light";

  return (
    <div className="velox-sandbox" aria-label="Interactive Velox theme and hibernation sandbox">
      <div className="velox-sandbox-toolbar">
        <div className="velox-sandbox-themes" role="tablist" aria-label="Terminal theme presets">
          {SANDBOX_THEMES.map((theme) => {
            const selected = theme.id === themeId;
            const swatch = isLight ? theme.light.swatch : theme.dark.swatch;
            return (
              <button
                key={theme.id}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`velox-theme-chip${selected ? " is-selected" : ""}`}
                onClick={() => setThemeId(theme.id)}
              >
                <span
                  className="velox-theme-swatch"
                  style={{ backgroundColor: swatch }}
                  aria-hidden="true"
                />
                <span>{theme.shortLabel}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="velox-mode-toggle"
          onClick={() => setColorMode((mode) => (mode === "dark" ? "light" : "dark"))}
          aria-pressed={isLight}
          aria-label={`Switch sandbox to ${isLight ? "dark" : "light"} mode`}
        >
          <span>{isLight ? "Light Mode" : "Dark Mode"}</span>
          <span aria-hidden="true">{isLight ? "○" : "●"}</span>
        </button>
      </div>

      <div className="velox-app-frame" style={frameVars}>
        <div className="velox-app-titlebar">
          <div className="velox-app-title-left">
            <VeloxLogo className="velox-app-tab-icon" />
            <span className="velox-app-title-name">Velox</span>
            <span className="velox-app-title-theme">
              {isLight ? themeSpec.lightLabel : themeSpec.darkLabel}
            </span>
          </div>

          <div className="velox-app-title-right">
            <span className="velox-app-ram-pill">
              {totalRamMb} MB · {awakeCount} awake / {sleepingCount} sleep
            </span>
            <button
              type="button"
              className="velox-app-mcp-pill"
              aria-expanded={mcpOpen}
              onClick={() => setMcpOpen((open) => !open)}
            >
              <span className="velox-app-mcp-dot" aria-hidden="true" />
              <span>MCP 127.0.0.1:43111</span>
            </button>
          </div>
        </div>

        <div className="velox-app-body">
          <aside className="velox-app-sidebar" aria-label="Workspace sessions">
            <div className="velox-app-tabs">
              {SANDBOX_SESSIONS.map((session) => {
                const awake = Boolean(awakeMap[session.id]);
                const isSelected = session.id === activeSession.id;
                return (
                  <button
                    key={session.id}
                    type="button"
                    className={`velox-app-tab${isSelected ? " is-active" : ""}${!awake ? " is-sleeping" : ""}`}
                    onClick={() => handleSelectTab(session.id)}
                  >
                    <span className="velox-app-tab-main">
                      <AgentBrandMark
                        agent={session.agent}
                        className="velox-app-tab-icon"
                        lightSurface={isLight}
                      />
                      <span style={{ minWidth: 0 }}>
                        <span className="velox-app-tab-title">{session.title}</span>
                        <span className="velox-app-tab-cwd">
                          {awake ? session.cwd : "Click to wake"}
                        </span>
                      </span>
                    </span>
                    <span className="velox-app-tab-ram">
                      {awake ? `${session.awakeRamMb} MB` : "0 MB"}
                    </span>
                  </button>
                );
              })}
            </div>

            {!compact && (
              <div className="velox-app-sidebar-foot">
                <span>Ctrl+N launch</span>
                <span>Ctrl+Shift+T themes</span>
              </div>
            )}
          </aside>

          <div className="velox-app-terminal">
            <div className="velox-app-term-lines">
              {isActiveAwake ? (
                <>
                  {activeSession.lines.map((line, idx) => (
                    <div
                      key={idx}
                      className="velox-app-term-line"
                      style={{ color: lineColor(line.tone) }}
                    >
                      {line.text}
                    </div>
                  ))}
                  <div className="velox-app-term-line" style={{ marginTop: 6 }}>
                    <span style={{ color: palette.green }}>❯</span>{" "}
                    <span style={{ color: palette.fg }}>velox status --gateway</span>
                    <span className="velox-app-cursor" aria-hidden="true" />
                  </div>
                </>
              ) : (
                <>
                  <div className="velox-app-term-line" style={{ color: palette.accent }}>
                    Session hibernated — 0 MB RAM committed.
                  </div>
                  <div className="velox-app-term-line" style={{ color: lineColor("muted") }}>
                    Windows Job Object closed cleanly. Zero orphan child processes remain.
                  </div>
                  <div className="velox-app-term-line" style={{ color: palette.fg }}>
                    Resume command stored: {activeSession.resumeCmd}
                  </div>
                </>
              )}

              {mcpOpen && (
                <div className="velox-app-mcp-drawer" role="region" aria-label="Lazy MCP backends">
                  {SANDBOX_MCP_BACKENDS.map((backend) => (
                    <div key={backend.name} className="velox-app-mcp-item">
                      <strong style={{ color: palette.accent }}>{backend.name}</strong>
                      <span style={{ color: lineColor("muted") }}>{backend.status}</span>
                      <span style={{ color: palette.green }}>{backend.ram}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="velox-app-term-actions">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="velox-app-action-btn"
                  onClick={() => handleToggleSleep(activeSession.id)}
                >
                  {isActiveAwake ? "Sleep tab (0 MB)" : "Wake tab in place"}
                </button>
                <button
                  type="button"
                  className="velox-app-action-btn"
                  onClick={handleSleepAllIdle}
                >
                  Sleep idle tabs
                </button>
              </div>
              <span style={{ fontSize: "0.66rem", color: lineColor("muted") }}>
                {isActiveAwake ? "xterm.js WebGL · 2 MB ring" : "Snapshot persisted (.bak)"}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
