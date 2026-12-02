import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMessages, INTERACTIVE_WIDGET_GUIDANCE_PROMPT } from "../../extension/ai/context.js";
import { speechTextFromElement } from "../../extension/chat/chat-speech.js";
import { createChatStreamRenderer } from "../../extension/chat/chat-stream-render.js";
import { appendChatHistory, resetChatSessionStateForTests } from "../../extension/chat/chat-state.js";
import { createConversationReplay } from "../../extension/chat/replay.js";
import { DEFAULT_AI_SYSTEM_PROMPT } from "../../extension/core/default-prompts.js";
import {
  createMarkdownStreamSession,
  hydrateMarkdownContent,
  renderMarkdown,
  WIDGET_BLOCK_ATTR,
  WIDGET_SOURCE_SELECTOR
} from "../../extension/ui/markdown.js";
import {
  WIDGET_HANDSHAKE_TIMEOUT_MS,
  WIDGET_MAX_HEIGHT,
  WIDGET_MIN_HEIGHT,
  WIDGET_SEMANTIC_TOKEN_NAMES
} from "../../extension/ui/widget-protocol.js";
import { resetWidgetBridgeForTests } from "../../extension/ui/widget-render.js";
import {
  buildWidgetSandboxDocument,
  WIDGET_SANDBOX_BOOTSTRAP_JS,
  WIDGET_SANDBOX_CSS
} from "../../extension/ui/widget-sandbox-doc.js";
import { resetModuleState } from "../setup.js";

class IOStub {
  static instances: IOStub[] = [];
  readonly targets = new Set<Element>();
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
      bottom: top + 160,
      left: 0,
      right: 360,
      width: 360,
      height: 160,
      x: 0,
      y: top,
      toJSON: () => ({})
    }) as DOMRect;
}

function stubFrameWindow(iframe: HTMLIFrameElement) {
  const postMessage = vi.fn();
  const fakeWindow = { postMessage } as unknown as Window;
  Object.defineProperty(iframe, "contentWindow", {
    value: fakeWindow,
    configurable: true
  });
  return { fakeWindow, postMessage };
}

function dispatchFrameMessage(source: MessageEventSource | null, data: unknown): void {
  window.dispatchEvent(
    new MessageEvent("message", {
      data,
      origin: "null",
      source
    })
  );
}

function stubFirstIframeSrcdocThrow(): void {
  const originalCreateElement = document.createElement.bind(document);
  let iframeCount = 0;
  vi.spyOn(document, "createElement").mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
    const el = originalCreateElement(tagName, options);
    if (tagName.toLowerCase() === "iframe") {
      iframeCount += 1;
      if (iframeCount === 1) {
        Object.defineProperty(el, "srcdoc", {
          set() {
            throw new TypeError("This document requires 'TrustedHTML' assignment.");
          },
          configurable: true
        });
      }
    }
    return el;
  }) as typeof document.createElement);
}

function runSandboxBootstrapMount(html: string): {
  rootEl: HTMLDivElement;
  posted: Array<Record<string, unknown>>;
} {
  const posted: Array<Record<string, unknown>> = [];
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const fakeParent = {
    postMessage: (msg: Record<string, unknown>) => {
      posted.push(msg);
    }
  };
  const fakeWindow = {
    parent: fakeParent,
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    }
  };
  const rootEl = document.createElement("div");
  rootEl.id = "root";
  document.body.appendChild(rootEl);
  document.documentElement.setAttribute("data-widget-id", "w-bootstrap-test");
  try {
    const boot = new Function("window", "document", "location", "ResizeObserver", "requestAnimationFrame", WIDGET_SANDBOX_BOOTSTRAP_JS);
    boot(fakeWindow, document, { search: "" }, undefined, undefined);
    for (const handler of listeners.get("message") ?? []) {
      handler({
        source: fakeParent,
        data: {
          type: "biliscript-widget:init",
          widgetId: "w-bootstrap-test",
          theme: "dark",
          tokens: { "--primary": "#3d9bff" },
          html
        }
      });
    }
  } finally {
    document.documentElement.removeAttribute("data-widget-id");
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.classList.remove("dark");
    document.documentElement.style.removeProperty("--primary");
  }
  return { rootEl, posted };
}

