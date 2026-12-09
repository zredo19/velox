/**
 * Flow music: original generative soundscapes synthesized live with Web Audio (no samples,
 * no network, never the same twice) plus internet radio streams.
 *
 * One AudioContext, created on the first play and suspended while stopped so the audio
 * thread costs nothing when the music is off.
 */

export type GenerativeSceneId = "lofi" | "ambient" | "rain" | "brown";

export interface RadioStation {
  id: string;
  name: string;
  url: string;
  description?: string;
}

export interface SceneInfo {
  id: GenerativeSceneId;
  name: string;
  description: string;
}

export const GENERATIVE_SCENES: SceneInfo[] = [
  // Display names and descriptions are translated by id (i18n keys flow.scene.<id>.*).
  { id: "lofi", name: "Lo-fi", description: "Jazz chords, bass and soft drums with vinyl crackle" },
  { id: "ambient", name: "Ambient", description: "Slow pads and distant bells" },
  { id: "rain", name: "Rain", description: "Steady rain with drops" },
  { id: "brown", name: "Brown noise", description: "Deep, even noise to help you focus" },
];

/** Listener-supported, ad-free streams (SomaFM). Descriptions are translated by id (flow.station.<id>). */
export const DEFAULT_STATIONS: RadioStation[] = [
  {
    id: "somafm-groovesalad",
    name: "Groove Salad",
    url: "https://ice1.somafm.com/groovesalad-128-mp3",
    description: "SomaFM · downtempo and chill",
  },
  {
    id: "somafm-dronezone",
    name: "Drone Zone",
    url: "https://ice1.somafm.com/dronezone-128-mp3",
    description: "SomaFM · atmospheric ambient",
  },
  {
    id: "somafm-defcon",
    name: "DEF CON Radio",
    url: "https://ice1.somafm.com/defcon-128-mp3",
    description: "SomaFM · electronica for hacking",
  },
  {
    id: "somafm-fluid",
    name: "Fluid",
    url: "https://ice1.somafm.com/fluid-128-mp3",
    description: "SomaFM · instrumental hip-hop",
  },
  {
    id: "somafm-deepspaceone",
    name: "Deep Space One",
    url: "https://ice1.somafm.com/deepspaceone-128-mp3",
    description: "SomaFM · space ambient",
  },
];

/* ---------------------------------------------------------------------------------------- */
/* Shared audio plumbing                                                                    */
/* ---------------------------------------------------------------------------------------- */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function audio(): { ctx: AudioContext; out: GainNode } {
  if (!ctx || ctx.state === "closed") {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 3;
    master.connect(comp).connect(ctx.destination);
  }
  return { ctx, out: master! };
}

const noiseCache = new Map<string, AudioBuffer>();

/** Looping noise buffers: white, pink (Voss-ish) or brown (integrated). */
function noiseBuffer(c: AudioContext, kind: "white" | "pink" | "brown", seconds = 4): AudioBuffer {
  const key = `${kind}:${seconds}:${c.sampleRate}`;
  const cached = noiseCache.get(key);
  if (cached) return cached;
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === "white") d[i] = w;
    else if (kind === "pink") {
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.18;
    } else {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    }
  }
  noiseCache.set(key, buf);
  return buf;
}

function noiseSource(c: AudioContext, kind: "white" | "pink" | "brown", loop = true) {
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, kind);
  src.loop = loop;
  return src;
}

/** Simple generated reverb impulse (decaying stereo noise). */
function reverb(c: AudioContext, seconds = 3.5, decay = 2.5): ConvolverNode {
  const len = Math.floor(c.sampleRate * seconds);
  const ir = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  const conv = c.createConvolver();
  conv.buffer = ir;
  return conv;
}

const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)];

interface Voice {
  stop(): void;
}

/** A scene runs until stopped; `out` is where it connects. */
type SceneFactory = (c: AudioContext, out: AudioNode) => Voice;

/** Lookahead scheduler: calls `tick(time)` for every step of `stepSec` ahead of the clock. */
function scheduler(c: AudioContext, stepSec: number, tick: (time: number, step: number) => void) {
  let next = c.currentTime + 0.1;
  let step = 0;
  const id = window.setInterval(() => {
    while (next < c.currentTime + 0.25) {
      tick(next, step);
      next += stepSec;
      step += 1;
    }
  }, 40);
  return () => window.clearInterval(id);
}

/* ---------------------------------------------------------------------------------------- */
/* Scenes                                                                                   */
/* ---------------------------------------------------------------------------------------- */

