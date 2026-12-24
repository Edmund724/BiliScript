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

it("同一像素的滑块位置只写一次", async () => {
  const { area, rail } = await mountArea();
  const write = vi.spyOn(rail.style, "setProperty");
  area.scrollTop = 100;
  area.dispatchEvent(new Event("scroll"));
  area.scrollTop = 101;
  area.dispatchEvent(new Event("scroll"));
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith("--bs-scroll-offset", "17px");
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
