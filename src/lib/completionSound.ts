import type { AgentActivity } from "./agentActivity";

/** Ignore sub-second startup/spinner flickers so waking a tab never chimes. */
export const MIN_WORKING_MS = 1500;
const CHIME_COOLDOWN_MS = 1200;
const CUSTOM_FADE_OUT_SEC = 0.25;

export const DEFAULT_COMPLETION_SOUND_ID = "soft-chime" as const;
export const DEFAULT_COMPLETION_SOUND_VOLUME = 70;
export const CUSTOM_SOUND_ID = "custom" as const;
export const CUSTOM_SOUND_MAX_BYTES = 5 * 1024 * 1024;
export const CUSTOM_SOUND_MAX_SECONDS = 5;
export const CUSTOM_SOUND_EXTENSIONS = ["mp3", "wav", "ogg", "m4a"] as const;

export type BuiltinSoundId =
  | "soft-chime"
  | "marimba"
  | "kalimba"
  | "bell"
  | "droplet"
  | "chord"
  | "ping";

export type CompletionSoundId = BuiltinSoundId | typeof CUSTOM_SOUND_ID;
export type CustomSoundExtension = (typeof CUSTOM_SOUND_EXTENSIONS)[number];

export interface BuiltinSoundMeta {
  id: BuiltinSoundId;
  durationSec: number;
}

export const BUILTIN_SOUNDS: readonly BuiltinSoundMeta[] = [
  { id: "soft-chime", durationSec: 0.88 },
  { id: "marimba", durationSec: 0.56 },
  { id: "kalimba", durationSec: 0.72 },
  { id: "bell", durationSec: 1.08 },
  { id: "droplet", durationSec: 0.42 },
  { id: "chord", durationSec: 1.12 },
  { id: "ping", durationSec: 0.44 },
];

const BUILTIN_ID_SET = new Set<string>(BUILTIN_SOUNDS.map((s) => s.id));
const CUSTOM_EXT_SET = new Set<string>(CUSTOM_SOUND_EXTENSIONS);

export function isBuiltinSoundId(id: string): id is BuiltinSoundId {
  return BUILTIN_ID_SET.has(id);
}

export function resolveCompletionSoundId(id?: string | null): CompletionSoundId {
  if (!id) return DEFAULT_COMPLETION_SOUND_ID;
  if (id === CUSTOM_SOUND_ID) return CUSTOM_SOUND_ID;
  if (isBuiltinSoundId(id)) return id;
  return DEFAULT_COMPLETION_SOUND_ID;
}

export function clampSoundVolume(volume?: number | null): number {
  if (typeof volume !== "number" || !Number.isFinite(volume)) {
    return DEFAULT_COMPLETION_SOUND_VOLUME;
  }
  return Math.max(0, Math.min(100, Math.round(volume)));
}

/** Perceptual curve so the middle of the slider feels naturally half as loud. */
export function volumeToGainScale(volume?: number | null): number {
  const clamped = clampSoundVolume(volume);
  if (clamped === 0) return 0;
  return Math.pow(clamped / 100, 1.5);
}

export type CustomSoundValidation =
  | { ok: true; ext: CustomSoundExtension }
  | { ok: false; reason: "format" | "empty" | "size" };

export function validateCustomSoundFile(
  filename: string,
  sizeBytes: number,
): CustomSoundValidation {
  const dot = filename.lastIndexOf(".");
  const ext = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : "";
  if (!CUSTOM_EXT_SET.has(ext)) {
    return { ok: false, reason: "format" };
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, reason: "empty" };
  }
  if (sizeBytes > CUSTOM_SOUND_MAX_BYTES) {
    return { ok: false, reason: "size" };
  }
  return { ok: true, ext: ext as CustomSoundExtension };
}

export function getPlaybackDurationSec(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  return Math.min(durationSec, CUSTOM_SOUND_MAX_SECONDS);
}

export type CustomSoundErrorReason = "missing" | "decode";

