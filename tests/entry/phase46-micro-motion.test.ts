import { describe, expect, it } from "vitest";
import { readStyleFile } from "./css-token-test-utils.js";

describe("Phase 4.6 全站开关、折叠箭头、按压回弹与倍速浮层动效契约", () => {
  it("双语紧凑开关与全尺寸开关均接入 spring-crisp 令牌与降级/面板拖拽守卫", () => {
    const toggleCss = readStyleFile("apps/extension/src/entry/styles/toggle-switch.css");
    expect(toggleCss).toContain("--biliscript-motion-spring-crisp");
    expect(toggleCss).toContain("--biliscript-motion-duration-spring-crisp");
    expect(toggleCss).toContain("data-biliscript-panel-resizing");
    expect(toggleCss).toContain("data-biliscript-script-resizing");
    expect(toggleCss).toContain('data-pressed="1"');

    const bilingualCss = readStyleFile("apps/extension/src/entry/styles/bilingual-subtitles.css");
    expect(bilingualCss).toContain(".biliscript-bilingual-switch:active:not(:disabled)::after");
    expect(bilingualCss).toContain("width: 18.4px");
    expect(bilingualCss).toContain("transform: translateX(11.6px)");
    expect(bilingualCss).toContain("--biliscript-motion-spring-crisp");
    expect(bilingualCss).toContain("--biliscript-motion-duration-spring-crisp");
    expect(bilingualCss).toContain('html[data-biliscript-panel-resizing="1"] #biliscript-reading-view .biliscript-bilingual-switch');
  });

  it("全站折叠箭头统一收口到 --biliscript-motion-spring-crisp，消除遗留零散按压弹性曲线", () => {
    const customSelectCss = readStyleFile("apps/extension/src/entry/styles/custom-select.css");
    expect(customSelectCss).toMatch(/\.custom-select-arrow\s*\{[^}]*--biliscript-motion-spring-crisp/);
    expect(customSelectCss).toContain("data-biliscript-panel-resizing");

    const readerCss = readStyleFile("apps/extension/src/entry/styles/reader.css");
    expect(readerCss).not.toContain("cubic-bezier(0.34, 1.56, 0.64, 1)");
    expect(readerCss).toContain("--biliscript-motion-spring-bouncy");

    const chatCss = readStyleFile("apps/extension/src/entry/styles/reader-chat.css");
    expect(chatCss).not.toContain("cubic-bezier(0.34, 1.56, 0.64, 1)");
    expect(chatCss).toMatch(/\.chat-thinking-chevron\s*\{[^}]*--biliscript-motion-spring-crisp/);
    expect(chatCss).toMatch(/\.chat-tools-note-toggle svg(?:\s*,\s*[^{}]+)?\s*\{[^}]*--biliscript-motion-spring-crisp/);
    expect(chatCss).toMatch(/\.chat-mcp-expand-toggle svg(?:\s*,\s*[^{}]+)?\s*\{[^}]*--biliscript-motion-spring-crisp/);
    expect(chatCss).toMatch(/\.chat-model-chip svg\s*\{[^}]*--biliscript-motion-spring-crisp/);
  });

  it("B 站倍速浮层样式严禁 blur，具备底部锚定、异步退场与四类无障碍/拖拽降级规则", () => {
    const rateCss = readStyleFile("apps/extension/src/entry/styles/playback-rate.css");
    expect(rateCss).not.toMatch(/\bblur\s*\(/i);
    expect(rateCss).toContain("transform-origin:");
    expect(rateCss).toContain('[data-open="false"][data-biliscript-closing="1"]');
    expect(rateCss).toContain("--biliscript-primitive-ease-spring-crisp");
    expect(rateCss).toContain("@media (prefers-reduced-motion: reduce)");
    expect(rateCss).toContain("@media (prefers-reduced-transparency: reduce)");
    expect(rateCss).toContain("@media (forced-colors: active)");
    expect(rateCss).toContain('html[data-biliscript-panel-resizing="1"]');
  });
});
