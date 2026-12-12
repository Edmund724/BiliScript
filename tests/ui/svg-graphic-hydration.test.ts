import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMessages, STATIC_SVG_GUIDANCE_PROMPT } from "../../apps/extension/src/ai/context.js";
import { speechTextFromElement } from "../../apps/extension/src/chat/chat-speech.js";
import { createChatStreamRenderer } from "../../apps/extension/src/chat/chat-stream-render.js";
import { appendChatHistory, resetChatSessionStateForTests } from "../../apps/extension/src/chat/chat-state.js";
import { createConversationReplay } from "../../apps/extension/src/chat/replay.js";
import { DEFAULT_AI_SYSTEM_PROMPT } from "../../apps/extension/src/core/default-prompts.js";
import {
  createMarkdownStreamSession,
  hydrateMarkdownContent,
  renderMarkdown,
  SVG_BLOCK_ATTR,
  SVG_SOURCE_SELECTOR
} from "../../apps/extension/src/ui/markdown.js";
import { resetModuleState } from "../setup.js";
import { createDetachedRealm, type DetachedRealm } from "../helpers/detached-realm.js";

class IOStub {
  static instances: IOStub[] = [];
  readonly targets = new Set<Element>();
  disconnected = false;
  constructor(private readonly cb: IntersectionObserverCallback) {
    IOStub.instances.push(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    this.disconnected = true;
    this.targets.clear();
  }
  trigger(target: Element, isIntersecting: boolean): void {
    this.cb([{ target, isIntersecting } as IntersectionObserverEntry], this as never);
  }
}

function setRect(block: Element, top: number): void {
  block.getBoundingClientRect = () =>
    ({
      top,
      bottom: top + 120,
      left: 0,
      right: 320,
      width: 320,
      height: 120,
      x: 0,
      y: top,
      toJSON: () => ({})
    }) as DOMRect;
}

let realm: DetachedRealm | null = null;

beforeEach(() => {
  resetModuleState();
  resetChatSessionStateForTests();
  document.body.innerHTML = "";
  IOStub.instances.length = 0;
  vi.stubGlobal("IntersectionObserver", IOStub);
});

afterEach(() => {
  realm?.close();
  realm = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("静态 svg 围栏流式骨架态与视口可见性门控", () => {
  it("未闭合 svg 围栏仅渲染紧凑加载骨架态，不泄漏尖括号源码且不提前挂载 svg", () => {
    const stableEl = document.createElement("div");
    const tailEl = document.createElement("div");
    document.body.append(stableEl, tailEl);
    const session = createMarkdownStreamSession(stableEl, tailEl);

    session.flush("先看几何示意：\n\n```svg\n<svg viewBox=\"0 0 200 100\"><rect x=\"0\" y=\"0\"");

    expect(stableEl.textContent).toBe("先看几何示意：");
    const skeletonCard = tailEl.querySelector(".biliscript-md-svg");
    expect(skeletonCard).not.toBeNull();
    expect(skeletonCard?.getAttribute(SVG_BLOCK_ATTR)).toBe("streaming");
    expect(skeletonCard?.getAttribute("data-streaming-open")).toBe("true");
    expect(skeletonCard?.querySelector(".biliscript-md-graphic-skeleton")).not.toBeNull();
    expect(skeletonCard?.querySelector("svg")).toBeNull();
    expect(skeletonCard?.querySelector("pre")).toBeNull();
    expect(tailEl.textContent).not.toContain("<svg");
    expect(tailEl.textContent).not.toContain("<rect");
  });

  it("闭合后滚入视口才水合，屏外占位块在相交前不解析渲染", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown("```SVG\n<svg viewBox=\"0 0 120 60\"><circle cx=\"30\" cy=\"30\" r=\"20\"/></svg>\n```");
    document.body.appendChild(root);

    const block = root.querySelector(".biliscript-md-svg")!;
    setRect(block, window.innerHeight + 600);
    hydrateMarkdownContent(root);

    expect(block.getAttribute(SVG_BLOCK_ATTR)).toBe("pending");
    expect(block.querySelector(".biliscript-md-svg-stage")).toBeNull();
    expect(root.querySelector(".biliscript-md-code")).toBeNull();
    expect(IOStub.instances).toHaveLength(1);
    expect(IOStub.instances[0]?.targets.has(block)).toBe(true);

    IOStub.instances[0]?.trigger(block, false);
    expect(block.getAttribute(SVG_BLOCK_ATTR)).toBe("pending");
    expect(block.querySelector("svg")).toBeNull();

    IOStub.instances[0]?.trigger(block, true);
    expect(block.getAttribute(SVG_BLOCK_ATTR)).toBe("done");
    expect(IOStub.instances[0]?.targets.has(block)).toBe(false);
    expect(block.querySelector(".biliscript-md-svg-stage svg circle")).not.toBeNull();
    expect(block.querySelector(".biliscript-md-graphic-tools")).not.toBeNull();
  });

  it("流式闭合落入稳定区后在视口内直接水合为内联矢量图", () => {
    const stableEl = document.createElement("div");
    const tailEl = document.createElement("div");
    document.body.append(stableEl, tailEl);
    vi.stubGlobal("IntersectionObserver", undefined);

    const session = createMarkdownStreamSession(stableEl, tailEl);
    session.flush("说明\n\n```svg\n<svg viewBox=\"0 0 100 50\"><line x1=\"0\" y1=\"25\" x2=\"100\" y2=\"25\" stroke=\"currentColor\"/></svg>\n```\n\n结语");

    const block = stableEl.querySelector(".biliscript-md-svg")!;
    expect(block.getAttribute(SVG_BLOCK_ATTR)).toBe("done");
    expect(block.querySelector(".biliscript-md-svg-stage svg line")).not.toBeNull();
    expect(tailEl.textContent).toContain("结语");
  });
});

describe("SVG 1.1 白名单清洗、多图 ID 与 CSSOM 样式前缀隔离", () => {
  it("剥离脚本、foreignObject、外部图像/链接、事件属性与视口高度，保留安全图形与补齐 viewBox", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const maliciousSvg = [
      "<svg width=\"320\" height=\"180\" onload=\"alert(1)\" style=\"height: 100vh; fill: var(--primary); background-image: url(https://evil.example/p.png)\">",
      "  <title>安全标题</title>",
      "  <script>alert('xss')</script>",
      "  <foreignObject width=\"100\" height=\"100\"><body xmlns=\"http://www.w3.org/1999/xhtml\"><img src=\"x\" onerror=\"alert(2)\"/></body></foreignObject>",
      "  <image href=\"https://evil.example/track.png\" width=\"10\" height=\"10\"/>",
      "  <a href=\"javascript:alert(3)\"><rect width=\"10\" height=\"10\"/></a>",
      "  <use xlink:href=\"https://evil.example/ext.svg#pwn\"/>",
      "  <rect x=\"10\" y=\"10\" width=\"80\" height=\"40\" fill=\"url(https://evil.example/g.svg#x)\" mask=\"image-set('https://evil.example/m.png' 1x)\" stroke=\"var(--border)\" onclick=\"alert(4)\" onmouseover=\"alert(5)\"/>",
      "  <style>",
      "    rect { --u: \\75rl(https://evil.example/p.png); mask: image-set(\"https://evil.example/track.png\" 1x); filter: cross-fade(50% url(#a), url(#b)); fill: var(--foreground); }",
      "  </style>",
      "  <circle cx=\"60\" cy=\"60\" r=\"15\" fill=\"currentColor\"/>",
      "</svg>"
    ].join("\n");

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(`\`\`\`svg\n${maliciousSvg}\n\`\`\``);
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const block = root.querySelector(".biliscript-md-svg")!;
    expect(block.getAttribute(SVG_BLOCK_ATTR)).toBe("done");
    const svg = block.querySelector(".biliscript-md-svg-stage svg")!;
    expect(svg).not.toBeNull();
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svg.getAttribute("viewBox")).toBe("0 0 320 180");
    expect(svg.getAttribute("onload")).toBeNull();
    expect(svg.querySelector("script")).toBeNull();
    expect(svg.querySelector("foreignObject")).toBeNull();
    expect(svg.querySelector("image")).toBeNull();
    expect(svg.querySelector("a")).toBeNull();
    expect(svg.querySelector("use")?.getAttribute("href")).toBeNull();

    const rect = svg.querySelector("rect")!;
    expect(rect.getAttribute("onclick")).toBeNull();
    expect(rect.getAttribute("onmouseover")).toBeNull();
    expect(rect.getAttribute("fill")).toBeNull();
    expect(rect.getAttribute("mask")).toBeNull();
    expect(rect.getAttribute("stroke")).toBe("var(--border)");

    const embeddedStyle = svg.querySelector("style")?.textContent ?? "";
    expect(embeddedStyle).toContain("fill:var(--foreground)");
    expect(embeddedStyle).not.toContain("image-set");
    expect(embeddedStyle).not.toContain("cross-fade");
    expect(embeddedStyle).not.toContain("--u");
    expect(embeddedStyle).not.toContain("75rl");
    expect(embeddedStyle).not.toContain("evil.example");

    const svgStyle = svg.getAttribute("style") ?? "";
    expect(svgStyle).toContain("fill:var(--primary)");
    expect(svgStyle).not.toContain("100vh");
    expect(svgStyle).not.toContain("evil.example");
    expect(svg.querySelector("title")?.textContent).toBe("安全标题");
    expect(svg.querySelector("circle")?.getAttribute("fill")).toBe("currentColor");
  });

  it("同页多张 svg 含冲突内部 ID 与内嵌 style 时互不串扰，并经 CSSOM 剥离 @import 且加根前缀", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const makeDiagram = (label: string) => [
      "<svg id=\"diagram\" viewBox=\"0 0 200 100\" aria-labelledby=\"titleId\">",
      "  <title id=\"titleId\">" + label + "</title>",
      "  <style>",
      "    @import url(\"https://evil.example/bad.css\");",
      "    .lbl { fill: var(--foreground); background: url(https://evil.example/bg.png); }",
      "    #box { stroke: url(#grad1); }",
      "    svg { color: var(--foreground); }",
      "  </style>",
      "  <defs>",
      "    <linearGradient id=\"grad1\"><stop offset=\"0%\" stop-color=\"var(--primary)\"/></linearGradient>",
      "    <clipPath id=\"clip1\"><rect width=\"100\" height=\"100\"/></clipPath>",
      "    <marker id=\"arrow\" markerWidth=\"6\" markerHeight=\"6\" refX=\"3\" refY=\"3\"><path d=\"M0,0 L6,3 L0,6 Z\"/></marker>",
      "    <g id=\"badge\"><circle r=\"4\"/></g>",
      "  </defs>",
      "  <rect id=\"box\" width=\"80\" height=\"40\" fill=\"url(#grad1)\" clip-path=\"url(#clip1)\"/>",
      "  <line x1=\"0\" y1=\"50\" x2=\"120\" y2=\"50\" marker-end=\"url(#arrow)\"/>",
      "  <use xlink:href=\"#badge\" x=\"10\" y=\"10\"/>",
      "  <text class=\"lbl\" x=\"10\" y=\"80\">" + label + "</text>",
      "</svg>"
    ].join("\n");

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(`\`\`\`svg\n${makeDiagram("图一")}\n\`\`\`\n\n\`\`\`svg\n${makeDiagram("图二")}\n\`\`\``);
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const svgs = Array.from(root.querySelectorAll(".biliscript-md-svg-stage svg"));
    expect(svgs).toHaveLength(2);
    const id1 = svgs[0]!.getAttribute("id")!;
    const id2 = svgs[1]!.getAttribute("id")!;
    expect(id1).toMatch(/^biliscript-svg-\d+$/);
    expect(id2).toMatch(/^biliscript-svg-\d+$/);
    expect(id1).not.toBe(id2);

    const grad1A = svgs[0]!.querySelector("linearGradient")!.getAttribute("id")!;
    const grad1B = svgs[1]!.querySelector("linearGradient")!.getAttribute("id")!;
    expect(grad1A).toBe(`${id1}-grad1`);
    expect(grad1B).toBe(`${id2}-grad1`);

    expect(svgs[0]!.querySelector("rect[id]")!.getAttribute("id")).toBe(`${id1}-box`);
    expect(svgs[0]!.querySelector("rect[id]")!.getAttribute("fill")).toBe(`url(#${id1}-grad1)`);
    expect(svgs[0]!.querySelector("rect[id]")!.getAttribute("clip-path")).toBe(`url(#${id1}-clip1)`);
    expect(svgs[0]!.querySelector("line")!.getAttribute("marker-end")).toBe(`url(#${id1}-arrow)`);
    expect(svgs[0]!.querySelector("use")!.getAttribute("href")).toBe(`#${id1}-badge`);
    expect(svgs[0]!.getAttribute("aria-labelledby")).toBe(`${id1}-titleId`);

    expect(svgs[1]!.querySelector("rect[id]")!.getAttribute("fill")).toBe(`url(#${id2}-grad1)`);
    expect(svgs[1]!.querySelector("use")!.getAttribute("href")).toBe(`#${id2}-badge`);

    const style1 = svgs[0]!.querySelector("style")!.textContent ?? "";
    const style2 = svgs[1]!.querySelector("style")!.textContent ?? "";
    expect(style1).not.toContain("@import");
    expect(style1).not.toContain("evil.example");
    expect(style1).toContain(`#${id1} .lbl`);
    expect(style1).toContain(`#${id1} #${id1}-box`);
    expect(style1).toContain(`url(#${id1}-grad1)`);
    expect(style1).toContain(`#${id1}{color:var(--foreground)}`);
    expect(style2).toContain(`#${id2} .lbl`);
    expect(style2).toContain(`#${id2} #${id2}-box`);
    expect(style2).not.toContain(id1);
  });

