// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConversationId } from "@biliscript/core/shared/brand";
import type { DanmakuDigest } from "@biliscript/core/shared/video-dto";
import { createSubtitleIdbStore, type SubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { callbackStyleSendMessage } from "../helpers/chrome-runtime-host.js";
import { createMemoryStorageArea, type ChromeHostStorageArea } from "../helpers/memory-storage-area.js";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import type { TestState } from "./reader-test-env.js";

const VIDEO_1_DIGEST: DanmakuDigest = {
  upItems: [{ timeSec: 12, content: "UP 置顶说明", count: 1, weight: 9, isUp: true }],
  featuredItems: [{ timeSec: 20, content: "干货满满", count: 5, weight: 10, isUp: false }],
  sampledSegments: 1,
  totalSegments: 1,
  totalRawCount: 6
};

const VIDEO_2_DIGEST: DanmakuDigest = {
  upItems: [],
  featuredItems: [{ timeSec: 30, content: "第二集重点", count: 4, weight: 8, isUp: false }],
  sampledSegments: 1,
  totalSegments: 1,
  totalRawCount: 4
};

const { gatewayMock, gatewayCoreMock } = vi.hoisted(() => ({
  gatewayMock: {
    getCurrentAid: vi.fn(() => 0),
    fetchHotComments: vi.fn(async () => [])
  },
  gatewayCoreMock: {
    bgFetchJson: vi.fn(),
    isBiliUrl: vi.fn(() => true)
  }
}));

vi.mock("../../apps/extension/src/bilibili/gateway.js", () => ({
  getCurrentAid: gatewayMock.getCurrentAid,
  fetchHotComments: gatewayMock.fetchHotComments,
  fetchHotCommentsResult: async () => ({ comments: [], status: "empty" })
}));

vi.mock("../../apps/extension/src/bilibili/bg-transport.js", () => ({
  bgFetchJson: gatewayCoreMock.bgFetchJson,
  isBiliUrl: gatewayCoreMock.isBiliUrl
}));

vi.mock("../../apps/extension/src/subtitle/fetcher.js", () => ({
  ensureSiteCommunitySignals: vi.fn(async (opts: { videoId?: string }) => {
    const digest = opts.videoId === "BV1batch00001" ? VIDEO_1_DIGEST : VIDEO_2_DIGEST;
    return {
      hotComments: { comments: [], status: "empty" as const },
      danmaku: { digest, status: "present" as const }
    };
  })
}));

let state: TestState;
let ids: typeof import("../../packages/reader/src/reader/state.js").ids;
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
let lazyChat: typeof import("../../apps/extension/src/reader/lazy-chat-tab.js");
let contentEventBus: typeof import("../../apps/extension/src/shared/content-event-bus.js").contentEventBus;
let readerBus: typeof import("../../apps/extension/src/reader/reader-bus.js");
let conversationStorage: typeof import("../../apps/extension/src/chat/conversation-storage.js");
let storeClient: typeof import("../../apps/extension/src/subtitle/store-client.js");
let idbStore: SubtitleIdbStore;
let storageLocal: ChromeHostStorageArea;
let sentTurns: Array<{ prompt: string; bvid: string; cid: string; transcript: string }> = [];

function createPlayerHostDom(): {
  playerHost: HTMLDivElement;
  videoEl: HTMLVideoElement;
  nextBtn: HTMLButtonElement;
} {
  const playerHost = document.createElement("div");
  playerHost.className = "bpx-player-container";
  playerHost.innerHTML = `
    <video></video>
    <div class="bpx-player-control-wrap">
      <button type="button" class="bpx-player-ctrl-next" aria-label="下一个"></button>
    </div>
  `;
  document.body.appendChild(playerHost);
  return {
    playerHost,
    videoEl: playerHost.querySelector("video") as HTMLVideoElement,
    nextBtn: playerHost.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next")!
  };
}

function scheduleAsyncClipSwitch(opts: {
  nextUrl: string;
  nextSignature: string;
  bvid: string;
  cid: string;
  pageIndex: number;
  title: string;
  subtitleContent: string;
  afterLoad?: () => void;
}): void {
  setLocationUrl(opts.nextUrl);
  state.clip.currentClipSignature = opts.nextSignature;
  contentEventBus.emit("host:url-change", { url: opts.nextUrl });
  contentEventBus.emit("clip:switch-start", {
    url: opts.nextUrl,
    signature: opts.nextSignature,
    runId: 2
  });
  queueMicrotask(() => {
    state.clip.bvid = "";
    state.clip.cid = "";
    state.clip.pageIndex = 1;
    state.clip.title = "";
    state.clip.subtitleFetchState = "idle";
    state.clip.subtitleBody = [];
    setTimeout(() => {
      state.clip.bvid = opts.bvid;
      state.clip.cid = opts.cid;
      state.clip.pageIndex = opts.pageIndex;
      state.clip.title = opts.title;
      state.clip.subtitleFetchState = "ready";
      state.clip.subtitleBody = [{ from: 0, to: 25, content: opts.subtitleContent }];
      opts.afterLoad?.();
      contentEventBus.emit("clip:switch-settled", {
        url: opts.nextUrl,
        signature: opts.nextSignature
      });
    }, 0);
  });
}

function installFakeStreamingChromeHost(): void {
  const chromeStub = window.chrome as unknown as {
    runtime: { sendMessage: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> };
    storage: {
      local: ChromeHostStorageArea;
      sync: { set: ReturnType<typeof vi.fn> };
      onChanged: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    };
  };
  storageLocal = createMemoryStorageArea();
  chromeStub.runtime.sendMessage = callbackStyleSendMessage({
    "ai-providers-list": () => ({
      ok: true,
      providers: [{ id: "p1", name: "测试平台", model: "m1", models: ["m1"], enabled: true }]
    }),
    "asr-providers-list": () => ({ ok: true, providers: [] }),
    "get-settings": () => ({ ok: true, settings: state.settings }),
    "save-settings": () => ({ ok: true }),
    "ensure-offscreen-chat": () => ({ ok: true }),
    "subtitle-cache": () => ({ handled: false })
  });
  chromeStub.runtime.connect = vi.fn(() => {
    const listeners: Array<(msg: unknown) => void> = [];
    return {
      name: "offscreen-chat",
      postMessage: vi.fn(
        (payload: {
          prompt?: string;
          context?: { bvid?: string; cid?: string; subtitleBody?: Array<{ content?: string }> };
        }) => {
          sentTurns.push({
            prompt: String(payload.prompt || ""),
            bvid: String(payload.context?.bvid || ""),
            cid: String(payload.context?.cid || ""),
            transcript: (payload.context?.subtitleBody ?? []).map((item) => item.content || "").join(" ")
          });
          queueMicrotask(() => {
            listeners.forEach((fn) => fn({ type: "token", data: `已完成总结：${state.clip.title}（00:12）` }));
            listeners.forEach((fn) => fn({ type: "done" }));
          });
        }
      ),
      disconnect: vi.fn(),
      onMessage: {
        addListener: (fn: (msg: unknown) => void) => listeners.push(fn)
      },
      onDisconnect: { addListener: () => {} }
    };
  });
  chromeStub.storage.local = storageLocal;
  chromeStub.storage.sync.set = vi.fn(async () => {});
  chromeStub.storage.onChanged.addListener = vi.fn();
  chromeStub.storage.onChanged.removeListener = vi.fn();
}

beforeEach(async () => {
  resetModuleState();
  setLocationUrl(READER_MODE_URL);
  document.body.innerHTML = "";
  sentTurns = [];
  const fakeIdb = createFakeIdbEnvironment();
  idbStore = createSubtitleIdbStore({ indexedDB: fakeIdb.factory });

  storeClient = await import("../../apps/extension/src/subtitle/store-client.js");
  storeClient.configureSubtitleCacheStoreForTests(idbStore);
  conversationStorage = await import("../../apps/extension/src/chat/conversation-storage.js");
  state = (await import("../../packages/reader/src/core/state.js")).state as TestState;
  ids = (await import("../../packages/reader/src/reader/state.js")).ids;
  uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
  lazyChat = await import("../../apps/extension/src/reader/lazy-chat-tab.js");
  contentEventBus = (await import("../../apps/extension/src/shared/content-event-bus.js")).contentEventBus;
  readerBus = await import("../../apps/extension/src/reader/reader-bus.js");

  state.settings.playerAiQuickPrompt = "全局默认一键总结词";
  state.settings.summaryIncludeDanmaku = true;
  state.settings.summaryIncludeComments = false;
  uiRenderer.ensureUiReady({ forceRecreate: true });
  installFakeStreamingChromeHost();
});

afterEach(() => {
  storeClient?.resetSubtitleStoreClientForTests();
  vi.restoreAllMocks();
});

describe("桌面端 AI 对话顶栏批量总结端到端集成（#230）", () => {
  it("打开配置浮层改写当次提示词不污染全局设置，真实异步跨 BV 切集不误判循环并持久化弹幕快照至截止 BV", async () => {
    const { videoEl, nextBtn } = createPlayerHostDom();
    const pauseSpy = vi.spyOn(videoEl, "pause").mockImplementation(() => {});

    setLocationUrl("https://www.bilibili.com/video/BV1batch00001/?biliscript_reader=1");
    state.clip.site = "bilibili";
    state.clip.bvid = "BV1batch00001";
    state.clip.cid = "101";
    state.clip.pageIndex = 1;
    state.clip.title = "合集第一集";
    state.clip.currentClipSignature = "BV1batch00001|1";
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 20, content: "第一集字幕内容" }];

    let nextClickCount = 0;
    nextBtn.addEventListener("click", () => {
      nextClickCount += 1;
      scheduleAsyncClipSwitch({
        nextUrl: "https://www.bilibili.com/video/BV1batch00002/?biliscript_reader=1",
        nextSignature: "BV1batch00002|1",
        bvid: "BV1batch00002",
        cid: "102",
        pageIndex: 1,
        title: "合集第二集",
        subtitleContent: "第二集字幕内容"
      });
    });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
    const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
    const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;
    expect(batchBtn).not.toBeNull();

    batchBtn.click();
    expect(popover.hidden).toBe(false);
    const promptField = popover.querySelector<HTMLTextAreaElement>('[data-batch-field="prompt"]')!;
    const stopBvidField = popover.querySelector<HTMLInputElement>('[data-batch-field="stopBvid"]')!;
    expect(promptField.value).toBe("全局默认一键总结词");

    promptField.value = "当次临时批量总结词";
    promptField.dispatchEvent(new Event("input", { bubbles: true }));
    stopBvidField.value = "BV1batch00002";
    popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    expect(state.settings.playerAiQuickPrompt).toBe("全局默认一键总结词");

    await vi.waitFor(() => {
      expect(bar.dataset.state).toBe("completed");
    });

    expect(nextClickCount).toBe(1);
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(sentTurns.map((turn) => turn.prompt)).toEqual(["当次临时批量总结词", "当次临时批量总结词"]);
    expect(sentTurns.map((turn) => [turn.bvid, turn.cid])).toEqual([
      ["BV1batch00001", "101"],
      ["BV1batch00002", "102"]
    ]);
    expect(sentTurns[0]!.transcript).toContain("第一集字幕内容");
    expect(sentTurns[1]!.transcript).toContain("第二集字幕内容");
    expect(bar.textContent).toContain("已完成至截止视频");
    expect(bar.textContent).toContain("成功 2 · 跳过 0 · 失败 0");
    expect(bar.querySelectorAll(".chat-batch-summary-item")).toHaveLength(2);

    const summaries = await conversationStorage.listConversationSummaries(storageLocal);
    expect(summaries).toHaveLength(2);
    const fullConversations = await Promise.all(
      summaries.map((item) => conversationStorage.readConversationById(item.id))
    );
    const convByBvid = new Map(
      fullConversations.map((conv) => [conv && "contextRef" in conv ? (conv.contextRef?.bvid ?? "") : "", conv] as const)
    );
    expect(convByBvid.get("BV1batch00001")).toMatchObject({
      danmakuDigest: { upItems: [expect.objectContaining({ content: "UP 置顶说明" })] }
    });
    expect(convByBvid.get("BV1batch00002")).toMatchObject({
      danmakuDigest: { featuredItems: [expect.objectContaining({ content: "第二集重点" })] }
    });
  });

  it("同 BV 分 P（P1→P2）真实异步切集不误判循环且不消费 P1 残留 ready 字幕，等待 P2 就绪后分别总结落盘", async () => {
    const { nextBtn } = createPlayerHostDom();

    setLocationUrl("https://www.bilibili.com/video/BV1multiP0001/?p=1&biliscript_reader=1");
    state.clip.site = "bilibili";
    state.clip.bvid = "BV1multiP0001";
    state.clip.cid = "201";
    state.clip.pageIndex = 1;
    state.clip.title = "多 P 教程";
    state.clip.currentClipSignature = "BV1multiP0001|1";
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 15, content: "第一分P专属字幕" }];

    let nextClickCount = 0;
    nextBtn.addEventListener("click", () => {
      nextClickCount += 1;
      scheduleAsyncClipSwitch({
        nextUrl: "https://www.bilibili.com/video/BV1multiP0001/?p=2&biliscript_reader=1",
        nextSignature: "BV1multiP0001|2",
        bvid: "BV1multiP0001",
        cid: "202",
        pageIndex: 2,
        title: "多 P 教程",
        subtitleContent: "第二分P专属字幕",
        afterLoad: () => {
          nextBtn.classList.add("bpx-state-hide");
        }
      });
    });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
    const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
    const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

    batchBtn.click();
    popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    await vi.waitFor(() => {
      expect(bar.dataset.state).toBe("completed");
    });

    expect(nextClickCount).toBe(1);
    expect(bar.textContent).toContain("已到列表末尾");
    expect(bar.textContent).toContain("成功 2 · 跳过 0 · 失败 0");
    expect(sentTurns.map((turn) => [turn.bvid, turn.cid])).toEqual([
      ["BV1multiP0001", "201"],
      ["BV1multiP0001", "202"]
    ]);
    expect(sentTurns[0]!.transcript).toContain("第一分P专属字幕");
    expect(sentTurns[1]!.transcript).toContain("第二分P专属字幕");
    expect(sentTurns[1]!.transcript).not.toContain("第一分P专属字幕");

    const summaries = await conversationStorage.listConversationSummaries(storageLocal);
    expect(summaries).toHaveLength(2);
  });

  it("存在未发送输入草稿时批量连跑不弹确认框且不清空草稿，逐集新建独立会话完成总结", async () => {
    const { nextBtn } = createPlayerHostDom();

    setLocationUrl("https://www.bilibili.com/video/BV1draft00001/?biliscript_reader=1");
    state.clip.site = "bilibili";
    state.clip.bvid = "BV1draft00001";
    state.clip.cid = "301";
    state.clip.pageIndex = 1;
    state.clip.title = "草稿场景第一集";
    state.clip.currentClipSignature = "BV1draft00001|1";
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 15, content: "草稿场景第一集字幕" }];

    nextBtn.addEventListener("click", () => {
      scheduleAsyncClipSwitch({
        nextUrl: "https://www.bilibili.com/video/BV1draft00002/?biliscript_reader=1",
        nextSignature: "BV1draft00002|1",
        bvid: "BV1draft00002",
        cid: "302",
        pageIndex: 1,
        title: "草稿场景第二集",
        subtitleContent: "草稿场景第二集字幕",
        afterLoad: () => {
          nextBtn.classList.add("bpx-state-hide");
        }
      });
    });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const chatInput = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    chatInput.value = "用户正在编辑的未发送问题草稿";

    const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
    const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
    const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

    batchBtn.click();
    popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    await vi.waitFor(() => {
      expect(bar.dataset.state).toBe("completed");
    });

    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
    expect(chatInput.value).toBe("用户正在编辑的未发送问题草稿");
    expect(sentTurns.map((turn) => turn.bvid)).toEqual(["BV1draft00001", "BV1draft00002"]);
    expect(bar.textContent).toContain("成功 2 · 跳过 0 · 失败 0");
  });

  it("全局 always 策略下勾选跳过无字幕视频：运行期抑制切集自动 ASR，跳过无字幕视频并在结束后恢复", async () => {
    const { nextBtn } = createPlayerHostDom();
    state.settings.asrAutoFallback = "always";

    setLocationUrl("https://www.bilibili.com/video/BV1skip000001/?biliscript_reader=1");
    state.clip.site = "bilibili";
    state.clip.bvid = "BV1skip000001";
    state.clip.cid = "401";
    state.clip.pageIndex = 1;
    state.clip.title = "无字幕第一集";
    state.clip.currentClipSignature = "BV1skip000001|1";
    state.clip.subtitleFetchState = "empty";
    state.clip.noSubtitleReason = null;
    state.clip.subtitleBody = [];

    const suppressedOnNextClick: boolean[] = [];
    nextBtn.addEventListener("click", () => {
      suppressedOnNextClick.push(readerBus.isAutoAsrOnOpenSuppressed());
      scheduleAsyncClipSwitch({
        nextUrl: "https://www.bilibili.com/video/BV1skip000002/?biliscript_reader=1",
        nextSignature: "BV1skip000002|1",
        bvid: "BV1skip000002",
        cid: "402",
        pageIndex: 1,
        title: "有字幕第二集",
        subtitleContent: "第二集真实字幕",
        afterLoad: () => {
          nextBtn.classList.add("bpx-state-hide");
        }
      });
    });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
    const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
    const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

    batchBtn.click();
    const skipBox = popover.querySelector<HTMLInputElement>('[data-batch-field="skipNoSubtitle"]')!;
    skipBox.checked = true;
    popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    await vi.waitFor(() => {
      expect(bar.dataset.state).toBe("completed");
    });

    expect(suppressedOnNextClick).toEqual([true]);
    expect(readerBus.isAutoAsrOnOpenSuppressed()).toBe(false);
    expect(sentTurns.map((turn) => turn.bvid)).toEqual(["BV1skip000002"]);
    expect(bar.textContent).toContain("成功 1 · 跳过 1 · 失败 0");
  });

  it("原生侧边栏宿主下挂载入口、经桥接获取真实视频 URL/切集/跨上下文 ASR 抑制并在切走标签页时后台静默连跑", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const originalHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");
    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => {});

    let activeVideoUrl = "https://www.bilibili.com/video/BV1sp0000001/?p=1";
    const remoteSuppressedCalls: boolean[] = [];
    let advanceCalls = 0;

    const unregisterBridge = registerSidePanelBridgeRuntime({
      tabId: 501,
      getVideoUrl: () => activeVideoUrl,
      getPlaybackState: () => ({
        currentTime: 0,
        duration: 120,
        paused: false,
        playbackRate: 1,
        loopRange: null
      }),
      subscribePlayback: () => () => {},
      sendPlayerCommand: async () => null,
      canAdvanceToNextVideo: async () => advanceCalls === 0,
      advanceToNextVideo: async () => {
        if (advanceCalls > 0) {
          return { triggered: false, reason: "no-next-button" };
        }
        advanceCalls += 1;
        activeVideoUrl = "https://www.bilibili.com/video/BV1sp0000002/?p=1";
        state.clip.currentUrl = activeVideoUrl;
        state.clip.currentClipSignature = "BV1sp0000002|1";
        state.clip.bvid = "BV1sp0000002";
        state.clip.cid = "502";
        state.clip.pageIndex = 1;
        state.clip.title = "侧栏第二集";
        state.clip.subtitleFetchState = "ready";
        state.clip.noSubtitleReason = null;
        state.clip.subtitleBody = [{ from: 0, to: 18, content: "侧栏第二集字幕内容" }];
        contentEventBus.emit("clip:switch-start", {
          url: activeVideoUrl,
          signature: "BV1sp0000002|1",
          runId: 2
        });
        contentEventBus.emit("host:url-change", { url: activeVideoUrl });
        contentEventBus.emit("clip:switch-settled", {
          url: activeVideoUrl,
          signature: "BV1sp0000002|1"
        });
        return { triggered: true };
      },
      navigateVideoTab: async () => true,
      setAutoAsrSuppressed: async (suppressed: boolean) => {
        remoteSuppressedCalls.push(suppressed);
      },
      fetchSubtitles: async () => null,
      fetchComments: async () => null,
      syncPlayerSubtitles: async () => {},
      resolveAudioSource: async () => null,
      captureScreenshot: async () => ({ ok: true, result: { kind: "cancel", reason: "user" } }),
      cancelScreenshot: async () => {},
      captureVideoFrames: async () => [],
      getLiveStatus: () => ({
        state: "idle",
        reconnecting: false,
        muted: false,
        outputMuted: false,
        textToolRecords: []
      }),
      subscribeLiveStatus: () => () => {},
      sendLiveAction: async () => null
    });

    try {
      setLocationUrl("https://www.bilibili.com/side-panel.html");
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });

      state.settings.asrAutoFallback = "always";
      state.clip.site = "bilibili";
      state.clip.currentUrl = activeVideoUrl;
      state.clip.bvid = "BV1sp0000001";
      state.clip.cid = "501";
      state.clip.pageIndex = 1;
      state.clip.title = "侧栏无字幕第一集";
      state.clip.currentClipSignature = "BV1sp0000001|1";
      state.clip.subtitleFetchState = "empty";
      state.clip.noSubtitleReason = null;
      state.clip.subtitleBody = [];

      uiRenderer.ensureUiReady({ forceRecreate: true });
      const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
      const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
      expect(batchBtn).not.toBeNull();
      expect(popover).not.toBeNull();

      const chat = await lazyChat.ensureReaderChatTab();
      await chat.ensureChatTabActivated();
      const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

      batchBtn.click();
      popover.querySelector<HTMLInputElement>('[data-batch-field="skipNoSubtitle"]')!.checked = true;
      popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );

      await vi.waitFor(() => {
        expect(bar.dataset.state).toBe("completed");
      });

      expect(advanceCalls).toBe(1);
      expect(remoteSuppressedCalls).toEqual([true, false]);
      expect(readerBus.isAutoAsrOnOpenSuppressed()).toBe(false);
      expect(sentTurns.map((turn) => turn.bvid)).toEqual(["BV1sp0000002"]);
      expect(bar.textContent).toContain("成功 1 · 跳过 1 · 失败 0");
      expect(focusSpy).not.toHaveBeenCalled();
    } finally {
      if (originalHiddenDesc) {
        Object.defineProperty(document, "hidden", originalHiddenDesc);
      } else {
        delete (document as unknown as Record<string, unknown>).hidden;
      }
      unregisterBridge();
      delete document.documentElement.dataset.biliscriptSidePanel;
    }
  });

  it("YouTube 与 Shorts 原生侧边栏开放批量总结入口，无下一集按钮自然终止且热切迁移快照不含批量态", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    const { captureReaderMigrationSnapshot } = await import(
      "../../apps/extension/src/reader/side-panel-migration.js"
    );
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const shortsUrl = "https://www.youtube.com/shorts/dQw4w9WgXcQ";
    const remoteSuppressedCalls: boolean[] = [];

    const unregisterBridge = registerSidePanelBridgeRuntime({
      tabId: 502,
      getVideoUrl: () => shortsUrl,
      getPlaybackState: () => ({
        currentTime: 0,
        duration: 45,
        paused: false,
        playbackRate: 1,
        loopRange: null
      }),
      subscribePlayback: () => () => {},
      sendPlayerCommand: async () => null,
      canAdvanceToNextVideo: async () => false,
      advanceToNextVideo: async () => ({ triggered: false, reason: "no-next-button" }),
      navigateVideoTab: async () => true,
      setAutoAsrSuppressed: async (suppressed: boolean) => {
        remoteSuppressedCalls.push(suppressed);
      },
      fetchSubtitles: async () => null,
      fetchComments: async () => null,
      syncPlayerSubtitles: async () => {},
      resolveAudioSource: async () => null,
      captureScreenshot: async () => ({ ok: true, result: { kind: "cancel", reason: "user" } }),
      cancelScreenshot: async () => {},
      captureVideoFrames: async () => [],
      getLiveStatus: () => ({
        state: "idle",
        reconnecting: false,
        muted: false,
        outputMuted: false,
        textToolRecords: []
      }),
      subscribeLiveStatus: () => () => {},
      sendLiveAction: async () => null
    });

    try {
      state.clip.site = "youtube";
      state.clip.currentUrl = shortsUrl;
      state.clip.bvid = "dQw4w9WgXcQ";
      state.clip.cid = "yt";
      state.clip.pageIndex = 1;
      state.clip.title = "YouTube Shorts 测试";
      state.clip.currentClipSignature = "youtube|dQw4w9WgXcQ|yt";
      state.clip.subtitleFetchState = "ready";
      state.clip.subtitleBody = [{ from: 0, to: 10, content: "Shorts 字幕正文" }];

      uiRenderer.ensureUiReady({ forceRecreate: true });
      const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
      const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
      expect(batchBtn).not.toBeNull();
      expect(popover).not.toBeNull();

      const chat = await lazyChat.ensureReaderChatTab();
      await chat.ensureChatTabActivated();
      const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

      batchBtn.click();
      popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );

      await vi.waitFor(() => {
        expect(bar.dataset.state).toBe("completed");
      });

      expect(bar.textContent).toContain("已到列表末尾（无下一集）");
      expect(bar.textContent).toContain("成功 1 · 跳过 0 · 失败 0");

      const migration = captureReaderMigrationSnapshot() as unknown as Record<string, unknown>;
      expect(Object.keys(migration).sort()).toEqual(
        expect.arrayContaining(["activeTab", "settings"])
      );
      expect(migration).not.toHaveProperty("batch");
      expect(migration).not.toHaveProperty("batchSummary");
      expect(migration).not.toHaveProperty("items");

      contentEventBus.emit("side-panel:state-changed", { open: false });
      expect(bar.hidden).toBe(true);
      expect(bar.dataset.state).toBe("idle");
      expect(remoteSuppressedCalls).toEqual([]);
    } finally {
      unregisterBridge();
      delete document.documentElement.dataset.biliscriptSidePanel;
    }
  });

  it("原生侧边栏运行中触发关闭或热切事件时立即中止批量任务、复位自动 ASR 抑制并隐藏进度条", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const videoUrl = "https://www.bilibili.com/video/BV1abort00001/?p=1";
    const remoteSuppressedCalls: boolean[] = [];
    const advanceSpy = vi.fn(async () => ({ triggered: true }));

    const unregisterBridge = registerSidePanelBridgeRuntime({
      tabId: 503,
      getVideoUrl: () => videoUrl,
      getPlaybackState: () => ({
        currentTime: 0,
        duration: 120,
        paused: false,
        playbackRate: 1,
        loopRange: null
      }),
      subscribePlayback: () => () => {},
      sendPlayerCommand: async () => null,
      canAdvanceToNextVideo: async () => true,
      advanceToNextVideo: advanceSpy,
      navigateVideoTab: async () => true,
      setAutoAsrSuppressed: async (suppressed: boolean) => {
        remoteSuppressedCalls.push(suppressed);
      },
      fetchSubtitles: async () => null,
      fetchComments: async () => null,
      syncPlayerSubtitles: async () => {},
      resolveAudioSource: async () => null,
      captureScreenshot: async () => ({ ok: true, result: { kind: "cancel", reason: "user" } }),
      cancelScreenshot: async () => {},
      captureVideoFrames: async () => [],
      getLiveStatus: () => ({
        state: "idle",
        reconnecting: false,
        muted: false,
        outputMuted: false,
        textToolRecords: []
      }),
      subscribeLiveStatus: () => () => {},
      sendLiveAction: async () => null
    });

    try {
      state.clip.site = "bilibili";
      state.clip.currentUrl = videoUrl;
      state.clip.bvid = "BV1abort00001";
      state.clip.cid = "503";
      state.clip.pageIndex = 1;
      state.clip.title = "运行中待中止视频";
      state.clip.currentClipSignature = "BV1abort00001|1";
      state.clip.subtitleFetchState = "loading";
      state.clip.subtitleBody = [];

      uiRenderer.ensureUiReady({ forceRecreate: true });
      const chat = await lazyChat.ensureReaderChatTab();
      await chat.ensureChatTabActivated();

      const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
      const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
      const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

      batchBtn.click();
      popover.querySelector<HTMLInputElement>('[data-batch-field="skipNoSubtitle"]')!.checked = true;
      popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );

      expect(bar.hidden).toBe(false);
      expect(bar.dataset.state).toBe("running");
      expect(remoteSuppressedCalls).toEqual([true]);

      contentEventBus.emit("side-panel:state-changed", { open: false });

      expect(bar.hidden).toBe(true);
      expect(bar.dataset.state).toBe("idle");
      expect(readerBus.isAutoAsrOnOpenSuppressed()).toBe(false);
      expect(remoteSuppressedCalls).toEqual([true, false]);
      expect(advanceSpy).not.toHaveBeenCalled();
    } finally {
      unregisterBridge();
      delete document.documentElement.dataset.biliscriptSidePanel;
    }
  });
});

