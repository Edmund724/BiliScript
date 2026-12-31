// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { findNextVideoButton } from "../../apps/extension/src/reader/player-next-video.js";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("稍后再看定位下一集按钮", () => {
  it("兼容旧版与番剧/课程播放器下一集选择器（squirtle-video-next）", () => {
    document.body.innerHTML = `
      <div class="squirtle-player-wrap">
        <div class="squirtle-video-next" role="button"></div>
      </div>
    `;
    const nextEl = document.querySelector<HTMLElement>(".squirtle-video-next")!;
    expect(findNextVideoButton(document)).toBe(nextEl);
  });

  it("排除缺失、隐藏或禁用的按钮", () => {
    expect(findNextVideoButton(document)).toBeNull();

    document.body.innerHTML = `
      <div class="bpx-player-container">
        <button type="button" class="bpx-player-ctrl-next" hidden></button>
      </div>
    `;
    expect(findNextVideoButton(document)).toBeNull();

    const btn = document.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next")!;
    btn.hidden = false;
    btn.setAttribute("aria-disabled", "true");
    expect(findNextVideoButton(document)).toBeNull();

    btn.removeAttribute("aria-disabled");
    btn.classList.add("bpx-state-disabled");
    expect(findNextVideoButton(document)).toBeNull();

    btn.classList.remove("bpx-state-disabled");
    btn.classList.add("bpx-state-hide");
    expect(findNextVideoButton(document)).toBeNull();

    btn.classList.remove("bpx-state-hide");
    btn.setAttribute("data-disabled", "true");
    expect(findNextVideoButton(document)).toBeNull();

    btn.removeAttribute("data-disabled");
    btn.style.display = "none";
    expect(findNextVideoButton(document)).toBeNull();
  });

  it("播放器控制栏静置自动隐藏（父级 visibility: hidden / opacity: 0 / pointer-events: none）时仍能识别按钮", () => {
    document.body.innerHTML = `
      <div class="bpx-player-container">
        <div class="bpx-player-control-wrap" style="visibility: hidden; opacity: 0; pointer-events: none;">
          <button type="button" class="bpx-player-ctrl-next" aria-label="下一个"></button>
        </div>
      </div>
    `;
    const nextBtn = document.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next")!;
    expect(findNextVideoButton(document)).toBe(nextBtn);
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

    expect(findNextVideoButton(document)).toBe(outerBtn);
    expect(findNextVideoButton(document, preferredHost)).toBe(preferredBtn);

    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: preferredHost
    });
    expect(findNextVideoButton(document)).toBe(preferredBtn);
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: null
    });
  });
});
