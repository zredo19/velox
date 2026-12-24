/**
 * Handoffs panel: inter-session messages (`from -> to`, preview, age) derived from message
 * events in the ring buffer, falling back to active graph links before messages arrive.
 */
import { memo, type CSSProperties } from "react";
import type { HudEvent, HudLink, HudSession } from "../data/types";
import { buildSessionTitleMap, extractHandoffs, formatAge } from "./format";
import { PanelTitle } from "./Primitives";

export interface HandoffsProps {
  log: readonly HudEvent[];
  links: readonly HudLink[];
  sessions: readonly HudSession[];
  nowMs: number;
}

export const Handoffs = memo(function Handoffs({
  log,
  links,
  sessions,
  nowMs,
}: HandoffsProps) {
  const titles = buildSessionTitleMap(sessions);
  const rows = extractHandoffs(log, links, titles, 6);

  return (
    <section
      className="hud-panel hud-panel-handoffs hud-reveal"
      style={{ "--i": 5 } as CSSProperties}
    >
      <PanelTitle title="HANDOFFS" meta={`${links.length} LNK`} />
      <div className="hud-handoff-list">
        {rows.length === 0 ? (
          <div className="hud-empty">NO HANDOFFS</div>
        ) : (
          rows.map((r) => {
            const ageSec = Math.max(0, (nowMs - r.at) / 1000);
            const freshness = Math.max(0.1, Math.min(1, 1 - ageSec / 60));
            return (
              <div
                key={r.id}
                className="hud-handoff-row"
                data-failed={r.failed ? "" : undefined}
              >
                <div className="hud-handoff-top">
                  <span className="hud-handoff-route">
                    <span className="hud-handoff-from">{r.fromLabel}</span>
                    <span className="hud-handoff-arrow" aria-hidden="true">
                      →
                    </span>
                    <span className="hud-handoff-to">{r.toLabel}</span>
                  </span>
                  <span className="hud-handoff-age">{formatAge(r.at, nowMs)}</span>
                </div>
                <div className="hud-handoff-msg hud-ellipsis">{r.preview}</div>
                <span className="hud-handoff-heat" aria-hidden="true">
                  <i style={{ transform: `scaleX(${freshness.toFixed(3)})` }} />
                </span>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
});
