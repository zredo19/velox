import { lazy, memo, Suspense, useEffect, useRef, useState } from "react";
import {
  CloudRain,
  Headphones,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  Radio,
  Sparkles,
  Timer,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  Waves,
} from "lucide-react";
import {
  FOCUS_OPTIONS,
  addStation,
  allStations,
  clearFlowError,
  formatRemaining,
  playFlow,
  removeStation,
  setFlowVolume,
  setFocusMinutes,
  sourceName,
  toggleFlowMusic,
  toggleFocus,
  useFlow,
} from "../hooks/useFlow";
import { DEFAULT_STATIONS, GENERATIVE_SCENES, type GenerativeSceneId } from "../lib/flowMusic";
import { useT, type MessageKey } from "../i18n";
import { useSpotify } from "../hooks/useSpotify";
import { SPOTIFY_GREEN, SpotifyGlyph } from "./icons/SpotifyGlyph";

const SpotifyPanel = lazy(() => import("./SpotifyPanel"));

export type MusicTab = "flow" | "spotify";
const TAB_KEY = "velox.music.tab";
const EXPANDED_KEY = "velox.spotify.expanded";

function loadTab(): MusicTab {
  try {
    return localStorage.getItem(TAB_KEY) === "spotify" ? "spotify" : "flow";
  } catch {
    return "flow";
  }
}

function loadExpanded(): boolean {
  try {
    return localStorage.getItem(EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}

const SCENE_ICONS: Record<GenerativeSceneId, typeof Music> = {
  lofi: Music,
  ambient: Sparkles,
  rain: CloudRain,
  brown: Waves,
};

/** Three bouncing bars while music plays (GPU-composited via transform: scaleY). */
function Equalizer({ active, color }: { active: boolean; color?: string }) {
  return (
    <span className="flex items-end gap-[2px] h-3 w-3" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-[3px] h-full rounded-sm bg-[var(--velox-accent-soft)] will-change-transform"
          style={{
            transformOrigin: "bottom",
            ...(color ? { background: color } : {}),
            ...(active
              ? { animation: `velox-eq 0.9s ${i * 0.18}s ease-in-out infinite alternate` }
              : { transform: "scaleY(0.35)" }),
          }}
        />
      ))}
    </span>
  );
}

