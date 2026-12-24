/**
 * React host for the HUD hero WebGL2 worker (Round 2: DPR cap 2 + full mouse orbit/pan/zoom).
 * Owns one imperatively created OffscreenCanvas (safe under React StrictMode remounts),
 * throttles signals to <= 10 Hz, debounces resize by 80 ms, and forwards events/mode/pin/pointer.
 */
import { useEffect, useRef } from "react";
import type { HudEvent, HudSignals } from "../data/types";
import type { HeroReply, HeroRequest, HeroViewRect } from "./protocol";
import type { HudHeroProps } from "./types";

export interface HudHeroHostProps extends HudHeroProps {
  /** Open window rect inside the host container (CSS px); shifts projection center into the window. */
  viewRect?: HeroViewRect | null;
}

const RESIZE_DEBOUNCE_MS = 80;
const SIGNALS_INTERVAL_MS = 100;
const MAX_DPR = 2.0;

function getEffectiveDpr(): number {
  return Math.min(Math.max(window.devicePixelRatio || 1, 0.75), MAX_DPR);
}

export default function HudHero({
  signals,
  events,
  pinned,
  mode,
  viewRect = null,
  onScene,
  onCallouts,
  onStats,
  onTransition,
  className,
}: HudHeroHostProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);

  const onSceneRef = useRef(onScene);
  const onCalloutsRef = useRef(onCallouts);
  const onStatsRef = useRef(onStats);
  const onTransitionRef = useRef(onTransition);
  const pinnedRef = useRef(pinned);
  const modeRef = useRef(mode);
  const viewRectRef = useRef<HeroViewRect | null>(viewRect);

  const lastSignalsSentMsRef = useRef(0);
  const pendingSignalsRef = useRef<HudSignals | null>(null);
  const signalsTimerRef = useRef<number | null>(null);
  const lastEventsRef = useRef<readonly HudEvent[] | null>(null);

  onSceneRef.current = onScene;
  onCalloutsRef.current = onCallouts;
  onStatsRef.current = onStats;
  onTransitionRef.current = onTransition;
  viewRectRef.current = viewRect;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.cursor = "grab";
    canvas.style.touchAction = "none";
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
        viewRect: viewRectRef.current,
      },
      [offscreen],
    );
    post({ type: "mode", mode: modeRef.current });

    // Pointer interaction: left-drag orbits, right-drag / shift-drag pans, wheel zooms, dblclick resets.
    let activePointerId: number | null = null;
    let dragMode: "orbit" | "pan" = "orbit";
    let lastX = 0;
    let lastY = 0;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 2 && e.button !== 1) return;
      activePointerId = e.pointerId;
      dragMode = e.button === 2 || e.button === 1 || e.shiftKey ? "pan" : "orbit";
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.style.cursor = "grabbing";
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture fails on synthetic events.
      }
      post({ type: "interact", active: true });
    };

    const onPointerMove = (e: PointerEvent) => {
      if (activePointerId !== e.pointerId) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      if (dx === 0 && dy === 0) return;
      const effectiveMode = e.shiftKey ? "pan" : dragMode;
      post(effectiveMode === "pan" ? { type: "pan", dx, dy } : { type: "orbit", dx, dy });
    };

    const endDrag = (e: PointerEvent) => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;
      canvas.style.cursor = "grab";
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Already released.
      }
      post({ type: "interact", active: false });
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      post({ type: "zoom", deltaY: e.deltaY });
    };

    const onDoubleClick = () => {
      post({ type: "resetCamera" });
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("dblclick", onDoubleClick);
    canvas.addEventListener("contextmenu", onContextMenu);

    let resizeTimer: number | null = null;
    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextW = Math.max(1, Math.round(entry.contentRect.width));
      const nextH = Math.max(1, Math.round(entry.contentRect.height));
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        post({
          type: "resize",
          width: nextW,
          height: nextH,
          dpr: getEffectiveDpr(),
          viewRect: viewRectRef.current,
        });
      }, RESIZE_DEBOUNCE_MS);
    });
    resizeObserver.observe(container);

    return () => {
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", endDrag);
      canvas.removeEventListener("pointercancel", endDrag);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("dblclick", onDoubleClick);
      canvas.removeEventListener("contextmenu", onContextMenu);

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

  useEffect(() => {
    if (events.length === 0 || events === lastEventsRef.current) return;
    lastEventsRef.current = events;
    workerRef.current?.postMessage({ type: "events", events: events.slice() } satisfies HeroRequest);
  }, [events]);

  useEffect(() => {
    modeRef.current = mode;
    workerRef.current?.postMessage({ type: "mode", mode } satisfies HeroRequest);
  }, [mode]);

  useEffect(() => {
    if (pinnedRef.current === pinned) return;
    pinnedRef.current = pinned;
    workerRef.current?.postMessage({ type: "pin", scene: pinned } satisfies HeroRequest);
  }, [pinned]);

  const viewX = viewRect?.x ?? null;
  const viewY = viewRect?.y ?? null;
  const viewW = viewRect?.width ?? null;
  const viewH = viewRect?.height ?? null;

  useEffect(() => {
    const nextRect =
      viewX !== null && viewY !== null && viewW !== null && viewH !== null
        ? { x: viewX, y: viewY, width: viewW, height: viewH }
        : null;
    workerRef.current?.postMessage({ type: "viewRect", rect: nextRect } satisfies HeroRequest);
  }, [viewX, viewY, viewW, viewH]);

  return (
    <div
      ref={containerRef}
      className={className}
      data-hud-hero="webgl2"
      style={{ position: "relative", overflow: "hidden" }}
    />
  );
}
