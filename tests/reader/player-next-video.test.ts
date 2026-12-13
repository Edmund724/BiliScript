// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  advanceToNextVideo,
  canAdvanceToNextVideo,
  findNextVideoButton
} from "../../apps/extension/src/reader/player-next-video.js";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("player-next-video 页内自动切集（PlayerBridge 桌面实现）", () => {
  it("B 站 BPX 播放器存在可用「下一个」按钮时点击切集，且不篡改视频播放态与原生自动连播开关", () => {
    document.body.innerHTML = `
      <div class="bpx-player-container">
        <video></video>
        <div class="bpx-player-control-wrap">
          <button type="button" class="bpx-player-ctrl-btn bpx-player-ctrl-next" aria-label="下一个"></button>
          <input type="checkbox" class="bpx-player-ctrl-setting-handoff" checked />
        </div>
      </div>
    `;
    const video = document.querySelector("video") as HTMLVideoElement;
    const pauseSpy = vi.spyOn(video, "pause").mockImplementation(() => {});
    const playSpy = vi.spyOn(video, "play").mockResolvedValue(undefined);
    const autoplayToggle = document.querySelector<HTMLInputElement>(".bpx-player-ctrl-setting-handoff")!;
    const nextBtn = document.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next")!;
    const onClick = vi.fn();
    nextBtn.addEventListener("click", onClick);

    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(true);
    expect(findNextVideoButton(document, "bilibili")).toBe(nextBtn);
    expect(advanceToNextVideo(document, "bilibili")).toEqual({ triggered: true });

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(playSpy).not.toHaveBeenCalled();
    expect(autoplayToggle.checked).toBe(true);
  });

  it("兼容旧版与番剧/课程播放器下一集选择器（squirtle-video-next）", () => {
    document.body.innerHTML = `
      <div class="squirtle-player-wrap">
        <div class="squirtle-video-next" role="button"></div>
      </div>
    `;
    const nextEl = document.querySelector<HTMLElement>(".squirtle-video-next")!;
    const onClick = vi.fn();
    nextEl.addEventListener("click", onClick);

    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(true);
    expect(advanceToNextVideo(document, "bilibili")).toEqual({ triggered: true });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("按钮缺失、隐藏或禁用时判定不可切集并返回结构化原因", () => {
    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(false);
    expect(advanceToNextVideo(document, "bilibili")).toEqual({
      triggered: false,
      reason: "player-unavailable"
    });

    document.body.innerHTML = `
      <div class="bpx-player-container">
        <button type="button" class="bpx-player-ctrl-next" hidden></button>
      </div>
    `;
    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(false);
    expect(advanceToNextVideo(document, "bilibili")).toEqual({
      triggered: false,
      reason: "no-next-button"
    });

    const btn = document.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next")!;
    btn.hidden = false;
    btn.setAttribute("aria-disabled", "true");
    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(false);

    btn.removeAttribute("aria-disabled");
    btn.classList.add("bpx-state-disabled");
    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(false);

    btn.classList.remove("bpx-state-disabled");
    btn.classList.add("bpx-state-hide");
    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(false);

    btn.classList.remove("bpx-state-hide");
    btn.setAttribute("data-disabled", "true");
    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(false);

    btn.removeAttribute("data-disabled");
    btn.style.display = "none";
    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(false);
  });

  it("播放器控制栏静置自动隐藏（父级 visibility: hidden / opacity: 0 / pointer-events: none）时仍可触发下一集", () => {
    document.body.innerHTML = `
      <div class="bpx-player-container">
        <div class="bpx-player-control-wrap" style="visibility: hidden; opacity: 0; pointer-events: none;">
          <button type="button" class="bpx-player-ctrl-next" aria-label="下一个"></button>
        </div>
      </div>
    `;
    const nextBtn = document.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next")!;
    const onClick = vi.fn();
    nextBtn.addEventListener("click", onClick);

    expect(canAdvanceToNextVideo(document, "bilibili")).toBe(true);
    expect(advanceToNextVideo(document, "bilibili")).toEqual({ triggered: true });
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("YouTube 播放器依据 .ytp-next-button 有效 href 判断切集可用性", () => {
    document.body.innerHTML = `
      <div id="movie_player">
        <a class="ytp-next-button" href="/watch?v=nextVideo123"></a>
      </div>
    `;
    const nextLink = document.querySelector<HTMLAnchorElement>(".ytp-next-button")!;
    const onClick = vi.fn((e: Event) => e.preventDefault());
    nextLink.addEventListener("click", onClick);

    expect(canAdvanceToNextVideo(document, "youtube")).toBe(true);
    expect(advanceToNextVideo(document, "youtube")).toEqual({ triggered: true });
    expect(onClick).toHaveBeenCalledTimes(1);

    nextLink.setAttribute("href", "");
    expect(canAdvanceToNextVideo(document, "youtube")).toBe(false);
    expect(advanceToNextVideo(document, "youtube")).toEqual({
      triggered: false,
      reason: "no-next-button"
    });
  });

  it("优先选取全屏宿主或指定 preferredHost 内的下一集按钮并跳过扩展自有节点", () => {
    document.body.innerHTML = `
      <div class="bpx-player-container" id="outer-player">
        <div data-biliscript-extension-node="1">
          <button type="button" class="bpx-player-ctrl-next" id="ext-btn"></button>
        </div>
        <button type="button" class="bpx-player-ctrl-next" id="outer-btn"></button>
      </div>
      <div class="bpx-player-container" id="preferred-player">
        <button type="button" class="bpx-player-ctrl-next" id="preferred-btn"></button>
      </div>
    `;
    const preferredHost = document.getElementById("preferred-player") as HTMLElement;
    const preferredBtn = document.getElementById("preferred-btn") as HTMLElement;
    const outerBtn = document.getElementById("outer-btn") as HTMLElement;

    expect(findNextVideoButton(document, "bilibili")).toBe(outerBtn);
    expect(findNextVideoButton(document, "bilibili", { preferredHost })).toBe(preferredBtn);

    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: preferredHost
    });
    expect(findNextVideoButton(document, "bilibili")).toBe(preferredBtn);
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: null
    });
  });
});
