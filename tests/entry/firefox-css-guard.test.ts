import { describe, expect, it } from "vitest";
import { listStyleFiles, normalizeCss, readStyleFile, stylePath, stripCssComments } from "./css-token-test-utils.js";

const MOZ_SUPPORTS_HEADER = "@supports (-moz-appearance: none)";
const OVERLAY = "packages/reader/src/styles/components/overlay-scrollbar.css";

function readStyle(fileName: string): string {
  return stripCssComments(readStyleFile(fileName === OVERLAY ? OVERLAY : stylePath(fileName)));
}

function findCrossBrowserScrollbarProps(fileName: string) {
  const declarations: { fileName: string; selector: string; declaration: string }[] = [];
  const scopeStack: string[] = [];
  let pending = "";

  for (const ch of readStyle(fileName)) {
    if (ch === "{") {
      scopeStack.push(pending.trim());
      pending = "";
      continue;
    }
    if (ch === "}" || ch === ";") {
      if (/\bscrollbar-(?:width|color)\s*:/.test(pending) && !scopeStack.includes(MOZ_SUPPORTS_HEADER)) {
        declarations.push({
          fileName,
          selector: normalizeCss(scopeStack.at(-1) ?? ""),
          declaration: normalizeCss(pending.trim())
        });
      }
      if (ch === "}") scopeStack.pop();
      pending = "";
      continue;
    }
    pending += ch;
  }

  return declarations;
}

describe("Firefox CSS 渐进适配守卫", () => {
  it("Firefox 特性查询外仅允许悬浮滚动条组件隐藏已接管区域和输入背景层的原生条", () => {
    expect([...listStyleFiles(), OVERLAY].flatMap(findCrossBrowserScrollbarProps)).toEqual([{
      fileName: OVERLAY,
      selector: "[data-biliscript-scrollarea], #biliscript-reading-view .chat-input-backdrop",
      declaration: "scrollbar-width: none !important"
    }]);
  });

  it("阅读器与播放器复用悬浮滚动条", () => {
    expect(readStyle("reader-gate.css")).toContain("components/overlay-scrollbar.css");
    expect(readStyle("player-ai.css")).toContain("components/overlay-scrollbar.css");
  });

  it("range 滑块样式表均补齐 ::-moz-range-track 与 ::-moz-range-thumb", () => {
    const sliderFiles = [
      "reader-settings-rows.css",
      "reader-chat.css",
      "player-ai.css",
      "playback-rate.css",
      "volume-boost.css"
    ];

    const missing = sliderFiles.filter((file) => {
      const css = readStyle(file);
      return !css.includes("::-moz-range-track") || !css.includes("::-moz-range-thumb");
    });

    expect(missing).toEqual([]);
  });
});
