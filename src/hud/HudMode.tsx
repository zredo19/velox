/**
 * HUD show-off mode shell. Lazy-loaded by App only while the mode is on; every style it brings
 * lives in hud.css under [data-hud-mode]. The real terminal (SplitView) is never re-parented:
 * hud.css moves it into the terminal slot, and this shell draws the frame around it.
 */
import "@fontsource-variable/jetbrains-mono";
import "./hud.css";
import "./hudChrome.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import HudHero from "./hero/HudHero";
import type { HeroViewRect } from "./hero/protocol";
import type { HeroCallout, HeroPalette, HeroSceneId, HeroStats, HeroTransitionKind } from "./hero/types";
import type { HudEvent, HudSignals } from "./data/types";
import { useHudData } from "./data/useHudData";
import type { AgentActivity } from "../lib/agentActivity";
import type { SessionRecord, TeamSnapshot, UsageSnapshot } from "../types/ipc";
import { useT } from "../i18n";
import { CalloutLayer, type CalloutLayerHandle } from "./shell/Callouts";
import { setFramePaused } from "./shell/frameLoop";
import { useHeroMode } from "./shell/useHeroMode";
import { Brackets } from "./panels/Primitives";
import { TopStrip } from "./panels/TopStrip";
import { LeftStatColumn } from "./panels/LeftStatColumn";
import { KpiRow } from "./panels/KpiRow";
import { SessionRouter } from "./panels/SessionRouter";
import { QuotaGauges } from "./panels/QuotaGauges";
import { EvidenceMatrix } from "./panels/EvidenceMatrix";
import { Handoffs } from "./panels/Handoffs";
import { Throughput } from "./panels/Throughput";
import { ToolCodePanel } from "./panels/ToolCodePanel";
import { EventLog } from "./panels/EventLog";
import { Ticker } from "./panels/Ticker";

export interface HudModeData {
  signals: HudSignals | null;
  events: readonly HudEvent[];
  log: readonly HudEvent[];
}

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
  /** Optional injected data (used by the dev shell preview to supply mocks). */
  data?: HudModeData;
  /** Optional pinned hero scene (used by dev preview / screenshot capture). */
  pinnedScene?: HeroSceneId | null;
  /** Optional initial cinema state (used by dev preview / screenshot capture). */
  initialCinema?: boolean;
}

const DEFAULT_PALETTE: HeroPalette = {
  bg: "#050507",
  primary: "#7cf7d4",
  secondary: "#c084fc",
  accent: "#ff5fa2",
  ink: "#e6e9ef",
};

const BOOT_MS = 850;
const BANNER_MS = 1600;
const PANEL_THROTTLE_MS = 250;
const PULSE_MS = 380;

function useThrottledPanelData(signals: HudSignals | null, log: readonly HudEvent[]) {
  const [snap, setSnap] = useState<{ signals: HudSignals | null; log: readonly HudEvent[] }>({
    signals,
    log,
  });
  const lastMsRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<{ signals: HudSignals | null; log: readonly HudEvent[] } | null>(null);

  useEffect(() => {
    const now = performance.now();
    const elapsed = now - lastMsRef.current;
    if (elapsed >= PANEL_THROTTLE_MS || snap.signals === null) {
      lastMsRef.current = now;
      pendingRef.current = null;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setSnap({ signals, log });
      return;
    }
    pendingRef.current = { signals, log };
    if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const latest = pendingRef.current;
        pendingRef.current = null;
        if (latest) {
          lastMsRef.current = performance.now();
          setSnap(latest);
        }
      }, PANEL_THROTTLE_MS - elapsed);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signals, log]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return snap;
}

