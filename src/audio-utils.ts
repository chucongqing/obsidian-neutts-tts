/**
 * Pure audio helpers shared by the engine and the unit tests.
 */

const LOUDNESS_WINDOW_SECONDS = 0.01;
const AUDIBLE_THRESHOLD = 0.04;

/**
 * Makes sure at least `seconds` of silence follow the last audible sample, so sentence and
 * paragraph pauses stay natural when pieces are played back-to-back. Returns the original
 * array when the audio already ends with enough silence or no padding is requested.
 */
export function ensurePauseAfter(samples: Float32Array, seconds: number, sampleRate: number): Float32Array {
  if (!(seconds > 0) || samples.length === 0) return samples;
  const windowSize = Math.max(1, Math.round(sampleRate * LOUDNESS_WINDOW_SECONDS));
  let lastLoudWindow = -1;
  for (let start = 0; start < samples.length; start += windowSize) {
    const end = Math.min(samples.length, start + windowSize);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] * samples[i];
    const loudness = Math.sqrt(sum / (end - start));
    if (loudness > AUDIBLE_THRESHOLD) lastLoudWindow = Math.floor(start / windowSize);
  }
  if (lastLoudWindow < 0) return samples;

  const audibleEnd = Math.min(samples.length, (lastLoudWindow + 1) * windowSize);
  const needed = Math.ceil(audibleEnd + seconds * sampleRate - samples.length);
  if (needed <= 0) return samples;

  const out = new Float32Array(samples.length + needed);
  out.set(samples);
  return out;
}

/** Seconds of audio after applying the playback rate. */
export function scaledDuration(bufferDuration: number, speed: number): number {
  const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
  return bufferDuration / safeSpeed;
}
