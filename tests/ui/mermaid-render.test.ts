import { beforeEach, describe, expect, it } from "vitest";
import { hydrateMermaidPlaceholders } from "@biliscript/reader/ui/mermaid-render";

function mount(source: string): HTMLElement {
  const block = document.createElement("div");
  block.className = "biliscript-md-mermaid";
  block.dataset.biliscriptMermaid = "pending";
  block.innerHTML = '<pre class="biliscript-md-mermaid-src"><code></code></pre>';
  block.querySelector("code")!.textContent = source;
  document.body.append(block);
  return block;
}

function svg(block: HTMLElement): SVGSVGElement {
  const result = block.querySelector("svg");
  if (!result) throw new Error("图表没有生成 SVG");
  return result;
}

beforeEach(() => document.body.replaceChildren());

describe("hydrateMermaidPlaceholders", () => {
  it("单个跨行流程图占位保留中文、源代码与无障碍说明", async () => {
    const source = "%% 注释\nflowchart LR\n  A[读取字幕] --> B{完成？}";
    const block = mount(source);
    await hydrateMermaidPlaceholders(block);
    expect(block.dataset.biliscriptMermaid).toBe("done");
    expect(block.querySelector("code")?.textContent).toBe(source);
    expect(svg(block).textContent).toContain("读取字幕");
    expect(svg(block).getAttribute("role")).toBe("img");
    expect(svg(block).getAttribute("viewBox")).toBeTruthy();
  });

  it("同源并发和后续缓存命中均独立挂载，图中与 ID 相似的文字保持原样", async () => {
    const source = "graph TD; A[biliscript-mermaid-1]-->B";
    const first = mount(source);
    const second = mount(source);
    await Promise.all([hydrateMermaidPlaceholders(first), hydrateMermaidPlaceholders(second)]);
    const third = mount(source);
    await hydrateMermaidPlaceholders(third);
    const ids = [svg(first).id, svg(second).id, svg(third).id];
    expect(new Set(ids).size).toBe(3);
    expect(ids).not.toContain("");
    expect(svg(third).textContent).toContain("biliscript-mermaid-1");
  });

  it("时序图按阅读器明暗主题换色，同主题及非强制更新保留原节点", async () => {
    const block = mount("sequenceDiagram\n  读者->>助手: 读取字幕\n  助手-->>读者: 返回章节");
    await hydrateMermaidPlaceholders(block, { theme: "flyme" });
    const light = svg(block);
    expect(light.textContent).toContain("返回章节");
    await hydrateMermaidPlaceholders(block, { theme: "flyme", force: true });
    await hydrateMermaidPlaceholders(block, { theme: "dark" });
    expect(svg(block)).toBe(light);
    await hydrateMermaidPlaceholders(block, { theme: "dark", force: true });
    expect(svg(block).getAttribute("style")).not.toEqual(light.getAttribute("style"));
    expect(block.querySelectorAll("svg")).toHaveLength(1);
    expect(block.dataset.biliscriptMermaidTheme).toBe("dark");
  });

  it("不支持的类型、语法错误与空占位互不影响，后续图表可继续渲染", async () => {
    const unsupported = mount('pie title Pets\n  "Dogs" : 3');
    const bad = mount("flowchart TD\n  A[未结束");
    const empty = mount("  ");
    const good = mount("graph TD\n A --> B");
    await hydrateMermaidPlaceholders(document.body);
    expect(unsupported.dataset.biliscriptMermaid).toBe("unsupported");
    expect(unsupported.querySelector(".biliscript-md-mermaid-fallback")?.textContent).toBe("不支持的图表类型，已显示源码");
    expect(bad.dataset.biliscriptMermaid).toBe("error");
    expect(bad.querySelector("code")?.textContent).toContain("未结束");
    expect(bad.querySelector("svg")).toBeNull();
    expect(empty.dataset.biliscriptMermaid).toBe("pending");
    expect(good.dataset.biliscriptMermaid).toBe("done");
    unsupported.querySelector("code")!.textContent = "graph LR; A-->B";
    await hydrateMermaidPlaceholders(unsupported, { theme: "dark", force: true });
    expect(unsupported.dataset.biliscriptMermaid).toBe("done");
    expect(unsupported.querySelector(".biliscript-md-mermaid-fallback")).toBeNull();
  });

  it("源码配置不能开启外链、相对导航或覆盖阅读器主题", async () => {
    const source = 'flowchart LR\n  A[起点] --> B[终点]\n  click A "https://example.org"\n  click B "/details"';
    const block = mount('%%{init: {"securityLevel":"loose","theme":"dark"}}%%\n' + source);
    const reference = mount(source);
    await hydrateMermaidPlaceholders(document.body);
    expect(svg(block).textContent).toContain("终点");
    expect(svg(block).getAttribute("style")).toBe(svg(reference).getAttribute("style"));
    expect(svg(block).querySelector("[href], image, script, foreignObject, [onclick]")).toBeNull();
  });

  it("图表内配置不能放宽 500 条边的上限", async () => {
    const source = '%%{init: {"maxEdges": 9999}}%%\nflowchart TD\n' + "A-->B\n".repeat(501);
    const block = mount(source);
    await hydrateMermaidPlaceholders(block);
    expect(block.dataset.biliscriptMermaid).toBe("error");
    expect(block.querySelector("svg")).toBeNull();
    expect(block.querySelector("code")?.textContent).toBe(source);
  });

  it("过长输入在解析前降级为源码", async () => {
    const block = mount("graph LR\n A[" + "字".repeat(50000) + "]");
    await hydrateMermaidPlaceholders(block);
    expect(block.dataset.biliscriptMermaid).toBe("error");
    expect(block.querySelector("svg")).toBeNull();
    expect(block.querySelector("code")?.textContent).toHaveLength(50013);
  });
});
