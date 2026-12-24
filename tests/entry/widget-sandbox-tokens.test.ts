import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildWidgetSandboxDocument, WIDGET_SANDBOX_CSS, WIDGET_SANDBOX_META_CSP } from "../../apps/extension/src/ui/widget-sandbox-doc.js";
import { WIDGET_SEMANTIC_TOKEN_NAMES } from "../../apps/extension/src/ui/widget-protocol.js";
import {
  SANDBOX_TOKEN_SOURCE_PATHS,
  WIDGET_SANDBOX_TOKENS_PLACEHOLDER,
  buildWidgetSandboxTokensCssFromSources,
  injectWidgetSandboxTokens,
  resolveTokenValueFromCss
} from "../../scripts/build-widget-sandbox-tokens.mjs";

const ROOT = process.cwd();
const TEMPLATE_PATH = resolve(ROOT, "apps/extension/public/entry/widget-sandbox.html");
const STALE_HEXES = ["#008cff", "#27833e", "#cc9626", "#f5a014", "#f3f5f7", "#ebedf0", "#d7dae0", "#14171c", "#4e5359", "#0f1215", "#181b1f", "#333840", "#eaecef", "#abb0b6", "#3d9bff", "#60bc71", "#f16461", "#4285f4", "#9b72cb", "#d96570", "#e04a75", "#669df6", "#fdd663", "#b388ff", "#f28b82"];

function extractInlineStyle(html: string): string {
  const match = html.match(/<style>([\s\S]*?)<\/style>/);
  expect(match, "widget-sandbox.html 必须包含内联 <style>").not.toBeNull();
  return match![1];
}

function readSources() {
  return {
    spacingCss: readFileSync(resolve(ROOT, SANDBOX_TOKEN_SOURCE_PATHS.spacing), "utf8"),
    primitiveCss: readFileSync(resolve(ROOT, SANDBOX_TOKEN_SOURCE_PATHS.primitive), "utf8"),
    gateCss: readFileSync(resolve(ROOT, SANDBOX_TOKEN_SOURCE_PATHS.gate), "utf8")
  };
}

