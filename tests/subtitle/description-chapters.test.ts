import { describe, expect, it } from "vitest";
import { parseDescriptionChapters, resolveClipChapters } from "../../apps/extension/src/subtitle/chapters.js";
import { buildNoteTemplateVariables, renderNoteTemplate } from "../../apps/extension/src/notes/template.js";
import { DEFAULT_NOTE_TEMPLATE } from "../../apps/extension/src/notes/template-defaults.js";

describe("parseDescriptionChapters 与 resolveClipChapters", () => {
  it("原生分段非空时始终优先采用原生分段并标记 source 为 native", () => {
    const resolved = resolveClipChapters({
      nativeChapters: [
        { title: "官方开场", from: 0, to: 90, source: "player-view-points" },
        { title: "官方正文", from: 90, to: 300, source: "player-view-points" }
      ],
      description: "00:00 简介开场\n02:00 简介中段\n05:00 简介结尾",
      duration: 600,
      site: "bilibili"
    });

    expect(resolved).toEqual([
      { title: "官方开场", from: 0, to: 90, source: "native" },
      { title: "官方正文", from: 90, to: 300, source: "native" }
    ]);
  });

  it("YouTube 原生分段同样优先覆盖简介并统一标记 source 为 native", () => {
    const resolved = resolveClipChapters({
      nativeChapters: [
        { title: "Intro", from: 0, to: 65, source: "youtube-chapters" },
        { title: "Core", from: 65, to: 212, source: "youtube-chapters" }
      ],
      description: "0:00 Fake A\n1:00 Fake B\n2:00 Fake C",
      duration: 212,
      site: "youtube"
    });

    expect(resolved).toEqual([
      { title: "Intro", from: 0, to: 65, source: "native" },
      { title: "Core", from: 65, to: 212, source: "native" }
    ]);
  });

  it("解析 3 行以上递增简介目录（含小时制、列表前缀、括号与时间区间）并补齐 [from, to]", () => {
    const description = [
      "本期视频带你从零理解架构设计，欢迎一键三连！",
      "- 00:00 导言与背景",
      "• 【04:15】核心架构拆解",
      "3. 00:12:30-00:25:00 - 实战演示",
      "* 1:05:20 总结与答疑"
    ].join("\n");

    const chapters = parseDescriptionChapters(description, {
      duration: 4200,
      pageCount: 1,
      pageIndex: 1,
      site: "bilibili"
    });

    expect(chapters).toEqual([
      { title: "导言与背景", from: 0, to: 255, source: "description" },
      { title: "核心架构拆解", from: 255, to: 750, source: "description" },
      { title: "实战演示", from: 750, to: 3920, source: "description" },
      { title: "总结与答疑", from: 3920, to: 4200, source: "description" }
    ]);
  });

  it("支持行尾时间戳对称排版并在未知时长时以末章 from 兜底 to", () => {
    const description = [
      "1. 前言概览 00:00",
      "2. 深入原理 - 05:12",
      "3. 踩坑总结（18:40）"
    ].join("\n");

    const chapters = parseDescriptionChapters(description);

    expect(chapters).toEqual([
      { title: "前言概览", from: 0, to: 312, source: "description" },
      { title: "深入原理", from: 312, to: 1120, source: "description" },
      { title: "踩坑总结", from: 1120, to: 1120, source: "description" }
    ]);
  });

  it("拒绝不足 3 行零散时间戳（如空降提示）", () => {
    const description = [
      "精彩片段空降 02:30 看高能",
      "08:15 彩蛋环节"
    ].join("\n");

    expect(parseDescriptionChapters(description, { duration: 900 })).toEqual([]);
  });

  it("拒绝非严格单调递增（倒序或重复）的时间戳目录", () => {
    const disordered = [
      "00:00 导言",
      "10:00 后半段",
      "05:00 中间段"
    ].join("\n");
    const duplicated = [
      "00:00 导言",
      "05:00 核心",
      "05:00 重复时间点"
    ].join("\n");

    expect(parseDescriptionChapters(disordered, { duration: 900 })).toEqual([]);
    expect(parseDescriptionChapters(duplicated, { duration: 900 })).toEqual([]);
  });

  it("拒绝超出视频已知总时长的越界时间轴", () => {
    const description = [
      "00:00 导言",
      "05:00 核心",
      "12:00 超时章节"
    ].join("\n");

    expect(parseDescriptionChapters(description, { duration: 600 })).toEqual([]);
  });

  it("B 站多 P 稿件非首 P 拒绝回填主简介时间轴，防止跨分 P 串章", () => {
    const description = [
      "00:00 导言",
      "04:00 正文",
      "09:00 总结"
    ].join("\n");

    expect(
      parseDescriptionChapters(description, {
        duration: 900,
        pageCount: 3,
        pageIndex: 2,
        site: "bilibili"
      })
    ).toEqual([]);
  });

  it("简介明确按 P1/P2/P3 列举分集时拒绝回填为单集时间轴", () => {
    const description = [
      "00:00 P1 第一讲：环境搭建",
      "05:00 P2 第二讲：核心原理",
      "12:00 P3 第三讲：实战案例"
    ].join("\n");

    expect(
      parseDescriptionChapters(description, {
        duration: 1200,
        pageCount: 3,
        pageIndex: 1,
        site: "bilibili"
      })
    ).toEqual([]);
  });

  it("简介回填章节无需 AI 概览即可直接渲染进笔记模板 {{chapters}} 变量", () => {
    const chapters = resolveClipChapters({
      nativeChapters: [],
      description: "00:00 前言\n05:12 实战演示\n18:40 踩坑总结",
      duration: 1500,
      site: "bilibili"
    });

    const variables = buildNoteTemplateVariables({
      meta: {
        site: "bilibili",
        bvid: "BV1desc12345",
        title: "架构实战课",
        author: "技术UP",
        uploadDate: "2026-12-01",
        videoDuration: 1500,
        chapters
      },
      body: []
    });

    const rendered = renderNoteTemplate(DEFAULT_NOTE_TEMPLATE, variables);
    expect(variables.chapters).toContain("0:00");
    expect(variables.chapters).toContain("前言");
    expect(variables.chapters).toContain("5:12");
    expect(variables.chapters).toContain("实战演示");
    expect(variables.chapters).toContain("18:40");
    expect(variables.chapters).toContain("踩坑总结");
    expect(rendered).toContain("实战演示");
  });

  it("超长简介章节标题钳制在 120 字符以内", () => {
    const longTitle = "超长章节标题".repeat(30);
    const description = [
      `00:00 ${longTitle}`,
      "03:00 第二章",
      "06:00 第三章"
    ].join("\n");

    const chapters = parseDescriptionChapters(description, { duration: 600 });
    expect(chapters).toHaveLength(3);
    expect(chapters[0]?.title.length).toBeLessThanOrEqual(120);
    expect(chapters[0]?.title.length).toBeGreaterThan(0);
  });
});
