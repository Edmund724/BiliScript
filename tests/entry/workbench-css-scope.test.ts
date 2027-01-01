import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const WORKBENCH_CSS = "apps/extension/src/entry/styles/workbench.css";
const SIDE_PANEL_HTML = "apps/extension/public/side-panel.html";

describe("工作台样式与阅读器侧栏隔离", () => {
  it("side-panel 加载 workbench.css 时全局盒模型与 hidden 规则限定在 body.workbench", () => {
    const css = read(WORKBENCH_CSS);
    expect(read(SIDE_PANEL_HTML)).toContain("entry/styles/workbench.css");
    expect(css).toMatch(/body\.workbench \[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
    expect(css).not.toMatch(/^\[hidden\]\s*\{/m);
    expect(css).toMatch(/body\.workbench \*\s*\{\s*box-sizing:/);
    expect(css).not.toMatch(/^\*\s*\{\s*box-sizing:/m);
  });

  it("通用容器 min-height 规则不压缩侧栏最近列表条目", () => {
    const css = read(WORKBENCH_CSS);
    expect(css).not.toMatch(/\.workbench :is\(main, section, aside, div\)/);
    expect(css).toMatch(/\.workbench :is\(main, #detail, #topic-dialog\) :is\(section, aside, div\)\s*\{\s*min-width:\s*0;\s*min-height:\s*0;\s*\}/);
  });
});
