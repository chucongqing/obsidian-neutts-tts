import { describe, expect, it } from "vitest";
import {
  BUFFER_MAX_SECONDS,
  BUFFER_MIN_SECONDS,
  BUFFER_TARGET_SECONDS,
  estimateSentenceSeconds,
  shouldSynthesizeNext,
} from "../src/buffer-policy";
import {
  DEFAULT_SETTINGS,
  formatSpeed,
  resolveReaderOptions,
  sanitizeSettings,
  voiceInfo,
  voicesForLanguage,
} from "../src/constants";

describe("streaming buffer policy", () => {
  const base = { inFlight: 0, remainingSentences: 100, nextSentenceText: "这是一个普通长度的句子。", speed: 1 };

  it("keeps the configured window within 20–40 seconds", () => {
    expect(BUFFER_MIN_SECONDS).toBe(20);
    expect(BUFFER_TARGET_SECONDS).toBe(30);
    expect(BUFFER_MAX_SECONDS).toBe(40);
  });

  it("always requests while below 20 s", () => {
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 0 })).toBe(true);
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 19.9 })).toBe(true);
  });

  it("never has more than one synthesis request in flight", () => {
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 5, inFlight: 1 })).toBe(false);
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 35, inFlight: 1 })).toBe(false);
  });

  it("stops requesting once 30 s are buffered", () => {
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 30 })).toBe(false);
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 38 })).toBe(false);
  });

  it("between 20 and 30 s, requests only if the next sentence should fit under 40 s", () => {
    const short = "短句。";
    const long = "长".repeat(60);
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 20, nextSentenceText: short })).toBe(true);
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 35, nextSentenceText: short })).toBe(false);
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 25, nextSentenceText: long })).toBe(true);
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 27, nextSentenceText: long })).toBe(false);
  });

  it("counts the trailing pause and playback speed in the estimate", () => {
    const text = "中".repeat(20); // 4.4 s at normal speed
    const longer = "中".repeat(40); // 8.8 s at normal speed
    expect(estimateSentenceSeconds(text, 1)).toBeCloseTo(4.4, 6);
    expect(estimateSentenceSeconds(text, 1, 0.75)).toBeCloseTo(5.15, 6);
    expect(estimateSentenceSeconds(text, 2)).toBeCloseTo(2.2, 6);
    // Inside the 20–30 s band the next sentence is requested only if it still fits under 40 s.
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 28, nextSentenceText: text, nextRestSeconds: 0.5 })).toBe(true);
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 28, nextSentenceText: longer, speed: 1 })).toBe(true);
    // At 0.6x speed the same sentence takes 14.7 s: 28 + 14.7 > 40, so wait for playback to drain.
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 28, nextSentenceText: longer, speed: 0.6 })).toBe(false);
  });

  it("does nothing when the article is exhausted", () => {
    expect(shouldSynthesizeNext({ ...base, bufferedSeconds: 0, remainingSentences: 0 })).toBe(false);
  });

  it("estimates sentence durations with sensible bounds", () => {
    expect(estimateSentenceSeconds("", 1)).toBe(0.8);
    expect(estimateSentenceSeconds("中".repeat(60), 1)).toBeCloseTo(13.2, 6);
    expect(estimateSentenceSeconds("中".repeat(100), 0.6)).toBe(24);
    expect(estimateSentenceSeconds("中".repeat(20), 1.6)).toBeLessThan(estimateSentenceSeconds("中".repeat(20), 1));
  });

  it("simulated streaming stays inside roughly 20–40 s and schedules early", () => {
    const sentenceSeconds = 3.5;
    let buffered = 0;
    let inFlight = 0;
    let remaining = 500;
    let requested = 0;
    let firstRequestAtBuffered = -1;
    while (remaining > 0) {
      if (shouldSynthesizeNext({ ...base, bufferedSeconds: buffered, inFlight, remainingSentences: remaining })) {
        if (firstRequestAtBuffered < 0) firstRequestAtBuffered = buffered;
        inFlight++;
        remaining--;
        requested++;
      }
      if (inFlight > 0) {
        // Synthesizing is much faster than playback: assume it returns immediately.
        inFlight--;
        buffered += sentenceSeconds;
      } else {
        // Consume one second of audio.
        buffered = Math.max(0, buffered - 1);
      }
      expect(buffered).toBeLessThanOrEqual(BUFFER_MAX_SECONDS + sentenceSeconds);
    }
    expect(firstRequestAtBuffered).toBe(0);
    expect(requested).toBe(500);
  });
});

describe("voices and languages", () => {
  it("lists 22 built-in voices across 9 languages", () => {
    expect(voicesForLanguage("zh").map((voice) => voice.id)).toEqual(["mei", "wei", "hao"]);
    expect(voicesForLanguage("en").map((voice) => voice.id)).toEqual(["amelia", "oscar"]);
    expect(voicesForLanguage("ja").map((voice) => voice.id)).toEqual(["haruka", "kenji"]);
    expect(voiceInfo("mei")?.gender).toBe("female");
    expect(voiceInfo("wei")?.language).toBe("zh");
    const counts = ["zh", "en", "ja", "ko", "fr", "de", "es", "pt", "it"].map(
      (language) => voicesForLanguage(language as "zh").length,
    );
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(22);
  });
});

describe("settings helpers", () => {
  it("sanitizes invalid stored values and clamps ranges", () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ voice: "nope", language: "xx", speed: 99, startFromCursor: "yes", modelDir: 123 })).toEqual({
      language: "zh",
      voice: "mei",
      speed: 1.6,
      startFromCursor: true,
      modelDir: "",
    });
    expect(
      sanitizeSettings({ language: "en", voice: "amelia", speed: 0.72, startFromCursor: false, modelDir: "  D:\\models  " }),
    ).toEqual({
      language: "en",
      voice: "amelia",
      speed: 0.7,
      startFromCursor: false,
      modelDir: "D:\\models",
    });
  });

  it("keeps voice and language consistent", () => {
    expect(sanitizeSettings({ language: "en", voice: "mei" }).voice).toBe("amelia");
    expect(sanitizeSettings({ language: "zh", voice: "amelia" }).voice).toBe("mei");
    expect(sanitizeSettings({ language: "ja", voice: "haruka" }).voice).toBe("haruka");
  });

  it("resolves option patches", () => {
    const current = { language: "zh" as const, voice: "mei" as const, speed: 1 };
    expect(resolveReaderOptions(current, { language: "en" })).toEqual({ language: "en", voice: "amelia", speed: 1 });
    expect(resolveReaderOptions(current, { voice: "wei" })).toEqual({ language: "zh", voice: "wei", speed: 1 });
    expect(resolveReaderOptions(current, { voice: "oscar" })).toEqual(current);
    expect(resolveReaderOptions(current, { language: "en", voice: "oscar" })).toEqual({
      language: "en",
      voice: "oscar",
      speed: 1,
    });
    expect(resolveReaderOptions(current, { speed: 9 })).toEqual({ ...current, speed: 1.6 });
    expect(resolveReaderOptions(current, { speed: 0.1 })).toEqual({ ...current, speed: 0.6 });
  });

  it("formats speed", () => {
    expect(formatSpeed(1)).toBe("1.0×");
    expect(formatSpeed(1.25)).toBe("1.3×");
  });
});