  it("畸形 XML、空围栏与非 svg 根节点平稳回退源码块且不阻塞后续合法图表", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```svg",
      "<svg viewBox=\"0 0 100 100\"><rect width=\"50\"",
      "```",
      "",
      "```svg",
      "<div>not an svg</div>",
      "```",
      "",
      "```svg",
      "   ",
      "```",
      "",
      "```svg",
      "<svg viewBox=\"0 0 60 60\"><circle cx=\"30\" cy=\"30\" r=\"20\"/></svg>",
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const blocks = Array.from(root.querySelectorAll(".biliscript-md-svg"));
    expect(blocks).toHaveLength(4);

    expect(blocks[0]!.getAttribute(SVG_BLOCK_ATTR)).toBe("error");
    expect(blocks[0]!.querySelector(".biliscript-md-svg-fallback")?.textContent).toContain("SVG 渲染失败");
    expect(blocks[0]!.querySelector(`${SVG_SOURCE_SELECTOR} code`)?.textContent).toContain("<rect width=\"50\"");
    expect(blocks[0]!.querySelector(".biliscript-md-graphic-toggle")).toBeNull();
    expect(blocks[0]!.querySelector<HTMLButtonElement>(".biliscript-md-graphic-copy")).not.toBeNull();
    expect(blocks[0]!.querySelector<HTMLButtonElement>(".biliscript-md-graphic-expand")).toBeNull();

    expect(blocks[1]!.getAttribute(SVG_BLOCK_ATTR)).toBe("error");
    expect(blocks[1]!.querySelector(".biliscript-md-svg-stage")).toBeNull();

    expect(blocks[2]!.getAttribute(SVG_BLOCK_ATTR)).toBe("error");
    expect(blocks[2]!.querySelector(".biliscript-md-svg-fallback")?.textContent).toContain("SVG 渲染失败");
    expect(blocks[2]!.querySelector(".biliscript-md-graphic-toggle")).toBeNull();

    expect(blocks[3]!.getAttribute(SVG_BLOCK_ATTR)).toBe("done");
    expect(blocks[3]!.querySelector(".biliscript-md-svg-stage svg circle")).not.toBeNull();
  });
});

