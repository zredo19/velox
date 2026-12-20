/**
 * EventLog panel: timestamped stream of HudEvents color-coded by kind, with compact filter chips.
 */
import { memo, useState, type CSSProperties } from "react";
import type { HudEvent, HudSession } from "../data/types";
import { buildSessionTitleMap, formatClock, formatEventLine } from "./format";
import { PanelTitle } from "./Primitives";

type LogFilter = "all" | "turn" | "msg" | "act";

export interface EventLogProps {
  log: readonly HudEvent[];
  sessions: readonly HudSession[];
}

function matchesFilter(ev: HudEvent, filter: LogFilter): boolean {
  if (filter === "all") return true;
  if (filter === "turn") return ev.kind === "turn-start" || ev.kind === "turn-complete" || ev.kind === "blocked";
  if (filter === "msg") return ev.kind === "message" || ev.kind === "spawn";
  return ev.kind === "action";
}

export const EventLog = memo(function EventLog({ log, sessions }: EventLogProps) {
  const [filter, setFilter] = useState<LogFilter>("all");
  const titles = buildSessionTitleMap(sessions);

  const visible: HudEvent[] = [];
  for (let i = log.length - 1; i >= 0 && visible.length < 48; i--) {
    const ev = log[i];
    if (matchesFilter(ev, filter)) visible.push(ev);
  }

  return (
    <section className="hud-log hud-panel hud-reveal" style={{ "--i": 4 } as CSSProperties}>
      <PanelTitle title="EVENT LOG" meta={String(visible.length)}>
        <div className="hud-log-filters" role="group" aria-label="Filter events">
          {(["all", "turn", "msg", "act"] as const).map((f) => (
            <button
              key={f}
              type="button"
              className="hud-filter-chip"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>
      </PanelTitle>
      <div className="hud-log-list">
        {visible.length === 0 ? (
          <div className="hud-empty">AWAITING EVENTS</div>
        ) : (
          visible.map((ev, idx) => {
            const line = formatEventLine(ev, titles);
            return (
              <div key={`${ev.kind}-${ev.at}-${idx}`} className="hud-log-row" data-tone={line.tone}>
                <span className="hud-log-ts">{formatClock(ev.at)}</span>
                <span className="hud-log-tag" data-tone={line.tone}>
                  {line.tag}
                </span>
                <span className="hud-log-actor hud-ellipsis">{line.actor}</span>
                <span className="hud-log-text hud-ellipsis">{line.text}</span>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
});
