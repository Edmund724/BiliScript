import { installDesktopReaderWidgets } from "../../apps/extension/src/ui/desktop-widgets.js";
import {
  getWidgetParameters,
  setWidgetFollowUpHandler
} from "../../apps/extension/src/ui/widget-actions.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMessages, INTERACTIVE_WIDGET_GUIDANCE_PROMPT } from "@biliscript/core/ai/context";
import { speechTextFromElement } from "../../apps/extension/src/chat/chat-speech.js";
import { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
import { appendChatHistory, resetChatSessionStateForTests } from "@biliscript/reader/chat/chat-state";
import { createConversationReplay } from "@biliscript/reader/chat/replay";
import { DEFAULT_AI_SYSTEM_PROMPT } from "@biliscript/core/settings/default-prompts";
import { state } from "@biliscript/reader/state/page-state";
import {
  mountViewInDetachedHost,
  teardownDetachedViewHost
} from "../../apps/extension/src/reader/window/detached.js";
import {
  closeReadingView,
  handleReaderPresenterNotification
} from "../../apps/extension/src/reader/lifecycle.js";
import { applyReadingViewPresentation } from "../../apps/extension/src/reader/presentation.js";
import { jumpReadingTarget } from "../../apps/extension/src/reader/sync.js";
import { resetActiveReaderHost, setActiveReaderHost } from "@biliscript/reader/shared/active-host";
import {
  createMarkdownStreamSession,
  hydrateMarkdownContent,
  renderMarkdown,
  SVG_BLOCK_ATTR,
  WIDGET_BLOCK_ATTR,
  WIDGET_SOURCE_SELECTOR
} from "@biliscript/reader/ui/markdown";
import {
  parseWidgetPortMessage,
  parseWidgetSeekSeconds,
  parseWidgetToHostMessage,
  readHostWidgetThemeSnapshot,
  WIDGET_HANDSHAKE_TIMEOUT_MS,
  WIDGET_INLINE_MAX_HEIGHT,
  WIDGET_MAX_HEIGHT,
  WIDGET_MIN_HEIGHT,
  WIDGET_SEMANTIC_TOKEN_NAMES
} from "../../apps/extension/src/ui/widget-protocol.js";
import { resetWidgetHydratorForTests } from "../../apps/extension/src/ui/lazy-widget.js";
import {
  WIDGET_MAX_ACTIVE_INSTANCES,
  disposeAllWidgets,
  resetWidgetBridgeForTests,
  setWidgetSeekHandler,
  syncMountedWidgetThemes
} from "../../apps/extension/src/ui/widget-render.js";
import {
  WIDGET_SANDBOX_BOOTSTRAP_JS,
  WIDGET_SANDBOX_CSS,
  WIDGET_SANDBOX_META_CSP
} from "../../apps/extension/src/ui/widget-sandbox-doc.js";
import {
  WIDGET_SANDBOX_TOKENS_PLACEHOLDER,
  buildWidgetSandboxTokensCss,
  resolveTokenValueFromCss,
  injectWidgetSandboxTokens
} from "../../scripts/build-widget-sandbox-tokens.mjs";
import { resetModuleState } from "../setup.js";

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

function triggerObserversFor(target: Element, isIntersecting: boolean): void {
  for (const obs of Array.from(IOStub.instances)) {
    if (obs.targets.has(target)) {
      obs.trigger(target, isIntersecting);
    }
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

interface SandboxBootstrapSession {
  rootEl: HTMLDivElement;
  posted: Array<Record<string, unknown>>;
  sendFromHost: (data: Record<string, unknown>) => void;
  sendFromOpenerHost: (data: Record<string, unknown>) => void;
  sendFromUntrustedSource: (data: Record<string, unknown>) => void;
  addWindowListener: (type: string, handler: (event: unknown) => void) => void;
  callSeek: (seconds: unknown) => boolean;
  pressEscape: (target?: EventTarget) => void;
  cleanup: () => void;
}

const activeSandboxCleanups: Array<() => void> = [];

function createSandboxBootstrapSession(html: string): SandboxBootstrapSession {
  const posted: Array<Record<string, unknown>> = [];
  const winListeners = new Map<string, Array<(event: unknown) => void>>();
  const docListeners: Array<{ type: string; handler: EventListenerOrEventListenerObject }> = [];
  const fakeOpener = { name: "opener-host" };
  const fakeUntrusted = { name: "untrusted-frame" };
  const fakeParent = {
    opener: fakeOpener,
    postMessage: (msg: Record<string, unknown>) => {
      posted.push(msg);
    }
  };
  const fakeWindow: {
    parent: typeof fakeParent;
    biliscriptSeek?: (seconds: unknown) => boolean;
    addEventListener: (type: string, handler: (event: unknown) => void) => void;
    dispatchEvent: (event: Event) => boolean;
  } = {
    parent: fakeParent,
    addEventListener: (type, handler) => {
      const list = winListeners.get(type) ?? [];
      list.push(handler);
      winListeners.set(type, list);
    },
    dispatchEvent: (event) => {
      for (const handler of winListeners.get(event.type) ?? []) {
        handler(event);
      }
      return !event.defaultPrevented;
    }
  };

  const sandboxDoc = new Proxy(document, {
    get(target, prop) {
      if (prop === "addEventListener") {
        return (type: string, handler: EventListenerOrEventListenerObject) => {
          docListeners.push({ type, handler });
          target.addEventListener(type, handler);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });

  const rootEl = document.createElement("div");
  rootEl.id = "root";
  document.body.appendChild(rootEl);
  document.documentElement.setAttribute("data-widget-id", "w-bootstrap-test");

  const cleanup = () => {
    for (const entry of docListeners.splice(0)) {
      document.removeEventListener(entry.type, entry.handler);
    }
    rootEl.remove();
    document.documentElement.removeAttribute("data-widget-id");
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-palette");
    document.documentElement.removeAttribute("data-mode");
    document.documentElement.classList.remove("dark");
    for (const token of WIDGET_SEMANTIC_TOKEN_NAMES) {
      document.documentElement.style.removeProperty(token);
    }
  };
  activeSandboxCleanups.push(cleanup);

  const boot = new Function(
    "window",
    "document",
    "location",
    "ResizeObserver",
    "requestAnimationFrame",
    WIDGET_SANDBOX_BOOTSTRAP_JS
  );
  boot(fakeWindow, sandboxDoc, { search: "" }, undefined, undefined);

  const sendFrom = (source: unknown, data: Record<string, unknown>) => {
    for (const handler of winListeners.get("message") ?? []) {
      handler({ source, data });
    }
  };
  const sendFromHost = (data: Record<string, unknown>) => {
    sendFrom(fakeParent, data);
  };
  const sendFromOpenerHost = (data: Record<string, unknown>) => {
    sendFrom(fakeOpener, data);
  };
  const sendFromUntrustedSource = (data: Record<string, unknown>) => {
    sendFrom(fakeUntrusted, data);
  };

  sendFromHost({
    type: "biliscript-widget:init",
    widgetId: "w-bootstrap-test",
    theme: "light",
    tokens: { "--primary": "#008cff", "--chart-1": "#4285f4" },
    html
  });

  return {
    rootEl,
    posted,
    sendFromHost,
    sendFromOpenerHost,
    sendFromUntrustedSource,
    addWindowListener: fakeWindow.addEventListener,
    callSeek: (seconds: unknown) => Boolean(fakeWindow.biliscriptSeek?.(seconds)),
    pressEscape: (target: EventTarget = document) => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    },
    cleanup
  };
}

function createMockDetachedHost(): {
  detachedDoc: Document;
  detachedWin: Window;
  focusSpy: ReturnType<typeof vi.fn>;
  getMessageListenerCount: () => number;
  dispatchMessage: (source: MessageEventSource | null, data: unknown) => void;
} {
  const detachedDoc = document.implementation.createHTMLDocument("detached");
  const messageListeners = new Set<EventListener>();
  const focusSpy = vi.fn();
  const detachedWin = {
    document: detachedDoc,
    closed: false,
    innerHeight: 800,
    focus: focusSpy,
    IntersectionObserver: IOStub,
    getComputedStyle: (el: Element) => window.getComputedStyle(el),
    addEventListener: (type: string, handler: EventListener) => {
      if (type === "message") {
        messageListeners.add(handler);
      }
    },
    removeEventListener: (type: string, handler: EventListener) => {
      if (type === "message") {
        messageListeners.delete(handler);
      }
    }
  } as unknown as Window;
  Object.defineProperty(detachedDoc, "defaultView", {
    value: detachedWin,
    configurable: true
  });
  return {
    detachedDoc,
    detachedWin,
    focusSpy,
    getMessageListenerCount: () => messageListeners.size,
    dispatchMessage: (source, data) => {
      const event = new MessageEvent("message", { data, origin: "null", source });
      for (const listener of Array.from(messageListeners)) {
        listener(event);
      }
    }
  };
}

beforeEach(() => {
  installDesktopReaderWidgets();
  resetModuleState();
  resetChatSessionStateForTests();
  resetWidgetHydratorForTests();
  resetWidgetBridgeForTests();
  document.body.innerHTML = "";
  IOStub.instances.length = 0;
  vi.stubGlobal("IntersectionObserver", IOStub);
});

afterEach(() => {
  while (activeSandboxCleanups.length > 0) {
    activeSandboxCleanups.pop()?.();
  }
  resetActiveReaderHost();
  resetWidgetHydratorForTests();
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
    readingView.dataset.palette = "editorial";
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
    expect(initPayload).toMatchObject({ palette: "editorial" });
    expect(initPayload.html).toContain("<input type=\"range\"");
    expect(Object.keys(initPayload.tokens)).toEqual(expect.arrayContaining([...WIDGET_SEMANTIC_TOKEN_NAMES]));
    expect(block.querySelector(".biliscript-md-graphic-tools")).not.toBeNull();
  });

  it("resize 按内容高度自适应并限制极值，拒绝伪造来源和不匹配的 widgetId", () => {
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
    expect(iframe.style.height).toBe(`${WIDGET_INLINE_MAX_HEIGHT}px`);

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:resize", widgetId, height: Number.NaN });
    expect(iframe.style.height).toBe(`${WIDGET_INLINE_MAX_HEIGHT}px`);

    dispatchFrameMessage(forgedWindow, { type: "biliscript-widget:error", widgetId, message: "spoofed" });
    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("done");
  });

  it("内联高度超过 480px 时钳制并展示放大入口，弹窗态放开至 1200px 且关闭后恢复 480px 与焦点", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const originalShowModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
    const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      if (!this.open) return;
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };

    const followUp = vi.fn();
    setWidgetFollowUpHandler(followUp);

    try {
      const view = document.createElement("div");
      view.id = "biliscript-reading-view";
      view.innerHTML = renderMarkdown("```widget\n<div>tall-dashboard</div>\n```");
      document.body.appendChild(view);
      hydrateMarkdownContent(view);

      const block = view.querySelector<HTMLElement>(".biliscript-md-widget")!;
      const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
      const widgetId = block.getAttribute("data-biliscript-widget-id")!;
      const { fakeWindow, postMessage } = stubFrameWindow(iframe);
      dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "biliscript-widget:init", expanded: false }),
        "*",
        [expect.any(MessagePort)]
      );

      dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:resize", widgetId, height: 900, overflowX: false });
      expect(iframe.style.height).toBe(`${WIDGET_INLINE_MAX_HEIGHT}px`);
      expect(block.dataset.biliscriptWidgetHeight).toBe(String(WIDGET_INLINE_MAX_HEIGHT));
      expect(block.dataset.biliscriptWidgetClamped).toBe("true");
      const notices = block.querySelectorAll(":scope > .biliscript-widget-layout");
      expect(notices).toHaveLength(1);
      const expandCta = notices[0]!.querySelector<HTMLButtonElement>(".biliscript-widget-expand-cta")!;
      expect(expandCta.textContent).toBe("放大查看");
      expect(notices[0]!.querySelector<HTMLButtonElement>(".biliscript-widget-repair")?.textContent).toBe("请 AI 修复");

      expandCta.click();
      const dialog = view.querySelector<HTMLDialogElement>("dialog.biliscript-widget-dialog")!;
      expect(dialog).not.toBeNull();
      expect(dialog.open).toBe(true);
      expect(dialog.contains(iframe)).toBe(true);
      expect(iframe.style.height).toBe("900px");
      expect(block.dataset.biliscriptWidgetClamped).toBeUndefined();
      expect(block.querySelector(":scope > .biliscript-widget-layout")).toBeNull();
      expect(postMessage).toHaveBeenLastCalledWith({
        type: "biliscript-widget:mode",
        widgetId,
        expanded: true
      }, "*");

      dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:resize", widgetId, height: 1500, overflowX: false });
      expect(iframe.style.height).toBe(`${WIDGET_MAX_HEIGHT}px`);
      const dialogNotice = block.querySelector(":scope > .biliscript-widget-layout")!;
      expect(dialogNotice).not.toBeNull();
      expect(dialogNotice.querySelector(".biliscript-widget-expand-cta")).toBeNull();
      const repairBtn = dialogNotice.querySelector<HTMLButtonElement>(".biliscript-widget-repair")!;
      expect(repairBtn.textContent).toBe("请 AI 修复");
      repairBtn.click();
      expect(followUp).toHaveBeenCalledWith(block, expect.stringContaining("内容超出工具显示高度"), true);

      dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:resize", widgetId, height: 900, overflowX: false });
      expect(iframe.style.height).toBe("900px");
      expect(block.querySelector(":scope > .biliscript-widget-layout")).toBeNull();

      dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:escape", widgetId });
      expect(view.querySelector("dialog.biliscript-widget-dialog")).toBeNull();
      expect(block.contains(iframe)).toBe(true);
      expect(iframe.style.height).toBe(`${WIDGET_INLINE_MAX_HEIGHT}px`);
      expect(block.dataset.biliscriptWidgetClamped).toBe("true");
      expect(block.querySelector(":scope > .biliscript-widget-layout .biliscript-widget-expand-cta")?.textContent).toBe("放大查看");
      expect(block.querySelector(":scope > .biliscript-widget-layout .biliscript-widget-repair")?.textContent).toBe("请 AI 修复");
      expect(block.contains(document.activeElement)).toBe(true);
      expect(postMessage).toHaveBeenLastCalledWith({
        type: "biliscript-widget:mode",
        widgetId,
        expanded: false
      }, "*");
    } finally {
      setWidgetFollowUpHandler(undefined);
      if (originalShowModal) Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalShowModal);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, "close", originalClose);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    }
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
    expect(block.querySelector(".biliscript-md-graphic-toggle")).toBeNull();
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
    expect(blocks[0]!.querySelector(".biliscript-md-graphic-toggle")).toBeNull();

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
    expect(blocks[1]!.querySelector(".biliscript-md-graphic-toggle")).toBeNull();
  });
});