describe("一键复制、朗读过滤与独立窗口跨文档行为", () => {
  it("工具栏位于图形阶段外侧并提供复制与展开按钮，朗读提取自动跳过图形外壳与源码", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true
    });

    const svgSource = "<svg viewBox=\"0 0 80 40\"><rect width=\"80\" height=\"40\"/></svg>";
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(`前文说明\n\n\`\`\`svg\n${svgSource}\n\`\`\`\n\n后文总结`);
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const block = root.querySelector(".biliscript-md-svg")!;
    const stage = block.querySelector(".biliscript-md-svg-stage")!;
    const tools = block.querySelector(".biliscript-md-graphic-tools")!;
    const copyBtn = block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-copy")!;
    const expandBtn = block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-expand")!;

    expect(block.querySelector(".biliscript-md-graphic-toggle")).toBeNull();
    expect(block.firstElementChild).toBe(tools);
    expect(stage.contains(tools)).toBe(false);
    expect(expandBtn.getAttribute("aria-label")).toBe("展开矢量图");

    copyBtn.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`${svgSource}\n`));

    const spoken = speechTextFromElement(root);
    expect(spoken).toContain("前文说明");
    expect(spoken).toContain("后文总结");
    expect(spoken).not.toContain("viewBox");
    expect(spoken).not.toContain("展开矢量图");
    expect(spoken).not.toContain("代码块，已跳过");
  });

  it("挂载后按内容包围盒自动裁切多余 viewBox 留白并同步数值宽高，且不越过原 viewBox 裁切边界", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const origGetBBox = (SVGElement.prototype as unknown as { getBBox?: () => DOMRect }).getBBox;
    const bboxes = [
      { x: 40, y: 70, width: 560, height: 150 } as DOMRect,
      { x: -20, y: 10, width: 440, height: 160 } as DOMRect,
      { x: 6, y: 6, width: 188, height: 88 } as DOMRect
    ];
    let callIdx = 0;
    Object.defineProperty(SVGElement.prototype, "getBBox", {
      configurable: true,
      value: vi.fn(() => bboxes[callIdx++] ?? { x: 0, y: 0, width: 0, height: 0 })
    });

    try {
      const root = document.createElement("div");
      root.innerHTML = renderMarkdown([
        "```svg",
        "<svg viewBox=\"0 0 640 300\" width=\"640\" height=\"300\"><rect x=\"40\" y=\"70\" width=\"560\" height=\"150\"/></svg>",
        "```",
        "",
        "```svg",
        "<svg viewBox=\"0 0 400 240\"><rect x=\"-20\" y=\"10\" width=\"440\" height=\"160\"/></svg>",
        "```",
        "",
        "```svg",
        "<svg viewBox=\"0 0 200 100\"><rect x=\"6\" y=\"6\" width=\"188\" height=\"88\"/></svg>",
        "```"
      ].join("\n"));
      document.body.appendChild(root);
      hydrateMarkdownContent(root);

      const svgs = Array.from(root.querySelectorAll(".biliscript-md-svg-stage svg"));
      expect(svgs).toHaveLength(3);

      expect(svgs[0]!.getAttribute("viewBox")).toBe("26 56 588 178");
      expect(svgs[0]!.getAttribute("width")).toBe("588");
      expect(svgs[0]!.getAttribute("height")).toBe("178");

      expect(svgs[1]!.getAttribute("viewBox")).toBe("0 0 400 181");

      expect(svgs[2]!.getAttribute("viewBox")).toBe("0 0 200 100");
    } finally {
      if (origGetBBox) {
        Object.defineProperty(SVGElement.prototype, "getBBox", {
          configurable: true,
          value: origGetBBox
        });
      } else {
        Reflect.deleteProperty(SVGElement.prototype, "getBBox");
      }
    }
  });

  it("点击展开按钮以原生模态弹层放大查看，独立重映射内部 ID 且关闭后归还焦点", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const showModal = vi.fn();
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.dispatchEvent(new Event("close"));
    });
    HTMLDialogElement.prototype.showModal = showModal;
    HTMLDialogElement.prototype.close = close;

    try {
      const view = document.createElement("div");
      view.id = "biliscript-reading-view";
      const root = document.createElement("div");
      view.appendChild(root);
      document.body.appendChild(view);

      const diagram = [
        "<svg viewBox=\"0 0 640 300\" width=\"640\" height=\"300\">",
        "  <defs><marker id=\"arrow\" markerWidth=\"6\" markerHeight=\"6\" refX=\"3\" refY=\"3\"><path d=\"M0,0 L6,3 L0,6 Z\"/></marker></defs>",
        "  <line x1=\"10\" y1=\"20\" x2=\"120\" y2=\"20\" marker-end=\"url(#arrow)\"/>",
        "</svg>"
      ].join("\n");
      root.innerHTML = renderMarkdown(`\`\`\`svg\n${diagram}\n\`\`\``);
      hydrateMarkdownContent(root);

      const inlineSvg = root.querySelector<SVGSVGElement>(".biliscript-md-svg-stage svg")!;
      inlineSvg.setAttribute("viewBox", "16 12 120 24");
      const expandBtn = root.querySelector<HTMLButtonElement>(".biliscript-md-graphic-expand")!;
      const focusSpy = vi.spyOn(expandBtn, "focus");

      expandBtn.click();

      const dialog = view.querySelector<HTMLDialogElement>("dialog.biliscript-md-svg-dialog");
      expect(dialog).not.toBeNull();
      expect(dialog?.getAttribute("closedby")).toBe("any");
      expect(dialog?.getAttribute("aria-labelledby")).toBeTruthy();
      expect(showModal).toHaveBeenCalledOnce();

      const dialogSvg = dialog?.querySelector<SVGSVGElement>(".biliscript-md-svg-dialog-stage svg");
      expect(dialogSvg).not.toBeNull();
      expect(dialogSvg?.getAttribute("id")).not.toBe(inlineSvg.getAttribute("id"));
      expect(dialogSvg?.querySelector("marker")?.getAttribute("id")).not.toBe(
        inlineSvg.querySelector("marker")?.getAttribute("id")
      );
      expect(dialogSvg?.getAttribute("viewBox")).toBe("16 12 120 24");
      expect(dialogSvg?.getAttribute("width")).toBeNull();
      expect(dialogSvg?.getAttribute("height")).toBeNull();

      dialog?.querySelector<HTMLButtonElement>(".biliscript-md-svg-dialog-close")!.click();
      expect(close).toHaveBeenCalledOnce();
      expect(view.querySelector("dialog.biliscript-md-svg-dialog")).toBeNull();
      expect(focusSpy).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    }
  });

  it("独立窗口跨 Realm 下使用目标文档创建 SVG 与工具栏，宿主归位时断开观察器防泄漏", async () => {
    realm = createDetachedRealm({ innerHeight: 500 });
    const activeHost = await import("../../apps/extension/src/shared/active-host.js");
    const lazySvg = await import("../../apps/extension/src/ui/lazy-svg.js");

    const disconnectSpy = vi.fn();
    const observeSpy = vi.fn();
    class DetachedIO {
      observe = observeSpy;
      unobserve = vi.fn();
      disconnect = disconnectSpy;
    }
    (realm.win as unknown as { IntersectionObserver: unknown }).IntersectionObserver = DetachedIO;

    activeHost.setActiveReaderHost(realm.doc, realm.win);
    const container = realm.doc.createElement("div");
    container.innerHTML = renderMarkdown([
      "```svg",
      "<svg viewBox=\"0 0 80 40\"><rect width=\"80\" height=\"40\"/></svg>",
      "```",
      "",
      "```svg",
      "<svg viewBox=\"0 0 80 40\"><circle cx=\"20\" cy=\"20\" r=\"10\"/></svg>",
      "```"
    ].join("\n"));
    realm.doc.body.appendChild(container);

    const blocks = Array.from(container.querySelectorAll(".biliscript-md-svg"));
    setRect(blocks[0]!, 40);
    setRect(blocks[1]!, 900);

    lazySvg.hydrateSvg(container);

    expect(blocks[0]!.getAttribute(SVG_BLOCK_ATTR)).toBe("done");
    expect(blocks[0]!.querySelector("svg")?.ownerDocument).toBe(realm.doc);
    expect(blocks[0]!.querySelector(".biliscript-md-graphic-tools")?.ownerDocument).toBe(realm.doc);
    expect(blocks[1]!.getAttribute(SVG_BLOCK_ATTR)).toBe("pending");
    expect(observeSpy).toHaveBeenCalledWith(blocks[1]);

    const copyBtn = blocks[0]!.querySelector<HTMLButtonElement>(".biliscript-md-graphic-copy")!;
    copyBtn.click();
    await vi.waitFor(() =>
      expect(realm?.clipboardWriteText).toHaveBeenCalledWith(
        "<svg viewBox=\"0 0 80 40\"><rect width=\"80\" height=\"40\"/></svg>\n"
      )
    );

    activeHost.resetActiveReaderHost();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });
});

