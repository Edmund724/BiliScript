// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it("原生侧栏无法控制网页切集时不挂载批量总结入口与配置浮层", () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    try {
      uiRenderer.ensureUiReady({ forceRecreate: true });
      expect(document.getElementById(ids.readingChatBatchBtn)).toBeNull();
      expect(document.getElementById(ids.readingChatBatchPopover)).toBeNull();
    } finally {
      delete document.documentElement.dataset.biliscriptSidePanel;
    }
  });

  it("YouTube 页面因站点能力门控不挂载批量总结顶栏入口与配置浮层", () => {
    state.clip.site = "youtube";
    uiRenderer.ensureUiReady({ forceRecreate: true });

    expect(document.getElementById(ids.readingChatBatchBtn)).toBeNull();
    expect(document.getElementById(ids.readingChatBatchPopover)).toBeNull();
  });
});
