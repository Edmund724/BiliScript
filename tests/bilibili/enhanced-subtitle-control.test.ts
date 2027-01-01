// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { createAsrPseudoTrack } from "@biliscript/core/subtitle/selection";

function createBiliControlBarDom(options: { withNativeSubtitle?: boolean; nativeHidden?: boolean } = {}) {
  const container = document.createElement("div");
  container.className = "bpx-player-container";
  const videoWrap = document.createElement("div");
  videoWrap.className = "bpx-player-video-wrap";
  const video = document.createElement("video");
  videoWrap.appendChild(video);

  const controlWrap = document.createElement("div");
  controlWrap.className = "bpx-player-control-wrap";
  const rightBar = document.createElement("div");
  rightBar.className = "bpx-player-control-bottom-right";

  const rate = document.createElement("div");
  rate.className = "bpx-player-ctrl-btn bpx-player-ctrl-playbackrate";
  rate.textContent = "倍速";
  rightBar.appendChild(rate);

  let nativeSubtitle: HTMLDivElement | null = null;
  if (options.withNativeSubtitle !== false) {
    nativeSubtitle = document.createElement("div");
    nativeSubtitle.className = "bpx-player-ctrl-btn bpx-player-ctrl-subtitle";
    if (options.nativeHidden) {
      nativeSubtitle.style.display = "none";
    }
    const result = document.createElement("div");
    result.className = "bpx-player-ctrl-subtitle-result";
    result.textContent = "字幕";
    const nativeMenu = document.createElement("div");
    nativeMenu.className = "bpx-player-ctrl-subtitle-menu";
    nativeSubtitle.append(result, nativeMenu);
    rightBar.appendChild(nativeSubtitle);
  }

  const volume = document.createElement("div");
  volume.className = "bpx-player-ctrl-btn bpx-player-ctrl-volume";
  rightBar.appendChild(volume);

  controlWrap.appendChild(rightBar);
  container.append(videoWrap, controlWrap);
  document.body.appendChild(container);
  return { container, rightBar, rate, nativeSubtitle, volume, video };
}

