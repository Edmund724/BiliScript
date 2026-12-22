// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState } from "../setup.js";

function setCrossOriginLocation(url: string): void {
  (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
    url
  });
}

const mocks = vi.hoisted(() => {
  const startVolumeBoost = vi.fn();
  const stopVolumeBoost = vi.fn();
  return {
    loadScriptButton: vi.fn(() => Promise.resolve({})),
    loadPlayerAi: vi.fn(async () => ({
      startPlayerAiQuickAction: vi.fn(),
      stopPlayerAiQuickAction: vi.fn()
    })),
    isPlayerAiLoaded: vi.fn(() => false),
    loadPlaybackRate: vi.fn(async () => ({
      startPlaybackRateButtons: vi.fn(),
      stopPlaybackRateButtons: vi.fn()
    })),
    isPlaybackRateLoaded: vi.fn(() => false),
    startVolumeBoost,
    stopVolumeBoost,
    loadVolumeBoost: vi.fn(async () => ({ startVolumeBoost, stopVolumeBoost })),
    enterReaderShellOnUrlNavigation: vi.fn(async () => {}),
    exitReaderShell: vi.fn(async () => {}),
    resetClipState: vi.fn(),
    collectAgentBridgeTabSnapshot: vi.fn(() => ({
      bvid: "BV1test",
      cid: "1",
      title: "t",
      currentTime: 0,
      duration: 10,
      subtitlesReady: true
    }))
  };
});

vi.mock("../../apps/extension/src/ui/lazy-script-button.js", () => ({
  loadScriptButton: mocks.loadScriptButton
}));
vi.mock("../../apps/extension/src/ai/lazy-player-ai.js", () => ({
  loadPlayerAi: mocks.loadPlayerAi,
  isPlayerAiLoaded: mocks.isPlayerAiLoaded
}));
vi.mock("../../apps/extension/src/bilibili/lazy-playback-rate.js", () => ({
  loadPlaybackRate: mocks.loadPlaybackRate,
  isPlaybackRateLoaded: mocks.isPlaybackRateLoaded
}));
vi.mock("../../apps/extension/src/bilibili/lazy-volume-boost.js", () => ({
  loadVolumeBoost: mocks.loadVolumeBoost
}));
vi.mock("../../apps/extension/src/ui/lazy-ui.js", () => ({
  ensureUiReady: vi.fn(async () => {})
}));
vi.mock("../../apps/extension/src/reader/lazy-reader-presentation.js", () => ({
  hydrateReaderStateFromSettings: vi.fn(async () => {}),
  applyPrePaintReaderTheme: vi.fn(async () => {}),
  applyReadingViewPresentation: vi.fn(async () => {}),
  announceReadingStatus: vi.fn()
}));
vi.mock("../../apps/extension/src/reader/lazy-reader.js", () => ({
  ensureReaderDomain: vi.fn(async () => ({ enterReaderMode: vi.fn(async () => {}) }))
}));
vi.mock("../../apps/extension/src/reader/lazy-shell.js", () => ({
  ensureReaderShell: vi.fn(async () => ({
    enterReaderShell: vi.fn(async () => {}),
    enterReaderShellOnUrlNavigation: mocks.enterReaderShellOnUrlNavigation,
    exitReaderShell: mocks.exitReaderShell
  }))
}));
vi.mock("../../apps/extension/src/subtitle/lazy.js", () => ({
  ensureSummarizeChain: vi.fn(async () => ({
    resetClipState: mocks.resetClipState,
    refreshClip: vi.fn(async () => {})
  }))
}));
vi.mock("../../apps/extension/src/agent-bridge/content.js", () => ({
  collectAgentBridgeTabSnapshot: mocks.collectAgentBridgeTabSnapshot
}));

const YT_WATCH_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

