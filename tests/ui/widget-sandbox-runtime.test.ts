import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDesktopReaderWidgets } from "../../apps/extension/src/ui/desktop-widgets.js";
import { hydrateMarkdownContent, renderMarkdown, WIDGET_BLOCK_ATTR } from "@biliscript/reader/ui/markdown";
import { resetWidgetHydratorForTests } from "../../apps/extension/src/ui/lazy-widget.js";
import {
  disposeAllWidgets,
  resetWidgetBridgeForTests
} from "../../apps/extension/src/ui/widget-render.js";
import {
  WIDGET_SANDBOX_BASE_CSS,
  WIDGET_SANDBOX_BOOTSTRAP_JS,
  type WidgetSandboxApi,
  type WidgetVisibilityDetail
} from "../../apps/extension/src/ui/widget-sandbox-runtime.mjs";
import { WIDGET_SANDBOX_CSS } from "../../apps/extension/src/ui/widget-sandbox-doc.js";
import { buildWidgetSandboxTokensCss } from "../../scripts/build-widget-sandbox-tokens.mjs";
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

class ROStub {
  static instances: ROStub[] = [];
  readonly targets = new Set<Element>();
  disconnected = false;
  constructor(private readonly cb: ResizeObserverCallback) {
    ROStub.instances.push(this);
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
  trigger(target: Element, width: number, height: number): void {
    this.cb(
      [{ target, contentRect: { width, height } } as unknown as ResizeObserverEntry],
      this as never
    );
  }
}

interface MockMediaQuery {
  query: string;
  matches: boolean;
  listeners: Set<() => void>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  fire: () => void;
}

function createMatchMediaHarness() {
  const queries: MockMediaQuery[] = [];
  const matchMedia = vi.fn((query: string) => {
    const listeners = new Set<() => void>();
    const mq: MockMediaQuery = {
      query,
      matches: true,
      listeners,
      addEventListener: vi.fn((_type: string, cb: () => void) => {
        listeners.add(cb);
      }),
      removeEventListener: vi.fn((_type: string, cb: () => void) => {
        listeners.delete(cb);
      }),
      fire: () => {
        for (const cb of [...listeners]) {
          cb();
        }
      }
    };
    queries.push(mq);
    return mq as unknown as MediaQueryList;
  });
  return { queries, matchMedia };
}

function createCanvasMock(widthAttr = 300, heightAttr = 150, rectWidth = 0, rectHeight = 0) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("width", String(widthAttr));
  canvas.setAttribute("height", String(heightAttr));
  canvas.getBoundingClientRect = () =>
    ({
      top: 0,
      left: 0,
      right: rectWidth,
      bottom: rectHeight,
      width: rectWidth,
      height: rectHeight,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect;
  const ctx = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn()
  } as unknown as CanvasRenderingContext2D;
  vi.spyOn(canvas, "getContext").mockReturnValue(ctx);
  return { canvas, ctx };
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

interface RuntimeSessionOptions {
  dpr?: number;
  matchMedia?: ((query: string) => MediaQueryList) | undefined;
  resizeObserver?: typeof ResizeObserver | undefined;
  autoInit?: boolean;
}

function createRuntimeSession(options: RuntimeSessionOptions = {}) {
  const posted: Array<Record<string, unknown>> = [];
  const winListeners = new Map<string, Array<(event: unknown) => void>>();
  const docListeners: Array<{ type: string; handler: EventListenerOrEventListenerObject }> = [];
  const fakeUntrusted = { name: "untrusted" };
  const fakeParent = {
    postMessage: (msg: Record<string, unknown>) => {
      posted.push(msg);
    }
  };
  let currentDpr = options.dpr ?? 1;
  const fakeWindow: {
    parent: typeof fakeParent;
    devicePixelRatio?: number | undefined;
    matchMedia?: ((query: string) => MediaQueryList) | undefined;
    biliscript?: WidgetSandboxApi | undefined;
    addEventListener: (type: string, handler: (event: unknown) => void) => void;
    dispatchEvent: (event: Event) => boolean;
  } = {
    parent: fakeParent,
    get devicePixelRatio() {
      return currentDpr;
    },
    set devicePixelRatio(value: number | undefined) {
      currentDpr = value ?? 1;
    },
    matchMedia: options.matchMedia,
    addEventListener: (type, handler) => {
      const list = winListeners.get(type) ?? [];
      list.push(handler);
      winListeners.set(type, list);
    },
    dispatchEvent: (event) => {
      for (const handler of [...(winListeners.get(event.type) ?? [])]) {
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
  document.documentElement.setAttribute("data-widget-id", "w-runtime-test");

  const boot = new Function(
    "window",
    "document",
    "location",
    "ResizeObserver",
    "requestAnimationFrame",
    WIDGET_SANDBOX_BOOTSTRAP_JS
  );
  boot(fakeWindow, sandboxDoc, { search: "" }, options.resizeObserver, undefined);

  const sendFrom = (source: unknown, data: Record<string, unknown>) => {
    for (const handler of [...(winListeners.get("message") ?? [])]) {
      handler({ source, data });
    }
  };
  const sendFromHost = (data: Record<string, unknown>) => sendFrom(fakeParent, data);
  const sendFromUntrusted = (data: Record<string, unknown>) => sendFrom(fakeUntrusted, data);

  if (options.autoInit !== false) {
    sendFromHost({
      type: "biliscript-widget:init",
      widgetId: "w-runtime-test",
      theme: "light",
      tokens: {},
      html: '<canvas id="plot"></canvas>'
    });
  }

  return {
    rootEl,
    fakeWindow,
    posted,
    setDpr: (dpr: number) => {
      currentDpr = dpr;
    },
    sendFromHost,
    sendFromUntrusted,
    firePageHide: () => {
      fakeWindow.dispatchEvent(new Event("pagehide"));
    },
    cleanup: () => {
      for (const entry of docListeners.splice(0)) {
        document.removeEventListener(entry.type, entry.handler);
      }
      rootEl.remove();
      document.documentElement.removeAttribute("data-widget-id");
      document.documentElement.removeAttribute("data-theme");
      document.documentElement.removeAttribute("data-palette");
      document.documentElement.removeAttribute("data-mode");
      document.documentElement.removeAttribute("data-visibility");
      document.documentElement.classList.remove("dark", "bs-paused");
    }
  };
}

let activeCleanups: Array<() => void> = [];

beforeEach(() => {
  installDesktopReaderWidgets();
  resetModuleState();
  resetWidgetHydratorForTests();
  resetWidgetBridgeForTests();
  document.body.innerHTML = "";
  IOStub.instances.length = 0;
  ROStub.instances.length = 0;
  vi.stubGlobal("IntersectionObserver", IOStub);
});

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
  resetWidgetHydratorForTests();
  resetWidgetBridgeForTests();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("微件沙箱默认触控护栏与离屏暂停样式预算", () => {
  it("注入 button touch-action: manipulation、canvas/svg touch-action: pan-y 与 html.bs-paused 动画暂停规则且处于 @layer 预算内", () => {
    expect(WIDGET_SANDBOX_BASE_CSS.startsWith("@layer {")).toBe(true);
    expect(WIDGET_SANDBOX_BASE_CSS).toMatch(/button,\.btn\{[^}]*touch-action:manipulation/);
    expect(WIDGET_SANDBOX_BASE_CSS).toMatch(/canvas,svg\{[^}]*touch-action:pan-y/);
    expect(WIDGET_SANDBOX_BASE_CSS).not.toMatch(/#root\{[^}]*touch-action:pan-y/);
    expect(WIDGET_SANDBOX_BASE_CSS).toContain(
      "html.bs-paused *,html.bs-paused ::before,html.bs-paused ::after{animation-play-state:paused!important}"
    );

    const encoder = new TextEncoder();
    const tokens = buildWidgetSandboxTokensCss(process.cwd());
    expect(encoder.encode(WIDGET_SANDBOX_BASE_CSS).byteLength).toBeLessThanOrEqual(4224);
    expect(encoder.encode(WIDGET_SANDBOX_CSS).byteLength).toBeLessThanOrEqual(7168);
    expect(WIDGET_SANDBOX_CSS.startsWith(tokens)).toBe(true);
  });
});

describe("Canvas 高 DPI 缩放与防闪烁辅助", () => {
  it("按初始 DPR 缩放画布、在 DPR 变化时重绑 matchMedia 并清理旧监听、在 ResizeObserver 重设尺寸后同步重绘", () => {
    const mm = createMatchMediaHarness();
    const session = createRuntimeSession({
      dpr: 2,
      matchMedia: mm.matchMedia,
      resizeObserver: ROStub as unknown as typeof ResizeObserver
    });
    activeCleanups.push(session.cleanup);

    const { canvas, ctx } = createCanvasMock(200, 100);
    const draw = vi.fn();
    const dispose = session.fakeWindow.biliscript!.observeCanvas(canvas, draw);

    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(200);
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenLastCalledWith(ctx, { width: 200, height: 100, dpr: 2 });
    expect(mm.queries).toHaveLength(1);
    expect(mm.queries[0]!.query).toBe("(resolution: 2dppx)");

    const canvasObserver = ROStub.instances.find((obs) => obs.targets.has(canvas))!;
    expect(canvasObserver).toBeDefined();

    session.setDpr(3);
    mm.queries[0]!.fire();

    expect(mm.queries[0]!.removeEventListener).toHaveBeenCalledTimes(1);
    expect(mm.queries[0]!.listeners.size).toBe(0);
    expect(mm.queries).toHaveLength(2);
    expect(mm.queries[1]!.query).toBe("(resolution: 3dppx)");
    expect(canvas.width).toBe(600);
    expect(canvas.height).toBe(300);
    expect(ctx.setTransform).toHaveBeenLastCalledWith(3, 0, 0, 3, 0, 0);
    expect(draw).toHaveBeenCalledTimes(2);
    expect(draw).toHaveBeenLastCalledWith(ctx, { width: 200, height: 100, dpr: 3 });

    canvasObserver.trigger(canvas, 320, 140);
    expect(canvas.width).toBe(960);
    expect(canvas.height).toBe(420);
    expect(ctx.setTransform).toHaveBeenLastCalledWith(3, 0, 0, 3, 0, 0);
    expect(draw).toHaveBeenCalledTimes(3);
    expect(draw).toHaveBeenLastCalledWith(ctx, { width: 320, height: 140, dpr: 3 });

    dispose();
    expect(canvasObserver.disconnected).toBe(true);
    expect(mm.queries[1]!.removeEventListener).toHaveBeenCalledTimes(1);
    expect(mm.queries[1]!.listeners.size).toBe(0);

    canvasObserver.trigger(canvas, 400, 200);
    mm.queries[1]!.fire();
    expect(draw).toHaveBeenCalledTimes(3);
  });

  it("在 matchMedia 不可用或抛错时平稳降级且 pagehide 自动清理观察者", () => {
    const session = createRuntimeSession({
      dpr: 1.5,
      matchMedia: undefined,
      resizeObserver: ROStub as unknown as typeof ResizeObserver
    });
    activeCleanups.push(session.cleanup);

    const { canvas } = createCanvasMock(100, 80);
    const draw = vi.fn();
    expect(() => session.fakeWindow.biliscript!.observeCanvas(canvas, draw)).not.toThrow();
    expect(canvas.width).toBe(150);
    expect(canvas.height).toBe(120);
    expect(draw).toHaveBeenCalledTimes(1);

    const canvasObserver = ROStub.instances.find((obs) => obs.targets.has(canvas))!;
    session.firePageHide();
    expect(canvasObserver.disconnected).toBe(true);
    expect(ROStub.instances.every((obs) => obs.disconnected)).toBe(true);
  });

  it("matchMedia 抛异常时不中断初次渲染", () => {
    const session = createRuntimeSession({
      dpr: 2,
      matchMedia: () => {
        throw new Error("unsupported");
      },
      resizeObserver: undefined
    });
    activeCleanups.push(session.cleanup);

    const { canvas } = createCanvasMock(120, 60);
    const draw = vi.fn();
    expect(() => session.fakeWindow.biliscript!.observeCanvas(canvas, draw)).not.toThrow();
    expect(canvas.width).toBe(240);
    expect(canvas.height).toBe(120);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("DPR > 1 修改属性尺寸引起布局膨胀时锁定 style.width 与 aspectRatio 并在 dispose 后还原", () => {
    const session = createRuntimeSession({
      dpr: 2,
      matchMedia: undefined,
      resizeObserver: undefined
    });
    activeCleanups.push(session.cleanup);

    const canvas = document.createElement("canvas");
    canvas.setAttribute("width", "200");
    canvas.setAttribute("height", "100");
    canvas.width = 200;
    canvas.height = 100;
    const ctx = { setTransform: vi.fn() } as unknown as CanvasRenderingContext2D;
    vi.spyOn(canvas, "getContext").mockReturnValue(ctx);
    vi.spyOn(canvas, "getBoundingClientRect").mockImplementation(() => ({
      width: canvas.width,
      height: canvas.height,
      top: 0,
      left: 0,
      right: canvas.width,
      bottom: canvas.height,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect);

    const draw = vi.fn();
    const dispose = session.fakeWindow.biliscript!.observeCanvas(canvas, draw);
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(200);
    expect(canvas.style.width).toBe("200px");
    expect(canvas.style.aspectRatio).toBe("200 / 100");

    dispose();
    expect(canvas.style.width).toBe("");
    expect(canvas.style.aspectRatio).toBe("");
  });

  it("getContext 返回 null 或尺寸为 0 时早退，且兼容旧版 matchMedia addListener/removeListener", () => {
    const legacyListeners = new Set<() => void>();
    const addListener = vi.fn((cb: () => void) => legacyListeners.add(cb));
    const removeListener = vi.fn((cb: () => void) => legacyListeners.delete(cb));
    const legacyMatchMedia = vi.fn((query: string) => ({
      query,
      matches: true,
      addListener,
      removeListener
    }) as unknown as MediaQueryList);

    const session = createRuntimeSession({
      dpr: 2,
      matchMedia: legacyMatchMedia,
      resizeObserver: undefined
    });
    activeCleanups.push(session.cleanup);

    const noCtxCanvas = document.createElement("canvas");
    vi.spyOn(noCtxCanvas, "getContext").mockReturnValue(null);
    const drawNoCtx = vi.fn();
    session.fakeWindow.biliscript!.observeCanvas(noCtxCanvas, drawNoCtx);
    expect(drawNoCtx).not.toHaveBeenCalled();

    const zeroCanvas = document.createElement("canvas");
    zeroCanvas.setAttribute("width", "0");
    zeroCanvas.setAttribute("height", "0");
    const ctx = { setTransform: vi.fn() } as unknown as CanvasRenderingContext2D;
    vi.spyOn(zeroCanvas, "getContext").mockReturnValue(ctx);
    vi.spyOn(zeroCanvas, "getBoundingClientRect").mockReturnValue({
      width: 0,
      height: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect);
    const drawZero = vi.fn();
    const disposeZero = session.fakeWindow.biliscript!.observeCanvas(zeroCanvas, drawZero);
    expect(drawZero).not.toHaveBeenCalled();
    expect(addListener).toHaveBeenCalledTimes(1);

    disposeZero();
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(legacyListeners.size).toBe(0);
  });

  it("visibility 单个回调抛错时不阻断后续回调与 biliscript:visibility 事件派发", () => {
    const session = createRuntimeSession();
    activeCleanups.push(session.cleanup);

    const second = vi.fn();
    const eventSpy = vi.fn();
    session.fakeWindow.biliscript!.onVisibilityChange(() => {
      throw new Error("listener boom");
    });
    session.fakeWindow.biliscript!.onVisibilityChange(second);
    session.fakeWindow.addEventListener("biliscript:visibility", eventSpy);

    session.sendFromHost({
      type: "biliscript-widget:visibility",
      widgetId: "w-runtime-test",
      paused: true
    });
    expect(second).toHaveBeenCalledWith({ visibility: "paused", paused: true });
    expect(eventSpy).toHaveBeenCalledTimes(1);
    expect(session.posted.some((msg) => msg.type === "biliscript-widget:error")).toBe(true);
  });
});

describe("离屏暂停联动", () => {
  it("沙箱收到 visibility 消息后切换 bs-paused/data-visibility、不改 style 属性、派发事件并拒绝非法消息", () => {
    const session = createRuntimeSession({ autoInit: false });
    activeCleanups.push(session.cleanup);

    const events: WidgetVisibilityDetail[] = [];
    const callbackDetails: WidgetVisibilityDetail[] = [];
    session.fakeWindow.addEventListener("biliscript:visibility", (event) => {
      events.push((event as CustomEvent<WidgetVisibilityDetail>).detail);
    });
    const unsub = session.fakeWindow.biliscript!.onVisibilityChange((detail) => {
      callbackDetails.push(detail);
    });

    session.sendFromHost({
      type: "biliscript-widget:visibility",
      widgetId: "w-runtime-test",
      paused: true
    });
    expect(document.documentElement.classList.contains("bs-paused")).toBe(false);
    expect(events).toHaveLength(0);

    session.sendFromHost({
      type: "biliscript-widget:init",
      widgetId: "w-runtime-test",
      theme: "light",
      tokens: {},
      html: "<div>widget</div>"
    });
    document.documentElement.setAttribute("style", "color: red");

    expect(session.fakeWindow.biliscript!.visibility).toBe("visible");
    expect(session.fakeWindow.biliscript!.paused).toBe(false);
    expect(document.documentElement.dataset.visibility).toBe("visible");

    session.sendFromUntrusted({
      type: "biliscript-widget:visibility",
      widgetId: "w-runtime-test",
      paused: true
    });
    session.sendFromHost({
      type: "biliscript-widget:visibility",
      widgetId: "wrong-id",
      paused: true
    });
    session.sendFromHost({
      type: "biliscript-widget:visibility",
      widgetId: "w-runtime-test",
      paused: "true"
    });
    expect(document.documentElement.classList.contains("bs-paused")).toBe(false);
    expect(events).toHaveLength(0);

    session.sendFromHost({
      type: "biliscript-widget:visibility",
      widgetId: "w-runtime-test",
      paused: true
    });
    expect(document.documentElement.classList.contains("bs-paused")).toBe(true);
    expect(document.documentElement.dataset.visibility).toBe("paused");
    expect(document.documentElement.getAttribute("style")).toBe("color: red");
    expect(session.fakeWindow.biliscript!.visibility).toBe("paused");
    expect(session.fakeWindow.biliscript!.paused).toBe(true);
    expect(events).toEqual([{ visibility: "paused", paused: true }]);
    expect(callbackDetails).toEqual([{ visibility: "paused", paused: true }]);

    session.sendFromHost({
      type: "biliscript-widget:visibility",
      widgetId: "w-runtime-test",
      paused: true
    });
    expect(events).toHaveLength(1);

    unsub();
    session.sendFromHost({
      type: "biliscript-widget:visibility",
      widgetId: "w-runtime-test",
      paused: false
    });
    expect(document.documentElement.classList.contains("bs-paused")).toBe(false);
    expect(document.documentElement.dataset.visibility).toBe("visible");
    expect(session.fakeWindow.biliscript!.visibility).toBe("visible");
    expect(events).toEqual([
      { visibility: "paused", paused: true },
      { visibility: "visible", paused: false }
    ]);
    expect(callbackDetails).toHaveLength(1);
    document.documentElement.removeAttribute("style");
  });

  it("宿主复用 lifecycleObserver：未水合前不发暂停，水合后离屏发送暂停、回视口发送恢复，弹窗态保持可见并在销毁时断开观察者", () => {
    const view = document.createElement("div");
    view.id = "biliscript-reading-view";
    view.innerHTML = renderMarkdown("```widget\n<div>animated</div>\n```");
    document.body.appendChild(view);

    const block = view.querySelector(".biliscript-md-widget")!;
    setRect(block, 80);
    hydrateMarkdownContent(view);

    const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
    const widgetId = block.getAttribute("data-biliscript-widget-id")!;
    const { fakeWindow, postMessage } = stubFrameWindow(iframe);
    const observer = IOStub.instances.find((obs) => obs.targets.has(block))!;

    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("loading");
    setRect(block, -400);
    observer.trigger(block, false);
    expect(postMessage).not.toHaveBeenCalled();

    dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });
    expect(block.getAttribute(WIDGET_BLOCK_ATTR)).toBe("done");
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenNthCalledWith(
      2,
      { type: "biliscript-widget:visibility", widgetId, paused: true },
      "*"
    );

    observer.trigger(block, false);
    expect(postMessage).toHaveBeenCalledTimes(2);

    setRect(block, 120);
    observer.trigger(block, true);
    expect(postMessage).toHaveBeenCalledTimes(3);
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "biliscript-widget:visibility", widgetId, paused: false },
      "*"
    );

    setRect(block, -400);
    observer.trigger(block, false);
    expect(postMessage).toHaveBeenCalledTimes(4);
    expect(postMessage).toHaveBeenLastCalledWith(
      { type: "biliscript-widget:visibility", widgetId, paused: true },
      "*"
    );

    disposeAllWidgets();
    expect(observer.disconnected).toBe(true);
  });

  it("弹窗放大期间忽略内联卡片离屏，关闭弹窗后若卡片仍在屏外则补发暂停", () => {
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

    try {
      const view = document.createElement("div");
      view.id = "biliscript-reading-view";
      view.innerHTML = renderMarkdown("```widget\n<div>dialog-widget</div>\n```");
      document.body.appendChild(view);

      const block = view.querySelector(".biliscript-md-widget")!;
      setRect(block, 80);
      hydrateMarkdownContent(view);

      const iframe = block.querySelector<HTMLIFrameElement>("iframe")!;
      const widgetId = block.getAttribute("data-biliscript-widget-id")!;
      const { fakeWindow, postMessage } = stubFrameWindow(iframe);
      const observer = IOStub.instances.find((obs) => obs.targets.has(block))!;

      dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:ready", widgetId });
      postMessage.mockClear();

      setRect(block, -400);
      observer.trigger(block, false);
      expect(postMessage).toHaveBeenLastCalledWith(
        { type: "biliscript-widget:visibility", widgetId, paused: true },
        "*"
      );

      block.querySelector<HTMLButtonElement>(".biliscript-md-graphic-expand")!.click();
      expect(postMessage).toHaveBeenCalledWith(
        { type: "biliscript-widget:visibility", widgetId, paused: false },
        "*"
      );

      postMessage.mockClear();
      observer.trigger(block, false);
      expect(postMessage).not.toHaveBeenCalled();

      dispatchFrameMessage(fakeWindow, { type: "biliscript-widget:escape", widgetId });
      expect(postMessage).toHaveBeenLastCalledWith(
        { type: "biliscript-widget:visibility", widgetId, paused: true },
        "*"
      );
    } finally {
      if (originalShowModal) Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalShowModal);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, "close", originalClose);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    }
  });
});