beforeEach(() => {
  resetModuleState();
  resetChatSessionStateForTests();
  resetWidgetBridgeForTests();
  document.body.innerHTML = "";
  IOStub.instances.length = 0;
  vi.stubGlobal("IntersectionObserver", IOStub);
});

afterEach(() => {
  resetWidgetBridgeForTests();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("交互 widget 围栏流式骨架态、视口门控与受控握手", () => {
  it("流式未闭合 widget 围栏仅渲染紧凑呼吸骨架态且不提前创建 iframe 或泄漏源码", () => {
    const stableEl = document.createElement("div");
    const tailEl = document.createElement("div");
    document.body.append(stableEl, tailEl);
    const session = createMarkdownStreamSession(stableEl, tailEl);

    session.flush("请拖动滑块体验：\n\n```widget\n<div class='card'><input type='range'><script>console.log(1)");

    expect(stableEl.textContent).toBe("请拖动滑块体验：");
    const card = tailEl.querySelector(".biliscript-md-widget");
    expect(card).not.toBeNull();
    expect(card?.getAttribute(WIDGET_BLOCK_ATTR)).toBe("streaming");
    expect(card?.getAttribute("data-streaming-open")).toBe("true");
    expect(card?.querySelector(".biliscript-md-graphic-skeleton")).not.toBeNull();
    expect(card?.querySelector("iframe")).toBeNull();
    expect(card?.querySelector("pre")).toBeNull();
    expect(tailEl.textContent).not.toContain("<script>");
  });

  it("屏外 widget 不挂载 iframe；滚入视口后以 Chromium 沙箱页完成 ready -> init 握手与初始主题同步", () => {
    vi.stubGlobal("chrome", {
      runtime: {
        getURL: (p: string) => `chrome-extension://biliscript-test-id/${p}`
      }
    });

    const readingView = document.createElement("div");
    readingView.id = "biliscript-reading-view";
    readingView.setAttribute("data-theme", "dark");
    readingView.innerHTML = renderMarkdown(
      "```WIDGET\n<div class=\"card\"><input type=\"range\" min=\"1\" max=\"10\"></div><script>window.__ok=1;</script>\n```"
    );
    document.body.appendChild(readingView);

    const block = readingView.querySelector(".biliscript-md-widget")!;
    setRect(block, window.innerHeight + 600);
    hydrateMarkdownContent(readingView);

    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("pending");
    expect(block.querySelector("iframe")).toBeNull();
    expect(readingView.querySelector(".biliscript-md-code")).toBeNull();
    expect(IOStub.instances).toHaveLength(1);

    IOStub.instances[0]?.trigger(block, false);
    expect(block.querySelector("iframe")).toBeNull();

    IOStub.instances[0]?.trigger(block, true);
    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("loading");
    const iframe = block.querySelector<HTMLIFrameElement>("iframe.biliscript-md-widget-frame")!;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");

    const widgetId = block.getAttribute("data-biliscript-widget-id")!;
    expect(iframe.src).toBe(
      `chrome-extension://biliscript-test-id/entry/widget-sandbox.html?widgetId=${encodeURIComponent(widgetId)}`
    );

    const { fakeWindow, postMessage } = stubFrameWindow(iframe);
    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });

    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("done");
    expect(postMessage).toHaveBeenCalledTimes(1);
    const initPayload = postMessage.mock.calls[0]?.[0] as {
      type: string;
      widgetId: string;
      html: string;
      theme: string;
      tokens: Record<string, string>;
    };
    expect(initPayload.type).toBe("biliscript-widget:init");
    expect(initPayload.widgetId).toBe(widgetId);
    expect(initPayload.theme).toBe("dark");
    expect(initPayload.html).toContain("<input type=\"range\"");
    expect(Object.keys(initPayload.tokens)).toEqual(expect.arrayContaining([...WIDGET_SEMANTIC_TOKEN_NAMES]));
    expect(block.querySelector(".biliscript-md-graphic-tools")).not.toBeNull();
  });

  it("resize 高度严格钳制在 [48, 450]，伪造 event.source 与不匹配 widgetId 消息一律丢弃", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown("```widget\n<div>ok</div>\n```");
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const block = root.querySelector<HTMLElement>(".biliscript-md-widget")!;
    const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
    const widgetId = block.getAttribute("data-biliscript-widget-id")!;
    const { fakeWindow, postMessage } = stubFrameWindow(iframe);
    const forgedWindow = { postMessage: vi.fn() } as unknown as Window;

    dispatchFrameMessage(forgedWindow, { type: "biliscript-widget:ready", widgetId });
    expect(postMessage).not.toHaveBeenCalled();
    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("loading");

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId: "wrong-id" });
    expect(postMessage).not.toHaveBeenCalled();

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });
    expect(postMessage).toHaveBeenCalledTimes(1);

    dispatchFrameMessage(forgedWindow, { type: "biliscript-widget:resize", widgetId, height: 300 });
    expect(iframe.style.height).toBe("160px");

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:resize", widgetId, height: 12 });
    expect(iframe.style.height).toBe(`${WIDGET_MIN_HEIGHT}px`);

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:resize", widgetId, height: 240.2 });
    expect(iframe.style.height).toBe("241px");

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:resize", widgetId, height: 9999 });
    expect(iframe.style.height).toBe(`${WIDGET_MAX_HEIGHT}px`);

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:resize", widgetId, height: Number.NaN });
    expect(iframe.style.height).toBe(`${WIDGET_MAX_HEIGHT}px`);

    dispatchFrameMessage(forgedWindow, { type: "biliscript-widget:error", widgetId, message: "spoofed" });
    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("done");
  });
});

