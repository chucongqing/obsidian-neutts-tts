/**
 * Splits cleaned note text into sentence-sized synthesis pieces.
 *
 * neuTTS synthesizes at most 30 seconds of audio per call, so long sentences are
 * split further (after clauses, then at word/CJK boundaries, then by characters)
 * and every piece is kept under MAX_PIECE_SECONDS with some safety margin.
 *
 * The duration estimate mirrors neuttsjs lib/text.js (MIT, see THIRD_PARTY_NOTICES.md)
 * so planning stays a pure function that can be unit-tested without the native addon.
 */

/** Conservative per-piece duration cap; the runtime cuts audio at 30 seconds. */
export const MAX_PIECE_SECONDS = 24;

export const PARAGRAPH_PAUSE_SECONDS = 0.75;
export const SENTENCE_PAUSE_SECONDS = 0.5;
export const CLAUSE_PAUSE_SECONDS = 0.25;

export interface SpeechPiece {
  /** Text sent to the synthesizer and shown in the player. */
  text: string;
  /** Silence appended after this piece before the next one, in seconds. */
  restAfter: number;
}

const SENTENCE_ENDS = "。！？；!?;…";
const CLAUSE_ENDS = "，,、：:—–";
const CLOSERS = "”’」』）】》〉\"')]}";

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x31f0 && cp <= 0x31ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x1100 && cp <= 0x11ff)
  );
}

/** Estimated spoken duration of `text` in seconds at normal speed (same model as neuttsjs). */
export function estimateSeconds(text: string): number {
  let cjk = 0;
  let digits = 0;
  let words = 0;
  let extraWordChars = 0;
  let wordLen = 0;
  let sentencePauses = 0;
  let clausePauses = 0;

  const flushWord = () => {
    if (wordLen > 0) {
      words++;
      if (wordLen > 4) extraWordChars += wordLen - 4;
      wordLen = 0;
    }
  };

  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isCjkCodePoint(cp)) {
      flushWord();
      cjk++;
    } else if (/\p{L}/u.test(ch)) {
      wordLen++;
    } else if (/\p{N}/u.test(ch)) {
      flushWord();
      digits++;
    } else {
      flushWord();
      if (SENTENCE_ENDS.includes(ch) || ch === "\n") sentencePauses++;
      else if (CLAUSE_ENDS.includes(ch)) clausePauses++;
    }
  }
  flushWord();

  return cjk * 0.22 + words * 0.35 + extraWordChars * 0.05 + digits * 0.3 + sentencePauses * 0.2 + clausePauses * 0.08;
}

type Boundary = "none" | "sentence" | "paragraph";

interface RawSentence {
  text: string;
  boundary: Boundary;
}

function hasSpeakableCharacters(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function isSentencePunctuation(ch: string, next: string | undefined): boolean {
  if (SENTENCE_ENDS.includes(ch)) return true;
  if (ch === ".") return next === undefined || /\s/.test(next);
  return false;
}

/**
 * Splits text into sentences. Sentence-ending punctuation and closing quotes stay with
 * the sentence; a newline counts as a paragraph boundary even without punctuation.
 */
export function splitSentences(text: string): RawSentence[] {
  const source = text.replace(/\r\n?/g, "\n");
  const out: RawSentence[] = [];
  let cur = "";
  let i = 0;

  const flush = (boundary: Boundary) => {
    const cleaned = cur.replace(/\s+/g, " ").trim();
    cur = "";
    if (!cleaned) return;
    if (!hasSpeakableCharacters(cleaned)) {
      // Keep the stronger pause for the previous piece when a symbol-only chunk is dropped.
      const previous = out.at(-1);
      if (previous && boundary === "paragraph" && previous.boundary === "sentence") previous.boundary = "paragraph";
      return;
    }
    out.push({ text: cleaned, boundary });
  };

  while (i < source.length) {
    const ch = source[i];

    if (ch === "\n") {
      flush("paragraph");
      while (i < source.length && /\s/.test(source[i])) i++;
      continue;
    }

    if (isSentencePunctuation(ch, source[i + 1])) {
      cur += ch;
      i++;
      // Absorb repeated marks ("……", "?!") and closing quotes/brackets.
      while (i < source.length && (SENTENCE_ENDS.includes(source[i]) || CLOSERS.includes(source[i]))) {
        if (source[i] === "…" || SENTENCE_ENDS.includes(source[i]) || CLOSERS.includes(source[i])) {
          cur += source[i];
          i++;
        }
      }
      // Look past horizontal whitespace to decide whether a newline follows.
      let j = i;
      while (j < source.length && (source[j] === " " || source[j] === "\t")) j++;
      if (source[j] === "\n") {
        flush("paragraph");
        while (j < source.length && /\s/.test(source[j])) j++;
        i = j;
      } else {
        flush("sentence");
        i = j;
      }
      continue;
    }

    cur += ch;
    i++;
  }

  flush("none");
  return out;
}

function splitAfterSet(text: string, set: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of text) {
    cur += ch;
    if (set.includes(ch)) {
      out.push(cur);
      cur = "";
    }
  }
  if (cur) out.push(cur);
  return out;
}