export interface CompletionSoundConfig {
  soundId?: string | null;
  volume?: number | null;
  loadCustomBytes?: () => Promise<ArrayBuffer | null>;
  onCustomError?: (reason: CustomSoundErrorReason) => void;
}

export interface CompletionSoundOptions extends CompletionSoundConfig {
  force?: boolean;
}

let audioCtx: AudioContext | null = null;
let lastPlayedAt = 0;
let suspendTimer: number | undefined;
/** When the last sound still playing ends, on the clock of the audio context. */
let soundsEndAt = 0;
let activeConfig: CompletionSoundConfig = {
  soundId: DEFAULT_COMPLETION_SOUND_ID,
  volume: DEFAULT_COMPLETION_SOUND_VOLUME,
};
let cachedCustomBuffer: AudioBuffer | null = null;
let customCacheValid = false;

/** Store defaults so callers like the focus timer use the user's selected sound and volume. */
export function configureCompletionSound(next: CompletionSoundConfig): void {
  activeConfig = { ...activeConfig, ...next };
}

/** Drop the cached custom audio buffer after the user replaces or removes their file. */
export function invalidateCustomSoundCache(): void {
  cachedCustomBuffer = null;
  customCacheValid = false;
}

/** Use an already decoded sound for the next plays, so the file just saved is not read back. */
export function cacheCustomSound(sound: AudioBuffer): void {
  cachedCustomBuffer = sound;
  customCacheValid = true;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext;
  if (!Ctor) return null;
  if (!audioCtx || audioCtx.state === "closed") {
    audioCtx = new Ctor();
    // AudioBuffers belong to their creating context; clear cache if recreated.
    cachedCustomBuffer = null;
    customCacheValid = false;
    soundsEndAt = 0;
  }
  return audioCtx;
}

/**
 * Unlock Web Audio on the first user gesture so background session completions
 * can chime cleanly even after the window loses focus, then suspend the context
 * so the WASAPI audio thread consumes 0% CPU while idle.
 */
export function unlockCompletionSound(): () => void {
  if (typeof window === "undefined") return () => {};
  const unlock = () => {
    const ctx = getAudioContext();
    if (ctx) {
      if (ctx.state === "suspended") {
        void ctx
          .resume()
          .then(() => {
            if (suspendTimer === undefined && ctx.state === "running") {
              void ctx.suspend().catch(() => {});
            }
          })
          .catch(() => {});
      } else if (ctx.state === "running" && suspendTimer === undefined) {
        void ctx.suspend().catch(() => {});
      }
    }
    window.removeEventListener("pointerdown", unlock, true);
    window.removeEventListener("keydown", unlock, true);
  };
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("keydown", unlock, true);
  return () => {
    window.removeEventListener("pointerdown", unlock, true);
    window.removeEventListener("keydown", unlock, true);
  };
}

export function shouldPlayCompletionSound(
  prev: AgentActivity | null,
  next: AgentActivity | null,
  workingDurationMs: number,
): boolean {
  return (
    prev === "working" &&
    (next === "idle" || next === "blocked") &&
    workingDurationMs >= MIN_WORKING_MS
  );
}

/** True when a session finishes an active work turn and should show the green done indicator. */
export function shouldMarkSessionCompleted(
  prev: AgentActivity | null,
  next: AgentActivity | null,
  workingDurationMs: number,
): boolean {
  return (
    prev === "working" &&
    next === "idle" &&
    workingDurationMs >= MIN_WORKING_MS
  );
}

function createMasterBus(ctx: AudioContext, gainScale: number): AudioNode {
  const master = ctx.createGain();
  master.gain.setValueAtTime(gainScale, ctx.currentTime);
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-6, ctx.currentTime);
  compressor.knee.setValueAtTime(12, ctx.currentTime);
  compressor.ratio.setValueAtTime(4, ctx.currentTime);
  compressor.attack.setValueAtTime(0.005, ctx.currentTime);
  compressor.release.setValueAtTime(0.15, ctx.currentTime);
  master.connect(compressor);
  compressor.connect(ctx.destination);
  return master;
}

