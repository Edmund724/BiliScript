// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupEnvironment } from "../setup.js";

let LAST_VOLUME_STORAGE_KEY: string;
let VOLUME_BOOST_MAX: number;
let startVolumeBoost: () => void;
let stopVolumeBoost: () => void;

class FakeAudioParam {
  value = 1;
}

class FakeGainNode {
  gain = new FakeAudioParam();
  connect = vi.fn();
  disconnect = vi.fn();
}

class FakeSourceNode {
  connect = vi.fn();
  disconnect = vi.fn();
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static nextState: AudioContextState = "running";

  state: AudioContextState;
  destination = {};
  sources: Array<{ video: HTMLVideoElement; node: FakeSourceNode }> = [];
  gains: FakeGainNode[] = [];
  resume = vi.fn(async () => {
    this.state = "running";
  });
  createMediaElementSource = vi.fn((video: HTMLVideoElement) => {
    const node = new FakeSourceNode();
    this.sources.push({ video, node });
    return node;
  });
  createGain = vi.fn(() => {
    const node = new FakeGainNode();
    this.gains.push(node);
    return node;
  });

  constructor() {
    this.state = FakeAudioContext.nextState;
    FakeAudioContext.instances.push(this);
  }
}

interface StorageStub {
  store: Record<string, unknown>;
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  onChangedListener: ((changes: Record<string, { newValue?: unknown }>, areaName: string) => void) | null;
}

function stubChromeStorage(initial: Record<string, unknown> = {}): StorageStub {
  const store: Record<string, unknown> = { ...initial };
  let onChangedListener:
    | ((changes: Record<string, { newValue?: unknown }>, areaName: string) => void)
    | null = null;
  const get = vi.fn(async (key: string) => ({ [key]: store[key] }));
  const set = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(store, items);
  });
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      local: { get, set },
      onChanged: {
        addListener: vi.fn((listener) => {
          onChangedListener = listener;
        }),
        removeListener: vi.fn()
      }
    }
  };
  return {
    store,
    get,
    set,
    get onChangedListener() {
      return onChangedListener;
    }
  };
}

function getFakeContext(): FakeAudioContext {
  const context = FakeAudioContext.instances[0];
  if (!context) throw new Error("FakeAudioContext was not created");
  return context;
}

function createVodPlayer(): {
  container: HTMLElement;
  host: HTMLElement;
  nativeBox: HTMLElement;
  video: HTMLVideoElement;
} {
  const container = document.createElement("div");
  container.className = "bpx-player-container";
  const controlBar = document.createElement("div");
  controlBar.className = "bpx-player-control-bottom-right";
  const host = document.createElement("div");
  host.className = "bpx-player-ctrl-btn bpx-player-ctrl-volume";
  const nativeBox = document.createElement("div");
  nativeBox.className = "bpx-player-ctrl-volume-box";
  host.appendChild(nativeBox);
  controlBar.appendChild(host);
  container.appendChild(controlBar);
  document.body.appendChild(container);

  const video = document.createElement("video");
  video.src = "https://example.com/video1.mp4";
  document.body.appendChild(video);
  return { container, host, nativeBox, video };
}

function createLivePlayer(): {
  host: HTMLElement;
  nativePanel: HTMLElement;
  video: HTMLVideoElement;
} {
  const player = document.createElement("div");
  player.id = "live-player";
  const controlArea = document.createElement("div");
  controlArea.className = "control-area";
  const host = document.createElement("div");
  host.className = "volume svelte-qk4eah";
  const nativePanel = document.createElement("div");
  nativePanel.className = "panel volume-control";
  host.appendChild(nativePanel);
  controlArea.appendChild(host);
  player.appendChild(controlArea);
  const video = document.createElement("video");
  video.src = "https://example.com/live.mp4";
  player.appendChild(video);
  document.body.appendChild(player);
  return { host, nativePanel, video };
}

