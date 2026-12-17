import { describe, expect, it } from "vitest";
import { listStyleFiles, readStyleFile, stylePath, stripCssComments } from "./css-token-test-utils.js";

const MOZ_SUPPORTS_HEADER = "@supports (-moz-appearance: none)";
const OVERLAY = "packages/reader/src/styles/components/overlay-scrollbar.css";

function readStyle(fileName: string): string {
  return stripCssComments(readStyleFile(fileName === OVERLAY ? OVERLAY : stylePath(fileName)));
}

function findUnscopedScrollbarProps(fileName: string): string[] {
  const css = readStyle(fileName);
  const violations: string[] = [];
  const scopeStack: boolean[] = [];
  let pendingHeader = "";
  let i = 0;

  while (i < css.length) {
    const ch = css[i];
    if (ch === "{") {
      const parentInMoz = scopeStack.length > 0 && scopeStack[scopeStack.length - 1];
      const isMozBlock = pendingHeader.trim() === MOZ_SUPPORTS_HEADER;
      scopeStack.push(parentInMoz || isMozBlock);
      pendingHeader = "";
      i += 1;
      continue;
    }
    if (ch === "}") {
      const inMoz = scopeStack[scopeStack.length - 1] ?? false;
      if (!inMoz && /\bscrollbar-(?:width|color)\s*:/.test(pendingHeader)) {
        violations.push(`${fileName}: ${pendingHeader.trim()}`);
      }
      scopeStack.pop();
      pendingHeader = "";
      i += 1;
      continue;
    }
    if (ch === ";") {
      const inMoz = scopeStack[scopeStack.length - 1] ?? false;
      if (!inMoz && /\bscrollbar-(?:width|color)\s*:/.test(pendingHeader)) {
        violations.push(`${fileName}: ${pendingHeader.trim()}`);
      }
      pendingHeader = "";
      i += 1;
      continue;
    }
    pendingHeader += ch;
    i += 1;
  }

  return violations;
}

function collectAllUnscopedScrollbarProps(): string[] {
  return [...listStyleFiles(), OVERLAY].flatMap(findUnscopedScrollbarProps);
}

describe("Firefox CSS 渐进适配守卫", () => {
  it("所有样式表中 scrollbar-width 与 scrollbar-color 仅允许出现在 @supports (-moz-appearance: none) 块内", () => {
    expect(collectAllUnscopedScrollbarProps()).toEqual([]);
  });

  it("阅读器与播放器复用悬浮滚动条，Firefox 只隐藏已接管区域的原生条", () => {
    expect(readStyle("reader-gate.css")).toContain("components/overlay-scrollbar.css");
    expect(readStyle("player-ai.css")).toContain("components/overlay-scrollbar.css");
    expect(readStyle(OVERLAY)).toMatch(/\[data-biliscript-scrollarea\][^{]*\{\s*scrollbar-width:\s*none/);
  });

  it("range 滑块样式表均补齐 ::-moz-range-track 与 ::-moz-range-thumb", () => {
    const sliderFiles = [
      "reader-settings-rows.css",
      "reader-chat.css",
      "player-ai.css",
      "playback-rate.css"
    ];

    const missing = sliderFiles.filter((file) => {
      const css = readStyle(file);
      return !css.includes("::-moz-range-track") || !css.includes("::-moz-range-thumb");
    });

    expect(missing).toEqual([]);
  });
});