export function FlowPanel({
  onClose,
  anchorRef,
  ignoreRefs,
  initialTab,
  onTabChange,
}: {
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  ignoreRefs?: React.RefObject<HTMLElement | null>[];
  initialTab?: MusicTab;
  onTabChange?: (tab: MusicTab) => void;
}) {
  const t = useT();
  const flow = useFlow();
  const ref = useRef<HTMLDivElement | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [pinned, setPinned] = useState(false);
  const [expanded, setExpandedState] = useState<boolean>(loadExpanded);
  const [tab, setTabState] = useState<MusicTab>(() => initialTab ?? loadTab());
  const setTab = (next: MusicTab) => {
    setTabState(next);
    onTabChange?.(next);
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      /* storage unavailable */
    }
  };
  const toggleExpanded = () => {
    setExpandedState((prev) => {
      const next = !prev;
      try {
        if (next) localStorage.setItem(EXPANDED_KEY, "1");
        else localStorage.removeItem(EXPANDED_KEY);
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  };

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // When pinned, never steal Escape from terminals (Vim, agent TUIs, fzf).
        if (pinned && !ref.current?.contains(document.activeElement)) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (pinned) return;
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchorRef.current?.contains(target)) return;
      if (ignoreRefs?.some((r) => r.current?.contains(target))) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [onClose, anchorRef, ignoreRefs, pinned]);

  const urlValid = /^https?:\/\/\S+$/i.test(url.trim());
  const saveStation = () => {
    if (!name.trim() || !urlValid) return;
    addStation(name.trim(), url.trim());
    setName("");
    setUrl("");
    setAdding(false);
  };

  const isOn = (key: string) => flow.selected === key && (flow.playing || flow.loading);
  const itemClass = (key: string) =>
    `w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer border ${
      flow.selected === key
        ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/35"
        : "border-transparent hover:bg-[var(--velox-hover)]"
    }`;

  const VolumeIcon = flow.volume === 0 ? VolumeX : flow.volume < 0.5 ? Volume1 : Volume2;
  const focusRunning = flow.focusEndsAt !== null;

  const spotifyExpanded = tab === "spotify" && expanded;

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t("flow.panel.aria")}
      className={`fixed right-3 top-11 z-[var(--velox-z-popover)] max-w-[calc(100vw-1.5rem)] rounded-[var(--velox-radius-lg)] bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] flex flex-col overflow-hidden animate-velox-pop-in transition-[width,height] duration-200 ease-out ${
        tab === "spotify"
          ? spotifyExpanded
            ? "w-[488px] h-[min(740px,86vh)]"
            : "w-[396px] h-[min(648px,82vh)]"
          : "w-[368px] max-h-[78vh]"
      }`}
    >
      <div className="flex items-center gap-1 px-2 pt-2 pb-1.5 border-b border-[var(--velox-border-subtle)]/70" role="tablist">
        {(
          [
            ["flow", t("flow.tab.flow"), <Headphones key="i" className="w-3.5 h-3.5" />],
            ["spotify", t("flow.tab.spotify"), <SpotifyGlyph key="i" className="w-3.5 h-3.5" />],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex-1 h-7 flex items-center justify-center gap-1.5 rounded-lg text-[12px] transition-colors cursor-pointer ${
              tab === id
                ? "bg-[var(--velox-active)] text-[var(--velox-ink)] font-medium"
                : "text-[var(--velox-ink-muted)] hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)]"
            }`}
          >
            {icon}
            {label}
          </button>
        ))}

        <div className="flex items-center gap-0.5 pl-1 border-l border-[var(--velox-border-subtle)]">
          {tab === "spotify" && (
            <button
              type="button"
              onClick={toggleExpanded}
              title={expanded ? t("flow.panel.collapse") : t("flow.panel.expand")}
              aria-label={expanded ? t("flow.panel.collapse") : t("flow.panel.expand")}
              aria-pressed={expanded}
              className={`h-7 w-7 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                expanded
                  ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                  : "text-[var(--velox-ink-muted)] hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)]"
              }`}
            >
              {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setPinned((p) => !p)}
            title={pinned ? t("flow.panel.unpin") : t("flow.panel.pin")}
            aria-label={pinned ? t("flow.panel.unpin") : t("flow.panel.pin")}
            aria-pressed={pinned}
            className={`h-7 w-7 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
              pinned
                ? "bg-[var(--velox-active)] text-[var(--velox-accent-soft)]"
                : "text-[var(--velox-ink-muted)] hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)]"
            }`}
          >
            {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {tab === "spotify" ? (
        <Suspense
          fallback={
            <div className="flex-1 flex items-center justify-center text-[var(--velox-ink-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
            </div>
          }
        >
          <SpotifyPanel expanded={expanded} />
        </Suspense>
      ) : (
      <>
      {/* Flow mode */}
      <div className="px-3.5 pt-3 pb-3 border-b border-[var(--velox-border-subtle)] space-y-2.5">
        <div className="flex items-center gap-2">
          <Headphones className="w-4 h-4 text-[var(--velox-accent-soft)]" />
          <span className="text-[13px] font-medium text-[var(--velox-ink)]">{t("flow.title")}</span>
          <span className="ml-auto text-[11px] text-[var(--velox-ink-muted)] truncate">
            {flow.playing ? `♪ ${sourceName(flow.selected)}` : flow.loading ? t("flow.connecting") : ""}
          </span>
        </div>

        <button
          type="button"
          onClick={toggleFocus}
          className={`w-full h-10 rounded-lg flex items-center justify-center gap-2 text-[13px] font-semibold transition-all cursor-pointer ${
            focusRunning
              ? "bg-[var(--velox-active)] border border-[var(--velox-accent)]/40 text-[var(--velox-ink)]"
              : "bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] hover:brightness-110"
          }`}
        >
          <Timer className="w-4 h-4" />
          {focusRunning
            ? t("flow.end", { remaining: formatRemaining(flow.focusEndsAt!) })
            : t("flow.start", { minutes: flow.focusMinutes })}
        </button>

        <div className="flex items-center gap-1.5">
          {FOCUS_OPTIONS.map((m) => (
            <button
              key={m}
              type="button"
              disabled={focusRunning}
              onClick={() => setFocusMinutes(m)}
              className={`flex-1 h-6 rounded-md text-[11.5px] font-mono border transition-colors cursor-pointer disabled:cursor-default disabled:opacity-50 ${
                flow.focusMinutes === m
                  ? "bg-[var(--velox-accent)]/18 border-[var(--velox-accent)]/40 text-[var(--velox-ink)]"
                  : "border-[var(--velox-border)] text-[var(--velox-ink-muted)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              {t("flow.minutes", { n: m })}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleFlowMusic}
            aria-label={flow.playing ? t("flow.pause") : t("flow.play")}
            className="h-8 w-8 shrink-0 rounded-full flex items-center justify-center bg-[var(--velox-pill-bg)] border border-[var(--velox-pill-border)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer"
          >
            {flow.playing || flow.loading ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
          </button>
          <VolumeIcon className="w-3.5 h-3.5 text-[var(--velox-ink-muted)] shrink-0" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={flow.volume}
            onChange={(e) => setFlowVolume(Number(e.target.value))}
            aria-label={t("flow.volume")}
            className="flex-1 accent-[var(--velox-accent)] cursor-pointer"
          />
        </div>

        {flow.error && (
          <button
            type="button"
            onClick={clearFlowError}
            className="w-full text-left text-[11px] text-[var(--velox-danger-text)]"
          >
            {flow.error}
          </button>
        )}
      </div>

      <div className="overflow-y-auto p-2 space-y-3">
        <div>
          <div className="px-1.5 pb-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
            {t("flow.section.generative")}
          </div>
          {GENERATIVE_SCENES.map((scene) => {
            const key = `scene:${scene.id}`;
            const Icon = SCENE_ICONS[scene.id];
            return (
              <button key={key} type="button" onClick={() => void playFlow(key)} className={itemClass(key)}>
                <Icon className="w-4 h-4 text-[var(--velox-accent-soft)] shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] text-[var(--velox-ink)]">{t(`flow.scene.${scene.id}.name`)}</span>
                  <span className="block text-[11px] text-[var(--velox-ink-muted)] truncate">{t(`flow.scene.${scene.id}.desc`)}</span>
                </span>
                {isOn(key) && <Equalizer active={flow.playing} />}
              </button>
            );
          })}
        </div>

        <div>
          <div className="px-1.5 pb-1 flex items-center justify-between">
            <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
              {t("flow.section.radios")}
            </span>
            <button
              type="button"
              onClick={() => setAdding((v) => !v)}
              title={t("flow.addRadio.tooltip")}
              className="h-5 px-1.5 flex items-center gap-1 rounded text-[11px] text-[var(--velox-accent-soft)] hover:bg-[var(--velox-hover)] cursor-pointer"
            >
              <Plus className="w-3 h-3" />
              {t("common.add")}
            </button>
          </div>

          {adding && (
            <div className="mx-1 mb-2 p-2 rounded-lg border border-[var(--velox-border)] space-y-1.5">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("common.name")}
                className="w-full h-7 px-2 rounded-[var(--velox-radius-sm)] bg-[var(--velox-canvas)] border border-[var(--velox-border-strong)] text-[12px] text-[var(--velox-ink)]"
              />
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && saveStation()}
                placeholder="https://… (stream MP3/AAC)"
                className="w-full h-7 px-2 rounded-[var(--velox-radius-sm)] bg-[var(--velox-canvas)] border border-[var(--velox-border-strong)] text-[12px] font-mono text-[var(--velox-ink)]"
              />
              <button
                type="button"
                onClick={saveStation}
                disabled={!name.trim() || !urlValid}
                className="w-full h-7 rounded-md bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] text-[12px] font-semibold disabled:opacity-50 cursor-pointer disabled:cursor-default"
              >
                {t("flow.saveRadio")}
              </button>
            </div>
          )}

          {allStations(flow).map((station) => {
            const key = `radio:${station.id}`;
            const custom = !DEFAULT_STATIONS.some((s) => s.id === station.id);
            return (
              <div key={key} className="group relative">
                <button type="button" onClick={() => void playFlow(key)} className={itemClass(key)}>
                  <Radio className="w-4 h-4 text-[var(--velox-ink-secondary)] shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] text-[var(--velox-ink)]">{station.name}</span>
                    <span className="block text-[11px] text-[var(--velox-ink-muted)] truncate">
                      {custom ? t("flow.customStation") : t(`flow.station.${station.id}` as MessageKey)}
                    </span>
                  </span>
                  {isOn(key) && <Equalizer active={flow.playing} />}
                </button>
                {custom && (
                  <button
                    type="button"
                    onClick={() => removeStation(station.id)}
                    title={t("flow.removeRadio")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 h-6 w-6 hidden group-hover:flex items-center justify-center rounded text-[var(--velox-ink-soft)] hover:text-rose-500 bg-[var(--velox-elevated)] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      </>
      )}
    </div>
  );
}

/** Always-visible TitleBar Spotify trigger: compact icon when idle, live pill when a track is active. */
export const SpotifyTitleBarButton = memo(function SpotifyTitleBarButton({
  buttonRef,
  open,
  onClick,
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  onClick: () => void;
}) {
  const t = useT();
  const sp = useSpotify();
  const hasTrack = sp.track !== null;

  const tooltip = hasTrack && sp.track
    ? sp.playing
      ? t("titlebar.spotify.tooltipPlaying", { name: sp.track.name, artists: sp.track.artists })
      : t("titlebar.spotify.tooltipPaused", { name: sp.track.name, artists: sp.track.artists })
    : t("titlebar.spotify.tooltip");

  if (hasTrack && sp.track) {
    return (
      <button
        ref={buttonRef}
        type="button"
        onClick={onClick}
        title={tooltip}
        aria-label={t("titlebar.spotify.aria")}
        aria-expanded={open}
        style={{ boxShadow: open ? undefined : "var(--velox-pill-shadow)" }}
        className={`h-6 px-2 shrink-0 flex items-center gap-1.5 rounded-[var(--velox-radius-sm)] border text-[length:var(--velox-text-xs)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
          open
            ? "bg-[var(--velox-active)] border-[var(--velox-border-strong)] text-[var(--velox-ink)]"
            : "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
        }`}
      >
        {sp.playing ? (
          <Equalizer active color={SPOTIFY_GREEN} />
        ) : (
          <SpotifyGlyph className="w-3.5 h-3.5 shrink-0" />
        )}
        <span className="max-w-[116px] xl:max-w-[164px] truncate font-medium leading-none">
          {sp.track.name}
        </span>
      </button>
    );
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      title={tooltip}
      aria-label={t("titlebar.spotify.aria")}
      aria-expanded={open}
      className={`h-6 w-6 shrink-0 flex items-center justify-center rounded-[var(--velox-radius-sm)] transition-all duration-[var(--velox-dur-fast)] cursor-pointer ${
        open
          ? "bg-[var(--velox-active)] opacity-100"
          : "opacity-80 hover:opacity-100 hover:bg-[var(--velox-hover)]"
      }`}
    >
      <SpotifyGlyph className="w-3.5 h-3.5" />
    </button>
  );
});

/** TitleBar pill shown only while Flow ambient music or Focus countdown is active. */
export const FlowActiveChip = memo(function FlowActiveChip({
  buttonRef,
  open,
  onClick,
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  open: boolean;
  onClick: () => void;
}) {
  const t = useT();
  const flow = useFlow();
  const active = flow.playing || flow.loading;
  const focusRunning = flow.focusEndsAt !== null;

  if (!active && !focusRunning) return null;

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      title={t("flow.button.playing", { name: sourceName(flow.selected) })}
      aria-label={t("flow.button.aria")}
      aria-expanded={open}
      style={{ boxShadow: open ? undefined : "var(--velox-pill-shadow)" }}
      className={`h-6 px-2 shrink-0 flex items-center gap-1.5 rounded-[var(--velox-radius-sm)] border transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
        open
          ? "bg-[var(--velox-active)] border-[var(--velox-border-strong)] text-[var(--velox-ink)]"
          : "bg-[var(--velox-pill-bg)] border-[var(--velox-pill-border)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
      }`}
    >
      {active ? <Equalizer active={flow.playing} /> : <Headphones className="w-3.5 h-3.5" />}
      {focusRunning && (
        <span className="text-[11.5px] font-mono tabular-nums text-[var(--velox-accent-soft)]">
          {formatRemaining(flow.focusEndsAt!)}
        </span>
      )}
    </button>
  );
});

/** Title bar button: headphones, or a live equalizer and the focus countdown while playing. */
export const FlowMusicButton = memo(function FlowMusicButton({
  activeOnly = false,
}: {
  activeOnly?: boolean;
}) {
  const t = useT();
  const flow = useFlow();
  const sp = useSpotify();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const spotifyOn = sp.playing && !flow.playing && !flow.loading;
  const active = flow.playing || flow.loading || spotifyOn;
  const focusRunning = flow.focusEndsAt !== null;

  if (activeOnly && !active && !focusRunning && !open) {
    return null;
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={
          spotifyOn && sp.track
            ? t("flow.button.spotify", { name: sp.track.name, artists: sp.track.artists })
            : active
              ? t("flow.button.playing", { name: sourceName(flow.selected) })
              : t("flow.button.idle")
        }
        aria-label={t("flow.button.aria")}
        aria-expanded={open}
        className={`h-6 shrink-0 flex items-center gap-1.5 rounded-md transition-colors cursor-pointer ${
          active || focusRunning
            ? "px-2 bg-[var(--velox-pill-bg)] border border-[var(--velox-pill-border)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
            : "w-6 justify-center text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
        }`}
      >
        {spotifyOn ? (
          <Equalizer active color={SPOTIFY_GREEN} />
        ) : active ? (
          <Equalizer active={flow.playing} />
        ) : (
          <Headphones className="w-3.5 h-3.5" />
        )}
        {focusRunning && (
          <span className="text-[11.5px] font-mono tabular-nums text-[var(--velox-accent-soft)]">
            {formatRemaining(flow.focusEndsAt!)}
          </span>
        )}
      </button>
      {open && <FlowPanel onClose={() => setOpen(false)} anchorRef={btnRef} />}
    </>
  );
});
