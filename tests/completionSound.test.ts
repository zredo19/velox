import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_SOUNDS,
  CUSTOM_SOUND_ID,
  CUSTOM_SOUND_MAX_BYTES,
  CUSTOM_SOUND_MAX_SECONDS,
  DEFAULT_COMPLETION_SOUND_ID,
  DEFAULT_COMPLETION_SOUND_VOLUME,
  clampSoundVolume,
  getPlaybackDurationSec,
  resolveCompletionSoundId,
  validateCustomSoundFile,
  volumeToGainScale,
} from "../src/lib/completionSound.ts";

describe("completionSound catalog and validation", () => {
  it("exposes 6 to 8 distinct built-in sounds including the default", () => {
    assert.ok(BUILTIN_SOUNDS.length >= 6 && BUILTIN_SOUNDS.length <= 8);
    const ids = new Set(BUILTIN_SOUNDS.map((s) => s.id));
    assert.equal(ids.size, BUILTIN_SOUNDS.length);
    assert.ok(ids.has(DEFAULT_COMPLETION_SOUND_ID));
    for (const s of BUILTIN_SOUNDS) {
      assert.ok(s.durationSec > 0 && s.durationSec <= 1.2, `${s.id} duration ${s.durationSec}s out of range`);
    }
  });

  it("falls back to the default sound id for unknown or empty values", () => {
    assert.equal(resolveCompletionSoundId("unknown-sound"), DEFAULT_COMPLETION_SOUND_ID);
    assert.equal(resolveCompletionSoundId(""), DEFAULT_COMPLETION_SOUND_ID);
    assert.equal(resolveCompletionSoundId(null), DEFAULT_COMPLETION_SOUND_ID);
    assert.equal(resolveCompletionSoundId(undefined), DEFAULT_COMPLETION_SOUND_ID);
    assert.equal(resolveCompletionSoundId(CUSTOM_SOUND_ID), CUSTOM_SOUND_ID);
    assert.equal(resolveCompletionSoundId("kalimba"), "kalimba");
  });

  it("clamps volume to integer 0..100 with a sensible default", () => {
    assert.equal(clampSoundVolume(undefined), DEFAULT_COMPLETION_SOUND_VOLUME);
    assert.equal(clampSoundVolume(Number.NaN), DEFAULT_COMPLETION_SOUND_VOLUME);
    assert.equal(clampSoundVolume(-20), 0);
    assert.equal(clampSoundVolume(0), 0);
    assert.equal(clampSoundVolume(42.6), 43);
    assert.equal(clampSoundVolume(150), 100);
  });

  it("maps volume perceptually from 0 to 1 without clipping", () => {
    assert.equal(volumeToGainScale(0), 0);
    assert.equal(volumeToGainScale(100), 1);
    const mid = volumeToGainScale(50);
    assert.ok(mid > 0 && mid < 0.5, `expected perceptual midpoint < 0.5, got ${mid}`);
  });

  it("validates custom sound extension and size", () => {
    assert.deepEqual(validateCustomSoundFile("chime.wav", 1024), { ok: true, ext: "wav" });
    assert.deepEqual(validateCustomSoundFile("PING.MP3", 2048), { ok: true, ext: "mp3" });
    assert.deepEqual(validateCustomSoundFile("alert.ogg", CUSTOM_SOUND_MAX_BYTES), { ok: true, ext: "ogg" });
    assert.deepEqual(validateCustomSoundFile("tone.m4a", 500), { ok: true, ext: "m4a" });

    assert.deepEqual(validateCustomSoundFile("virus.exe", 1024), { ok: false, reason: "format" });
    assert.deepEqual(validateCustomSoundFile("noext", 1024), { ok: false, reason: "format" });
    assert.deepEqual(validateCustomSoundFile("empty.wav", 0), { ok: false, reason: "empty" });
    assert.deepEqual(validateCustomSoundFile("huge.mp3", CUSTOM_SOUND_MAX_BYTES + 1), {
      ok: false,
      reason: "size",
    });
  });

  it("caps custom audio playback duration at 5 seconds", () => {
    assert.equal(getPlaybackDurationSec(1.8), 1.8);
    assert.equal(getPlaybackDurationSec(12), CUSTOM_SOUND_MAX_SECONDS);
    assert.equal(getPlaybackDurationSec(0), 0);
    assert.equal(getPlaybackDurationSec(-2), 0);
  });
});