describe("沙箱壳资源一致性、源码切换、朗读过滤、历史回放与静态提示词", () => {
  it("apps/extension/public/entry/widget-sandbox.html 零外链 CDN、保留严格 CSP、构建期单源注入令牌且仅执行 JS 类型脚本", () => {
    const htmlOnDisk = readFileSync(resolve(process.cwd(), "apps/extension/public/entry/widget-sandbox.html"), "utf8").trim();
    expect(htmlOnDisk).toContain(`<meta http-equiv="Content-Security-Policy" content="${WIDGET_SANDBOX_META_CSP}">`);
    expect(htmlOnDisk).toContain(WIDGET_SANDBOX_TOKENS_PLACEHOLDER);
    expect(htmlOnDisk).not.toMatch(/https?:\/\//i);
    expect(htmlOnDisk).toContain("connect-src 'none'");
    expect(htmlOnDisk).toContain("default-src 'none'");

    const builtHtml = injectWidgetSandboxTokens(htmlOnDisk, process.cwd());
    expect(builtHtml).toContain(`<script>${WIDGET_SANDBOX_BOOTSTRAP_JS}</script>`);
    expect(builtHtml).not.toContain(WIDGET_SANDBOX_TOKENS_PLACEHOLDER);
    expect(builtHtml).not.toMatch(/https?:\/\//i);
    const tokens = buildWidgetSandboxTokensCss(process.cwd());
    const encoder = new TextEncoder();
    expect(WIDGET_SANDBOX_CSS.startsWith(tokens)).toBe(true);
    expect(encoder.encode(tokens).byteLength).toBeLessThanOrEqual(3072);
    expect(encoder.encode(WIDGET_SANDBOX_CSS.slice(tokens.length)).byteLength).toBeLessThanOrEqual(4224);
    expect(encoder.encode(WIDGET_SANDBOX_CSS).byteLength).toBeLessThanOrEqual(7168);
    expect(WIDGET_SANDBOX_CSS).toContain(".table-wrap");
    expect(WIDGET_SANDBOX_CSS).toContain(".badge-primary");
    expect(WIDGET_SANDBOX_CSS).toContain(".meter>span");
    expect(WIDGET_SANDBOX_CSS).toContain(".tabs");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("100vh");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("480px");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain("overflow-y: auto");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain(".card");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain(".table-wrap");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain(".badge");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain(".meter");
    expect(INTERACTIVE_WIDGET_GUIDANCE_PROMPT).toContain(".tabs");

    const { rootEl, posted } = createSandboxBootstrapSession(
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

  it("支持复制源码，朗读提取跳过微件框架与源码，历史回放无状态重绘", async () => {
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

    const copyBtn = block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-copy")!;
    expect(block.querySelector(".biliscript-md-graphic-toggle")).toBeNull();
    expect(block.firstElementChild?.classList.contains("biliscript-md-graphic-tools")).toBe(true);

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
    expect(sys1).toContain("先给 1–2 句结论或已确定要点，再输出代码块");
    expect(sys1).toContain("widget");
    expect(sys1).toContain("--chart-1");
    expect(sys1).toContain("themechange");
    expect(sys1).toContain("biliscriptSeek");
    expect(sys1).toContain("aria-label");
    expect(sys1).toContain("Escape");
    expect(sys1).not.toContain("B 站");
    expect(sys1).not.toContain("UP 主");
    expect(sys2).toBe(sys1);
  });
});

describe("文摘面板主题热同步、biliscriptSeek 跨窗口跳播与键盘焦点治理", () => {
  it.each([
    ["light", "flyme", ":root"],
    ["dark", "flyme", ":root[data-theme='dark']"],
    ["light", "editorial", ":root[data-palette='editorial']"],
    ["dark", "editorial", ":root[data-theme='dark'][data-palette='editorial']"]
  ])("宿主缺少样式时 %s / %s 的全部回退令牌与沙箱一致", (theme, palette, selector) => {
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    view.dataset.theme = theme;
    view.dataset.palette = palette;
    const css = buildWidgetSandboxTokensCss(process.cwd());
    const expected = Object.fromEntries(WIDGET_SEMANTIC_TOKEN_NAMES.map((name) => [
      name, resolveTokenValueFromCss(css, name, selector)
    ]));
    expect(readHostWidgetThemeSnapshot(view)).toEqual({ theme, palette, tokens: expected });
  });

  it("切换文摘面板深浅色主题时向已挂载沙箱原地广播 theme 更新而不重建 iframe", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const readingView = document.createElement("div");
    readingView.id = "biliscript-reading-view";
    readingView.dataset.theme = "light";
    readingView.innerHTML = renderMarkdown("```widget\n<canvas id=\"c\"></canvas>\n```");
    document.body.appendChild(readingView);
    state.reader.setTheme("light");

    hydrateMarkdownContent(readingView);

    const block = readingView.querySelector(".biliscript-md-widget")!;
    const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
    const widgetId = block.getAttribute("data-biliscript-widget-id")!;
    const { fakeWindow, postMessage } = stubFrameWindow(iframe);

    expect(syncMountedWidgetThemes(readingView)).toBe(0);

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0]?.[0]).toMatchObject({
      type: "biliscript-widget:init",
      widgetId,
      theme: "light"
    });

    state.reader.setTheme("dark");
    state.reader.setPalette("editorial");
    applyReadingViewPresentation();

    expect(block.querySelector("iframe")).toBe(iframe);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage.mock.calls[1]?.[0]).toMatchObject({
      type: "biliscript-widget:theme",
      widgetId,
      theme: "dark",
      palette: "editorial",
      tokens: readHostWidgetThemeSnapshot(readingView).tokens
    });

    state.reader.setTheme("light");
    state.reader.setPalette("flyme");
    applyReadingViewPresentation();

    expect(block.querySelector("iframe")).toBe(iframe);
    expect(postMessage).toHaveBeenCalledTimes(3);
    expect(postMessage.mock.calls[2]?.[0]).toMatchObject({
      type: "biliscript-widget:theme",
      widgetId,
      theme: "light",
      palette: "flyme",
      tokens: readHostWidgetThemeSnapshot(readingView).tokens
    });
  });

  it("沙箱收到 theme 更新后原地刷新 CSS 变量、派发 themechange 供 Canvas 重绘且保留滑块状态", () => {
    const session = createSandboxBootstrapSession(
      '<div class="card"><canvas id="plot" width="200" height="80"></canvas>' +
        '<input id="freq" type="range" min="1" max="10" value="3"></div>'
    );
    const canvasBefore = session.rootEl.querySelector<HTMLCanvasElement>("#plot")!;
    const sliderBefore = session.rootEl.querySelector<HTMLInputElement>("#freq")!;
    sliderBefore.value = "8";

    const redraws: Array<{ theme: string; chart1: string; sliderValue: string }> = [];
    session.addWindowListener("themechange", (event) => {
      const detail = (event as CustomEvent<{ theme: string; tokens: Record<string, string> }>).detail;
      redraws.push({
        theme: detail.theme,
        chart1: document.documentElement.style.getPropertyValue("--chart-1"),
        sliderValue: sliderBefore.value
      });
    });

    session.sendFromHost({
      type: "biliscript-widget:mode",
      widgetId: "w-bootstrap-test",
      expanded: true
    });
    expect(document.documentElement.dataset.mode).toBe("expanded");

    session.sendFromHost({
      type: "biliscript-widget:mode",
      widgetId: "w-bootstrap-test",
      expanded: false
    });
    expect(document.documentElement.dataset.mode).toBe("inline");

    expect(document.documentElement.dataset.palette).toBe("flyme");
    session.sendFromHost({
      type: "biliscript-widget:theme",
      widgetId: "w-bootstrap-test",
      theme: "dark",
      palette: "editorial",
      tokens: {
        "--background": "#0f1215",
        "--chart-1": "#669df6",
        "ignored-non-var": "red"
      }
    });

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.palette).toBe("editorial");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--chart-1")).toBe("#669df6");
    expect(session.rootEl.querySelector("#plot")).toBe(canvasBefore);
    expect(session.rootEl.querySelector("#freq")).toBe(sliderBefore);
    expect(sliderBefore.value).toBe("8");
    expect(redraws).toEqual([{ theme: "dark", chart1: "#669df6", sliderValue: "8" }]);

    session.sendFromUntrustedSource({
      type: "biliscript-widget:theme",
      widgetId: "w-bootstrap-test",
      theme: "light",
      tokens: { "--chart-1": "#000000" }
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(redraws).toHaveLength(1);

    session.sendFromOpenerHost({
      type: "biliscript-widget:theme",
      widgetId: "w-bootstrap-test",
      theme: "light",
      tokens: { "--chart-1": "#4285f4" }
    });
    expect(document.documentElement.dataset.theme).toBe("light");
    session.sendFromHost({
      type: "biliscript-widget:mode",
      widgetId: "w-bootstrap-test",
      expanded: true
    });
    expect(document.documentElement.dataset.mode).toBe("expanded");

    session.sendFromHost({
      type: "biliscript-widget:mode",
      widgetId: "w-bootstrap-test",
      expanded: false
    });
    expect(document.documentElement.dataset.mode).toBe("inline");

    expect(document.documentElement.dataset.palette).toBe("flyme");
    expect(redraws).toHaveLength(2);
    expect(redraws[1]).toEqual({ theme: "light", chart1: "#4285f4", sliderValue: "8" });
  });

  it("biliscriptSeek 校验有限非负秒数，在独立窗口中跨窗口驱动原视频页播放器跳播并静默丢弃非法与伪造消息", () => {
    vi.stubGlobal("IntersectionObserver", undefined);

    expect(parseWidgetSeekSeconds(0)).toBe(0);
    expect(Object.is(parseWidgetSeekSeconds(-0), 0)).toBe(true);
    expect(parseWidgetSeekSeconds(125.5)).toBe(125.5);
    expect(parseWidgetSeekSeconds(-1)).toBeNull();
    expect(parseWidgetSeekSeconds(Number.NaN)).toBeNull();
    expect(parseWidgetSeekSeconds(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseWidgetSeekSeconds(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(parseWidgetSeekSeconds("42")).toBeNull();

    const session = createSandboxBootstrapSession('<button type="button" id="seek-btn">跳播</button>');
    expect(session.callSeek(125.5)).toBe(true);
    expect(session.callSeek(0)).toBe(true);
    expect(session.callSeek(-5)).toBe(false);
    expect(session.callSeek(Number.NaN)).toBe(false);
    expect(session.callSeek(Number.POSITIVE_INFINITY)).toBe(false);
    expect(session.callSeek("12")).toBe(false);
    expect(session.posted.filter((m) => m.type === "biliscript-widget:seek")).toEqual([
      { widgetId: "w-bootstrap-test", type: "biliscript-widget:seek", seconds: 125.5 },
      { widgetId: "w-bootstrap-test", type: "biliscript-widget:seek", seconds: 0 }
    ]);

    const video = document.createElement("video");
    let paused = true;
    const playSpy = vi.fn(async () => {
      paused = false;
    });
    Object.defineProperty(video, "paused", { get: () => paused, configurable: true });
    Object.defineProperty(video, "play", { value: playSpy, configurable: true });
    document.body.appendChild(video);

    const { detachedDoc, detachedWin, focusSpy, dispatchMessage } = createMockDetachedHost();
    setActiveReaderHost(detachedDoc, detachedWin);
    setWidgetSeekHandler((seconds) => {
      jumpReadingTarget(seconds);
    });

    const readingView = detachedDoc.createElement("div");
    readingView.id = "biliscript-reading-view";
    readingView.innerHTML = renderMarkdown("```widget\n<button type=\"button\">跳至 01:32</button>\n```");
    detachedDoc.body.appendChild(readingView);
    hydrateMarkdownContent(readingView);

    const block = readingView.querySelector(".biliscript-md-widget")!;
    const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
    const widgetId = block.getAttribute("data-biliscript-widget-id")!;
    const { fakeWindow } = stubFrameWindow(iframe);
    dispatchMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });

    dispatchMessage(fakeWindow, { type: "biliscript-widget:seek", widgetId, seconds: 92.5 });
    expect(video.currentTime).toBe(92.5);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalled();

    dispatchMessage({} as Window, { type: "biliscript-widget:seek", widgetId, seconds: 10 });
    dispatchMessage(fakeWindow, { type: "biliscript-widget:seek", widgetId: "wrong-id", seconds: 10 });
    dispatchMessage(fakeWindow, { type: "biliscript-widget:seek", widgetId, seconds: -3 });
    dispatchMessage(fakeWindow, { type: "biliscript-widget:seek", widgetId, seconds: Number.NaN });
    dispatchMessage(fakeWindow, { type: "biliscript-widget:seek", widgetId, seconds: Number.POSITIVE_INFINITY });
    dispatchMessage(fakeWindow, { type: "biliscript-widget:seek", widgetId, seconds: "15" });

    expect(video.currentTime).toBe(92.5);
    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it("键盘 Tab 可自然进出微件且沙箱内按 Escape 逃逸焦点回宿主卡片工具栏，伪造 escape 不可抢焦", () => {
    vi.stubGlobal("IntersectionObserver", undefined);

    const session = createSandboxBootstrapSession('<button type="button" id="inner-btn">演示</button>');
    const innerBtn = session.rootEl.querySelector<HTMLButtonElement>("#inner-btn")!;
    innerBtn.focus();
    expect(document.activeElement).toBe(innerBtn);

    session.pressEscape(innerBtn);
    expect(document.activeElement).not.toBe(innerBtn);
    expect(session.posted.some((m) => m.type === "biliscript-widget:escape")).toBe(true);

    const hostRoot = document.createElement("div");
    const outsideBtn = document.createElement("button");
    outsideBtn.textContent = "外部按钮";
    hostRoot.innerHTML = renderMarkdown("```widget\n<input type=\"range\" aria-label=\"频率\">\n```");
    hostRoot.appendChild(outsideBtn);
    document.body.appendChild(hostRoot);
    hydrateMarkdownContent(hostRoot);

    const block = hostRoot.querySelector(".biliscript-md-widget")!;
    const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
    const widgetId = block.getAttribute("data-biliscript-widget-id")!;
    expect(iframe.getAttribute("tabindex")).toBeNull();

    const { fakeWindow } = stubFrameWindow(iframe);
    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });

    outsideBtn.focus();
    expect(document.activeElement).toBe(outsideBtn);

    dispatchFrameMessage({} as Window, { type: "biliscript-widget:escape", widgetId });
    expect(document.activeElement).toBe(outsideBtn);

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:escape", widgetId });
    const copyBtn = block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-copy")!;
    expect(document.activeElement).toBe(copyBtn);
  });
});

describe("交互工具参数与播放订阅", () => {
  it("参数和订阅限于匹配工具的专用端口，拒绝父窗口广播和越权操作", () => {
    const snapshot = { type: "biliscript-widget:state", widgetId: "a", state: { 踏频: 91, 单位: "转/分", 对照: true } };
    const watch = { type: "biliscript-widget:watch", widgetId: "a", enabled: true };
    expect(parseWidgetPortMessage(snapshot, "a")).toEqual(snapshot);
    expect(parseWidgetPortMessage(snapshot, "b")).toBeNull();
    expect(parseWidgetToHostMessage(snapshot)).toBeNull();
    expect(parseWidgetToHostMessage(watch)).toBeNull();
    expect(parseWidgetPortMessage({ ...watch, enabled: "false" }, "a")).toBeNull();
    expect(parseWidgetPortMessage({ type: "biliscript-widget:seek", widgetId: "a", seconds: 22 }, "a")).toBeNull();
  });

  it.each([
    null, ["数组"], { 附件: {} }, { 无穷: Infinity }, { constructor: "覆盖" }, { "": 1 },
    { ["键".repeat(49)]: 1 }, { 值: "x".repeat(257) },
    Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i, true])),
    Object.fromEntries(Array.from({ length: 6 }, (_, i) => [i, "字".repeat(250)]))
  ])("拒绝超出扁平参数契约的完整快照 %#", (state) => {
    expect(parseWidgetPortMessage({ type: "biliscript-widget:state", widgetId: "a", state }, "a")).toBeNull();
  });
});