function setSliderPosition(host: HTMLElement, position: number): void {
  const slider = host.querySelector<HTMLInputElement>(".biliscript-volume-slider")!;
  slider.valueAsNumber = position;
  slider.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSliderValue(host: HTMLElement, percent: number): void {
  setSliderPosition(host, Math.sqrt(percent / VOLUME_BOOST_MAX));
}

function expectSliderVolume(host: HTMLElement, percent: number): void {
  const slider = host.querySelector<HTMLInputElement>(".biliscript-volume-slider")!;
  expect(slider.valueAsNumber).toBeCloseTo(Math.sqrt(percent / VOLUME_BOOST_MAX), 5);
  expect(slider.getAttribute("aria-valuetext")).toBe(`${percent}%`);
}

function notifyVolumeChange(video: HTMLVideoElement, nextVolume: number): void {
  video.volume = nextVolume;
  video.dispatchEvent(new Event("volumechange"));
}

function notifyMuted(video: HTMLVideoElement, muted: boolean): void {
  video.muted = muted;
  video.dispatchEvent(new Event("volumechange"));
}

describe("bilibili/volume-boost 原生音量控件接管与 300% 非线性增益", () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;
  let storage: StorageStub;

  beforeEach(async () => {
    vi.resetModules();
    setupEnvironment();
    vi.useFakeTimers();
    window.localStorage.clear();
    document.body.innerHTML = "";
    FakeAudioContext.nextState = "running";
    FakeAudioContext.instances = [];
    vi.stubGlobal("AudioContext", FakeAudioContext);
    storage = stubChromeStorage();
    const volumeBoost = await import("../../apps/extension/src/bilibili/volume-boost.js");
    LAST_VOLUME_STORAGE_KEY = volumeBoost.LAST_VOLUME_STORAGE_KEY;
    VOLUME_BOOST_MAX = volumeBoost.VOLUME_BOOST_MAX;
    startVolumeBoost = volumeBoost.startVolumeBoost;
    stopVolumeBoost = volumeBoost.stopVolumeBoost;
  });

  afterEach(() => {
    stopVolumeBoost();
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
    window.localStorage.clear();
    document.body.innerHTML = "";
    FakeAudioContext.nextState = "running";
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("接管 VOD 原生音量容器且不新增底栏兄弟，挂载 0–300 滑块并保留原生弹层节点", () => {
    const { container, host, nativeBox, video } = createVodPlayer();

    startVolumeBoost();

    expect(container.children).toHaveLength(1);
    expect(container.contains(host)).toBe(true);
    expect(host.getAttribute("data-biliscript-volume-enhanced")).toBe("true");
    expect(nativeBox.parentElement).toBe(host);
    expect(host.querySelectorAll(".bpx-player-ctrl-volume-box")).toHaveLength(1);

    const popover = host.querySelector<HTMLElement>(".biliscript-volume-popover")!;
    expect(popover.getAttribute("data-open")).toBe("false");
    expect(popover.children).toHaveLength(2);
    expect(popover.querySelector(".biliscript-volume-title")).toBeNull();
    expect(popover.querySelector(".biliscript-volume-step")).toBeNull();
    expect(popover.querySelector(".biliscript-volume-value")?.textContent).toBe("100");

    const slider = popover.querySelector<HTMLInputElement>(".biliscript-volume-slider")!;
    expect(slider.valueAsNumber).toBeCloseTo(Math.sqrt(100 / VOLUME_BOOST_MAX), 5);
    expect(slider.getAttribute("aria-label")).toBe("音量");
    expect(slider.getAttribute("aria-valuetext")).toBe("100%");
    expect(video.volume).toBe(1);
  });

  it("适配直播播放器音量容器并同时隐藏原生面板节点", () => {
    const { host, nativePanel, video } = createLivePlayer();

    startVolumeBoost();

    expect(host.getAttribute("data-biliscript-volume-enhanced")).toBe("true");
    expect(nativePanel.parentElement).toBe(host);
    const popover = host.querySelector<HTMLElement>(".biliscript-volume-popover")!;
    expect(popover).not.toBeNull();
    expect(popover.querySelector(".biliscript-volume-slider")).not.toBeNull();
    expect(video.volume).toBe(1);
  });

  it("滑轨按平方曲线映射到 0–300%，超过 100% 才创建 Web Audio 增益节点", () => {
    const { host, video } = createVodPlayer();
    startVolumeBoost();

    const slider = host.querySelector<HTMLInputElement>(".biliscript-volume-slider")!;
    const valueEl = host.querySelector<HTMLElement>(".biliscript-volume-value")!;

    setSliderPosition(host, 0.2);
    expect(video.volume).toBeCloseTo(0.12, 5);
    setSliderPosition(host, 0.5);
    expect(video.volume).toBeCloseTo(0.75, 5);
    expect(valueEl.textContent).toBe("75");
    expect(slider.getAttribute("aria-valuetext")).toBe("75%");
    expect(slider.style.getPropertyValue("--slider-progress")).toBe("50%");
    setSliderPosition(host, Math.sqrt(100 / VOLUME_BOOST_MAX));
    expect(video.volume).toBe(1);
    expect(FakeAudioContext.instances).toHaveLength(0);

    setSliderPosition(host, 0.866);
    const context = getFakeContext();
    expect(video.volume).toBe(1);
    expect(valueEl.textContent).toBe("225");
    expect(context.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(context.createMediaElementSource).toHaveBeenCalledWith(video);
    expect(context.gains).toHaveLength(1);
    expect(context.gains[0]?.gain.value).toBe(2.25);
    expect(context.sources[0]?.node.connect).toHaveBeenCalledWith(context.gains[0]);
    expect(context.gains[0]?.connect).toHaveBeenCalledWith(context.destination);

    setSliderPosition(host, 1);
    expect(video.volume).toBe(1);
    expect(valueEl.textContent).toBe("300");
    expect(slider.getAttribute("aria-valuetext")).toBe("300%");
    expect(context.gains[0]?.gain.value).toBe(3);

    setSliderValue(host, 100);
    expect(video.volume).toBe(1);
    expect(context.gains[0]?.gain.value).toBe(1);
    expect(context.createMediaElementSource).toHaveBeenCalledTimes(1);

    setSliderPosition(host, 0);
    expect(video.volume).toBe(0);
    expect(valueEl.textContent).toBe("0");
    expect(slider.value).toBe("0");
  });

  it("方向键跨越原声音量上限时每次调节一个百分点", () => {
    const { host, video } = createLivePlayer();
    startVolumeBoost();
    const slider = host.querySelector<HTMLInputElement>(".biliscript-volume-slider")!;
    slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expectSliderVolume(host, 101);
    expect(getFakeContext().gains[0]?.gain.value).toBe(1.01);
    slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expectSliderVolume(host, 100);
    expect(getFakeContext().gains[0]?.gain.value).toBe(1);
    expect(video.volume).toBe(1);
  });

  it("静音时按向下键保留解除静音后的音量和记忆", () => {
    const { host, video } = createLivePlayer();
    startVolumeBoost();
    setSliderValue(host, 150);
    notifyMuted(video, true);
    const slider = host.querySelector<HTMLInputElement>(".biliscript-volume-slider")!;
    slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    notifyMuted(video, false);
    expectSliderVolume(host, 150);
    expect(storage.store[LAST_VOLUME_STORAGE_KEY]).toBe(150);
  });

  it("保留 VOD 原生图标点击音量切换，面板内交互不冒泡触发宿主点击", () => {
    const { host, video } = createVodPlayer();
    startVolumeBoost();
    setSliderValue(host, 150);
    const context = getFakeContext();

    let hostClickCount = 0;
    let baseVolume = 1;
    host.addEventListener("click", () => {
      hostClickCount += 1;
      if (video.volume > 0) {
        baseVolume = video.volume;
        video.volume = 0;
      } else {
        video.volume = baseVolume;
      }
      video.dispatchEvent(new Event("volumechange"));
    });

    host.click();
    expect(hostClickCount).toBe(1);
    expect(video.volume).toBe(0);
    expectSliderVolume(host, 0);
    expect(context.gains[0]?.gain.value).toBe(1.5);

    host.click();
    expect(hostClickCount).toBe(2);
    expect(video.volume).toBe(1);
    expectSliderVolume(host, 150);
    expect(host.querySelector(".biliscript-volume-value")?.textContent).toBe("150");

    const popover = host.querySelector<HTMLElement>(".biliscript-volume-popover")!;
    const slider = host.querySelector<HTMLInputElement>(".biliscript-volume-slider")!;
    popover.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    slider.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    setSliderValue(host, 155);
    expect(hostClickCount).toBe(2);
    expect(video.volume).toBe(1);
    expectSliderVolume(host, 155);
  });

  it("保留直播原生图标静音切换，静音时读数与滑块归 0，调整音量会解除静音", () => {
    const { host, video } = createLivePlayer();
    startVolumeBoost();
    setSliderValue(host, 150);

    let hostClickCount = 0;
    host.addEventListener("click", () => {
      hostClickCount += 1;
      video.muted = !video.muted;
      video.dispatchEvent(new Event("volumechange"));
    });

    host.click();
    expect(hostClickCount).toBe(1);
    expect(video.muted).toBe(true);
    expectSliderVolume(host, 0);
    expect(host.querySelector<HTMLElement>(".biliscript-volume-value")!.textContent).toBe("0");

    setSliderValue(host, 155);
    expect(video.muted).toBe(false);
    expectSliderVolume(host, 155);
    expect(hostClickCount).toBe(1);

    host.click();
    expect(video.muted).toBe(true);
    setSliderValue(host, 0);
    expect(video.muted).toBe(true);
    expect(video.volume).toBe(0);
  });

  it("悬停、拖拽与键盘交互控制面板开合，独立点击外部或按 Escape 关闭", () => {
    const { host } = createVodPlayer();
    startVolumeBoost();
    const popover = host.querySelector<HTMLElement>(".biliscript-volume-popover")!;
    const slider = host.querySelector<HTMLInputElement>(".biliscript-volume-slider")!;

    host.dispatchEvent(new Event("pointerenter"));
    expect(popover.getAttribute("data-open")).toBe("true");

    slider.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    host.dispatchEvent(new Event("pointerleave"));
    vi.advanceTimersByTime(500);
    expect(popover.getAttribute("data-open")).toBe("true");

    window.dispatchEvent(new Event("pointerup"));
    vi.advanceTimersByTime(180);
    expect(popover.getAttribute("data-open")).toBe("false");

    slider.focus();
    expect(popover.getAttribute("data-open")).toBe("true");
    popover.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(popover.getAttribute("data-open")).toBe("false");

    host.dispatchEvent(new Event("pointerenter"));
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(popover.getAttribute("data-open")).toBe("false");
  });

  it("音量记忆写入 localStorage 与 chrome.storage.local，新页面启动后恢复超过 100% 的增益", async () => {
    const { host, video } = createVodPlayer();
    startVolumeBoost();
    setSliderValue(host, 150);

    expect(storage.store[LAST_VOLUME_STORAGE_KEY]).toBe(150);
    expect(window.localStorage.getItem("biliscript:last-volume")).toBe("150");

    stopVolumeBoost();
    expect(video.volume).toBe(1);
    expect(getFakeContext().gains[0]!.gain.value).toBe(1);

    video.remove();
    const nextVideo = document.createElement("video");
    nextVideo.src = "https://example.com/video2.mp4";
    document.body.appendChild(nextVideo);
    const beforeSources = getFakeContext().createMediaElementSource.mock.calls.length;

    startVolumeBoost();
    expectSliderVolume(host, 150);
    expect(host.querySelector(".biliscript-volume-value")?.textContent).toBe("150");
    expect(nextVideo.volume).toBe(1);
    expect(getFakeContext().createMediaElementSource.mock.calls.length).toBe(beforeSources + 1);
    expect(getFakeContext().gains.at(-1)?.gain.value).toBe(1.5);

    await Promise.resolve();
    await Promise.resolve();
    expectSliderVolume(host, 150);
  });

  it("localStorage 被清空时从 chrome.storage.local 恢复音量，并在同页重新应用", async () => {
    window.localStorage.clear();
    storage = stubChromeStorage({ [LAST_VOLUME_STORAGE_KEY]: 65 });
    const { host, video } = createVodPlayer();
    video.volume = 1;

    startVolumeBoost();
    await Promise.resolve();
    await Promise.resolve();

    expect(storage.get).toHaveBeenCalledWith(LAST_VOLUME_STORAGE_KEY);
    expect(video.volume).toBeCloseTo(0.65, 5);
    expectSliderVolume(host, 65);
    expect(window.localStorage.getItem("biliscript:last-volume")).toBe("65");
  });

  it("异步读取扩展存储较慢时不覆盖用户已选定的新音量", async () => {
    let resolveGet!: (value: Record<string, unknown>) => void;
    const get = vi.fn(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveGet = resolve;
        })
    );
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: { get, set: vi.fn(async () => {}) },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
      }
    };
    const { host } = createVodPlayer();
    startVolumeBoost();
    setSliderValue(host, 180);

    resolveGet({ [LAST_VOLUME_STORAGE_KEY]: 60 });
    await Promise.resolve();
    await Promise.resolve();

    expectSliderVolume(host, 180);
    expect(host.querySelector(".biliscript-volume-value")?.textContent).toBe("180");
  });

  it("外部直接改写 video.volume（伴看压低）按当前增益比例同步 UI 且不污染记忆", () => {
    const { host, video } = createVodPlayer();
    startVolumeBoost();
    setSliderValue(host, 150);
    storage.set.mockClear();

    notifyVolumeChange(video, 0.5);
    expect(getFakeContext().gains[0]?.gain.value).toBe(1.5);
    expectSliderVolume(host, 75);
    expect(host.querySelector(".biliscript-volume-value")?.textContent).toBe("75");
    expect(storage.store[LAST_VOLUME_STORAGE_KEY]).toBe(150);
    expect(window.localStorage.getItem("biliscript:last-volume")).toBe("150");
    expect(storage.set).not.toHaveBeenCalled();

    notifyVolumeChange(video, 1);
    expectSliderVolume(host, 150);
    expect(host.querySelector(".biliscript-volume-value")?.textContent).toBe("150");
  });

  it("扩展存储外部变更会更新当前记忆并应用到当前视频", () => {
    const { host, video } = createVodPlayer();
    startVolumeBoost();

    storage.onChangedListener?.({ [LAST_VOLUME_STORAGE_KEY]: { newValue: 125 } }, "local");

    expect(video.volume).toBe(1);
    expect(getFakeContext().gains.at(-1)?.gain.value).toBe(1.25);
    expectSliderVolume(host, 125);
    expect(host.querySelector(".biliscript-volume-value")?.textContent).toBe("125");
  });

  it("恢复超过 100% 记忆时若 AudioContext 挂起，则等待用户手势恢复后再接入增益，避免提前静音", async () => {
    window.localStorage.setItem("biliscript:last-volume", "150");
    FakeAudioContext.nextState = "suspended";
    const { host, video } = createVodPlayer();

    startVolumeBoost();
    const context = getFakeContext();
    expect(video.volume).toBe(1);
    expect(context.createMediaElementSource).not.toHaveBeenCalled();
    expect(context.sources).toHaveLength(0);
    expectSliderVolume(host, 100);

    document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();

    expect(context.resume).toHaveBeenCalled();
    expect(context.createMediaElementSource).toHaveBeenCalledWith(video);
    expect(context.gains[0]?.gain.value).toBe(1.5);
    expectSliderVolume(host, 150);
  });

  it("恢复超过 100% 记忆时若 AudioContext 挂起，视频 play 事件尝试恢复并接入增益", async () => {
    window.localStorage.setItem("biliscript:last-volume", "150");
    FakeAudioContext.nextState = "suspended";
    const { host, video } = createVodPlayer();

    startVolumeBoost();
    const context = getFakeContext();
    expect(context.createMediaElementSource).not.toHaveBeenCalled();

    video.dispatchEvent(new Event("play"));
    await Promise.resolve();
    await Promise.resolve();

    expect(context.resume).toHaveBeenCalled();
    expect(context.createMediaElementSource).toHaveBeenCalledWith(video);
    expect(context.gains[0]?.gain.value).toBe(1.5);
    expectSliderVolume(host, 150);
  });

  it("切换视频时旧元素增益归一并为新视频恢复记忆音量", async () => {
    const { host, video } = createVodPlayer();
    startVolumeBoost();
    setSliderValue(host, 150);
    expect(getFakeContext().gains[0]?.gain.value).toBe(1.5);

    const nextVideo = document.createElement("video");
    nextVideo.src = "https://example.com/video-next.mp4";
    video.remove();
    document.body.appendChild(nextVideo);
    const beforeSources = getFakeContext().createMediaElementSource.mock.calls.length;

    document.dispatchEvent(new Event("loadedmetadata", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(20);

    expect(getFakeContext().gains[0]?.gain.value).toBe(1);
    expect(getFakeContext().createMediaElementSource.mock.calls.length).toBe(beforeSources + 1);
    expect(nextVideo.volume).toBe(1);
    expect(getFakeContext().gains.at(-1)?.gain.value).toBe(1.5);
    expectSliderVolume(host, 150);
  });

  it("停止音量增强时移除面板与增强标记，恢复基础音量并保留已接管的音频节点为 1x 增益", () => {
    const { container, host, nativeBox, video } = createVodPlayer();
    startVolumeBoost();
    setSliderValue(host, 150);
    const context = getFakeContext();

    stopVolumeBoost();

    expect(host.querySelector(".biliscript-volume-popover")).toBeNull();
    expect(host.hasAttribute("data-biliscript-volume-enhanced")).toBe(false);
    expect(host.hasAttribute("data-biliscript-volume-open")).toBe(false);
    expect(nativeBox.parentElement).toBe(host);
    expect(container.contains(host)).toBe(true);
    expect(context.gains[0]?.gain.value).toBe(1);
    expect(video.volume).toBe(1);
    expect(context.sources).toHaveLength(1);
  });

  it("外部压低音量后停止增强时归一增益并保留当前有效基础音量", () => {
    const { host, video } = createVodPlayer();
    startVolumeBoost();
    setSliderValue(host, 150);
    notifyVolumeChange(video, 0.5);
    const context = getFakeContext();

    stopVolumeBoost();

    expect(context.gains[0]?.gain.value).toBe(1);
    expect(video.volume).toBeCloseTo(0.75, 5);
  });
});
