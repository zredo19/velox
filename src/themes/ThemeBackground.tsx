import { memo, useEffect, useRef, useState } from "react";
import cosmicNebulaVeilUrl from "../assets/cosmic-nebula-veil.jpg";
import { getAmbient, subscribeAmbient } from "../lib/ambient";
import type { AgentTheme, Rect, SceneAmbientSignals, SceneMode } from "./types";
import { createThrottledAmbientSender } from "./ambientBridge";
import { runScene, type SceneLoop } from "./shared/sceneLoop";
import type { SceneWorkerReply, SceneWorkerRequest } from "./sceneWorkerProtocol";
import {
  DEFAULT_SCENE_INTENSITY,
  SCENE_INTENSITY_OPACITY,
  type SceneIntensity,
} from "./sceneIntensity";

const MAX_DPR = 1.25;
/** Every sprite scene has 4 layers: starfield, sky, emblem, mascot. */
const SCENE_LAYER_COUNT = 4;
/** After this long without window focus, slow mode drops to paused (0% CPU/GPU). */
const UNFOCUSED_PAUSE_MS = 15_000;

/* Attributes that let the scene escape <main> and also run behind the sidebar (see index.css). */
const ROW_ATTR = "data-velox-scene";
const MAIN_ATTR = "data-velox-scene-main";

const CAN_USE_WORKER =
  typeof Worker !== "undefined" &&
  typeof OffscreenCanvas !== "undefined" &&
  typeof HTMLCanvasElement !== "undefined" &&
  "transferControlToOffscreen" in HTMLCanvasElement.prototype;

/** Focused: adaptive up to 144 fps for lightweight emblem/mascot layers, 30 fps sky. Unfocused: 2 fps for 15s then paused. Hidden / minimised: paused. */
function currentMode(): SceneMode {
  if (document.hidden) return "paused";
  return document.hasFocus() ? "live" : "slow";
}

/** What the effect talks to: the scene worker, or the same loop on the main thread. */
interface Driver {
  switchTheme(theme: AgentTheme): void;
  resize(width: number, height: number, dpr: number, contentLeft: number): void;
  setMode(mode: SceneMode): void;
  setAmbient(signals: SceneAmbientSignals): void;
  dispose(): void;
}

