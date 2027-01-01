// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatStreamRenderer } from "@biliscript/reader/chat/chat-stream-render";
import { createSmoothScrollFollower } from "@biliscript/reader/chat/render/smooth-scroll-follow";
import { createScrollFollowController } from "../../apps/extension/src/reader/chat/scroll-follow.js";
import { resetActiveReaderHost, setActiveReaderHost } from "@biliscript/reader/shared/active-host";

function createScrollableEl(scrollHeight = 1200, clientHeight = 400, scrollTop = 700, clientWidth = 380) {
  const el = document.createElement("div");
  let currentTop = scrollTop;
  let currentHeight = scrollHeight;
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => currentHeight
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    get: () => clientHeight
  });
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get: () => clientWidth
  });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => currentTop,
    set: (val: number) => {
      currentTop = val;
    }
  });
  el.scrollTo = vi.fn((opts?: ScrollToOptions | number, y?: number) => {
    if (typeof opts === "number") {
      currentTop = y ?? opts;
    } else if (opts && typeof opts.top === "number") {
      currentTop = opts.top;
    }
  }) as unknown as HTMLElement["scrollTo"];
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: clientWidth + 12,
      bottom: clientHeight,
      width: clientWidth + 12,
      height: clientHeight,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect;
  document.body.appendChild(el);
  return {
    el,
    setScrollHeight: (h: number) => {
      currentHeight = h;
    },
    setScrollTop: (t: number) => {
      currentTop = t;
    }
  };
}

function mockRafQueue(win: Window = window) {
  const queue = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  const rafSpy = vi.spyOn(win, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  });
  const cafSpy = vi.spyOn(win, "cancelAnimationFrame").mockImplementation((id) => {
    queue.delete(id);
  });
  const step = (time: number) => {
    const entries = Array.from(queue.entries());
    queue.clear();
    for (const [, cb] of entries) {
      cb(time);
    }
  };
  return { queue, rafSpy, cafSpy, step };
}

function mockReducedMotion(enabled: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: enabled && query === "(prefers-reduced-motion: reduce)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  });
}

