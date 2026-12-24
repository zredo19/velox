/**
 * Dev-only full-viewport preview harness for the HUD hero engine and all five scenes.
 * Usage: http://localhost:1520/hud-preview.html (optional ?scene=loom|constellation|orbital|mono|cascade).
 */
import "@fontsource-variable/jetbrains-mono";
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { HudEvent, HudSignals } from "../data/types";
import HudHero from "../hero/HudHero";
import {
  HERO_SCENE_IDS,
  type HeroCallout,
  type HeroPalette,
  type HeroSceneId,
  type HeroStats,
  type HeroTransitionKind,
} from "../hero/types";
import { createMockSignalsGenerator, type MockSignalsGenerator } from "./mockSignals";

const EVENT_KINDS: readonly HudEvent["kind"][] = [
  "turn-start",
  "turn-complete",
  "blocked",
  "message",
  "spawn",
  "action",
];

function parseInitialScene(): HeroSceneId | null {
  const param = new URLSearchParams(window.location.search).get("scene");
  if (param && (HERO_SCENE_IDS as readonly string[]).includes(param)) {
    return param as HeroSceneId;
  }
  return null;
}

const glassPanel: React.CSSProperties = {
  background: "rgba(8, 7, 11, 0.72)",
  border: "1px solid rgba(255, 255, 255, 0.12)",
  backdropFilter: "blur(8px)",
  padding: "8px 10px",
  fontSize: "10px",
  letterSpacing: "0.1em",
  textTransform: "uppercase",
  fontVariantNumeric: "tabular-nums",
  pointerEvents: "auto",
};

const btnBase: React.CSSProperties = {
  background: "rgba(255, 255, 255, 0.04)",
  border: "1px solid rgba(255, 255, 255, 0.12)",
  color: "#e9dccf",
  fontFamily: "inherit",
  fontSize: "9px",
  letterSpacing: "0.1em",
  textTransform: "uppercase",
  padding: "4px 7px",
  cursor: "pointer",
};

