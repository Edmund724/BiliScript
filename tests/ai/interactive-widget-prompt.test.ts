import { describe, expect, it } from "vitest";
import { buildMessages, INTERACTIVE_WIDGET_GUIDANCE_PROMPT } from "@biliscript/core/ai/context";

describe("INTERACTIVE_WIDGET_GUIDANCE_PROMPT 前端准则", () => {
  it("约束动效驱动方式与默认用户驱动交互", () => {
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("CSS transition/animation");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("SVG");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("<canvas>");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("requestAnimationFrame");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("用户驱动");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("自动无限循环播放");
  });

  it("约束控件位置、布局占位稳定性与拖拽指针捕获", () => {
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("可视化区域下方");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("aspect-ratio");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("CLS");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("pointerdown");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("setPointerCapture");
  });

  it("启用 HTML 微件时随系统消息注入，禁用时不注入", () => {
    const enabled = buildMessages({
      context: { site: "youtube", title: "Demo", supportsHtmlWidgets: true },
      userPrompt: "演示波叠加"
    });
    const disabled = buildMessages({
      context: { site: "youtube", title: "Demo", supportsHtmlWidgets: false },
      userPrompt: "演示波叠加"
    });
    expect(String(enabled[0]?.content ?? "")).toContain(INTERACTIVE_WIDGET_GUIDANCE_PROMPT);
    expect(String(disabled[0]?.content ?? "")).not.toContain(INTERACTIVE_WIDGET_GUIDANCE_PROMPT);
  });
});
