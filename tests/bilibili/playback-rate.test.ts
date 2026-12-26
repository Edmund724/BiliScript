// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  LAST_PLAYBACK_RATE_STORAGE_KEY,
  PLAYBACK_RATE_PRESETS,
  startPlaybackRateButtons,
  stopPlaybackRateButtons
} from "../../apps/extension/src/bilibili/playback-rate.js";

describe("bilibili/playback-rate 播放器增强倍速面板模块", () => {
  let container: HTMLElement;
  let nativeRateBtn: HTMLElement;
  let nativeResult: HTMLElement;
  let nativeMenu: HTMLElement;
  let video: HTMLVideoElement;
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.body.innerHTML = "";

    container = document.createElement("div");
    container.className = "bpx-player-control-bottom-right";

    nativeRateBtn = document.createElement("div");
    nativeRateBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-playbackrate";

    nativeResult = document.createElement("div");
    nativeResult.className = "bpx-player-ctrl-playbackrate-result";
    nativeResult.textContent = "倍速";
    nativeRateBtn.appendChild(nativeResult);

    nativeMenu = document.createElement("ul");
    nativeMenu.className = "bpx-player-ctrl-playbackrate-menu";
    nativeRateBtn.appendChild(nativeMenu);

    container.appendChild(nativeRateBtn);
    document.body.appendChild(container);

    video = document.createElement("video");
    video.src = "https://example.com/video1.mp4";
    document.body.appendChild(video);
  });

  afterEach(() => {
    stopPlaybackRateButtons();
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.body.innerHTML = "";
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("启动时增强原生倍速入口而不新增底栏兄弟按钮，挂载滑块与 7 颗快捷胶囊", () => {
    startPlaybackRateButtons();

    expect(container.children.length).toBe(1);
    expect(container.children[0]).toBe(nativeRateBtn);
    expect(nativeRateBtn.getAttribute("data-biliscript-rate-enhanced")).toBe("true");

    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover");
    expect(popover).not.toBeNull();
    expect(popover?.getAttribute("data-open")).toBe("false");
    expect(popover?.querySelector(".biliscript-rate-title")?.textContent).toBe("播放速度");

    const slider = popover?.querySelector<HTMLInputElement>(".biliscript-rate-slider");
    expect(slider?.valueAsNumber).toBe(0.4);
    expect(slider?.getAttribute("aria-valuetext")).toBe("1.00x");

    const presets = Array.from(popover?.querySelectorAll<HTMLButtonElement>(".biliscript-rate-preset") ?? []);
    expect(presets.map((btn) => Number(btn.dataset.ratePreset))).toEqual([...PLAYBACK_RATE_PRESETS]);
    expect(presets.map((btn) => btn.textContent)).toEqual(["1.0", "1.25", "1.5", "2.0", "3.0", "4.0", "8.0"]);
  });

  it("支持快捷胶囊、滑块输入与 -/+ 0.05x 步进调速，并同步展示与底栏文案", () => {
    startPlaybackRateButtons();

    const valueEl = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-value")!;
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;
    const decreaseBtn = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-step="-0.05"]')!;
    const increaseBtn = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-step="0.05"]')!;
    const preset3 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="3"]')!;

    preset3.click();
    expect(video.playbackRate).toBe(3);
    expect(valueEl.textContent).toBe("3.00x");
    expect(nativeResult.textContent).toBe("3.0x");
    expect(nativeResult.getAttribute("data-biliscript-rate-active")).toBe("true");
    expect(preset3.hasAttribute("data-active")).toBe(true);
    expect(preset3.getAttribute("aria-pressed")).toBe("true");

    increaseBtn.click();
    expect(video.playbackRate).toBe(3.05);
    expect(valueEl.textContent).toBe("3.05x");
    expect(nativeResult.textContent).toBe("3.05x");

    decreaseBtn.click();
    expect(video.playbackRate).toBe(3);

    slider.value = "0.634";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(video.playbackRate).toBe(2.25);
    expect(valueEl.textContent).toBe("2.25x");
    expect(slider.getAttribute("aria-valuetext")).toBe("2.25x");
    expect(slider.valueAsNumber).toBeCloseTo(0.633985, 5);
    expect(nativeResult.textContent).toBe("2.25x");
  });

  it.each([
    [0, 0.25],
    [0.2, 0.5],
    [0.4, 1],
    [0.6, 2],
    [0.8, 4],
    [1, 8]
  ])("滑轨位置 %s 对应 %s 倍速，每段等距翻倍", (position, rate) => {
    startPlaybackRateButtons();
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;
    slider.valueAsNumber = position;
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(video.playbackRate).toBe(rate);
    expect(slider.style.getPropertyValue("--slider-progress")).toBe(`${position * 100}%`);
  });

  it("方向键在对数滑轨两端仍按 0.05x 调节", () => {
    startPlaybackRateButtons();
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;
    video.playbackRate = 8;
    video.dispatchEvent(new Event("ratechange"));
    slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(video.playbackRate).toBe(7.95);
    expect(slider.getAttribute("aria-valuetext")).toBe("7.95x");
    video.playbackRate = 0.25;
    video.dispatchEvent(new Event("ratechange"));
    slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(video.playbackRate).toBe(0.3);
  });

  it("单击底栏倍速入口可在 1.0x 与上次非 1x 倍速间一键切换，且边界处禁用 -/+ 按钮", () => {
    startPlaybackRateButtons();

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(2);
    expect(nativeResult.textContent).toBe("2.0x");

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1);
    expect(nativeResult.textContent).toBe("倍速");

    const preset8 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="8"]')!;
    const increaseBtn = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-step="0.05"]')!;
    const decreaseBtn = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-step="-0.05"]')!;
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;

    preset8.click();
    expect(video.playbackRate).toBe(8);
    expect(increaseBtn.disabled).toBe(true);
    expect(decreaseBtn.disabled).toBe(false);

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1);

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(8);

    slider.value = "0";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(decreaseBtn.disabled).toBe(true);
    expect(increaseBtn.disabled).toBe(false);
  });

  it("已有非 1.0x 倍速下开启面板、切换清晰度 blob 或切分P时保持原倍速，并同步记忆槽、按钮与滑块", async () => {
    video.playbackRate = 1.5;
    nativeResult.textContent = "1.5x";
    startPlaybackRateButtons();

    const valueEl = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-value")!;
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;

    expect(video.playbackRate).toBe(1.5);
    expect(nativeResult.textContent).toBe("1.5x");
    expect(valueEl.textContent).toBe("1.50x");
    expect(slider.valueAsNumber).toBeCloseTo(0.516993, 5);

    video.src = "blob:https://www.bilibili.com/quality-switch-1";
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(video.playbackRate).toBe(1.5);
    expect(nativeResult.textContent).toBe("1.5x");
    expect(slider.valueAsNumber).toBeCloseTo(0.516993, 5);

    const preset3 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="3"]')!;
    preset3.click();
    expect(video.playbackRate).toBe(3);

    video.src = "https://example.com/video2.mp4";
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(video.playbackRate).toBe(3);
    expect(nativeResult.textContent).toBe("3.0x");
    expect(slider.valueAsNumber).toBeCloseTo(0.716993, 5);

    video.setAttribute("src", "https://example.com/video3.mp4");
    await Promise.resolve();
    expect(video.playbackRate).toBe(3);
    expect(nativeResult.textContent).toBe("3.0x");

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1);
    expect(nativeResult.textContent).toBe("倍速");

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(3);
  });

  it("关闭增强倍速开关时：超出 B 站原生档位的倍速收敛回 1.0x，原生档位原样保留", () => {
    video.playbackRate = 1.5;
    nativeResult.textContent = "1.5x";
    startPlaybackRateButtons();

    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;
    slider.value = "0.76";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(video.playbackRate).toBe(3.5);

    stopPlaybackRateButtons();
    expect(video.playbackRate).toBe(1);
    expect(nativeResult.textContent).toBe("倍速");

    startPlaybackRateButtons();
    const nextSlider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;
    nextSlider.value = "0.1";
    nextSlider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(video.playbackRate).toBe(0.35);

    stopPlaybackRateButtons();
    expect(video.playbackRate).toBe(1);
    expect(nativeResult.textContent).toBe("倍速");

    for (const nativeRate of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
      video.playbackRate = nativeRate;
      startPlaybackRateButtons();
      stopPlaybackRateButtons();
      expect(video.playbackRate).toBe(nativeRate);
    }

    video.playbackRate = 1.5004;
    startPlaybackRateButtons();
    stopPlaybackRateButtons();
    expect(video.playbackRate).toBeCloseTo(1.5004, 4);
  });

  it("悬停展开面板并带关闭延时；拖拽滑块期间指针离开不关闭面板", () => {
    startPlaybackRateButtons();

    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    expect(popover.getAttribute("data-open")).toBe("true");

    slider.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    nativeRateBtn.dispatchEvent(new Event("pointerleave"));
    vi.advanceTimersByTime(500);
    expect(popover.getAttribute("data-open")).toBe("true");

    window.dispatchEvent(new Event("pointerup"));
    vi.advanceTimersByTime(179);
    expect(popover.getAttribute("data-open")).toBe("true");

    vi.advanceTimersByTime(1);
    expect(popover.getAttribute("data-open")).toBe("false");
  });

  it("鼠标点击预设按钮获得焦点后移开指针，面板应自动关闭并释放内部焦点", () => {
    startPlaybackRateButtons();

    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
    const preset2 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="2"]')!;

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    expect(popover.getAttribute("data-open")).toBe("true");

    preset2.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    preset2.focus();
    preset2.click();
    window.dispatchEvent(new Event("pointerup"));
    expect(document.activeElement).toBe(preset2);

    nativeRateBtn.dispatchEvent(new Event("pointerleave"));
    vi.advanceTimersByTime(180);
    expect(popover.getAttribute("data-open")).toBe("false");
    expect(popover.contains(document.activeElement)).toBe(false);
  });

  it("键盘聚焦进入面板时指针离开保持展开，按 Escape 或失焦后关闭", () => {
    startPlaybackRateButtons();

    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
    const preset2 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="2"]')!;

    preset2.focus();
    expect(popover.getAttribute("data-open")).toBe("true");

    nativeRateBtn.dispatchEvent(new Event("pointerleave"));
    vi.advanceTimersByTime(500);
    expect(popover.getAttribute("data-open")).toBe("true");

    popover.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(popover.getAttribute("data-open")).toBe("false");
  });

  it("拖拽滑块到面板外松手且未收到 pointerleave 时，按指针坐标校准并在延时后关闭", () => {
    startPlaybackRateButtons();

    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;

    vi.spyOn(nativeRateBtn, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 400, 48, 24)
    );
    vi.spyOn(popover, "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 260, 280, 128)
    );

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    slider.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    slider.focus();

    const upOutside = new MouseEvent("pointerup", { bubbles: true, clientX: 500, clientY: 100 });
    slider.dispatchEvent(upOutside);

    vi.advanceTimersByTime(180);
    expect(popover.getAttribute("data-open")).toBe("false");
  });

  it("pointerleave 丢失时，指针移到外部元素、点击外部或窗口失焦均可关闭面板", () => {
    startPlaybackRateButtons();

    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
    const outsideEl = document.createElement("div");
    document.body.appendChild(outsideEl);

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    expect(popover.getAttribute("data-open")).toBe("true");

    outsideEl.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(180);
    expect(popover.getAttribute("data-open")).toBe("false");

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    expect(popover.getAttribute("data-open")).toBe("true");
    outsideEl.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(popover.getAttribute("data-open")).toBe("false");

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    expect(popover.getAttribute("data-open")).toBe("true");
    window.dispatchEvent(new Event("blur"));
    expect(popover.getAttribute("data-open")).toBe("false");
  });

  it("调用 stopPlaybackRateButtons 时移除面板并恢复原生入口属性", () => {
    startPlaybackRateButtons();
    expect(nativeRateBtn.querySelector(".biliscript-rate-popover")).not.toBeNull();

    stopPlaybackRateButtons();
    expect(nativeRateBtn.querySelector(".biliscript-rate-popover")).toBeNull();
    expect(nativeRateBtn.hasAttribute("data-biliscript-rate-enhanced")).toBe(false);
    expect(container.contains(nativeRateBtn)).toBe(true);
    expect(nativeRateBtn.contains(nativeMenu)).toBe(true);
  });

  it("不启动 setInterval 轮询", () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    startPlaybackRateButtons();
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it("记住的倍速持久化到 localStorage 与 chrome.storage.local，新开页面时恢复上次倍速而非默认 2x", () => {
    const extensionStore: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: extensionStore[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(extensionStore, items);
          })
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn()
        }
      }
    };

    startPlaybackRateButtons();
    const preset15 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="1.5"]')!;
    preset15.click();
    expect(extensionStore[LAST_PLAYBACK_RATE_STORAGE_KEY]).toBe(1.5);
    expect(window.localStorage.getItem("biliscript:last-playback-rate")).toBe("1.5");

    stopPlaybackRateButtons();
    window.sessionStorage.clear();
    video.playbackRate = 1;

    startPlaybackRateButtons();
    expect(nativeRateBtn.title).toBe("点击切换 1.5x");
    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1.5);
  });

  it("localStorage 被清空时从 chrome.storage.local 恢复上次倍速，并同步其他标签页的倍速变更", async () => {
    let onChangedListener:
      | ((changes: Record<string, { newValue?: unknown }>, areaName: string) => void)
      | undefined;
    const extensionStore: Record<string, unknown> = {
      [LAST_PLAYBACK_RATE_STORAGE_KEY]: 1.75
    };
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: extensionStore[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(extensionStore, items);
          })
        },
        onChanged: {
          addListener: vi.fn((fn) => {
            onChangedListener = fn;
          }),
          removeListener: vi.fn()
        }
      }
    };

    startPlaybackRateButtons();
    await Promise.resolve();
    await Promise.resolve();

    expect(nativeRateBtn.title).toBe("点击切换 1.75x");
    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1.75);

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1);

    onChangedListener!({ [LAST_PLAYBACK_RATE_STORAGE_KEY]: { newValue: 2.5 } }, "local");
    expect(nativeRateBtn.title).toBe("点击切换 2.5x");
    nativeRateBtn.click();
    expect(video.playbackRate).toBe(2.5);
  });

  it("异步读取扩展存储返回较慢时，不覆盖用户已主动选定的新倍速", async () => {
    let resolveGet!: (value: Record<string, unknown>) => void;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(
            () =>
              new Promise<Record<string, unknown>>((resolve) => {
                resolveGet = resolve;
              })
          ),
          set: vi.fn(async () => {})
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn()
        }
      }
    };

    startPlaybackRateButtons();
    const preset3 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="3"]')!;
    preset3.click();
    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1);

    resolveGet({ [LAST_PLAYBACK_RATE_STORAGE_KEY]: 1.25 });
    await Promise.resolve();
    await Promise.resolve();

    expect(nativeRateBtn.title).toBe("点击切换 3.0x");
    nativeRateBtn.click();
    expect(video.playbackRate).toBe(3);
  });

  it("开合动效使用纯合成器 spring-crisp 入场与异步视觉退场，零 filter 模糊，支持中途打断与卸载清理", () => {
    interface FakeAnim {
      keyframes: Keyframe[];
      options: KeyframeAnimationOptions;
      cancelled: boolean;
      listeners: Map<string, Array<() => void>>;
      addEventListener(type: string, fn: () => void): void;
      cancel(): void;
      finish(): void;
    }

    const anims: FakeAnim[] = [];
    const installMockAnimate = (el: HTMLElement) => {
      el.animate = vi.fn((keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => {
        const listeners = new Map<string, Array<() => void>>();
        const record: FakeAnim = {
          keyframes: Array.isArray(keyframes) ? keyframes : [],
          options: typeof options === "object" && options ? options : {},
          cancelled: false,
          listeners,
          addEventListener(type: string, fn: () => void) {
            const list = listeners.get(type) ?? [];
            list.push(fn);
            listeners.set(type, list);
          },
          cancel() {
            record.cancelled = true;
            for (const fn of [...(listeners.get("cancel") ?? [])]) {
              fn();
            }
          },
          finish() {
            for (const fn of [...(listeners.get("finish") ?? [])]) {
              fn();
            }
          }
        };
        anims.push(record);
        return record as unknown as Animation;
      });
    };

    startPlaybackRateButtons();
    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
    installMockAnimate(popover);

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    expect(popover.getAttribute("data-open")).toBe("true");
    expect(anims).toHaveLength(1);
    expect(anims[0].options.duration).toBe(320);
    expect(String(anims[0].options.easing)).toMatch(/^linear\(/);
    for (const frame of anims[0].keyframes) {
      expect("filter" in frame).toBe(false);
    }

    window.dispatchEvent(new Event("blur"));
    expect(popover.getAttribute("data-open")).toBe("false");
    expect(popover.getAttribute("data-biliscript-closing")).toBe("1");
    expect(popover.inert).toBe(true);
    expect(popover.getAttribute("aria-hidden")).toBe("true");
    expect(anims).toHaveLength(2);
    expect(anims[1].options.duration).toBe(130);
    for (const frame of anims[1].keyframes) {
      expect("filter" in frame).toBe(false);
    }

    anims[1].finish();
    expect(popover.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(popover.inert).toBe(false);
    expect(popover.hasAttribute("aria-hidden")).toBe(false);

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    window.dispatchEvent(new Event("blur"));
    expect(popover.getAttribute("data-biliscript-closing")).toBe("1");
    const midExitAnim = anims[anims.length - 1];

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    expect(midExitAnim.cancelled).toBe(true);
    expect(popover.hasAttribute("data-biliscript-closing")).toBe(false);
    expect(popover.inert).toBe(false);
    expect(popover.getAttribute("data-open")).toBe("true");

    window.dispatchEvent(new Event("blur"));
    const stopExitAnim = anims[anims.length - 1];
    stopPlaybackRateButtons();
    expect(stopExitAnim.cancelled).toBe(true);
    expect(popover.hasAttribute("data-biliscript-closing")).toBe(false);
  });

  it("减少动效或面板拖拽缩放期间，倍速浮层跳过 WAAPI 动效且不进入异步退场态", () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia;

    try {
      startPlaybackRateButtons();
      const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
      const animateSpy = vi.fn();
      popover.animate = animateSpy;

      nativeRateBtn.dispatchEvent(new Event("pointerenter"));
      window.dispatchEvent(new Event("blur"));
      expect(animateSpy).not.toHaveBeenCalled();
      expect(popover.hasAttribute("data-biliscript-closing")).toBe(false);
    } finally {
      window.matchMedia = origMatchMedia;
      stopPlaybackRateButtons();
    }

    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
    try {
      startPlaybackRateButtons();
      const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
      const animateSpy = vi.fn();
      popover.animate = animateSpy;

      nativeRateBtn.dispatchEvent(new Event("pointerenter"));
      window.dispatchEvent(new Event("blur"));
      expect(animateSpy).not.toHaveBeenCalled();
      expect(popover.hasAttribute("data-biliscript-closing")).toBe(false);
    } finally {
      document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    }
  });

  it("触控/粗指针下忽略悬停开浮层，改为点击切换浮层开闭且不触发倍速快切", () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("pointer: coarse") || query.includes("hover: none"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia;

    try {
      startPlaybackRateButtons();
      const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;

      nativeRateBtn.dispatchEvent(new Event("pointerenter"));
      expect(popover.getAttribute("data-open")).toBe("false");

      nativeRateBtn.click();
      expect(popover.getAttribute("data-open")).toBe("true");
      expect(video.playbackRate).toBe(1);

      nativeRateBtn.click();
      expect(popover.getAttribute("data-open")).toBe("false");
      expect(video.playbackRate).toBe(1);

      nativeRateBtn.dispatchEvent(Object.assign(new Event("pointerenter"), { pointerType: "mouse" }));
      expect(popover.getAttribute("data-open")).toBe("true");
      nativeRateBtn.click();
      expect(video.playbackRate).toBe(2);
    } finally {
      window.matchMedia = origMatchMedia;
      stopPlaybackRateButtons();
    }
  });

  it("触控拖出滑块并松手或收到文档 mouseleave 后保留倍速浮层", () => {
    startPlaybackRateButtons();
    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;
    vi.spyOn(popover, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 260, 280, 128));
    nativeRateBtn.dispatchEvent(Object.assign(new Event("pointerenter"), { pointerType: "touch" }));
    nativeRateBtn.click();
    slider.dispatchEvent(Object.assign(new Event("pointerdown", { bubbles: true }), { pointerType: "touch" }));
    slider.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 500, clientY: 100 }));
    vi.runOnlyPendingTimers();
    expect(popover.getAttribute("data-open")).toBe("true");
    document.dispatchEvent(new MouseEvent("mouseleave"));
    vi.runOnlyPendingTimers();
    expect(popover.getAttribute("data-open")).toBe("true");
  });

  it("混合设备收到 pointerType=touch 的点击切换浮层，随后 mouse 悬停恢复原有行为", () => {
    startPlaybackRateButtons();
    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover")!;

    const touchDown = new Event("pointerdown", { bubbles: true });
    Object.defineProperty(touchDown, "pointerType", { value: "touch" });
    nativeRateBtn.dispatchEvent(touchDown);

    const touchEnter = new Event("pointerenter");
    Object.defineProperty(touchEnter, "pointerType", { value: "touch" });
    nativeRateBtn.dispatchEvent(touchEnter);
    expect(popover.getAttribute("data-open")).toBe("false");

    nativeRateBtn.dispatchEvent(new FocusEvent("focusin"));
    expect(popover.getAttribute("data-open")).toBe("false");

    nativeRateBtn.click();
    expect(popover.getAttribute("data-open")).toBe("true");
    expect(video.playbackRate).toBe(1);

    const mouseEnter = new Event("pointerenter");
    Object.defineProperty(mouseEnter, "pointerType", { value: "mouse" });
    nativeRateBtn.dispatchEvent(mouseEnter);
    nativeRateBtn.click();
    expect(video.playbackRate).toBe(2);
  });
});
