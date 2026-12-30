/**
 * Pitch-preserving time stretching for synthesized speech (WSOLA: Waveform Similarity
 * Overlap-Add).
 *
 * Each sentence buffer is stretched offline before it is scheduled on Web Audio, so the
 * player can keep playbackRate at 1.0 and the voice keeps its original pitch at every
 * speed (0.6–1.6×). The algorithm overlaps windowed 30 ms frames placed 15 ms apart and
 * searches ±8 ms around each nominal analysis position for the waveform segment that best
 * continues the previous frame (normalized cross-correlation, coarse-to-fine search).
 */

export interface TimeStretchOptions {
  /** Frame length in milliseconds (default 30). */
  frameMs?: number;
  /** Maximum alignment search radius in milliseconds (default 8). */
  searchMs?: number;
  /** Coarse search step in samples before refining around the best candidate (default 4). */
  coarseStep?: number;
}

const EPSILON = 1e-9;

/**
 * Returns `input` unchanged when `speed` is 1 (or invalid) or the buffer is empty.
 * Otherwise returns a new Float32Array of `Math.round(input.length / speed)` samples.
 */
export function timeStretch(
  input: Float32Array<ArrayBuffer>,
  speed: number,
  sampleRate: number,
  options: TimeStretchOptions = {},
): Float32Array<ArrayBuffer> {
  if (!Number.isFinite(speed) || speed <= 0 || Math.abs(speed - 1) < 1e-3 || input.length === 0) {
    return input;
  }

  const frameMs = options.frameMs ?? 30;
  const searchMs = options.searchMs ?? 8;
  const coarseStep = Math.max(1, Math.round(options.coarseStep ?? 4));
  const frame = Math.max(2, Math.round((sampleRate * frameMs) / 1000));
  const hop = Math.max(1, frame >> 1);
  const tolerance = Math.max(0, Math.round((sampleRate * searchMs) / 1000));
  const compareLength = hop;
  const outputLength = Math.max(1, Math.round(input.length / speed));
  const analysisHop = hop * speed;

  // Silence padding: `hop` zeros in front let frame 0 fade into the first samples instead
  // of clipping them; trailing zeros let the last window fade out and give the alignment
  // search valid data near the end of the buffer.
  const padFront = hop;
  const padBack = frame + tolerance + coarseStep + 2 * hop;
  const padded = new Float32Array(padFront + input.length + padBack);
  padded.set(input, padFront);

  const totalOutput = hop + outputLength;
  const output = new Float32Array(totalOutput + frame);
  const window = new Float32Array(frame);
  for (let i = 0; i < frame; i++) window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / frame));

  const maxStart = padded.length - frame;

  const similarity = (start: number, target: number): number => {
    let dot = 0;
    let energyA = 0;
    let energyB = 0;
    for (let i = 0; i < compareLength; i++) {
      const a = padded[start + i];
      const b = padded[target + i];
      dot += a * b;
      energyA += a * a;
      energyB += b * b;
    }
    return dot / Math.sqrt(energyA * energyB + EPSILON);
  };

  let previousStart = 0;
  let outputPosition = 0;
  let frameIndex = 0;
  while (outputPosition < totalOutput) {
    const ideal = Math.round(frameIndex * analysisHop);
    let start: number;
    if (frameIndex === 0) {
      start = 0;
    } else {
      // The natural continuation of the previously chosen frame.
      const target = previousStart + hop;
      const low = Math.max(0, ideal - tolerance);
      const high = Math.min(maxStart, ideal + tolerance);
      let bestScore = -Infinity;
      let bestStart = Math.min(Math.max(ideal, low), high);
      for (let candidate = low; candidate <= high; candidate += coarseStep) {
        const score = similarity(candidate, target);
        if (score > bestScore) {
          bestScore = score;
          bestStart = candidate;
        }
      }
      const refineLow = Math.max(low, bestStart - coarseStep + 1);
      const refineHigh = Math.min(high, bestStart + coarseStep - 1);
      for (let candidate = refineLow; candidate <= refineHigh; candidate++) {
        const score = similarity(candidate, target);
        if (score > bestScore) {
          bestScore = score;
          bestStart = candidate;
        }
      }
      start = bestStart;
    }

    for (let i = 0; i < frame; i++) output[outputPosition + i] += padded[start + i] * window[i];
    previousStart = start;
    outputPosition += hop;
    frameIndex++;
  }

  return output.slice(padFront, padFront + outputLength);
}
