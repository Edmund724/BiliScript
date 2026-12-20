import { afterEach, assert, beforeEach, expect, it } from "vitest";
import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { renderReadingOverview } from "../../apps/extension/src/reader/overview/ui.js";
import { mountReaderSkeleton } from "../helpers/reader-skeleton.js";

const clip = { generatedFor: "current", aiChapters: true };
const chapter = { from: 12, to: 90, title: "拍摄", summary: "先固定**相机**。" };
const analysis: OverviewAnalysis = {
  hasConclusion: true,
  summary: "缩短曝光。",
  chapters: [chapter],
  quotes: [{ from: 23, content: "地球还在转。", verbatim: true }, { from: 80, content: "检查边缘。" }]
};

beforeEach(() => {
  mountReaderSkeleton(ids);
});

afterEach(() => {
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

it("逐章填充和定稿时，保留已读正文选区、章头焦点和独立的原话时间", () => {
  const second = { from: 90, to: 120, title: "复查", summary: "放大画面。" };
  const streaming = {
    ...clip, phase: "generating" as const, analysis: null, progressText: "", stripText: "",
    directory: [{ ...chapter, summary: "" }, { ...second, summary: "" }]
  };
  renderReadingOverview({ ...streaming, preview: { ...analysis, quotes: [] } });
  const seek = document.querySelector<HTMLButtonElement>(".biliscript-reading-ov-chapter-seek");
  seek?.focus();
  const range = document.createRange();
  const selection = document.querySelector(".biliscript-reading-ov-emphasis");
  assert.isNotNull(selection);
  range.selectNodeContents(selection);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  expect(window.getSelection()?.toString()).toBe("相机");
  const chapters = [chapter, second];
  renderReadingOverview({ ...streaming, preview: { ...analysis, chapters, quotes: [] } });
  expect(document.body.textContent).toContain("放大画面。");
  expect(window.getSelection()?.toString()).toBe("相机");
  renderReadingOverview({ ...clip, phase: "ready", analysis: { ...analysis, chapters } });
  expect(window.getSelection()?.toString()).toBe("相机");
  expect(document.activeElement).toBe(seek);
  expect(document.querySelector(".biliscript-reading-ov-chapter .biliscript-reading-ov-quote")?.getAttribute("data-seconds")).toBe("23");
  expect(document.querySelectorAll(".biliscript-reading-ov-quote")).toHaveLength(2);
  expect(document.querySelector("[data-overview-section='quotes']")?.textContent).not.toContain("地球还在转。");
});

it("只把有效递增日期绘为时间线，限制重点数量并转义正文和事件标题", () => {
  const summary = "**光圈**和**快门**\n\n**感光度** <img>\n\n- 2024 初试：欠曝\n- 2024-02-29 <svg>：调整\n- 2025 成片：完成";
  const invalid = "- 2024 初试：欠曝\n- 2024-02-30 复试：调整\n- 2025 成片：完成";
  const reversed = "- 2022 初试：欠曝\n- 2024 复试：调整\n- 2023 成片：完成";
  const chapters = [
    { ...chapter, summary },
    { ...chapter, from: 90, to: 150, summary: invalid },
    { ...chapter, from: 150, to: 200, summary: reversed }
  ];
  renderReadingOverview({ ...clip, phase: "ready", analysis: { summary: "普通概述", chapters, quotes: [] } });
  expect(document.querySelector(".biliscript-reading-ov-conclusion")).toBeNull();
  expect(document.querySelectorAll(".biliscript-reading-ov-emphasis")).toHaveLength(2);
  expect(document.querySelectorAll(".biliscript-reading-ov-timeline time")).toHaveLength(3);
  expect(document.querySelectorAll(".biliscript-reading-ov-chapter-desc ul li")).toHaveLength(6);
  expect(document.querySelector(".biliscript-reading-ov-chapter-desc :is(img, svg)")).toBeNull();
  expect(document.body.textContent).toContain("<svg>");
});
