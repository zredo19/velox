/**
 * Offline generative Web Audio synthesizer adapted from Velox's built-in Flow Music engine.
 * Synthesizes "ambient" and "lofi" soundscapes live without external samples or network calls.
 *
 * AudioContext is instantiated lazily on first activation and suspended when paused so idle
 * CPU usage drops to zero.
 */

export type FlowScene = "ambient" | "lofi";

export interface FlowAudioState {
  playing: boolean;
  scene: FlowScene;
}

type StateListener = (state: FlowAudioState) => void;

interface Voice {
  stop(immediate?: boolean): void;
}

type SceneFactory = (c: AudioContext, out: AudioNode) => Voice;

const FADE_IN_SEC = 1.25;
const FADE_OUT_SEC = 0.65;
const MASTER_VOLUME = 0.56;

const midiHz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);
const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];

const noiseCache = new WeakMap<AudioContext, Map<string, AudioBuffer>>();

function getNoiseBuffer(c: AudioContext, kind: "white" | "pink", seconds = 4): AudioBuffer {
  let perCtx = noiseCache.get(c);
  if (!perCtx) {
    perCtx = new Map<string, AudioBuffer>();
    noiseCache.set(c, perCtx);
  }
  const key = `${kind}:${seconds}`;
  const cached = perCtx.get(key);
  if (cached) return cached;

  const length = Math.floor(c.sampleRate * seconds);
  const buffer = c.createBuffer(1, length, c.sampleRate);
  const data = buffer.getChannelData(0);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    if (kind === "white") {
      data[i] = white;
    } else {
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.18;
    }
  }

  perCtx.set(key, buffer);
  return buffer;
}

function createNoiseSource(c: AudioContext, kind: "white" | "pink", loop = true): AudioBufferSourceNode {
  const src = c.createBufferSource();
  src.buffer = getNoiseBuffer(c, kind);
  src.loop = loop;
  return src;
}

function createReverb(c: AudioContext, seconds: number, decay: number): ConvolverNode {
  const length = Math.floor(c.sampleRate * seconds);
  const impulse = c.createBuffer(2, length, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  const convolver = c.createConvolver();
  convolver.buffer = impulse;
  return convolver;
}

function createScheduler(
  c: AudioContext,
  stepSec: number,
  tick: (time: number, step: number) => void,
): () => void {
  let nextTime = c.currentTime + 0.06;
  let step = 0;
  const timerId = window.setInterval(() => {
    if (c.state !== "running") return;
    while (nextTime < c.currentTime + 0.24) {
      tick(nextTime, step);
      nextTime += stepSec;
      step += 1;
    }
  }, 40);
  return () => window.clearInterval(timerId);
}

/* -------------------------------------------------------------------------- */
/* Scene: Ambient                                                             */
/* -------------------------------------------------------------------------- */

const createAmbientScene: SceneFactory = (c, out) => {
  const bus = c.createGain();
  bus.gain.setValueAtTime(0.0001, c.currentTime);
  bus.gain.linearRampToValueAtTime(0.85, c.currentTime + 0.4);

  const verb = createReverb(c, 5.2, 2.2);
  const wet = c.createGain();
  wet.gain.value = 0.56;

  bus.connect(out);
  verb.connect(wet).connect(out);

  const chords: readonly (readonly number[])[] = [
    [45, 52, 57, 60, 64, 71],
    [41, 48, 53, 57, 60, 67],
    [43, 50, 55, 59, 62, 69],
    [48, 55, 60, 64, 67, 74],
    [40, 47, 52, 55, 59, 66],
  ];
  const bells: readonly number[] = [69, 72, 74, 76, 79, 81, 84];
  const chordLen = 9;
  const activeOscs = new Set<OscillatorNode>();

  const trackOsc = (osc: OscillatorNode) => {
    activeOscs.add(osc);
    osc.onended = () => activeOscs.delete(osc);
  };

  const playPad = (time: number, notes: readonly number[]) => {
    for (const midi of notes) {
      const osc = c.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.value = midiHz(midi);
      osc.detune.value = (Math.random() - 0.5) * 14;

      const filter = c.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(280, time);
      filter.frequency.linearRampToValueAtTime(680 + Math.random() * 380, time + chordLen * 0.5);
      filter.frequency.linearRampToValueAtTime(280, time + chordLen + 3);

      const gain = c.createGain();
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(0.032, time + 3.2);
      gain.gain.setValueAtTime(0.032, time + chordLen - 1);
      gain.gain.linearRampToValueAtTime(0, time + chordLen + 3.2);

      osc.connect(filter).connect(gain);
      gain.connect(bus);
      gain.connect(verb);
      trackOsc(osc);
      osc.start(time);
      osc.stop(time + chordLen + 3.6);
    }
  };

  const playBell = (time: number) => {
    const osc = c.createOscillator();
    osc.type = "sine";
    osc.frequency.value = midiHz(pick(bells));

    const gain = c.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.034, time + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0004, time + 4.0);

    osc.connect(gain).connect(verb);
    trackOsc(osc);
    osc.start(time);
    osc.stop(time + 4.2);
  };

  let lastChord = -1;
  const stopScheduler = createScheduler(c, 1, (time, step) => {
    if (step % chordLen === 0) {
      let idx = Math.floor(Math.random() * chords.length);
      if (idx === lastChord) idx = (idx + 1) % chords.length;
      lastChord = idx;
      playPad(time, chords[idx]);
    }
    if (Math.random() < 0.28) {
      playBell(time + Math.random() * 0.8);
    }
  });

  let disconnectTimer: number | undefined;

  return {
    stop(immediate = false) {
      stopScheduler();
      window.clearTimeout(disconnectTimer);
      const now = c.currentTime;
      const release = immediate ? 0.04 : 0.6;
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(bus.gain.value, now);
      bus.gain.linearRampToValueAtTime(0, now + release);
      wet.gain.cancelScheduledValues(now);
      wet.gain.setValueAtTime(wet.gain.value, now);
      wet.gain.linearRampToValueAtTime(0, now + release);

      disconnectTimer = window.setTimeout(() => {
        for (const osc of activeOscs) {
          try {
            osc.stop();
          } catch {
            /* already stopped */
          }
        }
        activeOscs.clear();
        try {
          bus.disconnect();
          wet.disconnect();
          verb.disconnect();
        } catch {
          /* already disconnected */
        }
      }, release * 1000 + 80);
    },
  };
};

