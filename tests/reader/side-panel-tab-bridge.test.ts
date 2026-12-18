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
    "../../apps/extension/src/reader/window/side-panel-tab-bridge.js"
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

    const { clipState } = await import("@biliscript/reader/state/page-state");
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
      "../../apps/extension/src/reader/window/side-panel-tab-bridge.js"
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
      "../../apps/extension/src/reader/window/side-panel-tab-bridge.js"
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
    const { state } = await import("@biliscript/reader/state/page-state");
    const { subscribeReaderPresenter } = await import(
      "../../apps/extension/src/reader/event-bus.js"
    );
    const { handleSidePanelBridgeSyncPlayerSubtitles } = await import(
      "../../apps/extension/src/reader/window/side-panel-tab-bridge.js"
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
    } = await import("../../apps/extension/src/reader/window/side-panel-tab-bridge.js");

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
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { handleSidePanelBridgePlayerCommand } = await import(
      "../../apps/extension/src/reader/window/side-panel-tab-bridge.js"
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
      "../../apps/extension/src/reader/event-bus.js"
    );
    const {
      handleSidePanelBridgeSetAutoAsrSuppressed,
      syncSidePanelTabBridgeOpenState
    } = await import("../../apps/extension/src/reader/window/side-panel-tab-bridge.js");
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

  it("侧栏过期补片请求保留当前稿，视频页不向侧栏传输分片数据", async () => {
    createFakeVideo(120);
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const { handleSidePanelBridgeFetchSubtitles } = await import(
      "../../apps/extension/src/reader/window/side-panel-tab-bridge.js"
    );
    clipState.setSite("bilibili");
    clipState.setBvid("BV1xx411c7mD");
    clipState.setCid("123");
    clipState.setSubtitleFetchState("ready");
    clipState.setSelectedSubtitleId("asr");
    clipState.setSubtitleBody([{ from: 0, to: 5, content: "保留原稿" }]);
    const notice = { message: "转写不完整", failedChunks: 1, retryId: "current" };
    clipState.setAsrPartial({
      ...notice, local: { cacheKey: "key", records: [], chunks: [{ index: 1, startSec: 60, durationSec: 60 }] }
    });
    const response = await handleSidePanelBridgeFetchSubtitles({
      type: "side-panel-bridge-fetch-subtitles", retryAsrId: "expired"
    });
    expect(response.result.retryAsrError).toContain("已过期");
    expect(response.result.asrPartial).toEqual(notice);
    expect(response.result.subtitleBody).toEqual([{ from: 0, to: 5, content: "保留原稿" }]);
  });

  it("handleSidePanelBridgeFetchSubtitles 收到 onDemandAsr 时调用 runOnDemandAsr 且不强制 manualAsr 重跑 refreshClip", async () => {
    createFakeVideo(120);
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const fetcher = await import("../../apps/extension/src/subtitle/fetcher.js");
    const asrTrigger = await import("../../apps/extension/src/asr/asr-trigger.js");
    const { handleSidePanelBridgeFetchSubtitles } = await import(
      "../../apps/extension/src/reader/window/side-panel-tab-bridge.js"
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

  it("远端桥接收到按 requestId 的取消消息后立即中止在途 ASR 信号、拦截早到取消且不误杀后续新发起的转写", async () => {
    vi.useRealTimers();
    createFakeVideo(120);
    const { clipState } = await import("@biliscript/reader/state/page-state");
    const asrTrigger = await import("../../apps/extension/src/asr/asr-trigger.js");
    const { ensureSummarizeChain } = await import("../../apps/extension/src/subtitle/lazy.js");
    const { dispatchContentScriptMessage } = await import(
      "../../apps/extension/src/entry/message-handler.js"
    );

    clipState.setSite("youtube");
    clipState.setBvid("yt_remoteCancel1");
    clipState.setCid("yt");
    clipState.setSubtitleFetchState("empty");
    clipState.setSubtitleBody([]);

    const receivedSignals: AbortSignal[] = [];
    const resolvers: Array<() => void> = [];
    const onDemandSpy = vi.spyOn(asrTrigger, "runOnDemandAsr").mockImplementation(async (opts) => {
      const sig = opts?.signal;
      if (sig) {
        receivedSignals.push(sig);
      }
      return await new Promise<"done" | "skip">((resolve) => {
        if (sig?.aborted) {
          resolve("skip");
          return;
        }
        const onAbort = () => resolve("skip");
        sig?.addEventListener("abort", onAbort, { once: true });
        resolvers.push(() => {
          sig?.removeEventListener("abort", onAbort);
          clipState.setSubtitleFetchState("ready");
          clipState.setSubtitleBody([{ from: 0, to: 5, content: "第二次转写成功" }]);
          resolve("done");
        });
      });
    });

    const sendToContent = (msg: unknown) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const keptOpen = dispatchContentScriptMessage(msg, (resp) => resolve(resp as Record<string, unknown>));
        if (!keptOpen) {
          resolve({ ok: false, error: "unhandled" });
        }
      });

    const firstRespPromise = sendToContent({
      type: "side-panel-bridge-fetch-subtitles",
      onDemandAsr: true,
      requestId: "sp-asr-req-1"
    });

    await vi.waitFor(() => expect(receivedSignals).toHaveLength(1));
    expect(receivedSignals[0]?.aborted).toBe(false);

    const mismatchCancel = await sendToContent({
      type: "side-panel-bridge-cancel-asr",
      requestId: "sp-asr-other"
    });
    expect(mismatchCancel).toEqual({ ok: true, cancelled: false });
    expect(receivedSignals[0]?.aborted).toBe(false);

    const matchedCancel = await sendToContent({
      type: "side-panel-bridge-cancel-asr",
      requestId: "sp-asr-req-1"
    });
    expect(matchedCancel).toEqual({ ok: true, cancelled: true });
    expect(receivedSignals[0]?.aborted).toBe(true);
    await firstRespPromise;

    const secondRespPromise = sendToContent({
      type: "side-panel-bridge-fetch-subtitles",
      onDemandAsr: true,
      requestId: "sp-asr-req-2"
    });
    await vi.waitFor(() => expect(receivedSignals).toHaveLength(2));
    expect(receivedSignals[1]?.aborted).toBe(false);

    const lateFirstCancel = await sendToContent({
      type: "side-panel-bridge-cancel-asr",
      requestId: "sp-asr-req-1"
    });
    expect(lateFirstCancel).toEqual({ ok: true, cancelled: false });
    expect(receivedSignals[1]?.aborted).toBe(false);

    resolvers[1]?.();
    const secondResp = await secondRespPromise;
    expect(secondResp).toMatchObject({
      ok: true,
      result: {
        subtitleBody: [{ from: 0, to: 5, content: "第二次转写成功" }]
      }
    });

    clipState.setSubtitleFetchState("empty");
    clipState.setSubtitleBody([]);
    const callsBeforeEarlyCancel = onDemandSpy.mock.calls.length;
    expect(
      await sendToContent({
        type: "side-panel-bridge-cancel-asr",
        requestId: "sp-asr-early-cancel"
      })
    ).toEqual({ ok: true, cancelled: false });
    await sendToContent({
      type: "side-panel-bridge-fetch-subtitles",
      onDemandAsr: true,
      requestId: "sp-asr-early-cancel"
    });
    expect(onDemandSpy).toHaveBeenCalledTimes(callsBeforeEarlyCancel);

    let manualSignal: AbortSignal | undefined;
    const summarizeChain = await ensureSummarizeChain();
    vi.spyOn(summarizeChain, "refreshClip").mockImplementationOnce(async (opts) => {
      manualSignal = opts?.signal;
      await new Promise<void>((resolve) => {
        if (opts?.signal?.aborted) {
          resolve();
          return;
        }
        opts?.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    const manualPromise = sendToContent({
      type: "side-panel-bridge-fetch-subtitles",
      manualAsr: true,
      requestId: "sp-asr-manual-1"
    });
    await vi.waitFor(() => expect(manualSignal).toBeDefined());
    expect(manualSignal?.aborted).toBe(false);
    expect(
      await sendToContent({
        type: "side-panel-bridge-cancel-asr",
        requestId: "sp-asr-manual-1"
      })
    ).toEqual({ ok: true, cancelled: true });
    expect(manualSignal?.aborted).toBe(true);
    await manualPromise;
  });

  it("远端桥接取消经真实 createAsrFallback 中止 runAsrPipeline 且并发等待时仅最后一个取消才中止底层管线", async () => {
    vi.useRealTimers();
    createFakeVideo(120);
    const { clipState, state } = await import("@biliscript/reader/state/page-state");
    const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
    const { createAsrFallback } = await import("../../apps/extension/src/asr/fallback.js");
    const activeFallbackMod = await import("../../apps/extension/src/asr/active-fallback.js");
    const { dispatchContentScriptMessage } = await import(
      "../../apps/extension/src/entry/message-handler.js"
    );

    clipState.setSite("youtube");
    clipState.setBvid("yt_fallbackCancel01");
    clipState.setCid("yt");
    clipState.setVideoDuration(120);
    clipState.setFetchRunId(7);
    clipState.setSubtitleFetchState("empty");
    clipState.setNoSubtitleReason("asr-disabled");
    clipState.setSubtitleBody([]);
    state.setSettings({
      ...DEFAULT_SETTINGS,
      asrAutoFallback: "on-demand",
      activeAsrProviderId: "p1",
      asrLanguage: "auto"
    });

    const pipelineSignals: AbortSignal[] = [];
    const pipelineResolvers: Array<(items: Array<{ from: number; to: number; content: string }>) => void> = [];
    const broadcastPhases: string[] = [];

    const realFallback = createAsrFallback({
      getSettings: async () => state.settings,
      loadProviders: async () => [
        {
          id: "p1",
          type: "openai-transcriptions",
          name: "Test ASR",
          model: "whisper-large-v3"
        }
      ],
      setStatus: vi.fn(),
      acceptSubtitle: async ({ body, selectedSubtitleId, selectedSubtitleLang }) => {
        clipState.setSubtitleBody(body);
        clipState.setSelectedSubtitleId(selectedSubtitleId);
        clipState.setSelectedSubtitleLang(selectedSubtitleLang);
        clipState.setSubtitleFetchState("ready");
        clipState.setNoSubtitleReason(null);
      },
      commitNoSubtitle: async () => {},
      broadcastSubtitleStatus: (phase) => {
        broadcastPhases.push(phase);
      },
      probeYoutubeAudioTrack: async () => ({
        audioTrackId: "en-orig",
        itag: 140,
        hasSniffedTemplate: true,
        isLive: false,
        isAdPlaying: false
      }),
      runAsrPipeline: async ({ signal }) => {
        if (signal) {
          pipelineSignals.push(signal);
        }
        return await new Promise((resolve) => {
          if (signal?.aborted) {
            resolve([]);
            return;
          }
          const onAbort = () => resolve([]);
          signal?.addEventListener("abort", onAbort, { once: true });
          pipelineResolvers.push((items) => {
            signal?.removeEventListener("abort", onAbort);
            resolve(items);
          });
        });
      }
    });
    vi.spyOn(activeFallbackMod, "loadActiveAsrFallback").mockResolvedValue(realFallback);

    const sendToContent = (msg: unknown) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const keptOpen = dispatchContentScriptMessage(msg, (resp) => resolve(resp as Record<string, unknown>));
        if (!keptOpen) {
          resolve({ ok: false, error: "unhandled" });
        }
      });

    const first = sendToContent({
      type: "side-panel-bridge-fetch-subtitles",
      onDemandAsr: true,
      requestId: "real-req-1"
    });
    await vi.waitFor(() => expect(pipelineSignals).toHaveLength(1));
    expect(pipelineSignals[0]?.aborted).toBe(false);
    expect(realFallback.hasActiveAsrTranscribe({ bvid: "yt_fallbackCancel01", cid: "yt" })).toBe(true);

    expect(
      await sendToContent({
        type: "side-panel-bridge-cancel-asr",
        requestId: "real-req-1"
      })
    ).toEqual({ ok: true, cancelled: true });
    expect(pipelineSignals[0]?.aborted).toBe(true);
    await first;
    expect(realFallback.hasActiveAsrTranscribe({ bvid: "yt_fallbackCancel01", cid: "yt" })).toBe(false);
    expect(broadcastPhases.at(-1)).toBe("asr-done");
    expect(clipState.subtitleBody).toEqual([]);

    const awaitActiveSpy = vi.spyOn(realFallback, "awaitActiveAsrTranscribe");
    const concurrentA = sendToContent({
      type: "side-panel-bridge-fetch-subtitles",
      onDemandAsr: true,
      requestId: "real-req-2a"
    });
    await vi.waitFor(() => expect(pipelineSignals).toHaveLength(2));
    const concurrentB = sendToContent({
      type: "side-panel-bridge-fetch-subtitles",
      onDemandAsr: true,
      requestId: "real-req-2b"
    });
    await vi.waitFor(() => expect(awaitActiveSpy).toHaveBeenCalledTimes(1));
    expect(pipelineSignals).toHaveLength(2);

    expect(
      await sendToContent({
        type: "side-panel-bridge-cancel-asr",
        requestId: "real-req-2a"
      })
    ).toEqual({ ok: true, cancelled: true });
    await concurrentA;
    expect(pipelineSignals[1]?.aborted).toBe(false);

    pipelineResolvers[1]?.([{ from: 0, to: 110, content: "共享转写完成字幕" }]);
    const respB = await concurrentB;
    expect(respB).toMatchObject({
      ok: true,
      result: {
        subtitleBody: [{ from: 0, to: 110, content: "共享转写完成字幕" }]
      }
    });
  });

  it("真实 refreshClip 经远端 manualAsr 或元数据抓取取消后恢复非 loading 安全态，不再卡死 subtitle-in-hand", async () => {
    vi.useRealTimers();
    const prevLocation = Object.getOwnPropertyDescriptor(window, "location");
    Object.defineProperty(window, "location", {
      value: new URL("https://www.youtube.com/watch?v=refreshCan1"),
      configurable: true
    });
    try {
      createFakeVideo(120);
      const { clipState, state } = await import("@biliscript/reader/state/page-state");
      const { DEFAULT_SETTINGS } = await import("@biliscript/core/settings/defaults");
      const { createAsrFallback } = await import("../../apps/extension/src/asr/fallback.js");
      const activeFallbackMod = await import("../../apps/extension/src/asr/active-fallback.js");
      const ytGateway = await import("../../apps/extension/src/youtube/gateway.js");
      const { isSubtitleInHandOrInFlight } = await import(
        "../../apps/extension/src/subtitle/subtitle-in-hand.js"
      );
      const { dispatchContentScriptMessage } = await import(
        "../../apps/extension/src/entry/message-handler.js"
      );

      clipState.setSite("youtube");
      clipState.setBvid("yt_refreshCan1");
      clipState.setCid("yt");
      clipState.setVideoDuration(120);
      clipState.setFetchRunId(10);
      clipState.setSubtitleFetchState("empty");
      clipState.setNoSubtitleReason("asr-disabled");
      clipState.setSubtitleBody([]);
      state.setSettings({
        ...DEFAULT_SETTINGS,
        asrAutoFallback: "manual",
        activeAsrProviderId: "p1",
        asrLanguage: "auto"
      });

      const ytMeta = {
        videoId: "refreshCan1",
        title: "Refresh Cancel Test",
        author: "Tester",
        publishDate: "",
        description: "",
        duration: 120,
        isLiveContent: false,
        isLiveNow: false,
        isLiveReplay: false,
        isUpcoming: false,
        broadcastPhase: "vod" as const,
        isPrivate: false,
        isUnlisted: false,
        playabilityStatus: "OK",
        playabilityReason: "",
        chapters: [],
        captionTracks: [],
        translationLanguages: [],
        innertubeContext: null,
        innertubeApiKey: "",
        transcriptParams: "",
        modernTranscriptParams: "",
        commentsContinuation: "",
        commentsDisabled: false,
        observedTimedtextUrls: [],
        tags: [],
        tagsStatus: "unsupported" as const
      };
      vi.spyOn(ytGateway, "fetchYoutubeVideoBundle").mockResolvedValue({
        meta: ytMeta,
        tracks: [],
        chapters: []
      });

      const pipelineSignals: AbortSignal[] = [];
      const realFallback = createAsrFallback({
        getSettings: async () => state.settings,
        loadProviders: async () => [
          {
            id: "p1",
            type: "openai-transcriptions",
            name: "Test ASR",
            model: "whisper-large-v3"
          }
        ],
        setStatus: vi.fn(),
        acceptSubtitle: async () => {},
        commitNoSubtitle: async () => {},
        broadcastSubtitleStatus: vi.fn(),
        probeYoutubeAudioTrack: async () => ({
          audioTrackId: "en-orig",
          itag: 140,
          hasSniffedTemplate: true,
          isLive: false,
          isAdPlaying: false
        }),
        runAsrPipeline: async ({ signal }) => {
          if (signal) {
            pipelineSignals.push(signal);
          }
          return await new Promise((resolve) => {
            if (signal?.aborted) {
              resolve([]);
              return;
            }
            signal?.addEventListener("abort", () => resolve([]), { once: true });
          });
        }
      });
      vi.spyOn(activeFallbackMod, "loadActiveAsrFallback").mockResolvedValue(realFallback);

      const sendToContent = (msg: unknown) =>
        new Promise<Record<string, unknown>>((resolve) => {
          const keptOpen = dispatchContentScriptMessage(msg, (resp) =>
            resolve(resp as Record<string, unknown>)
          );
          if (!keptOpen) {
            resolve({ ok: false, error: "unhandled" });
          }
        });

      const manualFetch = sendToContent({
        type: "side-panel-bridge-fetch-subtitles",
        manualAsr: true,
        requestId: "real-refresh-manual-1"
      });
      await vi.waitFor(() => expect(pipelineSignals).toHaveLength(1));
      expect(clipState.subtitleFetchState).toBe("loading");
      expect(isSubtitleInHandOrInFlight()).toBe(true);

      expect(
        await sendToContent({
          type: "side-panel-bridge-cancel-asr",
          requestId: "real-refresh-manual-1"
        })
      ).toEqual({ ok: true, cancelled: true });
      expect(pipelineSignals[0]?.aborted).toBe(true);

      const manualResp = await manualFetch;
      expect(clipState.subtitleFetchState).toBe("empty");
      expect(isSubtitleInHandOrInFlight()).toBe(false);
      expect(manualResp).toMatchObject({
        ok: true,
        result: { subtitleFetchState: "empty" }
      });

      clipState.setBvid("");
      clipState.setCid("");
      clipState.setSubtitleFetchState("idle");
      clipState.setNoSubtitleReason(null);
      let resolveBundle!: (value: Awaited<ReturnType<typeof ytGateway.fetchYoutubeVideoBundle>>) => void;
      vi.spyOn(ytGateway, "fetchYoutubeVideoBundle").mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBundle = resolve;
          })
      );
      const metaFetch = sendToContent({
        type: "side-panel-bridge-fetch-subtitles",
        onDemandAsr: true,
        requestId: "real-refresh-meta-2"
      });
      await vi.waitFor(() => expect(resolveBundle).toBeDefined());
      expect(clipState.subtitleFetchState).toBe("loading");

      expect(
        await sendToContent({
          type: "side-panel-bridge-cancel-asr",
          requestId: "real-refresh-meta-2"
        })
      ).toEqual({ ok: true, cancelled: true });
      resolveBundle({
        meta: ytMeta,
        tracks: [],
        chapters: []
      });
      const metaResp = await metaFetch;
      expect(clipState.subtitleFetchState).toBe("idle");
      expect(isSubtitleInHandOrInFlight()).toBe(false);
      expect(metaResp).toMatchObject({
        ok: true,
        result: { subtitleFetchState: "idle" }
      });
    } finally {
      if (prevLocation) {
        Object.defineProperty(window, "location", prevLocation);
      }
    }
  });

  it("视频页发送 side-panel-tab-event 收到 delivered:false 时触发防抖对账并复位 sidePanelOpen", async () => {
    vi.useFakeTimers();
    try {
      const video = createFakeVideo(120);
      const {
        initSidePanelPageState,
        isSidePanelOpenForTab,
        setSidePanelOpenForTab,
        syncSidePanelModePreference
      } = await import("../../apps/extension/src/shared/side-panel-page-state.js");
      const { syncSidePanelTabBridgeOpenState } = await import(
        "../../apps/extension/src/reader/window/side-panel-tab-bridge.js"
      );

      const responses = new Map<string, Record<string, unknown>>([
        ["side-panel-query-state", { ok: true, enabled: true, open: false }],
        ["side-panel-tab-event", { ok: true, delivered: false }]
      ]);
      const sendSpy = vi.mocked(chrome.runtime.sendMessage);
      sendSpy.mockImplementation(((message: unknown, callback?: (resp?: unknown) => void) => {
        const msgType = typeof message === "object" && message !== null ? String(Reflect.get(message, "type") ?? "") : "";
        callback?.(responses.get(msgType) ?? { ok: true });
      }) as typeof chrome.runtime.sendMessage);

      initSidePanelPageState();
      await vi.advanceTimersByTimeAsync(0);
      syncSidePanelModePreference(true);
      setSidePanelOpenForTab(true);
      syncSidePanelTabBridgeOpenState(true);
      expect(isSidePanelOpenForTab()).toBe(true);

      sendSpy.mockClear();
      video.dispatchEvent(new Event("play"));
      await vi.advanceTimersByTimeAsync(100);
      expect(sendSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: "side-panel-tab-event" }),
        expect.any(Function)
      );

      await vi.advanceTimersByTimeAsync(450);
      expect(sendSpy).toHaveBeenCalledWith(
        { type: "side-panel-query-state" },
        expect.any(Function)
      );
      expect(isSidePanelOpenForTab()).toBe(false);
      syncSidePanelTabBridgeOpenState(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
