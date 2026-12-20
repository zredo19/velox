/**
 * React host for the HUD hero WebGL2 worker.
 * Owns one imperatively created OffscreenCanvas (safe under React StrictMode remounts),
 * throttles signals to <= 10 Hz, debounces resize by 80 ms, and forwards events/mode/pin.
 */
import { useEffect, useRef } from "react";
import type { HudEvent, HudSignals } from "../data/types";
import type { HeroReply, HeroRequest } from "./protocol";
import type { HudHeroProps } from "./types";

const RESIZE_DEBOUNCE_MS = 80;
const SIGNALS_INTERVAL_MS = 100;
const MAX_DPR = 1.5;

function getEffectiveDpr(): number {
  return Math.min(Math.max(window.devicePixelRatio || 1, 0.75), MAX_DPR);
}

export default function HudHero({
  signals,
  events,
  pinned,
  mode,
  onScene,
  onCallouts,
  onStats,
  onTransition,
  className,
}: HudHeroProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);

  const onSceneRef = useRef(onScene);
  const onCalloutsRef = useRef(onCallouts);
  const onStatsRef = useRef(onStats);
  const onTransitionRef = useRef(onTransition);
  const pinnedRef = useRef(pinned);
  const modeRef = useRef(mode);

  const lastSignalsSentMsRef = useRef(0);
  const pendingSignalsRef = useRef<HudSignals | null>(null);
  const signalsTimerRef = useRef<number | null>(null);
  const lastEventsRef = useRef<readonly HudEvent[] | null>(null);

  onSceneRef.current = onScene;
  onCalloutsRef.current = onCallouts;
  onStatsRef.current = onStats;
  onTransitionRef.current = onTransition;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    container.appendChild(canvas);

    let offscreen: OffscreenCanvas;
    try {
      offscreen = canvas.transferControlToOffscreen();
    } catch (err) {
      console.error("[HudHero] OffscreenCanvas transfer failed:", err);
      container.removeChild(canvas);
      return;
    }

    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;

    const post = (msg: HeroRequest, transfer?: Transferable[]) => {
      if (transfer) {
        worker.postMessage(msg, transfer);
      } else {
        worker.postMessage(msg);
      }
    };

    worker.onmessage = ({ data }: MessageEvent<HeroReply>) => {
      switch (data.type) {
        case "scene":
          onSceneRef.current?.({ id: data.id, title: data.title, palette: data.palette });
          break;
        case "callouts":
          onCalloutsRef.current?.(data.callouts);
          break;
        case "stats":
          onStatsRef.current?.(data.stats);
          break;
        case "transition":
          onTransitionRef.current?.(data.kind, data.durationMs);
          break;
        case "error":
          console.error("[HudHero worker]", data.message);
          break;
        case "ready":
          break;
      }
    };

    worker.onerror = (event) => {
      console.error("[HudHero worker error]", event.message || event);
    };

    const rect = container.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));

    post(
      {
        type: "init",
        canvas: offscreen,
        width,
        height,
        dpr: getEffectiveDpr(),
        pinned: pinnedRef.current,
      },
      [offscreen],
    );
    post({ type: "mode", mode: modeRef.current });

    let resizeTimer: number | null = null;
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextW = Math.max(1, Math.round(entry.contentRect.width));
      const nextH = Math.max(1, Math.round(entry.contentRect.height));
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        post({ type: "resize", width: nextW, height: nextH, dpr: getEffectiveDpr() });
      }, RESIZE_DEBOUNCE_MS);
    });
    resizeObserver.observe(container);

    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      if (signalsTimerRef.current !== null) {
        window.clearTimeout(signalsTimerRef.current);
        signalsTimerRef.current = null;
      }
      pendingSignalsRef.current = null;
      lastSignalsSentMsRef.current = 0;
      lastEventsRef.current = null;
      resizeObserver.disconnect();
      try {
        post({ type: "dispose" });
      } catch {
        // Worker may already be terminating.
      }
      worker.terminate();
      workerRef.current = null;
      if (canvas.parentNode === container) {
        container.removeChild(canvas);
      }
    };
  }, []);

  // Forward signals throttled to <= 10 Hz with a trailing send for the latest snapshot.
  useEffect(() => {
    if (!signals) return;
    const worker = workerRef.current;
    if (!worker) return;

    const now = performance.now();
    const elapsed = now - lastSignalsSentMsRef.current;

    if (elapsed >= SIGNALS_INTERVAL_MS) {
      lastSignalsSentMsRef.current = now;
      pendingSignalsRef.current = null;
      if (signalsTimerRef.current !== null) {
        window.clearTimeout(signalsTimerRef.current);
        signalsTimerRef.current = null;
      }
      worker.postMessage({ type: "signals", signals } satisfies HeroRequest);
      return;
    }

    pendingSignalsRef.current = signals;
    if (signalsTimerRef.current === null) {
      signalsTimerRef.current = window.setTimeout(() => {
        signalsTimerRef.current = null;
        const latest = pendingSignalsRef.current;
        pendingSignalsRef.current = null;
        if (latest && workerRef.current) {
          lastSignalsSentMsRef.current = performance.now();
          workerRef.current.postMessage({ type: "signals", signals: latest } satisfies HeroRequest);
        }
      }, Math.max(0, SIGNALS_INTERVAL_MS - elapsed));
    }
  }, [signals]);

  // Forward each new events batch once and forget it.
  useEffect(() => {
    if (events.length === 0 || events === lastEventsRef.current) return;
    lastEventsRef.current = events;
    workerRef.current?.postMessage({ type: "events", events: events.slice() } satisfies HeroRequest);
  }, [events]);

  // Forward mode changes.
  useEffect(() => {
    modeRef.current = mode;
    workerRef.current?.postMessage({ type: "mode", mode } satisfies HeroRequest);
  }, [mode]);

  // Forward pinned scene changes.
  useEffect(() => {
    if (pinnedRef.current === pinned) return;
    pinnedRef.current = pinned;
    workerRef.current?.postMessage({ type: "pin", scene: pinned } satisfies HeroRequest);
  }, [pinned]);

  return (
    <div
      ref={containerRef}
      className={className}
      data-hud-hero="webgl2"
      style={{ position: "relative", overflow: "hidden" }}
    />
  );
}