/* -------------------------------------------------------------------------- */
/* Scene: Lo-fi                                                               */
/* -------------------------------------------------------------------------- */

const createLofiScene: SceneFactory = (c, out) => {
  const bus = c.createGain();
  bus.gain.setValueAtTime(0.0001, c.currentTime);
  bus.gain.linearRampToValueAtTime(0.92, c.currentTime + 0.35);

  const tone = c.createBiquadFilter();
  tone.type = "lowpass";
  tone.frequency.value = 3200;
  bus.connect(tone).connect(out);

  const verb = createReverb(c, 2.4, 3.0);
  const wet = c.createGain();
  wet.gain.value = 0.18;
  verb.connect(wet).connect(tone);

  // Soft vinyl hiss floor.
  const hiss = createNoiseSource(c, "pink", true);
  const hissFilter = c.createBiquadFilter();
  hissFilter.type = "bandpass";
  hissFilter.frequency.value = 5000;
  const hissGain = c.createGain();
  hissGain.gain.value = 0.011;
  hiss.connect(hissFilter).connect(hissGain).connect(bus);
  hiss.start();

  const progressions: readonly (readonly (readonly number[])[])[] = [
    [
      [50, 53, 57, 60, 64],
      [43, 53, 57, 59, 64],
      [48, 52, 55, 59, 62],
      [45, 52, 55, 60, 64],
    ],
    [
      [53, 57, 60, 64, 67],
      [52, 55, 59, 62, 66],
      [50, 57, 60, 64, 65],
      [55, 59, 62, 65, 69],
    ],
    [
      [45, 55, 60, 64, 67],
      [50, 57, 60, 65, 69],
      [43, 53, 59, 62, 65],
      [48, 55, 59, 64, 67],
    ],
  ];

  let prog = pick(progressions);
  const pentatonic: readonly number[] = [0, 3, 5, 7, 10];
  const bpm = 72 + Math.floor(Math.random() * 10);
  const sixteenth = 60 / bpm / 4;
  const swing = sixteenth * 0.33;

  const playChord = (time: number, notes: readonly number[], len: number) => {
    for (const midi of notes.slice(1)) {
      for (const [type, detune, level] of [
        ["triangle", -6, 0.05],
        ["sine", 7, 0.045],
      ] as const) {
        const osc = c.createOscillator();
        osc.type = type;
        osc.frequency.value = midiHz(midi);
        osc.detune.value = detune;

        const gain = c.createGain();
        gain.gain.setValueAtTime(0, time);
        gain.gain.linearRampToValueAtTime(level, time + 0.03);
        gain.gain.exponentialRampToValueAtTime(level * 0.45, time + 0.5);
        gain.gain.setTargetAtTime(0.0001, time + len, 0.25);

        const filter = c.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 1400;

        osc.connect(filter).connect(gain);
        gain.connect(bus);
        gain.connect(verb);
        osc.start(time);
        osc.stop(time + len + 1.4);
      }
    }
  };

  const playBass = (time: number, root: number, len: number) => {
    const osc = c.createOscillator();
    osc.type = "sine";
    osc.frequency.value = midiHz(root - 12);

    const gain = c.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.22, time + 0.02);
    gain.gain.setTargetAtTime(0.0001, time + len * 0.8, 0.08);

    osc.connect(gain).connect(bus);
    osc.start(time);
    osc.stop(time + len + 0.45);
  };

  const playKick = (time: number) => {
    const osc = c.createOscillator();
    osc.frequency.setValueAtTime(110, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.14);

    const gain = c.createGain();
    gain.gain.setValueAtTime(0.42, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.3);

    osc.connect(gain).connect(bus);
    osc.start(time);
    osc.stop(time + 0.35);
  };

  const playNoiseHit = (
    time: number,
    freq: number,
    q: number,
    level: number,
    decay: number,
    type: BiquadFilterType,
  ) => {
    const src = createNoiseSource(c, "white", false);
    const filter = c.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;

    const gain = c.createGain();
    gain.gain.setValueAtTime(level, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + decay);

    src.connect(filter).connect(gain).connect(bus);
    src.start(time, Math.random() * 2);
    src.stop(time + decay + 0.05);
  };

  const playMelody = (time: number, root: number) => {
    const midi = root + 24 + pick(pentatonic) + (Math.random() < 0.3 ? 12 : 0);
    const osc = c.createOscillator();
    osc.type = "sine";
    osc.frequency.value = midiHz(midi);

    const gain = c.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(0.036, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0008, time + 1.2);

    osc.connect(gain);
    gain.connect(bus);
    gain.connect(verb);
    osc.start(time);
    osc.stop(time + 1.3);
  };

  const stopScheduler = createScheduler(c, sixteenth, (time, step) => {
    const inBar = step % 16;
    const bar = Math.floor(step / 16);
    if (inBar === 0 && bar % 16 === 0 && bar > 0) prog = pick(progressions);
    const notes = prog[bar % 4];
    const t = inBar % 2 === 1 ? time + swing : time;

    if (Math.random() < 0.18) {
      playNoiseHit(t + Math.random() * sixteenth, 2500, 0.7, 0.028, 0.01, "highpass");
    }
    if (inBar === 0) playChord(t, notes, sixteenth * 7);
    if (inBar === 7 && Math.random() < 0.6) playChord(t, notes, sixteenth * 6);
    if (inBar === 0 || (inBar === 10 && Math.random() < 0.7)) playBass(t, notes[0], sixteenth * 5);
    if (inBar === 0 || inBar === 10 || (inBar === 7 && Math.random() < 0.3)) playKick(t);
    if (inBar === 4 || inBar === 12) playNoiseHit(t, 1800, 0.8, 0.13, 0.18, "bandpass");
    if (inBar % 2 === 0 || Math.random() < 0.15) {
      playNoiseHit(t, 8000, 0.5, inBar % 4 === 2 ? 0.048 : 0.028, 0.05, "highpass");
    }
    if (inBar % 4 === 2 && Math.random() < 0.22) playMelody(t, notes[0]);
  });

  let disconnectTimer: number | undefined;

  return {
    stop(immediate = false) {
      stopScheduler();
      window.clearTimeout(disconnectTimer);
      const now = c.currentTime;
      const release = immediate ? 0.04 : 0.5;
      bus.gain.cancelScheduledValues(now);
      bus.gain.setValueAtTime(bus.gain.value, now);
      bus.gain.linearRampToValueAtTime(0, now + release);

      disconnectTimer = window.setTimeout(() => {
        try {
          hiss.stop();
        } catch {
          /* already stopped */
        }
        try {
          bus.disconnect();
          tone.disconnect();
          wet.disconnect();
          verb.disconnect();
        } catch {
          /* already disconnected */
        }
      }, release * 1000 + 80);
    },
  };
};

