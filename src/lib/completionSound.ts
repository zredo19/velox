import type { AgentActivity } from "./agentActivity";

/** Ignore sub-second startup/spinner flickers so waking a tab never chimes. */
export const MIN_WORKING_MS = 1500;
const CHIME_COOLDOWN_MS = 1200;
const SUSPEND_AFTER_CHIME_MS = 650;

let audioCtx: AudioContext | null = null;
let lastPlayedAt = 0;
let suspendTimer: number | undefined;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext;
  if (!Ctor) return null;
  if (!audioCtx || audioCtx.state === "closed") {
    audioCtx = new Ctor();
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

function scheduleNote(
  ctx: AudioContext,
  startAt: number,
  freqHz: number,
  peakGain: number,
  durationSec: number,
) {
  // Fundamental sine + faint octave overtone gives a soft glass-marimba chime (Warp-like).
  const fundamental = ctx.createOscillator();
  const overtone = ctx.createOscillator();
  const overtoneGain = ctx.createGain();
  const envelope = ctx.createGain();

  fundamental.type = "sine";
  fundamental.frequency.setValueAtTime(freqHz, startAt);

  overtone.type = "sine";
  overtone.frequency.setValueAtTime(freqHz * 2, startAt);
  overtoneGain.gain.setValueAtTime(0.18, startAt);

  envelope.gain.setValueAtTime(0.0001, startAt);
  envelope.gain.exponentialRampToValueAtTime(peakGain, startAt + 0.01);
  envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + durationSec);

  fundamental.connect(envelope);
  overtone.connect(overtoneGain);
  overtoneGain.connect(envelope);
  envelope.connect(ctx.destination);

  fundamental.start(startAt);
  overtone.start(startAt);
  fundamental.stop(startAt + durationSec + 0.02);
  overtone.stop(startAt + durationSec + 0.02);
}

function scheduleSuspend(ctx: AudioContext): void {
  window.clearTimeout(suspendTimer);
  suspendTimer = window.setTimeout(() => {
    suspendTimer = undefined;
    if (ctx.state === "running") {
      void ctx.suspend().catch(() => {});
    }
  }, SUSPEND_AFTER_CHIME_MS);
}

/** Play a soft two-note ascending chime (G5 -> D6) when a session finishes working. */
export function playCompletionSound(force = false): void {
  const now = Date.now();
  if (!force && now - lastPlayedAt < CHIME_COOLDOWN_MS) return;

  const ctx = getAudioContext();
  if (!ctx) return;

  window.clearTimeout(suspendTimer);
  suspendTimer = undefined;

  const trigger = () => {
    lastPlayedAt = Date.now();
    const t0 = ctx.currentTime + 0.01;
    scheduleNote(ctx, t0, 783.99, 0.095, 0.24); // G5
    scheduleNote(ctx, t0 + 0.095, 1174.66, 0.085, 0.36); // D6
    scheduleSuspend(ctx);
  };

  if (ctx.state === "suspended") {
    void ctx.resume().then(trigger).catch(() => {});
  } else {
    trigger();
  }
}
