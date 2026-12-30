import { describe, expect, it } from "vitest";
import {
  blocksToSpeech,
  cleanInline,
  extractSpeechBlocks,
  hasChinese,
  sliceBlocksFromCursor,
} from "../src/markdown";

describe("cleanInline", () => {
  it("keeps readable text and strips inline markdown syntax", () => {
    expect(cleanInline("这是 **加粗**、*斜体*、==高亮== 和 ~~删除~~ 文本。")).toBe(
      "这是 加粗、斜体、高亮 和 删除 文本。",
    );
    expect(cleanInline("行内 `const x = 1` 代码不应朗读。")).toBe("行内 代码不应朗读。");
  });

  it("resolves wikilinks, links, images and embeds", () => {
    expect(cleanInline("请看 [[心理学|认知失调]] 和 [[笔记]]。")).toBe("请看 认知失调 和 笔记。");
    expect(cleanInline("[[文件夹/某篇笔记.md]]")).toBe("某篇笔记");
    expect(cleanInline("[[某篇笔记#标题]]")).toBe("某篇笔记 标题");
    expect(cleanInline("[[#本页标题]]")).toBe("本页标题");
    expect(cleanInline("![图片说明](https://example.com/a.png) 正文")).toBe("正文");
    expect(cleanInline("![[嵌入笔记]] 后文")).toBe("后文");
    expect(cleanInline("[链接文字](https://example.com/a_(b)) 继续")).toBe("链接文字 继续");
  });

  it("removes URLs, html, tags, footnote refs and block ids", () => {
    expect(cleanInline("访问 https://example.com/path 或 www.example.com 了解。")).toBe("访问 或 了解。");
    expect(cleanInline("前文 <span class=\"x\">内容</span> 后文")).toBe("前文 内容 后文");
    expect(cleanInline("带标签 #灵感 #project/foo 的句子")).toBe("带标签 的句子");
    expect(cleanInline("引用[^1]和结尾 ^abc-123")).toBe("引用和结尾");
    expect(cleanInline("foo_bar_baz 不是斜体")).toBe("foo_bar_baz 不是斜体");
    expect(cleanInline("\\*不是斜体\\*")).toBe("*不是斜体*");
    expect(cleanInline("A &amp; B &mdash; C")).toBe("A & B — C");
  });

  it("strips inline math and stray callout markers", () => {
    expect(cleanInline("公式 $E = mc^2$ 不读")).toBe("公式 不读");
    expect(cleanInline("[!note] 提示")).toBe("提示");
  });
});

describe("extractSpeechBlocks", () => {
  it("returns one clean block per paragraph and skips YAML frontmatter", () => {
    const md = [
      "---",
      "title: 我的笔记",
      "tags: [a, b]",
      "---",
      "第一段第一行",
      "第一段第二行。",
      "",
      "第二段 **内容**。",
    ].join("\n");
    const blocks = extractSpeechBlocks(md);
    expect(blocks.map((block) => block.text)).toEqual(["第一段第一行第一段第二行。", "第二段 内容。"]);
    // Frontmatter fields never leak into speech.
    expect(blocksToSpeech(blocks)).not.toContain("title");
  });

  it("skips fenced code, block math, HTML/script and Obsidian comments", () => {
    const md = [
      "开头。",
      "```ts",
      "const spoken = false;",
      "```",
      "中间。",
      "<!-- 隐藏的 HTML 注释 -->",
      "%% 隐藏的 Obsidian 注释",
      "跨行也隐藏 %%",
      "$$",
      "x^2 + y^2",
      "$$",
      "<style>.x { color: red; }</style>",
      "结尾。",
    ].join("\n");
    expect(extractSpeechBlocks(md).map((block) => block.text)).toEqual(["开头。", "中间。", "结尾。"]);
  });

  it("handles headings, list items, tasks, blockquotes, callouts and tables", () => {
    const md = [
      "# 标题一",
      "",
      "- 列表项一",
      "- [x] 已完成任务",
      "1. 编号项",
      "",
      "> 引用内容，",
      "> 继续引用。",
      "",
      "> [!info] 提示标题",
      "> 提示正文。",
      "",
      "| 名称 | 数值 |",
      "| --- | ---: |",
      "| 甲 | 10 |",
      "",
      "---",
      "[ref]: https://example.com",
      "脚注后的正文。",
    ].join("\n");
    expect(extractSpeechBlocks(md).map((block) => block.text)).toEqual([
      "标题一",
      "列表项一",
      "已完成任务",
      "编号项",
      "引用内容，继续引用。",
      "提示标题",
      "提示正文。",
      "名称，数值",
      "甲，10",
      "脚注后的正文。",
    ]);
  });

  it("strips inline triple-backtick code instead of treating the line as a fence", () => {
    const md = "前面 ```行内``` 后面";
    expect(extractSpeechBlocks(md).map((block) => block.text)).toEqual(["前面 后面"]);
  });

  it("joins English soft-wrapped lines with a space but not Chinese lines", () => {
    const md = ["Hello", "world.", "", "中文", "换行不加空格。"].join("\n");
    expect(extractSpeechBlocks(md).map((block) => block.text)).toEqual(["Hello world.", "中文换行不加空格。"]);
  });

  it("keeps source offsets for cursor mapping", () => {
    const md = "前言段落。\n\n第二段内容。\n\n第三段内容。";
    const blocks = extractSpeechBlocks(md);
    expect(blocks).toHaveLength(3);
    const secondStart = md.indexOf("第二段");
    expect(blocks[1].start).toBe(secondStart);
    expect(blocks[1].end).toBe(secondStart + "第二段内容。".length);
  });
});

describe("sliceBlocksFromCursor", () => {
  const md = "前言段落。\n\n第二段内容。\n\n第三段内容。";
  const blocks = extractSpeechBlocks(md);

  it("starts at the block containing the cursor", () => {
    const cursor = md.indexOf("第二段") + 2;
    expect(sliceBlocksFromCursor(blocks, cursor).map((b) => b.text)).toEqual(["第二段内容。", "第三段内容。"]);
  });

  it("includes the block when the cursor sits at its end", () => {
    const cursorAtEnd = md.indexOf("第二段内容。") + "第二段内容。".length;
    expect(sliceBlocksFromCursor(blocks, cursorAtEnd).map((b) => b.text)).toEqual(["第二段内容。", "第三段内容。"]);
  });

  it("starts at the first block when the cursor is before readable content (e.g. frontmatter)", () => {
    const withFm = `---\ntitle: x\n---\n\n${md}`;
    const b = extractSpeechBlocks(withFm);
    expect(sliceBlocksFromCursor(b, 2).map((x) => x.text)).toEqual(["前言段落。", "第二段内容。", "第三段内容。"]);
  });

  it("includes the last block when the cursor is at the very end of the text", () => {
    expect(sliceBlocksFromCursor(blocks, md.length).map((b) => b.text)).toEqual(["第三段内容。"]);
  });

  it("returns an empty list when the cursor is past the last block (e.g. trailing blank lines)", () => {
    expect(sliceBlocksFromCursor(blocks, md.length + 2)).toEqual([]);
  });
});

describe("hasChinese", () => {
  it("detects Han characters", () => {
    expect(hasChinese("中文")).toBe(true);
    expect(hasChinese("123 abc !")).toBe(false);
    expect(hasChinese("mili-tts 中文")).toBe(true);
  });
});
