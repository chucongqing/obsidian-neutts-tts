/**
 * Streaming playback policy.
 *
 * The article is never synthesized as a whole. Sentences are requested one at a time and
 * the controller keeps roughly 20–40 seconds of audio buffered ahead of what is audible.
 */
import { estimatePieceSeconds } from "./planner";

export const BUFFER_MIN_SECONDS = 20;
export const BUFFER_TARGET_SECONDS = 30;
export const BUFFER_MAX_SECONDS = 40;

/** Rough spoken duration of one piece at the given playback speed, clamped to sane bounds. */
export function estimateSentenceSeconds(text: string, speed: number, restAfter = 0): number {
  const seconds = estimatePieceSeconds(text, speed, restAfter);
  return Math.min(24, Math.max(0.8, seconds));
}

export interface BufferDecisionInput {
  /** Audio already scheduled but not yet heard, in seconds. */
  bufferedSeconds: number;
  /** Synthesis requests sent to the engine but not yet scheduled on the audio clock. */
  inFlight: number;
  /** Sentences not yet requested. */
  remainingSentences: number;
  nextSentenceText: string;
  speed: number;
  /** Silence appended after the next sentence, in seconds. */
  nextRestSeconds?: number;
}

/**
 * Keep at most one sentence in flight. Refill while below 20 s; between 20 s and 30 s
 * only request the next sentence if it is estimated to fit under the 40 s ceiling.
 */
export function shouldSynthesizeNext(input: BufferDecisionInput): boolean {
  if (input.inFlight > 0 || input.remainingSentences <= 0) return false;
  const buffered = Math.max(0, input.bufferedSeconds);
  if (buffered < BUFFER_MIN_SECONDS) return true;
  if (buffered >= BUFFER_TARGET_SECONDS) return false;
  return (
    buffered + estimateSentenceSeconds(input.nextSentenceText, input.speed, input.nextRestSeconds ?? 0) <=
    BUFFER_MAX_SECONDS
  );
}