const lofi: SceneFactory = (c, out) => {
  const bus = c.createGain();
  bus.gain.value = 0.9;
  const tone = c.createBiquadFilter();
  tone.type = "lowpass";
  tone.frequency.value = 3200;
  bus.connect(tone).connect(out);

  const wet = c.createGain();
  wet.gain.value = 0.18;
  const verb = reverb(c, 2.5, 3);
  verb.connect(wet).connect(tone);

  // Vinyl: soft hiss plus sparse crackle.
  const hiss = noiseSource(c, "pink");
  const hissFilter = c.createBiquadFilter();
  hissFilter.type = "bandpass";
  hissFilter.frequency.value = 5000;
  const hissGain = c.createGain();
  hissGain.gain.value = 0.012;
  hiss.connect(hissFilter).connect(hissGain).connect(bus);
  hiss.start();

  // ii-V-I-vi in a few keys, 9ths and 7ths (MIDI notes, root first).
  const progressions = [
    [[50, 53, 57, 60, 64], [43, 53, 57, 59, 64], [48, 52, 55, 59, 62], [45, 52, 55, 60, 64]],
    [[53, 57, 60, 64, 67], [52, 55, 59, 62, 66], [50, 57, 60, 64, 65], [55, 59, 62, 65, 69]],
    [[45, 55, 60, 64, 67], [50, 57, 60, 65, 69], [43, 53, 59, 62, 65], [48, 55, 59, 64, 67]],
  ];
  let prog = pick(progressions);
  const pentatonic = [0, 3, 5, 7, 10];

  const bpm = 72 + Math.floor(Math.random() * 10);
  const sixteenth = 60 / bpm / 4;

  const chord = (time: number, notes: number[], len: number) => {
    for (const n of notes.slice(1)) {
      for (const [type, detune, level] of [["triangle", -6, 0.05], ["sine", 7, 0.045]] as const) {
        const o = c.createOscillator();
        o.type = type;
        o.frequency.value = midiHz(n);
        o.detune.value = detune;
        const g = c.createGain();
        g.gain.setValueAtTime(0, time);
        g.gain.linearRampToValueAtTime(level, time + 0.03);
        g.gain.exponentialRampToValueAtTime(level * 0.45, time + 0.5);
        g.gain.setTargetAtTime(0.0001, time + len, 0.25);
        const f = c.createBiquadFilter();
        f.type = "lowpass";
        f.frequency.value = 1400;
        o.connect(f).connect(g);
        g.connect(bus);
        g.connect(verb);
        o.start(time);
        o.stop(time + len + 1.5);
      }
    }
  };

  const bass = (time: number, note: number, len: number) => {
    const o = c.createOscillator();
    o.type = "sine";
    o.frequency.value = midiHz(note - 12);
    const g = c.createGain();
    g.gain.setValueAtTime(0, time);
    g.gain.linearRampToValueAtTime(0.22, time + 0.02);
    g.gain.setTargetAtTime(0.0001, time + len * 0.8, 0.08);
    o.connect(g).connect(bus);
    o.start(time);
    o.stop(time + len + 0.5);
  };

  const kick = (time: number) => {
    const o = c.createOscillator();
    o.frequency.setValueAtTime(110, time);
    o.frequency.exponentialRampToValueAtTime(42, time + 0.14);
    const g = c.createGain();
    g.gain.setValueAtTime(0.45, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.3);
    o.connect(g).connect(bus);
    o.start(time);
    o.stop(time + 0.35);
  };

  const noiseHit = (time: number, freq: number, q: number, level: number, decay: number, type: BiquadFilterType) => {
    const s = noiseSource(c, "white", false);
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(level, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + decay);
    s.connect(f).connect(g).connect(bus);
    s.start(time, Math.random() * 2);
    s.stop(time + decay + 0.05);
  };

  const melodyNote = (time: number, root: number) => {
    const n = root + 24 + pick(pentatonic) + (Math.random() < 0.3 ? 12 : 0);
    const o = c.createOscillator();
    o.type = "sine";
    o.frequency.value = midiHz(n);
    const g = c.createGain();
    g.gain.setValueAtTime(0, time);
    g.gain.linearRampToValueAtTime(0.035, time + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0008, time + 1.2);
    o.connect(g);
    g.connect(bus);
    g.connect(verb);
    o.start(time);
    o.stop(time + 1.3);
  };

  const swing = sixteenth * 0.33;
  const stopScheduler = scheduler(c, sixteenth, (time, step) => {
    const inBar = step % 16;
    const bar = Math.floor(step / 16);
    if (inBar === 0 && bar % 16 === 0 && bar > 0) prog = pick(progressions);
    const notes = prog[bar % 4];
    const t = inBar % 2 === 1 ? time + swing : time;

    // Crackle pops.
    if (Math.random() < 0.18) noiseHit(t + Math.random() * sixteenth, 2500, 0.7, 0.03, 0.01, "highpass");

    if (inBar === 0) chord(t, notes, sixteenth * 7);
    if (inBar === 7 && Math.random() < 0.6) chord(t, notes, sixteenth * 6);
    if (inBar === 0 || (inBar === 10 && Math.random() < 0.7)) bass(t, notes[0], sixteenth * 5);
    if (inBar === 0 || inBar === 10 || (inBar === 7 && Math.random() < 0.3)) kick(t);
    if (inBar === 4 || inBar === 12) noiseHit(t, 1800, 0.8, 0.14, 0.18, "bandpass");
    if (inBar % 2 === 0 || Math.random() < 0.15) {
      noiseHit(t, 8000, 0.5, inBar % 4 === 2 ? 0.05 : 0.03, 0.05, "highpass");
    }
    if (inBar % 4 === 2 && Math.random() < 0.22) melodyNote(t, notes[0]);
  });

  return {
    stop() {
      stopScheduler();
      try {
        hiss.stop();
      } catch {
        /* already stopped */
      }
      window.setTimeout(() => bus.disconnect(), 3000);
    },
  };
};

