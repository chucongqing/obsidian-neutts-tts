/**
 * Turns Obsidian-flavored Markdown into speakable blocks.
 *
 * The extractor is deliberately rule-based and keeps each block's source offsets so a
 * cursor position can be mapped back to the paragraph that contains it.
 */

export interface SpeechBlock {
  /** Cleaned text that is sent to the TTS engine. */
  text: string;
  /** UTF-16 offset in the Markdown source where the block starts. */
  start: number;
  /** UTF-16 offset in the Markdown source where the block ends (exclusive). */
  end: number;
}

interface SourceLine {
  text: string;
  start: number;
  end: number;
}

interface DelimitedState {
  htmlComment: boolean;
  obsidianComment: boolean;
}

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const HEADING_RE = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const LIST_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const CALLOUT_RE = /^\[![^\]]+\][+-]?\s*(.*)$/;
const FOOTNOTE_DEF_RE = /^\s*\[\^[^\]]+\]:/;
const LINK_DEF_RE = /^\s*\[[^\]]+\]:\s+\S+/;
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitLines(markdown: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let offset = 0;
  for (const raw of markdown.split("\n")) {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    lines.push({ text, start: offset, end: offset + text.length });
    offset += raw.length + 1;
  }
  return lines;
}

/** Removes HTML comments and Obsidian %% comments, also across line boundaries. */
function stripDelimitedComments(line: string, state: DelimitedState): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (state.htmlComment) {
      const end = line.indexOf("-->", i);
      if (end === -1) return out;
      state.htmlComment = false;
      i = end + 3;
      continue;
    }
    if (state.obsidianComment) {
      const end = line.indexOf("%%", i);
      if (end === -1) return out;
      state.obsidianComment = false;
      i = end + 2;
      continue;
    }
    const html = line.indexOf("<!--", i);
    const obsidian = line.indexOf("%%", i);
    const next = [html, obsidian].filter((n) => n !== -1).sort((a, b) => a - b)[0];
    if (next === undefined) {
      out += line.slice(i);
      break;
    }
    out += line.slice(i, next);
    if (next === html) {
      state.htmlComment = true;
      i = next + 4;
    } else {
      state.obsidianComment = true;
      i = next + 2;
    }
  }
  return out;
}

function stripBlockquotePrefix(line: string): { text: string; quoted: boolean } {
  const match = line.match(/^\s*(?:>\s?)+/);
  if (!match) return { text: line, quoted: false };
  return { text: line.slice(match[0].length), quoted: true };
}

