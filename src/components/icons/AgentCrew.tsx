import { memo, useEffect, useRef } from "react";
import { useT } from "../../i18n";
import type { AgentKind } from "../../types/ipc";
import { AgentTile } from "./AgentTile";

/**
 * The four agents as small tiles in the style of the app icon, at the foot of the sidebar.
 * Every few seconds one of them hops or blinks (a short CSS animation added by a timer, so
 * nothing runs in between), hovering makes it hop, and clicking launches that agent.
 * Nothing moves while the window is hidden or unfocused.
 */

const CREW: readonly { kind: AgentKind; name: string }[] = [
  { kind: "claude", name: "Claude" },
  { kind: "agy", name: "Antigravity" },
  { kind: "opencode", name: "OpenCode" },
  { kind: "codex", name: "Codex" },
];

const ACT_MIN_MS = 2600;
const ACT_MAX_MS = 5200;
/** Every so often the whole crew hops in a wave. */
const WAVE_CHANCE = 0.12;
const WAVE_STAGGER_MS = 110;

function triggerCritterAct(el: HTMLElement, act: "hop" | "blink") {
  // Only force reflow when restarting an in-progress animation.
  if (el.hasAttribute("data-act")) {
    el.removeAttribute("data-act");
    void el.offsetWidth;
  }
  el.setAttribute("data-act", act);
}

export const AgentCrew = memo(function AgentCrew({
  onCritterClick,
  className = "",
}: {
  onCritterClick?: (kind: AgentKind) => void;
  className?: string;
}) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let timer = 0;
    const playTimers = new Set<number>();
    const play = (el: HTMLElement | undefined, act: "hop" | "blink", delay = 0) => {
      if (!el) return;
      const t = window.setTimeout(() => {
        playTimers.delete(t);
        triggerCritterAct(el, act);
      }, delay);
      playTimers.add(t);
    };
    const next = () => {
      timer = window.setTimeout(() => {
        const critters = Array.from(
          rootRef.current?.querySelectorAll<HTMLElement>(".velox-crew-critter") ?? [],
        );
        if (critters.length && !document.hidden && document.hasFocus()) {
          if (Math.random() < WAVE_CHANCE) {
            critters.forEach((el, i) => play(el, "hop", i * WAVE_STAGGER_MS));
          } else {
            const el = critters[Math.floor(Math.random() * critters.length)];
            play(el, Math.random() < 0.55 ? "blink" : "hop");
          }
        }
        next();
      }, ACT_MIN_MS + Math.random() * (ACT_MAX_MS - ACT_MIN_MS));
    };
    next();
    return () => {
      window.clearTimeout(timer);
      for (const t of playTimers) window.clearTimeout(t);
      playTimers.clear();
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className={`velox-crew relative flex items-center justify-center gap-3.5 px-4 pt-2 pb-3.5 ${className}`}
      aria-label={t("sidebar.agents")}
    >
      {CREW.map((critter) => (
        <button
          key={critter.name}
          type="button"
          title={onCritterClick ? t("launcher.launch", { agent: critter.name }) : critter.name}
          aria-label={onCritterClick ? t("launcher.launch", { agent: critter.name }) : critter.name}
          className="velox-crew-critter bg-transparent border-0 p-0 rounded-[9px]"
          onClick={(e) => {
            triggerCritterAct(e.currentTarget, "hop");
            onCritterClick?.(critter.kind);
          }}
          onAnimationEnd={(e) => {
            if (
              e.target === e.currentTarget ||
              (e.target as Element).classList.contains("velox-crew-eyes")
            ) {
              e.currentTarget.removeAttribute("data-act");
            }
          }}
        >
          <AgentTile kind={critter.kind} className="w-[30px] h-[30px]" />
        </button>
      ))}
    </div>
  );
});
