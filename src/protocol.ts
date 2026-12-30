import type { LanguageCode, VoiceId } from "./constants";

/** Audio for one synthesized sentence, delivered by the engine. */
export interface EngineAudioEvent {
  jobId: number;
  index: number;
  samples: Float32Array<ArrayBuffer>;
  sampleRate: number;
  tookMs: number;
}

/** Asynchronous synthesis/engine error; a jobId marks the run it belongs to. */
export interface EngineErrorEvent {
  jobId?: number;
  index?: number;
  message: string;
}

export interface PlanResult {
  jobId: number;
  /** Display/synthesis text for each sentence. */
  sentences: string[];
  /** Trailing pause after each sentence, in seconds. */
  rests: number[];
}

export interface SynthRequest {
  jobId: number;
  index: number;
  voice: VoiceId;
  language: LanguageCode;
}

/** The subset of the engine the controller needs; easy to fake in tests. */
export interface ReaderEngine {
  init(onStatus?: (label: string) => void): Promise<void>;
  plan(text: string, language: LanguageCode): Promise<PlanResult>;
  /** Requests one sentence. Results arrive through the onAudio callback. */
  synth(request: SynthRequest): void;
  /** Aborts the in-flight synthesis and forgets the current sentence plan. */
  cancel(): void;
  dispose(): void;
}
