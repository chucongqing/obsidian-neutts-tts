import { describe, expect, it } from "vitest";
import { timeStretch } from "../src/time-stretch";

const SAMPLE_RATE = 24_000;

function sine(frequency: number, seconds: number, amplitude = 0.5): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(Math.round(SAMPLE_RATE * seconds));
  for (let i = 0; i < samples.length; i++) {
    samples[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE);
  }
  return samples;
}

function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

function peak(samples: Float32Array): number {
  let max = 0;
  for (let i = 0; i < samples.length; i++) max = Math.max(max, Math.abs(samples[i]));
  return max;
}

function frequencyFromZeroCrossings(samples: Float32Array): number {
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) crossings++;
  }
  return crossings / (samples.length / SAMPLE_RATE);
}

describe("timeStretch", () => {
  it("returns the input unchanged at speed 1, for empty input and for invalid speeds", () => {
    const audio = sine(220, 0.2);
    expect(timeStretch(audio, 1, SAMPLE_RATE)).toBe(audio);
    expect(timeStretch(audio, 1.0005, SAMPLE_RATE)).toBe(audio);
    expect(timeStretch(audio, 0, SAMPLE_RATE)).toBe(audio);
    expect(timeStretch(audio, Number.NaN, SAMPLE_RATE)).toBe(audio);
    const empty = new Float32Array(0);
    expect(timeStretch(empty, 1.5, SAMPLE_RATE)).toBe(empty);
  });

  it("scales the duration by 1 / speed", () => {
    const audio = sine(180, 1.5);
    for (const speed of [0.6, 0.7, 0.8, 0.9, 1.1, 1.25, 1.5, 1.6]) {
      const stretched = timeStretch(audio, speed, SAMPLE_RATE);
      expect(stretched.length).toBe(Math.round(audio.length / speed));
    }
  });

  it("keeps the pitch of a tone while changing its duration", () => {
    const audio = sine(180, 1);
    for (const speed of [0.6, 0.8, 1.25, 1.6]) {
      const stretched = timeStretch(audio, speed, SAMPLE_RATE);
      const frequency = frequencyFromZeroCrossings(stretched);
      expect(frequency).toBeGreaterThan(180 * 0.985);
      expect(frequency).toBeLessThan(180 * 1.015);
      // Amplitude stays stable: no clicks, no fade-out of the whole signal.
      expect(peak(stretched)).toBeGreaterThan(0.48);
      expect(peak(stretched)).toBeLessThan(0.52);
      expect(rms(stretched)).toBeGreaterThan((0.5 / Math.SQRT2) * 0.95);
      expect(rms(stretched)).toBeLessThan((0.5 / Math.SQRT2) * 1.05);
    }
  });

  it("keeps a second frequency stable as well (no sample-rate drift)", () => {
    const audio = sine(440, 0.8);
    const stretched = timeStretch(audio, 1.5, SAMPLE_RATE);
    const frequency = frequencyFromZeroCrossings(stretched);
    expect(frequency).toBeGreaterThan(440 * 0.99);
    expect(frequency).toBeLessThan(440 * 1.01);
  });

  it("does not mutate the input and produces only finite samples", () => {
    const audio = sine(200, 0.5);
    const copy = audio.slice();
    for (const speed of [0.6, 1.3, 1.6]) {
      const stretched = timeStretch(audio, speed, SAMPLE_RATE);
      expect(audio).toEqual(copy);
      for (let i = 0; i < stretched.length; i++) expect(Number.isFinite(stretched[i])).toBe(true);
    }
  });

  it("keeps silence silent", () => {
    const silence = new Float32Array(SAMPLE_RATE);
    const stretched = timeStretch(silence, 1.5, SAMPLE_RATE);
    expect(stretched.length).toBe(Math.round(SAMPLE_RATE / 1.5));
    expect(peak(stretched)).toBe(0);
  });

  it("handles very short buffers without throwing or producing NaN", () => {
    const tiny = new Float32Array([0.5]);
    const tinyOut = timeStretch(tiny, 1.5, SAMPLE_RATE);
    expect(tinyOut.length).toBe(1);
    expect(Number.isFinite(tinyOut[0])).toBe(true);

    const short = new Float32Array(200).fill(0.3);
    const shortOut = timeStretch(short, 1.5, SAMPLE_RATE);
    expect(shortOut.length).toBe(Math.round(200 / 1.5));
    expect(peak(shortOut)).toBeLessThanOrEqual(0.31);
    for (let i = 0; i < shortOut.length; i++) expect(Number.isFinite(shortOut[i])).toBe(true);
  });
});
