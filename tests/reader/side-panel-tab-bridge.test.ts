// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import {
  createSidePanelController,
  type SidePanelApiAdapter
} from "../../apps/extension/src/core/side-panel-controller.js";
import { SIDE_PANEL_PORT_NAME } from "../../apps/extension/src/shared/side-panel-protocol.js";

const BILI_VIDEO_A = "https://www.bilibili.com/video/BV1test000000/";
const BILI_VIDEO_B = "https://www.bilibili.com/video/BV1next000000/?p=2";

function createFakePort() {
  const messageListeners = new Set<(message: unknown, port: chrome.runtime.Port) => void>();
  const disconnectListeners = new Set<(port: chrome.runtime.Port) => void>();
  const posted: unknown[] = [];

  const port = {
    name: SIDE_PANEL_PORT_NAME,
    postMessage: vi.fn((message: unknown) => {
      posted.push(message);
    }),
    disconnect: vi.fn(() => {
      for (const listener of [...disconnectListeners]) {
        listener(port);
      }
    }),
    onMessage: {
      addListener: vi.fn((listener: (message: unknown, p: chrome.runtime.Port) => void) => {
        messageListeners.add(listener);
      }),
      removeListener: vi.fn((listener: (message: unknown, p: chrome.runtime.Port) => void) => {
        messageListeners.delete(listener);
      }),
      hasListener: vi.fn((listener: (message: unknown, p: chrome.runtime.Port) => void) =>
        messageListeners.has(listener)
      )
    },
    onDisconnect: {
      addListener: vi.fn((listener: (p: chrome.runtime.Port) => void) => {
        disconnectListeners.add(listener);
      }),
      removeListener: vi.fn((listener: (p: chrome.runtime.Port) => void) => {
        disconnectListeners.delete(listener);
      }),
      hasListener: vi.fn((listener: (p: chrome.runtime.Port) => void) =>
        disconnectListeners.has(listener)
      )
    }
  } as unknown as chrome.runtime.Port;

  return {
    port,
    posted,
    emitMessage(message: unknown) {
      for (const listener of [...messageListeners]) {
        listener(message, port);
      }
    }
  };
}

function createFakeVideo(duration = 120): HTMLVideoElement {
  const video = document.createElement("video");
  let currentTime = 0;
  let paused = true;
  let playbackRate = 1;

  Object.defineProperty(video, "duration", {
    configurable: true,
    get: () => duration
  });
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get: () => currentTime,
    set: (next: number) => {
      currentTime = next;
    }
  });
  Object.defineProperty(video, "paused", {
    configurable: true,
    get: () => paused
  });
  Object.defineProperty(video, "playbackRate", {
    configurable: true,
    get: () => playbackRate,
    set: (next: number) => {
      playbackRate = next;
    }
  });
  video.play = vi.fn(async () => {
    paused = false;
    video.dispatchEvent(new Event("play"));
  });
  video.pause = vi.fn(() => {
    paused = true;
    video.dispatchEvent(new Event("pause"));
  });

  document.body.appendChild(video);
  return video;
}

beforeEach(() => {
  resetModuleState();
  vi.useFakeTimers();
  setLocationUrl(NORMAL_PAGE_URL);
  document.body.innerHTML = "";
});

