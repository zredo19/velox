import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CUSTOM_SOUND_ID,
  CUSTOM_SOUND_MAX_SECONDS,
  cacheCustomSound,
  decodeCustomSound,
  invalidateCustomSoundCache,
  playCompletionSound,
} from "../src/lib/completionSound.ts";

const RATE = 1000;

class FakeBuffer {
  channels: Float32Array[];
  length: number;
  sampleRate: number;
  constructor(channelCount: number, length: number, sampleRate: number) {
    this.length = length;
    this.sampleRate = sampleRate;
    this.channels = Array.from({ length: channelCount }, () => new Float32Array(length));
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  get numberOfChannels() {
    return this.channels.length;
  }
  getChannelData(channel: number) {
    return this.channels[channel];
  }
  copyToChannel(source: Float32Array, channel: number) {
    this.channels[channel].set(source);
  }
}

const param = () => ({
  value: 0,
  setValueAtTime() {},
  linearRampToValueAtTime() {},
  exponentialRampToValueAtTime() {},
});

/** What the next file decodes to; null makes the decoder reject it. */
let decodesTo: FakeBuffer | null = null;
let played: FakeBuffer[] = [];
let decodes = 0;

class FakeAudioContext {
  static last: FakeAudioContext;
  state = "running";
  currentTime = 0;
  destination = {};
  constructor() {
    FakeAudioContext.last = this;
  }
  async resume() {
    this.state = "running";
  }
  async suspend() {
    this.state = "suspended";
  }
  createBuffer(channels: number, length: number, rate: number) {
    return new FakeBuffer(channels, length, rate);
  }
  async decodeAudioData() {
    decodes += 1;
    if (!decodesTo) throw new Error("not audio");
    return decodesTo;
  }
  createBufferSource() {
    return {
      buffer: null as FakeBuffer | null,
      connect() {},
      start() {
        if (this.buffer) played.push(this.buffer);
      },
    };
  }
  createOscillator() {
    return { type: "sine", frequency: param(), connect() {}, start() {}, stop() {} };
  }
  createGain() {
    return { gain: param(), connect() {} };
  }
  createBiquadFilter() {
    return { type: "lowpass", frequency: param(), Q: param(), connect() {} };
  }
  createDynamicsCompressor() {
    return {
      threshold: param(),
      knee: param(),
      ratio: param(),
      attack: param(),
      release: param(),
      connect() {},
    };
  }
}

/** The one timer the module uses: it suspends the context when the sound is over. */
let suspendTimer: { run: () => void; delayMs: number } | null = null;

(globalThis as unknown as { window: unknown }).window = {
  AudioContext: FakeAudioContext,
  setTimeout: (run: () => void, delayMs: number) => {
    suspendTimer = { run, delayMs };
    return 1;
  },
  clearTimeout: () => {
    suspendTimer = null;
  },
};

const settle = () => new Promise((resolve) => setImmediate(resolve));
const loadCustomBytes = async () => new ArrayBuffer(8);
const playCustom = async () => {
  playCompletionSound({ force: true, soundId: CUSTOM_SOUND_ID, volume: 80, loadCustomBytes });
  await settle();
};

describe("custom completion sound playback", () => {
  beforeEach(() => {
    invalidateCustomSoundCache();
    suspendTimer?.run();
    suspendTimer = null;
    if (FakeAudioContext.last) FakeAudioContext.last.currentTime += 60;
    decodesTo = null;
    played = [];
    decodes = 0;
  });

  it("keeps in memory only the seconds of a long file that can play", async () => {
    decodesTo = new FakeBuffer(2, 600 * RATE, RATE);
    decodesTo.channels[1][10] = 0.5;
    await playCustom();
    await playCustom();
    assert.equal(decodes, 1, "the second time comes from the cache");
    assert.equal(played.length, 2);
    for (const buffer of played) {
      assert.equal(buffer.length, CUSTOM_SOUND_MAX_SECONDS * RATE);
      assert.equal(buffer.numberOfChannels, 2);
      assert.equal(buffer.channels[1][10], 0.5, "the audio itself is copied");
    }
  });

  it("does not suspend the audio while a longer sound is still playing", async () => {
    decodesTo = new FakeBuffer(1, 4 * RATE, RATE);
    await playCustom();
    FakeAudioContext.last.currentTime += 1;
    playCompletionSound({ force: true, soundId: "ping", volume: 80 });
    await settle();
    assert.ok(suspendTimer && suspendTimer.delayMs >= 3000, `3 s are left, got ${suspendTimer?.delayMs} ms`);
  });

  it("suspends right after a short sound once the long one is over", async () => {
    decodesTo = new FakeBuffer(1, 4 * RATE, RATE);
    await playCustom();
    FakeAudioContext.last.currentTime += 10;
    playCompletionSound({ force: true, soundId: "ping", volume: 80 });
    await settle();
    assert.ok(suspendTimer && suspendTimer.delayMs < 1000, `got ${suspendTimer?.delayMs} ms`);
  });

  it("tells a file that cannot play before it is saved", async () => {
    assert.equal(await decodeCustomSound(new ArrayBuffer(8)), null);
    decodesTo = new FakeBuffer(1, 0, RATE);
    assert.equal(await decodeCustomSound(new ArrayBuffer(8)), null, "no audio inside");
    decodesTo = new FakeBuffer(1, 2 * RATE, RATE);
    assert.ok(await decodeCustomSound(new ArrayBuffer(8)));
  });

  it("plays the file just saved without reading it back", async () => {
    decodesTo = new FakeBuffer(1, 2 * RATE, RATE);
    const sound = await decodeCustomSound(new ArrayBuffer(8));
    assert.ok(sound);
    cacheCustomSound(sound);
    playCompletionSound({
      force: true,
      soundId: CUSTOM_SOUND_ID,
      volume: 80,
      loadCustomBytes: async () => assert.fail("it is already in memory"),
    });
    await settle();
    assert.equal(played.length, 1);
  });
});
