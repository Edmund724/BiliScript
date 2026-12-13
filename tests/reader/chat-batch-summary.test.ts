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
let conversationStorage: typeof import("../../apps/extension/src/chat/conversation-storage.js");
let storeClient: typeof import("../../apps/extension/src/subtitle/store-client.js");
let idbStore: SubtitleIdbStore;
let storageLocal: ChromeHostStorageArea;
let sentPrompts: string[] = [];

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
      postMessage: vi.fn((payload: { prompt?: string }) => {
        sentPrompts.push(String(payload.prompt || ""));
        queueMicrotask(() => {
          listeners.forEach((fn) => fn({ type: "token", data: `已完成总结：${state.clip.title}（00:12）` }));
          listeners.forEach((fn) => fn({ type: "done" }));
        });
      }),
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
  sentPrompts = [];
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
  it("打开配置浮层改写当次提示词不污染全局设置，自动总结、持久化弹幕快照并点击播放器下一集连播至截止 BV", async () => {
    const playerHost = document.createElement("div");
    playerHost.className = "bpx-player-container";
    playerHost.innerHTML = `
      <video></video>
      <div class="bpx-player-control-wrap">
        <button type="button" class="bpx-player-ctrl-next" aria-label="下一个"></button>
      </div>
    `;
    document.body.appendChild(playerHost);
    const videoEl = playerHost.querySelector("video") as HTMLVideoElement;
    const pauseSpy = vi.spyOn(videoEl, "pause").mockImplementation(() => {});
    const nextBtn = playerHost.querySelector<HTMLButtonElement>(".bpx-player-ctrl-next")!;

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
      setLocationUrl("https://www.bilibili.com/video/BV1batch00002/?biliscript_reader=1");
      state.clip.bvid = "BV1batch00002";
      state.clip.cid = "102";
      state.clip.pageIndex = 1;
      state.clip.title = "合集第二集";
      state.clip.currentClipSignature = "BV1batch00002|1";
      state.clip.subtitleFetchState = "ready";
      state.clip.subtitleBody = [{ from: 0, to: 25, content: "第二集字幕内容" }];
      contentEventBus.emit("host:url-change", { url: location.href });
      contentEventBus.emit("clip:switch-settled", {
        url: location.href,
        signature: "BV1batch00002|1"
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
    expect(sentPrompts).toEqual(["当次临时批量总结词", "当次临时批量总结词"]);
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
});