describe("bilibili/enhanced-subtitle-control: 接管原生字幕按钮、无 CC 补位与还原", () => {
  beforeEach(() => {
    resetModuleState();
    vi.useFakeTimers();
    document.body.innerHTML = "";
  });

  afterEach(async () => {
    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    mod.disposeEnhancedSubtitleControl();
    const interpret = await import("../../apps/extension/src/live/player-interpret.js");
    interpret.disposePlayerInterpret();
    vi.useRealTimers();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("存在原生字幕按钮时原地接管，悬停展开与延时关闭，关闭开关后完整还原", async () => {
    vi.useRealTimers();
    const { state, clipState } = await import("@biliscript/reader/state/page-state");
    state.setSettings({ ...DEFAULT_SETTINGS, enableEnhancedPlayerSubtitles: true });
    clipState.setBvid("BV1enhancedSub");
    clipState.setCid("2001");
    clipState.setSubtitles([
      {
        id: "cc-zh",
        lan: "zh-CN",
        lanDoc: "中文（简体）",
        subtitleUrl: "https://sub.test/zh.json",
        source: "player"
      }
    ] as never);
    clipState.setSelectedSubtitleId("cc-zh");
    clipState.setSelectedSubtitleUrl("https://sub.test/zh.json");
    clipState.setSubtitleBody([{ from: 0, to: 4, content: "原生字幕" }]);
    clipState.setSubtitleFetchState("ready");

    const { nativeSubtitle, rightBar } = createBiliControlBarDom({ withNativeSubtitle: true });
    const nativeClickSpy = vi.fn();
    nativeSubtitle!.addEventListener("click", nativeClickSpy);

    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    mod.startEnhancedSubtitleControl();

    expect(nativeSubtitle!.getAttribute("data-biliscript-subtitle-enhanced")).toBe("true");
    expect(nativeSubtitle!.getAttribute("role")).toBe("button");
    expect(nativeSubtitle!.tabIndex).toBe(0);
    expect(rightBar.querySelector('[data-biliscript-extension-node="enhanced-subtitle-host"]')).toBeNull();

    nativeSubtitle!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    await vi.dynamicImportSettled();
    await vi.waitFor(() => {
      const menu = document.getElementById("biliscript-interpret-menu");
      expect(menu).not.toBeNull();
      expect(nativeSubtitle!.contains(menu)).toBe(true);
      expect(menu?.querySelector('[data-native-track-id="cc-zh"]')?.textContent).toBe("中文（简体）");
    });

    vi.useFakeTimers();
    nativeSubtitle!.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
    await vi.advanceTimersByTimeAsync(200);
    expect(document.getElementById("biliscript-interpret-menu")).toBeNull();

    nativeSubtitle!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(20);
    expect(nativeClickSpy).not.toHaveBeenCalled();

    mod.stopEnhancedSubtitleControl();
    await vi.advanceTimersByTimeAsync(20);
    expect(nativeSubtitle!.hasAttribute("data-biliscript-subtitle-enhanced")).toBe(false);
    expect(nativeSubtitle!.hasAttribute("role")).toBe(false);
    expect(nativeSubtitle!.hasAttribute("tabindex")).toBe(false);
    expect(nativeSubtitle!.querySelector(".bpx-player-ctrl-subtitle-result")?.textContent).toBe("字幕");
  });

  it("无原生字幕按钮（或被隐藏）时在倍速后补渲染字幕按钮，原生出现后自动去重切换", async () => {
    const { rate, rightBar } = createBiliControlBarDom({ withNativeSubtitle: false });
    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    mod.startEnhancedSubtitleControl();

    const fallback = rightBar.querySelector<HTMLElement>(
      '[data-biliscript-extension-node="enhanced-subtitle-host"]'
    );
    expect(fallback).not.toBeNull();
    expect(rate.nextElementSibling).toBe(fallback);
    expect(fallback?.textContent).toBe("字幕");

    const lateNative = document.createElement("div");
    lateNative.className = "bpx-player-ctrl-btn bpx-player-ctrl-subtitle";
    const result = document.createElement("div");
    result.className = "bpx-player-ctrl-subtitle-result";
    result.textContent = "字幕";
    lateNative.appendChild(result);
    rightBar.appendChild(lateNative);

    await vi.advanceTimersByTimeAsync(32);
    expect(
      rightBar.querySelector('[data-biliscript-extension-node="enhanced-subtitle-host"]')
    ).toBeNull();
    expect(lateNative.getAttribute("data-biliscript-subtitle-enhanced")).toBe("true");
  });

  it("底栏重开同语种字幕时，后台尚未响应也能显示当前播放位置的转写原稿", async () => {
    vi.useRealTimers();
    const { state, clipState } = await import("@biliscript/reader/state/page-state");
    const { video, rightBar, container } = createBiliControlBarDom({ withNativeSubtitle: false });
    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    state.setSettings({ ...DEFAULT_SETTINGS, enableEnhancedPlayerSubtitles: true });
    clipState.setBvid("BV1xx411c7mD");
    clipState.setCid("2004");
    clipState.setSubtitles([createAsrPseudoTrack("语音转写", "asr-zh")]);
    clipState.setSelectedSubtitleId("asr");
    clipState.setSubtitleBody([
      { from: 0, to: 4, content: "开场白。" },
      { from: 20, to: 24, content: "当前这句已经转写完成。" }
    ]);
    clipState.setSubtitleFetchState("ready");
    mod.startEnhancedSubtitleControl();
    const button = rightBar.querySelector<HTMLElement>('[data-biliscript-extension-node="enhanced-subtitle-host"]');
    const { applyInterpretMenuChoice } = await import("../../apps/extension/src/live/player-interpret.js");
    const messages = vi.spyOn(chrome.runtime, "sendMessage").mockImplementation((_message, respond) => {
      respond?.({ ok: true, provider: { id: "test" } });
    });
    await applyInterpretMenuChoice({ kind: "translation", targetLang: "zh" });
    expect(container.textContent).toContain("开场白。");
    await applyInterpretMenuChoice({ kind: "off" });
    expect(container.textContent).not.toContain("开场白。");

    video.currentTime = 22;
    messages.mockImplementation(() => undefined);
    button!.click();
    await vi.dynamicImportSettled();
    const line = container.querySelector<HTMLElement>(".biliscript-interpret-subtitle-original");
    expect(line?.textContent).toBe("当前这句已经转写完成。");
    expect(line?.closest("[hidden]")).toBeNull();
  });

  it("无原生字幕时，BewlyCat 和 Bilibili Evolved 的字幕快捷键能开关已生成的 ASR 原稿", async () => {
    vi.useRealTimers();
    const { state, clipState } = await import("@biliscript/reader/state/page-state");
    const { container } = createBiliControlBarDom({ withNativeSubtitle: true, nativeHidden: true });
    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    state.setSettings({ ...DEFAULT_SETTINGS, enableEnhancedPlayerSubtitles: true });
    clipState.setBvid("BV1xx411c7mD");
    clipState.setCid("2003");
    clipState.setSubtitles([createAsrPseudoTrack("语音转写", "asr-en")]);
    clipState.setSelectedSubtitleId("asr");
    clipState.setSubtitleBody([{ from: 0, to: 4, content: "Ready" }]);
    clipState.setSubtitleFetchState("ready");
    mod.startEnhancedSubtitleControl();

    const close = document.querySelector<HTMLElement>(".bpx-player-ctrl-subtitle-close-switch");
    const language = document.querySelector<HTMLElement>(".bpx-player-ctrl-subtitle-language-item");
    expect(close?.classList.contains("bpx-state-active")).toBe(true);
    expect(document.querySelector(".bpx-player-ctrl-subtitle-major .bpx-player-ctrl-subtitle-language-item")).toBe(language);
    language!.click();
    await vi.waitFor(() => expect(container.textContent).toContain("Ready"));
    expect(close?.classList.contains("bpx-state-active")).toBe(false);
    close!.click();
    await vi.waitFor(() => expect(container.textContent).not.toContain("Ready"));
    expect(close?.classList.contains("bpx-state-active")).toBe(true);
    mod.stopEnhancedSubtitleControl();
    expect(close?.isConnected).toBe(false);
  });

  it("播放器控制栏处于加载期空骨架或仅含扩展节点/隐藏原生按钮时，不提前插入补位字幕按钮，待原生按钮就绪后再补位", async () => {
    const container = document.createElement("div");
    container.className = "bpx-player-container";
    const controlWrap = document.createElement("div");
    controlWrap.className = "bpx-player-control-wrap";
    const rightBar = document.createElement("div");
    rightBar.className = "bpx-player-control-bottom-right";

    const extWrap = document.createElement("div");
    extWrap.className = "bpx-player-ctrl-btn biliscript-player-live-quick-action-wrap";
    extWrap.setAttribute("data-biliscript-extension-node", "live-quick-action");
    rightBar.appendChild(extWrap);

    const hiddenRate = document.createElement("div");
    hiddenRate.className = "bpx-player-ctrl-btn bpx-player-ctrl-playbackrate";
    hiddenRate.style.display = "none";
    rightBar.appendChild(hiddenRate);

    controlWrap.appendChild(rightBar);
    container.appendChild(controlWrap);
    document.body.appendChild(container);

    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    mod.startEnhancedSubtitleControl();

    expect(
      rightBar.querySelector('[data-biliscript-extension-node="enhanced-subtitle-host"]')
    ).toBeNull();

    hiddenRate.style.display = "";
    await vi.advanceTimersByTimeAsync(32);

    const fallback = rightBar.querySelector<HTMLElement>(
      '[data-biliscript-extension-node="enhanced-subtitle-host"]'
    );
    expect(fallback).not.toBeNull();
    expect(hiddenRate.nextElementSibling).toBe(fallback);

    hiddenRate.remove();
    await vi.advanceTimersByTimeAsync(32);
    expect(
      rightBar.querySelector('[data-biliscript-extension-node="enhanced-subtitle-host"]')
    ).toBeNull();
  });

  it("原生字幕按钮被窄宽控制栏折叠时保留原生状态，不插入补位字幕，展开后重新接管", async () => {
    const { nativeSubtitle, rightBar } = createBiliControlBarDom({ withNativeSubtitle: true });
    nativeSubtitle!.setAttribute("data-control-collapsed", "true");
    nativeSubtitle!.style.display = "none";
    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    mod.startEnhancedSubtitleControl();

    expect(
      rightBar.querySelector('[data-biliscript-extension-node="enhanced-subtitle-host"]')
    ).toBeNull();
    expect(nativeSubtitle!.hasAttribute("data-biliscript-subtitle-enhanced")).toBe(false);

    nativeSubtitle!.removeAttribute("data-control-collapsed");
    nativeSubtitle!.style.display = "";
    await vi.advanceTimersByTimeAsync(32);
    expect(nativeSubtitle!.getAttribute("data-biliscript-subtitle-enhanced")).toBe("true");
    expect(
      rightBar.querySelector('[data-biliscript-extension-node="enhanced-subtitle-host"]')
    ).toBeNull();

    nativeSubtitle!.setAttribute("data-control-collapsed", "true");
    nativeSubtitle!.style.display = "none";
    await vi.advanceTimersByTimeAsync(32);
    expect(nativeSubtitle!.hasAttribute("data-biliscript-subtitle-enhanced")).toBe(false);
    expect(
      rightBar.querySelector('[data-biliscript-extension-node="enhanced-subtitle-host"]')
    ).toBeNull();
  });

  it("异步读取存储期间调用 stop/dispose 不会在旧回调落地后误启动，且彻底释放容器观察器", async () => {
    const pending: { resolve?: (value: Record<string, unknown>) => void } = {};
    vi.spyOn(chrome.storage.sync, "get").mockImplementationOnce(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          pending.resolve = resolve;
        })
    );

    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    const { biliHostAdapter } = await import("../../apps/extension/src/bilibili/host-adapter.js");

    mod.initEnhancedSubtitleControl();
    mod.disposeEnhancedSubtitleControl();

    pending.resolve?.({ enableEnhancedPlayerSubtitles: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(biliHostAdapter.getActiveObserverCount()).toBe(0);
    expect(biliHostAdapter.getSubscriberCount()).toBe(0);

    createBiliControlBarDom({ withNativeSubtitle: true });
    mod.initEnhancedSubtitleControl();
    await vi.advanceTimersByTimeAsync(0);
    expect(biliHostAdapter.getActiveObserverCount()).toBe(2);

    mod.disposeEnhancedSubtitleControl();
    expect(biliHostAdapter.getActiveObserverCount()).toBe(0);
    expect(biliHostAdapter.getSubscriberCount()).toBe(0);
  });

  it("关闭 enableEnhancedPlayerSubtitles 后停止播放器画面字幕叠层，不影响侧边栏双语字幕状态", async () => {
    vi.useRealTimers();
    const { state, clipState } = await import("@biliscript/reader/state/page-state");
    state.setSettings({
      ...DEFAULT_SETTINGS,
      enableEnhancedPlayerSubtitles: true,
      bilingualSubtitles: true,
      secondarySubtitleLang: "en"
    });
    clipState.setBvid("BV1enhancedStop");
    clipState.setCid("2002");
    clipState.setSubtitles([
      {
        id: "cc-zh",
        lan: "zh-CN",
        lanDoc: "中文（简体）",
        subtitleUrl: "https://sub.test/zh.json",
        source: "player"
      }
    ] as never);
    clipState.setSubtitleFetchState("ready");

    const { nativeSubtitle } = createBiliControlBarDom({ withNativeSubtitle: true });
    const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
    const interpret = await import("../../apps/extension/src/live/player-interpret.js");
    const stopSpy = vi.spyOn(interpret, "stopPlayerInterpretSession");

    mod.startEnhancedSubtitleControl();
    nativeSubtitle!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    await vi.waitFor(() => {
      expect(document.getElementById("biliscript-interpret-menu")).not.toBeNull();
    });

    state.patchSettings({ enableEnhancedPlayerSubtitles: false });
    mod.stopEnhancedSubtitleControl();
    await vi.waitFor(() => {
      expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    expect(nativeSubtitle!.hasAttribute("data-biliscript-subtitle-enhanced")).toBe(false);
    expect(document.getElementById("biliscript-interpret-menu")).toBeNull();
    expect(state.settings.bilingualSubtitles).toBe(true);
    expect(state.settings.secondarySubtitleLang).toBe("en");
  });

  it("触控/粗指针下忽略 mouseenter 开菜单，改为点击切换字幕菜单开闭", async () => {
    vi.useRealTimers();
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
      const { state, clipState } = await import("@biliscript/reader/state/page-state");
      state.setSettings({ ...DEFAULT_SETTINGS, enableEnhancedPlayerSubtitles: true });
      clipState.setBvid("BV1touchSub");
      clipState.setCid("2009");
      clipState.setSubtitles([
        {
          id: "cc-zh",
          lan: "zh-CN",
          lanDoc: "中文（简体）",
          subtitleUrl: "https://sub.test/zh.json",
          source: "player"
        }
      ] as never);
      clipState.setSubtitleFetchState("ready");

      const { nativeSubtitle } = createBiliControlBarDom({ withNativeSubtitle: true });
      const mod = await import("../../apps/extension/src/bilibili/enhanced-subtitle-control.js");
      mod.startEnhancedSubtitleControl();

      nativeSubtitle!.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
      await vi.dynamicImportSettled();
      await Promise.resolve();
      expect(document.getElementById("biliscript-interpret-menu")).toBeNull();

      nativeSubtitle!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await vi.waitFor(() => {
        expect(document.getElementById("biliscript-interpret-menu")).not.toBeNull();
      });

      nativeSubtitle!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await vi.waitFor(() => {
        expect(document.getElementById("biliscript-interpret-menu")).toBeNull();
      });

      nativeSubtitle!.dispatchEvent(Object.assign(new Event("pointerenter"), { pointerType: "mouse" }));
      nativeSubtitle!.dispatchEvent(new MouseEvent("mouseenter"));
      await vi.waitFor(() => {
        expect(document.getElementById("biliscript-interpret-menu")).not.toBeNull();
      });
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});
