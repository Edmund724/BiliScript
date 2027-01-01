import { describe, expect, it } from "vitest";
import {
  BILISCRIPT_FONT_MONO,
  BILISCRIPT_FONT_SANS,
  BILISCRIPT_FONT_SERIF
} from "@biliscript/core/shared/font-tokens";
import { listStyleFiles, parseCssValue, stylePath, readStyleFile, stripCssComments, stripCssCommentsKeepLines } from "./css-token-test-utils.js";

describe("Design Tokens 全局架构与静态审计契约", () => {
  describe("1. 三层 Token 架构与加载时序完整性", () => {
    it("tokens-primitive.css 作为 Primitive 层仅声明基础调色板与度量阶梯，无上层业务选择器", () => {
      const primitiveCss = stripCssComments(readStyleFile("packages/reader/src/styles/tokens-primitive.css"));
      expect(primitiveCss).toMatch(/:root\s*\{/);
      expect(primitiveCss).toContain("--biliscript-primitive-color-blue-500:");
      expect(primitiveCss).toContain("--biliscript-primitive-color-terracotta-500:");
      expect(primitiveCss).toContain("--biliscript-primitive-font-size-base:");
      expect(primitiveCss).toContain("--biliscript-primitive-radius-28:");
      expect(primitiveCss).toContain("--biliscript-primitive-corner-shape-continuous: superellipse(1.25);");
      expect(primitiveCss).toContain('@import "./tokens/spacing.css";');

      expect(primitiveCss).not.toContain("#biliscript-reading-view");
      expect(primitiveCss).not.toContain(".biliscript-");
    });

    it("reader-gate.css 作为中枢层统一定义 4 象限 Semantic 语义与 Component 组件层 Token", () => {
      const gateCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader-gate.css"));
      expect(gateCss).toContain("--biliscript-font-size-base:");
      expect(gateCss).toContain("--biliscript-radius-panel:");
      expect(gateCss).toContain("--biliscript-corner-shape: var(--biliscript-primitive-corner-shape-continuous);");
      expect(gateCss).toContain("--btn-radius:");
      expect(gateCss).toContain("--chip-radius:");
      expect(gateCss).toContain("--pill-radius:");
      expect(gateCss).toContain("--chat-input-radius:");
      expect(gateCss).toContain("--select-trigger-radius:");
      expect(gateCss).toContain("--toggle-track-radius:");
    });

    it("style-injector.ts 置顶优先注入 tokens-primitive.css 并保持级联顺序", () => {
      const injectorCode = readStyleFile("apps/extension/src/shared/style-injector.ts");
      const match = injectorCode.match(/function getReaderStylePaths\(\): string\[\]\s*\{([\s\S]*?)\}/);
      expect(match, "必须包含 getReaderStylePaths 函数").not.toBeNull();
      const body = match![1];
      const paths = [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);

      expect(paths[0]).toBe("entry/styles/tokens-primitive.css");
      expect(paths[1]).toBe("entry/styles/reader.css");
      expect(paths[2]).toBe("entry/styles/reader-gate.css");

      const chatMatch = injectorCode.match(/const READER_CHAT_STYLE_PATHS = \[([\s\S]*?)\];/);
      expect(chatMatch).not.toBeNull();
      const chatPaths = [...chatMatch![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      expect(chatPaths).toEqual([
        "entry/styles/github-markdown.css",
        "entry/styles/github-markdown-theme.css",
        "entry/styles/reader-chat.css"
      ]);
    });
  });

  describe("2. 全量业务样式表静态审计：零散落硬编码数值", () => {
    const AUDITED_STYLES = [
      "reader-gate.css",
      "bili-video-layout.css",
      "reader.css",
      "reader-chat.css",
      "screenshot-overlay.css",
      "bilingual-subtitles.css",
      "reader-settings-shell.css",
      "reader-settings-rows.css",
      "reader-settings-providers.css",
      "custom-select.css",
      "toggle-switch.css",
      "github-markdown-theme.css",
      "player-ai.css",
      "playback-rate.css",
      "volume-boost.css",
      "interpret-subtitles.css",
      "offline-asr.css",
      "onboarding.css",
      "permission-grant.css",
      "credential-transfer.css",
      "side-panel.css",
      "components/buttons.css",
      "components/range-slider.css",
      "components/confirm-dialog.css",
      "components/chat-turns.css",
      "components/overlay-scrollbar.css",
      "components/sidebar.css"
    ];

    it("业务布局的同级间距通过令牌赋值", () => {
      const literals = AUDITED_STYLES.flatMap((file) => {
        const css = stripCssComments(readStyleFile(stylePath(file)));
        return [...css.matchAll(/^\s*(?:row-|column-)?gap:\s*([^;}]+)/gm)]
          .filter(([, value]) => /\d+px\b/.test(value))
          .map(([, value]) => `${file} ${value}`);
      });
      expect(literals).toEqual([]);
    });

    const createReaderQuoteCardPresetExemption = () => {
      let inPresetRule = false;

      return (line: string) => {
        if (inPresetRule) {
          if (line.includes("}")) inPresetRule = false;
          return true;
        }

        if (/^\s*\.biliscript-quote-card\[data-preset="[^"]+"\][^{]*\{/.test(line)) {
          inPresetRule = !line.includes("}");
          return true;
        }

        return false;
      };
    };

    type Declaration = ReturnType<typeof parseCssValue> & {
      property: string;
      raw: string;
      line: number;
    };

    type Rule = {
      file: string;
      selector: string;
      parent: string;
      declarations: Declaration[];
    };

    const spacingProperty = /^(?:padding|margin)(?:-[\w-]+)?$/;
    function readAuditRules(file: string) {
      const css = stripCssCommentsKeepLines(readStyleFile(stylePath(file)));
      const result: Rule[] = [];
      const stack: Rule[] = [];
      let start = 0;
      let line = 1;
      let depth = 0;
      for (const match of css.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[(){};]/g)) {
        const delimiter = match[0];
        if (delimiter === "(") depth++;
        if (delimiter === ")") depth--;
        if (depth || !/^[;{}]$/.test(delimiter)) continue;

        const segment = css.slice(start, match.index);
        const text = segment.trim().replace(/\s+/g, " ");
        const rule = stack.at(-1);
        if (delimiter === "{") {
          const parent = rule?.selector ?? "";
          const selector = text.startsWith("&") ? parent + " " + text : text;
          const child: Rule = { file, selector, parent, declarations: [] };
          stack.push(child);
          result.push(child);
        } else {
          const declaration = /^([\w-]+)\s*:\s*(.*)$/.exec(text);
          if (rule && declaration) {
            const property = declaration[1].toLowerCase();
            const raw = declaration[2].replace(/\s*!\s*important$/i, "");
            rule.declarations.push({
              property,
              raw,
              line: line + segment.slice(0, segment.search(/\S/)).split("\n").length - 1,
              ...parseCssValue(raw)
            });
          }
          if (delimiter === "}") stack.pop();
        }
        line += segment.split("\n").length - 1;
        start = match.index + 1;
      }
      if (depth || stack.length) throw new Error(file + " 的样式规则未闭合");
      return result;
    }

    const rules = AUDITED_STYLES.flatMap(readAuditRules);

    function violationsFor(properties: RegExp, accepts: (rule: Rule, declaration: Declaration) => boolean) {
      return rules.flatMap((rule) => rule.declarations
        .filter((entry) => properties.test(entry.property) && !accepts(rule, entry))
        .map(({ line, property, raw }) => `${rule.file}:${line} ${rule.selector} { ${property}: ${raw} }`));
    }

    function isQuotePreset({ file, selector }: Rule) {
      return file === "reader.css" && !selector.includes(",") && createReaderQuoteCardPresetExemption()(selector + " {}");
    }

    it("z-index 仅使用层级令牌、auto 或 inherit", () => {
      const violations = violationsFor(/^z-index$/, (_, { value }) =>
        /^(?:auto|inherit|var\(--biliscript-z-[\w-]+\)|calc\([^)]*var\(--biliscript-z-[\w-]+\)[^)]*\))$/i.test(value)
      );
      expect(violations).toEqual([]);
    });

    it("box-shadow 每一层均引用令牌，仅豁免导出预设和开关轨道描边", () => {
      const host = "#biliscript-reading-view :is(.biliscript-reading-settings-host, .provider-editor-host)";
      const track = ".biliscript-toggle-track";
      const border = "inset 0 0 0 1px var(--toggle-track-border-off)";
      const toggleShadows = new Map([
        [host + " " + track, border],
        [host + " .biliscript-toggle-input:focus-visible ~ " + track, border + ", var(--toggle-focus-ring)"]
      ]);
      const violations = violationsFor(/^box-shadow$/, (rule, { value, items }) =>
        isQuotePreset(rule) || /^(?:none|inherit)$/.test(value) ||
        items.every((layer) => /^var\(--[\w-]+\)$/.test(layer)) ||
        (rule.file === "toggle-switch.css" && toggleShadows.get(rule.selector) === value)
      );
      expect(violations).toEqual([]);
    });

    function hasContinuousAnimation(declarations: Declaration[], index: number) {
      let infinite = false;
      let scrollDriven = false;
      for (const { property, items } of declarations) {
        const item = items[index % items.length];
        if (property === "animation") {
          infinite = /(?<![\w-])infinite(?![\w-])/i.test(item);
          scrollDriven = false;
        } else if (property === "animation-iteration-count") {
          infinite = /^infinite$/i.test(item);
        } else if (property === "animation-timeline") {
          scrollDriven = /^(?:scroll|view)\(/i.test(item);
        }
      }
      return infinite || scrollDriven;
    }

    it("过渡和动画的时长、延迟与缓动均使用令牌，仅保留指定循环和连续进度", () => {
      const ambientLoops = new Set([
        "reader.css .biliscript-reading-explain-card-dot animation: biliscript-explain-spin 0.8s linear infinite",
        "reader.css .biliscript-quote-card-blobs animation: biliscript-quote-drift 24s var(--biliscript-ease-in-out) infinite alternate",
        "reader-chat.css .chat-thinking-track.is-sparkle .chat-thinking-fill::after animation: biliscript-thinking-energy-drift 0.98s linear infinite",
        "reader-chat.css .chat-context-notice .chat-notice-spinner animation: biliscript-notice-spin 0.8s linear infinite",
        "reader-chat.css .chat-subtitle-wait .chat-notice-spinner animation: biliscript-notice-spin 0.8s linear infinite"
      ]);
      const reducedMotionSpinners = new Set([
        "reader.css .biliscript-reading-explain-card-dot animation-duration: 6s",
        "reader-chat.css .chat-context-notice .chat-notice-spinner, .chat-subtitle-wait .chat-notice-spinner animation-duration: 6s"
      ]);
      const undoCountdowns = new Set([
        'reader.css [data-cd="a"] .bs-undo-fill animation: biliscript-undo-a var(--u-d) linear var(--u-o) forwards',
        'reader.css [data-cd="b"] .bs-undo-fill animation: biliscript-undo-b var(--u-d) linear var(--u-o) forwards'
      ]);
      const motion = /^(?:transition|animation)(?:-(?:duration|timing-function|delay))?$/;
      const violations = violationsFor(motion, ({ file, selector, parent, declarations }, { property, value, items }) => {
        const key = `${file} ${selector} ${property}: ${value}`;
        if (undoCountdowns.has(key)) return true;
        if (parent === "@media (prefers-reduced-motion: reduce)" && reducedMotionSpinners.has(key)) return true;

        const times = value.matchAll(/(?<![\w.-])([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(?:ms|s)\b/gi);
        if (!ambientLoops.has(key) && [...times].some((time) => Number(time[1]) !== 0)) return false;
        if (/(?<![\w-])(?:ease(?:-in-out|-in|-out)?(?![\w-])|(?:cubic-bezier|linear)\s*\()/i.test(value)) return false;
        return items.every((item, index) => {
          if (!/(?<![\w-])linear(?![\w-])/i.test(item)) return true;
          if (property !== "animation" && property !== "animation-timing-function") return false;
          return hasContinuousAnimation(declarations, index);
        });
      });
      expect(violations).toEqual([]);
    });

    it("padding 与 margin 使用 4px 栅格令牌，仅保留细线、几何和宿主补偿", () => {
      const normalSidePanel = 'html[data-biliscript-bili-side-layout="normal"]:not(:fullscreen) body:not( ' +
        '.bewly-widescreen-active, .player-mode-webfullscreen, .player-full-win ' +
        ') :is(.video-container-v1, .playlist-container):has(.bpx-player-container:is([data-screen="normal"], [data-screen="mini"]))';
      const wideDock = 'html:is([data-biliscript-bili-wide-dock="1"], [data-biliscript-bili-side-layout="wide"]):not(:fullscreen) body:not( ' +
        '[data-biliscript-host-fullscreen="1"], .bewly-widescreen-active, .player-mode-webfullscreen, .player-full-win ' +
        ') :is(.video-container-v1, .playlist-container):has( ' +
        '.bpx-player-container:is([data-screen="wide"], [data-screen="mini"]), .bpx-player-container.bpx-state-wide )';
      const liveAction = ':not([data-control-collapsed="true"], [hidden], .bpx-state-hide, [style*="display: none"], [style*="display:none"]) + .biliscript-player-live-quick-action-wrap';
      const fullscreen = '.bpx-player-container:is([data-screen="full"], [data-screen="web"], .bpx-state-fullscreen, .bpx-state-web-fullscreen)';
      const sidebar = " & > :is(.right-container, .playlist-container--right)";
      const geometry = new Set([
        `bili-video-layout.css ${normalSidePanel} padding-inline: 10px`,
        `bili-video-layout.css ${normalSidePanel}${sidebar} margin-left: clamp(14px, 2%, 30px)`,
        `bili-video-layout.css ${wideDock} padding-inline: 10px`,
        `bili-video-layout.css ${wideDock}${sidebar} margin-left: clamp(14px, 2%, 30px)`,
        `bili-video-layout.css ${wideDock}${sidebar} & #danmukuBox margin-top: calc(var(--biliscript-bili-wide-video-height) + 74px)`,
        "reader-chat.css .biliscript-reading-chat .chat-thinking-thumb margin-left: -14px",
        "reader-chat.css .chat-source-badge + .chat-source-badge margin-left: -5px",
        `player-ai.css .bpx-player-ctrl-flac${liveAction} margin: 0 13px 0 -13px`,
        `player-ai.css ${fullscreen} .bpx-player-ctrl-flac${liveAction} margin: 0 15px 0 -15px`,
        `player-ai.css .bpx-player-ctrl-dolby${liveAction} margin: 0 7px 0 -7px`,
        "player-ai.css .bpx-player-ctrl-btn.biliscript-subtitle-fallback-host margin: 0 5px",
        "player-ai.css .biliscript-interpret-settings-range::-webkit-slider-thumb margin-top: -4.5px",
        "player-ai.css .live-overlay-messages-stage.has-interrupt-btn .live-overlay-messages padding-bottom: 44px",
        "onboarding.css .onboarding-page .model-picker-wrapper > input padding-right: 36px",
        "onboarding.css .onboarding-topbar padding: var(--biliscript-space-md) max(var(--bs-gutter), calc((100% - 1080px) / 2 + var(--bs-gutter)))"
      ]);
      const hairlines = new Set([-2, -1, -0.5, 0, 0.5, 1, 2, 3]);
      const violations = violationsFor(spacingProperty, (rule, { property, value }) => {
        if (isQuotePreset(rule)) return true;
        if (geometry.has(`${rule.file} ${rule.selector} ${property}: ${value}`)) return true;
        const pixels = value.matchAll(/(?<![\w.-])([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)px\b/gi);
        return [...pixels].every((pixel) => hairlines.has(Number(pixel[1])));
      });
      expect(violations).toEqual([]);
    });

    it("宿主浮层脱离阅读器时，层级、阴影和动效令牌均有非空回退值", () => {
      const overlays = new Set([
        "player-ai.css", "playback-rate.css", "volume-boost.css", "interpret-subtitles.css", "screenshot-overlay.css"
      ]);
      const protectedToken = /^--biliscript-(?:z|shadow|motion-duration|ease)-/;
      const violations = violationsFor(/./, ({ file }, { missingFallbacks }) =>
        !overlays.has(file) || !missingFallbacks.some((name) => protectedToken.test(name))
      );
      expect(violations).toEqual([]);
    });

    it("所有被审计样式表中的 border-radius 均消费令牌或合法特殊值（inherit/0）", () => {
      const violations: string[] = [];

      for (const fileName of [...AUDITED_STYLES, "github-markdown.css"]) {
        const fullPath = stylePath(fileName);
        const content = stripCssCommentsKeepLines(readStyleFile(fullPath));
        const lines = content.split("\n");

        lines.forEach((line, idx) => {
          const lineNum = idx + 1;
          if (fileName === "reader-gate.css" && lineNum < 50) return;

          if (/^\s*border-radius\s*:/.test(line)) {
            const trimmed = line.trim();
            const isValid =
              /var\(--(?:biliscript-(?:primitive-)?radius|chat-input|chat-model-option-radius|chat-more-item-radius|btn-radius|chip-radius|pill-radius|select-|toggle-|live-overlay-)/.test(
                trimmed
              ) ||
              /calc\([^)]*var\(--/.test(trimmed) ||
              /inherit|0(?:px)?/.test(trimmed);

            if (!isValid) {
              violations.push(`${fileName}:${lineNum}: ${trimmed}`);
            }
          }
        });
      }

      expect(violations, `发现未收敛的裸写 border-radius：\n${violations.join("\n")}`).toEqual([]);
    });

    it("所有非胶囊、非正圆、非直角的 border-radius 规则块均同步声明连续圆角或 inherit", () => {
      const violations: string[] = [];
      const cornerAuditedStyles = [...AUDITED_STYLES, "github-markdown.css"];
      const CONTINUOUS_SHAPE = /^var\(--biliscript-corner-shape(?:,\s*superellipse\(1\.25\))?\)$|^superellipse\(1\.25\)$/;
      const INHERIT_SHAPE = /^(?:inherit|superellipse\(1\.25\))$/;

      for (const fileName of cornerAuditedStyles) {
        const fullPath = stylePath(fileName);
        const content = stripCssCommentsKeepLines(readStyleFile(fullPath));

        for (const match of content.matchAll(/\{([^{}]*)\}/g)) {
          const blockBody = match[1];
          const blockStartIdx = match.index ?? 0;
          const baseLine = content.slice(0, blockStartIdx).split("\n").length;
          const blockLines = blockBody.split("\n");
          const shapeMatch = blockBody.match(/\bcorner-shape\s*:\s*([^;]+);/);
          const shapeVal = shapeMatch ? shapeMatch[1].trim() : "";

          blockLines.forEach((line, offset) => {
            const lineNum = baseLine + offset;
            if (fileName === "reader-gate.css" && lineNum < 50) return;

            const radiusMatch = line.match(/^\s*border-radius\s*:\s*([^;]+);/);
            if (!radiusMatch) return;
            const radiusVal = radiusMatch[1].trim();

            const isExempt =
              /^(?:0|0px|none)(?:\s+!important)?$/.test(radiusVal) ||
              /50%|--biliscript-(?:primitive-)?radius-circle/.test(radiusVal) ||
              /9999?px|100px|--biliscript-(?:primitive-)?radius-(?:pill|full)|--btn-radius|--chip-radius|--pill-radius-full|--toggle-track-radius|--chat-input-send-radius/.test(
                radiusVal
              );

            if (isExempt) {
              if (shapeVal && shapeVal !== "round") {
                violations.push(`${fileName}:${lineNum}: 胶囊/正圆块声明了 corner-shape: ${shapeVal}，应为 round`);
              }
              return;
            }

            if (/^inherit(?:\s+!important)?$/.test(radiusVal)) {
              if (!INHERIT_SHAPE.test(shapeVal)) {
                violations.push(`${fileName}:${lineNum}: border-radius: ${radiusVal} 缺少 corner-shape: inherit`);
              }
              return;
            }

            if (!CONTINUOUS_SHAPE.test(shapeVal)) {
              violations.push(`${fileName}:${lineNum}: border-radius: ${radiusVal} 缺少连续圆角声明`);
            }
          });
        }
      }

      expect(violations, `发现遗漏 corner-shape 的圆角规则块：\n${violations.join("\n")}`).toEqual([]);
    });

    it("所有被审计样式表中的排版 font-size 均消费令牌（或合法相对排版/装饰特例）", () => {
      const violations: string[] = [];
      const allowedSpecialTokens = [
        "inherit",
        "0.95em",
        "100%",
        "32px",
        "8.333cqi",
        "var(--quote-fit-size",
        "2.696cqi",
        "2.567cqi"
      ];

      for (const fileName of AUDITED_STYLES) {
        const fullPath = stylePath(fileName);
        const content = stripCssCommentsKeepLines(readStyleFile(fullPath));
        const lines = content.split("\n");

        lines.forEach((line, idx) => {
          const lineNum = idx + 1;
          if (fileName === "reader-gate.css" && lineNum < 200) return;

          if (/^\s*font-size\s*:/.test(line)) {
            const trimmed = line.trim();
            const isSpecial = allowedSpecialTokens.some((spec) => trimmed.includes(spec));
            const isValidToken =
              /var\(--(?:biliscript-font-size|biliscript-reader-subtitle-font-size|btn-font-size|chip-font-size|pill-font-size|chat-input-font-size|select-)/.test(
                trimmed
              ) ||
              /calc\([^)]*var\(--biliscript-font-size/.test(trimmed);

            if (!isSpecial && !isValidToken) {
              violations.push(`${fileName}:${lineNum}: ${trimmed}`);
            }
          }
        });
      }

      expect(violations, `发现未收敛的裸写 font-size：\n${violations.join("\n")}`).toEqual([]);
    });

    it("业务样式中的常用属性中无裸写 HEX 颜色（除 tokens-primitive.css 与特定导出/遮罩外）", () => {
      const violations: string[] = [];

      for (const fileName of AUDITED_STYLES) {
        const fullPath = stylePath(fileName);
        const content = stripCssCommentsKeepLines(readStyleFile(fullPath));
        const lines = content.split("\n");
        const isReaderQuoteCardPresetLine = createReaderQuoteCardPresetExemption();

        lines.forEach((line, idx) => {
          const lineNum = idx + 1;
          const trimmed = line.trim();
          if (!trimmed) return;

          if (fileName === "reader-gate.css" && lineNum < 580) return;

          if (trimmed.includes("mask-image:") && /#000(?:000)?\b/.test(trimmed)) return;

          if (fileName === "reader-chat.css" && lineNum >= 240 && lineNum <= 265) return;

          if (fileName === "reader.css" && isReaderQuoteCardPresetLine(line)) return;

          const hexMatch = trimmed.match(/#[0-9a-fA-F]{3,8}\b/g);
          if (hexMatch) {
            violations.push(`${fileName}:${lineNum}: ${trimmed}`);
          }
        });
      }

      expect(violations, `业务样式中发现未收敛的裸 HEX 色值：\n${violations.join("\n")}`).toEqual([]);
    });

    it("业务样式中的 rgba 阴影与描边均消费 -rgb 通道变量", () => {
      const violations: string[] = [];

      for (const fileName of AUDITED_STYLES) {
        const fullPath = stylePath(fileName);
        const content = stripCssCommentsKeepLines(readStyleFile(fullPath));
        const lines = content.split("\n");
        const isReaderQuoteCardPresetLine = createReaderQuoteCardPresetExemption();

        lines.forEach((line, idx) => {
          const lineNum = idx + 1;
          const trimmed = line.trim();
          if (!trimmed) return;

          if (fileName === "reader-gate.css" && lineNum < 580) return;

          if (fileName === "reader-chat.css" && trimmed.includes("radial-gradient(circle at")) return;

          if (trimmed.includes("mask-image:")) return;

          if (fileName === "reader.css" && isReaderQuoteCardPresetLine(line)) return;

          const rawRgbMatch = trimmed.match(/rgba?\(\s*\d+(?:\s*,\s*|\s+)\d+(?:\s*,\s*|\s+)\d+/g);
          if (rawRgbMatch) {
            violations.push(`${fileName}:${lineNum}: ${trimmed}`);
          }
        });
      }

      expect(violations, `业务样式中发现未收敛的裸数字 RGBA：\n${violations.join("\n")}`).toEqual([]);
    });

    it("业务样式中 var(--biliscript-primitive-*-rgb, <fallback>) 回退值与 tokens-primitive.css 保持一致", () => {
      const primitiveCss = stripCssComments(readStyleFile("packages/reader/src/styles/tokens-primitive.css"));
      const expectedRgb = new Map<string, string>();
      for (const match of primitiveCss.matchAll(/(--biliscript-primitive-[\w-]+-rgb):\s*([^;]+);/g)) {
        expectedRgb.set(match[1], match[2].trim().replace(/\s+/g, " "));
      }

      const mismatches: string[] = [];
      for (const fileName of AUDITED_STYLES) {
        const content = stripCssCommentsKeepLines(readStyleFile(stylePath(fileName)));
        const lines = content.split("\n");
        lines.forEach((line, idx) => {
          for (const match of line.matchAll(/var\((--biliscript-primitive-[\w-]+-rgb)\s*,\s*([^)]+)\)/g)) {
            const token = match[1];
            const fallback = match[2].trim().replace(/\s+/g, " ");
            const expected = expectedRgb.get(token);
            if (!expected) {
              mismatches.push(`${fileName}:${idx + 1}: 未在 tokens-primitive.css 定义的通道变量 ${token}`);
            } else if (fallback !== expected) {
              mismatches.push(`${fileName}:${idx + 1}: ${token} 回退值为 ${fallback}，应为 ${expected}`);
            }
          }
        });
      }

      expect(mismatches, `发现与 tokens-primitive.css 不一致的 RGB 回退值：\n${mismatches.join("\n")}`).toEqual([]);
    });
  });

  describe("3. 全局字号缩放联动契约（--biliscript-reader-font-scale）", () => {
    it("tokens-primitive.css 与 reader-gate.css 遵守 4px 栅格、圆角与 12px 最小字号契约", () => {
      const primitiveCss = stripCssComments(readStyleFile("packages/reader/src/styles/tokens-primitive.css"));
      const gateCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader-gate.css"));
      const spacing = readStyleFile("packages/reader/src/styles/tokens/spacing.css");
      const steps = [...spacing.matchAll(/--biliscript-primitive-space-(\d+):\s*(\d+)px;/g)];
      expect(steps.map(([, name, px]) => [Number(name), Number(px)])).toEqual(
        [4, 8, 12, 16, 20, 24, 28, 32].map((px) => [px, px])
      );
      expect(primitiveCss).not.toMatch(/--biliscript-primitive-font-size-(?:10|11)\b/);
      expect(primitiveCss).not.toMatch(/--biliscript-primitive-radius-(?:2|6|10|14)\b/);
      expect(gateCss).not.toMatch(/--biliscript-space-(?:6|10|14)\b/);
      expect(gateCss).not.toMatch(/--biliscript-font-size-(?:2xs|xs)\b/);
    });

    it.each(["sm", "base", "md", "lg", "xl"])("语义字阶 %s 同时应用字号缩放和下限补偿", token => {
      const gateCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader-gate.css"));
      const expression = gateCss.match(new RegExp(`--biliscript-font-size-${token}:([^;]+);`))?.[1];
      expect(expression).toContain("var(--biliscript-reader-font-scale)");
      expect(expression).toContain("var(--biliscript-font-floor-offset)");
    });

    it("所有组件级字号令牌均消费可缩放的语义字阶令牌", () => {
      const gateCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader-gate.css"));
      const componentFontTokens = [
        "--btn-font-size",
        "--chip-font-size",
        "--pill-font-size",
        "--chat-input-font-size",
        "--select-trigger-font-size",
        "--select-option-font-size",
        "--select-search-font-size"
      ];

      for (const token of componentFontTokens) {
        const regex = new RegExp(`${token}:\\s*var\\(--biliscript-font-size-[a-z0-9-]+\\);`);
        expect(gateCss, `${token} 必须直接消费 --biliscript-font-size-* 语义字阶`).toMatch(regex);
      }
    });
  });

  describe("4. 四象限主题完整性与无悬空 Token 引用", () => {
    it("reader-gate.css 中引用的所有 Primitive Token 均在 tokens-primitive.css 中存在（零悬空引用）", () => {
      const primitiveCss = stripCssComments(readStyleFile("packages/reader/src/styles/tokens-primitive.css"));
      const gateCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader-gate.css"));

      const primitiveTokens = new Set<string>();
      for (const m of primitiveCss.matchAll(/(--biliscript-primitive-[a-z0-9-]+)\s*:/g)) {
        primitiveTokens.add(m[1]);
      }

      const referencedTokens = new Set<string>();
      for (const m of gateCss.matchAll(/var\((--biliscript-primitive-[a-z0-9-]+)/g)) {
        referencedTokens.add(m[1]);
      }

      const undefinedTokens: string[] = [];
      for (const ref of referencedTokens) {
        if (!primitiveTokens.has(ref)) {
          undefinedTokens.push(ref);
        }
      }

      expect(undefinedTokens, `reader-gate.css 中引用了未在 tokens-primitive.css 中声明的原始 Token：\n${undefinedTokens.join("\n")}`).toEqual([]);
    });

    it("4 象限主题（Flyme / Editorial x Light / Dark）完整覆盖核心色彩与材质语义 Token", () => {
      const gateCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader-gate.css"));
      const rules = gateCss.match(/[^{}]+\{[^}]*\}/g) || [];

      function getQuadrantBlock(targetSelector: string): string {
        const hit = rules.find((r) => {
          const [head, body] = r.split("{");
          const selectors = head.split(",").map((s) => s.trim());
          return selectors.includes(targetSelector) && body.includes("--biliscript-reader-surface:");
        });
        return hit ? hit.split("{")[1] : "";
      }

      const flymeLight = getQuadrantBlock("#biliscript-reading-view");
      const flymeDark = getQuadrantBlock('#biliscript-reading-view[data-theme="dark"]');
      const editorialLight = getQuadrantBlock('#biliscript-reading-view[data-palette="editorial"]');
      const editorialDark = getQuadrantBlock('#biliscript-reading-view[data-theme="dark"][data-palette="editorial"]');

      expect(flymeLight.length, "必须找到 Flyme Light 主题块").toBeGreaterThan(0);
      expect(flymeDark.length, "必须找到 Flyme Dark 主题块").toBeGreaterThan(0);
      expect(editorialLight.length, "必须找到 Editorial Light 主题块").toBeGreaterThan(0);
      expect(editorialDark.length, "必须找到 Editorial Dark 主题块").toBeGreaterThan(0);

      const coreTokens = [
        "--biliscript-reader-surface",
        "--biliscript-reader-surface-2",
        "--biliscript-reader-surface-3",
        "--biliscript-reader-text",
        "--biliscript-reader-muted",
        "--biliscript-reader-faint",
        "--biliscript-reader-disabled-bg",
        "--biliscript-reader-disabled-text",
        "--biliscript-reader-border",
        "--biliscript-reader-accent",
        "--biliscript-reader-card"
      ];

      for (const token of coreTokens) {
        expect(flymeLight, `Flyme Light 缺少 ${token}`).toContain(`${token}:`);
        expect(flymeDark, `Flyme Dark 缺少 ${token}`).toContain(`${token}:`);
        expect(editorialLight, `Editorial Light 缺少 ${token}`).toContain(`${token}:`);
        expect(editorialDark, `Editorial Dark 缺少 ${token}`).toContain(`${token}:`);
      }
    });

    it("reader-gate.css 保留 prefers-reduced-transparency 与 [data-chat-input-glow=\"0\"] 降级；硬编码 backdrop-filter: blur() 样式表须带本地降级", () => {
      const checkReducedTransparencyAndGlow = (
        gateCss: string,
        styleEntries: Array<{ fileName: string; css: string }>
      ): string[] => {
        const violations: string[] = [];
        const strippedGate = stripCssComments(gateCss);

        const mediaIdx = strippedGate.indexOf("@media (prefers-reduced-transparency: reduce)");
        if (mediaIdx === -1) {
          violations.push("reader-gate.css: 缺少 @media (prefers-reduced-transparency: reduce) 降级块");
        } else {
          const open = strippedGate.indexOf("{", mediaIdx);
          let depth = 0;
          let mediaBody = "";
          for (let i = open; i < strippedGate.length; i += 1) {
            if (strippedGate[i] === "{") depth += 1;
            else if (strippedGate[i] === "}") {
              depth -= 1;
              if (depth === 0) {
                mediaBody = strippedGate.slice(open + 1, i);
                break;
              }
            }
          }
          for (const token of [
            "--biliscript-reader-glass-filter",
            "--biliscript-reader-mist-filter",
            "--biliscript-reader-mist-blobs"
          ]) {
            if (!new RegExp(`${token}\\s*:\\s*none\\s*;`).test(mediaBody)) {
              violations.push(`reader-gate.css: prefers-reduced-transparency 未将 ${token} 重置为 none`);
            }
          }
        }

        if (!/\[data-chat-input-glow="0"\]/.test(strippedGate)) {
          violations.push('reader-gate.css: 缺少 [data-chat-input-glow="0"] 降级规则');
        }

        const backdropDeclRe = /(?:^|[\s;{])(?:-webkit-)?backdrop-filter\s*:\s*([^;]+);/g;
        const localPrtRe = /@media[^{]*prefers-reduced-transparency\s*:\s*reduce/;
        for (const { fileName, css } of styleEntries) {
          const stripped = stripCssComments(css);
          const hasHardcodedBlur = [...stripped.matchAll(backdropDeclRe)].some((match) => {
            const value = match[1].trim();
            return !value.startsWith("var(") && /\bblur\s*\(/i.test(value);
          });
          if (hasHardcodedBlur && !localPrtRe.test(stripped)) {
            violations.push(`${fileName}: 声明硬编码 backdrop-filter: blur(...) 但缺少本地 @media (prefers-reduced-transparency: reduce)`);
          }
        }
        return violations;
      };

      const allStyles = listStyleFiles()
        .map((fileName) => ({
          fileName,
          css: readStyleFile(stylePath(fileName))
        }));
      const gateCss = readStyleFile("packages/reader/src/styles/reader-gate.css");

      const errorMessage =
        'Stylesheet declares hardcoded backdrop-filter: blur(...) without @media (prefers-reduced-transparency: reduce), or reader-gate.css dropped filter-token reset / [data-chat-input-glow="0"].';
      expect(
        checkReducedTransparencyAndGlow(gateCss, allStyles),
        errorMessage
      ).toEqual([]);

      expect(
        checkReducedTransparencyAndGlow(
          ":root { color: red; }",
          [
            { fileName: "uses-token.css", css: ".a { backdrop-filter: var(--biliscript-reader-glass-filter, blur(12px)); }" },
            { fileName: "hardcoded-missing-prt.css", css: ".b { backdrop-filter: blur(12px); }" }
          ]
        )
      ).toEqual([
        "reader-gate.css: 缺少 @media (prefers-reduced-transparency: reduce) 降级块",
        'reader-gate.css: 缺少 [data-chat-input-glow="0"] 降级规则',
        "hardcoded-missing-prt.css: 声明硬编码 backdrop-filter: blur(...) 但缺少本地 @media (prefers-reduced-transparency: reduce)"
      ]);
    });
  });

  describe("5. 字体令牌单一事实源与硬编码守卫", () => {
    it("tokens-primitive.css 与 font-tokens.ts 的 sans/serif/mono 字体栈保持严格一致", () => {
      const primitiveCss = stripCssComments(readStyleFile("packages/reader/src/styles/tokens-primitive.css"));
      expect(primitiveCss).toContain(`--biliscript-primitive-font-sans: ${BILISCRIPT_FONT_SANS};`);
      expect(primitiveCss).toContain(`--biliscript-primitive-font-serif: ${BILISCRIPT_FONT_SERIF};`);
      expect(primitiveCss).toContain(`--biliscript-primitive-font-mono: ${BILISCRIPT_FONT_MONO};`);
    });

    it("reader-gate.css 与 github-markdown-theme.css 统一消费字体原语，且移除废弃的 sans-medium", () => {
      const gateCss = stripCssComments(readStyleFile("packages/reader/src/styles/reader-gate.css"));
      expect(gateCss).toContain("--biliscript-reader-font-sans: var(--biliscript-primitive-font-sans);");
      expect(gateCss).toContain("--biliscript-reader-font-serif: var(--biliscript-primitive-font-serif);");
      expect(gateCss).toContain("--biliscript-reader-font-mono: var(--biliscript-primitive-font-mono);");
      expect(gateCss).not.toContain("--biliscript-reader-font-sans-medium");

      const mdThemeCss = stripCssComments(readStyleFile("packages/reader/src/styles/github-markdown-theme.css"));
      expect(mdThemeCss).toContain("--fontStack-monospace: var(--biliscript-reader-font-mono);");
    });

    it("业务样式表不再出现未收口的硬编码 font-family 与废弃 sans-medium", () => {
      const styleFiles = [
        "packages/reader/src/styles/reader.css",
        "packages/reader/src/styles/reader-gate.css",
        "packages/reader/src/styles/reader-chat.css",
        "apps/extension/src/entry/styles/screenshot-overlay.css",
        "packages/reader/src/styles/reader-settings-shell.css",
        "packages/reader/src/styles/reader-settings-rows.css",
        "packages/reader/src/styles/reader-settings-providers.css",
        "apps/extension/src/entry/styles/onboarding.css",
        "apps/extension/src/entry/styles/permission-grant.css",
        "apps/extension/src/entry/styles/player-ai.css",
        "apps/extension/src/entry/styles/playback-rate.css",
        "apps/extension/src/entry/styles/volume-boost.css",
        "packages/reader/src/styles/bilingual-subtitles.css",
        "apps/extension/src/entry/styles/interpret-subtitles.css",
        "apps/extension/src/entry/styles/offline-asr.css",
        "packages/reader/src/styles/custom-select.css",
        "packages/reader/src/styles/toggle-switch.css",
        "packages/reader/src/styles/github-markdown-theme.css"
      ];

      const allowedSpecialValues = new Set([
        "inherit",
        'Georgia, "Times New Roman", serif',
        '"Segoe UI Symbol", "Noto Sans Symbols", "Apple Symbols", sans-serif',
        '"Cambria Math", "STIX Two Math", "Latin Modern Math", math'
      ]);

      const violations: string[] = [];
      for (const file of styleFiles) {
        const css = stripCssCommentsKeepLines(readStyleFile(file));
        const lines = css.split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (line.includes("--biliscript-reader-font-sans-medium")) {
            violations.push(`${file}:${idx + 1} 仍引用已废弃的 --biliscript-reader-font-sans-medium`);
          }
          const match = line.match(/font-family\s*:\s*([^;]+);/);
          if (!match) {
            return;
          }
          const value = match[1].trim();
          const usesFontToken =
            value.startsWith("var(--biliscript-reader-font-") ||
            value.startsWith("var(--biliscript-primitive-font-");
          if (!usesFontToken && !allowedSpecialValues.has(value)) {
            violations.push(`${file}:${idx + 1} 硬编码 font-family: ${value}`);
          }
        });
      }

      expect(violations, `发现未收口的 font-family：\n${violations.join("\n")}`).toEqual([]);
    });
  });
});