describe("历史无状态回放与静态矢量图系统提示词 KV 缓存锁", () => {
  it("历史会话回放无状态重绘持久化的 svg 围栏", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const messagesEl = document.createElement("div");
    document.body.appendChild(messagesEl);

    const renderer = createChatStreamRenderer({
      messages: messagesEl,
      getTimestampNavDeps: () => ({})
    });
    appendChatHistory(
      { role: "user", content: "画个结构图" },
      {
        role: "assistant",
        content: "示意图如下：\n\n```svg\n<svg viewBox=\"0 0 120 60\"><rect x=\"4\" y=\"4\" width=\"112\" height=\"52\" rx=\"6\"/></svg>\n```"
      }
    );

    const replay = createConversationReplay({
      renderer,
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await replay.inFlight;

    const svgBlock = messagesEl.querySelector(".biliscript-md-svg");
    expect(svgBlock?.getAttribute(SVG_BLOCK_ATTR)).toBe("done");
    expect(svgBlock?.querySelector(".biliscript-md-svg-stage svg rect")).not.toBeNull();
  });

  it("buildMessages 静态注入 svg 绘图规范、多轮字节稳定且不污染 YouTube 语境", () => {
    const turn1 = buildMessages({
      context: { site: "youtube", title: "Optics 101", author: "Physics Lab" },
      systemPrompt: DEFAULT_AI_SYSTEM_PROMPT,
      userPrompt: "解释折射光路"
    });
    const turn2 = buildMessages({
      context: { site: "youtube", title: "Optics 101", author: "Physics Lab" },
      systemPrompt: DEFAULT_AI_SYSTEM_PROMPT,
      history: [
        { role: "user", content: "解释折射光路" },
        { role: "assistant", content: "如下" }
      ],
      userPrompt: "再讲全反射"
    });

    const sys1 = String(turn1[0]?.content ?? "");
    const sys2 = String(turn2[0]?.content ?? "");
    expect(sys1).toContain(STATIC_SVG_GUIDANCE_PROMPT);
    expect(sys1).toContain("viewBox");
    expect(sys1).toContain("320–460");
    expect(sys1).toContain("font-size");
    expect(sys1).toContain("var(--foreground)");
    expect(sys1).not.toContain("B 站");
    expect(sys1).not.toContain("UP 主");
    expect(sys2).toBe(sys1);
  });
});