describe("widget-sandbox.html 构建期单源令牌注入", () => {
  it("模板文件不含手写令牌副本、不含过期 HEX、不放宽 CSP", () => {
    const template = readFileSync(TEMPLATE_PATH, "utf8");
    const style = extractInlineStyle(injectWidgetSandboxTokens(template, ROOT));

    expect(template).toContain(`<meta http-equiv="Content-Security-Policy" content="${WIDGET_SANDBOX_META_CSP}">`);
    expect(template).not.toMatch(/https?:\/\//i);
    expect(template).not.toMatch(/<link\b/i);
    expect(extractInlineStyle(template)).toBe(WIDGET_SANDBOX_TOKENS_PLACEHOLDER);
    expect(style).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(style).not.toContain("font-size:13px");
    expect(style).not.toMatch(/border-radius:\s*(?:6|10)px\b/);
    expect(style).toContain("corner-shape:var(--biliscript-corner-shape)");
    expect(style).toContain("@media (prefers-reduced-motion: reduce)");
    expect(style).toContain("@media (forced-colors: active)");
  });

  it("注入结果四象限令牌与 tokens-primitive.css / reader-gate.css 严格一致且无过期 HEX", () => {
    const sources = readSources();
    const template = readFileSync(TEMPLATE_PATH, "utf8");
    const built = injectWidgetSandboxTokens(template, ROOT);
    const style = extractInlineStyle(built);

    expect(built).not.toContain(WIDGET_SANDBOX_TOKENS_PLACEHOLDER);
    expect(built).not.toMatch(/https?:\/\//i);
    expect(style).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    for (const staleHex of STALE_HEXES) {
      expect(style.toLowerCase()).not.toContain(staleHex);
    }

    for (const token of WIDGET_SEMANTIC_TOKEN_NAMES) {
      expect(style, `缺少沙盒语义令牌 ${token}`).toContain(`${token}:`);
    }

    const expectedFromSingleSource = (primitiveVar: string) =>
      resolveTokenValueFromCss(sources.primitiveCss, primitiveVar);

    expect(resolveTokenValueFromCss(style, "--primary")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-blue-500")
    );
    expect(resolveTokenValueFromCss(style, "--success")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-green-500")
    );
    expect(resolveTokenValueFromCss(style, "--warning")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-amber-600")
    );
    expect(resolveTokenValueFromCss(style, "--error")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-red-500")
    );
    expect(resolveTokenValueFromCss(style, "--primary", ":root[data-theme='dark']")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-blue-400")
    );
    expect(resolveTokenValueFromCss(style, "--success", ":root[data-theme='dark']")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-green-400")
    );
    expect(resolveTokenValueFromCss(style, "--warning", ":root[data-theme='dark']")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-amber-500")
    );
    expect(resolveTokenValueFromCss(style, "--primary", ":root[data-palette='editorial']")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-terracotta-500")
    );
    expect(resolveTokenValueFromCss(style, "--success", ":root[data-palette='editorial']")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-sage-600")
    );
    expect(resolveTokenValueFromCss(style, "--primary", ":root[data-theme='dark'][data-palette='editorial']")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-terracotta-400")
    );
    expect(resolveTokenValueFromCss(style, "--success", ":root[data-theme='dark'][data-palette='editorial']")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-sage-400")
    );
    expect(resolveTokenValueFromCss(style, "--error", ":root[data-theme='dark'][data-palette='editorial']")).toBe(
      expectedFromSingleSource("--biliscript-primitive-color-editorial-red-400")
    );
    expect(style).toContain("@supports not (corner-shape: superellipse(1.25))");
  });

  it("源令牌发生变化时注入输出自动跟随，无静态硬编码缓存", () => {
    const sources = readSources();
    const mutatedPrimitive = sources.primitiveCss.replace(
      "--biliscript-primitive-color-blue-500: oklch(0.544 0.186 256);",
      "--biliscript-primitive-color-blue-500: oklch(0.511 0.177 250);"
    );
    expect(mutatedPrimitive).not.toBe(sources.primitiveCss);

    const tokenCss = buildWidgetSandboxTokensCssFromSources({
      ...sources,
      primitiveCss: mutatedPrimitive
    });
    expect(tokenCss).toContain("oklch(0.511 0.177 250)");
    expect(tokenCss).not.toContain("oklch(0.544 0.186 256)");
  });

  it("沙盒圆角与字阶严格落在 4px 栅格与 12–20px 规范内，并覆盖双无障碍回退", () => {
    const built = injectWidgetSandboxTokens(readFileSync(TEMPLATE_PATH, "utf8"), ROOT);
    const style = extractInlineStyle(built);

    for (const match of style.matchAll(/border-radius:\s*([^;}]+)/g)) {
      const value = match[1].trim();
      expect(value, `非法的裸写 border-radius: ${value}`).toMatch(/^var\(--biliscript-radius-(?:xs|sm|md|lg|pill|circle)\)$/);
    }

    for (const name of ["--biliscript-radius-xs", "--biliscript-radius-sm", "--biliscript-radius-md", "--biliscript-radius-lg"]) {
      const px = Number.parseFloat(resolveTokenValueFromCss(style, name) ?? "");
      expect(Number.isFinite(px) && px % 4 === 0, `${name} 应为 4px 倍数，实际 ${px}`).toBe(true);
    }

    for (const match of style.matchAll(/font-size:\s*([^;}]+)/g)) {
      const value = match[1].trim();
      expect(value, `非法的 font-size: ${value}`).toMatch(/^var\(--biliscript-primitive-font-size-(?:12|14|16|18|20)\)$/);
    }

    expect(style).toContain("corner-shape:var(--biliscript-corner-shape)");
    expect(style).toContain("@media (prefers-reduced-motion: reduce)");
    expect(style).toContain("@media (forced-colors: active)");
  });

  it("Firefox srcdoc 与内存注入后的 Chromium 文档逐字一致", () => {
    const html = injectWidgetSandboxTokens(readFileSync(TEMPLATE_PATH, "utf8"), ROOT).trim();
    expect(WIDGET_SANDBOX_CSS).toBe(extractInlineStyle(html));
    expect(buildWidgetSandboxDocument()).toBe(html);
  });

  it("Editorial 深色恢复与 Flyme 深色相同、但被 Editorial 浅色覆盖的值", () => {
    const sources = readSources();
    const css = buildWidgetSandboxTokensCssFromSources({
      ...sources,
      gateCss: sources.gateCss.replace(
        "--biliscript-reader-accent: var(--biliscript-primitive-color-terracotta-400)",
        "--biliscript-reader-accent: var(--biliscript-primitive-color-blue-400)"
      )
    });
    const dark = resolveTokenValueFromCss(css, "--primary", ":root[data-theme='dark']");
    expect(resolveTokenValueFromCss(css, "--primary", ":root[data-theme='dark'][data-palette='editorial']")).toBe(dark);
  });

  it("按顺序合并同选择器的声明，跳过已命中变量的嵌套回退", () => {
    const sources = readSources();
    const css = buildWidgetSandboxTokensCssFromSources({
      ...sources,
      gateCss: sources.gateCss + `#biliscript-reading-view {
        --biliscript-reader-accent: var(--missing, var(--tone, rgb(0 0 0)));
        --tone: var(--biliscript-primitive-color-white, oklch(0 0 0));
      }`
    });
    expect(resolveTokenValueFromCss(css, "--primary")).toBe("oklch(1 0 0)");
  });

  it("强制颜色下系统色优先于主题消息设置的行内变量", () => {
    const css = extractInlineStyle(injectWidgetSandboxTokens(readFileSync(TEMPLATE_PATH, "utf8"), ROOT));
    const overrides = css.match(/@media \(forced-colors: active\)\{:[^{]+\{([^}]+)\}/)?.[1];
    expect(overrides).toContain("--primary:Highlight!important");
    expect(overrides).toContain("--muted-foreground:GrayText!important");
    expect(overrides?.split(";").every((declaration) => declaration.endsWith("!important"))).toBe(true);
  });
});
