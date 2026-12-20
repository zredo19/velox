import { useEffect, useState } from "react";
import type { HudHeroProps } from "../hero/types";

export type HeroMode = HudHeroProps["mode"];

export function currentHeroMode(): HeroMode {
  if (document.hidden) return "paused";
  return document.hasFocus() ? "live" : "slow";
}

/** paused while the window is hidden, slow while it is unfocused, live otherwise. */
export function useHeroMode(): HeroMode {
  const [mode, setMode] = useState<HeroMode>(() => currentHeroMode());
  useEffect(() => {
    const update = () => setMode(currentHeroMode());
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    update();
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, []);
  return mode;
}