function splitWhitespace(text: string): string[] {
  return text.match(/\S+\s*|\s+/g) ?? [text];
}

function splitUnits(text: string): string[] {
  const units: string[] = [];
  let cur = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isCjkCodePoint(cp)) {
      if (cur) {
        units.push(...splitWhitespace(cur));
        cur = "";
      }
      units.push(ch);
    } else {
      cur += ch;
    }
  }
  if (cur) units.push(...splitWhitespace(cur));
  return units;
}

function hardSplit(text: string, maxSeconds: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of text) {
    const next = cur + ch;
    if (cur && estimateSeconds(next) > maxSeconds) {
      out.push(cur);
      cur = ch;
    } else {
      cur = next;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Splits one over-long sentence into clause/unit/character chunks that each fit the cap. */
function splitToFit(piece: string, maxSeconds: number): string[] {
  if (!piece.trim() || estimateSeconds(piece) <= maxSeconds) return piece.trim() ? [piece] : [];

  const clauses = splitAfterSet(piece, CLAUSE_ENDS);
  if (clauses.length > 1) {
    const out: string[] = [];
    for (const clause of clauses) out.push(...splitToFit(clause, maxSeconds));
    return out;
  }

  const units = splitUnits(piece);
  if (units.length > 1) {
    const out: string[] = [];
    for (const unit of units) {
      if (estimateSeconds(unit) <= maxSeconds) out.push(unit);
      else out.push(...hardSplit(unit, maxSeconds));
    }
    return out;
  }

  return hardSplit(piece, maxSeconds);
}

/** Splits an over-long sentence and greedily merges adjacent chunks up to the cap. */
export function splitLongSentence(sentence: string, maxSeconds = MAX_PIECE_SECONDS): string[] {
  const trimmed = sentence.trim();
  if (!trimmed) return [];
  if (estimateSeconds(trimmed) <= maxSeconds) return [trimmed];

  // Keep the raw chunks while merging: word units carry their trailing space, and trimming
  // them early would glue English words together.
  const pieces: string[] = [];
  for (const chunk of splitToFit(trimmed, maxSeconds)) {
    if (chunk.trim()) pieces.push(chunk);
  }

  const merged: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const candidate = current + piece;
    if (current && estimateSeconds(candidate) > maxSeconds) {
      merged.push(current.trim());
      current = piece;
    } else {
      current = candidate;
    }
  }
  if (current.trim()) merged.push(current.trim());
  return merged;
}

function boundaryPause(boundary: Boundary): number {
  if (boundary === "paragraph") return PARAGRAPH_PAUSE_SECONDS;
  if (boundary === "sentence") return SENTENCE_PAUSE_SECONDS;
  return 0;
}

function clausePauseAfter(piece: string): number {
  const trimmed = piece.trimEnd();
  const last = trimmed.at(-1) ?? "";
  return CLAUSE_ENDS.includes(last) ? CLAUSE_PAUSE_SECONDS : 0;
}

/** Turns cleaned note text into synthesis pieces with the pause that follows each one. */
export function planSpeech(text: string, maxSeconds = MAX_PIECE_SECONDS): SpeechPiece[] {
  const pieces: SpeechPiece[] = [];

  for (const sentence of splitSentences(text)) {
    const chunks = splitLongSentence(sentence.text, maxSeconds);
    for (let index = 0; index < chunks.length; index++) {
      const chunk = chunks[index];
      const isLastChunk = index === chunks.length - 1;
      const restAfter = isLastChunk ? boundaryPause(sentence.boundary) : clausePauseAfter(chunk);
      pieces.push({ text: chunk, restAfter });
    }
  }

  const last = pieces.at(-1);
  if (last) last.restAfter = 0;
  return pieces;
}

/** Estimated audible seconds for a piece at the given playback speed (including its trailing pause). */
export function estimatePieceSeconds(text: string, speed: number, restAfter = 0): number {
  const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
  return (estimateSeconds(text) + restAfter) / safeSpeed;
}