function wikilinkText(inner: string): string {
  const [rawTarget, ...aliasParts] = inner.split("|");
  const alias = aliasParts.join("|").trim();
  if (alias) return alias;

  const hash = rawTarget.indexOf("#");
  const pagePart = (hash === -1 ? rawTarget : rawTarget.slice(0, hash)).trim();
  const headingPart = hash === -1 ? "" : rawTarget.slice(hash + 1).replace(/^#/, "").replace(/^\^/, "").trim();
  const pageName = pagePart.replace(/\.md$/i, "").split("/").filter(Boolean).pop() ?? "";
  if (pageName && headingPart) return `${pageName} ${headingPart}`;
  return headingPart || pageName || inner.trim();
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
};

export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

/** Cleans inline Markdown and Obsidian syntax from one line or paragraph fragment. */
export function cleanInline(input: string): string {
  let text = input;

  // Protect backslash-escaped characters from markdown parsing with private-use placeholders.
  const escaped: string[] = [];
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!|>~$])/g, (_, char: string) => {
    escaped.push(char);
    return `\uE000${escaped.length - 1}\uE001`;
  });

  // Embeds and images: never read them aloud (alt text is often a file name).
  text = text.replace(/!\[\[[^\]]*\]\]/g, " ");
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");

  // Wikilinks: keep the alias, otherwise the readable part of the target.
  text = text.replace(/\[\[([^\]]+)\]\]/g, (_, inner: string) => ` ${wikilinkText(inner)} `);

  // Inline code is not useful to listen to.
  text = text.replace(/`+[^`\n]*`+/g, " ");

  // Footnote references, callout markers.
  text = text.replace(/\[\^[^\]]+\]/g, "");
  text = text.replace(/\[![^\]]+\][+-]?/g, " ");

  // Markdown links and reference links: keep the label.
  text = text.replace(/\[([^\]]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");

  // Autolinks, HTML tags, bare URLs and inline math.
  text = text.replace(/<((?:https?|mailto|obsidian):[^>\s]+)>/gi, " ");
  text = text.replace(/<[^>\n]+>/g, " ");
  text = text.replace(/(?:https?:\/\/|www\.)[^\s<>()，。；！？、）】》」』]+/gi, " ");
  text = text.replace(/\$[^$\n]+\$/g, " ");

  // Emphasis, highlights, strikethrough.
  text = text.replace(/==([^=\n]+)==/g, "$1");
  text = text.replace(/~~([^~\n]+)~~/g, "$1");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "$1");
  text = text.replace(/__([^_\n]+)__/g, "$1");
  text = text.replace(/\*([^*\n]+)\*/g, "$1");
  text = text.replace(/(?<![\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])/gu, "$1");

  // Obsidian tags and block ids.
  text = text.replace(/(^|\s)#[^\s#]+/gu, " ");
  text = text.replace(/\s+\^[A-Za-z0-9-]+\s*$/g, " ");

  // Restore escaped characters and decode HTML entities.
  text = text.replace(/\uE000(\d+)\uE001/g, (_, index: string) => escaped[Number(index)] ?? "");
  text = decodeEntities(text);

  // Tidy up spacing around CJK punctuation.
  text = text
    .replace(/[\u00a0\u3000]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s+([，。；：！？、）】》」』])/g, "$1")
    .replace(/([（【《「『])\s+/g, "$1")
    .trim();

  return text;
}

function joinSoftLines(previous: string, next: string): string {
  if (!previous) return next;
  if (!next) return previous;
  const asciiBoundary = /[\x21-\x7e]$/.test(previous) && /^[\x21-\x7e]/.test(next);
  return previous + (asciiBoundary ? " " : "") + next;
}

function hasSpeakableCharacters(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * Extract speakable blocks from Markdown, preserving their positions in the source.
 */
export function extractSpeechBlocks(markdown: string): SpeechBlock[] {
  const blocks: SpeechBlock[] = [];
  const pushBlock = (rawText: string, start: number, end: number) => {
    const cleaned = cleanInline(rawText);
    if (cleaned && hasSpeakableCharacters(cleaned)) blocks.push({ text: cleaned, start, end });
  };

  const source = markdown.replace(/^\uFEFF/, "");
  const lines = splitLines(source);
  const commentState: DelimitedState = { htmlComment: false, obsidianComment: false };

  let inFrontmatter = lines.length > 0 && lines[0].text.trim() === "---";
  let fence: { char: string; length: number } | null = null;
  let inMath = false;
  let inRawHtml = false;
  let paragraph = { raw: "", start: 0, end: 0 };

  const flushParagraph = () => {
    if (paragraph.raw) {
      pushBlock(paragraph.raw, paragraph.start, paragraph.end);
      paragraph = { raw: "", start: 0, end: 0 };
    }
  };
  const addStandalone = (rawText: string, line: SourceLine) => {
    flushParagraph();
    pushBlock(rawText, line.start, line.end);
  };
  const addParagraphLine = (rawText: string, line: SourceLine) => {
    if (!rawText.trim()) {
      flushParagraph();
      return;
    }
    if (!paragraph.raw) {
      paragraph = { raw: rawText, start: line.start, end: line.end };
    } else {
      paragraph = { raw: joinSoftLines(paragraph.raw, rawText), start: paragraph.start, end: line.end };
    }
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];

    // YAML frontmatter at the very top of the note.
    if (inFrontmatter) {
      if (index > 0 && (line.text.trim() === "---" || line.text.trim() === "...")) inFrontmatter = false;
      continue;
    }

    const withoutComments = stripDelimitedComments(line.text, commentState);

    // Raw <style>/<script> blocks.
    if (inRawHtml) {
      if (/<\/(?:style|script)>/i.test(withoutComments)) inRawHtml = false;
      continue;
    }
    if (/^\s*<(?:style|script)\b/i.test(withoutComments)) {
      flushParagraph();
      if (!/<\/(?:style|script)>/i.test(withoutComments)) inRawHtml = true;
      continue;
    }

    const quoted = stripBlockquotePrefix(withoutComments);
    const text = quoted.text;

    // Fenced code blocks (also when wrapped in a blockquote).
    if (fence) {
      const closing = text.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (closing && closing[1][0] === fence.char && closing[1].length >= fence.length) fence = null;
      continue;
    }
    const fenceOpen = text.match(FENCE_RE);
    if (fenceOpen) {
      const body = text.slice(fenceOpen[0].length);
      if (fenceOpen[1][0] !== "`" || !body.includes("`")) {
        flushParagraph();
        fence = { char: fenceOpen[1][0], length: fenceOpen[1].length };
        continue;
      }
    }

    // Block math $$ ... $$.
    const trimmed = text.trim();
    if (inMath) {
      if (trimmed.includes("$$")) inMath = false;
      continue;
    }
    if (trimmed.startsWith("$$")) {
      flushParagraph();
      if (!(trimmed.length > 4 && trimmed.endsWith("$$"))) inMath = true;
      continue;
    }

    // Blank lines and pure-structure lines split paragraphs.
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    if (HR_RE.test(text) || TABLE_SEPARATOR_RE.test(text) || LINK_DEF_RE.test(text) || FOOTNOTE_DEF_RE.test(text)) {
      flushParagraph();
      continue;
    }

    // Callout headers: > [!note] Optional title
    if (quoted.quoted) {
      const callout = trimmed.match(CALLOUT_RE);
      if (callout) {
        const title = callout[1].trim();
        if (title) addStandalone(title, line);
        else flushParagraph();
        continue;
      }
    }

    const heading = text.match(HEADING_RE);
    if (heading) {
      addStandalone(heading[1], line);
      continue;
    }

    const listItem = text.match(LIST_RE);
    if (listItem) {
      addStandalone(listItem[1], line);
      continue;
    }

    // Markdown table rows: read the cells as one sentence-like block.
    if (/^\s*\|.*\|\s*$/.test(text)) {
      const cells = text
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean);
      addStandalone(cells.join("，"), line);
      continue;
    }

    addParagraphLine(text, line);
  }

  flushParagraph();
  return blocks;
}

/** Blocks from the cursor's paragraph to the end; an empty array means nothing follows the cursor. */
export function sliceBlocksFromCursor(blocks: SpeechBlock[], cursorOffset: number): SpeechBlock[] {
  const index = blocks.findIndex((block) => block.end >= cursorOffset);
  return index === -1 ? [] : blocks.slice(index);
}

/** The engine treats newlines as paragraph breaks and inserts a longer pause there. */
export function blocksToSpeech(blocks: SpeechBlock[]): string {
  return blocks.map((block) => block.text).join("\n");
}

export function hasChinese(text: string): boolean {
  return /\p{Script=Han}/u.test(text);
}