function stubYoutubeRuntime() {
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: {
      ...globalThis.chrome.runtime,
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      lastError: null,
      sendMessage: vi.fn((msg: { type?: string }, cb?: (resp: unknown) => void) => {
        if (msg?.type === "get-settings") {
          cb?.({
            ok: true,
            settings: {
              enablePlayerAiQuickAction: true,
              enableExtraPlaybackRates: true,
              autoOpenReader: false
            }
          });
        } else {
          cb?.({ ok: true });
        }
        return undefined;
      }),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn(() => false) }
    },
    storage: {
      sync: {
        get: vi.fn(async () => ({ enablePlayerAiQuickAction: true })),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {})
      },
      local: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {})
      },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
    }
  });
}

beforeEach(() => {
  resetModuleState();
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

afterEach(() => {
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  setCrossOriginLocation(NORMAL_PAGE_URL);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("YouTube 内容脚本启动门控与 Agent 桥接懒加载", () => {
  it("YouTube watch 页启动同步 site=youtube，加载 script-button 与 player-ai，门控跳过 playback-rate", async () => {
    setCrossOriginLocation(YT_WATCH_URL);
    stubYoutubeRuntime();

    const { state } = await import("@biliscript/reader/state/page-state");
    await import("../../apps/extension/src/entry/content.js");
    await vi.waitFor(() => {
      expect(mocks.loadScriptButton).toHaveBeenCalledTimes(1);
      expect(mocks.loadPlayerAi).toHaveBeenCalledTimes(1);
    });

    expect(state.clip.site).toBe("youtube");
    expect(state.clip.currentClipSignature).toBe("youtube|dQw4w9WgXcQ|yt");
    expect(mocks.loadPlaybackRate).not.toHaveBeenCalled();
    expect(mocks.loadVolumeBoost).not.toHaveBeenCalled();
  });

  it.each([
    ["普通视频", "https://www.bilibili.com/video/BV1test999999/"],
    ["番剧", "https://www.bilibili.com/bangumi/play/ep123456"],
    ["课程", "https://www.bilibili.com/cheese/play/ep123456"],
    ["活动", "https://www.bilibili.com/festival/test"]
  ])("B 站%s页启动音量增强懒加载", async (_label, url) => {
    setCrossOriginLocation(url);
    stubYoutubeRuntime();

    await import("../../apps/extension/src/entry/content.js");
    await vi.waitFor(() => {
      expect(mocks.loadVolumeBoost).toHaveBeenCalledTimes(1);
      expect(mocks.startVolumeBoost).toHaveBeenCalledTimes(1);
    });
  });

  it("Agent Bridge 快照在 YouTube 与 B 站下均按需懒加载返回快照", async () => {
    setCrossOriginLocation(YT_WATCH_URL);
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { dispatchContentScriptMessage } = await import("../../apps/extension/src/entry/message-handler.js");

    clipState.setSite("youtube");
    const ytResp = vi.fn();
    const ytKeepOpen = dispatchContentScriptMessage({ type: "agent-bridge-snapshot" }, ytResp);
    expect(ytKeepOpen).toBe(true);
    await vi.waitFor(() =>
      expect(ytResp).toHaveBeenCalledWith({
        ok: true,
        snapshot: expect.objectContaining({ bvid: "BV1test", cid: "1" })
      })
    );
    expect(mocks.collectAgentBridgeTabSnapshot).toHaveBeenCalledTimes(1);

    clipState.setSite("bilibili");
    const biliResp = vi.fn();
    const biliKeepOpen = dispatchContentScriptMessage({ type: "agent-bridge-snapshot" }, biliResp);
    expect(biliKeepOpen).toBe(true);
    await vi.waitFor(() =>
      expect(biliResp).toHaveBeenCalledWith({
        ok: true,
        snapshot: expect.objectContaining({ bvid: "BV1test", cid: "1" })
      })
    );
    expect(mocks.collectAgentBridgeTabSnapshot).toHaveBeenCalledTimes(2);
  });

  it("YouTube SPA 离开 watch 页至首页时关闭阅读面板并调用 resetClipState() 清理状态", async () => {
    setCrossOriginLocation(YT_WATCH_URL);
    const { clipState, transitionReaderShell } = await import("@biliscript/reader/state/page-state");
    const { bindUrlChangeHandler } = await import("../../apps/extension/src/entry/message-handler.js");

    clipState.setSite("youtube");
    clipState.setCurrentClipSignature("youtube|dQw4w9WgXcQ|yt");
    transitionReaderShell("open");
    bindUrlChangeHandler();

    setCrossOriginLocation("https://www.youtube.com/");
    document.dispatchEvent(new Event("yt-navigate-finish"));

    await vi.waitFor(() => {
      expect(mocks.exitReaderShell).toHaveBeenCalledTimes(1);
      expect(mocks.resetClipState).toHaveBeenCalledTimes(1);
    });
    expect(clipState.currentClipSignature).toBe("youtube||yt");
  });

  it("停留在 B 站番剧 ss 路由页内切集时，url-watcher 观测到分集签名变化并触发换片重置", async () => {
    setCrossOriginLocation("https://www.bilibili.com/bangumi/play/ss28281");
    document.body.innerHTML = `<div class="ep-item on"><a href="/bangumi/play/ep229832" data-cid="101">第1集</a></div>`;
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { bindUrlChangeHandler } = await import("../../apps/extension/src/entry/message-handler.js");
    clipState.setSite("bilibili");
    clipState.setContentKind("bangumi");
    clipState.setSeasonId("28281");
    clipState.setEpId("229832");
    clipState.setCid("101");
    clipState.setCurrentClipSignature("bangumi|ss|28281|229832|101");
    bindUrlChangeHandler();

    document.body.innerHTML = `<div class="ep-item on"><a href="/bangumi/play/ep229833" data-cid="102">第2集</a></div>`;
    await vi.waitFor(() => expect(mocks.resetClipState).toHaveBeenCalledTimes(1));
    expect(clipState.currentClipSignature).toBe("bangumi|ss|28281|229833|102");
  });

  it("课程列表晚挂载后切换 active 项，离开课程后列表变化不再换片", async () => {
    setCrossOriginLocation("https://www.bilibili.com/cheese/play/ss42");
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { bindUrlChangeHandler, dispatchContentScriptMessage } = await import("../../apps/extension/src/entry/message-handler.js");
    clipState.setCurrentClipSignature("cheese|ss|42|1|101");
    bindUrlChangeHandler();
    document.body.innerHTML = `<div class="ep-list-wrapper"><div data-ep-id="1" data-cid="101"></div><div class="active" data-ep-id="2" data-cid="102"></div></div>`;
    await vi.waitFor(() => expect(clipState.currentClipSignature).toBe("cheese|ss|42|2|102"));
    document.querySelector(".active")?.classList.remove("active");
    document.querySelector("[data-ep-id='1']")?.classList.add("active");
    await vi.waitFor(() => expect(clipState.currentClipSignature).toBe("cheese|ss|42|1|101"));
    setCrossOriginLocation(NORMAL_PAGE_URL);
    dispatchContentScriptMessage({ type: "host-url-changed" }, vi.fn());
    setCrossOriginLocation("https://www.bilibili.com/video/BV1test999999/");
    document.querySelector(".active")?.setAttribute("data-cid", "103");
    await Promise.resolve();
    expect(clipState.currentClipSignature).toBe("BV1test000000|1");
  });

  it("后台通知、YouTube 导航完成和浏览器前进后退只触发一次换片", async () => {
    setCrossOriginLocation(YT_WATCH_URL);
    const { bindUrlChangeHandler, dispatchContentScriptMessage } = await import("../../apps/extension/src/entry/message-handler.js");
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    const { BILISCRIPT_VERSION } = await import("@biliscript/core/settings/defaults");
    const changed = vi.fn();
    const respond = vi.fn();
    contentEventBus.on("host:url-change", changed);
    bindUrlChangeHandler();
    setCrossOriginLocation("https://www.youtube.com/shorts/abcdefghijk");
    dispatchContentScriptMessage({ type: "host-url-changed" }, respond);
    expect(respond).toHaveBeenCalledWith({ ok: true, version: BILISCRIPT_VERSION });
    expect(changed).toHaveBeenCalledWith({ url: location.href });
    document.dispatchEvent(new Event("yt-navigate-finish"));
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