const ambient: SceneFactory = (c, out) => {
  const bus = c.createGain();
  bus.gain.value = 0.8;
  const verb = reverb(c, 6, 2);
  const wet = c.createGain();
  wet.gain.value = 0.55;
  bus.connect(out);
  verb.connect(wet).connect(out);

  const chords = [
    [45, 52, 57, 60, 64, 71],
    [41, 48, 53, 57, 60, 67],
    [43, 50, 55, 59, 62, 69],
    [48, 55, 60, 64, 67, 74],
    [40, 47, 52, 55, 59, 66],
  ];
  const bells = [69, 72, 74, 76, 79, 81, 84];
  const chordLen = 9;

  const pad = (time: number, notes: number[]) => {
    for (const n of notes) {
      const o = c.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = midiHz(n);
      o.detune.value = (Math.random() - 0.5) * 14;
      const f = c.createBiquadFilter();
      f.type = "lowpass";
      f.frequency.setValueAtTime(300, time);
      f.frequency.linearRampToValueAtTime(700 + Math.random() * 400, time + chordLen / 2);
      f.frequency.linearRampToValueAtTime(300, time + chordLen + 3);
      const g = c.createGain();
      g.gain.setValueAtTime(0, time);
      g.gain.linearRampToValueAtTime(0.03, time + 3.5);
      g.gain.setValueAtTime(0.03, time + chordLen - 1);
      g.gain.linearRampToValueAtTime(0, time + chordLen + 3.5);
      o.connect(f).connect(g);
      g.connect(bus);
      g.connect(verb);
      o.start(time);
      o.stop(time + chordLen + 4);
    }
  };

  const bell = (time: number) => {
    const o = c.createOscillator();
    o.type = "sine";
    o.frequency.value = midiHz(pick(bells));
    const g = c.createGain();
    g.gain.setValueAtTime(0, time);
    g.gain.linearRampToValueAtTime(0.03, time + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0005, time + 4);
    o.connect(g).connect(verb);
    o.start(time);
    o.stop(time + 4.2);
  };

  let last = -1;
  const stopScheduler = scheduler(c, 1, (time, step) => {
    if (step % chordLen === 0) {
      let i = Math.floor(Math.random() * chords.length);
      if (i === last) i = (i + 1) % chords.length;
      last = i;
      pad(time, chords[i]);
    }
    if (Math.random() < 0.28) bell(time + Math.random());
  });

  return {
    stop() {
      stopScheduler();
      window.setTimeout(() => bus.disconnect(), 5000);
    },
  };
};