function PreviewApp() {
  const initialPin = parseInitialScene();
  const genRef = useRef<MockSignalsGenerator | null>(null);
  if (!genRef.current) {
    genRef.current = createMockSignalsGenerator();
  }

  const [signals, setSignals] = useState<HudSignals>(() => genRef.current!.snapshot());
  const [events, setEvents] = useState<HudEvent[]>([]);
  const [pinned, setPinned] = useState<HeroSceneId | null>(initialPin);
  const [mode, setMode] = useState<"live" | "slow" | "paused">("live");
  const [activeScene, setActiveScene] = useState<{
    id: HeroSceneId;
    title: string;
    palette: HeroPalette;
  } | null>(null);
  const [stats, setStats] = useState<HeroStats>({ fps: 0, frameMs: 0, quality: 3 });
  const [callouts, setCallouts] = useState<HeroCallout[]>([]);
  const [lastTransition, setLastTransition] = useState<string | null>(null);
  const nextTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => {
      const tick = genRef.current!.next(250);
      setSignals(tick.signals);
      if (tick.events.length > 0) {
        setEvents(tick.events);
      }
    }, 250);
    return () => {
      window.clearInterval(id);
      if (nextTimerRef.current !== null) window.clearTimeout(nextTimerRef.current);
    };
  }, []);

  const handleScene = useCallback(
    (scene: { id: HeroSceneId; title: string; palette: HeroPalette }) => {
      setActiveScene(scene);
    },
    [],
  );

  const handleTransition = useCallback((kind: HeroTransitionKind, durationMs: number) => {
    setLastTransition(`${kind} · ${durationMs}ms`);
    window.setTimeout(() => {
      setLastTransition((curr) => (curr === `${kind} · ${durationMs}ms` ? null : curr));
    }, durationMs + 350);
  }, []);

  const fireEvent = (kind: HudEvent["kind"]) => {
    const ev = genRef.current!.makeEvent(kind);
    setEvents([ev]);
  };

  // Trigger a real transition to the next scene through the public HudHeroProps contract.
  const triggerNext = () => {
    const currentId = activeScene?.id ?? HERO_SCENE_IDS[0];
    const idx = HERO_SCENE_IDS.indexOf(currentId);
    const nextId = HERO_SCENE_IDS[(idx + 1) % HERO_SCENE_IDS.length];
    const wasUnpinned = pinned === null;
    setPinned(nextId);
    if (wasUnpinned) {
      if (nextTimerRef.current !== null) window.clearTimeout(nextTimerRef.current);
      nextTimerRef.current = window.setTimeout(() => {
        nextTimerRef.current = null;
        setPinned(null);
      }, 60);
    }
  };

  const togglePin = () => {
    if (pinned !== null) {
      setPinned(null);
    } else if (activeScene) {
      setPinned(activeScene.id);
    } else {
      setPinned(HERO_SCENE_IDS[0]);
    }
  };

  const accent = activeScene?.palette.primary ?? "#f2c7a0";

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}>
      <HudHero
        signals={signals}
        events={events}
        pinned={pinned}
        mode={mode}
        onScene={handleScene}
        onCallouts={setCallouts}
        onStats={setStats}
        onTransition={handleTransition}
        className="hud-preview-hero"
      />

      {/* Ensure the hero container spans full viewport */}
      <style>{`.hud-preview-hero { width: 100%; height: 100%; }`}</style>

      {/* Projected world-space callouts */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          overflow: "hidden",
        }}
      >
        {callouts
          .filter((c) => c.visible)
          .map((c) => {
            const borderColor =
              c.tone === "warn"
                ? "rgba(255, 118, 96, 0.72)"
                : c.tone === "accent"
                  ? "rgba(255, 244, 230, 0.72)"
                  : "rgba(242, 199, 160, 0.56)";
            return (
              <div
                key={c.id}
                style={{
                  position: "absolute",
                  left: `${c.x}px`,
                  top: `${c.y}px`,
                  transform: "translate(-50%, 16px)",
                  background: "rgba(6, 5, 8, 0.76)",
                  border: `1px solid ${borderColor}`,
                  padding: "4px 8px",
                  fontSize: "9px",
                  letterSpacing: "0.12em",
                  textTransform: "uppercase",
                  whiteSpace: "nowrap",
                  color: "#f3e8dc",
                }}
              >
                <div>{c.label}</div>
                {c.sub && (
                  <div style={{ fontSize: "8px", opacity: 0.65, marginTop: "2px" }}>{c.sub}</div>
                )}
              </div>
            );
          })}
      </div>

      {/* Minimal corner overlay controls */}
      <div
        style={{
          position: "absolute",
          inset: "12px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          pointerEvents: "none",
        }}
      >
        {/* Top bar */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <div style={glassPanel}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span
                style={{
                  width: "6px",
                  height: "6px",
                  background: accent,
                  display: "inline-block",
                }}
              />
              <span>VELOX // {activeScene?.title ?? "LOADING"}</span>
              {lastTransition && (
                <span style={{ color: accent, opacity: 0.9 }}>· {lastTransition}</span>
              )}
            </div>
            <div style={{ fontSize: "9px", opacity: 0.58, marginTop: "4px" }}>
              {signals.counts.working} WORKING · {signals.counts.blocked} BLOCKED ·{" "}
              {Math.round(signals.totals.bytesPerSec / 1024)} KB/S ·{" "}
              {pinned ? `PIN ${pinned}` : "AUTO 14-20S"}
            </div>
          </div>

          <div style={{ ...glassPanel, display: "flex", alignItems: "center", gap: "10px" }}>
            <span>{stats.fps} FPS</span>
            <span style={{ opacity: 0.65 }}>{stats.frameMs.toFixed(1)} MS</span>
            <span style={{ color: accent }}>Q{stats.quality}</span>
            <div style={{ display: "flex", gap: "3px" }}>
              {(["live", "slow", "paused"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  style={{
                    ...btnBase,
                    borderColor: mode === m ? accent : "rgba(255,255,255,0.12)",
                    color: mode === m ? accent : "#e9dccf",
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Bottom bar */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "8px" }}>
          <div style={{ ...glassPanel, display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap" }}>
            {HERO_SCENE_IDS.map((id) => {
              const isCurrent = activeScene?.id === id;
              const isPinned = pinned === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPinned(id)}
                  style={{
                    ...btnBase,
                    borderColor: isCurrent ? accent : "rgba(255,255,255,0.12)",
                    background: isPinned ? "rgba(242, 199, 160, 0.16)" : btnBase.background,
                    color: isCurrent ? accent : "#e9dccf",
                  }}
                >
                  {id}
                </button>
              );
            })}
            <span style={{ opacity: 0.25, margin: "0 2px" }}>|</span>
            <button type="button" onClick={triggerNext} style={btnBase}>
              next
            </button>
            <button
              type="button"
              onClick={togglePin}
              style={{
                ...btnBase,
                borderColor: pinned !== null ? accent : "rgba(255,255,255,0.12)",
                color: pinned !== null ? accent : "#e9dccf",
              }}
            >
              {pinned !== null ? "pinned" : "pin"}
            </button>
          </div>

          <div style={{ ...glassPanel, display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap" }}>
            <span style={{ opacity: 0.55, marginRight: "4px" }}>EVENTS</span>
            {EVENT_KINDS.map((kind) => (
              <button key={kind} type="button" onClick={() => fireEvent(kind)} style={btnBase}>
                {kind}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PreviewApp />
  </StrictMode>,
);
