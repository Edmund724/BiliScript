import { afterEach, assert, beforeEach, expect, it } from "vitest";
import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import { state } from "@biliscript/reader/state/page-state";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { renderReadingOverview } from "../../apps/extension/src/reader/overview/ui.js";
import { mountReaderSkeleton, showReaderTab } from "../helpers/reader-skeleton.js";

const clip = { generatedFor: "current", aiChapters: true };
const chapter = { from: 12, to: 90, title: "拍摄", summary: "先固定**相机**。" };
const analysis: OverviewAnalysis = {
  hasConclusion: true,
  summary: "缩短曝光。",
  chapters: [
    {
      from: 12,
      to: 90,
      title: "拍摄",
      summary: "先固定**相机**，再用`曝光`。\n\n> [0:23] 地球还在转。"
    }
  ]
};

beforeEach(() => {
  mountReaderSkeleton(ids);
  showReaderTab(ids, "overview");
});

afterEach(() => {
  Object.assign(state.clip, { videoDuration: 0, subtitleBody: [] });
  document.body.replaceChildren();
});

it("刷新失败或取消后，完整概览仍可阅读和导出", () => {
  renderReadingOverview({ ...clip, phase: "ready", analysis });
  renderReadingOverview({ ...clip, phase: "error", analysis, errorText: "网络中断" });
  expect(document.body.textContent).toContain("网络中断");
  expect(document.body.textContent).toContain("缩短曝光。");
  expect(document.getElementById(ids.readingOverviewExportBtn)?.hidden).toBe(false);
  renderReadingOverview({ ...clip, phase: "cancelled", analysis, errorText: "" });
  expect(document.body.textContent).toContain("已取消");
  expect(document.body.textContent).toContain("地球还在转。");
  expect(document.getElementById(ids.readingOverviewExportBtn)?.hidden).toBe(false);
});

it("热点按起点归入唯一章节，提供时间跳转和纯文本弹幕预览", () => {
  const chapters = [chapter, { ...chapter, from: 90, to: 150, title: "后期" }];
  const ready = { ...clip, phase: "ready" as const, analysis: { ...analysis, chapters } };
  renderReadingOverview({
    ...ready,
    chapterDanmaku: {
      sampledSegments: 2, totalSegments: 3, totalRawCount: 100, upItems: [], featuredItems: [],
      hotspots: [{
        startSec: 90, endSec: 100, count: 27, repetitive: false,
        examples: [{ timeSec: 91, content: "<b>原来如此</b>" }]
      }]
    }
  });
  expect(document.querySelectorAll(".biliscript-reading-ov-hotspots")).toHaveLength(1);
  const row = document.querySelector('.biliscript-reading-ov-chapter[data-seconds="90"] .biliscript-reading-ov-hotspots')!;
  expect(row.querySelector('button[data-seconds="90"]')?.textContent).toContain("1:30");
  expect(row.textContent).toContain("27 条");
  expect(row.textContent).toContain("已采样 2/3 段");
  expect(row.querySelector('[role="tooltip"]')?.textContent).toContain("<b>原来如此</b>");
  expect(row.querySelector("b")).toBeNull();
  renderReadingOverview(ready);
  expect(document.querySelector(".biliscript-reading-ov-hotspots")).toBeNull();
});

it("逐章填充和定稿时，保留已读正文选区、章头焦点和独立的原话时间", () => {
  const second = { from: 90, to: 120, title: "复查", summary: "放大画面。" };
  const streaming = {
    ...clip, phase: "generating" as const, analysis: null, progressText: "", stripText: "",
    directory: [{ ...chapter, summary: "" }, { ...second, summary: "" }]
  };
  renderReadingOverview({ ...streaming, preview: { ...analysis } });
  const seek = document.querySelector<HTMLButtonElement>(".biliscript-reading-ov-chapter-seek");
  seek?.focus();
  const range = document.createRange();
  const selection = document.querySelector(".biliscript-reading-ov-emphasis");
  assert.isNotNull(selection);
  range.selectNodeContents(selection);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  expect(window.getSelection()?.toString()).toBe("相机");
  const chapters = [analysis.chapters[0]!, second];
  renderReadingOverview({ ...streaming, preview: { ...analysis, chapters } });
  expect(document.body.textContent).toContain("放大画面。");
  expect(window.getSelection()?.toString()).toBe("相机");
  renderReadingOverview({ ...clip, phase: "ready", analysis: { ...analysis, chapters } });
  expect(window.getSelection()?.toString()).toBe("相机");
  expect(document.activeElement).toBe(seek);
  expect(document.querySelector(".biliscript-reading-ov-chapter .biliscript-reading-ov-quote")?.getAttribute("data-seconds")).toBe("23");
  expect(document.querySelectorAll(".biliscript-reading-ov-quote")).toHaveLength(1);
  expect(document.querySelector("[data-overview-section='quotes']")).toBeNull();
});