function playSoftTone(
  ctx: AudioContext,
  dest: AudioNode,
  startAt: number,
  freqHz: number,
  peakGain: number,
  attackSec: number,
  durationSec: number,
  opts?: {
    type?: OscillatorType;
    overtoneRatio?: number;
    overtoneGain?: number;
    filterHz?: number;
    filterEndHz?: number;
    glideToHz?: number;
  },
): void {
  const osc = ctx.createOscillator();
  osc.type = opts?.type ?? "sine";
  osc.frequency.setValueAtTime(freqHz, startAt);
  if (opts?.glideToHz) {
    osc.frequency.exponentialRampToValueAtTime(opts.glideToHz, startAt + Math.min(0.12, durationSec * 0.45));
  }

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startAt);
  env.gain.linearRampToValueAtTime(peakGain, startAt + attackSec);
  env.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec);

  let oscTarget: AudioNode = env;
  let overTarget: AudioNode = dest;
  if (opts?.filterHz) {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(opts.filterHz, startAt);
    if (opts.filterEndHz) {
      filter.frequency.exponentialRampToValueAtTime(opts.filterEndHz, startAt + durationSec);
    }
    filter.Q.setValueAtTime(0.7, startAt);
    env.connect(filter);
    filter.connect(dest);
    overTarget = filter;
  } else {
    env.connect(dest);
  }

  osc.connect(oscTarget);
  osc.start(startAt);
  osc.stop(startAt + durationSec + 0.03);

  if (opts?.overtoneRatio && opts?.overtoneGain) {
    const over = ctx.createOscillator();
    over.type = "sine";
    over.frequency.setValueAtTime(freqHz * opts.overtoneRatio, startAt);
    const overEnv = ctx.createGain();
    overEnv.gain.setValueAtTime(0.0001, startAt);
    overEnv.gain.linearRampToValueAtTime(peakGain * opts.overtoneGain, startAt + attackSec * 0.8);
    overEnv.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec * 0.6);
    over.connect(overEnv);
    overEnv.connect(overTarget);
    over.start(startAt);
    over.stop(startAt + durationSec * 0.6 + 0.03);
  }
}

