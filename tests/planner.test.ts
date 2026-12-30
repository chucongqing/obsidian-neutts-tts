import { describe, expect, it } from "vitest";
import {
  CLAUSE_PAUSE_SECONDS,
  MAX_PIECE_SECONDS,
  PARAGRAPH_PAUSE_SECONDS,
  SENTENCE_PAUSE_SECONDS,
  estimatePieceSeconds,
  estimateSeconds,
  planSpeech,
  splitLongSentence,
  splitSentences,
} from "../src/planner";

describe("estimateSeconds", () => {
  it("follows the neuttsjs duration model", () => {
    expect(estimateSeconds("")).toBe(0);
    expect(estimateSeconds("中".repeat(10))).toBeCloseTo(2.2, 6);
    // Two 5-letter words: 2 * 0.35 plus 2 extra characters at 0.05.
    expect(estimateSeconds("hello world")).toBeCloseTo(0.8, 6);
    // Like neuttsjs, a bare ASCII period does not add a sentence pause to the estimate.
    expect(estimateSeconds("hello world.")).toBeCloseTo(0.8, 6);
    expect(estimateSeconds("123")).toBeCloseTo(0.9, 6);
    expect(estimateSeconds("你好，世界。")).toBeCloseTo(4 * 0.22 + 0.08 + 0.2, 6);
    // "extraordinary" (13 letters, 9 extra) + "word" (4 letters).
    expect(estimateSeconds("extraordinary word")).toBeCloseTo(2 * 0.35 + 9 * 0.05, 6);
  });

  it("scales by playback speed and includes the trailing pause", () => {
    expect(estimatePieceSeconds("中".repeat(10), 1, 0.5)).toBeCloseTo(2.7, 6);
    expect(estimatePieceSeconds("中".repeat(10), 2, 0.5)).toBeCloseTo(1.35, 6);
  });
});

describe("splitSentences", () => {
  it("splits on sentence punctuation and newlines and keeps closing quotes", () => {
    expect(splitSentences("他说：“你好。”然后走了。").map((s) => s.text)).toEqual(["他说：“你好。”", "然后走了。"]);
    expect(splitSentences("等等……然后呢？！好。").map((s) => s.text)).toEqual(["等等……", "然后呢？！", "好。"]);
  });

  it("handles English sentences without breaking decimals", () => {
    expect(splitSentences("Hello world. Next sentence.").map((s) => s.text)).toEqual(["Hello world.", "Next sentence."]);
    expect(splitSentences("Pi is 3.14 exactly.").map((s) => s.text)).toEqual(["Pi is 3.14 exactly."]);
  });

  it("marks paragraph boundaries for newlines", () => {
    const sentences = splitSentences("第一行\n第二行。\n\n第三段");
    expect(sentences.map((s) => s.text)).toEqual(["第一行", "第二行。", "第三段"]);
    expect(sentences.map((s) => s.boundary)).toEqual(["paragraph", "paragraph", "none"]);
  });

  it("drops symbol-only chunks and returns nothing for blank text", () => {
    expect(splitSentences("   \n\n  ")).toEqual([]);
    expect(splitSentences("——。").map((s) => s.text)).toEqual([]);
  });
});

describe("planSpeech", () => {
  it("assigns sentence and paragraph pauses", () => {
    expect(planSpeech("第一句。第二句！\n第三段")).toEqual([
      { text: "第一句。", restAfter: SENTENCE_PAUSE_SECONDS },
      { text: "第二句！", restAfter: PARAGRAPH_PAUSE_SECONDS },
      { text: "第三段", restAfter: 0 },
    ]);
  });

  it("keeps the last piece free of a trailing pause and returns [] for empty text", () => {
    expect(planSpeech("")).toEqual([]);
    const pieces = planSpeech("甲。\n\n乙。");
    expect(pieces.map((piece) => piece.restAfter)).toEqual([PARAGRAPH_PAUSE_SECONDS, 0]);
  });

  it("works for English text", () => {
    expect(planSpeech("Hello world. Next sentence.")).toEqual([
      { text: "Hello world.", restAfter: SENTENCE_PAUSE_SECONDS },
      { text: "Next sentence.", restAfter: 0 },
    ]);
  });
});

describe("splitLongSentence", () => {
  it("returns short sentences unchanged", () => {
    expect(splitLongSentence("短句。")).toEqual(["短句。"]);
    expect(splitLongSentence("   ")).toEqual([]);
  });

  it("hard-splits a long sentence without punctuation under the cap", () => {
    const text = "中".repeat(200);
    const pieces = splitLongSentence(text);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).toBe(text);
    for (const piece of pieces) expect(estimateSeconds(piece)).toBeLessThanOrEqual(MAX_PIECE_SECONDS);
  });

  it("splits long clauses at commas and assigns clause pauses", () => {
    const text = `${"甲".repeat(40)}，${"乙".repeat(40)}，${"丙".repeat(40)}，${"丁".repeat(40)}。`;
    const planned = planSpeech(text);
    expect(planned.length).toBeGreaterThan(1);
    expect(planned.map((piece) => piece.text).join("")).toBe(text);
    for (const piece of planned) expect(estimateSeconds(piece.text)).toBeLessThanOrEqual(MAX_PIECE_SECONDS);
    for (const piece of planned.slice(0, -1)) {
      expect(piece.restAfter).toBe(piece.text.endsWith("，") ? CLAUSE_PAUSE_SECONDS : 0);
    }
    expect(planned.at(-1)?.restAfter).toBe(0);
  });

  it("splits long English text at word boundaries and keeps every piece under the cap", () => {
    const text = `${"word ".repeat(80)}end.`;
    const pieces = splitLongSentence(text);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join(" ")).toBe(text.trim());
    for (const piece of pieces) expect(estimateSeconds(piece)).toBeLessThanOrEqual(MAX_PIECE_SECONDS);
  });

  it("merges adjacent short chunks greedily", () => {
    const text = "a，b，c，d，e，f，g，h，i，j，k，l，m，n，o，p，q，r，s，t，u，v，w，x，y，z。";
    const pieces = splitLongSentence(text, 3);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(estimateSeconds(piece)).toBeLessThanOrEqual(3);
  });
});
