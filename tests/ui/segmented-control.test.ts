// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachSegmentedControl } from "../../extension/ui/segmented-control.js";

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
});
