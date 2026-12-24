import { memo, useEffect, useRef, useState } from "react";
import type { HeroCallout } from "../hero/types";
import { subscribeFrame } from "./frameLoop";

interface Smoothed {
  x: number;
  y: number;
  tx: number;
  ty: number;
  alpha: number;
  visible: boolean;
}

function sameCards(a: readonly HeroCallout[], b: readonly HeroCallout[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (c, i) => c.id === b[i].id && c.label === b[i].label && c.sub === b[i].sub && c.tone === b[i].tone,
  );
}

export interface CalloutLayerHandle {
  push(callouts: HeroCallout[]): void;
}

/**
 * Floating callout cards anchored to hero points. The hero reports screen positions at
 * <= 20 Hz; cards glide toward them on the shared frame loop by writing `transform` directly,
 * so React only re-renders when the set of cards or their text changes.
 */
export const CalloutLayer = memo(function CalloutLayer({
  register,
}: {
  register: (handle: CalloutLayerHandle | null) => void;
}) {
  const [cards, setCards] = useState<HeroCallout[]>([]);
  const cardsRef = useRef<HeroCallout[]>([]);
  const state = useRef(new Map<string, Smoothed>());
  const nodes = useRef(new Map<string, HTMLDivElement>());

  useEffect(() => {
    register({
      push(callouts) {
        const map = state.current;
        const seen = new Set<string>();
        for (const c of callouts) {
          seen.add(c.id);
          const s = map.get(c.id);
          if (s) {
            s.tx = c.x;
            s.ty = c.y;
            s.visible = c.visible;
          } else {
            map.set(c.id, { x: c.x, y: c.y, tx: c.x, ty: c.y, alpha: 0, visible: c.visible });
          }
        }
        for (const id of map.keys()) if (!seen.has(id)) map.delete(id);
        if (!sameCards(cardsRef.current, callouts)) {
          cardsRef.current = callouts;
          setCards(callouts);
        }
      },
    });
    return () => register(null);
  }, [register]);

  useEffect(
    () =>
      subscribeFrame((_now, dt) => {
        const k = 1 - Math.exp(-dt * 10);
        for (const [id, s] of state.current) {
          s.x += (s.tx - s.x) * k;
          s.y += (s.ty - s.y) * k;
          s.alpha += ((s.visible ? 1 : 0) - s.alpha) * k;
          const el = nodes.current.get(id);
          if (!el) continue;
          el.style.transform = `translate3d(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px, 0)`;
          el.style.opacity = s.alpha.toFixed(3);
        }
      }),
    [],
  );

  return (
    <div className="hud-callouts" aria-hidden="true">
      {cards.map((c) => (
        <div
          key={c.id}
          ref={(el) => {
            if (el) nodes.current.set(c.id, el);
            else nodes.current.delete(c.id);
          }}
          className="hud-callout"
          data-tone={c.tone ?? "primary"}
        >
          <span className="hud-callout-dot" />
          <span className="hud-callout-leader" />
          <span className="hud-callout-card">
            <span className="hud-callout-label">{c.label}</span>
            {c.sub && <span className="hud-callout-sub">{c.sub}</span>}
          </span>
        </div>
      ))}
    </div>
  );
});
