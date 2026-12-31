import { build, type Plugin } from "esbuild";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { mermaidThemePlugin } from "../../scripts/build-mermaid-theme.js";

async function renderThemes(plugins: Plugin[]) {
  const result = await build({
    entryPoints: ["@biliscript/reader/ui/mermaid-render"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "renderer",
    minify: true,
    plugins,
  });
  const script = result.outputFiles[0];
  const { hydrateMermaidPlaceholders } = new Function(`${script.text}\nreturn renderer;`)() as
    typeof import("@biliscript/reader/ui/mermaid-render");
  const { window } = new JSDOM();
  try {
    const root = window.document.body;
    root.innerHTML = `<div data-biliscript-mermaid="pending"><pre class="biliscript-md-mermaid-src"><code>flowchart LR
      A[字幕] --> B[笔记]</code></pre></div>
      <div data-biliscript-mermaid="pending"><pre class="biliscript-md-mermaid-src"><code>sequenceDiagram
      读者->>助手: 读取字幕</code></pre></div>`;
    await hydrateMermaidPlaceholders(root, { theme: "light" });
    const light = root.innerHTML;
    expect(root.querySelectorAll("svg")).toHaveLength(2);
    await hydrateMermaidPlaceholders(root, { theme: "dark", force: true });
    expect(root.querySelectorAll("svg")).toHaveLength(2);
    return { light, dark: root.innerHTML, bytes: script.contents.length };
  } finally {
    window.close();
  }
}

it("内联阅读器主题后图表分块更小，流程图和时序图切换明暗主题的输出保持一致", async () => {
  const original = await renderThemes([]);
  const bundled = await renderThemes([mermaidThemePlugin]);
  expect(bundled.light).toBe(original.light);
  expect(bundled.dark).toBe(original.dark);
  expect(bundled.bytes).toBeLessThan(original.bytes);
});
