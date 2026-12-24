import { describe, expect, it } from "vitest";
import { extractBlock, readStyleFile, resolveSpacing } from "./css-token-test-utils.js";

const GATE_CSS = "packages/reader/src/styles/reader-gate.css";

function getThemeBlock(tailSelector: string, headStartsWith?: string): string {
  return extractBlock(readStyleFile(GATE_CSS), tailSelector, headStartsWith);
}

describe("Semantic Tokens: reader-gate.css 语义层契约", () => {
  const FLYME_LIGHT = () => getThemeBlock("#biliscript-reading-view", "html[data-biliscript-reader-mode=\"1\"]");
  const FLYME_DARK = () => getThemeBlock("#biliscript-reading-view[data-theme=\"dark\"]");
  const EDITORIAL_LIGHT = () => getThemeBlock("#biliscript-reading-view[data-palette=\"editorial\"]");
  const EDITORIAL_DARK = () => getThemeBlock("#biliscript-reading-view[data-theme=\"dark\"][data-palette=\"editorial\"]");

  describe("1. 度量语义体系（Radius / Font Size / Spacing）", () => {
    it("定义完整的标准圆角语义 token 集合并映射到 primitive-radius", () => {
      const baseBlock = FLYME_LIGHT();

      expect(baseBlock).toContain("--biliscript-radius-panel: var(--biliscript-primitive-radius-28)");
      expect(baseBlock).toMatch(
        /--biliscript-radius-panel-inner:\s*max\(0px,\s*calc\(var\(--biliscript-radius-panel\)\s*-\s*var\(--biliscript-space-sm\)\s*-\s*1px\)\)/
      );

      const gateCss = readStyleFile(GATE_CSS);
      const fallbackIdx = gateCss.indexOf("@supports not (corner-shape: superellipse(1.25))");
      expect(fallbackIdx).toBeGreaterThan(-1);
      const openIdx = gateCss.indexOf("{", fallbackIdx);
      let depth = 0;
      let fallbackBlock = "";
      for (let i = openIdx; i < gateCss.length; i += 1) {
        if (gateCss[i] === "{") depth += 1;
        else if (gateCss[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            fallbackBlock = gateCss.slice(openIdx + 1, i);
            break;
          }
        }
      }
      expect(fallbackBlock).toContain("--biliscript-radius-panel: calc(var(--biliscript-primitive-radius-28) * 0.86);");
      expect(fallbackBlock).toContain(
        "--biliscript-radius-panel-inner: max(0px, calc(var(--biliscript-radius-panel) - var(--biliscript-space-sm) - 1px));"
      );
      expect(fallbackBlock).toContain(
        "--chat-input-inner-radius: max(0px, calc(var(--chat-input-radius) - var(--biliscript-space-md) - 1px));"
      );

      expect(baseBlock).toMatch(/--biliscript-radius-pill:\s*var\(--biliscript-primitive-radius-(?:pill|full)\)/);
      expect(baseBlock).toContain("--biliscript-radius-circle: var(--biliscript-primitive-radius-circle)");

      expect(baseBlock).toContain("--biliscript-radius-xs: var(--biliscript-primitive-radius-4)");
      expect(baseBlock).toContain("--biliscript-radius-sm: var(--biliscript-primitive-radius-8)");
      expect(baseBlock).toContain("--biliscript-radius-md: var(--biliscript-primitive-radius-12)");
      expect(baseBlock).toContain("--biliscript-radius-lg: var(--biliscript-primitive-radius-16)");
      expect(baseBlock).toContain("--biliscript-radius-xl: var(--biliscript-primitive-radius-20)");
    });

    it("规范联动 --biliscript-reader-font-scale 的完整 5 档字阶语义变量", () => {
      const baseBlock = FLYME_LIGHT();

      expect(baseBlock).toMatch(/--biliscript-font-size-sm:\s*calc\(var\(--biliscript-primitive-font-size-(?:12|sm)\)\s*\*\s*var\(--biliscript-reader-font-scale,\s*1\)\)/);
      expect(baseBlock).toMatch(/--biliscript-font-size-base:\s*calc\(var\(--biliscript-primitive-font-size-(?:14|base)\)\s*\*\s*var\(--biliscript-reader-font-scale,\s*1\)\)/);
      expect(baseBlock).toMatch(/--biliscript-font-size-md:\s*calc\(var\(--biliscript-primitive-font-size-(?:16|md)\)\s*\*\s*var\(--biliscript-reader-font-scale,\s*1\)\)/);
      expect(baseBlock).toMatch(/--biliscript-font-size-lg:\s*calc\(var\(--biliscript-primitive-font-size-(?:18|lg)\)\s*\*\s*var\(--biliscript-reader-font-scale,\s*1\)\)/);
      expect(baseBlock).toMatch(/--biliscript-font-size-xl:\s*calc\(var\(--biliscript-primitive-font-size-(?:20|xl)\)\s*\*\s*var\(--biliscript-reader-font-scale,\s*1\)\)/);

      expect(baseBlock).toContain("--biliscript-reader-subtitle-font-size:");
    });

    it("按附属信息、组内、条目、组间和分区逐级增大间距", () => {
      const roles = ["detail", "related", "item", "group", "section"];
      expect(roles.map((role) => resolveSpacing(`var(--bs-gap-${role})`))).toEqual([4, 8, 12, 16, 24]);
      expect(resolveSpacing("var(--bs-gutter)")).toBe(16);
      expect(resolveSpacing("var(--bs-gutter-compact)")).toBe(12);
    });
  });

  describe("2. 四象限色彩语义引用 Primitive（无裸 HEX / 裸 RGBA）", () => {
    const quadrants = [
      { name: "Flyme Light (基准浅色)", getBlock: FLYME_LIGHT },
      { name: "Flyme Dark (深色)", getBlock: FLYME_DARK },
      { name: "Editorial Light (数字刊物浅色)", getBlock: EDITORIAL_LIGHT },
      { name: "Editorial Dark (数字刊物深色)", getBlock: EDITORIAL_DARK }
    ];

    for (const { name, getBlock } of quadrants) {
      it(`${name} 的色彩与材质语义变量中禁止直接裸写 HEX 颜色`, () => {
        const block = getBlock();
        const hexMatches = block.match(/--(?:biliscript-reader|biliscript-gemini)-[a-z0-9-]+:\s*[^;]*#[0-9a-fA-F]+/g) || [];
        expect(hexMatches, `${name} 不应在变量右侧裸写 HEX 颜色`).toEqual([]);
      });

      it(`${name} 的色彩与材质语义变量中禁止裸写数值型 rgba(r, g, b, a)`, () => {
        const block = getBlock();
        const rawRgbaMatches = block.match(/--(?:biliscript-reader|biliscript-gemini)-[a-z0-9-]+:\s*[^;]*rgba?\(\s*\d+\s*,/g) || [];
        expect(rawRgbaMatches, `${name} 的 rgba 必须消费 primitive 的 -rgb 通道变量`).toEqual([]);
      });
    }

    it("Flyme Light 色彩语义全部正确引用 Primitive 调色板", () => {
      const block = FLYME_LIGHT();
      expect(block).toContain("--biliscript-reader-surface: var(--biliscript-primitive-color-gray-50)");
      expect(block).toContain("--biliscript-reader-surface-2: var(--biliscript-primitive-color-gray-100)");
      expect(block).toContain("--biliscript-reader-surface-3: var(--biliscript-primitive-color-gray-200)");
      expect(block).toContain("--biliscript-reader-border: var(--biliscript-primitive-color-gray-300)");
      expect(block).toContain("--biliscript-reader-text: var(--biliscript-primitive-color-gray-950)");
      expect(block).toContain("--biliscript-reader-muted: var(--biliscript-primitive-color-gray-600)");
      expect(block).toContain("--biliscript-reader-faint: var(--biliscript-primitive-color-gray-500)");
      expect(block).toContain("--biliscript-reader-disabled-bg: var(--biliscript-primitive-color-gray-200)");
      expect(block).toContain("--biliscript-reader-disabled-text: var(--biliscript-primitive-color-gray-500)");
      expect(block).toContain("--biliscript-reader-accent: var(--biliscript-primitive-color-blue-500)");
      expect(block).toContain("--biliscript-reader-accent-ink: var(--biliscript-primitive-color-white)");
      expect(block).toContain("--biliscript-reader-time-color: var(--biliscript-primitive-color-blue-600)");
      expect(block).toContain("--biliscript-reader-pill-bg: var(--biliscript-primitive-color-gray-200)");
      expect(block).toContain("--biliscript-reader-success: var(--biliscript-primitive-color-green-500)");
      expect(block).toContain("--biliscript-reader-danger: var(--biliscript-primitive-color-red-500)");
      expect(block).toContain("--biliscript-reader-on-fill: var(--biliscript-primitive-color-white)");
    });

    it("Flyme Dark 色彩语义全部正确引用 Primitive 调色板", () => {
      const block = FLYME_DARK();
      expect(block).toContain("--biliscript-reader-surface: var(--biliscript-primitive-color-dark-gray-950)");
      expect(block).toContain("--biliscript-reader-surface-2: var(--biliscript-primitive-color-dark-gray-900)");
      expect(block).toContain("--biliscript-reader-surface-3: var(--biliscript-primitive-color-dark-gray-800)");
      expect(block).toContain("--biliscript-reader-text: var(--biliscript-primitive-color-dark-gray-100)");
      expect(block).toContain("--biliscript-reader-muted: var(--biliscript-primitive-color-dark-gray-400)");
      expect(block).toContain("--biliscript-reader-faint: var(--biliscript-primitive-color-dark-gray-500)");
      expect(block).toContain("--biliscript-reader-disabled-bg: var(--biliscript-primitive-color-dark-gray-800)");
      expect(block).toContain("--biliscript-reader-disabled-text: var(--biliscript-primitive-color-dark-gray-500)");
      expect(block).toContain("--biliscript-reader-accent: var(--biliscript-primitive-color-blue-400)");
      expect(block).toContain("--biliscript-reader-accent-ink: var(--biliscript-primitive-color-dark-gray-950)");
      expect(block).toContain("--biliscript-reader-time-color: var(--biliscript-primitive-color-blue-400)");
      expect(block).toContain("--biliscript-reader-time-bg: rgba(var(--biliscript-primitive-color-blue-400-rgb), 0.16)");
      expect(block).toContain("--biliscript-reader-pill-bg: var(--biliscript-primitive-color-dark-gray-800)");
      expect(block).toContain("--biliscript-reader-success: var(--biliscript-primitive-color-green-400)");
      expect(block).toContain("--biliscript-reader-danger: var(--biliscript-primitive-color-red-400)");
    });

    it("Editorial Light 色彩语义全部正确引用 Primitive 调色板", () => {
      const block = EDITORIAL_LIGHT();
      expect(block).toContain("--biliscript-reader-surface: var(--biliscript-primitive-color-paper-50)");
      expect(block).toContain("--biliscript-reader-surface-2: var(--biliscript-primitive-color-paper-100)");
      expect(block).toContain("--biliscript-reader-surface-3: var(--biliscript-primitive-color-paper-200)");
      expect(block).toContain("--biliscript-reader-card: var(--biliscript-primitive-surface-paper-elevated)");
      expect(block).toContain("--biliscript-reader-card-highlight: none");
      expect(block).toContain("--biliscript-reader-border: var(--biliscript-primitive-color-paper-300)");
      expect(block).toContain("--biliscript-reader-text: var(--biliscript-primitive-color-paper-950)");
      expect(block).toContain("--biliscript-reader-muted: var(--biliscript-primitive-color-paper-600)");
      expect(block).toContain("--biliscript-reader-faint: var(--biliscript-primitive-color-paper-500)");
      expect(block).toContain("--biliscript-reader-disabled-bg: var(--biliscript-primitive-color-paper-200)");
      expect(block).toContain("--biliscript-reader-disabled-text: var(--biliscript-primitive-color-paper-500)");
      expect(block).toContain("--biliscript-reader-accent: var(--biliscript-primitive-color-terracotta-500)");
      expect(block).toContain("--biliscript-reader-accent-ink: var(--biliscript-primitive-color-white)");
      expect(block).toContain("--biliscript-reader-pill-bg: var(--biliscript-primitive-color-paper-200)");
      expect(block).toContain("--biliscript-reader-time-color: var(--biliscript-primitive-color-terracotta-600)");
      expect(block).toContain("--biliscript-reader-success: var(--biliscript-primitive-color-sage-600)");
      expect(block).toContain("--biliscript-reader-glass-filter: none");
      expect(block).toContain("--biliscript-reader-mist-line: var(--biliscript-primitive-color-paper-250)");
    });

    it("Editorial Dark 色彩语义全部正确引用 Primitive 调色板", () => {
      const block = EDITORIAL_DARK();
      expect(block).toContain("--biliscript-reader-surface: var(--biliscript-primitive-color-charcoal-950)");
      expect(block).toContain("--biliscript-reader-surface-2: var(--biliscript-primitive-color-charcoal-900)");
      expect(block).toContain("--biliscript-reader-surface-3: var(--biliscript-primitive-color-charcoal-800)");
      expect(block).toContain("--biliscript-reader-card: var(--biliscript-primitive-color-charcoal-900)");
      expect(block).toContain("--biliscript-reader-card-highlight: none");
      expect(block).toContain("--biliscript-reader-border: var(--biliscript-primitive-color-charcoal-700)");
      expect(block).toContain("--biliscript-reader-text: var(--biliscript-primitive-color-charcoal-100)");
      expect(block).toContain("--biliscript-reader-muted: var(--biliscript-primitive-color-charcoal-400)");
      expect(block).toContain("--biliscript-reader-faint: var(--biliscript-primitive-color-charcoal-500)");
      expect(block).toContain("--biliscript-reader-disabled-bg: var(--biliscript-primitive-color-charcoal-800)");
      expect(block).toContain("--biliscript-reader-disabled-text: var(--biliscript-primitive-color-charcoal-500)");
      expect(block).toContain("--biliscript-reader-accent: var(--biliscript-primitive-color-terracotta-400)");
      expect(block).toContain("--biliscript-reader-accent-ink: var(--biliscript-primitive-color-charcoal-950)");
      expect(block).toContain("--biliscript-reader-time-color: var(--biliscript-primitive-color-terracotta-400)");
      expect(block).toContain("--biliscript-reader-time-bg: rgba(var(--biliscript-primitive-color-terracotta-400-rgb), 0.16)");
      expect(block).toContain("--biliscript-reader-pill-bg: var(--biliscript-primitive-color-charcoal-800)");
      expect(block).toContain("--biliscript-reader-success: var(--biliscript-primitive-color-sage-400)");
      expect(block).toContain("--biliscript-reader-danger: var(--biliscript-primitive-color-editorial-red-400)");
      expect(block).toContain("--biliscript-reader-glass-filter: none");
      expect(block).toContain("--biliscript-reader-mist-line: var(--biliscript-primitive-color-charcoal-750)");
      expect(block).toContain("--biliscript-reader-on-fill: var(--biliscript-primitive-color-charcoal-950)");
    });

    it("Editorial 浅/深色令牌块保持纯平基线（mist-blobs/mist-filter/glass-filter/card-highlight 均为 none，且无 gradient/blur）", () => {
      const findEditorialFlatnessViolations = (
        blocks: Array<{ name: string; css: string }>
      ): string[] => {
        const requiredNoneTokens = [
          "--biliscript-reader-mist-blobs",
          "--biliscript-reader-mist-filter",
          "--biliscript-reader-glass-filter",
          "--biliscript-reader-card-highlight"
        ];
        const violations: string[] = [];
        for (const { name, css } of blocks) {
          for (const token of requiredNoneTokens) {
            const re = new RegExp(`${token}\\s*:\\s*none\\s*;`);
            if (!re.test(css)) {
              violations.push(`${name}: 缺少 ${token}: none;`);
            }
          }
          if (/gradient\s*\(/i.test(css)) {
            violations.push(`${name}: 不得声明 gradient`);
          }
          if (/\bblur\s*\(/i.test(css)) {
            violations.push(`${name}: 不得声明 blur()`);
          }
        }
        return violations;
      };

      const errorMessage =
        "Editorial palette token blocks must stay flat (no gradient, blur(), mist blobs/filter, glass filter, or card highlight).";
      expect(
        findEditorialFlatnessViolations([
          { name: "Editorial Light", css: EDITORIAL_LIGHT() },
          { name: "Editorial Dark", css: EDITORIAL_DARK() }
        ]),
        errorMessage
      ).toEqual([]);

      expect(
        findEditorialFlatnessViolations([
          {
            name: "Synthetic Violating Editorial",
            css:
              "--biliscript-reader-mist-blobs: radial-gradient(circle, #000, transparent);\n" +
              "--biliscript-reader-mist-filter: blur(12px);\n" +
              "--biliscript-reader-glass-filter: blur(20px);\n" +
              "--biliscript-reader-card-highlight: inset 0 1px 0 #fff;"
          }
        ])
      ).toEqual([
        "Synthetic Violating Editorial: 缺少 --biliscript-reader-mist-blobs: none;",
        "Synthetic Violating Editorial: 缺少 --biliscript-reader-mist-filter: none;",
        "Synthetic Violating Editorial: 缺少 --biliscript-reader-glass-filter: none;",
        "Synthetic Violating Editorial: 缺少 --biliscript-reader-card-highlight: none;",
        "Synthetic Violating Editorial: 不得声明 gradient",
        "Synthetic Violating Editorial: 不得声明 blur()"
      ]);
    });

    it("reader-gate.css 毛玻璃全部受令牌控制，且移除浅色时间特判、顶栏手动浏览伪元素与概览彩虹胶囊覆写", () => {
      const gateCss = readStyleFile(GATE_CSS);
      expect(gateCss).not.toMatch(/(?:-webkit-)?backdrop-filter\s*:\s*blur\(/);
      expect(gateCss).not.toContain('content: "手动浏览中"');
      expect(gateCss).not.toContain("@scope (#biliscript-reading-view:not([data-theme=\"dark\"]))");
      expect(gateCss).not.toContain(".biliscript-reading-ov-badge");
    });

    it("三层动效、瞬态柔焦与顶边退隐令牌保持向后兼容，Editorial 与减少透明度保留前景微模糊，减少动态与强制配色自动归零", () => {
      const primitiveCss = readStyleFile("packages/reader/src/styles/tokens-primitive.css");
      const gateCss = readStyleFile(GATE_CSS);
      const baseBlock = FLYME_LIGHT();
      const editorialLight = EDITORIAL_LIGHT();
      const editorialDark = EDITORIAL_DARK();

      for (const token of [
        "--biliscript-primitive-ease-standard:",
        "--biliscript-primitive-ease-out:",
        "--biliscript-primitive-ease-bounce:",
        "--biliscript-primitive-ease-spring-crisp: linear(",
        "--biliscript-primitive-ease-spring-gentle: linear(",
        "--biliscript-primitive-ease-spring-bouncy: linear(",
        "--biliscript-primitive-duration-fast: 150ms;",
        "--biliscript-primitive-duration-base: 250ms;",
        "--biliscript-primitive-duration-spring-crisp:",
        "--biliscript-primitive-duration-spring-gentle:",
        "--biliscript-primitive-duration-spring-bouncy:",
        "--biliscript-primitive-blur-none: 0px;",
        "--biliscript-primitive-blur-recede-xs: 0.35px;",
        "--biliscript-primitive-blur-recede-sm: 0.8px;",
        "--biliscript-primitive-blur-transient-sm:",
        "--biliscript-primitive-blur-transient-md:",
        "--biliscript-primitive-scroll-recede-band: 36px;",
        "--biliscript-primitive-scroll-recede-mask: 32px;",
        "--biliscript-primitive-scroll-recede-scale: 0.96;",
        "--biliscript-primitive-scroll-recede-opacity: 0.12;"
      ]) {
        expect(primitiveCss, `tokens-primitive.css 缺少 ${token}`).toContain(token);
      }

      expect(baseBlock).toContain("--biliscript-reader-ease-spring: var(--biliscript-primitive-ease-standard);");
      expect(baseBlock).toContain("--biliscript-reader-ease-out: var(--biliscript-primitive-ease-out);");
      expect(baseBlock).toContain("--biliscript-reader-ease-bounce: var(--biliscript-primitive-ease-bounce);");
      expect(baseBlock).toContain("--biliscript-reader-duration-fast: var(--biliscript-primitive-duration-fast);");
      expect(baseBlock).toContain("--biliscript-reader-duration-base: var(--biliscript-primitive-duration-base);");
      expect(baseBlock).toContain("--biliscript-motion-spring-crisp: var(--biliscript-primitive-ease-spring-crisp);");
      expect(baseBlock).toContain("--biliscript-motion-spring-gentle: var(--biliscript-primitive-ease-spring-gentle);");
      expect(baseBlock).toContain("--biliscript-motion-spring-bouncy: var(--biliscript-primitive-ease-spring-bouncy);");
      expect(baseBlock).toContain("--biliscript-motion-duration-spring-crisp: var(--biliscript-primitive-duration-spring-crisp);");
      expect(baseBlock).toContain("--biliscript-motion-duration-spring-gentle: var(--biliscript-primitive-duration-spring-gentle);");
      expect(baseBlock).toContain("--biliscript-motion-duration-spring-bouncy: var(--biliscript-primitive-duration-spring-bouncy);");
      expect(baseBlock).toContain("--biliscript-motion-blur-transient: var(--biliscript-primitive-blur-transient-sm);");
      expect(baseBlock).toContain("--biliscript-motion-blur-transient-strong: var(--biliscript-primitive-blur-transient-md);");
      expect(baseBlock).toContain("--biliscript-scroll-exit-band: var(--biliscript-primitive-scroll-recede-band);");
      expect(baseBlock).toContain("--biliscript-scroll-exit-mask: var(--biliscript-primitive-scroll-recede-mask);");
      expect(baseBlock).toContain("--biliscript-scroll-exit-scale: var(--biliscript-primitive-scroll-recede-scale);");
      expect(baseBlock).toContain("--biliscript-scroll-exit-blur: var(--biliscript-primitive-blur-recede-sm);");
      expect(baseBlock).toContain("--biliscript-scroll-exit-blur-compact: var(--biliscript-primitive-blur-recede-xs);");

      for (const [label, block] of [
        ["Editorial Light", editorialLight],
        ["Editorial Dark", editorialDark]
      ] as const) {
        expect(block, `${label} 不得覆盖归零前景瞬态柔焦`).not.toContain("--biliscript-motion-blur-transient:");
        expect(block, `${label} 不得覆盖归零顶边退隐模糊`).not.toContain("--biliscript-scroll-exit-blur:");
      }

      const reduceAttrBlock = extractBlock(
        gateCss,
        '#biliscript-reading-view#biliscript-reading-view[data-biliscript-reduce-transparency="1"]'
      );
      expect(reduceAttrBlock).not.toContain("--biliscript-motion-blur-transient:");
      expect(reduceAttrBlock).toContain("--biliscript-reader-glass-filter: none;");

      const extractMediaBody = (header: string): string => {
        const idx = gateCss.indexOf(header);
        expect(idx, `reader-gate.css 缺少 ${header}`).toBeGreaterThan(-1);
        const open = gateCss.indexOf("{", idx);
        let depth = 0;
        for (let i = open; i < gateCss.length; i += 1) {
          if (gateCss[i] === "{") depth += 1;
          else if (gateCss[i] === "}") {
            depth -= 1;
            if (depth === 0) return gateCss.slice(open + 1, i);
          }
        }
        return "";
      };

      const prtBody = extractMediaBody("@media (prefers-reduced-transparency: reduce)");
      expect(prtBody).not.toContain("--biliscript-motion-blur-transient:");
      expect(prtBody).toContain("--biliscript-reader-glass-filter: none;");

      for (const mediaHeader of [
        "@media (prefers-reduced-motion: reduce)",
        "@media (forced-colors: active)"
      ]) {
        const mediaBody = extractMediaBody(mediaHeader);
        expect(mediaBody, `${mediaHeader} 必须归零瞬态柔焦`).toContain(
          "--biliscript-motion-blur-transient: var(--biliscript-primitive-blur-none);"
        );
        expect(mediaBody, `${mediaHeader} 必须归零强瞬态柔焦`).toContain(
          "--biliscript-motion-blur-transient-strong: var(--biliscript-primitive-blur-none);"
        );
        expect(mediaBody, `${mediaHeader} 必须归零顶边退隐模糊`).toContain(
          "--biliscript-scroll-exit-blur: var(--biliscript-primitive-blur-none);"
        );
        expect(mediaBody, `${mediaHeader} 必须关闭顶边退隐动画`).toContain("--bs-exit-anim: none;");
      }
    });

    it("通用子页导航令牌在四象限、侧边栏浅色蓝雾、减透与强制配色下完整定义，共享原语与设置壳保持一致", () => {
      const gateCss = readStyleFile(GATE_CSS);
      const sidePanelCss = readStyleFile("apps/extension/src/entry/styles/side-panel.css");
      const readerCss = readStyleFile("packages/reader/src/styles/reader.css");
      const settingsShellCss = readStyleFile("packages/reader/src/styles/reader-settings-shell.css");

      const flymeLight = FLYME_LIGHT();
      const flymeDark = FLYME_DARK();
      const editorialLight = EDITORIAL_LIGHT();
      const editorialDark = EDITORIAL_DARK();

      expect(flymeLight).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-settings-nav-bg);");
      expect(flymeLight).toContain("--biliscript-subpage-nav-btn-shadow: var(--biliscript-reader-settings-back-shadow);");
      expect(flymeLight).toContain("--biliscript-subpage-nav-height: 52px;");
      expect(flymeLight).toContain("--biliscript-subpage-nav-fade: 20px;");
      expect(flymeLight).toContain(
        "--biliscript-subpage-nav-scroll-pad: calc(var(--biliscript-subpage-nav-height, 52px) + var(--biliscript-subpage-nav-fade, 20px) + var(--biliscript-space-sm, 8px));"
      );

      expect(flymeDark).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-settings-nav-bg);");
      expect(flymeDark).toContain("--biliscript-subpage-nav-btn-shadow: var(--biliscript-reader-settings-back-shadow);");

      expect(editorialLight).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-settings-nav-bg);");
      expect(editorialLight).toContain("--biliscript-subpage-nav-btn-shadow: var(--biliscript-reader-settings-back-shadow);");

      expect(editorialDark).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-settings-nav-bg);");
      expect(editorialDark).toContain("--biliscript-subpage-nav-btn-shadow: none;");

      const reduceAttrBlock = extractBlock(
        gateCss,
        '#biliscript-reading-view#biliscript-reading-view[data-biliscript-reduce-transparency="1"]'
      );
      expect(reduceAttrBlock).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-settings-nav-bg);");

      const prtIdx = gateCss.indexOf("@media (prefers-reduced-transparency: reduce)");
      expect(prtIdx).toBeGreaterThan(-1);
      expect(gateCss.slice(prtIdx)).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-settings-nav-bg);");

      const fcIdx = gateCss.indexOf("@media (forced-colors: active)");
      expect(fcIdx).toBeGreaterThan(-1);
      const fcSlice = gateCss.slice(fcIdx, gateCss.indexOf("@media (prefers-reduced-motion: reduce)", fcIdx));
      expect(fcSlice).toContain("--biliscript-subpage-nav-scrim-bg: Canvas;");
      expect(fcSlice).toContain("--biliscript-subpage-nav-btn-shadow: none;");

      expect(sidePanelCss).toContain("--biliscript-subpage-nav-scrim-bg: var(--biliscript-reader-settings-nav-bg);");

      for (const selector of [
        ".biliscript-subpage-nav-bar",
        ".biliscript-subpage-nav-bar--s0",
        ".biliscript-subpage-nav-bar--trailing-auto",
        ".biliscript-subpage-nav-bar--close-only",
        ".biliscript-subpage-nav-bar::before",
        ".biliscript-subpage-nav-btn",
        ".biliscript-subpage-nav-title",
        "@container (max-width: 340px)"
      ]) {
        expect(readerCss, `reader.css 缺少 ${selector}`).toContain(selector);
      }

      const subpageScrimMatch = readerCss.match(/\.biliscript-subpage-nav-bar::before\s*\{([^}]*)\}/);
      expect(subpageScrimMatch).not.toBeNull();
      expect(subpageScrimMatch![1]).toContain("calc(-1 * var(--biliscript-subpage-nav-fade, 20px))");
      expect(subpageScrimMatch![1]).not.toMatch(/backdrop-filter/i);

      expect(settingsShellCss).toContain("scroll-padding-top: var(--biliscript-subpage-nav-scroll-pad, 80px);");
      expect(settingsShellCss).toContain("inset: 0 0 calc(-1 * var(--biliscript-subpage-nav-fade, 20px)) 0;");
      expect(settingsShellCss).toContain("--biliscript-subpage-nav-scrim-bg");
      expect(settingsShellCss).toContain("--biliscript-subpage-nav-btn-shadow");
      expect(settingsShellCss).toContain('#biliscript-reading-view[data-palette="editorial"] .biliscript-settings-nav-title');
      expect(settingsShellCss).toContain("@container (max-width: 340px)");
    });

    it("全局层级、阴影阶梯与动效时长/缓动令牌在四象限与无障碍回退下完整定义", () => {
      const primitiveCss = readStyleFile("packages/reader/src/styles/tokens-primitive.css");
      const gateCss = readStyleFile(GATE_CSS);
      const flymeLight = FLYME_LIGHT();
      const flymeDark = FLYME_DARK();
      const editorialLight = EDITORIAL_LIGHT();
      const editorialDark = EDITORIAL_DARK();

      for (const token of [
        "--biliscript-primitive-z-base: 0;",
        "--biliscript-primitive-z-raised: 1;",
        "--biliscript-primitive-z-sticky: 10;",
        "--biliscript-primitive-z-header: 20;",
        "--biliscript-primitive-z-floating: 30;",
        "--biliscript-primitive-z-dropdown: 40;",
        "--biliscript-primitive-z-popover: 50;",
        "--biliscript-primitive-z-drawer: 60;",
        "--biliscript-primitive-z-modal: 70;",
        "--biliscript-primitive-z-toast: 80;",
        "--biliscript-primitive-z-host-panel: 99999;",
        "--biliscript-primitive-z-host-overlay: 2147483000;",
        "--biliscript-primitive-z-host-screenshot: 2147483645;",
        "--biliscript-primitive-z-host-modal: 2147483646;",
        "--biliscript-primitive-z-host-top: 2147483647;",
        "--biliscript-primitive-duration-instant: 100ms;",
        "--biliscript-primitive-duration-fast: 150ms;",
        "--biliscript-primitive-duration-normal: 220ms;",
        "--biliscript-primitive-duration-medium: 280ms;",
        "--biliscript-primitive-duration-slow: 360ms;",
        "--biliscript-primitive-duration-xl: 480ms;",
        "--biliscript-primitive-ease-out-css: cubic-bezier(0, 0, 0.58, 1);",
        "--biliscript-primitive-ease-out-strong: cubic-bezier(0.22, 1, 0.36, 1);",
        "--biliscript-primitive-ease-in: cubic-bezier(0.42, 0, 1, 1);",
        "--biliscript-primitive-ease-in-out: cubic-bezier(0.42, 0, 0.58, 1);",
        "--biliscript-primitive-ease-overshoot: cubic-bezier(0.34, 1.56, 0.64, 1);"
      ]) {
        expect(primitiveCss, `tokens-primitive.css 缺少 ${token}`).toContain(token);
      }

      for (const token of [
        "--biliscript-z-base:",
        "--biliscript-z-raised:",
        "--biliscript-z-sticky:",
        "--biliscript-z-header:",
        "--biliscript-z-floating:",
        "--biliscript-z-dropdown:",
        "--biliscript-z-popover:",
        "--biliscript-z-drawer:",
        "--biliscript-z-modal:",
        "--biliscript-z-toast:",
        "--biliscript-z-host-panel:",
        "--biliscript-z-host-overlay:",
        "--biliscript-z-host-screenshot:",
        "--biliscript-z-host-modal:",
        "--biliscript-z-host-top:",
        "--biliscript-motion-duration-instant:",
        "--biliscript-motion-duration-fast:",
        "--biliscript-motion-duration-normal:",
        "--biliscript-motion-duration-medium:",
        "--biliscript-motion-duration-slow:",
        "--biliscript-motion-duration-xl:",
        "--biliscript-ease-out:",
        "--biliscript-ease-out-strong:",
        "--biliscript-ease-in:",
        "--biliscript-ease-in-out:",
        "--biliscript-ease-overshoot:",
        "--biliscript-ease-spring:",
        "--biliscript-shadow-control:",
        "--biliscript-shadow-card:",
        "--biliscript-shadow-fab:",
        "--biliscript-shadow-floating:",
        "--biliscript-shadow-dropdown:",
        "--biliscript-shadow-popover:",
        "--biliscript-shadow-dialog:",
        "--biliscript-shadow-modal:",
        "--biliscript-shadow-thumb:",
        "--biliscript-shadow-focus:",
        "--biliscript-shadow-glow:"
      ]) {
        expect(flymeLight, `Flyme Light 缺少 ${token}`).toContain(token);
      }

      expect(flymeDark).toContain("--biliscript-shadow-glow: var(--biliscript-gemini-glow);");
      expect(editorialLight).toContain("--biliscript-shadow-glow: none;");
      expect(editorialLight).toContain("--biliscript-shadow-control: none;");
      expect(editorialDark).toContain("--biliscript-shadow-glow: none;");
      expect(editorialDark).toContain("--biliscript-shadow-card: none;");
      expect(editorialDark).toContain("--biliscript-shadow-fab: none;");
      expect(editorialDark).toContain("--biliscript-shadow-floating: none;");

      const fcIdx = gateCss.indexOf("@media (forced-colors: active)");
      const prmIdx = gateCss.indexOf("@media (prefers-reduced-motion: reduce)");
      const fcSlice = gateCss.slice(fcIdx, prmIdx);
      expect(fcSlice).toContain("--biliscript-shadow-modal: none;");
      expect(fcSlice).toContain("--biliscript-shadow-glow: none;");
      expect(fcSlice).toContain("--biliscript-shadow-fab: none;");
      expect(fcSlice).toContain("--biliscript-shadow-control: none;");

      const prmSlice = gateCss.slice(prmIdx);
      expect(prmSlice).toContain("--biliscript-motion-duration-normal: var(--biliscript-primitive-duration-instant);");
    });
  });

  describe("3. OKLCH 4 层表面原语、color-scheme 与 WCAG AA 对比度数学校验", () => {
    const PRIMITIVE_CSS = "packages/reader/src/styles/tokens-primitive.css";

    function parsePrimitiveMap(): Map<string, string> {
      const css = readStyleFile(PRIMITIVE_CSS);
      const map = new Map<string, string>();
      for (const m of css.matchAll(/(--biliscript-primitive-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
        map.set(m[1], m[2].trim());
      }
      return map;
    }

    function resolveOklch(map: Map<string, string>, tokenName: string): { L: number; C: number; H: number } {
      let val = map.get(tokenName) ?? "";
      let guard = 0;
      while (val.startsWith("var(") && guard < 5) {
        const ref = val.match(/^var\((--biliscript-primitive-[a-z0-9-]+)\)$/)?.[1];
        if (!ref) break;
        val = map.get(ref) ?? "";
        guard += 1;
      }
      const m = val.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
      expect(m, `${tokenName} 必须为 OKLCH 表达式，实际: ${val}`).not.toBeNull();
      return { L: parseFloat(m![1]), C: parseFloat(m![2]), H: parseFloat(m![3]) };
    }

    function oklchLuminance(L: number, C: number, H: number): { relL: number; inGamut: boolean } {
      const h = (H * Math.PI) / 180;
      const a = C * Math.cos(h);
      const b = C * Math.sin(h);
      const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
      const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
      const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
      const l = l_ * l_ * l_;
      const m = m_ * m_ * m_;
      const s = s_ * s_ * s_;
      const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
      const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
      const bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
      const inGamut = r >= -0.001 && r <= 1.001 && g >= -0.001 && g <= 1.001 && bl >= -0.001 && bl <= 1.001;
      const cr = Math.min(1, Math.max(0, r));
      const cg = Math.min(1, Math.max(0, g));
      const cb = Math.min(1, Math.max(0, bl));
      return { relL: 0.2126 * cr + 0.7152 * cg + 0.0722 * cb, inGamut };
    }

    function contrastRatio(a: number, b: number): number {
      const [hi, lo] = a > b ? [a, b] : [b, a];
      return (hi + 0.05) / (lo + 0.05);
    }

    it("tokens-primitive.css 声明 4 层 OKLCH 表面原语且无裸 HEX 颜色", () => {
      const css = readStyleFile(PRIMITIVE_CSS);
      expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) || []).toEqual([]);
      for (const layer of [
        "--biliscript-primitive-surface-bg-light",
        "--biliscript-primitive-surface-panel-light",
        "--biliscript-primitive-surface-elevated-light",
        "--biliscript-primitive-surface-border-light",
        "--biliscript-primitive-surface-bg-dark",
        "--biliscript-primitive-surface-panel-dark",
        "--biliscript-primitive-surface-elevated-dark",
        "--biliscript-primitive-surface-border-dark",
        "--biliscript-primitive-surface-paper-bg",
        "--biliscript-primitive-surface-paper-panel",
        "--biliscript-primitive-surface-paper-elevated",
        "--biliscript-primitive-surface-paper-border",
        "--biliscript-primitive-surface-charcoal-bg",
        "--biliscript-primitive-surface-charcoal-panel",
        "--biliscript-primitive-surface-charcoal-elevated",
        "--biliscript-primitive-surface-charcoal-border"
      ]) {
        expect(css, `缺少 4 层原语 ${layer}`).toContain(`${layer}:`);
      }
    });

    it("reader-gate.css 暴露 4 层表面语义别名并显式声明 light/dark color-scheme", () => {
      const light = FLYME_LIGHT();
      const dark = FLYME_DARK();
      expect(light).toContain("color-scheme: light;");
      expect(dark).toContain("color-scheme: dark;");
      expect(dark).toContain("--biliscript-reader-on-fill: var(--biliscript-primitive-color-dark-gray-950);");
      for (const alias of [
        "--biliscript-surface-bg:",
        "--biliscript-surface-panel:",
        "--biliscript-surface-elevated:",
        "--biliscript-surface-border:"
      ]) {
        expect(light).toContain(alias);
      }
    });

    it("四象限所有正文、次级与辅助标签及主强调按钮均落在 sRGB 色域内且满足对比度要求", () => {
      const map = parsePrimitiveMap();
      const lum = (token: string) => {
        const { L, C, H } = resolveOklch(map, token);
        const res = oklchLuminance(L, C, H);
        expect(res.inGamut, `${token} 应落在 sRGB 色域内`).toBe(true);
        return res.relL;
      };

      const suites = [
        {
          name: "Neutral Light",
          surfaces: ["--biliscript-primitive-color-gray-50", "--biliscript-primitive-color-gray-100", "--biliscript-primitive-color-gray-200"],
          texts: ["--biliscript-primitive-color-gray-950", "--biliscript-primitive-color-gray-600", "--biliscript-primitive-color-gray-500"],
          accent: "--biliscript-primitive-color-blue-500",
          time: "--biliscript-primitive-color-blue-600",
          success: "--biliscript-primitive-color-green-500",
          danger: "--biliscript-primitive-color-red-500",
          warning: "--biliscript-primitive-color-amber-600",
          onFill: "--biliscript-primitive-color-white",
          minAccentContrast: 4.5
        },
        {
          name: "Neutral Dark",
          surfaces: ["--biliscript-primitive-color-dark-gray-950", "--biliscript-primitive-color-dark-gray-900", "--biliscript-primitive-color-dark-gray-800"],
          texts: ["--biliscript-primitive-color-dark-gray-100", "--biliscript-primitive-color-dark-gray-400", "--biliscript-primitive-color-dark-gray-500"],
          accent: "--biliscript-primitive-color-blue-400",
          time: "--biliscript-primitive-color-blue-400",
          success: "--biliscript-primitive-color-green-400",
          danger: "--biliscript-primitive-color-red-400",
          warning: "--biliscript-primitive-color-amber-500",
          onFill: "--biliscript-primitive-color-dark-gray-950",
          minAccentContrast: 4.5
        },
        {
          name: "Editorial Light",
          surfaces: [
            "--biliscript-primitive-color-paper-50",
            "--biliscript-primitive-color-paper-100",
            "--biliscript-primitive-color-paper-200",
            "--biliscript-primitive-surface-paper-elevated"
          ],
          texts: ["--biliscript-primitive-color-paper-950", "--biliscript-primitive-color-paper-600", "--biliscript-primitive-color-paper-500"],
          accent: "--biliscript-primitive-color-terracotta-500",
          time: "--biliscript-primitive-color-terracotta-600",
          success: "--biliscript-primitive-color-sage-600",
          danger: "--biliscript-primitive-color-red-500",
          warning: "--biliscript-primitive-color-amber-600",
          onFill: "--biliscript-primitive-color-white",
          minAccentContrast: 4.5
        },
        {
          name: "Editorial Dark",
          surfaces: ["--biliscript-primitive-color-charcoal-950", "--biliscript-primitive-color-charcoal-900", "--biliscript-primitive-color-charcoal-800"],
          texts: ["--biliscript-primitive-color-charcoal-100", "--biliscript-primitive-color-charcoal-400", "--biliscript-primitive-color-charcoal-500"],
          accent: "--biliscript-primitive-color-terracotta-400",
          time: "--biliscript-primitive-color-terracotta-400",
          success: "--biliscript-primitive-color-sage-400",
          danger: "--biliscript-primitive-color-editorial-red-400",
          warning: "--biliscript-primitive-color-amber-500",
          onFill: "--biliscript-primitive-color-charcoal-950",
          minAccentContrast: 4.5
        }
      ];

      for (const s of suites) {
        for (const text of s.texts) {
          for (const bg of s.surfaces) {
            expect(
              contrastRatio(lum(text), lum(bg)),
              `${s.name}: ${text} on ${bg} 必须 ≥ 4.5:1`
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
        for (const semantic of [s.time, s.success, s.danger, s.warning]) {
          for (const bg of s.surfaces.slice(0, 2)) {
            expect(
              contrastRatio(lum(semantic), lum(bg)),
              `${s.name}: ${semantic} on ${bg} 必须 ≥ 4.5:1`
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect(
          contrastRatio(lum(s.accent), lum(s.surfaces[0])),
          `${s.name}: accent on primary bg 必须 ≥ ${s.minAccentContrast}:1`
        ).toBeGreaterThanOrEqual(s.minAccentContrast);
        expect(
          contrastRatio(lum(s.onFill), lum(s.accent)),
          `${s.name}: onFill on accent 必须 ≥ ${s.minAccentContrast}:1`
        ).toBeGreaterThanOrEqual(s.minAccentContrast);
      }
    });

    it("四象限分段激活浅底（accentSoft）与 --btn-tinted-text 满足 WCAG AA ≥ 4.5:1 对比度", () => {
      const map = parsePrimitiveMap();

      const oklabToLinearRgb = (L: number, a: number, b: number): [number, number, number] => {
        const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
        const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
        const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
        const l = l_ * l_ * l_;
        const m = m_ * m_ * m_;
        const s = s_ * s_ * s_;
        const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
        return [
          clamp01(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
          clamp01(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
          clamp01(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
        ];
      };

      const toOklab = (token: string): [number, number, number] => {
        const { L, C, H } = resolveOklch(map, token);
        const rad = (H * Math.PI) / 180;
        return [L, C * Math.cos(rad), C * Math.sin(rad)];
      };

      const linearToSrgb = (c: number) =>
        c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
      const srgbToLinear = (c: number) =>
        c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      const relLum = ([r, g, b]: [number, number, number]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

      const compositeOver = (
        fgRgb: [number, number, number],
        alpha: number,
        bgRgb: [number, number, number]
      ): [number, number, number] => [
        srgbToLinear(alpha * linearToSrgb(fgRgb[0]) + (1 - alpha) * linearToSrgb(bgRgb[0])),
        srgbToLinear(alpha * linearToSrgb(fgRgb[1]) + (1 - alpha) * linearToSrgb(bgRgb[1])),
        srgbToLinear(alpha * linearToSrgb(fgRgb[2]) + (1 - alpha) * linearToSrgb(bgRgb[2]))
      ];

      const mixOklab = (tokenA: string, weightA: number, tokenB: string): [number, number, number] => {
        const [La, aa, ba] = toOklab(tokenA);
        const [Lb, ab, bb] = toOklab(tokenB);
        const weightB = 1 - weightA;
        return oklabToLinearRgb(La * weightA + Lb * weightB, aa * weightA + ab * weightB, ba * weightA + bb * weightB);
      };

      const tokenLinear = (token: string): [number, number, number] => oklabToLinearRgb(...toOklab(token));

      const cases: Array<{
        name: string;
        fg: [number, number, number];
        tint: string;
        alpha: number;
        trackSurface: string;
      }> = [
        {
          name: "Flyme Light",
          fg: tokenLinear("--biliscript-primitive-color-blue-600"),
          tint: "--biliscript-primitive-color-blue-500",
          alpha: 0.12,
          trackSurface: "--biliscript-primitive-color-white"
        },
        {
          name: "Flyme Dark",
          fg: mixOklab("--biliscript-primitive-color-blue-400", 0.55, "--biliscript-primitive-color-dark-gray-100"),
          tint: "--biliscript-primitive-color-blue-400",
          alpha: 0.16,
          trackSurface: "--biliscript-primitive-color-dark-gray-900"
        },
        {
          name: "Editorial Light",
          fg: tokenLinear("--biliscript-primitive-color-terracotta-600"),
          tint: "--biliscript-primitive-color-terracotta-500",
          alpha: 0.10,
          trackSurface: "--biliscript-primitive-surface-paper-elevated"
        },
        {
          name: "Editorial Dark",
          fg: mixOklab("--biliscript-primitive-color-terracotta-400", 0.55, "--biliscript-primitive-color-charcoal-100"),
          tint: "--biliscript-primitive-color-terracotta-400",
          alpha: 0.16,
          trackSurface: "--biliscript-primitive-color-charcoal-900"
        }
      ];

      for (const c of cases) {
        const pillBg = compositeOver(tokenLinear(c.tint), c.alpha, tokenLinear(c.trackSurface));
        const ratio = contrastRatio(relLum(c.fg), relLum(pillBg));
        expect(ratio, `${c.name}: --btn-tinted-text on accentSoft pill 必须 ≥ 4.5:1`).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
});