const SCENES: Record<FlowScene, SceneFactory> = {
  ambient: createAmbientScene,
  lofi: createLofiScene,
};

/* -------------------------------------------------------------------------- */
/* Singleton controller                                                       */
/* -------------------------------------------------------------------------- */

const listeners = new Set<StateListener>();

let ctx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let analyser: AnalyserNode | null = null;
let timeDomainData: Uint8Array<ArrayBuffer> | null = null;
let activeVoice: Voice | null = null;
let suspendTimer: number | undefined;
let smoothedAmp = 0;

let state: FlowAudioState = {
  playing: false,
  scene: "ambient",
};

function emitState(next: FlowAudioState): void {
  if (state.playing === next.playing && state.scene === next.scene) return;
  state = next;
  for (const fn of listeners) {
    fn(state);
  }
}

function ensureAudio(): { ctx: AudioContext; out: GainNode } {
  if (!ctx || ctx.state === "closed") {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AudioCtx();

    masterGain = ctx.createGain();
    masterGain.gain.value = 0;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 18;
    compressor.ratio.value = 3;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.25;

    analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.82;
    timeDomainData = new Uint8Array(new ArrayBuffer(analyser.fftSize));

    masterGain.connect(compressor).connect(analyser).connect(ctx.destination);
  }
  return { ctx, out: masterGain! };
}

