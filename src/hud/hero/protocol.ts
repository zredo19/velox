/**
 * Messages between HudHero.tsx (main thread) and worker.ts (hero worker).
 *
 * OWNER: velox #2 (leader). Changing this file is a contract change: ask first.
 */
import type { HudEvent, HudSignals } from "../data/types";
import type { HeroCallout, HeroPalette, HeroSceneId, HeroStats, HeroTransitionKind } from "./types";

export type HeroRequest =
  | {
      type: "init";
      canvas: OffscreenCanvas;
      width: number;
      height: number;
      dpr: number;
      pinned: HeroSceneId | null;
    }
  | { type: "resize"; width: number; height: number; dpr: number }
  | { type: "signals"; signals: HudSignals }
  | { type: "events"; events: HudEvent[] }
  | { type: "mode"; mode: "live" | "slow" | "paused" }
  | { type: "pin"; scene: HeroSceneId | null }
  | { type: "next" }
  | { type: "dispose" };

export type HeroReply =
  | { type: "ready" }
  | { type: "scene"; id: HeroSceneId; title: string; palette: HeroPalette }
  | { type: "callouts"; callouts: HeroCallout[] }
  | { type: "stats"; stats: HeroStats }
  | { type: "transition"; kind: HeroTransitionKind; durationMs: number }
  | { type: "error"; message: string };
