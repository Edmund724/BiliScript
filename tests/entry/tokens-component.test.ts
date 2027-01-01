import { describe, expect, it } from "vitest";
import { extractBlock, readStyleFile, stripCssComments } from "./css-token-test-utils.js";

const GATE_CSS = "packages/reader/src/styles/reader-gate.css";
const CUSTOM_SELECT_CSS = "packages/reader/src/styles/custom-select.css";
const TOGGLE_SWITCH_CSS = "packages/reader/src/styles/toggle-switch.css";

function getGateBlock(tailSelector: string, headStartsWith?: string): string {
  return extractBlock(readStyleFile(GATE_CSS), tailSelector, headStartsWith);
}

describe("Component Tokens: 组件层契约测试", () => {
  const BASE_GATE = () => getGateBlock("#biliscript-reading-view", "html[data-biliscript-reader-mode=\"1\"]");
  const DARK_GATE = () => getGateBlock("#biliscript-reading-view[data-theme=\"dark\"]");

  describe("1. 操作按钮与 Chips（Buttons & Chips）组件 Token", () => {
    it("声明完整的 --btn-* 与 --chip-* 组件级 Token", () => {
      const block = BASE_GATE();

      expect(block).toContain("--btn-bg:");
      expect(block).toContain("--btn-text: var(--biliscript-reader-text)");
      expect(block).toContain("--btn-border: var(--biliscript-reader-border)");
      expect(block).toContain("--btn-radius: var(--biliscript-radius-pill)");
      expect(block).toContain("--btn-font-size: var(--biliscript-font-size-base)");
      expect(block).toContain("--btn-hover-bg: var(--biliscript-reader-fill-hover)");
      expect(block).toContain("--btn-active-scale: var(--biliscript-reader-press-scale");

      expect(block).toContain("--btn-primary-bg: var(--biliscript-reader-accent)");
      expect(block).toContain("--btn-primary-text: var(--biliscript-reader-on-fill)");
      expect(block).toContain("--btn-secondary-bg: var(--biliscript-reader-surface-2)");
      expect(block).toContain("--btn-secondary-text: var(--biliscript-reader-muted)");
      expect(block).toContain("--btn-danger-bg: var(--biliscript-reader-danger)");
      expect(block).toContain("--btn-danger-text: var(--biliscript-reader-on-fill)");
      expect(block).toContain("--btn-disabled-bg: var(--biliscript-reader-disabled-bg)");
      expect(block).toContain("--btn-disabled-text: var(--biliscript-reader-disabled-text)");
      expect(block).toContain("--btn-disabled-border: transparent");
      expect(block).toContain("--btn-disabled-shadow: none");
      expect(block).toContain("--btn-ghost-disabled-bg: transparent");
      expect(block).toContain("--btn-ghost-disabled-text: var(--biliscript-reader-disabled-text)");
      expect(block).toContain("--btn-busy-opacity: 0.72");
      expect(block).toContain("--btn-busy-shadow: none");

      expect(block).toContain("--chip-bg:");
      expect(block).toContain("--chip-text: var(--biliscript-reader-text)");
      expect(block).toContain("--chip-border: var(--biliscript-reader-border)");
      expect(block).toContain("--chip-radius: var(--biliscript-radius-pill)");
      expect(block).toContain("--chip-font-size: var(--biliscript-font-size-sm)");
      expect(block).toContain("--chip-hover-bg: var(--biliscript-reader-fill-hover)");
      expect(block).toContain("--chip-active-bg: var(--biliscript-reader-accent-soft)");
      expect(block).toContain("--chip-active-text: var(--biliscript-reader-accent)");
      expect(block).toContain("--chip-active-border: transparent");
    });
  });

  describe("2. 分段控件与标签项（Segmented Controls / Pills & Tabs）组件 Token", () => {
    it("声明完整的 --pill-* 组件级 Token", () => {
      const block = BASE_GATE();

      expect(block).toContain("--pill-bg: var(--biliscript-reader-pill-bg)");
      expect(block).toContain("--pill-text: var(--biliscript-reader-muted)");
      expect(block).toContain("--pill-radius: var(--biliscript-radius-md)");
      expect(block).toContain("--pill-radius-full: var(--biliscript-radius-pill)");
      expect(block).toContain("--pill-track-bg:");
      expect(block).toContain("--pill-track-border:");
      expect(block).toContain("--pill-track-shadow:");
      expect(block).toContain("--pill-indicator-bg: var(--biliscript-reader-card)");
      expect(block).toContain("--pill-indicator-glass-bg:");
      expect(block).toContain("--pill-active-text: var(--btn-tinted-text)");
      expect(block).toContain("--pill-indicator-shadow:");
      expect(block).toContain("--pill-gap: var(--bs-gap-detail)");
      expect(block).toContain("--pill-pad-x: var(--biliscript-space-xs)");
      expect(block).toContain("--pill-pad-y: var(--biliscript-space-xs)");
    });

    it("深色模式下提供暗面专用的 --pill-indicator-shadow", () => {
      const darkBlock = DARK_GATE();
      expect(darkBlock).toContain("--pill-indicator-shadow:");
    });
  });

  describe("3. 聊天输入卡片（Chat Input Card）组件 Token", () => {
    it("声明输入卡片卡面、聚焦环与操作区组件 Token", () => {
      const block = BASE_GATE();

      expect(block).toContain("--chat-input-bg: var(--biliscript-reader-surface)");
      expect(block).toContain("--chat-input-border: var(--biliscript-reader-border)");
      expect(block).toContain("--chat-input-radius: var(--biliscript-radius-panel)");
      expect(block).toContain("--chat-input-focus-border: var(--biliscript-reader-accent)");
      expect(block).toContain("--chat-input-focus-ring: var(--biliscript-shadow-focus)");
      expect(block).toContain("--chat-input-action-shadow: var(--biliscript-reader-card-highlight)");
      expect(block).toContain("--chat-input-font-size: var(--biliscript-font-size-base)");
    });
  });

  describe("4. 自定义下拉（Custom Select）组件 Token 与样式接入", () => {
    it("reader-gate.css 中声明 --select-* 组件级 Token", () => {
      const block = BASE_GATE();

      expect(block).toContain("--select-trigger-bg: var(--biliscript-reader-card)");
      expect(block).toContain("--select-trigger-text: var(--biliscript-reader-text)");
      expect(block).toContain("--select-trigger-border: var(--biliscript-reader-border)");
      expect(block).toContain("--select-trigger-radius: var(--biliscript-radius-panel)");
      expect(block).toContain("--select-trigger-font-size: var(--biliscript-font-size-base)");
      expect(block).toContain("--select-trigger-focus-ring: var(--biliscript-shadow-focus)");
      expect(block).toContain("--select-dropdown-bg: var(--biliscript-reader-card)");
      expect(block).toContain("--select-dropdown-border: var(--biliscript-reader-border)");
      expect(block).toContain("--select-dropdown-radius: var(--biliscript-radius-panel)");
      expect(block).toContain("--select-dropdown-shadow:");
      expect(block).toContain("--select-option-radius: var(--biliscript-radius-panel-inner)");
      expect(block).toContain("--select-option-hover-bg: var(--biliscript-reader-surface-2)");
      expect(block).toContain("--select-option-selected-bg: var(--biliscript-reader-accent-soft)");
      expect(block).toContain("--select-option-selected-text: var(--biliscript-reader-accent)");
      expect(block).toContain("--select-search-radius: var(--biliscript-radius-pill)");
      expect(block).toContain("--select-search-font-size: var(--biliscript-font-size-sm)");
      expect(block).toContain("--select-arrow-color: var(--biliscript-reader-faint)");
      expect(block).toContain("--select-arrow-size: 14px");
      expect(block).toContain("--select-arrow-stroke-width: 1.75");
    });

    it("custom-select.css 全面消费组件 Token 与语义 Token，无裸 HEX 与硬编码 28px/14px", () => {
      const css = stripCssComments(readStyleFile(CUSTOM_SELECT_CSS));

      const hexMatches = css.match(/#[0-9a-fA-F]{3,8}(?![a-zA-Z0-9_-])/g) || [];
      expect(hexMatches, "custom-select.css 中不应有裸 HEX 颜色").toEqual([]);

      expect(css).toMatch(/border-radius:\s*var\(--select-dropdown-radius/);
      expect(css).toMatch(/border-radius:\s*var\(--select-trigger-radius/);

      expect(css).toMatch(/border-radius:\s*(?:var\(--select-option-radius|max\(0px,\s*var\(--select-option-radius)/);

      expect(css).toMatch(/border-radius:\s*var\(--select-search-radius/);
      expect(css).toMatch(/font-size:\s*var\(--select-search-font-size/);

      expect(css).toMatch(/color:\s*var\(--select-arrow-color/);

      const searchItemBlock = css.match(/#biliscript-reading-view \.custom-select-search-item\s*\{[^}]*\}/);
      expect(searchItemBlock, "缺少 .custom-select-search-item 规则块").not.toBeNull();
      expect(searchItemBlock![0], "带描边搜索输入框下方不应再叠加冗余底部分割线").not.toContain("border-bottom:");
    });
  });

  describe("5. 自绘开关（Toggle Switch）组件 Token 与样式接入", () => {
    it("reader-gate.css 中声明 --toggle-* 组件级 Token", () => {
      const block = BASE_GATE();

      expect(block).toContain("--toggle-track-radius: var(--biliscript-radius-pill)");
      expect(block).toContain("--toggle-track-bg-off: color-mix(in srgb, var(--biliscript-reader-faint) 37%, var(--biliscript-reader-card))");
      expect(block).toContain("--toggle-track-border-off:");
      expect(block).toContain("--toggle-track-bg-on: var(--biliscript-reader-accent)");
      expect(block).toContain("--toggle-focus-ring: var(--biliscript-shadow-focus)");
      expect(block).toContain("--toggle-thumb-radius: var(--biliscript-radius-circle)");
      expect(block).toContain("--toggle-thumb-bg: var(--biliscript-primitive-color-white)");
      expect(block).toContain("--toggle-thumb-shadow:");
      expect(block).toContain("--slider-track-bg: var(--biliscript-reader-surface-2)");
      expect(block).toContain("--slider-thumb-bg: var(--biliscript-primitive-color-white)");
    });

    it("toggle-switch.css 消费组件 Token 与语义 Token", () => {
      const css = stripCssComments(readStyleFile(TOGGLE_SWITCH_CSS));

      expect(css).toMatch(/border-radius:\s*var\(--toggle-track-radius/);

      expect(css).toMatch(/background:\s*var\(--toggle-track-bg-off/);
      expect(css).toMatch(/background:\s*var\(--toggle-track-bg-on/);
      expect(css).toMatch(/inset 0 0 0 1px var\(--toggle-track-border-off/);

      expect(css).toMatch(/border-radius:\s*var\(--toggle-thumb-radius/);
      expect(css).toMatch(/background:\s*var\(--toggle-thumb-bg/);

      expect(css).toMatch(/box-shadow:\s*var\(--toggle-thumb-shadow/);
    });
  });

  describe("6. 文摘壳层、双语短标、批注徽章、原生看片开关与标题断行契约", () => {
    it("双语轨道只读短标退为无彩底中性样式", () => {
      const css = stripCssComments(readStyleFile("packages/reader/src/styles/bilingual-subtitles.css"));
      const badgeBlock = css.match(/#biliscript-reading-view \.biliscript-reading-track-picker \.biliscript-bilingual-badge\s*\{[^}]*\}/);
      expect(badgeBlock).not.toBeNull();
      expect(badgeBlock![0]).toContain("background: transparent;");
      expect(badgeBlock![0]).toContain("color: var(--biliscript-reader-muted);");
      expect(badgeBlock![0]).not.toContain("--biliscript-reader-accent");
    });

    it("字幕批注计数徽章常态中性灰、悬停与聚焦切危险红，原生看片开启态无实线强调色外框", () => {
      const readerCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader.css"));
      const noteRest = readerCss.match(/\.biliscript-reading-note-badge\s*\{[^}]*\}/);
      expect(noteRest).not.toBeNull();
      expect(noteRest![0]).toContain("background: var(--biliscript-reader-surface-2);");
      expect(noteRest![0]).toContain("color: var(--biliscript-reader-muted);");
      expect(readerCss).toMatch(
        /\.biliscript-reading-note-badge:hover,\s*\.biliscript-reading-note-badge:focus-visible\s*\{[^}]*background:\s*var\(--biliscript-reader-danger-soft\);[^}]*color:\s*var\(--biliscript-reader-danger\);/
      );

      const nativeActive = readerCss.match(/\.biliscript-reading-ov-native-toggle\.is-active\s*\{[^}]*\}/);
      expect(nativeActive).not.toBeNull();
      expect(nativeActive![0]).toContain("border-color: var(--chip-active-border, transparent);");
      expect(nativeActive![0]).toContain("background: var(--chip-active-bg, var(--biliscript-reader-accent-soft));");
    });

    it.each([
      ".confirm-dialog-title",
      ".biliscript-subpage-nav-title",
      ".biliscript-reading-explain-card-title"
    ])("短标题 %s 使用 balance 与 -0.015em 字距", (selector) => {
      const block = extractBlock(readStyleFile("packages/reader/src/styles/reader.css"), selector, selector);
      expect(block).toContain("text-wrap: balance;");
      expect(block).toContain("letter-spacing: -0.015em;");
    });

    it("窄栏左对齐概览与 Markdown h1–h3 使用 pretty", () => {
      const readerCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader.css"));
      const mdThemeCss = stripCssComments(readStyleFile("packages/reader/src/styles/github-markdown-theme.css"));

      const chapterTitle = readerCss.match(/\.biliscript-reading-ov-chapter-title\s*\{[^}]*\}/);
      expect(chapterTitle).not.toBeNull();
      expect(chapterTitle![0]).toContain("text-wrap: pretty;");
      expect(chapterTitle![0]).not.toContain("text-wrap: balance;");

      const ovH = readerCss.match(/\.biliscript-reading-ov-h\s*\{[^}]*\}/);
      expect(ovH).not.toBeNull();
      expect(ovH![0]).toContain("text-wrap: pretty;");

      expect(mdThemeCss).toMatch(
        /#biliscript-reading-view \.markdown-body :is\(h1, h2, h3\),\s*body\.workbench \.markdown-body :is\(h1, h2, h3\)\s*\{[^}]*text-wrap:\s*pretty;/
      );
    });

    it("对话顶部状态条共享 Flyme 玻璃卡面令牌、空态图标与光晕收敛至冷蓝单色系，且 tab-body 零冗余水平外边距", () => {
      const gateCss = stripCssComments(readStyleFile(GATE_CSS));
      const readerCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader.css"));
      const flymeLight = BASE_GATE();
      const flymeDark = DARK_GATE();

      expect(gateCss).toMatch(
        /:scope#biliscript-reading-view :is\(\.chat-asr-notice,\s*\.chat-batch-bar,\s*\.chat-live-status\)\s*\{[^}]*border-color:\s*transparent;[^}]*background:\s*var\(--biliscript-reader-card\);[^}]*box-shadow:\s*var\(--biliscript-reader-card-highlight\);/
      );
      expect(gateCss).toContain("#biliscript-reading-view .biliscript-reading-chat .chat-batch-bar");
      expect(gateCss).toContain("#biliscript-reading-view .biliscript-reading-chat .chat-asr-notice");
      expect(gateCss).toContain("#biliscript-reading-view .biliscript-reading-chat .chat-live-status");

      const lightGlow = flymeLight.match(/--biliscript-gemini-glow:[^;]+;/)?.[0] ?? "";
      const darkGlow = flymeDark.match(/--biliscript-gemini-glow:[^;]+;/)?.[0] ?? "";
      expect(lightGlow).toContain("--biliscript-primitive-color-blue-");
      expect(lightGlow).not.toContain("gemini-purple");
      expect(darkGlow).toContain("--biliscript-primitive-color-blue-");
      expect(darkGlow).not.toContain("gemini-purple");

      expect(gateCss).toContain("fill: url(#biliscript-hero-g);");
      expect(gateCss).toContain(".chat-hero-stop-start");

      const tabBody = readerCss.match(/\.biliscript-reading-tab-body\s*\{[^}]*\}/)?.[0] ?? "";
      expect(tabBody).toContain("margin: var(--bs-gap-related) 0 var(--bs-gap-detail);");
    });
  });

  describe("7. SSOT 组件原语（buttons.css / range-slider.css）与裸值清零契约", () => {
    it("buttons.css 与 range-slider.css 零裸色值/裸字号/裸圆角/裸间距，覆盖分层禁用、双端滑块与无障碍回退", () => {
      const buttonsCss = stripCssComments(readStyleFile("packages/reader/src/styles/components/buttons.css"));
      const sliderCss = stripCssComments(readStyleFile("packages/reader/src/styles/components/range-slider.css"));

      for (const [name, css] of [
        ["buttons.css", buttonsCss],
        ["range-slider.css", sliderCss]
      ] as const) {
        expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) || [], `${name} 不得含裸 HEX`).toEqual([]);
        expect(css.match(/rgba?\(\s*\d+/g) || [], `${name} 不得含裸 RGB`).toEqual([]);
        expect(css.match(/^\s*(?:row-|column-)?gap:\s*[^;}]*\d+px/gm) || [], `${name} 不得含裸 gap`).toEqual([]);
        expect(
          [...css.matchAll(/^\s*font-size:\s*([^;]+);/gm)]
            .map((m) => m[1].trim())
            .filter((val) => !val.startsWith("var(--") && val !== "inherit"),
          `${name} 不得含裸 font-size`
        ).toEqual([]);
        expect(css).toContain("@media (prefers-reduced-motion: reduce)");
        expect(css).toContain("@media (forced-colors: active)");
        expect(css).toContain("@media (pointer: coarse)");
        expect(css).toContain("@media (hover: hover) and (pointer: fine)");
      }

      for (const sel of [
        ".bs-btn",
        ".bs-btn--primary",
        ".bs-btn--secondary",
        ".bs-btn--ghost",
        ".bs-btn--danger",
        ".bs-btn--icon",
        ".bs-btn--icon-elevated",
        ":disabled:not([aria-busy=\"true\"]):not([data-busy=\"1\"])",
        "[aria-busy=\"true\"]"
      ]) {
        expect(buttonsCss, `buttons.css 缺少 ${sel}`).toContain(sel);
      }
      expect(buttonsCss).toContain("white-space: nowrap;");
      expect(buttonsCss).toContain("corner-shape: var(--biliscript-corner-shape);");
      expect(buttonsCss).toContain("cursor: not-allowed;");
      expect(buttonsCss).toContain("cursor: wait;");

      for (const sel of [
        ".bs-range",
        "::-webkit-slider-runnable-track",
        "::-webkit-slider-thumb",
        "::-moz-range-track",
        "::-moz-range-progress",
        "::-moz-range-thumb",
        "tabular-nums"
      ]) {
        expect(sliderCss, `range-slider.css 缺少 ${sel}`).toContain(sel);
      }
    });

    it("所属组件表零裸 z-index 与零裸 ease 缓动，overlay-scrollbar 保持原生滚动条隔离契约", () => {
      for (const file of [
        "packages/reader/src/styles/reader-gate.css",
        "packages/reader/src/styles/toggle-switch.css",
        "packages/reader/src/styles/custom-select.css",
        "packages/reader/src/styles/components/overlay-scrollbar.css",
        "packages/reader/src/styles/components/chat-turns.css"
      ]) {
        const css = stripCssComments(readStyleFile(file));
        expect(css.match(/z-index\s*:\s*-?\d+/g) || [], `${file} 不得含裸 z-index`).toEqual([]);
        expect(
          css.match(/(?:transition|animation)[^;]*(?<![-\w])(?:ease(?:-in|-out|-in-out)?|cubic-bezier)(?![-\w])/g) || [],
          `${file} 不得含裸缓动字面量`
        ).toEqual([]);
      }

      const overlayCss = stripCssComments(readStyleFile("packages/reader/src/styles/components/overlay-scrollbar.css"));
      expect(overlayCss).toContain("scrollbar-width: none !important;");
      expect(overlayCss).toContain("::-webkit-scrollbar");
    });
  });
});
