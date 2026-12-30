export type LanguageCode = "zh" | "en" | "ja" | "ko" | "fr" | "de" | "es" | "pt" | "it";

export interface LanguageInfo {
  id: LanguageCode;
  label: string;
  /** Optional note shown in dropdowns (for example a missing optional dictionary). */
  hint?: string;
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { id: "zh", label: "中文" },
  { id: "en", label: "English" },
  { id: "ja", label: "日本語", hint: "需要日语词典" },
  { id: "ko", label: "한국어" },
  { id: "fr", label: "Français" },
  { id: "de", label: "Deutsch" },
  { id: "es", label: "Español" },
  { id: "pt", label: "Português" },
  { id: "it", label: "Italiano" },
];

export type VoiceGender = "female" | "male";

export interface VoiceInfo {
  id: string;
  language: LanguageCode;
  gender: VoiceGender;
}

/** The 22 built-in neuttsjs voices (voices/voices.json), grouped by language. */
const VOICE_DEFS = [
  { id: "mei", language: "zh", gender: "female" },
  { id: "wei", language: "zh", gender: "male" },
  { id: "hao", language: "zh", gender: "male" },
  { id: "amelia", language: "en", gender: "female" },
  { id: "oscar", language: "en", gender: "male" },
  { id: "haruka", language: "ja", gender: "female" },
  { id: "kenji", language: "ja", gender: "male" },
  { id: "minji", language: "ko", gender: "female" },
  { id: "junho", language: "ko", gender: "male" },
  { id: "camille", language: "fr", gender: "female" },
  { id: "chloe", language: "fr", gender: "female" },
  { id: "louis", language: "fr", gender: "male" },
  { id: "jonas", language: "de", gender: "male" },
  { id: "lena", language: "de", gender: "female" },
  { id: "felix", language: "de", gender: "male" },
  { id: "lucia", language: "es", gender: "female" },
  { id: "carmen", language: "es", gender: "female" },
  { id: "diego", language: "es", gender: "male" },
  { id: "beatriz", language: "pt", gender: "female" },
  { id: "rafael", language: "pt", gender: "male" },
  { id: "giulia", language: "it", gender: "female" },
  { id: "marco", language: "it", gender: "male" },
] as const satisfies readonly VoiceInfo[];

export type VoiceId = (typeof VOICE_DEFS)[number]["id"];

export const VOICES: readonly VoiceInfo[] = VOICE_DEFS;

export const VOICE_IDS: readonly string[] = VOICES.map((voice) => voice.id);

export function isVoiceId(value: unknown): value is VoiceId {
  return typeof value === "string" && VOICE_IDS.includes(value);
}

export function voiceInfo(id: string): VoiceInfo | undefined {
  return VOICES.find((voice) => voice.id === id);
}

export function isLanguageCode(value: unknown): value is LanguageCode {
  return typeof value === "string" && LANGUAGES.some((language) => language.id === value);
}

export function languageLabel(language: LanguageCode): string {
  const info = LANGUAGES.find((item) => item.id === language);
  if (!info) return language;
  return info.hint ? `${info.label}（${info.hint}）` : info.label;
}

export function voicesForLanguage(language: LanguageCode): readonly VoiceInfo[] {
  return VOICES.filter((voice) => voice.language === language);
}

/** First built-in voice of a language (mei for zh, amelia for en, ...). */
export function defaultVoiceForLanguage(language: LanguageCode): VoiceId {
  const match = VOICES.find((voice) => voice.language === language);
  return (match?.id ?? "mei") as VoiceId;
}

export function voiceLabel(id: string): string {
  const info = voiceInfo(id);
  if (!info) return id;
  return `${info.id}（${info.gender === "female" ? "女声" : "男声"}）`;
}

export const SPEED_MIN = 0.6;
export const SPEED_MAX = 1.6;
export const SPEED_STEP = 0.1;
export const SPEED_OPTIONS = [0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6] as const;

export interface ReaderOptions {
  language: LanguageCode;
  voice: VoiceId;
  /** Playback rate: 1.0 is normal speed, 0.6–1.6. Implemented with Web Audio playbackRate. */
  speed: number;
}

export interface NeuttsSettings extends ReaderOptions {
  /** When a Markdown editor has focus, begin at the paragraph under the cursor. */
  startFromCursor: boolean;
  /** Optional custom model folder; empty means <pluginDir>/models. */
  modelDir: string;
}

export const DEFAULT_SETTINGS: NeuttsSettings = {
  language: "zh",
  voice: "mei",
  speed: 1.0,
  startFromCursor: true,
  modelDir: "",
};

export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return DEFAULT_SETTINGS.speed;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(speed * 10) / 10));
}

/**
 * Applies a patch to reader options while keeping voice and language consistent:
 * a voice from another language is replaced by the default voice of the new language.
 */
export function resolveReaderOptions(current: ReaderOptions, patch: Partial<ReaderOptions>): ReaderOptions {
  const language: LanguageCode = isLanguageCode(patch.language) ? patch.language : current.language;
  const currentVoice = isVoiceId(current.voice) ? current.voice : defaultVoiceForLanguage(language);

  let voice: VoiceId;
  if (isVoiceId(patch.voice) && voiceInfo(patch.voice)?.language === language) {
    voice = patch.voice;
  } else if (voiceInfo(currentVoice)?.language !== language) {
    voice = defaultVoiceForLanguage(language);
  } else {
    voice = currentVoice;
  }

  const speed = patch.speed !== undefined ? clampSpeed(patch.speed) : clampSpeed(current.speed);
  return { language, voice, speed };
}

export function sanitizeSettings(raw: unknown): NeuttsSettings {
  const value = (raw ?? {}) as Partial<Record<keyof NeuttsSettings, unknown>>;
  const base: ReaderOptions = {
    language: isLanguageCode(value.language) ? value.language : DEFAULT_SETTINGS.language,
    voice: isVoiceId(value.voice) ? value.voice : DEFAULT_SETTINGS.voice,
    speed: typeof value.speed === "number" ? clampSpeed(value.speed) : DEFAULT_SETTINGS.speed,
  };
  const options = resolveReaderOptions(
    {
      language: DEFAULT_SETTINGS.language,
      voice: DEFAULT_SETTINGS.voice,
      speed: DEFAULT_SETTINGS.speed,
    },
    base,
  );
  const modelDir = typeof value.modelDir === "string" ? value.modelDir.trim().slice(0, 1024) : "";
  return {
    ...options,
    startFromCursor: typeof value.startFromCursor === "boolean" ? value.startFromCursor : DEFAULT_SETTINGS.startFromCursor,
    modelDir,
  };
}

export function formatSpeed(speed: number): string {
  return `${speed.toFixed(1)}×`;
}

export const PLUGIN_VERSION = "0.1.0";