describe("原生侧边栏批量汇总清单跨视频原位跳转与复查闭环（#233）", () => {
  it("点击非当前视频原位导航绑定 tab 且侧栏地址不变、汇总清单常驻、目标就绪后精准定位成功/已存在跳过对应对话，点击当前视频原地打开不刷新", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    const { chatSessionState } = await import("@biliscript/reader/chat/chat-state");
    document.documentElement.dataset.biliscriptSidePanel = "1";

    interface MockVideoSpec {
      url: string;
      bvid: string;
      cid: string;
      pageIndex: number;
      title: string;
      signature: string;
      subtitleFetchState: "ready" | "empty";
      subtitleContent?: string;
    }

    const videos: MockVideoSpec[] = [
      {
        url: "https://www.bilibili.com/video/BV1rev0000001/?p=1",
        bvid: "BV1rev0000001",
        cid: "701",
        pageIndex: 1,
        title: "已有总结第一集",
        signature: "BV1rev0000001|1",
        subtitleFetchState: "ready",
        subtitleContent: "第一集字幕"
      },
      {
        url: "https://www.bilibili.com/video/BV1rev0000002/?p=1",
        bvid: "BV1rev0000002",
        cid: "702",
        pageIndex: 1,
        title: "新总结第二集",
        signature: "BV1rev0000002|1",
        subtitleFetchState: "ready",
        subtitleContent: "第二集字幕"
      },
      {
        url: "https://www.bilibili.com/video/BV1rev0000003/?p=1",
        bvid: "BV1rev0000003",
        cid: "703",
        pageIndex: 1,
        title: "无字幕第三集",
        signature: "BV1rev0000003|1",
        subtitleFetchState: "empty"
      }
    ];

    const existingConvId = parseConversationId("conv-existing-v1")!;
    await conversationStorage.saveConversationEntry(
      {
        id: existingConvId,
        kind: "chat",
        title: "已有历史总结（第一集）",
        contextKey: "video:BV1rev0000001|701",
        contextTitle: "已有总结第一集",
        contextUrl: videos[0]!.url,
        isVideoContext: true,
        createdAt: 1000,
        updatedAt: 1000,
        contextRef: {
          site: "bilibili",
          bvid: "BV1rev0000001",
          cid: "701",
          pageIndex: 1,
          title: "已有总结第一集",
          url: videos[0]!.url
        },
        messages: [
          { role: "user", content: "总结第一集" },
          { role: "assistant", content: "这是第一集既有历史总结内容" }
        ]
      },
      { storage: storageLocal }
    );

    let activeVideoUrl = videos[0]!.url;
    let cursor = 0;
    const navigatedUrls: string[] = [];
    const applyVideoToSidePanel = (spec: MockVideoSpec, opts: { emitSwitch?: boolean } = {}) => {
      activeVideoUrl = spec.url;
      state.clip.site = "bilibili";
      state.clip.currentUrl = spec.url;
      state.clip.currentClipSignature = spec.signature;
      state.clip.bvid = spec.bvid;
      state.clip.cid = spec.cid;
      state.clip.pageIndex = spec.pageIndex;
      state.clip.title = spec.title;
      state.clip.subtitleFetchState = spec.subtitleFetchState;
      state.clip.noSubtitleReason = null;
      state.clip.subtitleBody = spec.subtitleContent
        ? [{ from: 0, to: 15, content: spec.subtitleContent }]
        : [];
      if (opts.emitSwitch) {
        contentEventBus.emit("clip:switch-start", {
          url: spec.url,
          signature: spec.signature,
          runId: Date.now()
        });
        contentEventBus.emit("host:url-change", { url: spec.url });
        contentEventBus.emit("clip:switch-settled", {
          url: spec.url,
          signature: spec.signature
        });
      }
    };

    const unregisterBridge = registerSidePanelBridgeRuntime({
      tabId: 601,
      getVideoUrl: () => activeVideoUrl,
      getPlaybackState: () => ({
        currentTime: 0,
        duration: 120,
        paused: false,
        playbackRate: 1,
        loopRange: null
      }),
      subscribePlayback: () => () => {},
      sendPlayerCommand: async () => null,
      canAdvanceToNextVideo: async () => cursor + 1 < videos.length,
      advanceToNextVideo: async () => {
        if (cursor + 1 >= videos.length) {
          return { triggered: false, reason: "no-next-button" };
        }
        cursor += 1;
        applyVideoToSidePanel(videos[cursor]!, { emitSwitch: true });
        return { triggered: true };
      },
      navigateVideoTab: async (url: string) => {
        navigatedUrls.push(url);
        const target = videos.find((v) => v.url === url);
        if (target) {
          setTimeout(() => {
            applyVideoToSidePanel(target, { emitSwitch: true });
          }, 0);
        }
        return true;
      },
      setAutoAsrSuppressed: async () => {},
      fetchSubtitles: async () => null,
      fetchComments: async () => null,
      syncPlayerSubtitles: async () => {},
      resolveAudioSource: async () => null,
      captureScreenshot: async () => ({ ok: true, result: { kind: "cancel", reason: "user" } }),
      cancelScreenshot: async () => {},
      captureVideoFrames: async () => [],
      getLiveStatus: () => ({
        state: "idle",
        reconnecting: false,
        muted: false,
        outputMuted: false,
        textToolRecords: []
      }),
      subscribeLiveStatus: () => () => {},
      sendLiveAction: async () => null
    });

    try {
      const panelHref = "https://www.bilibili.com/side-panel.html";
      setLocationUrl(panelHref);
      applyVideoToSidePanel(videos[0]!);
      uiRenderer.ensureUiReady({ forceRecreate: true });

      const chat = await lazyChat.ensureReaderChatTab();
      await chat.ensureChatTabActivated();
      const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
      const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
      const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

      batchBtn.click();
      popover.querySelector<HTMLInputElement>('[data-batch-field="skipNoSubtitle"]')!.checked = true;
      popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );

      await vi.waitFor(() => {
        expect(bar.dataset.state).toBe("completed");
      });

      expect(bar.textContent).toContain("成功 1 · 跳过 2 · 失败 0");
      const summaryItems = () => bar.querySelectorAll<HTMLButtonElement>(".chat-batch-summary-item");
      expect(summaryItems()).toHaveLength(3);

      const newerV1ConvId = parseConversationId("conv-newer-v1")!;
      await conversationStorage.saveConversationEntry(
        {
          id: newerV1ConvId,
          kind: "chat",
          title: "第一集后续新对话",
          contextKey: "video:BV1rev0000001|701",
          contextTitle: "已有总结第一集",
          contextUrl: videos[0]!.url,
          isVideoContext: true,
          createdAt: 9999999999999,
          updatedAt: 9999999999999,
          contextRef: {
            site: "bilibili",
            bvid: "BV1rev0000001",
            cid: "701",
            pageIndex: 1,
            title: "已有总结第一集",
            url: videos[0]!.url
          },
          messages: [
            { role: "user", content: "随便聊聊" },
            { role: "assistant", content: "这是第一集更新的非总结对话" }
          ]
        },
        { storage: storageLocal }
      );

      summaryItems()[0]!.click();
      expect(navigatedUrls).toEqual([videos[0]!.url]);
      expect(location.href).toBe(panelHref);

      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe(existingConvId);
      });
      expect(bar.hidden).toBe(false);
      expect(bar.dataset.state).toBe("completed");
      expect(summaryItems()).toHaveLength(3);

      const allSummaries = await conversationStorage.listConversationSummaries(storageLocal);
      const v2Summary = allSummaries.find((s) => s.contextKey === "video:BV1rev0000002|702");
      expect(v2Summary).toBeDefined();

      summaryItems()[1]!.click();
      expect(navigatedUrls).toEqual([videos[0]!.url, videos[1]!.url]);
      expect(location.href).toBe(panelHref);

      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe(v2Summary!.id);
      });
      expect(bar.hidden).toBe(false);
      expect(summaryItems()).toHaveLength(3);

      document.getElementById(ids.readingChatNewBtn)?.click();
      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe("");
      });
      const navCountBeforeSameVideo = navigatedUrls.length;
      summaryItems()[1]!.click();

      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe(v2Summary!.id);
      });
      expect(navigatedUrls).toHaveLength(navCountBeforeSameVideo);

      summaryItems()[2]!.click();
      expect(navigatedUrls).toHaveLength(navCountBeforeSameVideo + 1);
      expect(navigatedUrls.at(-1)).toBe(videos[2]!.url);

      await vi.waitFor(() => {
        expect(state.clip.bvid).toBe("BV1rev0000003");
        expect(chatSessionState.currentConversationId).toBe("");
      });
      expect(bar.hidden).toBe(false);

      const navCountOnEmptyCurrent = navigatedUrls.length;
      summaryItems()[2]!.click();
      expect(navigatedUrls).toHaveLength(navCountOnEmptyCurrent);
    } finally {
      unregisterBridge();
      delete document.documentElement.dataset.biliscriptSidePanel;
    }
  });

  it("跳转途中手动切往清单外视频、手动关闭汇总清单或关闭侧边栏时清空待定位意图，不误开错位对话", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    const { chatSessionState } = await import("@biliscript/reader/chat/chat-state");
    document.documentElement.dataset.biliscriptSidePanel = "1";

    const v1 = {
      url: "https://www.bilibili.com/video/BV1clr0000001/?p=1",
      bvid: "BV1clr0000001",
      cid: "801",
      pageIndex: 1,
      title: "清理测试第一集",
      signature: "BV1clr0000001|1"
    };
    const v2 = {
      url: "https://www.bilibili.com/video/BV1clr0000002/?p=1",
      bvid: "BV1clr0000002",
      cid: "802",
      pageIndex: 1,
      title: "清理测试第二集",
      signature: "BV1clr0000002|1"
    };
    const externalVideo = {
      url: "https://www.bilibili.com/video/BV1ext0000099/?p=1",
      bvid: "BV1ext0000099",
      cid: "899",
      pageIndex: 1,
      title: "清单外手动切入视频",
      signature: "BV1ext0000099|1"
    };

    let activeVideoUrl = v1.url;
    let advanced = false;
    const navigatedUrls: string[] = [];

    const switchTo = (
      spec: { url: string; bvid: string; cid: string; pageIndex: number; title: string; signature: string },
      emitSwitch = true
    ) => {
      activeVideoUrl = spec.url;
      state.clip.site = "bilibili";
      state.clip.currentUrl = spec.url;
      state.clip.currentClipSignature = spec.signature;
      state.clip.bvid = spec.bvid;
      state.clip.cid = spec.cid;
      state.clip.pageIndex = spec.pageIndex;
      state.clip.title = spec.title;
      state.clip.subtitleFetchState = "ready";
      state.clip.noSubtitleReason = null;
      state.clip.subtitleBody = [{ from: 0, to: 15, content: `${spec.title}字幕` }];
      if (emitSwitch) {
        contentEventBus.emit("clip:switch-start", {
          url: spec.url,
          signature: spec.signature,
          runId: Date.now()
        });
        contentEventBus.emit("host:url-change", { url: spec.url });
        contentEventBus.emit("clip:switch-settled", {
          url: spec.url,
          signature: spec.signature
        });
      }
    };

    const unregisterBridge = registerSidePanelBridgeRuntime({
      tabId: 602,
      getVideoUrl: () => activeVideoUrl,
      getPlaybackState: () => ({
        currentTime: 0,
        duration: 120,
        paused: false,
        playbackRate: 1,
        loopRange: null
      }),
      subscribePlayback: () => () => {},
      sendPlayerCommand: async () => null,
      canAdvanceToNextVideo: async () => !advanced,
      advanceToNextVideo: async () => {
        if (advanced) {
          return { triggered: false, reason: "no-next-button" };
        }
        advanced = true;
        switchTo(v2, true);
        return { triggered: true };
      },
      navigateVideoTab: async (url: string) => {
        navigatedUrls.push(url);
        return true;
      },
      setAutoAsrSuppressed: async () => {},
      fetchSubtitles: async () => null,
      fetchComments: async () => null,
      syncPlayerSubtitles: async () => {},
      resolveAudioSource: async () => null,
      captureScreenshot: async () => ({ ok: true, result: { kind: "cancel", reason: "user" } }),
      cancelScreenshot: async () => {},
      captureVideoFrames: async () => [],
      getLiveStatus: () => ({
        state: "idle",
        reconnecting: false,
        muted: false,
        outputMuted: false,
        textToolRecords: []
      }),
      subscribeLiveStatus: () => () => {},
      sendLiveAction: async () => null
    });

    try {
      setLocationUrl("https://www.bilibili.com/side-panel.html");
      switchTo(v1, false);
      uiRenderer.ensureUiReady({ forceRecreate: true });

      const chat = await lazyChat.ensureReaderChatTab();
      await chat.ensureChatTabActivated();
      const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
      const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
      const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

      batchBtn.click();
      popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );

      await vi.waitFor(() => {
        expect(bar.dataset.state).toBe("completed");
      });

      const allSummaries = await conversationStorage.listConversationSummaries(storageLocal);
      const v1Conv = allSummaries.find((s) => s.contextKey === "video:BV1clr0000001|801");
      expect(v1Conv).toBeDefined();

      bar.querySelectorAll<HTMLButtonElement>(".chat-batch-summary-item")[0]!.click();
      expect(navigatedUrls).toEqual([v1.url]);

      switchTo(externalVideo, true);
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(chatSessionState.currentConversationId).not.toBe(v1Conv!.id);
      expect(chatSessionState.currentConversationId).toBe("");

      const v1NewerConvId = parseConversationId("conv-v1-after-dismiss")!;
      await conversationStorage.saveConversationEntry(
        {
          id: v1NewerConvId,
          kind: "chat",
          title: "第一集更新对话",
          contextKey: "video:BV1clr0000001|801",
          contextTitle: v1.title,
          contextUrl: v1.url,
          isVideoContext: true,
          createdAt: 9999999999999,
          updatedAt: 9999999999999,
          contextRef: {
            site: "bilibili",
            bvid: v1.bvid,
            cid: v1.cid,
            pageIndex: 1,
            title: v1.title,
            url: v1.url
          },
          messages: [
            { role: "user", content: "后来的问题" },
            { role: "assistant", content: "后来的回复" }
          ]
        },
        { storage: storageLocal }
      );

      bar.querySelectorAll<HTMLButtonElement>(".chat-batch-summary-item")[0]!.click();
      bar.querySelector<HTMLButtonElement>('[data-batch-bar-action="dismiss"]')!.click();
      expect(bar.hidden).toBe(true);
      expect(bar.dataset.state).toBe("idle");

      switchTo(v1, true);
      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe(v1NewerConvId);
      });
      expect(chatSessionState.currentConversationId).not.toBe(v1Conv!.id);
    } finally {
      unregisterBridge();
      delete document.documentElement.dataset.biliscriptSidePanel;
    }
  });

  it("跨视频跳转生效前原视频迟到的防抖同步与 switch-settled 不误清待定位意图", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    const { chatSessionState } = await import("@biliscript/reader/chat/chat-state");
    const { notifyReaderPresenter } = await import("../../apps/extension/src/reader/reader-bus.js");
    document.documentElement.dataset.biliscriptSidePanel = "1";

    const v1 = {
      url: "https://www.bilibili.com/video/BV1rce0000001/?p=1",
      bvid: "BV1rce0000001",
      cid: "901",
      pageIndex: 1,
      title: "竞态回归第一集",
      signature: "BV1rce0000001|1"
    };
    const v2 = {
      url: "https://www.bilibili.com/video/BV1rce0000002/?p=1",
      bvid: "BV1rce0000002",
      cid: "902",
      pageIndex: 1,
      title: "竞态回归第二集",
      signature: "BV1rce0000002|1"
    };

    let activeVideoUrl = v1.url;
    let advanced = false;

    const switchTo = (
      spec: { url: string; bvid: string; cid: string; pageIndex: number; title: string; signature: string },
      emitSwitch = true
    ) => {
      activeVideoUrl = spec.url;
      state.clip.site = "bilibili";
      state.clip.currentUrl = spec.url;
      state.clip.currentClipSignature = spec.signature;
      state.clip.bvid = spec.bvid;
      state.clip.cid = spec.cid;
      state.clip.pageIndex = spec.pageIndex;
      state.clip.title = spec.title;
      state.clip.subtitleFetchState = "ready";
      state.clip.noSubtitleReason = null;
      state.clip.subtitleBody = [{ from: 0, to: 15, content: `${spec.title}字幕` }];
      if (emitSwitch) {
        contentEventBus.emit("clip:switch-start", {
          url: spec.url,
          signature: spec.signature,
          runId: Date.now()
        });
        contentEventBus.emit("host:url-change", { url: spec.url });
        contentEventBus.emit("clip:switch-settled", {
          url: spec.url,
          signature: spec.signature
        });
      }
    };

    const unregisterBridge = registerSidePanelBridgeRuntime({
      tabId: 603,
      getVideoUrl: () => activeVideoUrl,
      getPlaybackState: () => ({
        currentTime: 0,
        duration: 120,
        paused: false,
        playbackRate: 1,
        loopRange: null
      }),
      subscribePlayback: () => () => {},
      sendPlayerCommand: async () => null,
      canAdvanceToNextVideo: async () => !advanced,
      advanceToNextVideo: async () => {
        if (advanced) {
          return { triggered: false, reason: "no-next-button" };
        }
        advanced = true;
        switchTo(v2, true);
        return { triggered: true };
      },
      navigateVideoTab: async () => true,
      setAutoAsrSuppressed: async () => {},
      fetchSubtitles: async () => null,
      fetchComments: async () => null,
      syncPlayerSubtitles: async () => {},
      resolveAudioSource: async () => null,
      captureScreenshot: async () => ({ ok: true, result: { kind: "cancel", reason: "user" } }),
      cancelScreenshot: async () => {},
      captureVideoFrames: async () => [],
      getLiveStatus: () => ({
        state: "idle",
        reconnecting: false,
        muted: false,
        outputMuted: false,
        textToolRecords: []
      }),
      subscribeLiveStatus: () => () => {},
      sendLiveAction: async () => null
    });

    try {
      setLocationUrl("https://www.bilibili.com/side-panel.html");
      switchTo(v1, false);
      uiRenderer.ensureUiReady({ forceRecreate: true });

      const chat = await lazyChat.ensureReaderChatTab();
      await chat.ensureChatTabActivated();
      const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
      const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
      const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

      batchBtn.click();
      popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );

      await vi.waitFor(() => {
        expect(bar.dataset.state).toBe("completed");
      });

      const allSummaries = await conversationStorage.listConversationSummaries(storageLocal);
      const v1Summary = allSummaries.find((s) => s.contextKey === "video:BV1rce0000001|901");
      expect(v1Summary).toBeDefined();

      const v1NewerConvId = parseConversationId("conv-rce-newer-v1")!;
      await conversationStorage.saveConversationEntry(
        {
          id: v1NewerConvId,
          kind: "chat",
          title: "第一集更新会话",
          contextKey: "video:BV1rce0000001|901",
          contextTitle: v1.title,
          contextUrl: v1.url,
          isVideoContext: true,
          createdAt: 9999999999999,
          updatedAt: 9999999999999,
          contextRef: {
            site: "bilibili",
            bvid: v1.bvid,
            cid: v1.cid,
            pageIndex: 1,
            title: v1.title,
            url: v1.url
          },
          messages: [
            { role: "user", content: "追问" },
            { role: "assistant", content: "更新回答" }
          ]
        },
        { storage: storageLocal }
      );

      bar.querySelectorAll<HTMLButtonElement>(".chat-batch-summary-item")[0]!.click();

      notifyReaderPresenter({ kind: "subtitle-ready" });
      contentEventBus.emit("clip:switch-settled", { url: v2.url, signature: v2.signature });
      await new Promise((resolve) => setTimeout(resolve, 160));

      switchTo(v1, true);
      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe(v1Summary!.id);
      });
    } finally {
      unregisterBridge();
      delete document.documentElement.dataset.biliscriptSidePanel;
    }
  });
});
