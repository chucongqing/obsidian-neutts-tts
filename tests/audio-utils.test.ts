import { describe, expect, it } from "vitest";
import { ensurePauseAfter, scaledDuration } from "../src/audio-utils";

describe("ensurePauseAfter", () => {
  const sampleRate = 24_000;

  function toneWithSilence(toneSeconds: number, silenceSeconds: number): Float32Array {
    const audio = new Float32Array(Math.round((toneSeconds + silenceSeconds) * sampleRate));
    const toneSamples = Math.round(toneSeconds * sampleRate);
    for (let i = 0; i < toneSamples; i++) {
      audio[i] = Math.sin((i / sampleRate) * 2 * Math.PI * 440) * 0.5;
    }
    return audio;
  }

  it("pads a quiet tail so the requested pause follows the last audible sample", () => {
    const audio = toneWithSilence(0.3, 0.2); // 0.5 s total, only 0.2 s of silence at the end
    const padded = ensurePauseAfter(audio, 0.5, sampleRate);
    expect(padded.length).toBe(audio.length + Math.round(0.3 * sampleRate));
    for (let i = audio.length; i < padded.length; i++) expect(padded[i]).toBe(0);
    // The audible part is untouched.
    expect(padded[100]).toBe(audio[100]);
  });

  it("returns the same array when the audio already ends with enough silence", () => {
    const audio = toneWithSilence(0.1, 0.6);
    expect(ensurePauseAfter(audio, 0.5, sampleRate)).toBe(audio);
  });

  it("returns the same array when no pause is requested or audio is empty", () => {
    const audio = new Float32Array(1000).fill(0.2);
    expect(ensurePauseAfter(audio, 0, sampleRate)).toBe(audio);
    const empty = new Float32Array(0);
    expect(ensurePauseAfter(empty, 0.5, sampleRate)).toBe(empty);
  });

  it("pads audio that is loud right up to the last sample", () => {
    const audio = new Float32Array(1000).fill(0.2);
    const padded = ensurePauseAfter(audio, 0.05, sampleRate);
    expect(padded.length).toBe(audio.length + Math.round(0.05 * sampleRate));
    expect(padded[100]).toBe(audio[100]);
  });

  it("returns the same array for audio that is entirely silent", () => {
    const silent = new Float32Array(sampleRate);
    expect(ensurePauseAfter(silent, 0.5, sampleRate)).toBe(silent);
  });
});

describe("scaledDuration", () => {
  it("divides the buffer duration by the playback rate", () => {
    expect(scaledDuration(4, 1)).toBe(4);
    expect(scaledDuration(4, 2)).toBe(2);
    expect(scaledDuration(4, 0.5)).toBe(8);
    expect(scaledDuration(4, 0)).toBe(4);
    expect(scaledDuration(4, Number.NaN)).toBe(4);
  });
});
