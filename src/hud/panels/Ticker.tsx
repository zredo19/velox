/**
 * Ticker panel (Round 2): dual-band bottom strip with `ACTIONS` marquee (top row) and
 * `FILES // BRANCHES` micro-ticker (bottom row). Pure CSS transform marquee, paused on hover.
 */
import { memo, useMemo, type CSSProperties } from "react";
import type { HudEvent, HudSession } from "../data/types";
import {
  buildSessionTitleMap,
  collectFilesAndBranches,
  DEFAULT_TICKER_LIMIT,
  pushTickerQueue,
  type FileTickerItem,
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

  const metaItems = useMemo<FileTickerItem[]>(
    () => collectFilesAndBranches(sessions, 18),
    [sessions],
  );

  const actionDur = Math.max(15, items.length * 3.4);
  const metaDur = Math.max(22, metaItems.length * 3.8);

  return (
    <footer className="hud-ticker hud-reveal" style={{ "--i": 5 } as CSSProperties}>
      <div className="hud-ticker-band hud-ticker-band-main">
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
              style={{ animationDuration: `${actionDur.toFixed(1)}s` }}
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
      </div>

      <div className="hud-ticker-band hud-ticker-band-sub">
        <div className="hud-ticker-sub-badge">FILES</div>
        <div className="hud-ticker-viewport">
          {metaItems.length === 0 ? (
            <div className="hud-ticker-idle">AWAITING BRANCH / FILE TELEMETRY</div>
          ) : (
            <div
              className="hud-ticker-track hud-ticker-track-rev"
              data-paused={mode === "paused" ? "" : undefined}
              style={{ animationDuration: `${metaDur.toFixed(1)}s` }}
            >
              <MetaSegment items={metaItems} prefix="ma" />
              <MetaSegment items={metaItems} prefix="mb" ariaHidden />
            </div>
          )}
        </div>
        <div className="hud-ticker-sub-end">{metaItems.length} REFS</div>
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

function MetaSegment({
  items,
  prefix,
  ariaHidden,
}: {
  items: readonly FileTickerItem[];
  prefix: string;
  ariaHidden?: boolean;
}) {
  return (
    <div className="hud-ticker-seg" aria-hidden={ariaHidden}>
      {items.map((item) => (
        <span key={`${prefix}-${item.id}`} className="hud-ticker-meta-item" data-kind={item.kind}>
          <span className="hud-ticker-meta-tag">
            {item.kind === "branch" ? "BR" : item.kind === "model" ? "MD" : "FS"}
          </span>
          <span className="hud-ticker-meta-val">{item.label}</span>
          <span className="hud-ticker-sep" aria-hidden="true">
            ·
          </span>
        </span>
      ))}
    </div>
  );
}