describe("smooth-scroll-follow：可打断的指数插值平滑追底", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    mockReducedMotion(false);
  });

  afterEach(() => {
    resetActiveReaderHost();
    vi.restoreAllMocks();
  });

  it("按短帧指数插值平滑逼近底部并最终精准贴底，使用 instant 步进避免与 CSS smooth 冲突", () => {
    const { el } = createScrollableEl(1200, 400, 700);
    const { queue, step } = mockRafQueue();
    const follower = createSmoothScrollFollower({ element: el });

    follower.follow();
    expect(follower.isActive()).toBe(true);
    expect(queue.size).toBe(1);

    step(16);
    expect(el.scrollTop).toBeGreaterThan(710);
    expect(el.scrollTop).toBeLessThan(800);
    expect(el.scrollTo).toHaveBeenCalledWith({ top: expect.any(Number), behavior: "instant" });

    let t = 32;
    for (let i = 0; i < 40 && follower.isActive(); i += 1) {
      step(t);
      t += 16;
    }

    expect(follower.isActive()).toBe(false);
    expect(el.scrollTop).toBe(800);
    expect(queue.size).toBe(0);
  });

  it("用户向上滚轮、拖动滚动条或触发向上 scroll 时立即无条件取消追底并交还控制权", () => {
    const { el, setScrollTop } = createScrollableEl(1200, 400, 680);
    const { cafSpy, step } = mockRafQueue();
    const onUserInterrupt = vi.fn();
    const follower = createSmoothScrollFollower({ element: el, onUserInterrupt });

    follower.follow();
    step(16);
    const afterFrame1 = el.scrollTop;
    expect(afterFrame1).toBeGreaterThan(680);
    expect(follower.isActive()).toBe(true);

    const wheelUp = new Event("wheel") as WheelEvent;
    Object.defineProperty(wheelUp, "deltaY", { value: -30 });
    el.dispatchEvent(wheelUp);

    expect(follower.isActive()).toBe(false);
    expect(cafSpy).toHaveBeenCalledTimes(1);
    expect(onUserInterrupt).toHaveBeenCalledTimes(1);

    const onInterruptDrag = vi.fn();
    const follower2 = createSmoothScrollFollower({ element: el, onUserInterrupt: onInterruptDrag });
    setScrollTop(680);
    follower2.follow();
    step(32);
    const written = el.scrollTop;
    setScrollTop(written - 20);
    el.dispatchEvent(new Event("scroll"));
    expect(follower2.isActive()).toBe(false);
    expect(onInterruptDrag).toHaveBeenCalledTimes(1);
    expect(el.scrollTop).toBe(written - 20);

    const onInterruptBar = vi.fn();
    const follower3 = createSmoothScrollFollower({ element: el, onUserInterrupt: onInterruptBar });
    setScrollTop(680);
    follower3.follow();
    const pointerDown = new Event("pointerdown") as PointerEvent;
    Object.defineProperty(pointerDown, "clientX", { value: 386 });
    Object.defineProperty(pointerDown, "clientY", { value: 120 });
    el.dispatchEvent(pointerDown);
    expect(follower3.isActive()).toBe(false);
    expect(onInterruptBar).toHaveBeenCalledTimes(1);
  });

  it("减少动态模式下跳过插值直接贴底，不调度 RAF", () => {
    mockReducedMotion(true);
    const { el } = createScrollableEl(1200, 400, 680);
    const { rafSpy } = mockRafQueue();
    const follower = createSmoothScrollFollower({ element: el });

    follower.follow();
    expect(rafSpy).not.toHaveBeenCalled();
    expect(follower.isActive()).toBe(false);
    expect(el.scrollTop).toBe(800);
  });

  it("跨文档 detached window 下使用元素所在 ownerDocument.defaultView 的 RAF/CAF，销毁时清理在途帧", () => {
    const detachedQueue = new Map<number, FrameRequestCallback>();
    let detachedId = 100;
    const detachedRaf = vi.fn((cb: FrameRequestCallback) => {
      const id = detachedId++;
      detachedQueue.set(id, cb);
      return id;
    });
    const detachedCaf = vi.fn((id: number) => {
      detachedQueue.delete(id);
    });
    const detachedWin = {
      closed: false,
      requestAnimationFrame: detachedRaf,
      cancelAnimationFrame: detachedCaf,
      performance: { now: () => 100 },
      matchMedia: () => ({ matches: false })
    } as unknown as Window;

    const { el } = createScrollableEl(1200, 400, 700);
    const fakeDoc = {
      defaultView: detachedWin,
      documentElement: document.documentElement,
      getElementById: () => null
    } as unknown as Document;
    Object.defineProperty(el, "ownerDocument", {
      configurable: true,
      get: () => fakeDoc
    });

    const mainRaf = vi.spyOn(window, "requestAnimationFrame");
    const follower = createSmoothScrollFollower({ element: el });
    follower.follow();

    expect(detachedRaf).toHaveBeenCalledTimes(1);
    expect(mainRaf).not.toHaveBeenCalled();
    expect(detachedQueue.size).toBe(1);

    follower.destroy();
    expect(detachedCaf).toHaveBeenCalledWith(100);
    expect(detachedQueue.size).toBe(0);
    expect(follower.isActive()).toBe(false);
  });

  it("独立窗口关闭并触发宿主持久迁移时，在途追底帧自动迁移到主窗口完成贴底而不卡死", () => {
    const detachedQueue = new Map<number, FrameRequestCallback>();
    let detachedId = 200;
    const detachedRaf = vi.fn((cb: FrameRequestCallback) => {
      const id = detachedId++;
      detachedQueue.set(id, cb);
      return id;
    });
    const detachedCaf = vi.fn((id: number) => {
      detachedQueue.delete(id);
    });
    const detachedWin = {
      closed: false,
      requestAnimationFrame: detachedRaf,
      cancelAnimationFrame: detachedCaf,
      performance: { now: () => 50 },
      matchMedia: () => ({ matches: false })
    } as unknown as Window;
    const fakeDoc = {
      nodeType: 9,
      defaultView: detachedWin,
      documentElement: document.documentElement,
      getElementById: () => null
    } as unknown as Document;

    const { el } = createScrollableEl(1200, 400, 700);
    let currentOwnerDoc: Document = fakeDoc;
    Object.defineProperty(el, "ownerDocument", {
      configurable: true,
      get: () => currentOwnerDoc
    });

    const { queue: mainQueue, step: stepMain } = mockRafQueue(window);
    setActiveReaderHost(fakeDoc, detachedWin);

    const follower = createSmoothScrollFollower({ element: el });
    follower.follow();
    expect(detachedRaf).toHaveBeenCalledTimes(1);
    expect(mainQueue.size).toBe(0);

    (detachedWin as { closed: boolean }).closed = true;
    currentOwnerDoc = document;
    resetActiveReaderHost();

    expect(detachedCaf).toHaveBeenCalledWith(200);
    expect(detachedQueue.size).toBe(0);
    expect(mainQueue.size).toBe(1);

    let t = 16;
    for (let i = 0; i < 40 && follower.isActive(); i += 1) {
      stepMain(t);
      t += 16;
    }
    expect(follower.isActive()).toBe(false);
    expect(el.scrollTop).toBe(800);
  });

  it("集成 createChatStreamRenderer：setAutoScroll(false) 与 clear() 立即取消追底 RAF", async () => {
    const { el, setScrollHeight, setScrollTop } = createScrollableEl(1200, 400, 720);
    const { queue, cafSpy, step } = mockRafQueue();
    const renderer = createChatStreamRenderer({
      messages: el,
      getTimestampNavDeps: () => ({}),
      smoothStream: true
    });
    const turn = renderer.messageArea.appendAssistantMessage();
    setScrollHeight(1300);
    setScrollTop(720);
    turn.appendToken("测试流式追底");
    step(16);
    await Promise.resolve();

    expect(queue.size).toBeGreaterThanOrEqual(1);
    renderer.setAutoScroll(false);
    expect(cafSpy).toHaveBeenCalled();

    renderer.setAutoScroll(true);
    setScrollTop(720);
    renderer.scrollToBottom(false, { smoothFollow: true });
    expect(queue.size).toBeGreaterThanOrEqual(1);
    renderer.messageArea.clear();
    expect(queue.size).toBe(0);
  });

  it("贴底的 scroll 事件结算前正文增高，下一批流式输出仍能继续跟随", async () => {
    const { el, setScrollHeight, setScrollTop } = createScrollableEl();
    const { step } = mockRafQueue();
    const renderer = createChatStreamRenderer({ messages: el, getTimestampNavDeps: () => ({}) });
    const controller = createScrollFollowController({
      messages: el,
      scrollBottomBtn: document.createElement("button"),
      setAutoScroll: renderer.setAutoScroll,
      scrollToBottom: renderer.scrollToBottom,
      isProgrammaticFollowActive: renderer.isScrollFollowActive
    });
    controller.bind();
    const turn = renderer.messageArea.appendAssistantMessage();
    setScrollTop(800);
    el.dispatchEvent(new Event("scroll"));
    setScrollHeight(1400);
    step(16);
    turn.appendToken("下一段正文");
    step(32);
    await Promise.resolve();
    step(48);
    expect(el.scrollTop).toBeGreaterThan(800);
    controller.destroy();
    turn.discard();
  });

  it("联调 createScrollFollowController：流式平滑追底期间距底暂超 40px 时不误关自动滚动，用户上滚后立即停跟", async () => {
    const el = document.createElement("div");
    let currentHeight = 1000;
    const clientHeight = 400;
    let currentTop = 600;
    const clampTop = (val: number) => Math.max(0, Math.min(Math.max(0, currentHeight - clientHeight), val));
    const applyTop = (val: number) => {
      const next = clampTop(val);
      if (next !== currentTop) {
        currentTop = next;
        el.dispatchEvent(new Event("scroll"));
      }
    };
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => currentHeight });
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => clientHeight });
    Object.defineProperty(el, "clientWidth", { configurable: true, get: () => 380 });
    Object.defineProperty(el, "scrollTop", {
      configurable: true,
      get: () => currentTop,
      set: (val: number) => applyTop(val)
    });
    el.scrollTo = vi.fn((opts?: ScrollToOptions | number, y?: number) => {
      if (typeof opts === "number") {
        applyTop(y ?? opts);
      } else if (opts && typeof opts.top === "number") {
        applyTop(opts.top);
      }
    }) as unknown as HTMLElement["scrollTo"];
    document.body.appendChild(el);

    const scrollBottomBtn = document.createElement("button");
    scrollBottomBtn.hidden = true;
    document.body.appendChild(scrollBottomBtn);

    const { step } = mockRafQueue();
    let scrollFollow: ReturnType<typeof createScrollFollowController>;
    const renderer = createChatStreamRenderer({
      messages: el,
      getTimestampNavDeps: () => ({}),
      smoothStream: true,
      onAutoScrollReset: () => scrollFollow.reset()
    });
    scrollFollow = createScrollFollowController({
      messages: el,
      scrollBottomBtn,
      setAutoScroll: (autoScroll) => renderer.setAutoScroll(autoScroll),
      scrollToBottom: (force) => renderer.scrollToBottom(force),
      isProgrammaticFollowActive: () => renderer.isScrollFollowActive()
    });
    scrollFollow.bind();

    const turn = renderer.messageArea.appendAssistantMessage();
    let t = 16;
    for (let i = 0; i < 6; i += 1) {
      currentHeight += 80;
      turn.appendToken(`第 ${i + 1} 段较长流式内容\n`);
      step(t);
      await Promise.resolve();
      t += 16;
    }
    for (let i = 0; i < 40; i += 1) {
      step(t);
      await Promise.resolve();
      t += 16;
    }

    expect(el.scrollTop).toBe(currentHeight - clientHeight);
    expect(scrollBottomBtn.hidden).toBe(true);

    const wheelUp = new Event("wheel") as WheelEvent;
    Object.defineProperty(wheelUp, "deltaY", { value: -60 });
    el.dispatchEvent(wheelUp);
    applyTop(el.scrollTop - 160);
    const pinnedTop = el.scrollTop;

    currentHeight += 120;
    turn.appendToken("用户上滚后到达的新内容");
    for (let i = 0; i < 10; i += 1) {
      step(t);
      await Promise.resolve();
      t += 16;
    }
    expect(el.scrollTop).toBe(pinnedTop);
    expect(scrollBottomBtn.hidden).toBe(false);

    currentHeight = 1100;
    const nextTurn = renderer.messageArea.appendAssistantMessage({ source: "live" });
    expect(scrollBottomBtn.hidden).toBe(true);
    currentHeight += 100;
    nextTurn.appendToken("新一轮流式回复内容");
    for (let i = 0; i < 30; i += 1) {
      step(t);
      await Promise.resolve();
      t += 16;
    }
    expect(el.scrollTop).toBe(currentHeight - clientHeight);
    scrollFollow.destroy();
  });

  it("追底途中内容先缩高（如思考链折叠）被浏览器钳制 scrollTop 后再增高，不误判为用户上滚打断", () => {
    const { el, setScrollHeight, setScrollTop } = createScrollableEl(1200, 400, 700);
    const { step } = mockRafQueue();
    const onUserInterrupt = vi.fn();
    const follower = createSmoothScrollFollower({ element: el, onUserInterrupt });

    follower.follow();
    step(16);
    expect(el.scrollTop).toBeGreaterThan(710);

    setScrollHeight(950);
    setScrollTop(550);
    el.dispatchEvent(new Event("scroll"));
    expect(onUserInterrupt).not.toHaveBeenCalled();

    setScrollHeight(1020);
    let t = 32;
    for (let i = 0; i < 40 && follower.isActive(); i += 1) {
      step(t);
      t += 16;
    }

    expect(onUserInterrupt).not.toHaveBeenCalled();
    expect(el.scrollTop).toBe(620);
    expect(follower.isActive()).toBe(false);
  });

  it("1x DPI 整数 scrollTop 截断场景下，末尾 1~2px 仍能收敛贴底而非死循环", () => {
    const el = document.createElement("div");
    let currentTop = 798;
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => 1200 });
    Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(el, "scrollTop", {
      configurable: true,
      get: () => currentTop,
      set: (val: number) => {
        currentTop = Math.floor(val);
      }
    });
    el.scrollTo = vi.fn((opts?: ScrollToOptions | number, y?: number) => {
      const target = typeof opts === "number" ? (y ?? opts) : opts?.top;
      if (typeof target === "number") {
        currentTop = Math.floor(target);
      }
    }) as unknown as HTMLElement["scrollTo"];
    document.body.appendChild(el);

    const { step } = mockRafQueue();
    const follower = createSmoothScrollFollower({ element: el });
    follower.follow();
    let t = 16;
    for (let i = 0; i < 15 && follower.isActive(); i += 1) {
      step(t);
      t += 16;
    }

    expect(follower.isActive()).toBe(false);
    expect(el.scrollTop).toBe(800);
  });
});
