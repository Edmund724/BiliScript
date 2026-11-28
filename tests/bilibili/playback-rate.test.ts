// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  PLAYBACK_RATE_MAX,
  PLAYBACK_RATE_MIN,
  PLAYBACK_RATE_PRESETS,
  PLAYBACK_RATE_STEP,
  startPlaybackRateButtons,
  stopPlaybackRateButtons
} from "../../extension/bilibili/playback-rate.js";

describe("bilibili/playback-rate 播放器增强倍速面板模块", () => {
  let container: HTMLElement;
  let nativeRateBtn: HTMLElement;
  let nativeResult: HTMLElement;
  let nativeMenu: HTMLElement;
  let video: HTMLVideoElement;

  beforeEach(() => {
    vi.useFakeTimers();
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
    window.sessionStorage.clear();
    document.body.innerHTML = "";
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("启动时增强原生倍速入口而不新增底栏兄弟按钮，挂载滑块与 6 颗快捷胶囊", () => {
    startPlaybackRateButtons();

    expect(container.children.length).toBe(1);
    expect(container.children[0]).toBe(nativeRateBtn);
    expect(nativeRateBtn.getAttribute("data-biliscript-rate-enhanced")).toBe("true");

    const popover = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-popover");
    expect(popover).not.toBeNull();
    expect(popover?.getAttribute("data-open")).toBe("false");
    expect(popover?.querySelector(".biliscript-rate-title")?.textContent).toBe("播放速度");

    const slider = popover?.querySelector<HTMLInputElement>(".biliscript-rate-slider");
    expect(slider?.min).toBe(String(PLAYBACK_RATE_MIN));
    expect(slider?.max).toBe(String(PLAYBACK_RATE_MAX));
    expect(slider?.step).toBe(String(PLAYBACK_RATE_STEP));
    expect(slider?.value).toBe("1");

    const presets = Array.from(popover?.querySelectorAll<HTMLButtonElement>(".biliscript-rate-preset") ?? []);
    expect(presets.map((btn) => Number(btn.dataset.ratePreset))).toEqual([...PLAYBACK_RATE_PRESETS]);
    expect(presets.map((btn) => btn.textContent)).toEqual(["1.0", "1.25", "1.5", "2.0", "3.0", "4.0"]);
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
    expect(preset3.hasAttribute("data-active")).toBe(false);
    expect(preset3.hasAttribute("aria-pressed")).toBe(false);

    increaseBtn.click();
    expect(video.playbackRate).toBe(3.05);
    expect(valueEl.textContent).toBe("3.05x");
    expect(nativeResult.textContent).toBe("3.05x");

    decreaseBtn.click();
    expect(video.playbackRate).toBe(3);

    slider.value = "2.25";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(video.playbackRate).toBe(2.25);
    expect(valueEl.textContent).toBe("2.25x");
    expect(slider.getAttribute("aria-valuetext")).toBe("2.25x");
    expect(slider.style.getPropertyValue("--control-value")).toBe("2.25");
    expect(nativeResult.textContent).toBe("2.25x");
  });

  it("单击底栏倍速入口可在 1.0x 与上次非 1x 倍速间一键切换，且边界处禁用 -/+ 按钮", () => {
    startPlaybackRateButtons();

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(2);
    expect(nativeResult.textContent).toBe("2.0x");

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1);
    expect(nativeResult.textContent).toBe("倍速");

    const preset4 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="4"]')!;
    const increaseBtn = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-step="0.05"]')!;
    const decreaseBtn = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-step="-0.05"]')!;
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;

    preset4.click();
    expect(video.playbackRate).toBe(4);
    expect(increaseBtn.disabled).toBe(true);
    expect(decreaseBtn.disabled).toBe(false);

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(1);

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(4);

    slider.value = "0.25";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(decreaseBtn.disabled).toBe(true);
    expect(increaseBtn.disabled).toBe(false);
  });

  it("视频源变化时自动恢复 1.0x，但保留上次倍速供单击一键恢复", async () => {
    startPlaybackRateButtons();

    const preset3 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="3"]')!;
    preset3.click();
    expect(video.playbackRate).toBe(3);

    video.src = "https://example.com/video2.mp4";
    video.dispatchEvent(new Event("loadedmetadata"));
    expect(video.playbackRate).toBe(1);
    expect(nativeResult.textContent).toBe("倍速");

    nativeRateBtn.click();
    expect(video.playbackRate).toBe(3);

    video.setAttribute("src", "https://example.com/video3.mp4");
    await Promise.resolve();
    expect(video.playbackRate).toBe(1);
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
});