function startActiveScene(c: AudioContext, out: GainNode, scene: FlowScene): void {
  window.clearTimeout(suspendTimer);
  if (activeVoice) {
    activeVoice.stop(false);
    activeVoice = null;
  }
  activeVoice = SCENES[scene](c, out);
  const now = c.currentTime;
  const targetGain = MASTER_VOLUME * MASTER_VOLUME * 0.95;
  out.gain.cancelScheduledValues(now);
  out.gain.setValueAtTime(out.gain.value, now);
  out.gain.linearRampToValueAtTime(targetGain, now + FADE_IN_SEC);
}

function pauseActiveScene(immediate = false): void {
  window.clearTimeout(suspendTimer);
  const currentCtx = ctx;
  const currentMaster = masterGain;
  const oldVoice = activeVoice;
  activeVoice = null;

  if (oldVoice && currentCtx && currentMaster) {
    const now = currentCtx.currentTime;
    const fadeSec = immediate ? 0.03 : FADE_OUT_SEC;
    currentMaster.gain.cancelScheduledValues(now);
    currentMaster.gain.setValueAtTime(currentMaster.gain.value, now);
    currentMaster.gain.linearRampToValueAtTime(0, now + fadeSec);
    oldVoice.stop(immediate);

    suspendTimer = window.setTimeout(() => {
      if (!state.playing && currentCtx.state === "running") {
        void currentCtx.suspend().catch(() => {});
      }
    }, fadeSec * 1000 + 200);
  } else if (currentCtx && currentCtx.state === "running") {
    void currentCtx.suspend().catch(() => {});
  }
}

export const flowAudio = {
  async toggle(): Promise<boolean> {
    if (typeof window === "undefined") return false;

    if (state.playing) {
      emitState({ playing: false, scene: state.scene });
      pauseActiveScene(false);
      return false;
    }

    try {
      const { ctx: c, out } = ensureAudio();
      if (c.state === "suspended") {
        await c.resume();
      }
      startActiveScene(c, out, state.scene);
      emitState({ playing: true, scene: state.scene });
      return true;
    } catch {
      emitState({ playing: false, scene: state.scene });
      return false;
    }
  },

  setScene(scene: FlowScene): void {
    if (state.scene === scene) return;
    emitState({ playing: state.playing, scene });
    if (state.playing && ctx && masterGain && ctx.state === "running") {
      startActiveScene(ctx, masterGain, scene);
    }
  },

  getState(): FlowAudioState {
    return state;
  },

  subscribe(fn: StateListener): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },

  getAmplitude(): number {
    if (!state.playing || !analyser || !timeDomainData || !ctx || ctx.state !== "running") {
      smoothedAmp *= 0.84;
      if (smoothedAmp < 0.002) smoothedAmp = 0;
      return smoothedAmp;
    }

    analyser.getByteTimeDomainData(timeDomainData);
    let sumSq = 0;
    let peak = 0;
    const len = timeDomainData.length;
    for (let i = 0; i < len; i++) {
      const sample = (timeDomainData[i] - 128) / 128;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
    }
    const rms = Math.sqrt(sumSq / len);
    // Boost perceptual quiet ambient passages cleanly into 0..1.
    const raw = Math.min(1, rms * 4.2 + peak * 0.45);
    smoothedAmp += (raw - smoothedAmp) * 0.25;
    return smoothedAmp;
  },

  dispose(): void {
    window.clearTimeout(suspendTimer);
    if (activeVoice) {
      activeVoice.stop(true);
      activeVoice = null;
    }
    smoothedAmp = 0;
    const oldCtx = ctx;
    ctx = null;
    masterGain = null;
    analyser = null;
    timeDomainData = null;
    emitState({ playing: false, scene: state.scene });
    if (oldCtx && oldCtx.state !== "closed") {
      void oldCtx.close().catch(() => {});
    }
  },
};