export default function HudMode({
  closing,
  sessions,
  activeSessionId,
  activity,
  workingSinceRef,
  team,
  usageSnapshot,
  onExit,
  data,
  pinnedScene = null,
  initialCinema = false,
}: HudModeProps) {
  const t = useT();
  const mode = useHeroMode();
  const [focus, setFocus] = useState(false);
  const [cinema, setCinema] = useState(initialCinema);
  const [booting, setBooting] = useState(true);
  const [viewRect, setViewRect] = useState<HeroViewRect | null>(null);
  const [scene, setScene] = useState<{ id: HeroSceneId | null; title: string; palette: HeroPalette }>({
    id: null,
    title: "VELOX // STANDBY",
    palette: DEFAULT_PALETTE,
  });
  const [flash, setFlash] = useState(0);
  const [banner, setBanner] = useState<{ key: number; text: string } | null>(null);
  const [pulse, setPulse] = useState({ router: false, kpi: false, code: false, stats: false });
  const stageRef = useRef<HTMLDivElement | null>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const statsRef = useRef<HeroStats | null>(null);
  const calloutsRef = useRef<CalloutLayerHandle | null>(null);

  const hookData = useHudData(
    { sessions, activeSessionId, activity, workingSinceRef, team, usageSnapshot },
    !data,
  );
  const { signals, events, log } = data ?? hookData;

  const panelData = useThrottledPanelData(signals, log);
  const panelSessions = panelData.signals?.sessions ?? [];
  const panelLinks = panelData.signals?.links ?? [];
  const activeCount = panelData.signals?.counts.working ?? 0;
  const nowMs = panelData.signals?.at ?? Date.now();

  useEffect(() => {
    const timer = window.setTimeout(() => setBooting(false), BOOT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    setFramePaused(mode === "paused");
  }, [mode]);
  useEffect(() => () => setFramePaused(false), []);

  // Track the open window rect relative to the full-bleed hero stage so the 3D subject centers there.
  const measureViewRect = useCallback(() => {
    if (cinema) {
      setViewRect((prev) => (prev === null ? prev : null));
      return;
    }
    const stage = stageRef.current;
    const slot = slotRef.current;
    if (!stage || !slot) return;
    const sr = stage.getBoundingClientRect();
    const wr = slot.getBoundingClientRect();
    if (wr.width < 1 || wr.height < 1 || sr.width < 1 || sr.height < 1) return;
    const next: HeroViewRect = {
      x: Math.round(wr.left - sr.left),
      y: Math.round(wr.top - sr.top),
      width: Math.round(wr.width),
      height: Math.round(wr.height),
    };
    setViewRect((prev) =>
      prev &&
      Math.abs(prev.x - next.x) < 1 &&
      Math.abs(prev.y - next.y) < 1 &&
      Math.abs(prev.width - next.width) < 1 &&
      Math.abs(prev.height - next.height) < 1
        ? prev
        : next,
    );
  }, [cinema]);

  useLayoutEffect(() => {
    measureViewRect();
  }, [measureViewRect, focus, cinema]);

  useEffect(() => {
    const stage = stageRef.current;
    const slot = slotRef.current;
    if (!stage || !slot) return;
    const ro = new ResizeObserver(measureViewRect);
    ro.observe(stage);
    ro.observe(slot);
    return () => ro.disconnect();
  }, [measureViewRect]);

  const toggleCinema = useCallback(() => setCinema((v) => !v), []);

  // Staggered border flicker pulses on incoming events (transform/opacity only).
  useEffect(() => {
    if (events.length === 0) return;
    const hasTurn = events.some((e) => e.kind === "turn-complete" || e.kind === "turn-start" || e.kind === "blocked");
    const hasAction = events.some((e) => e.kind === "action");
    const hasMsg = events.some((e) => e.kind === "message" || e.kind === "spawn");
    if (!hasTurn && !hasAction && !hasMsg) return;
    setPulse({
      router: hasTurn || hasMsg,
      kpi: hasTurn,
      code: hasAction,
      stats: hasTurn || hasMsg,
    });
    const timer = window.setTimeout(
      () => setPulse({ router: false, kpi: false, code: false, stats: false }),
      PULSE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [events]);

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

  const active = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );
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
      data-hud-cinema={cinema ? "" : undefined}
      data-hud-booting={booting ? "" : undefined}
      data-hud-out={closing ? "" : undefined}
    >
      <div ref={stageRef} className="hud-hero-stage">
        <HudHero
          className="hud-hero"
          signals={signals}
          events={events}
          pinned={pinnedScene}
          mode={mode}
          viewRect={viewRect}
          onScene={handleScene}
          onCallouts={handleCallouts}
          onStats={handleStats}
          onTransition={handleTransition}
        />
        <CalloutLayer register={registerCallouts} />
      </div>

      <LeftStatColumn signals={panelData.signals} palette={scene.palette} pulsed={pulse.stats} />

      <div ref={slotRef} className="hud-hero-slot hud-reveal" style={{ "--i": 0 } as CSSProperties}>
        <div className="hud-hero-title">
          <span className="hud-hero-title-main">{scene.title}</span>
          <span className="hud-hero-title-sub">
            HERO // {mode.toUpperCase()} · {panelSessions.length} NODES
          </span>
        </div>
        <Brackets />
        {banner && (
          <div key={banner.key} className="hud-banner">
            <span className="hud-banner-main">TURN COMPLETE</span>
            {banner.text && <span className="hud-banner-sub">{banner.text}</span>}
          </div>
        )}
      </div>

      <KpiRow signals={panelData.signals} pulsed={pulse.kpi} />

      <TopStrip
        sceneTitle={scene.title}
        mode={mode}
        signals={panelData.signals}
        statsRef={statsRef}
        cinema={cinema}
        onToggleCinema={toggleCinema}
        exitLabel={t("hud.exit")}
        onExit={onExit}
      />

      <aside className="hud-right">
        <SessionRouter sessions={panelSessions} activeCount={activeCount} pulsed={pulse.router} />
        <QuotaGauges signals={panelData.signals} pulsed={pulse.kpi} />
        <EvidenceMatrix sessions={panelSessions} palette={scene.palette} />
        <Handoffs log={panelData.log} links={panelLinks} sessions={panelSessions} nowMs={nowMs} />
        <Throughput signals={panelData.signals} palette={scene.palette} />
      </aside>

      <section className="hud-term-frame hud-reveal" style={{ "--i": 3 } as CSSProperties}>
        <div className="hud-term-head">
          <span className="hud-live-dot" data-mode={mode} />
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

      <ToolCodePanel sessions={panelSessions} nowMs={nowMs} pulsed={pulse.code} />

      <EventLog log={panelData.log} sessions={panelSessions} />

      <Ticker
        log={panelData.log}
        sessions={panelSessions}
        turnsToday={panelData.signals?.totals.turnsToday ?? null}
        mode={mode}
      />

      {flash > 0 && <div key={flash} className="hud-flash" aria-hidden="true" />}
      <div className="hud-boot" aria-hidden="true">
        <div className="hud-boot-scan" />
        <div className="hud-boot-text">SYSTEM ONLINE</div>
      </div>
    </div>
  );
}
