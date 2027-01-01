// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachSegmentedControl } from "@biliscript/reader/ui/segmented-control";

function mockRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }): void {
  const full = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
    toJSON: () => ({})
  };
  el.getBoundingClientRect = () => full as DOMRect;
}

function createFakeRaf() {
  let now = 1000;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  const cafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id: number) => {
    callbacks.delete(id);
  });
  const perfSpy = vi.spyOn(window.performance, "now").mockImplementation(() => now);

  const step = (dtMs = 16) => {
    now += dtMs;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
  };

  const drain = (maxFrames = 120, dtMs = 16): number => {
    let executed = 0;
    while (callbacks.size > 0 && executed < maxFrames) {
      step(dtMs);
      executed += 1;
    }
    return executed;
  };

  return {
    step,
    drain,
    pendingCount: () => callbacks.size,
    advanceTime: (ms: number) => {
      now += ms;
    },
    restore: () => {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
      perfSpy.mockRestore();
    }
  };
}

function createPointerEvent(type: string, init: { clientX: number; pointerId?: number; button?: number }): Event {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(event, {
    clientX: { value: init.clientX },
    pointerId: { value: init.pointerId ?? 1 },
    button: { value: init.button ?? 0 }
  });
  return event;
}

function mountFixture(options: { palette?: "flyme" | "editorial"; theme?: "light" | "dark"; hiddenThird?: boolean } = {}) {
  const palette = options.palette ?? "flyme";
  const theme = options.theme ?? "light";
  document.body.innerHTML = `
    <div id="biliscript-reading-view" data-palette="${palette}" data-theme="${theme}">
      <div class="biliscript-reading-tabs" role="tablist" aria-label="测试分段">
        <button type="button" class="biliscript-reading-tab is-active" role="tab" aria-selected="true" tabindex="0">字幕</button>
        <button type="button" class="biliscript-reading-tab" role="tab" aria-selected="false" tabindex="-1">概览</button>
        <button type="button" class="biliscript-reading-tab" role="tab" aria-selected="false" tabindex="-1" ${options.hiddenThird ? "hidden" : ""}>AI 对话</button>
      </div>
    </div>
  `;

  const root = document.getElementById("biliscript-reading-view")!;
  const tablist = root.querySelector<HTMLElement>(".biliscript-reading-tabs")!;
  const buttons = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));

  const layoutTabs = () => {
    const visible = buttons.filter((b) => !b.hidden);
    const totalW = 308;
    const padX = 4;
    const gap = 4;
    const slotW = (totalW - padX * 2 - gap * (visible.length - 1)) / visible.length;
    mockRect(tablist, { left: 100, top: 20, width: totalW, height: 42 });
    visible.forEach((btn, i) => {
      mockRect(btn, { left: 100 + padX + i * (slotW + gap), top: 24, width: slotW, height: 34 });
    });
  };
  layoutTabs();

  return { root, tablist, buttons, layoutTabs };
}

function mockMatchMedia(overrides: Record<string, boolean> = {}): void {
  window.matchMedia = vi.fn((query: string) => ({
    matches: Boolean(overrides[query]),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn()
  })) as unknown as typeof window.matchMedia;
}