describe("Firefox srcdoc 超时回退、运行时异常回退与空围栏闭合", () => {
  it("Firefox 环境下使用受限 srcdoc 帧，1500ms 未握手超时自动切换可读源码降级卡片", () => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.stubGlobal("chrome", {
      runtime: {
        getURL: (p: string) => `moz-extension://firefox-uuid/${p}`
      }
    });

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown("```widget\n<canvas id=\"c\"></canvas><script>draw()</script>\n```");
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const block = root.querySelector(".biliscript-md-widget")!;
    const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
    expect(iframe).not.toBeNull();
    expect(iframe.getAttribute("src")).toBeNull();
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.srcdoc).toContain("biliscript-widget:ready");
    expect(iframe.srcdoc).not.toMatch(/https?:\/\//i);

    vi.advanceTimersByTime(WIDGET_HANDSHAKE_TIMEOUT_MS);

    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("error");
    expect(block.querySelector("iframe")).toBeNull();
    expect(block.querySelector(".biliscript-md-widget-fallback")?.textContent).toContain("当前宿主安全策略已限制交互脚本");
    expect(block.querySelector(`${WIDGET_SOURCE_SELECTOR} code`)?.textContent).toContain("<canvas id=\"c\">");
    expect(block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-toggle")?.hidden).toBe(true);
    expect(block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-copy")).not.toBeNull();
  });

  it("沙箱运行时脚本报错及空 widget 围栏平稳回退为可读源码卡片", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```widget",
      "<script>throw new Error('boom')</script>",
      "```",
      "",
      "```widget",
      "   ",
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const blocks = Array.from(root.querySelectorAll(".biliscript-md-widget"));
    expect(blocks).toHaveLength(2);

    const iframe = blocks[0]!.querySelector<HTMLIFrameElement>("iframe")!;
    const widgetId = blocks[0]!.getAttribute("data-biliscript-widget-id")!;
    const { fakeWindow } = stubFrameWindow(iframe);
    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:error", widgetId, message: "ReferenceError: boom" });

    expect(blocks[0]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("error");
    expect(blocks[0]!.querySelector("iframe")).toBeNull();
    expect(blocks[0]!.querySelector(".biliscript-md-widget-fallback")?.textContent).toContain("ReferenceError: boom");
    expect(blocks[0]!.querySelector<HTMLButtonElement>(".biliscript-md-graphic-toggle")?.hidden).toBe(true);

    expect(blocks[1]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("error");
    expect(blocks[1]!.querySelector("iframe")).toBeNull();
    expect(blocks[1]!.querySelector(".biliscript-md-widget-fallback")?.textContent).toContain("交互微件内容为空");
  });

  it("srcdoc 赋值被 Trusted Types 同步抛错时平稳回退且不阻塞后续微件，init postMessage 抛错不覆写为 done", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.stubGlobal("chrome", {
      runtime: {
        getURL: (p: string) => `moz-extension://firefox-uuid/${p}`
      }
    });
    stubFirstIframeSrcdocThrow();

    const root = document.createElement("div");
    root.innerHTML = renderMarkdown([
      "```widget",
      "<div>blocked-by-trusted-types</div>",
      "```",
      "",
      "```widget",
      "<div>postmessage-fail</div>",
      "```"
    ].join("\n"));
    document.body.appendChild(root);
    hydrateMarkdownContent(root);

    const blocks = Array.from(root.querySelectorAll(".biliscript-md-widget"));
    expect(blocks[0]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("error");
    expect(blocks[0]!.querySelector("iframe")).toBeNull();
    expect(blocks[0]!.querySelector(".biliscript-md-widget-fallback")?.textContent).toContain("当前宿主安全策略已限制交互脚本");

    expect(blocks[1]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("loading");
    const secondIframe = blocks[1]!.querySelector<HTMLIFrameElement>("iframe")!;
    const secondWidgetId = blocks[1]!.getAttribute("data-biliscript-widget-id")!;
    const throwingWindow = {
      postMessage: vi.fn(() => {
        throw new Error("DataCloneError");
      })
    } as unknown as Window;
    Object.defineProperty(secondIframe, "contentWindow", {
      value: throwingWindow,
      configurable: true
    });

    dispatchFrameMessage(throwingWindow, { type: "biliscript-widget:ready", widgetId: secondWidgetId });

    expect(blocks[1]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("error");
    expect(blocks[1]!.querySelector("iframe")).toBeNull();
    expect(blocks[1]!.querySelector(".biliscript-md-widget-fallback")?.textContent).toContain("交互微件运行异常");
    expect(blocks[1]!.querySelector<HTMLButtonElement>(".biliscript-md-graphic-toggle")?.hidden).toBe(true);
  });
});

describe("沙箱壳资源一致性、源码切换、朗读过滤、历史回放与静态提示词", () => {
  it("extension/entry/widget-sandbox.html 零外链 CDN、样式表在 2–3KB 预算内且仅执行 JS 类型脚本", () => {
    const htmlOnDisk = readFileSync(resolve(process.cwd(), "extension/entry/widget-sandbox.html"), "utf8").trim();
    expect(htmlOnDisk).toBe(buildWidgetSandboxDocument());
    expect(htmlOnDisk).not.toMatch(/https?:\/\//i);
    expect(htmlOnDisk).toContain("connect-src 'none'");
    expect(htmlOnDisk).toContain("default-src 'none'");
    expect(new TextEncoder().encode(WIDGET_SANDBOX_CSS).byteLength).toBeLessThanOrEqual(3072);

    const { rootEl, posted } = runSandboxBootstrapMount(
      '<script type="application/json" id="payload">{"answer":42}</script>' +
        '<script type="application/json" src="https://evil.example/data.json"></script>' +
        '<iframe src="https://evil.example"></iframe>' +
        '<div id="out"></div>' +
        '<script type="application/javascript">document.getElementById("out").textContent=String(JSON.parse(document.getElementById("payload").textContent).answer)</script>'
    );
    expect(rootEl.querySelector("#payload")?.textContent).toBe('{"answer":42}');
    expect(rootEl.querySelector("script[src]")).toBeNull();
    expect(rootEl.querySelector("iframe")).toBeNull();
    expect(rootEl.querySelector("#out")?.textContent).toBe("42");
    expect(posted.some((m) => m.type === "biliscript-widget:error")).toBe(false);
    expect(posted.some((m) => m.type === "biliscript-widget:ready")).toBe(true);
    expect(WIDGET_SEMANTIC_TOKEN_NAMES.every((name) => WIDGET_SANDBOX_CSS.includes(`${name}:`))).toBe(true);
  });

  it("支持查看/复制源码切换，朗读提取跳过微件框架与源码，历史回放无状态重绘", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true
    });

    const widgetSource = "<div class=\"card\"><button>步进</button></div>";
    const messagesEl = document.createElement("div");
    document.body.appendChild(messagesEl);

    const renderer = createChatStreamRenderer({
      messages: messagesEl,
      getTimestampNavDeps: () => ({})
    });
    appendChatHistory(
      { role: "user", content: "做一个步进演示" },
      { role: "assistant", content: `演示开始：\n\n\`\`\`widget\n${widgetSource}\n\`\`\`\n\n演示结束` }
    );

    const replay = createConversationReplay({
      renderer,
      updateLayout: vi.fn(),
      clearSuggestions: vi.fn()
    });
    replay.render();
    await replay.inFlight;

    const block = messagesEl.querySelector(".biliscript-md-widget")!;
    const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
    const widgetId = block.getAttribute("data-biliscript-widget-id")!;
    const { fakeWindow } = stubFrameWindow(iframe);
    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });

    const toggleBtn = block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-toggle")!;
    const copyBtn = block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-copy")!;

    toggleBtn.click();
    expect(block.getAttribute("data-biliscript-source-open")).toBe("1");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");
    toggleBtn.click();
    expect(block.getAttribute("data-biliscript-source-open")).toBeNull();

    copyBtn.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`${widgetSource}\n`));

    const body = messagesEl.querySelector<HTMLElement>(".chat-msg-assistant-body")!;
    const spoken = speechTextFromElement(body);
    expect(spoken).toContain("演示开始");
    expect(spoken).toContain("演示结束");
    expect(spoken).not.toContain("步进");
    expect(spoken).not.toContain("源码");
    expect(spoken).not.toContain("代码块，已跳过");
  });

  it("buildMessages 静态注入交互微件规范、保持多轮 KV 前缀字节稳定且不污染 YouTube 语境", () => {
    const turn1 = buildMessages({
      context: { site: "youtube", title: "Fourier Transform", author: "3B1B" },
      systemPrompt: DEFAULT_AI_SYSTEM_PROMPT,
      userPrompt: "演示频率叠加"
    });
    const turn2 = buildMessages({
      context: { site: "youtube", title: "Fourier Transform", author: "3B1B" },
      systemPrompt: DEFAULT_AI_SYSTEM_PROMPT,
      history: [
        { role: "user", content: "演示频率叠加" },
        { role: "assistant", content: "好的" }
      ],
      userPrompt: "加上相位滑块"
    });

    const sys1 = String(turn1[0]?.content ?? "");
    const sys2 = String(turn2[0]?.content ?? "");
    expect(sys1).toContain(INTERACTIVE_WIDGET_GUIDANCE_PROMPT);
    expect(sys1).toContain("widget");
    expect(sys1).toContain("--chart-1");
    expect(sys1).not.toContain("B 站");
    expect(sys1).not.toContain("UP 主");
    expect(sys2).toBe(sys1);
  });
});
