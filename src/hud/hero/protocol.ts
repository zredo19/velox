/**
 * Messages between HudHero.tsx (main thread) and worker.ts (hero worker).
 *
 * OWNER: velox #2 (leader). Round 2 mouse messages authorized for velox #4.
 */
import type { HudEvent, HudSignals } from "../data/types";
import type { HeroCallout, HeroPalette, HeroSceneId, HeroStats, HeroTransitionKind } from "./types";

export interface HeroViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type HeroRequest =
  | {
      type: "init";
      canvas: OffscreenCanvas;
      width: number;
      height: number;
      dpr: number;
      pinned: HeroSceneId | null;
      viewRect?: HeroViewRect | null;
    }
  | { type: "resize"; width: number; height: number; dpr: number; viewRect?: HeroViewRect | null }
  | { type: "viewRect"; rect: HeroViewRect | null }
  | { type: "signals"; signals: HudSignals }
  | { type: "events"; events: HudEvent[] }
  | { type: "mode"; mode: "live" | "slow" | "paused" }
  | { type: "pin"; scene: HeroSceneId | null }
  | { type: "next" }
  | { type: "orbit"; dx: number; dy: number }
  | { type: "pan"; dx: number; dy: number }
  | { type: "zoom"; deltaY: number }
  | { type: "interact"; active: boolean }
  | { type: "resetCamera" }
  | { type: "dispose" };

export type HeroReply =
  | { type: "ready" }
  | { type: "scene"; id: HeroSceneId; title: string; palette: HeroPalette }
  | { type: "callouts"; callouts: HeroCallout[] }
  | { type: "stats"; stats: HeroStats }
  | { type: "transition"; kind: HeroTransitionKind; durationMs: number }
  | { type: "error"; message: string };
