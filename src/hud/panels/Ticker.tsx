/**
 * Ticker panel: bottom scrolling strip of recent `action` events, driven purely by CSS transform.
 * Falls back to current session lastAction values before action events arrive.
 */
import { memo, useMemo, type CSSProperties } from "react";
import type { HudEvent, HudSession } from "../data/types";
import {
  buildSessionTitleMap,
  DEFAULT_TICKER_LIMIT,
  pushTickerQueue,
  type TickerItem,
} from "./format";

export interface TickerProps {
  log: readonly HudEvent[];
  sessions: readonly HudSession[];
  turnsToday: number | null;
  mode: "live" | "slow" | "paused";
}

export const Ticker = memo(function Ticker({
  log,
  sessions,
  turnsToday,
  mode,
}: TickerProps) {
  const items = useMemo<TickerItem[]>(() => {
    const titles = buildSessionTitleMap(sessions);
    const queued = pushTickerQueue([], log, titles, DEFAULT_TICKER_LIMIT);
    if (queued.length > 0) return queued;
    const fallback: TickerItem[] = [];
    for (const s of sessions) {
      if (!s.lastAction) continue;
      fallback.push({
        id: `seed-${s.id}`,
        sessionId: s.id,
        actor: s.title,
        text: s.lastAction,
        at: 0,
      });
    }
    return fallback;
  }, [log, sessions]);

  // Duplicate the sequence so the CSS translateX(-50%) marquee loops seamlessly.
  const durationSec = Math.max(18, items.length * 4.2);

  return (
    <footer className="hud-ticker hud-reveal" style={{ "--i": 5 } as CSSProperties}>
      <div className="hud-ticker-badge">
        <span className="hud-ticker-pip" aria-hidden="true" />
        <span>ACTIONS</span>
      </div>
      <div className="hud-ticker-viewport">
        {items.length === 0 ? (
          <div className="hud-ticker-idle">STANDBY · NO RECENT ACTIONS</div>
        ) : (
          <div
            className="hud-ticker-track"
            data-paused={mode === "paused" ? "" : undefined}
            style={{ animationDuration: `${durationSec.toFixed(1)}s` }}
          >
            <TickerSegment items={items} prefix="a" />
            <TickerSegment items={items} prefix="b" ariaHidden />
          </div>
        )}
      </div>
      <div className="hud-ticker-end">
        <span>
          <em className="hud-k">TURNS</em> {turnsToday === null ? "—" : turnsToday}
        </span>
        <span className="hud-top-sep" aria-hidden="true" />
        <span className="hud-ticker-brand">VELOX // HUD</span>
      </div>
    </footer>
  );
});

function TickerSegment({
  items,
  prefix,
  ariaHidden,
}: {
  items: readonly TickerItem[];
  prefix: string;
  ariaHidden?: boolean;
}) {
  return (
    <div className="hud-ticker-seg" aria-hidden={ariaHidden}>
      {items.map((item) => (
        <span key={`${prefix}-${item.id}`} className="hud-ticker-item">
          <span className="hud-ticker-actor">{item.actor}</span>
          <span className="hud-ticker-dot" aria-hidden="true">
            ·
          </span>
          <span className="hud-ticker-text">{item.text}</span>
          <span className="hud-ticker-sep" aria-hidden="true">
            //
          </span>
        </span>
      ))}
    </div>
  );
}