afterEach(async () => {
  const { syncSidePanelTabBridgeOpenState } = await import(
    "../../apps/extension/src/reader/side-panel-tab-bridge.js"
  );
  syncSidePanelTabBridgeOpenState(false);
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("视频页跨上下文桥接服务端（side-panel-tab-bridge）", () => {
  it("collectSidePanelTabContext 返回完整可序列化上下文与分P列表", async () => {
    const video = createFakeVideo(185);
    video.currentTime = 42.5;
    video.playbackRate = 1.25;

    const { clipState } = await import("../../packages/reader/src/core/state.js");
    clipState.setSite("bilibili");
    clipState.setBvid("BV1test000000");
    clipState.setAid("123456");
    clipState.setCid("654321");
    clipState.setTitle("测试视频标题");
    clipState.setAuthor("测试UP主");
    clipState.setPageIndex(1);
    clipState.setPageCount(2);

    (window as unknown as Record<string, unknown>).__INITIAL_STATE__ = {
      videoData: {
        pages: [
          { page: 1, cid: 654321, part: "第一P", duration: 185 },
          { page: 2, cid: 654322, part: "第二P", duration: 210 }
        ]
      }
    };

    const { collectSidePanelTabContext } = await import(
      "../../apps/extension/src/reader/side-panel-tab-bridge.js"
    );
    const context = collectSidePanelTabContext();

    expect(context.site).toBe("bilibili");
    expect(context.bvid).toBe("BV1test000000");
    expect(context.aid).toBe("123456");
    expect(context.cid).toBe("654321");
    expect(context.title).toBe("测试视频标题");
    expect(context.author).toBe("测试UP主");
    expect(context.totalPages).toBe(2);
    expect(context.pages).toHaveLength(2);
    expect(context.playback).toEqual({
      currentTime: 42.5,
      duration: 185,
      paused: true,
      playbackRate: 1.25,
      loopRange: null
    });

    delete (window as unknown as Record<string, unknown>).__INITIAL_STATE__;
  });

  it("播放器控制支持 seek、setPlaybackRate、togglePlay 与单句循环低延迟回跳", async () => {
    const video = createFakeVideo(120);
    const { handleSidePanelBridgePlayerCommand } = await import(
      "../../apps/extension/src/reader/side-panel-tab-bridge.js"
    );

    const seekResp = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "seek", time: 30, autoPlay: true }
    });
    expect(seekResp.ok).toBe(true);
    expect(video.currentTime).toBe(30);
    expect(video.paused).toBe(false);

    const rateResp = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "setPlaybackRate", rate: 1.5 }
    });
    expect(rateResp.ok).toBe(true);
    expect(video.playbackRate).toBe(1.5);

    const loopResp = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "setLoopRange", range: { start: 10, end: 15 } }
    });
    expect(loopResp.ok).toBe(true);
    if (loopResp.ok) {
      expect(loopResp.playback.loopRange).toEqual({ start: 10, end: 15 });
    }

    video.currentTime = 14.98;
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.currentTime).toBe(10);

    const clearResp = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "setLoopRange", range: null }
    });
    expect(clearResp.ok).toBe(true);

    video.currentTime = 16;
    video.dispatchEvent(new Event("timeupdate"));
    expect(video.currentTime).toBe(16);
  });

  it("同步播放器字幕轨会更新 clipState 并通知播放器增强字幕监听方", async () => {
    const { state } = await import("../../packages/reader/src/core/state.js");
    const { subscribeReaderPresenter } = await import(
      "../../apps/extension/src/reader/reader-bus.js"
    );
    const { handleSidePanelBridgeSyncPlayerSubtitles } = await import(
      "../../apps/extension/src/reader/side-panel-tab-bridge.js"
    );

    const events: string[] = [];
    const unsubscribe = subscribeReaderPresenter((event) => {
      events.push(event.kind);
    });

    const resp = handleSidePanelBridgeSyncPlayerSubtitles({
      type: "side-panel-bridge-sync-player-subtitles",
      primary: {
        id: "zh-CN",
        url: "https://example.com/sub.json",
        lang: "zh-CN",
        body: [{ from: 1, to: 3, content: "你好世界" }]
      },
      secondary: {
        id: "en",
        url: "translate://en",
        body: [{ from: 1, to: 3, content: "Hello world" }]
      }
    });

    expect(resp).toEqual({ ok: true });
    expect(state.clip.subtitleBody).toHaveLength(1);
    expect(state.clip.secondarySubtitle.body).toHaveLength(1);
    expect(events).toEqual(["subtitle-ready", "secondary-subtitle-ready"]);
    unsubscribe();
  });

  it("侧栏开启时推送节流播放进度与 SPA 换片事件，关闭后立即卸载监听与单句循环", async () => {
    const video = createFakeVideo(100);
    const { syncSidePanelModePreference, setSidePanelOpenForTab } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    const {
      syncSidePanelTabBridgeOpenState,
      handleSidePanelBridgePlayerCommand
    } = await import("../../apps/extension/src/reader/side-panel-tab-bridge.js");

    syncSidePanelModePreference(true);
    setSidePanelOpenForTab(true);

    const sendSpy = vi.mocked(chrome.runtime.sendMessage);
    sendSpy.mockClear();

    syncSidePanelTabBridgeOpenState(true);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "side-panel-tab-event",
        event: expect.objectContaining({ kind: "playback-update" })
      }),
      expect.any(Function)
    );

    sendSpy.mockClear();
    video.currentTime = 12;
    video.dispatchEvent(new Event("timeupdate"));
    video.currentTime = 12.1;
    video.dispatchEvent(new Event("timeupdate"));
    expect(sendSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(220);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "side-panel-tab-event",
        event: expect.objectContaining({
          kind: "playback-update",
          playback: expect.objectContaining({ currentTime: 12.1 })
        })
      }),
      expect.any(Function)
    );

    await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "setLoopRange", range: { start: 5, end: 8 } }
    });

    sendSpy.mockClear();
    setLocationUrl(BILI_VIDEO_B);
    contentEventBus.emit("clip:switch-start", {
      url: BILI_VIDEO_B,
      signature: "BV1next000000|2",
      runId: 2
    });
    expect(sendSpy).toHaveBeenCalledWith(
      {
        type: "side-panel-tab-event",
        event: {
          kind: "clip-changed",
          url: BILI_VIDEO_B,
          clipKey: "BV1next000000|2"
        }
      },
      expect.any(Function)
    );

    sendSpy.mockClear();
    setSidePanelOpenForTab(false);
    syncSidePanelTabBridgeOpenState(false);

    video.currentTime = 7.98;
    video.dispatchEvent(new Event("timeupdate"));
    await vi.advanceTimersByTimeAsync(300);

    expect(video.currentTime).toBe(7.98);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("后台 handleTabEvent 与 handleToggleRequest 严格按 tabId 隔离转发，绝不跨标签页串台", async () => {
    const api: SidePanelApiAdapter = {
      setOptions: vi.fn(async () => {}),
      setPanelBehavior: vi.fn(async () => {}),
      open: vi.fn(async () => {})
    };
    const controller = createSidePanelController({
      getSidePanel: () => api,
      readSettings: async () => ({ readerSplitLayout: true }),
      queryAllTabs: async () => [
        { id: 101, url: BILI_VIDEO_A },
        { id: 202, url: BILI_VIDEO_B }
      ],
      notifyTabStateChanged: vi.fn(async () => {})
    });
    await controller.initialize();

    const port101 = createFakePort();
    const port202 = createFakePort();
    controller.attachPort(port101.port);
    controller.attachPort(port202.port);
    port101.emitMessage({ type: "side-panel-hello", tabId: 101 });
    port202.emitMessage({ type: "side-panel-hello", tabId: 202 });

    const reply101 = vi.fn();
    controller.handleTabEvent(
      {
        type: "side-panel-tab-event",
        event: {
          kind: "playback-update",
          playback: {
            currentTime: 25,
            duration: 120,
            paused: false,
            playbackRate: 1,
            loopRange: null
          }
        }
      },
      { tab: { id: 101, url: BILI_VIDEO_A } },
      reply101
    );

    expect(reply101).toHaveBeenCalledWith({ ok: true, delivered: true });
    expect(port101.posted).toContainEqual({
      type: "side-panel-tab-event",
      tabId: 101,
      event: {
        kind: "playback-update",
        playback: {
          currentTime: 25,
          duration: 120,
          paused: false,
          playbackRate: 1,
          loopRange: null
        }
      }
    });
    expect(port202.posted).toHaveLength(0);

    const toggleReply = vi.fn();
    expect(
      controller.handleToggleRequest(
        { type: "side-panel-toggle-request" },
        { tab: { id: 101, url: BILI_VIDEO_A } },
        toggleReply
      )
    ).toBe("answered");
    expect(toggleReply).toHaveBeenCalledWith({ ok: true, open: false });
    expect(port101.posted).toContainEqual({ type: "side-panel-close", reason: "toggle" });
    expect(port202.posted).toHaveLength(0);
  });

  it("播放器命令桥接支持 B 站与 YouTube 切集探测与触发（不依赖 video 元素），无下一集按钮返回结构化原因", async () => {
    const { clipState } = await import("../../packages/reader/src/core/state.js");
    const { handleSidePanelBridgePlayerCommand } = await import(
      "../../apps/extension/src/reader/side-panel-tab-bridge.js"
    );

    clipState.setSite("bilibili");
    document.body.innerHTML = `
      <div class="bpx-player-container">
        <button type="button" class="bpx-player-ctrl-next" aria-label="下一个"></button>
      </div>
    `;
    const biliNext = document.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next")!;
    const biliClick = vi.fn();
    biliNext.addEventListener("click", biliClick);

    const canBili = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "canAdvanceToNextVideo" }
    });
    expect(canBili).toMatchObject({ ok: true, canAdvance: true });

    const advBili = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "advanceToNextVideo" }
    });
    expect(advBili).toMatchObject({ ok: true, advanceResult: { triggered: true } });
    expect(biliClick).toHaveBeenCalledTimes(1);

    clipState.setSite("youtube");
    document.body.innerHTML = `
      <div id="movie_player">
        <a class="ytp-next-button" href="/watch?v=nextYt12345"></a>
      </div>
    `;
    const ytNext = document.querySelector<HTMLAnchorElement>(".ytp-next-button")!;
    const ytClick = vi.fn((event: Event) => event.preventDefault());
    ytNext.addEventListener("click", ytClick);

    const canYt = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "canAdvanceToNextVideo" }
    });
    expect(canYt).toMatchObject({ ok: true, canAdvance: true });

    const advYt = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "advanceToNextVideo" }
    });
    expect(advYt).toMatchObject({ ok: true, advanceResult: { triggered: true } });
    expect(ytClick).toHaveBeenCalledTimes(1);

    ytNext.setAttribute("href", "");
    const noNextYt = await handleSidePanelBridgePlayerCommand({
      type: "side-panel-bridge-player-command",
      payload: { command: "advanceToNextVideo" }
    });
    expect(noNextYt).toMatchObject({
      ok: true,
      advanceResult: { triggered: false, reason: "no-next-button" }
    });
  });

  it("自动 ASR 抑制状态同步支持开启与关闭，侧栏关闭状态变更自动兜底复位防止锁死页面自动转写", async () => {
    const { isAutoAsrOnOpenSuppressed } = await import(
      "../../apps/extension/src/reader/reader-bus.js"
    );
    const {
      handleSidePanelBridgeSetAutoAsrSuppressed,
      syncSidePanelTabBridgeOpenState
    } = await import("../../apps/extension/src/reader/side-panel-tab-bridge.js");
    const { dispatchContentScriptMessage } = await import(
      "../../apps/extension/src/entry/message-handler.js"
    );

    expect(isAutoAsrOnOpenSuppressed()).toBe(false);
    expect(
      handleSidePanelBridgeSetAutoAsrSuppressed({
        type: "side-panel-bridge-set-auto-asr-suppressed",
        suppressed: true
      })
    ).toEqual({ ok: true, suppressed: true });
    expect(isAutoAsrOnOpenSuppressed()).toBe(true);

    syncSidePanelTabBridgeOpenState(false);
    expect(isAutoAsrOnOpenSuppressed()).toBe(false);

    handleSidePanelBridgeSetAutoAsrSuppressed({
      type: "side-panel-bridge-set-auto-asr-suppressed",
      suppressed: true
    });
    expect(isAutoAsrOnOpenSuppressed()).toBe(true);

    const reply = vi.fn();
    dispatchContentScriptMessage({ type: "side-panel-state-changed", open: false }, reply);
    expect(reply).toHaveBeenCalledWith({ ok: true });
    expect(isAutoAsrOnOpenSuppressed()).toBe(false);
  });

  it("handleSidePanelBridgeFetchSubtitles 收到 onDemandAsr 时调用 runOnDemandAsr 且不强制 manualAsr 重跑 refreshClip", async () => {
    createFakeVideo(120);
    const { clipState } = await import("../../packages/reader/src/core/state.js");
    const fetcher = await import("../../apps/extension/src/subtitle/fetcher.js");
    const asrTrigger = await import("../../apps/extension/src/asr/asr-trigger.js");
    const { handleSidePanelBridgeFetchSubtitles } = await import(
      "../../apps/extension/src/reader/side-panel-tab-bridge.js"
    );

    clipState.setSite("youtube");
    clipState.setBvid("yt_dQw4w9WgXcQ");
    clipState.setCid("yt");
    clipState.setSubtitleFetchState("empty");
    clipState.setSubtitleBody([]);

    const refreshSpy = vi.spyOn(fetcher, "refreshClip").mockResolvedValue(undefined);
    const onDemandSpy = vi.spyOn(asrTrigger, "runOnDemandAsr").mockImplementation(async () => {
      clipState.setSubtitleFetchState("ready");
      clipState.setSubtitleBody([{ from: 0, to: 4, content: "按需转写字幕" }]);
      return "done";
    });

    const response = await handleSidePanelBridgeFetchSubtitles({
      type: "side-panel-bridge-fetch-subtitles",
      onDemandAsr: true
    });

    expect(refreshSpy).not.toHaveBeenCalled();
    expect(onDemandSpy).toHaveBeenCalledTimes(1);
    expect(response.result.subtitleBody).toEqual([{ from: 0, to: 4, content: "按需转写字幕" }]);
  });
});
