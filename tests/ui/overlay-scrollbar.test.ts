// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";

let dispose: () => void;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mountArea() {
  const root = document.createElement("section");
  root.innerHTML = '<time>0</time><div class="list" style="overflow-y:auto"><div class="biliscript-reading-item">字幕</div></div>';
  document.body.append(root);
  const area = root.querySelector<HTMLElement>(".list")!;
  Object.defineProperties(area, {
    clientWidth: { value: 200 },
    clientHeight: { value: 100 },
    scrollHeight: { value: 500, configurable: true }
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    unobserve() {}
    disconnect() {}
  });
  dispose = bindOverlayScrollbars(root, ".list");
  await new Promise(requestAnimationFrame);
  return { root, area, rail: root.querySelector<HTMLElement>("[data-biliscript-rail]")! };
}

it("同一像素的滑块位置只写一次（无 Web Animations 回退路径）", async () => {
  Object.defineProperty(HTMLElement.prototype, "animate", { value: undefined, configurable: true, writable: true });
  try {
    const { area, rail } = await mountArea();
    const write = vi.spyOn(rail.style, "setProperty");
    area.scrollTop = 100;
    area.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    area.scrollTop = 101;
    area.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("--bs-scroll-offset", "17px");
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

it("scroll 捕获阶段延后到微任务写入，避免目标监听器读取 scrollTop 时触发同步重排", async () => {
  Object.defineProperty(HTMLElement.prototype, "animate", { value: undefined, configurable: true, writable: true });
  try {
    const { area, rail } = await mountArea();
    const order: string[] = [];
    const write = vi.spyOn(rail.style, "setProperty").mockImplementation(function (this: CSSStyleDeclaration, prop, value) {
      order.push(`write:${prop}=${value}`);
      return CSSStyleDeclaration.prototype.setProperty.call(this, prop, value);
    });
    area.addEventListener("scroll", () => {
      order.push(`read:${area.scrollTop}`);
    });
    area.scrollTop = 200;
    area.dispatchEvent(new Event("scroll"));
    expect(write).not.toHaveBeenCalled();
    expect(order).toEqual(["read:200"]);
    await Promise.resolve();
    expect(order).toEqual(["read:200", "write:--bs-scroll-offset=34px"]);
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

it("支持 Web Animations 时通过暂停动画推进滑块且滚动期不改 style 属性，同像素去重且销毁时取消动画", async () => {
  const animations: Array<{
    timeWrites: number[];
    currentTime: number | null;
    pause: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
  }> = [];
  const nativeAnimate = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = vi.fn(() => {
    let time: number | null = 0;
    const anim = {
      timeWrites: [] as number[],
      get currentTime() { return time; },
      set currentTime(value: number | null) {
        time = value;
        if (typeof value === "number") anim.timeWrites.push(value);
      },
      pause: vi.fn(),
      cancel: vi.fn()
    };
    animations.push(anim);
    return anim as unknown as Animation;
  });
  try {
    const { area, rail } = await mountArea();
    expect(animations).toHaveLength(1);
    expect(animations[0].pause).toHaveBeenCalledTimes(1);
    animations[0].timeWrites.length = 0;
    const write = vi.spyOn(rail.style, "setProperty");
    area.scrollTop = 100;
    area.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    area.scrollTop = 101;
    area.dispatchEvent(new Event("scroll"));
    await Promise.resolve();
    expect(write).not.toHaveBeenCalled();
    expect(animations[0].timeWrites).toEqual([17]);
    dispose();
    expect(animations[0].cancel).toHaveBeenCalledTimes(1);
  } finally {
    HTMLElement.prototype.animate = nativeAnimate;
  }
});

it("指针在同一滚动区移动时复用轨道位置，滚动后重新测量", async () => {
  const { area, rail } = await mountArea();
  const measure = vi.spyOn(rail, "getBoundingClientRect");
  const move = () => area.dispatchEvent(Object.assign(new MouseEvent("pointermove"), { pointerType: "mouse" }));
  move();
  move();
  expect(measure).toHaveBeenCalledTimes(1);
  area.dispatchEvent(new Event("scroll"));
  move();
  expect(measure).toHaveBeenCalledTimes(2);
});

it("时间戳、高亮与颜色过渡不重测，列表文本换行后重测", async () => {
  const { root, area, rail } = await mountArea();
  const measure = vi.spyOn(window, "getComputedStyle");
  root.querySelector("time")!.firstChild!.nodeValue = "1";
  const item = area.firstElementChild!;
  item.classList.add("is-active");
  item.dispatchEvent(Object.assign(new Event("transitionend"), { propertyName: "background-color" }));
  await Promise.resolve();
  await new Promise(requestAnimationFrame);
  expect(measure).not.toHaveBeenCalledWith(area);
  Object.defineProperty(area, "scrollHeight", { value: 200 });
  item.firstChild!.nodeValue = "两行字幕";
  await Promise.resolve();
  await new Promise(requestAnimationFrame);
  expect(measure).toHaveBeenCalledWith(area);
  expect(rail.style.getPropertyValue("--bs-scroll-length")).toBe("46px");
});
