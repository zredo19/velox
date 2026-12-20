/**
 * HUD show-off mode shell. Lazy-loaded by App only while the mode is on; every style it brings
 * lives in hud.css under [data-hud-mode]. The real terminal (SplitView) is never re-parented:
 * hud.css moves it into the terminal slot, and this shell draws the frame around it.
 */
import "@fontsource-variable/jetbrains-mono";
import "./hud.css";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Maximize2, Minimize2, X } from "lucide-react";
import HudHero from "./hero/HudHero";
import type { HeroCallout, HeroPalette, HeroSceneId, HeroStats, HeroTransitionKind } from "./hero/types";
import type { HudEvent, HudSignals } from "./data/types";
import type { AgentActivity } from "../lib/agentActivity";
import type { SessionRecord, TeamSnapshot, UsageSnapshot } from "../types/ipc";
import { useT } from "../i18n";
import { CalloutLayer, type CalloutLayerHandle } from "./shell/Callouts";
import { setFramePaused } from "./shell/frameLoop";
import { useHeroMode } from "./shell/useHeroMode";

export interface HudModeProps {
  /** True during the 400 ms exit fade; App unmounts the HUD afterwards. */
  closing: boolean;
  sessions: SessionRecord[];
  activeSessionId: string | null;
  activity: Record<string, AgentActivity | null>;
  workingSinceRef: RefObject<Record<string, number>>;
  team: TeamSnapshot | null;
  usageSnapshot: UsageSnapshot | null;
  onExit: () => void;
}

const DEFAULT_PALETTE: HeroPalette = {
  bg: "#050507",
  primary: "#7cf7d4",
  secondary: "#c084fc",
  accent: "#ff5fa2",
  ink: "#e6e9ef",
};

const BOOT_MS = 1200;
const BANNER_MS = 1800;

export default function HudMode({ closing, sessions, activeSessionId, onExit }: HudModeProps) {
  const t = useT();
  const mode = useHeroMode();
  const [focus, setFocus] = useState(false);
  const [booting, setBooting] = useState(true);
  const [scene, setScene] = useState<{ id: HeroSceneId | null; title: string; palette: HeroPalette }>({
    id: null,
    title: "VELOX // STANDBY",
    palette: DEFAULT_PALETTE,
  });
  const [flash, setFlash] = useState(0);
  const [banner, setBanner] = useState<{ key: number; text: string } | null>(null);
  const statsRef = useRef<HeroStats | null>(null);
  const calloutsRef = useRef<CalloutLayerHandle | null>(null);

  // T5 replaces these with useHudSignals().
  const signals: HudSignals | null = null;
  const events: readonly HudEvent[] = useMemo(() => [], []);

  useEffect(() => {
    const timer = window.setTimeout(() => setBooting(false), BOOT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    setFramePaused(mode === "paused");
  }, [mode]);
  useEffect(() => () => setFramePaused(false), []);

  // TURN COMPLETE banner.
  useEffect(() => {
    const done = events.filter((e) => e.kind === "turn-complete");
    if (done.length === 0) return;
    const last = done[done.length - 1];
    const title = sessions.find((s) => s.id === last.sessionId)?.title ?? "";
    setBanner({ key: last.at, text: title });
    const timer = window.setTimeout(() => setBanner(null), BANNER_MS);
    return () => window.clearTimeout(timer);
  }, [events, sessions]);

  const handleScene = useCallback((s: { id: HeroSceneId; title: string; palette: HeroPalette }) => {
    setScene({ id: s.id, title: s.title, palette: s.palette });
  }, []);
  const handleCallouts = useCallback((c: HeroCallout[]) => calloutsRef.current?.push(c), []);
  const registerCallouts = useCallback((h: CalloutLayerHandle | null) => {
    calloutsRef.current = h;
  }, []);
  const handleStats = useCallback((s: HeroStats) => {
    statsRef.current = s;
  }, []);
  const handleTransition = useCallback((kind: HeroTransitionKind) => {
    if (kind === "iris") setFlash((n) => n + 1);
  }, []);

  const active = sessions.find((s) => s.id === activeSessionId) ?? null;
  const style = {
    "--hud-accent": scene.palette.primary,
    "--hud-accent-2": scene.palette.secondary,
    "--hud-accent-3": scene.palette.accent,
    "--hud-ink": scene.palette.ink,
  } as CSSProperties;

  return (
    <div
      className="hud-root"
      style={style}
      data-hud-focus={focus ? "" : undefined}
      data-hud-booting={booting ? "" : undefined}
      data-hud-out={closing ? "" : undefined}
    >
      <div className="hud-hero-slot hud-reveal" style={{ "--i": 0 } as CSSProperties}>
        <HudHero
          className="hud-hero"
          signals={signals}
          events={events}
          pinned={null}
          mode={mode}
          onScene={handleScene}
          onCallouts={handleCallouts}
          onStats={handleStats}
          onTransition={handleTransition}
        />
        <CalloutLayer register={registerCallouts} />
        <div className="hud-hero-title">
          <span className="hud-hero-title-main">{scene.title}</span>
          <span className="hud-hero-title-sub">HERO // {mode.toUpperCase()}</span>
        </div>
        <Brackets />
        {banner && (
          <div key={banner.key} className="hud-banner">
            <span className="hud-banner-main">TURN COMPLETE</span>
            {banner.text && <span className="hud-banner-sub">{banner.text}</span>}
          </div>
        )}
      </div>

      <header className="hud-top hud-reveal" style={{ "--i": 1 } as CSSProperties}>
        <span className="hud-brand">VELOX</span>
        <span className="hud-label">{scene.title}</span>
        <span className="hud-top-fill" />
        <button type="button" className="hud-icon-btn" onClick={onExit} title={t("hud.exit")} aria-label={t("hud.exit")}>
          <X aria-hidden="true" />
        </button>
      </header>

      <aside className="hud-right">
        {["SESSION ROUTER", "QUOTA", "EVIDENCE MATRIX", "HANDOFFS", "THROUGHPUT"].map((name, i) => (
          <section key={name} className="hud-panel hud-reveal" style={{ "--i": i + 2 } as CSSProperties}>
            <h3 className="hud-panel-title">{name}</h3>
          </section>
        ))}
      </aside>

      <section className="hud-term-frame hud-reveal" style={{ "--i": 3 } as CSSProperties}>
        <div className="hud-term-head">
          <span className="hud-live-dot" />
          <span className="hud-label hud-term-title">LIVE // {active?.title ?? "NO SESSION"}</span>
          <button
            type="button"
            className="hud-chip-btn"
            onClick={() => setFocus((v) => !v)}
            aria-pressed={focus}
            title={t("hud.focus")}
            aria-label={t("hud.focus")}
          >
            {focus ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
            FOCUS
          </button>
        </div>
        <Brackets />
      </section>

      <section className="hud-log hud-panel hud-reveal" style={{ "--i": 4 } as CSSProperties}>
        <h3 className="hud-panel-title">EVENT LOG</h3>
      </section>

      <footer className="hud-ticker hud-reveal" style={{ "--i": 5 } as CSSProperties} />

      {flash > 0 && <div key={flash} className="hud-flash" aria-hidden="true" />}
      <div className="hud-boot" aria-hidden="true">
        <div className="hud-boot-scan" />
        <div className="hud-boot-text">SYSTEM ONLINE</div>
      </div>
    </div>
  );
}

function Brackets() {
  return (
    <span className="hud-brackets" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
