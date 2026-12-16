// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConversationId } from "@biliscript/core/shared/brand";
import type { DanmakuDigest } from "@biliscript/core/shared/video-dto";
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

describe("桌面端 AI 对话批量总结端到端接线验证（#230/#232/#233）", () => {
  it("页内覆盖模式：配置浮层临时提示词不污染全局设置、保留未发送草稿不弹确认框、异步切集并持久化会话与弹幕快照", async () => {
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
    let switchingStatus = "";
    nextBtn.addEventListener("click", () => {
      nextClickCount += 1;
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
    popover.querySelector<HTMLButtonElement>('[data-batch-advance-mode="auto"]')!.click();
    expect(state.settings.batchSummaryAdvanceMode).toBe("auto");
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
    expect(pauseSpy).not.toHaveBeenCalled();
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
  });

  it("原生侧边栏宿主：经桥接后台静默连跑并同步自动 ASR 抑制、热切迁移快照不含批量态，关闭事件立即中止复位", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    const { captureReaderMigrationSnapshot } = await import(
      "../../apps/extension/src/reader/side-panel-migration.js"
    );
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const originalHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");
    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => {});

    let activeVideoUrl = "https://www.bilibili.com/video/BV1sp0000001/?p=1";
    const remoteSuppressedCalls: boolean[] = [];
    let advanceCalls = 0;

    const unregisterBridge = registerSidePanelBridgeRuntime(
      createMockSidePanelBridge({
        tabId: 501,
        getVideoUrl: () => activeVideoUrl,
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
      popover.querySelector<HTMLButtonElement>('[data-batch-advance-mode="auto"]')!.click();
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
      expect(focusSpy).not.toHaveBeenCalled();

      const migration = captureReaderMigrationSnapshot() as unknown as Record<string, unknown>;
      expect(migration).not.toHaveProperty("batch");
      expect(migration).not.toHaveProperty("batchSummary");

      state.clip.subtitleFetchState = "loading";
      state.clip.subtitleBody = [];
      batchBtn.click();
      popover.querySelector<HTMLButtonElement>('[data-batch-advance-mode="auto"]')!.click();
      popover.querySelector<HTMLInputElement>('[data-batch-field="skipNoSubtitle"]')!.checked = true;
      popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true })
      );
      expect(bar.dataset.state).toBe("running");

      contentEventBus.emit("side-panel:state-changed", { open: false });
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
      popover.querySelector<HTMLButtonElement>('[data-batch-advance-mode="auto"]')!.click();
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

  it("默认手动切换模式：命中已有历史总结自动打开会话视图并停留等待，外部切集后自动总结下一集且持久化记住切换方式", async () => {
    const { chatSessionState } = await import("@biliscript/reader/chat/chat-state");
    const { nextBtn } = createPlayerHostDom();
    const nextClickSpy = vi.fn();
    nextBtn.addEventListener("click", nextClickSpy);

    const savedPatches: Array<Record<string, unknown>> = [];
    const chromeStub = window.chrome as unknown as {
      runtime: {
        sendMessage: (
          msg: { type?: string; settings?: Record<string, unknown> },
          cb?: (res: unknown) => void
        ) => unknown;
      };
    };
    const origSendMessage = chromeStub.runtime.sendMessage;
    chromeStub.runtime.sendMessage = vi.fn(
      (msg: { type?: string; settings?: Record<string, unknown> }, cb?: (res: unknown) => void) => {
        if (msg?.type === "save-settings" && msg.settings) {
          savedPatches.push(msg.settings);
        }
        return origSendMessage(msg, cb);
      }
    );

    const v1Url = "https://www.bilibili.com/video/BV1man0000001/?biliscript_reader=1";
    const existingConvId = parseConversationId("conv-manual-existing-v1")!;
    await conversationStorage.saveConversationEntry(
      {
        id: existingConvId,
        kind: "chat",
        title: "手动模式已有总结（第一集）",
        contextKey: "video:BV1man0000001|801",
        contextTitle: "第一集",
        contextUrl: v1Url,
        isVideoContext: true,
        createdAt: 1000,
        updatedAt: 1000,
        contextRef: {
          site: "bilibili",
          bvid: "BV1man0000001",
          cid: "801",
          pageIndex: 1,
          title: "第一集",
          url: v1Url
        },
        messages: [
          { role: "user", content: "总结第一集" },
          { role: "assistant", content: "这是第一集已有总结" }
        ]
      },
      { storage: storageLocal }
    );

    setLocationUrl(v1Url);
    state.clip.site = "bilibili";
    state.clip.bvid = "BV1man0000001";
    state.clip.cid = "801";
    state.clip.pageIndex = 1;
    state.clip.title = "第一集";
    state.clip.currentClipSignature = "BV1man0000001|1";
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 15, content: "第一集字幕" }];

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
    const popover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
    const bar = document.getElementById(ids.readingChatBatchBar) as HTMLElement;

    batchBtn.click();
    const manualBtn = popover.querySelector<HTMLButtonElement>('[data-batch-advance-mode="manual"]')!;
    const autoBtn = popover.querySelector<HTMLButtonElement>('[data-batch-advance-mode="auto"]')!;
    expect(manualBtn.getAttribute("aria-checked")).toBe("true");
    expect(autoBtn.getAttribute("aria-checked")).toBe("false");

    autoBtn.click();
    expect(savedPatches).toContainEqual({ batchSummaryAdvanceMode: "auto" });
    manualBtn.click();
    expect(savedPatches).toContainEqual({ batchSummaryAdvanceMode: "manual" });

    popover.querySelector<HTMLFormElement>(".chat-batch-form")!.dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true })
    );

    await vi.waitFor(() => {
      expect(bar.dataset.stage).toBe("waiting-next");
      expect(chatSessionState.currentConversationId).toBe(existingConvId);
    });
    expect(nextClickSpy).not.toHaveBeenCalled();
    expect(sentTurns).toEqual([]);
    expect(bar.textContent).toContain("等待切换");
    expect(bar.textContent).not.toContain("第一集");

    scheduleAsyncClipSwitch({
      nextUrl: "https://www.bilibili.com/video/BV1man0000002/?biliscript_reader=1",
      nextSignature: "BV1man0000002|1",
      bvid: "BV1man0000002",
      cid: "802",
      pageIndex: 1,
      title: "第二集",
      subtitleContent: "第二集字幕"
    });

    await vi.waitFor(() => {
      expect(sentTurns.map((t) => t.bvid)).toEqual(["BV1man0000002"]);
      expect(bar.dataset.stage).toBe("waiting-next");
      expect(bar.querySelector('[role="status"]')?.textContent?.trim()).toBe("已完成 1 · 等待切换");
      expect(bar.textContent).not.toContain("第二集");
    });
    expect(nextClickSpy).not.toHaveBeenCalled();
  });
});
