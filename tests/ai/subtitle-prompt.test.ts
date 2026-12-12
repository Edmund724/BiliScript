import { describe, expect, it } from "vitest";
import { buildSubtitlePrompt, formatSegmentItem } from "../../apps/extension/src/ai/subtitle-prompt.js";

const BODY = [
  { from: 0, to: 5, content: "第一句" },
  { from: 5, to: 10, content: "第二句" },
  { from: 100, to: 105, content: "落进第二章节的内容" }
];

const CHAPTERS = [
  { title: "开场", from: 0, to: 60 },
  { title: "正文", from: 60, to: 600 }
];

describe("buildSubtitlePrompt", () => {
  it("无章节：逐行渲染有效时间轴字幕体并保留时间戳", () => {
    expect(buildSubtitlePrompt({ body: BODY })).toBe(
      "## 字幕\n\n`0:00` 第一句\n`0:05` 第二句\n`1:40` 落进第二章节的内容"
    );
  });

  it("timestampsReliable=false 或底层时间轴退化：仅渲染正文，不伪造时间戳", () => {
    expect(buildSubtitlePrompt({ body: BODY, timestampsReliable: false })).toBe(
      "## 字幕\n\n第一句\n第二句\n落进第二章节的内容"
    );
    expect(
      buildSubtitlePrompt({
        body: [
          { from: 0, to: 0, content: "第一句" },
          { from: 0, to: 0, content: "第二句" }
        ]
      })
    ).toBe("## 字幕\n\n第一句\n第二句");
  });

  it("有章节：含「## 章节」分节与章节分桶（### 章节标题 + 时间戳）", () => {
    const out = buildSubtitlePrompt({ body: BODY, chapters: CHAPTERS, videoDuration: 600 });
    expect(out).toContain("## 章节");
    expect(out).toContain("`0:00` 开场");
    expect(out).toContain("### 正文");
    expect(out).toContain("`0:00` 第一句");
    expect(out).toContain("`0:05` 第二句");
    expect(out).toContain("`1:40` 落进第二章节的内容");
  });

  it("videoDuration ≥ 3600 → withHours 判定生效，时间戳带小时位", () => {
    const body = [{ from: 3600, to: 3605, content: "一小时后的内容" }];
    const out = buildSubtitlePrompt({ body, videoDuration: 3700 });
    expect(out).toContain("`1:00:00` 一小时后的内容");
  });

  it("body 空/缺失 → 空串（由调用方决定「暂无字幕」占位，不虚构内容）", () => {
    expect(buildSubtitlePrompt({ body: [] })).toBe("");
    expect(buildSubtitlePrompt({})).toBe("");
    expect(buildSubtitlePrompt({ body: [{ from: 0, to: 5, content: "  " }] })).toBe(
      "## 字幕\n\n（暂无字幕）"
    );
  });

  it("formatSegmentItem 在 includeTimestamps=false 时仅输出纯文本正文，不拼接伪时间戳", () => {
    expect(formatSegmentItem({ from: 12, to: 20, content: "正文内容" })).toBe("[0:12-0:20] 正文内容");
    expect(formatSegmentItem({ from: 12, to: 20, content: "正文内容" }, { includeTimestamps: false })).toBe("正文内容");
  });
});