function SceneLayers({ theme }: { theme: AgentTheme }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const driverRef = useRef<Driver | null>(null);
  const themeRef = useRef<AgentTheme>(theme);
  themeRef.current = theme;
  const [ready, setReady] = useState(false);

  // Mount the canvas host + single worker once while an animated scene is visible;
  // theme switches hot-swap inside the existing worker instead of respawning it.
  useEffect(() => {
    setReady(false);
    const host = hostRef.current;
    if (!host) return;

    // The wallpaper covers the whole row (sidebar + terminal area): <main> stops being the
    // containing block, and the translucent sidebar shows the sky through it.
    const main = host.closest("main");
    const row = main?.parentElement ?? null;
    main?.setAttribute(MAIN_ATTR, "");
    row?.setAttribute(ROW_ATTR, "");

    // Deliberately ignores prefers-reduced-motion: Windows reports it whenever "animation
    // effects" are off for performance. The "Animated backgrounds" setting is the switch.
    let canvases: HTMLCanvasElement[] = [];
    let lastResize: [number, number, number, number] | null = null;
    let lastAmbient: SceneAmbientSignals | null = null;
    let mode = currentMode();
    let revealed = false;
    let pauseTimer: number | undefined;

    const makeCanvases = (count: number) => {
      for (const canvas of canvases) canvas.remove();
      canvases = Array.from({ length: count }, () => {
        const canvas = document.createElement("canvas");
        canvas.style.position = "absolute";
        host.appendChild(canvas);
        return canvas;
      });
    };

    const applyLayout = (boxes: Rect[], backdrop: string) => {
      host.style.background = `${backdrop}, ${themeRef.current.background}`;
      boxes.forEach((box, i) => {
        const style = canvases[i]?.style;
        if (!style) return;
        style.left = `${box.x}px`;
        style.top = `${box.y}px`;
        style.width = `${box.width}px`;
        style.height = `${box.height}px`;
      });
      if (!revealed) {
        revealed = true;
        setReady(true);
      }
    };

    const startOnMainThread = (initialTheme: AgentTheme): Driver => {
      let loop: SceneLoop | null = null;
      let disposed = false;
      let mountSeq = 0;
      const mount = (nextTheme: AgentTheme) => {
        const seq = ++mountSeq;
        loop?.dispose();
        loop = null;
        if (!nextTheme.hasScene) return;
        void import("./sceneFactories")
          .then(({ createSceneById }) => {
            if (disposed || seq !== mountSeq) return;
            const scene = createSceneById(nextTheme.id, nextTheme.mode);
            if (!scene) return;
            if (canvases.length !== scene.layers.length) {
              makeCanvases(scene.layers.length);
            }
            loop = runScene(scene, canvases, applyLayout);
            if (lastAmbient) loop.setAmbient(lastAmbient);
            if (lastResize) loop.resize(...lastResize);
            loop.setMode(mode);
          })
          .catch(() => {
            // Ignore failed lazy scene chunk load
          });
      };
      mount(initialTheme);
      return {
        switchTheme: mount,
        resize: (width, height, dpr, contentLeft) =>
          loop?.resize(width, height, dpr, contentLeft),
        setMode: (next) => loop?.setMode(next),
        setAmbient: (signals) => loop?.setAmbient(signals),
        dispose: () => {
          disposed = true;
          mountSeq += 1;
          loop?.dispose();
          loop = null;
        },
      };
    };

    const startWorker = (initialTheme: AgentTheme): Driver => {
      makeCanvases(SCENE_LAYER_COUNT);
      const worker = new Worker(new URL("./sceneWorker.ts", import.meta.url), { type: "module" });
      const send = (message: SceneWorkerRequest, transfer: Transferable[] = []) =>
        worker.postMessage(message, transfer);
      worker.onmessage = ({ data }: MessageEvent<SceneWorkerReply>) => {
        if (data.type === "layout") applyLayout(data.boxes, data.backdrop);
      };
      // If the worker cannot start, the transferred canvases are lost: start over here.
      worker.onerror = () => {
        worker.terminate();
        driver = startOnMainThread(themeRef.current);
        driverRef.current = driver;
      };
      const offscreen = canvases.map((canvas) => canvas.transferControlToOffscreen());
      send(
        { type: "init", kind: initialTheme.id, mode: initialTheme.mode, canvases: offscreen },
        offscreen,
      );
      return {
        switchTheme: (nextTheme) =>
          send({ type: "switch", kind: nextTheme.id, mode: nextTheme.mode }),
        resize: (width, height, dpr, contentLeft) =>
          send({ type: "resize", width, height, dpr, contentLeft }),
        setMode: (next) => send({ type: "mode", mode: next }),
        setAmbient: (signals) => send({ type: "ambient", ...signals }),
        dispose: () => {
          send({ type: "dispose" });
          worker.terminate();
        },
      };
    };

    let driver: Driver = CAN_USE_WORKER
      ? startWorker(themeRef.current)
      : startOnMainThread(themeRef.current);
    driverRef.current = driver;

    let lastSize = "";
    let resizeTimer: number | undefined;
    const applyResize = () => {
      const { clientWidth: width, clientHeight: height } = host;
      if (width < 1 || height < 1) return;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const contentLeft = main
        ? Math.max(0, Math.round(main.getBoundingClientRect().left - host.getBoundingClientRect().left))
        : 0;
      // Both observed elements report the same change; rebuild once.
      const size = `${width}x${height}@${dpr}+${contentLeft}`;
      if (size === lastSize) return;
      lastSize = size;
      lastResize = [width, height, dpr, contentLeft];
      driver.resize(width, height, dpr, contentLeft);
    };

    const scheduleResize = () => {
      // First layout runs synchronously; subsequent resizes (e.g. sidebar transition or
      // window drag) are debounced so clouds/halo sprites are not rebuilt mid-animation.
      if (!lastSize) {
        applyResize();
        return;
      }
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(applyResize, 80);
    };

    const observer = new ResizeObserver(scheduleResize);
    observer.observe(host);
    // Toggling the sidebar resizes <main> but not the row.
    if (main) observer.observe(main);

    const applyMode = (nextMode: SceneMode) => {
      window.clearTimeout(pauseTimer);
      pauseTimer = undefined;
      mode = nextMode;
      driver.setMode(mode);
      if (mode === "slow") {
        pauseTimer = window.setTimeout(() => {
          pauseTimer = undefined;
          if (!document.hasFocus() && mode === "slow") {
            mode = "paused";
            driver.setMode("paused");
          }
        }, UNFOCUSED_PAUSE_MS);
      }
    };

    const ambientSender = createThrottledAmbientSender((signals) => {
      lastAmbient = signals;
      driver.setAmbient(signals);
    });
    const pushAmbient = () => ambientSender.push(getAmbient());
    const unsubscribeAmbient = subscribeAmbient(pushAmbient);

    pushAmbient();
    applyResize();
    applyMode(mode);

    const updateMode = () => applyMode(currentMode());
    const wakeOnHover = () => {
      if (!document.hidden && !document.hasFocus() && mode === "paused") {
        applyMode("slow");
      }
    };
    window.addEventListener("focus", updateMode);
    window.addEventListener("blur", updateMode);
    document.addEventListener("visibilitychange", updateMode);
    document.addEventListener("pointerenter", wakeOnHover);

    return () => {
      unsubscribeAmbient();
      ambientSender.dispose();
      window.clearTimeout(resizeTimer);
      window.clearTimeout(pauseTimer);
      window.removeEventListener("focus", updateMode);
      window.removeEventListener("blur", updateMode);
      document.removeEventListener("visibilitychange", updateMode);
      document.removeEventListener("pointerenter", wakeOnHover);
      observer.disconnect();
      driverRef.current = null;
      driver.dispose();
      for (const canvas of canvases) canvas.remove();
      main?.removeAttribute(MAIN_ATTR);
      row?.removeAttribute(ROW_ATTR);
    };
  }, []);

  const themeKey = `${theme.id}:${theme.mode}`;
  const prevThemeKeyRef = useRef(themeKey);
  useEffect(() => {
    if (prevThemeKeyRef.current === themeKey) return;
    prevThemeKeyRef.current = themeKey;
    driverRef.current?.switchTheme(theme);
  }, [theme, themeKey]);

  return (
    <div
      ref={hostRef}
      style={{ contain: "strict" }}
      className={`absolute inset-0 overflow-hidden transition-opacity duration-300 ease-out ${
        ready ? "opacity-100" : "opacity-0"
      }`}
    />
  );
}

export const ThemeBackground = memo(function ThemeBackground({
  theme,
  intensity = DEFAULT_SCENE_INTENSITY,
}: {
  theme: AgentTheme;
  intensity?: SceneIntensity;
}) {
  if (!theme.hasScene) return null;
  const { scene, emblem } = SCENE_INTENSITY_OPACITY[intensity];

  return (
    <div
      aria-hidden="true"
      className="velox-scene absolute inset-0 pointer-events-none"
      // Plain CSS opacity: the GPU compositor applies it, so the scene loop does no extra work.
      style={
        {
          "--velox-scene-opacity": scene,
          "--velox-emblem-opacity": emblem,
        } as React.CSSProperties
      }
    >
      <SceneLayers theme={theme} />
      {theme.mode === "dark" && (
        <img
          src={cosmicNebulaVeilUrl}
          alt=""
          decoding="async"
          className="velox-cosmic-veil pointer-events-none absolute inset-0 h-full w-full object-cover select-none"
        />
      )}
    </div>
  );
});