describe("统一液态玻璃分段控件（segmented-control）", () => {
  const origMatchMedia = window.matchMedia;

  beforeEach(() => {
    mockMatchMedia();
  });

  afterEach(() => {
    window.matchMedia = origMatchMedia;
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("挂载注入指示器层并在弹簧切换动画落定后自动停帧", () => {
    const raf = createFakeRaf();
    const { tablist, buttons } = mountFixture();
    let activeIndex = 0;

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
      }
    });

    try {
      const indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator");
      expect(indicator).not.toBeNull();
      expect(tablist.getAttribute("data-segment-count")).toBe("3");
      expect(tablist.getAttribute("data-active-index")).toBe("0");
      expect(raf.pendingCount()).toBe(0);

      activeIndex = 2;
      handle.sync({ animate: true });
      expect(raf.pendingCount()).toBeGreaterThan(0);

      raf.step(16);
      expect(indicator!.style.transform).toContain("translate3d(");
      expect(indicator!.style.transform).toContain("scaleX(");

      const frames = raf.drain(120, 16);
      expect(frames).toBeGreaterThan(2);
      expect(frames).toBeLessThan(120);
      expect(raf.pendingCount()).toBe(0);
      expect(tablist.getAttribute("data-active-index")).toBe("2");
    } finally {
      handle.destroy();
      raf.restore();
    }
  });

  it("普通滑块在方向键切换、色板更新和保存回写后连续移动且不拉伸", async () => {
    const raf = createFakeRaf();
    const { root, tablist, buttons } = mountFixture({ palette: "editorial", hiddenThird: true });
    let activeIndex = 0;
    const handle = attachSegmentedControl({
      tablist,
      glass: false,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (index) => {
        activeIndex = index;
        handle.sync({ animate: true });
      }
    });
    try {
      const indicator = tablist.querySelector<HTMLElement>(".biliscript-seg-indicator")!;
      const left = () => Number(indicator.style.transform.match(/translate3d\((-?[\d.]+)px/)?.[1]);
      const start = left();
      const end = buttons[1]!.getBoundingClientRect().left - tablist.getBoundingClientRect().left;
      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
      root.dataset.palette = "flyme";
      await Promise.resolve();
      raf.step();
      const first = left();
      expect(first).toBeGreaterThan(start);
      expect(first).toBeLessThan(end);
      handle.sync({ animate: false });
      raf.step();
      expect(left()).toBeGreaterThan(first);
      expect(left()).toBeLessThan(end);
      expect(indicator.style.transform).toContain("scaleX(1) scaleY(1)");
      expect(tablist.querySelector("canvas")).toBeNull();
      raf.drain();
      expect(left()).toBeCloseTo(end, 1);
      expect(raf.pendingCount()).toBe(0);
    } finally {
      handle.destroy();
      raf.restore();
    }
  });

  it("支持按住滑块拖拽预览、松手动量吸附并抑制随后误触 click", () => {
    const raf = createFakeRaf();
    const { tablist, buttons } = mountFixture();
    let activeIndex = 0;
    const onSelect = vi.fn((idx: number) => {
      activeIndex = idx;
      handle.sync({ animate: true });
    });
    const rawClickSpy = vi.fn();
    buttons[0]!.addEventListener("click", rawClickSpy);

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect
    });

    try {
      buttons[0]!.dispatchEvent(createPointerEvent("pointerdown", { clientX: 150, pointerId: 7 }));
      tablist.dispatchEvent(createPointerEvent("pointermove", { clientX: 250, pointerId: 7 }));
      expect(tablist.getAttribute("data-seg-dragging")).toBe("1");
      expect(tablist.getAttribute("data-seg-preview-index")).toBe("1");
      expect(buttons[1]!.classList.contains("is-seg-preview")).toBe(true);

      raf.advanceTime(16);
      tablist.dispatchEvent(createPointerEvent("pointermove", { clientX: 330, pointerId: 7 }));
      expect(tablist.getAttribute("data-seg-preview-index")).toBe("2");

      tablist.dispatchEvent(createPointerEvent("pointerup", { clientX: 330, pointerId: 7 }));
      expect(tablist.getAttribute("data-seg-dragging")).toBeNull();
      expect(onSelect).toHaveBeenCalledWith(2, { moveFocus: false, source: "drag" });

      buttons[0]!.click();
      expect(rawClickSpy).not.toHaveBeenCalled();

      raf.drain(120, 16);
      expect(raf.pendingCount()).toBe(0);
    } finally {
      handle.destroy();
      raf.restore();
    }
  });

  it("支持键盘方向键与 Home/End 循环切换，并自动适应隐藏第 3 段的 2 段模式", () => {
    const { tablist, buttons, layoutTabs } = mountFixture({ hiddenThird: true });
    layoutTabs();
    let activeIndex = 0;
    const onSelect = vi.fn((idx: number) => {
      activeIndex = idx;
      handle.sync({ animate: false });
    });

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect
    });

    try {
      expect(tablist.getAttribute("data-segment-count")).toBe("2");

      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      expect(onSelect).toHaveBeenLastCalledWith(1, { moveFocus: true, source: "keyboard" });

      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      expect(onSelect).toHaveBeenLastCalledWith(0, { moveFocus: true, source: "keyboard" });

      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
      expect(onSelect).toHaveBeenLastCalledWith(1, { moveFocus: true, source: "keyboard" });

      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
      expect(onSelect).toHaveBeenLastCalledWith(0, { moveFocus: true, source: "keyboard" });
    } finally {
      handle.destroy();
    }
  });

  it("editorial 主题与 prefers-reduced-motion/reduce-transparency 均不创建 WebGL Canvas 并正常降级", () => {
    const raf = createFakeRaf();
    const { root, tablist, buttons } = mountFixture({ palette: "editorial" });
    let activeIndex = 0;

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
      }
    });

    try {
      activeIndex = 1;
      handle.sync({ animate: true });
      raf.step(16);
      expect(tablist.querySelector("canvas.biliscript-seg-glass")).toBeNull();
      expect(tablist.getAttribute("data-seg-gl-active")).toBeNull();

      root.setAttribute("data-palette", "flyme");
      root.setAttribute("data-biliscript-reduce-transparency", "1");
      activeIndex = 2;
      handle.sync({ animate: true });
      raf.step(16);
      expect(tablist.querySelector("canvas.biliscript-seg-glass")).toBeNull();

      mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
      root.removeAttribute("data-biliscript-reduce-transparency");
      activeIndex = 0;
      handle.sync({ animate: true });
      expect(raf.pendingCount()).toBe(0);
      expect(tablist.querySelector("canvas.biliscript-seg-glass")).toBeNull();
    } finally {
      handle.destroy();
      raf.restore();
    }
  });

  it("WebGL2 可用时点击、拖拽与方向键切换期间激活液态玻璃，主题同步不中断动画，落定后关闭", async () => {
    const raf = createFakeRaf();
    const drawArrays = vi.fn();
    const uGlassValues: number[] = [];
    const uGlassLoc = { name: "u_glass" };
    const fakeGl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      DEPTH_TEST: 0x0b71,
      BLEND: 0x0be2,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE_2D: 0x0de1,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      LINEAR: 0x2601,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      COLOR_BUFFER_BIT: 0x4000,
      TRIANGLES: 0x0004,
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      createVertexArray: vi.fn(() => ({})),
      deleteVertexArray: vi.fn(),
      getUniformLocation: vi.fn((_prog: unknown, name: string) => (name === "u_glass" ? uGlassLoc : {})),
      disable: vi.fn(),
      createTexture: vi.fn(() => ({})),
      deleteTexture: vi.fn(),
      bindTexture: vi.fn(),
      pixelStorei: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      useProgram: vi.fn(),
      bindVertexArray: vi.fn(),
      activeTexture: vi.fn(),
      uniform1i: vi.fn(),
      uniform1f: vi.fn((loc: unknown, val: number) => {
        if (loc === uGlassLoc) {
          uGlassValues.push(val);
        }
      }),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      drawArrays,
      getExtension: vi.fn(() => null)
    };
    const fake2d = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      arcTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([243, 244, 246, 255]) })),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "center",
      textBaseline: "middle"
    };
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(((type: string) => {
        if (type === "webgl2") return fakeGl;
        if (type === "2d") return fake2d;
        return null;
      }) as unknown as HTMLCanvasElement["getContext"]);

    const { root, tablist, buttons } = mountFixture({ palette: "flyme", theme: "light" });
    let activeIndex = 0;

    const readLeft = (el: HTMLElement): number => {
      const match = el.style.transform.match(/translate3d\((-?[0-9.]+)px/);
      return Number(match?.[1]);
    };

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
        handle.sync({ animate: true });
      }
    });

    try {
      expect(tablist.getAttribute("data-seg-gl-active")).toBeNull();
      expect(tablist.querySelector("canvas.biliscript-seg-glass")).toBeNull();
      expect(drawArrays).toHaveBeenCalledTimes(0);
      expect(raf.pendingCount()).toBe(0);

      activeIndex = 1;
      const indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator")!;
      handle.sync({ animate: true });
      raf.step(16);
      raf.step(16);
      expect(tablist.getAttribute("data-seg-gl-active")).toBe("1");
      expect(tablist.querySelector("canvas.biliscript-seg-glass")).not.toBeNull();
      expect(drawArrays.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(uGlassValues.some((v) => v > 0)).toBe(true);

      const frames = raf.drain(120, 16);
      expect(frames).toBeGreaterThan(2);
      expect(frames).toBeLessThan(60);
      expect(raf.pendingCount()).toBe(0);
      expect(tablist.getAttribute("data-seg-gl-active")).toBeNull();
      expect(fakeGl.clear).toHaveBeenCalled();
      expect(readLeft(indicator)).toBeCloseTo(105.33, 1);
      expect(indicator.style.transform).toContain("scaleX(1) scaleY(1)");

      buttons[1]?.dispatchEvent(createPointerEvent("pointerdown", { clientX: 254, pointerId: 9 }));
      tablist.dispatchEvent(createPointerEvent("pointermove", { clientX: 350, pointerId: 9 }));
      raf.step(16);
      raf.step(16);
      expect(tablist.getAttribute("data-seg-gl-active")).toBe("1");

      tablist.dispatchEvent(createPointerEvent("pointerup", { clientX: 350, pointerId: 9 }));
      raf.drain(120, 16);
      expect(raf.pendingCount()).toBe(0);
      expect(tablist.getAttribute("data-seg-gl-active")).toBeNull();
      expect(readLeft(indicator)).toBeCloseTo(206.67, 1);

      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
      root.dataset.theme = "dark";
      await Promise.resolve();
      raf.step();
      expect(tablist.getAttribute("data-seg-gl-active")).toBe("1");
      raf.drain();
      expect(raf.pendingCount()).toBe(0);
      expect(tablist.getAttribute("data-seg-gl-active")).toBeNull();
      expect(readLeft(indicator)).toBeCloseTo(105.33, 1);
    } finally {
      handle.destroy();
      getContextSpy.mockRestore();
      raf.restore();
    }
  });

  it("跨两格从 AI 对话单击切回字幕时，首帧长任务与连续掉帧下严格单调收敛且不过冲抽动", () => {
    const raf = createFakeRaf();
    const { tablist, buttons } = mountFixture();
    let activeIndex = 2;

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
      }
    });

    const readLeft = (el: HTMLElement): number => {
      const match = el.style.transform.match(/translate3d\((-?[0-9.]+)px/);
      return Number(match?.[1]);
    };

    try {
      const indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator")!;
      const startLeft = readLeft(indicator);
      expect(startLeft).toBeGreaterThan(200);

      activeIndex = 0;
      handle.sync({ animate: true });

      const lagFrameDts = [80, 50, 50, 33, 33, 16];
      const trace = lagFrameDts.map((dtMs) => {
        raf.step(dtMs);
        return readLeft(indicator);
      });

      expect(trace[0]).toBeLessThan(startLeft);
      expect(trace[0]).toBeGreaterThan(150);

      expect(trace.every((x) => x >= 4)).toBe(true);
      expect(trace.slice(1).every((x, i) => x <= trace[i]!)).toBe(true);

      const frames = raf.drain(120, 16);
      expect(frames).toBeLessThanOrEqual(20);
      expect(raf.pendingCount()).toBe(0);
      expect(readLeft(indicator)).toBeCloseTo(4, 1);
    } finally {
      handle.destroy();
      raf.restore();
    }
  });

  it("切换动画启动后发生轨道宽度变化（如滚动条出现）不打断滑动动画且落定到新槽位", () => {
    const raf = createFakeRaf();
    const origResizeObserver = globalThis.ResizeObserver;
    const observerHook: { cb: ResizeObserverCallback | null } = { cb: null };
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerHook.cb = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    const { tablist, buttons } = mountFixture();
    let activeIndex = 0;

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
      }
    });

    const readLeft = (el: HTMLElement): number => {
      const match = el.style.transform.match(/translate3d\((-?[0-9.]+)px/);
      return Number(match?.[1]);
    };

    try {
      const indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator")!;
      expect(readLeft(indicator)).toBeCloseTo(4, 1);

      activeIndex = 2;
      handle.sync({ animate: true });
      expect(raf.pendingCount()).toBeGreaterThan(0);

      const shrunkW = 300;
      const padX = 4;
      const gap = 4;
      const slotW = (shrunkW - padX * 2 - gap * 2) / 3;
      mockRect(tablist, { left: 100, top: 20, width: shrunkW, height: 42 });
      buttons.forEach((btn, i) => {
        mockRect(btn, { left: 100 + padX + i * (slotW + gap), top: 24, width: slotW, height: 34 });
      });
      const expectedTargetLeft = padX + 2 * (slotW + gap);

      observerHook.cb?.([], {} as ResizeObserver);
      expect(raf.pendingCount()).toBeGreaterThan(0);

      raf.step(16);
      const firstFrameLeft = readLeft(indicator);
      expect(firstFrameLeft).toBeGreaterThan(10);
      expect(firstFrameLeft).toBeLessThan(expectedTargetLeft - 50);

      const frames = raf.drain(120, 16);
      expect(frames).toBeGreaterThan(2);
      expect(frames).toBeLessThanOrEqual(20);
      expect(raf.pendingCount()).toBe(0);
      expect(readLeft(indicator)).toBeCloseTo(expectedTargetLeft, 1);
    } finally {
      handle.destroy();
      raf.restore();
      globalThis.ResizeObserver = origResizeObserver;
    }
  });

  it("点击切换具备克制速度形变、WebGL 轻量液态折射与快速连点惯性折返手感", () => {
    const raf = createFakeRaf();
    const { tablist, buttons } = mountFixture({ palette: "flyme", theme: "light" });
    let activeIndex = 0;

    const readTransform = (el: HTMLElement): { left: number; scaleX: number; scaleY: number } => {
      const m = el.style.transform.match(
        /translate3d\((-?[0-9.]+)px,\s*0px,\s*0px\)\s*scaleX\(([0-9.]+)\)\s*scaleY\(([0-9.]+)\)/
      );
      return {
        left: Number(m?.[1]),
        scaleX: Number(m?.[2]),
        scaleY: Number(m?.[3])
      };
    };

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
      }
    });

    try {
      const indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator")!;

      activeIndex = 2;
      handle.sync({ animate: true });

      raf.step(16);
      raf.step(16);
      const mid = readTransform(indicator);
      expect(mid.left).toBeGreaterThan(25);
      expect(mid.scaleX).toBeGreaterThan(1.005);
      expect(mid.scaleX).toBeLessThan(1.09);
      expect(mid.scaleY).toBeLessThan(0.999);
      expect(mid.scaleY).toBeGreaterThan(0.975);

      activeIndex = 0;
      handle.sync({ animate: true });

      raf.step(16);
      const reversedFirst = readTransform(indicator);
      expect(reversedFirst.left).toBeGreaterThan(mid.left);

      const remaining = raf.drain(120, 16);
      expect(remaining).toBeGreaterThan(2);
      expect(remaining).toBeLessThan(40);
      expect(raf.pendingCount()).toBe(0);

      const settled = readTransform(indicator);
      expect(settled.left).toBeCloseTo(4, 1);
      expect(settled.scaleX).toBeCloseTo(1, 3);
      expect(settled.scaleY).toBeCloseTo(1, 3);
    } finally {
      handle.destroy();
      raf.restore();
    }
  });

  it("WebGL 点击切换传递约拖拽 35%–40% 强度的液态折射速度并在落定后归零", () => {
    const raf = createFakeRaf();
    const uVelValues: number[] = [];
    const uVelLoc = { name: "u_vel" };
    const fakeGl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      DEPTH_TEST: 0x0b71,
      BLEND: 0x0be2,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE_2D: 0x0de1,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      LINEAR: 0x2601,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      COLOR_BUFFER_BIT: 0x4000,
      TRIANGLES: 0x0004,
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      createVertexArray: vi.fn(() => ({})),
      deleteVertexArray: vi.fn(),
      getUniformLocation: vi.fn((_prog: unknown, name: string) => (name === "u_vel" ? uVelLoc : {})),
      disable: vi.fn(),
      createTexture: vi.fn(() => ({})),
      deleteTexture: vi.fn(),
      bindTexture: vi.fn(),
      pixelStorei: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      useProgram: vi.fn(),
      bindVertexArray: vi.fn(),
      activeTexture: vi.fn(),
      uniform1i: vi.fn(),
      uniform1f: vi.fn((loc: unknown, val: number) => {
        if (loc === uVelLoc) {
          uVelValues.push(val);
        }
      }),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      drawArrays: vi.fn(),
      getExtension: vi.fn(() => null)
    };
    const fake2d = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      arcTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([243, 244, 246, 255]) })),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "center",
      textBaseline: "middle"
    };
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(((type: string) => {
        if (type === "webgl2") return fakeGl;
        if (type === "2d") return fake2d;
        return null;
      }) as unknown as HTMLCanvasElement["getContext"]);

    const { tablist, buttons } = mountFixture({ palette: "flyme", theme: "light" });
    let activeIndex = 0;

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
      }
    });

    try {
      uVelValues.length = 0;
      activeIndex = 2;
      handle.sync({ animate: true });
      raf.drain(120, 16);

      const peakAbsVel = Math.max(...uVelValues.map((v) => Math.abs(v)));
      expect(peakAbsVel).toBeGreaterThan(0.15);
      expect(peakAbsVel).toBeLessThanOrEqual(0.4);
      expect(Math.abs(uVelValues[uVelValues.length - 1] ?? 1)).toBeLessThan(0.015);
      expect(tablist.getAttribute("data-seg-gl-active")).toBeNull();
      expect(fakeGl.clear).toHaveBeenCalled();
    } finally {
      handle.destroy();
      getContextSpy.mockRestore();
      raf.restore();
    }
  });

  it("减少动态模式下点击切换瞬时定位、无缩放形变且销毁完整清理动画与监听", () => {
    mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    const raf = createFakeRaf();
    const { tablist, buttons } = mountFixture();
    let activeIndex = 0;
    const onSelect = vi.fn((idx: number) => {
      activeIndex = idx;
    });

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect
    });

    try {
      const indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator")!;
      activeIndex = 2;
      handle.sync({ animate: true });
      expect(raf.pendingCount()).toBe(0);
      expect(indicator.style.transform).toContain("scaleX(1) scaleY(1)");
      expect(tablist.getAttribute("data-active-index")).toBe("2");

      handle.destroy();
      tablist.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
      expect(onSelect).not.toHaveBeenCalled();
    } finally {
      handle.destroy();
      raf.restore();
    }
  });

  it("面板拖拽缩放期间抑制分段弹簧过渡与缩放形变并瞬时定位", () => {
    const raf = createFakeRaf();
    const { root, tablist, buttons } = mountFixture();
    let activeIndex = 0;

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
      }
    });

    try {
      const indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator");
      expect(indicator).not.toBeNull();

      root.setAttribute("data-biliscript-script-resizing", "1");
      activeIndex = 2;
      handle.sync({ animate: true });
      expect(raf.pendingCount()).toBe(0);
      expect(indicator?.style.transform).toContain("scaleX(1) scaleY(1)");
      expect(tablist.getAttribute("data-active-index")).toBe("2");

      root.removeAttribute("data-biliscript-script-resizing");
      document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
      activeIndex = 0;
      handle.sync({ animate: true });
      expect(raf.pendingCount()).toBe(0);
      expect(indicator?.style.transform).toContain("scaleX(1) scaleY(1)");
      expect(tablist.getAttribute("data-active-index")).toBe("0");
    } finally {
      root.removeAttribute("data-biliscript-script-resizing");
      document.documentElement.removeAttribute("data-biliscript-panel-resizing");
      handle.destroy();
      raf.restore();
    }
  });

  it("WebGL 场景保留显式 transparent 轨道，且前景纹理使用激活标签 tinted 前景色", () => {
    const raf = createFakeRaf();
    const fillCalls: string[] = [];
    const textFillCalls: Array<{ text: string; fillStyle: string }> = [];

    const fakeGl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      DEPTH_TEST: 0x0b71,
      BLEND: 0x0be2,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE_2D: 0x0de1,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      LINEAR: 0x2601,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      COLOR_BUFFER_BIT: 0x4000,
      TRIANGLES: 0x0004,
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      createVertexArray: vi.fn(() => ({})),
      deleteVertexArray: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      disable: vi.fn(),
      createTexture: vi.fn(() => ({})),
      deleteTexture: vi.fn(),
      bindTexture: vi.fn(),
      pixelStorei: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      useProgram: vi.fn(),
      bindVertexArray: vi.fn(),
      activeTexture: vi.fn(),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      drawArrays: vi.fn(),
      getExtension: vi.fn(() => null)
    };

    const createFake2d = () => {
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        scale: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        arcTo: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(() => {
          fillCalls.push(ctx.fillStyle);
        }),
        stroke: vi.fn(),
        fillText: vi.fn((text: string) => {
          textFillCalls.push({ text, fillStyle: ctx.fillStyle });
        }),
        getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([225, 238, 252, 255]) })),
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        font: "",
        textAlign: "center",
        textBaseline: "middle"
      };
      return ctx;
    };

    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(((type: string) => {
        if (type === "webgl2") return fakeGl;
        if (type === "2d") return createFake2d();
        return null;
      }) as unknown as HTMLCanvasElement["getContext"]);

    const { root, tablist, buttons } = mountFixture({ palette: "flyme", theme: "light" });
    root.style.color = "rgb(20, 23, 28)";
    tablist.style.backgroundColor = "transparent";
    buttons[0]!.style.color = "rgb(24, 95, 183)";
    buttons[1]!.style.color = "rgb(24, 95, 183)";
    let activeIndex = 0;

    const handle = attachSegmentedControl({
      tablist,
      getTabs: () => buttons,
      getActiveIndex: () => activeIndex,
      onSelect: (idx) => {
        activeIndex = idx;
      }
    });

    try {
      activeIndex = 1;
      handle.sync({ animate: true });
      raf.step(16);

      expect(fillCalls).toEqual([]);
      const bgTextDraws = textFillCalls.slice(0, 3);
      const fgTextDraws = textFillCalls.slice(3, 6);
      expect(bgTextDraws.every((entry) => entry.fillStyle === "rgb(20, 23, 28)")).toBe(true);
      expect(fgTextDraws.every((entry) => entry.fillStyle === "rgb(24, 95, 183)")).toBe(true);
    } finally {
      handle.destroy();
      getContextSpy.mockRestore();
      raf.restore();
    }
  });
});