const rain: SceneFactory = (c, out) => {
  const bus = c.createGain();
  bus.gain.value = 1;
  bus.connect(out);

  const body = noiseSource(c, "pink");
  const bodyFilter = c.createBiquadFilter();
  bodyFilter.type = "lowpass";
  bodyFilter.frequency.value = 2400;
  const bodyGain = c.createGain();
  bodyGain.gain.value = 0.5;
  body.connect(bodyFilter).connect(bodyGain).connect(bus);

  const rumble = noiseSource(c, "brown");
  const rumbleGain = c.createGain();
  rumbleGain.gain.value = 0.25;
  rumble.connect(rumbleGain).connect(bus);

  // Slow swell so the rain breathes.
  const lfo = c.createOscillator();
  lfo.frequency.value = 0.05;
  const lfoGain = c.createGain();
  lfoGain.gain.value = 0.12;
  lfo.connect(lfoGain).connect(bodyGain.gain);

  body.start();
  rumble.start();
  lfo.start();

  const stopScheduler = scheduler(c, 0.05, (time) => {
    if (Math.random() < 0.35) {
      const s = noiseSource(c, "white", false);
      const f = c.createBiquadFilter();
      f.type = "bandpass";
      f.frequency.value = 2000 + Math.random() * 5000;
      f.Q.value = 6;
      const g = c.createGain();
      const t = time + Math.random() * 0.05;
      g.gain.setValueAtTime(0.04 + Math.random() * 0.06, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
      s.connect(f).connect(g).connect(bus);
      s.start(t, Math.random() * 3);
      s.stop(t + 0.05);
    }
  });

  return {
    stop() {
      stopScheduler();
      for (const n of [body, rumble, lfo]) {
        try {
          n.stop(c.currentTime + 2);
        } catch {
          /* already stopped */
        }
      }
      window.setTimeout(() => bus.disconnect(), 3000);
    },
  };
};

const brown: SceneFactory = (c, out) => {
  const src = noiseSource(c, "brown");
  const f = c.createBiquadFilter();
  f.type = "lowpass";
  f.frequency.value = 900;
  const g = c.createGain();
  g.gain.value = 0.9;
  src.connect(f).connect(g).connect(out);
  src.start();
  return {
    stop() {
      try {
        src.stop(c.currentTime + 2);
      } catch {
        /* already stopped */
      }
      window.setTimeout(() => g.disconnect(), 3000);
    },
  };
};

const SCENES: Record<GenerativeSceneId, SceneFactory> = { lofi, ambient, rain, brown };

/* ---------------------------------------------------------------------------------------- */
/* Player                                                                                   */
/* ---------------------------------------------------------------------------------------- */

export type FlowSource =
  | { kind: "scene"; id: GenerativeSceneId }
  | { kind: "radio"; station: RadioStation };

const FADE_SEC = 1.5;

let voice: Voice | null = null;
let radio: HTMLAudioElement | null = null;
let volume = 0.6;
let suspendTimer: number | undefined;

/** Perceptual volume curve. */
const gainFor = (v: number) => Math.pow(Math.min(1, Math.max(0, v)), 2) * 0.9;

function stopCurrent(fade: boolean) {
  window.clearTimeout(suspendTimer);
  if (voice && ctx && master) {
    const now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    master.gain.linearRampToValueAtTime(0, now + (fade ? FADE_SEC : 0.05));
    const old = voice;
    window.setTimeout(() => old.stop(), fade ? FADE_SEC * 1000 : 60);
    voice = null;
    const c = ctx;
    suspendTimer = window.setTimeout(() => {
      if (!voice && c.state === "running") void c.suspend().catch(() => {});
    }, (fade ? FADE_SEC : 0.1) * 1000 + 3500);
  }
  if (radio) {
    const el = radio;
    radio = null;
    if (fade) {
      const start = el.volume;
      const t0 = performance.now();
      const step = () => {
        const k = Math.min(1, (performance.now() - t0) / (FADE_SEC * 1000));
        el.volume = start * (1 - k);
        if (k < 1) requestAnimationFrame(step);
        else {
          el.pause();
          el.removeAttribute("src");
          el.load();
        }
      };
      requestAnimationFrame(step);
    } else {
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
  }
}

/** Start a scene or station (replacing whatever plays). Rejects when a stream fails. */
export async function playSource(source: FlowSource): Promise<void> {
  stopCurrent(false);
  if (source.kind === "scene") {
    const { ctx: c, out } = audio();
    if (c.state === "suspended") await c.resume();
    voice = SCENES[source.id](c, out);
    const now = c.currentTime;
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(0, now);
    out.gain.linearRampToValueAtTime(gainFor(volume), now + FADE_SEC);
    return;
  }
  const el = new Audio();
  el.preload = "none";
  el.src = source.station.url;
  el.volume = gainFor(volume);
  radio = el;
  await el.play();
}

export function stopMusic(fade = true): void {
  stopCurrent(fade);
}

export function setMusicVolume(v: number): void {
  volume = Math.min(1, Math.max(0, v));
  if (voice && ctx && master) {
    master.gain.setTargetAtTime(gainFor(volume), ctx.currentTime, 0.05);
  }
  if (radio) radio.volume = gainFor(volume);
}

/** Called when a radio stream drops so the UI can show it stopped. */
export function onRadioEnded(cb: () => void): () => void {
  const el = radio;
  if (!el) return () => {};
  const handler = () => {
    if (radio === el) cb();
  };
  el.addEventListener("error", handler);
  el.addEventListener("ended", handler);
  return () => {
    el.removeEventListener("error", handler);
    el.removeEventListener("ended", handler);
  };
}
