/**
 * SessionRouter panel: compact routing table with one row per session, showing state dot,
 * hierarchy indent, agent pill, truncated last action, and relative working-time bar.
 */
import { memo, type CSSProperties } from "react";
import type { HudSession } from "../data/types";
import { agentShortTag, formatDuration } from "./format";
import { PanelTitle } from "./Primitives";

export interface SessionRouterProps {
  sessions: readonly HudSession[];
  activeCount: number;
  pulsed?: boolean;
}

function shortStateLabel(state: HudSession["state"]): string {
  switch (state) {
    case "blocked":
      return "BLK";
    case "idle":
      return "IDL";
    case "sleeping":
      return "SLP";
    case "exited":
      return "OFF";
    default:
      return "WRK";
  }
}

export const SessionRouter = memo(function SessionRouter({
  sessions,
  activeCount,
  pulsed,
}: SessionRouterProps) {
  let maxWorkMs = 60_000;
  for (const s of sessions) {
    if (s.workingForMs > maxWorkMs) maxWorkMs = s.workingForMs;
  }

  return (
    <section
      className="hud-panel hud-panel-router hud-reveal"
      data-hud-pulse={pulsed ? "" : undefined}
      style={{ "--i": 2 } as CSSProperties}
    >
      <PanelTitle title="SESSION ROUTER" meta={`${activeCount}/${sessions.length}`} />
      <div className="hud-router-head" aria-hidden="true">
        <span>ST</span>
        <span>SESSION</span>
        <span>AGT</span>
        <span>LAST ACTION</span>
        <span className="hud-align-right">TIME</span>
      </div>
      <div className="hud-router-body">
        {sessions.length === 0 ? (
          <div className="hud-empty">NO ACTIVE SESSIONS</div>
        ) : (
          sessions.map((s) => {
            const pct =
              s.state === "working" && s.workingForMs > 0
                ? Math.min(100, Math.max(8, Math.round((s.workingForMs / maxWorkMs) * 100)))
                : 0;
            return (
              <div
                key={s.id}
                className="hud-router-row"
                data-state={s.state}
                data-active={s.isActive ? "" : undefined}
                data-vassal={s.leaderId ? "" : undefined}
                title={s.lastAction ? `${s.title} · ${s.lastAction}` : s.title}
              >
                <span className="hud-state-dot" data-state={s.state} aria-hidden="true" />
                <span className="hud-router-title">
                  {s.leaderId && (
                    <span className="hud-router-branch" aria-hidden="true">
                      └
                    </span>
                  )}
                  <span className="hud-ellipsis">{s.title}</span>
                </span>
                <span className="hud-agent-pill" data-agent={s.agent}>
                  {agentShortTag(s.agent)}
                </span>
                <span className="hud-router-action hud-ellipsis">
                  {s.lastAction ?? s.taskTitle ?? "—"}
                </span>
                <span className="hud-router-time">
                  <span className="hud-router-dur">
                    {s.state === "working" ? formatDuration(s.workingForMs) : shortStateLabel(s.state)}
                  </span>
                  <span className="hud-router-bar" aria-hidden="true">
                    <i style={{ transform: `scaleX(${(pct / 100).toFixed(3)})` }} />
                  </span>
                </span>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
});
