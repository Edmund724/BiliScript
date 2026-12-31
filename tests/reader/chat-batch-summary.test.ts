// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConversationId } from "@biliscript/core/shared/brand";
import type { DanmakuDigest } from "@biliscript/core/shared/video-dto";
import type { OrdinaryConversation } from "@biliscript/reader/chat/conversation-types";
import type { SidePanelBridgeRuntime } from "../../apps/extension/src/shared/side-panel-runtime-hooks.js";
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
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
let lazyChat: typeof import("../../apps/extension/src/reader/chat/lazy-tab.js");
let contentEventBus: typeof import("../../apps/extension/src/shared/content-event-bus.js").contentEventBus;
let readerBus: typeof import("../../apps/extension/src/reader/event-bus.js");
let conversationStorage: typeof import("../../apps/extension/src/chat/conversation-storage.js");
let storeClient: typeof import("../../apps/extension/src/subtitle/store-client.js");
let idbStore: SubtitleIdbStore;
let storageLocal: ChromeHostStorageArea;
let sentTurns: Array<{ prompt: string; bvid: string; cid: string; transcript: string }> = [];

function createMockSidePanelBridge(
  overrides: Partial<SidePanelBridgeRuntime> & Pick<SidePanelBridgeRuntime, "tabId" | "getVideoUrl">
): SidePanelBridgeRuntime {
  return {
    getPlaybackState: () => ({
      currentTime: 0,
      duration: 120,
      paused: false,
      playbackRate: 1,
      loopRange: null
    }),
    subscribePlayback: () => () => {},
    sendPlayerCommand: async () => null,
    canAdvanceToNextVideo: async () => false,
    advanceToNextVideo: async () => ({ triggered: false, reason: "no-next-button" }),
    navigateVideoTab: async () => true,
    setAutoAsrSuppressed: async () => {},
    fetchSubtitles: async () => null,
    cancelAsr: async () => false,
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
    sendLiveAction: async () => null,
    ...overrides
  };
}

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
    "ensure-offscreen": () => ({ ok: true, ensured: true }),
    "subtitle-cache": () => ({ handled: false })
  });
  chromeStub.runtime.connect = vi.fn(() => {
    const listeners = new Set<(msg: unknown) => void>();
    const port = {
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
        addListener: (fn: (msg: unknown) => void) => listeners.add(fn),
        removeListener: (fn: (msg: unknown) => void) => listeners.delete(fn)
      },
      onDisconnect: { addListener: () => {}, removeListener: () => {} }
    };
    queueMicrotask(() => listeners.forEach((fn) => fn({ __offscreenAck: true })));
    return port;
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
  state = (await import("@biliscript/reader/state/page-state")).state as TestState;
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
  lazyChat = await import("../../apps/extension/src/reader/chat/lazy-tab.js");
  contentEventBus = (await import("../../apps/extension/src/shared/content-event-bus.js")).contentEventBus;
  readerBus = await import("../../apps/extension/src/reader/event-bus.js");

  state.settings.playerAiQuickPrompt = "全局默认一键总结词";
  state.settings.summaryIncludeDanmaku = true;
  state.settings.summaryIncludeComments = false;
  state.clip.contentKind = "bangumi";
  uiRenderer.ensureUiReady({ forceRecreate: true });
  installFakeStreamingChromeHost();
});

afterEach(() => {
  storeClient?.resetSubtitleStoreClientForTests();
  vi.restoreAllMocks();
});