describe("长对话 LRU 休眠保高回收、独立窗口 adoptNode 自愈与拆除零泄漏", () => {
  it("超出 3 个活跃实例时卸载离屏微件，唤醒后恢复该微件的高度和参数", async () => {
    expect(WIDGET_MAX_ACTIVE_INSTANCES).toBe(3);

    const chatList = document.createElement("div");
    chatList.className = "chat-messages";
    chatList.innerHTML = renderMarkdown([
      "```widget\n<div>w1</div>\n```",
      "",
      "```widget\n<div>w2</div>\n```",
      "",
      "```widget\n<div>w3</div>\n```",
      "",
      "```widget\n<div>w4</div>\n```"
    ].join("\n"));
    document.body.appendChild(chatList);

    const blocks = Array.from(chatList.querySelectorAll(".biliscript-md-widget"));
    setRect(blocks[0]!, 40);
    setRect(blocks[1]!, 240);
    setRect(blocks[2]!, 440);
    setRect(blocks[3]!, window.innerHeight + 400);

    hydrateMarkdownContent(chatList);

    expect(chatList.querySelectorAll("iframe")).toHaveLength(3);
    expect(blocks[3]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("pending");

    const iframe0 = blocks[0]!.querySelector<HTMLIFrameElement>("iframe")!;
    const id0 = blocks[0]!.getAttribute("data-biliscript-widget-id")!;
    const { fakeWindow: win0, postMessage } = stubFrameWindow(iframe0);
    dispatchFrameMessage(win0, { type: "biliscript-widget:ready", widgetId: id0 });
    dispatchFrameMessage(win0, { type: "biliscript-widget:resize", widgetId: id0, height: 240 });
    const port = postMessage.mock.calls[0]![2][0] as MessagePort;
    port.postMessage({ type: "biliscript-widget:state", widgetId: id0, state: { 踏频: 91 } });
    await vi.waitFor(() => expect(getWidgetParameters(blocks[0]!)).toEqual({ 踏频: 91 }));

    const iframe1 = blocks[1]!.querySelector<HTMLIFrameElement>("iframe")!;
    const id1 = blocks[1]!.getAttribute("data-biliscript-widget-id")!;
    const win1 = stubFrameWindow(iframe1).fakeWindow;
    dispatchFrameMessage(win1, { type: "biliscript-widget:ready", widgetId: id1 });
    dispatchFrameMessage(win1, { type: "biliscript-widget:resize", widgetId: id1, height: 180 });

    const iframe2 = blocks[2]!.querySelector<HTMLIFrameElement>("iframe")!;
    const id2 = blocks[2]!.getAttribute("data-biliscript-widget-id")!;
    const win2 = stubFrameWindow(iframe2).fakeWindow;
    dispatchFrameMessage(win2, { type: "biliscript-widget:ready", widgetId: id2 });
    dispatchFrameMessage(win2, { type: "biliscript-widget:resize", widgetId: id2, height: 210 });

    setRect(blocks[0]!, -400);
    triggerObserversFor(blocks[0]!, false);
    setRect(blocks[3]!, 500);
    triggerObserversFor(blocks[3]!, true);

    expect(chatList.querySelectorAll("iframe")).toHaveLength(3);
    expect(blocks[0]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("hibernated");
    expect(blocks[0]!.querySelector("iframe")).toBeNull();
    const hibernated0 = blocks[0]!.querySelector<HTMLElement>(".biliscript-md-widget-hibernated")!;
    expect(hibernated0).not.toBeNull();
    expect(hibernated0.style.height).toBe("240px");
    expect(hibernated0.style.minHeight).toBe("240px");
    expect(blocks[0]!.querySelector(`${WIDGET_SOURCE_SELECTOR} code`)?.textContent).toContain("<div>w1</div>");

    blocks[1]!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    setRect(blocks[2]!, -400);
    triggerObserversFor(blocks[2]!, false);

    setRect(blocks[0]!, 80);
    const listenerCount = globalThis.__BILISCRIPT_ACTIVE_HOST__?.listeners.size;
    blocks[0]!.querySelector<HTMLButtonElement>(".biliscript-md-widget-wake-btn")!.click();

    expect(chatList.querySelectorAll("iframe")).toHaveLength(3);
    expect(blocks[0]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("loading");
    const restoredIframe0 = blocks[0]!.querySelector<HTMLIFrameElement>("iframe")!;
    expect(restoredIframe0).not.toBeNull();
    expect(restoredIframe0.style.height).toBe("240px");
    const restoredWin0 = stubFrameWindow(restoredIframe0);
    dispatchFrameMessage(restoredWin0.fakeWindow, { type: "biliscript-widget:ready", widgetId: id0 });
    expect(blocks[0]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("done");
    expect(restoredWin0.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "biliscript-widget:init", html: "<div>w1</div>\n", state: { 踏频: 91 } }),
      "*",
      [expect.any(MessagePort)]
    );

    expect(blocks[1]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("done");
    expect(blocks[2]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("hibernated");
    expect(blocks[2]!.querySelector<HTMLElement>(".biliscript-md-widget-hibernated")?.style.height).toBe("210px");

    setRect(blocks[1]!, -400);
    triggerObserversFor(blocks[1]!, false);
    setRect(blocks[2]!, 120);
    triggerObserversFor(blocks[2]!, true);

    expect(globalThis.__BILISCRIPT_ACTIVE_HOST__?.listeners.size).toBe(listenerCount);
    expect(blocks[2]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("loading");
    expect(blocks[2]!.querySelector<HTMLIFrameElement>("iframe")?.style.height).toBe("210px");
    expect(blocks[1]!.getAttribute(WIDGET_BLOCK_ATTR)).toBe("hibernated");
    expect(blocks[1]!.querySelector<HTMLElement>(".biliscript-md-widget-hibernated")?.style.height).toBe("180px");
  });

  it("独立窗口 adoptNode 搬移与关闭归位后自动重载自愈、维持跳播与主题同步，且零残余监听或观察者", () => {
    const video = document.createElement("video");
    const playSpy = vi.fn(async () => {});
    Object.defineProperty(video, "paused", { get: () => true, configurable: true });
    Object.defineProperty(video, "play", { value: playSpy, configurable: true });
    document.body.appendChild(video);

    setWidgetSeekHandler((seconds) => {
      jumpReadingTarget(seconds);
    });

    const readingView = document.createElement("div");
    readingView.id = "biliscript-reading-view";
    readingView.dataset.theme = "light";
    readingView.innerHTML = renderMarkdown([
      "```svg",
      "<svg viewBox=\"0 0 100 40\"><rect width=\"80\" height=\"20\" fill=\"currentColor\"/></svg>",
      "```",
      "",
      "```widget",
      "<button type=\"button\">跳播</button>",
      "```"
    ].join("\n"));
    const rootHost = document.createElement("div");
    rootHost.id = "biliscript-root";
    rootHost.appendChild(readingView);
    document.body.appendChild(rootHost);

    const svgBlock = readingView.querySelector(".biliscript-md-svg")!;
    const widgetBlock = readingView.querySelector(".biliscript-md-widget")!;
    setRect(svgBlock, 20);
    setRect(widgetBlock, 100);
    hydrateMarkdownContent(readingView);

    expect(svgBlock.getAttribute(SVG_BLOCK_ATTR)).toBe("done");
    const iframe = widgetBlock.querySelector<HTMLIFrameElement>("iframe")!;
    const widgetId = widgetBlock.getAttribute("data-biliscript-widget-id")!;
    const openerStub = stubFrameWindow(iframe);
    dispatchFrameMessage(openerStub.fakeWindow, { type: "biliscript-widget:ready", widgetId });
    expect(widgetBlock.getAttribute(WIDGET_BLOCK_ATTR)).toBe("done");

    const { detachedDoc, detachedWin, getMessageListenerCount, dispatchMessage } = createMockDetachedHost();
    state.reader.setTheme("dark");
    readingView.dataset.theme = "dark";
    mountViewInDetachedHost(
      readingView,
      { window: detachedWin, document: detachedDoc, actualMode: "pip" },
      { title: "独立窗口测试" }
    );

    expect(readingView.ownerDocument).toBe(detachedDoc);
    expect(svgBlock.getAttribute(SVG_BLOCK_ATTR)).toBe("done");
    expect(getMessageListenerCount()).toBe(1);

    const detachedStub = stubFrameWindow(iframe);
    dispatchMessage(detachedStub.fakeWindow, { type: "biliscript-widget:ready", widgetId });
    expect(detachedStub.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "biliscript-widget:init",
        widgetId,
        theme: "dark",
        html: "<button type=\"button\">跳播</button>\n"
      }),
      "*",
      [expect.any(MessagePort)]
    );

    dispatchMessage(detachedStub.fakeWindow, { type: "biliscript-widget:seek", widgetId, seconds: 48 });
    expect(video.currentTime).toBe(48);
    expect(playSpy).toHaveBeenCalledTimes(1);

    state.reader.setTheme("light");
    applyReadingViewPresentation();
    expect(detachedStub.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "biliscript-widget:theme", widgetId, theme: "light" }),
      "*"
    );

    const observersBeforeClose = Array.from(IOStub.instances);
    teardownDetachedViewHost({
      readingView,
      rootId: "biliscript-root",
      closeWindow: false,
      detachedDoc
    });

    expect(getMessageListenerCount()).toBe(0);
    expect(observersBeforeClose.every((obs) => obs.disconnected)).toBe(true);
    expect(readingView.ownerDocument).toBe(document);
    expect(svgBlock.getAttribute(SVG_BLOCK_ATTR)).toBe("done");

    const redockedStub = stubFrameWindow(iframe);
    dispatchFrameMessage(redockedStub.fakeWindow, { type: "biliscript-widget:ready", widgetId });
    expect(redockedStub.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "biliscript-widget:init",
        widgetId,
        theme: "light",
        html: "<button type=\"button\">跳播</button>\n"
      }),
      "*",
      [expect.any(MessagePort)]
    );

    dispatchFrameMessage(redockedStub.fakeWindow, { type: "biliscript-widget:seek", widgetId, seconds: 64 });
    expect(video.currentTime).toBe(64);
  });

  it("局部清理保留同窗其他工具，已脱离文档的工具重新插入后仍忽略旧消息", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown("```widget\n<div>A</div>\n```\n\n```widget\n<div>B</div>\n```");
    document.body.appendChild(root);
    hydrateMarkdownContent(root);
    const [first, second] = root.querySelectorAll(".biliscript-md-widget");
    expect(first.querySelector("iframe")).not.toBeNull();
    const frame = second.querySelector("iframe")!;
    const { fakeWindow, postMessage } = stubFrameWindow(frame);
    const widgetId = second.getAttribute("data-biliscript-widget-id")!;

    disposeAllWidgets(first);
    expect(first.querySelector("iframe")).toBeNull();
    expect(second.querySelector("iframe")).toBe(frame);
    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });
    expect(postMessage).toHaveBeenCalledOnce();

    second.remove();
    syncMountedWidgetThemes(root);
    root.appendChild(second);
    expect(second.querySelector("iframe")).toBe(frame);
    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });
    expect(postMessage).toHaveBeenCalledOnce();
    expect(syncMountedWidgetThemes(root)).toBe(0);
  });

  it("切换视频分 P 与关闭文摘面板时清理全部活跃沙箱实例、握手定时器与消息监听", () => {
    vi.useFakeTimers();
    vi.stubGlobal("IntersectionObserver", undefined);

    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    view.innerHTML = renderMarkdown("```widget\n<div>part-1</div>\n```");
    document.body.appendChild(view);
    hydrateMarkdownContent(view);
    expect(view.querySelectorAll("iframe")).toHaveLength(1);

    handleReaderPresenterNotification({ kind: "reset" });
    expect(view.querySelector("iframe")).toBeNull();

    vi.advanceTimersByTime(WIDGET_HANDSHAKE_TIMEOUT_MS + 200);
    expect(view.querySelector(".biliscript-md-widget-fallback")).toBeNull();

    view.innerHTML = renderMarkdown("```widget\n<div>part-2</div>\n```");
    hydrateMarkdownContent(view);
    expect(view.querySelectorAll("iframe")).toHaveLength(1);

    closeReadingView();
    expect(view.querySelector("iframe")).toBeNull();
  });
});
