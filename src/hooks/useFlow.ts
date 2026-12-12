import { useSyncExternalStore } from "react";
import { t } from "../i18n";
import { playCompletionSound } from "../lib/completionSound";
import {
  DEFAULT_STATIONS,
  GENERATIVE_SCENES,
  onRadioEnded,
  playSource,
  setMusicVolume,
  stopMusic,
  type FlowSource,
  type GenerativeSceneId,
  type RadioStation,
} from "../lib/flowMusic";

/** "scene:lofi" or "radio:<station id>". */
export type SourceKey = string;

export interface FlowState {
  playing: boolean;
  /** Source being loaded (radio streams take a moment). */
  loading: boolean;
  selected: SourceKey;
  volume: number;
  focusMinutes: number;
  /** Epoch ms when the focus session ends, or null when no session runs. */
  focusEndsAt: number | null;
  customStations: RadioStation[];
  error: string | null;
}

export const FOCUS_OPTIONS = [25, 50, 90];

const STORAGE_KEY = "velox.flow.v1";

function load(): FlowState {
  const base: FlowState = {
    playing: false,
    loading: false,
    selected: "scene:lofi",
    volume: 0.6,
    focusMinutes: 50,
    focusEndsAt: null,
    customStations: [],
    error: null,
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw) as Partial<FlowState>;
    return {
      ...base,
      selected: typeof saved.selected === "string" ? saved.selected : base.selected,
      volume: typeof saved.volume === "number" ? saved.volume : base.volume,
      focusMinutes: typeof saved.focusMinutes === "number" ? saved.focusMinutes : base.focusMinutes,
      customStations: Array.isArray(saved.customStations) ? saved.customStations : [],
    };
  } catch {
    return base;
  }
}

let state: FlowState = load();
const listeners = new Set<() => void>();
const completeListeners = new Set<() => void>();
let focusTimer: number | undefined;

/** Another music source (Spotify) that shares the title bar button and the shortcut. */
export interface ExternalPlayer {
  /** Flow music is about to play: the other source must go quiet. */
  onFlowStart: () => void;
  /** The shortcut / play button should act on this source instead of flow music. */
  handlesToggle: () => boolean;
  toggle: () => void;
  pause: () => void;
  isPlaying: () => boolean;
  /** What it plays, for tooltips. */
  label: () => string | null;
}

let external: ExternalPlayer | null = null;

export function registerExternalPlayer(player: ExternalPlayer): void {
  external = player;
}

export function externalPlayer(): ExternalPlayer | null {
  return external;
}
let unlistenRadio: (() => void) | undefined;

function persist() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        selected: state.selected,
        volume: state.volume,
        focusMinutes: state.focusMinutes,
        customStations: state.customStations,
      }),
    );
  } catch {
    /* storage full or unavailable */
  }
}

function set(patch: Partial<FlowState>) {
  state = { ...state, ...patch };
  persist();
  for (const l of listeners) l();
}

export function allStations(s: FlowState = state): RadioStation[] {
  return [...DEFAULT_STATIONS, ...s.customStations];
}

export function sourceFromKey(key: SourceKey): FlowSource | null {
  if (key.startsWith("scene:")) {
    const id = key.slice(6) as GenerativeSceneId;
    return GENERATIVE_SCENES.some((s) => s.id === id) ? { kind: "scene", id } : null;
  }
  if (key.startsWith("radio:")) {
    const station = allStations().find((s) => s.id === key.slice(6));
    return station ? { kind: "radio", station } : null;
  }
  return null;
}

export function sourceName(key: SourceKey): string {
  const src = sourceFromKey(key);
  if (!src) return "—";
  return src.kind === "scene"
    ? t(`flow.scene.${src.id}.name`)
    : src.station.name;
}

export async function playFlow(key: SourceKey = state.selected): Promise<void> {
  const source = sourceFromKey(key) ?? sourceFromKey("scene:lofi")!;
  unlistenRadio?.();
  unlistenRadio = undefined;
  external?.onFlowStart();
  set({ selected: key, loading: true, error: null });
  try {
    setMusicVolume(state.volume);
    await playSource(source);
    // A newer play/stop happened meanwhile.
    if (state.selected !== key || !state.loading) return;
    set({ playing: true, loading: false });
    if (source.kind === "radio") {
      unlistenRadio = onRadioEnded(() => set({ playing: false, error: t("flow.error.radioCut") }));
    }
  } catch {
    if (state.selected !== key) return;
    stopMusic(false);
    set({
      playing: false,
      loading: false,
      error:
        source.kind === "radio"
          ? t("flow.error.radioConnect", { name: source.station.name })
          : t("flow.error.audio"),
    });
  }
}

export function stopFlowMusic(): void {
  unlistenRadio?.();
  unlistenRadio = undefined;
  stopMusic(true);
  set({ playing: false, loading: false });
}

export function toggleFlowMusic(): void {
  if (state.playing || state.loading) stopFlowMusic();
  else if (external?.handlesToggle()) external.toggle();
  else void playFlow();
}

export function setFlowVolume(v: number): void {
  setMusicVolume(v);
  set({ volume: v });
}

export function setFocusMinutes(m: number): void {
  set({ focusMinutes: m });
}

function finishFocus() {
  window.clearInterval(focusTimer);
  focusTimer = undefined;
  set({ focusEndsAt: null });
  stopFlowMusic();
  if (external?.isPlaying()) external.pause();
  playCompletionSound(true);
  for (const l of completeListeners) l();
}

/** Start a focus session: music plus a countdown; music fades out at the end. */
export function startFocus(): void {
  window.clearInterval(focusTimer);
  set({ focusEndsAt: Date.now() + state.focusMinutes * 60_000 });
  if (!state.playing && !external?.isPlaying()) void playFlow();
  focusTimer = window.setInterval(() => {
    if (state.focusEndsAt && Date.now() >= state.focusEndsAt) finishFocus();
    else for (const l of listeners) l(); // let the countdown re-render
  }, 1000);
}

export function endFocus(): void {
  window.clearInterval(focusTimer);
  focusTimer = undefined;
  set({ focusEndsAt: null });
}

export function toggleFocus(): void {
  if (state.focusEndsAt) {
    endFocus();
    stopFlowMusic();
  } else startFocus();
}

export function addStation(name: string, url: string): void {
  const id = `custom-${Date.now().toString(36)}`;
  set({ customStations: [...state.customStations, { id, name, url }] });
}

export function removeStation(id: string): void {
  const wasSelected = state.selected === `radio:${id}`;
  if (wasSelected && state.playing) stopFlowMusic();
  set({
    customStations: state.customStations.filter((s) => s.id !== id),
    ...(wasSelected ? { selected: "scene:lofi" } : {}),
  });
}

export function clearFlowError(): void {
  if (state.error) set({ error: null });
}

/** Run `cb` when a focus session ends by itself. */
export function onFocusComplete(cb: () => void): () => void {
  completeListeners.add(cb);
  return () => completeListeners.delete(cb);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

const getState = () => state;

export function getFlowState(): FlowState {
  return state;
}

export function subscribeFlow(listener: () => void): () => void {
  return subscribe(listener);
}

export function useFlow(): FlowState {
  return useSyncExternalStore(subscribe, getState, getState);
}

/** "49:12" until the session ends. */
export function formatRemaining(endsAt: number, now = Date.now()): string {
  const secs = Math.max(0, Math.round((endsAt - now) / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