it("章节正文支持受限 Markdown：加粗、斜体、行内代码与多级列表", () => {
  const chapters = [
    {
      ...chapter,
      summary: "**粗体**、*斜体*、`inline code`\n\n- 第一层\n  - 第二层\n    - 第三层\n- 回到第一层"
    }
  ];
  renderReadingOverview({ ...clip, phase: "ready", analysis: { summary: "普通概述", chapters } });
  expect(document.querySelector(".biliscript-reading-ov-emphasis")?.textContent).toBe("粗体");
  expect(document.querySelector(".biliscript-reading-ov-chapter-desc em")?.textContent).toBe("斜体");
  expect(document.querySelector(".biliscript-reading-ov-chapter-desc code")?.textContent).toBe("inline code");
  const text = document.querySelector(".biliscript-reading-ov-chapter-desc")?.textContent || "";
  expect(text).not.toContain("**");
  expect(text).not.toContain("*斜体*");
  expect(text).not.toContain("`inline code`");
  expect(document.querySelectorAll(".biliscript-reading-ov-chapter-desc ul li")).toHaveLength(4);
  expect(document.querySelectorAll(".biliscript-reading-ov-chapter-desc ul ul li")).toHaveLength(2);
  expect(document.querySelectorAll(".biliscript-reading-ov-chapter-desc ul ul ul li")).toHaveLength(1);
});

it("引用块仅在时间戳合法且在视频范围内时渲染为金句卡片，否则降级为普通引用", () => {
  Object.assign(state.clip, {
    videoDuration: 60,
    subtitleBody: [{ from: 0, to: 60, content: "字幕" }]
  });
  const chapters = [
    {
      ...chapter,
      summary: [
        "> [0:23] 合法原话",
        "> [2:00] 越界原话",
        "> [9:99] 非法时间",
        "> 没有时间戳的引用"
      ].join("\n\n")
    }
  ];
  renderReadingOverview({ ...clip, phase: "ready", analysis: { summary: "普通概述", chapters } });
  const cards = Array.from(document.querySelectorAll<HTMLElement>(".biliscript-reading-ov-quote"));
  expect(cards.map((card) => card.dataset.seconds)).toEqual(["23"]);
  expect(cards[0]?.textContent).toContain("合法原话");
  expect(cards[0]?.querySelector(".biliscript-reading-ov-quote-seek")).not.toBeNull();
  expect(cards[0]?.querySelector("[data-overview-action='share-quote'], [data-overview-action='copy-quote'], .biliscript-reading-ov-quote-actions")).toBeNull();
  const quotes = Array.from(document.querySelectorAll<HTMLElement>("blockquote.biliscript-reading-ov-blockquote"));
  expect(quotes.map((quote) => quote.textContent)).toEqual(["[2:00] 越界原话", "[9:99] 非法时间", "没有时间戳的引用"]);
  expect(document.querySelector("blockquote.biliscript-reading-ov-blockquote .biliscript-reading-ov-quote-seek")).toBeNull();
});

it("只开启安全 Markdown 子集：标题、表格、图片、链接和原始 HTML 只作为纯文本转义显示", () => {
  const summary = "# 标题\n\n| 列 | 值 |\n| --- | --- |\n| a | b |\n\n![图](https://example.com/a.png) [链接](https://example.com) <img src=x>";
  renderReadingOverview({ ...clip, phase: "ready", analysis: { summary: "普通概述", chapters: [{ ...chapter, summary }] } });
  const desc = document.querySelector(".biliscript-reading-ov-chapter-desc")!;
  expect(desc.querySelector(":is(h1, h2, h3, table, img, a)")).toBeNull();
  expect(desc.textContent).toContain("# 标题");
  expect(desc.textContent).toContain("![图](https://example.com/a.png)");
  expect(desc.textContent).toContain("[链接](https://example.com)");
  expect(desc.textContent).toContain("<img src=x>");
});

it("只把有效递增日期绘为时间线，转义正文和事件标题", () => {
  const summary = "**光圈**和**快门**\n\n**感光度** <img>\n\n- 2024 初试：欠曝\n- 2024-02-29 <svg>：调整\n- 2025 成片：完成";
  const invalid = "- 2024 初试：欠曝\n- 2024-02-30 复试：调整\n- 2025 成片：完成";
  const reversed = "- 2022 初试：欠曝\n- 2024 复试：调整\n- 2023 成片：完成";
  const chapters = [
    { ...chapter, summary },
    { ...chapter, from: 90, to: 150, summary: invalid },
    { ...chapter, from: 150, to: 200, summary: reversed }
  ];
  renderReadingOverview({ ...clip, phase: "ready", analysis: { summary: "普通概述", chapters } });
  expect(document.querySelector(".biliscript-reading-ov-conclusion")).toBeNull();
  expect(document.querySelectorAll(".biliscript-reading-ov-emphasis")).toHaveLength(3);
  expect(document.querySelectorAll(".biliscript-reading-ov-timeline time")).toHaveLength(3);
  expect(document.querySelectorAll(".biliscript-reading-ov-chapter-desc ul li")).toHaveLength(6);
  expect(document.querySelector(".biliscript-reading-ov-chapter-desc :is(img, svg)")).toBeNull();
  expect(document.body.textContent).toContain("<svg>");
});