/** Synthesize one of the built-in pleasant chimes and return its total duration in seconds. */
function scheduleBuiltinSound(
  ctx: AudioContext,
  soundId: BuiltinSoundId,
  gainScale: number,
): number {
  const bus = createMasterBus(ctx, gainScale);
  const t0 = ctx.currentTime + 0.01;

  switch (soundId) {
    case "soft-chime":
      // Warm major-9th shimmer (F5 -> A5 -> C6): calm, friendly, gentle attack.
      playSoftTone(ctx, bus, t0, 698.46, 0.14, 0.018, 0.56, {
        type: "sine",
        overtoneRatio: 2,
        overtoneGain: 0.12,
        filterHz: 2600,
      });
      playSoftTone(ctx, bus, t0 + 0.09, 880.0, 0.12, 0.018, 0.6, {
        type: "sine",
        overtoneRatio: 2,
        overtoneGain: 0.1,
        filterHz: 2400,
      });
      playSoftTone(ctx, bus, t0 + 0.18, 1046.5, 0.11, 0.022, 0.68, {
        type: "sine",
        overtoneRatio: 2,
        overtoneGain: 0.08,
        filterHz: 2200,
      });
      return 0.88;

    case "marimba":
      // Soft woody mallet interval (C5 -> G5).
      playSoftTone(ctx, bus, t0, 523.25, 0.18, 0.008, 0.34, {
        type: "triangle",
        filterHz: 1400,
        filterEndHz: 520,
      });
      playSoftTone(ctx, bus, t0 + 0.11, 783.99, 0.16, 0.008, 0.42, {
        type: "triangle",
        filterHz: 1600,
        filterEndHz: 600,
      });
      return 0.56;

    case "kalimba":
      // Delicate plucked thumb-piano fifth (E5 -> B5).
      playSoftTone(ctx, bus, t0, 659.25, 0.15, 0.006, 0.46, {
        type: "sine",
        overtoneRatio: 3,
        overtoneGain: 0.14,
        filterHz: 2800,
      });
      playSoftTone(ctx, bus, t0 + 0.13, 987.77, 0.13, 0.006, 0.56, {
        type: "sine",
        overtoneRatio: 3,
        overtoneGain: 0.1,
        filterHz: 2600,
      });
      return 0.72;

    case "bell":
      // Warm mellow low handbell (A4) with subtle fifth and gentle shimmer.
      playSoftTone(ctx, bus, t0, 440.0, 0.16, 0.012, 1.05, {
        type: "sine",
        overtoneRatio: 2,
        overtoneGain: 0.14,
        filterHz: 2000,
        filterEndHz: 900,
      });
      playSoftTone(ctx, bus, t0, 659.25, 0.06, 0.015, 0.75, {
        type: "sine",
        filterHz: 1800,
      });
      playSoftTone(ctx, bus, t0, 441.5, 0.05, 0.02, 0.95, {
        type: "sine",
        filterHz: 1600,
      });
      return 1.08;

    case "droplet":
      // Gentle rising water-drop blip (D5 -> A5 glide).
      playSoftTone(ctx, bus, t0, 587.33, 0.17, 0.01, 0.36, {
        type: "sine",
        glideToHz: 880.0,
      });
      return 0.42;

    case "chord":
      // Airy warm major-7 triad (C5, E5, B5) softly staggered.
      playSoftTone(ctx, bus, t0, 523.25, 0.095, 0.06, 1.02, {
        type: "sine",
        filterHz: 1800,
      });
      playSoftTone(ctx, bus, t0 + 0.045, 659.25, 0.085, 0.065, 1.0, {
        type: "sine",
        filterHz: 1800,
      });
      playSoftTone(ctx, bus, t0 + 0.09, 987.77, 0.065, 0.07, 0.98, {
        type: "triangle",
        filterHz: 1400,
      });
      return 1.12;

    case "ping":
      // Minimalist single soft tone (G5).
      playSoftTone(ctx, bus, t0, 783.99, 0.16, 0.01, 0.4, {
        type: "sine",
        overtoneRatio: 2,
        overtoneGain: 0.12,
        filterHz: 2400,
      });
      return 0.44;
  }
}

/** Suspend the context when every sound is over, not only the one that starts now. */
function scheduleSuspend(ctx: AudioContext, durationSec: number): void {
  window.clearTimeout(suspendTimer);
  soundsEndAt = Math.max(soundsEndAt, ctx.currentTime + durationSec);
  const delayMs = Math.ceil((soundsEndAt - ctx.currentTime) * 1000) + 180;
  suspendTimer = window.setTimeout(() => {
    suspendTimer = undefined;
    if (ctx.state === "running") {
      void ctx.suspend().catch(() => {});
    }
  }, delayMs);
}

/** A decoded minute takes about 20 MB, so keep only the seconds that can play. */
function keepPlayablePart(ctx: AudioContext, decoded: AudioBuffer): AudioBuffer {
  const frames = Math.ceil(CUSTOM_SOUND_MAX_SECONDS * decoded.sampleRate);
  if (decoded.length <= frames) return decoded;
  const kept = ctx.createBuffer(decoded.numberOfChannels, frames, decoded.sampleRate);
  for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
    kept.copyToChannel(decoded.getChannelData(channel).subarray(0, frames), channel);
  }
  return kept;
}