describe("非普通投稿的播放器顺序批量总结（#230/#232/#233）", () => {
  it("页内覆盖模式：配置浮层临时提示词不污染全局设置、保留未发送草稿不弹确认框、异步切集并持久化会话与弹幕快照", async () => {
    const { videoEl, nextBtn } = createPlayerHostDom();
    let playing = true;
    Object.defineProperty(videoEl, "paused", { get: () => !playing });
    vi.spyOn(videoEl, "pause").mockImplementation(() => { playing = false; });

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
    let playingBeforeSwitch = true;
    let switchingStatus = "";
    nextBtn.addEventListener("click", () => {
      nextClickCount += 1;
      playingBeforeSwitch = playing;
      playing = true;
      videoEl.dispatchEvent(new Event("play"));
      switchingStatus = bar.querySelector('[role="status"]')?.textContent?.trim() ?? "";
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

    const chatInput = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    chatInput.value = "用户未发送草稿";

    const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
    const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
    const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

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
    expect(switchingStatus).toBe("已完成 1 · 切换下一集");
    expect(playingBeforeSwitch).toBe(false);
    expect(playing).toBe(false);
    playing = true;
    videoEl.dispatchEvent(new Event("play"));
    expect(playing).toBe(true);
    expect(document.getElementById("biliscript-host-confirm-portal")).toBeNull();
    expect(chatInput.value).toBe("用户未发送草稿");
    expect(sentTurns.map((turn) => [turn.bvid, turn.cid, turn.prompt])).toEqual([
      ["BV1batch00001", "101", "当次临时批量总结词"],
      ["BV1batch00002", "102", "当次临时批量总结词"]
    ]);
    expect(bar.textContent).toContain("已完成至截止视频");
    expect(bar.textContent).toContain("成功 2 · 跳过 0 · 失败 0");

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
    const firstConv = convByBvid.get("BV1batch00001");
    expect(firstConv && firstConv.kind === "chat" ? firstConv.messages[1] : null).toMatchObject({
      role: "assistant",
      turnKind: "player-ai"
    });
  });

  it("默认策略下普通已完成对话与手动中断的总结对话都会重新生成，而非按已有总结跳过", async () => {
    const { nextBtn } = createPlayerHostDom();
    const video1Url = "https://www.bilibili.com/video/BV1batch00001/?biliscript_reader=1";
    const video2Url = "https://www.bilibili.com/video/BV1batch00002/?biliscript_reader=1";

    await conversationStorage.saveConversationEntry(
      {
        id: parseConversationId("conv-ordinary-v1")!,
        kind: "chat",
        title: "普通对话（第一集）",
        contextKey: "video:BV1batch00001|101",
        contextTitle: "合集第一集",
        contextUrl: video1Url,
        isVideoContext: true,
        createdAt: 1000,
        updatedAt: 1000,
        contextRef: {
          site: "bilibili",
          bvid: "BV1batch00001",
          cid: "101",
          pageIndex: 1,
          title: "合集第一集",
          url: video1Url
        },
        messages: [
          { role: "user", content: "这个视频讲了什么？" },
          { role: "assistant", content: "这是普通问答回答" }
        ]
      },
      { storage: storageLocal }
    );
    await conversationStorage.saveConversationEntry(
      {
        id: parseConversationId("conv-interrupted-v2")!,
        kind: "chat",
        title: "中断的总结（第二集）",
        contextKey: "video:BV1batch00002|102",
        contextTitle: "合集第二集",
        contextUrl: video2Url,
        isVideoContext: true,
        createdAt: 1000,
        updatedAt: 1000,
        contextRef: {
          site: "bilibili",
          bvid: "BV1batch00002",
          cid: "102",
          pageIndex: 1,
          title: "合集第二集",
          url: video2Url
        },
        messages: [
          { role: "user", content: "当次临时批量总结词" },
          { role: "assistant", content: "只生成了一半", stopped: true, turnKind: "player-ai" }
        ]
      },
      { storage: storageLocal }
    );

    setLocationUrl(video1Url);
    state.clip.site = "bilibili";
    state.clip.bvid = "BV1batch00001";
    state.clip.cid = "101";
    state.clip.pageIndex = 1;
    state.clip.title = "合集第一集";
    state.clip.currentClipSignature = "BV1batch00001|1";
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 20, content: "第一集字幕内容" }];

    nextBtn.addEventListener("click", () => {
      scheduleAsyncClipSwitch({
        nextUrl: video2Url,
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

    batchBtn.click();
    popover.querySelector<HTMLInputElement>('[data-batch-field="stopBvid"]')!.value = "BV1batch00002";
    popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    await vi.waitFor(() => {
      expect(bar.dataset.state).toBe("completed");
    });

    expect(sentTurns.map((turn) => turn.bvid)).toEqual(["BV1batch00001", "BV1batch00002"]);
    expect(bar.textContent).toContain("成功 2 · 跳过 0 · 失败 0");
    const summaries = await conversationStorage.listConversationSummaries(storageLocal);
    const latestFor = (bvid: string) =>
      summaries.find((item) => item.kind === "chat" && item.contextRef?.bvid === bvid);
    expect(latestFor("BV1batch00001")?.id).not.toBe("conv-ordinary-v1");
    expect(latestFor("BV1batch00002")?.id).not.toBe("conv-interrupted-v2");
  });

  it("覆盖在新总结写入后替换纯总结，保留普通对话和带追问的总结", async () => {
    createPlayerHostDom();
    const videoUrl = "https://www.bilibili.com/video/BV1batch00001/?biliscript_reader=1";
    const contextRef = {
      site: "bilibili" as const,
      bvid: "BV1batch00001",
      cid: "101",
      pageIndex: 1,
      title: "合集第一集",
      url: videoUrl
    };
    const saveConversation = (
      id: string,
      title: string,
      messages: OrdinaryConversation["messages"]
    ) =>
      conversationStorage.saveConversationEntry(
        {
          id: parseConversationId(id)!,
          kind: "chat",
          title,
          contextKey: "video:BV1batch00001|101",
          contextTitle: "合集第一集",
          contextUrl: videoUrl,
          isVideoContext: true,
          createdAt: 1000,
          updatedAt: 1000,
          contextRef,
          messages
        },
        { storage: storageLocal }
      );
    await saveConversation("conv-old-summary", "旧总结", [
      { role: "user", content: "总结" },
      { role: "assistant", content: "旧总结内容", turnKind: "player-ai" }
    ]);
    await saveConversation("conv-old-partial", "旧中断总结", [
      { role: "user", content: "总结" },
      { role: "assistant", content: "半截", stopped: true, turnKind: "player-ai" }
    ]);
    await saveConversation("conv-follow-up", "追问", [
      { role: "user", content: "总结" },
      { role: "assistant", content: "旧总结内容", turnKind: "player-ai" },
      { role: "user", content: "能举个例子吗？" },
      { role: "assistant", content: "例子" }
    ]);
    await saveConversation("conv-normal", "普通对话", [
      { role: "user", content: "问题" },
      { role: "assistant", content: "普通回答" }
    ]);

    setLocationUrl(videoUrl);
    state.clip.site = "bilibili";
    state.clip.bvid = "BV1batch00001";
    state.clip.cid = "101";
    state.clip.pageIndex = 1;
    state.clip.title = "合集第一集";
    state.clip.currentClipSignature = "BV1batch00001|1";
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 20, content: "第一集字幕内容" }];

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
    const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
    const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

    batchBtn.click();
    popover.querySelector<HTMLSelectElement>('[data-batch-field="existingSummaryPolicy"]')!.value =
      "overwrite";
    popover.querySelector<HTMLInputElement>('[data-batch-field="stopBvid"]')!.value = "BV1batch00001";
    popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    await vi.waitFor(() => {
      expect(bar.dataset.state).toBe("completed");
    });

    expect(sentTurns.map((turn) => turn.bvid)).toEqual(["BV1batch00001"]);
    expect(bar.textContent).toContain("成功 1 · 跳过 0 · 失败 0");
    const summaries = await conversationStorage.listConversationSummaries(storageLocal);
    const summaryIds = summaries.map((item) => item.id);
    expect(summaryIds).toContain("conv-normal");
    expect(summaryIds).toContain("conv-follow-up");
    expect(summaryIds).not.toContain("conv-old-summary");
    expect(summaryIds).not.toContain("conv-old-partial");
    expect(summaries).toHaveLength(3);
  });

  it("原生侧边栏宿主：经桥接后台静默连跑并同步自动 ASR 抑制、热切迁移快照不含批量态，关闭事件立即中止复位", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    const { captureReaderMigrationSnapshot } = await import(
      "../../apps/extension/src/reader/window/side-panel-migration.js"
    );
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const originalHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");
    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => {});

    let activeVideoUrl = "https://www.bilibili.com/video/BV1sp0000001/?p=1";
    const remoteSuppressedCalls: boolean[] = [];
    const playback = { currentTime: 0, duration: 120, paused: false, playbackRate: 1, loopRange: null };
    const playbackListeners = new Set<Parameters<SidePanelBridgeRuntime["subscribePlayback"]>[0]>();
    const autoplay = () => {
      playback.paused = false;
      playbackListeners.forEach((listener) => listener(playback));
    };
    let pausedBeforeSwitch = false;
    let advanceCalls = 0;

    const unregisterBridge = registerSidePanelBridgeRuntime(
      createMockSidePanelBridge({
        tabId: 501,
        getVideoUrl: () => activeVideoUrl,
        getPlaybackState: () => playback,
        subscribePlayback: (listener) => {
          playbackListeners.add(listener);
          return () => playbackListeners.delete(listener);
        },
        sendPlayerCommand: async ({ command }) => {
          playback.paused = command === "pause";
          return playback;
        },
        canAdvanceToNextVideo: async () => advanceCalls === 0,
        advanceToNextVideo: async () => {
          if (advanceCalls > 0) {
            return { triggered: false, reason: "no-next-button" };
          }
          advanceCalls += 1;
          pausedBeforeSwitch = playback.paused;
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
          autoplay();
          return { triggered: true };
        },
        setAutoAsrSuppressed: async (suppressed: boolean) => {
          remoteSuppressedCalls.push(suppressed);
        }
      })
    );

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

      expect(advanceCalls).toBe(1);
      expect(pausedBeforeSwitch).toBe(true);
      expect(playback.paused).toBe(true);
      autoplay();
      expect(playback.paused).toBe(false);
      expect(remoteSuppressedCalls).toEqual([true, false]);
      expect(readerBus.isAutoAsrOnOpenSuppressed()).toBe(false);
      expect(sentTurns.map((turn) => turn.bvid)).toEqual(["BV1sp0000002"]);
      expect(focusSpy).not.toHaveBeenCalled();

      const migration = captureReaderMigrationSnapshot() as unknown as Record<string, unknown>;
      expect(migration).not.toHaveProperty("batch");
      expect(migration).not.toHaveProperty("batchSummary");

      state.clip.subtitleFetchState = "loading";
      state.clip.subtitleBody = [];
      batchBtn.click();
      popover.querySelector<HTMLInputElement>('[data-batch-field="skipNoSubtitle"]')!.checked = true;
      popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );
      expect(bar.dataset.state).toBe("running");
      expect(playback.paused).toBe(true);

      contentEventBus.emit("side-panel:state-changed", { open: false });
      autoplay();
      expect(playback.paused).toBe(false);
      expect(bar.hidden).toBe(true);
      expect(bar.dataset.state).toBe("idle");
      expect(readerBus.isAutoAsrOnOpenSuppressed()).toBe(false);
      expect(remoteSuppressedCalls).toEqual([true, false, true, false]);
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

  it("原生侧边栏汇总清单点击接线：跨视频调用 navigateVideoTab 并精准定位对应对话，点击当前视频原地打开不刷新", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    const { chatSessionState } = await import("@biliscript/reader/chat/chat-state");
    document.documentElement.dataset.biliscriptSidePanel = "1";

    const videos = [
      {
        url: "https://www.bilibili.com/video/BV1rev0000001/?p=1",
        bvid: "BV1rev0000001",
        cid: "701",
        pageIndex: 1,
        title: "已有总结第一集",
        signature: "BV1rev0000001|1",
        subtitleContent: "第一集字幕"
      },
      {
        url: "https://www.bilibili.com/video/BV1rev0000002/?p=1",
        bvid: "BV1rev0000002",
        cid: "702",
        pageIndex: 1,
        title: "新总结第二集",
        signature: "BV1rev0000002|1",
        subtitleContent: "第二集字幕"
      }
    ];

    const existingConvId = parseConversationId("conv-existing-v1")!;
    await conversationStorage.saveConversationEntry(
      {
        id: existingConvId,
        kind: "chat",
        title: "已有总结（第一集）",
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
          { role: "assistant", content: "这是第一集既有历史总结内容", turnKind: "player-ai" }
        ]
      },
      { storage: storageLocal }
    );

    let activeVideoUrl = videos[0]!.url;
    let cursor = 0;
    const navigatedUrls: string[] = [];
    const applyVideo = (spec: (typeof videos)[number], emitSwitch: boolean) => {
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
      state.clip.subtitleBody = [{ from: 0, to: 15, content: spec.subtitleContent }];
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

    const unregisterBridge = registerSidePanelBridgeRuntime(
      createMockSidePanelBridge({
        tabId: 601,
        getVideoUrl: () => activeVideoUrl,
        canAdvanceToNextVideo: async () => cursor + 1 < videos.length,
        advanceToNextVideo: async () => {
          if (cursor + 1 >= videos.length) {
            return { triggered: false, reason: "no-next-button" };
          }
          cursor += 1;
          applyVideo(videos[cursor]!, true);
          return { triggered: true };
        },
        navigateVideoTab: async (url: string) => {
          navigatedUrls.push(url);
          const target = videos.find((v) => v.url === url);
          if (target) {
            setTimeout(() => applyVideo(target, true), 0);
          }
          return true;
        }
      })
    );

    try {
      const panelHref = "https://www.bilibili.com/side-panel.html";
      setLocationUrl(panelHref);
      applyVideo(videos[0]!, false);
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

      const summaryItems = () => bar.querySelectorAll<HTMLButtonElement>(".chat-batch-summary-item");
      expect(summaryItems()).toHaveLength(2);

      summaryItems()[0]!.click();
      expect(navigatedUrls).toEqual([videos[0]!.url]);
      expect(location.href).toBe(panelHref);
      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe(existingConvId);
      });
      expect(bar.hidden).toBe(false);

      document.getElementById(ids.readingChatNewBtn)?.click();
      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe("");
      });
      summaryItems()[0]!.click();
      await vi.waitFor(() => {
        expect(chatSessionState.currentConversationId).toBe(existingConvId);
      });
      expect(navigatedUrls).toEqual([videos[0]!.url]);
    } finally {
      unregisterBridge();
      delete document.documentElement.dataset.biliscriptSidePanel;
    }
  });
});
