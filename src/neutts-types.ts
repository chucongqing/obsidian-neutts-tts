/**
 * Minimal typings for the neuttsjs package we load at runtime from
 * <pluginDir>/vendor/neuttsjs. Only the API surface this plugin uses is declared.
 */

export interface NeuttsSynthesizeOptions {
  voice?: string;
  language?: string;
  seed?: number | string;
  includeWords?: boolean;
  signal?: AbortSignal;
}

export interface NeuttsSynthesisResult {
  audio: Float32Array;
  cutShort: boolean;
  duration: number;
  warnings: Array<{ code: string; message: string }>;
  seed?: string;
}

export interface NeuttsVoiceInfo {
  id: string;
  language: string;
  gender: string | null;
  builtin: boolean;
}

export interface NeuttsModelHandle {
  readonly sampleRate: number;
  synthesize(text: string, options?: NeuttsSynthesizeOptions): Promise<NeuttsSynthesisResult>;
  listVoices(): NeuttsVoiceInfo[];
  supportsLanguage(language: string): boolean;
  close(): Promise<void>;
}

export interface NeuttsModule {
  NeuTTSMini: {
    open(options: {
      modelDir: string;
      defaultLanguage?: string;
      threads?: number;
      compute?: "auto" | "neural-engine" | "cpu";
      offline?: boolean;
      verify?: boolean;
      queue?: { max?: number };
    }): Promise<NeuttsModelHandle>;
  };
  encodeWav?: (samples: Float32Array, options?: { sampleRate?: number; format?: "pcm16" | "f32le" }) => Uint8Array;
  SPEAKERS?: readonly string[];
  version?: string;
  runtimeVersion?: string;
}