/** Decode a sound file. Null when it cannot be played. */
export async function decodeCustomSound(bytes: ArrayBuffer): Promise<AudioBuffer | null> {
  const ctx = getAudioContext();
  if (!ctx) return null;
  try {
    // Decoding takes the buffer away from the caller, so give it a copy.
    const decoded = await ctx.decodeAudioData(bytes.slice(0));
    return getPlaybackDurationSec(decoded.duration) > 0 ? keepPlayablePart(ctx, decoded) : null;
  } catch {
    return null;
  }
}

async function resolveCustomBuffer(
  loader?: () => Promise<ArrayBuffer | null>,
): Promise<{ buffer: AudioBuffer } | { error: CustomSoundErrorReason }> {
  if (customCacheValid && cachedCustomBuffer) {
    return { buffer: cachedCustomBuffer };
  }
  const load = loader ?? activeConfig.loadCustomBytes;
  if (!load) return { error: "missing" };
  let bytes: ArrayBuffer | null;
  try {
    bytes = await load();
  } catch {
    return { error: "missing" };
  }
  if (!bytes || bytes.byteLength === 0) {
    return { error: "missing" };
  }
  const sound = await decodeCustomSound(bytes);
  if (!sound) return { error: "decode" };
  cacheCustomSound(sound);
  return { buffer: sound };
}

function scheduleAudioBuffer(
  ctx: AudioContext,
  buffer: AudioBuffer,
  gainScale: number,
): number {
  const playSec = getPlaybackDurationSec(buffer.duration);
  const t0 = ctx.currentTime + 0.01;
  const source = ctx.createBufferSource();
  source.buffer = buffer;

  const env = ctx.createGain();
  const fadeIn = Math.min(0.015, playSec * 0.25);
  const fadeOut = Math.min(CUSTOM_FADE_OUT_SEC, playSec * 0.25);
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(gainScale, t0 + fadeIn);
  if (playSec > fadeIn + fadeOut) {
    env.gain.setValueAtTime(gainScale, t0 + playSec - fadeOut);
  }
  env.gain.linearRampToValueAtTime(0.0001, t0 + playSec);

  const bus = createMasterBus(ctx, 1);
  source.connect(env);
  env.connect(bus);
  source.start(t0, 0, playSec);
  return playSec;
}

/**
 * Play the completion sound (built-in synth or user's custom audio).
 * Accepts a boolean `force` for backward compatibility or an options object.
 */
export function playCompletionSound(
  forceOrOptions: boolean | CompletionSoundOptions = false,
): void {
  const opts: CompletionSoundOptions =
    typeof forceOrOptions === "boolean" ? { force: forceOrOptions } : forceOrOptions;
  const force = opts.force ?? false;
  const now = Date.now();
  if (!force && now - lastPlayedAt < CHIME_COOLDOWN_MS) return;

  const gainScale = volumeToGainScale(opts.volume ?? activeConfig.volume);
  if (gainScale <= 0) return;

  const ctx = getAudioContext();
  if (!ctx) return;

  window.clearTimeout(suspendTimer);
  suspendTimer = undefined;

  const soundId = resolveCompletionSoundId(opts.soundId ?? activeConfig.soundId);

  const trigger = () => {
    lastPlayedAt = Date.now();
    if (soundId === CUSTOM_SOUND_ID) {
      void resolveCustomBuffer(opts.loadCustomBytes).then((res) => {
        if ("error" in res) {
          (opts.onCustomError ?? activeConfig.onCustomError)?.(res.error);
          const fallbackDur = scheduleBuiltinSound(ctx, DEFAULT_COMPLETION_SOUND_ID, gainScale);
          scheduleSuspend(ctx, fallbackDur);
        } else {
          scheduleSuspend(ctx, scheduleAudioBuffer(ctx, res.buffer, gainScale));
        }
      });
      return;
    }

    const durationSec = scheduleBuiltinSound(ctx, soundId, gainScale);
    scheduleSuspend(ctx, durationSec);
  };

  if (ctx.state === "suspended") {
    void ctx.resume().then(trigger).catch(() => {});
  } else {
    trigger();
  }
}
