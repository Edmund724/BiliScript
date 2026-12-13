import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrdinaryConversation } from "@biliscript/core/ai/conversation-types";
import type { ConversationId } from "@biliscript/core/shared/brand";
import type { DanmakuDigest } from "@biliscript/core/shared/video-dto";
import {
  applyConversationSyncSignal,
  createChatTabDomain,
  type ChatTabDomain
} from "../../apps/extension/src/chat/tab-domain.js";
import {
  getTabClientId,
  saveConversationEntry
} from "../../apps/extension/src/chat/conversation-storage.js";
import { toConversationSummaryItem } from "@biliscript/core/ai/conversation-types";
import { createChatNoteDraftDrawer } from "../../apps/extension/src/reader/chat-note-draft-drawer.js";
import { createChatLiveTextRecords } from "../../apps/extension/src/reader/chat-live-text-records.js";
import { saveVideoNoteDraft } from "../../apps/extension/src/notes/note-draft-store.js";
import { createSubtitleIdbStore, type SubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import {
  applyProviderPrefs,
  chatSessionState,
  resetChatSessionStateForTests
} from "@biliscript/reader/chat/chat-state";
import { mountChatPanel } from "@biliscript/reader/chat/panel";
import type { ReaderHost, ReaderSnapshot, RuntimeCapabilities } from "@biliscript/reader/host/contracts";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { clipState, state } from "@biliscript/reader/core/state";
import { readerTimestamps } from "@biliscript/reader/chat/timestamps";
import { linkifyAssistantTimestamps } from "@biliscript/reader/ui/timestamp-nav";
import { createDanmakuDigestCache } from "@biliscript/core/shared/danmaku-digest";
import { createDisposableContext } from "@biliscript/core/shared/typed-event-bus";
import { createExtensionStoragePort } from "../../apps/extension/src/host-adapters/storage-port.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { createMemoryStorageArea } from "../helpers/memory-storage-area.js";

function setupConfiguredProviders(): void {
  applyProviderPrefs({
    providers: [{ id: "p1", name: "Test", model: "m1", models: ["m1"], enabled: true }],
    aiPrefs: { aiSystemPrompt: "" },
    aiThinkingLevel: "default",
    webSearchEnabled: false
  });
}

function clearClipState(): void {
  clipState.setSite("bilibili");
  clipState.setBvid("");
  clipState.setCid("");
  clipState.setSubtitleBody([]);
  clipState.setDanmakuDigest(null);
  clipState.setDanmakuStatus("empty");
  clipState.setDanmakuNotice("");
}

const VIDEO_A_URL = "https://www.bilibili.com/video/BV1hover00001/";
const VIDEO_B_URL = "https://www.bilibili.com/video/BV1hover00002/";

const VIDEO_A_DIGEST: DanmakuDigest = {
  upItems: [{ timeSec: 72, content: "UP 勘误：表格单位应为 ms", count: 1, weight: 9, isUp: true }],
  featuredItems: [
    { timeSec: 75, content: "这里公式少了个系数 2", count: 6, weight: 10, isUp: false },
    { timeSec: 78, content: "实测改完就通了", count: 2, weight: 8, isUp: false }
  ],
  sampledSegments: 1,
  totalSegments: 1,
  totalRawCount: 9
};

const VIDEO_B_DIGEST: DanmakuDigest = {
  upItems: [{ timeSec: 74, content: "视频 B 的 UP 弹幕不应串入视频 A", count: 1, weight: 10, isUp: true }],
  featuredItems: [],
  sampledSegments: 1,
  totalSegments: 1,
  totalRawCount: 1
};

function createChatAndViewsDom() {
  const root = document.createElement("div");
  root.id = "biliscript-reading-view";
  root.innerHTML = `
    <section class="biliscript-reading-chat">
      <div class="chat-live-tool-records"></div>
      <div class="chat-messages"></div>
      <textarea class="chat-input"></textarea>
      <section class="chat-note-draft-drawer" hidden>
        <div class="chat-note-draft-head">
          <button type="button" class="draft-back"></button>
          <span class="draft-count"></span>
          <button type="button" class="draft-preview-tab is-active" aria-selected="true">预览</button>
          <button type="button" class="draft-edit-tab" aria-selected="false">编辑</button>
        </div>
        <div class="chat-note-draft-preview markdown-body"></div>
        <textarea class="chat-note-draft-editor" hidden></textarea>
        <button type="button" class="draft-clear" disabled></button>
        <button type="button" class="draft-copy" disabled></button>
        <button type="button" class="draft-export" disabled></button>
      </section>
      <button type="button" class="draft-trigger" hidden><span class="draft-badge" hidden></span></button>
      <button type="button" class="more-btn"></button>
      <button type="button" class="more-draft-btn"></button>
    </section>
  `;
  document.body.appendChild(root);
  return {
    root,
    chatRoot: root.querySelector<HTMLElement>(".biliscript-reading-chat")!,
    liveRecords: root.querySelector<HTMLElement>(".chat-live-tool-records")!,
    messages: root.querySelector<HTMLElement>(".chat-messages")!,
    input: root.querySelector<HTMLTextAreaElement>(".chat-input")!,
    drawerEls: {
      triggerBtn: root.querySelector<HTMLButtonElement>(".draft-trigger")!,
      triggerBadge: root.querySelector<HTMLElement>(".draft-badge")!,
      moreBtn: root.querySelector<HTMLButtonElement>(".more-btn")!,
      moreNoteDraftBtn: root.querySelector<HTMLButtonElement>(".more-draft-btn")!,
      drawer: root.querySelector<HTMLElement>(".chat-note-draft-drawer")!,
      backBtn: root.querySelector<HTMLButtonElement>(".draft-back")!,
      countEl: root.querySelector<HTMLElement>(".draft-count")!,
      previewModeBtn: root.querySelector<HTMLButtonElement>(".draft-preview-tab")!,
      editModeBtn: root.querySelector<HTMLButtonElement>(".draft-edit-tab")!,
      previewEl: root.querySelector<HTMLElement>(".chat-note-draft-preview")!,
      editorEl: root.querySelector<HTMLTextAreaElement>(".chat-note-draft-editor")!,
      clearBtn: root.querySelector<HTMLButtonElement>(".draft-clear")!,
      copyBtn: root.querySelector<HTMLButtonElement>(".draft-copy")!,
      exportBtn: root.querySelector<HTMLButtonElement>(".draft-export")!
    }
  };
}

function createTestDomain(
  dom: ReturnType<typeof createChatAndViewsDom>,
  options: {
    storage: ReturnType<typeof createMemoryStorageArea>;
    tabUrl: string;
    bvid: string;
    cid: string;
    title: string;
    subtitleBody: Array<{ from: number; to: number; content: string }>;
    summaryIncludeDanmaku: boolean;
    clipDanmakuDigest?: DanmakuDigest | null;
    replyText?: string;
  }
): { domain: ChatTabDomain; ensureCommunitySignals: ReturnType<typeof vi.fn> } {
  const ensureCommunitySignals = vi.fn(async () => ({
    hotComments: { comments: [], status: "empty" as const },
    danmaku: { digest: null, status: "empty" as const }
  }));
  const domain = createChatTabDomain({
    messages: dom.messages,
    input: dom.input,
    ui: {
      setStreamingUiState: () => {},
      messagesNotice: { show: () => {}, clear: () => {} },
      inputNotice: { show: () => {}, clear: () => {} },
      hideHistoryPopover: () => {},
      removeCenteredState: () => {},
      removeSuggestions: () => {},
      autosizeInput: () => {}
    },
    view: {
      hasSelectableModels: () => true,
      getSetupStateHtml: () => "",
      getInputImageCount: () => 0,
      clearInputImages: () => {},
      suggestions: { refresh: () => {}, clear: () => {}, reset: () => {} },
      resetScrollFollow: () => {},
      prepareForNewConversation: () => {},
      seekReadingTarget: (seconds) => seconds
    },
    onConversationChanged: () => {},
    onContextNotice: () => {},
    renderHistoryList: () => {},
    storage: options.storage,
    clip: () => ({
      site: "bilibili",
      bvid: options.bvid,
      cid: options.cid,
      title: options.title,
      subtitleBody: options.subtitleBody,
      danmakuDigest: options.clipDanmakuDigest ?? null
    }),
    settings: () => ({ summaryIncludeDanmaku: options.summaryIncludeDanmaku }),
    fetchContext: async () => ({
      kind: "payload",
      tabUrl: options.tabUrl,
      payload: {
        site: "bilibili",
        bvid: options.bvid,
        cid: options.cid,
        url: options.tabUrl,
        title: options.title,
        subtitleBody: options.subtitleBody,
        summaryIncludeDanmaku: options.summaryIncludeDanmaku,
        danmakuDigest: options.summaryIncludeDanmaku ? (options.clipDanmakuDigest ?? null) : null,
        danmakuStatus: options.summaryIncludeDanmaku && options.clipDanmakuDigest ? "present" : "empty",
        isVideoContext: true,
        signature: `${options.bvid}|${options.cid}|${options.summaryIncludeDanmaku ? "1" : "0"}`
      }
    }),
    isSessionClosed: () => false,
    isReaderTranscribing: () => false,
    asrNotice: null,
    pageBvid: () => options.bvid,
    startSubtitleFetch: async () => true,
    subscribeStatusPhase: () => () => {},
    getProviderId: () => "p1",
    getSelectedModel: () => "m1",
    connectPort: () => {
      const listeners: Array<(message: unknown) => void> = [];
      return {
        name: "test-chat-port",
        postMessage: (msg: unknown) => {
          const action = (msg as { action?: string } | null)?.action;
          if (action !== "chat" || !options.replyText) {
            return;
          }
          queueMicrotask(() => {
            listeners.forEach((fn) => fn({ type: "token", data: options.replyText }));
            listeners.forEach((fn) => fn({ type: "done" }));
          });
        },
        disconnect: () => {},
        onMessage: {
          addListener: (fn) => {
            listeners.push(fn);
          }
        },
        onDisconnect: { addListener: () => {} }
      };
    },
    ensureCommunitySignals
  });
  return { domain, ensureCommunitySignals };
}

describe("时间戳悬停弹幕持久化、刷新恢复与跨视图复用", () => {
  let idbStore: SubtitleIdbStore;
  let localStorageArea: ReturnType<typeof createMemoryStorageArea>;

  beforeEach(() => {
    document.body.innerHTML = "";
    clearClipState();
    resetChatSessionStateForTests();
    localStorageArea = createMemoryStorageArea();
    const fakeIdb = createFakeIdbEnvironment();
    idbStore = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: `biliscript-danmaku-hover-${Math.random().toString(36).slice(2)}`
    });
    configureSubtitleCacheStoreForTests(idbStore);
  });

  afterEach(() => {
    resetChatSessionStateForTests();
    setupConfiguredProviders();
    clearClipState();
    resetSubtitleStoreClientForTests();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("danmakuDigest 随对话正文落盘且不膨胀列表元信息；刷新关闭弹幕开关后零接口请求覆盖对话、笔记草稿与实时记录悬停预览", async () => {
    const savedConv: OrdinaryConversation = {
      id: "conv_hover_a" as ConversationId,
      kind: "chat",
      title: "视频 A 总结",
      contextKey: "video:BV1hover00001|1001",
      contextTitle: "视频 A",
      contextUrl: VIDEO_A_URL,
      isVideoContext: true,
      createdAt: 1000,
      updatedAt: 2000,
      contextRef: { site: "bilibili", bvid: "BV1hover00001", cid: "1001", title: "视频 A", url: VIDEO_A_URL },
      messages: [
        { role: "user", content: "总结一下这个视频" },
        { role: "assistant", content: "关键参数勘误见 [01:15]" }
      ],
      danmakuDigest: VIDEO_A_DIGEST
    };
    await saveConversationEntry(savedConv, { storage: localStorageArea });

    const metas = await idbStore.listConversationMetas();
    expect(metas).toHaveLength(1);
    expect("danmakuDigest" in metas[0]!).toBe(false);

    const hydratedRecord = await idbStore.getConversation("conv_hover_a");
    expect(hydratedRecord?.danmakuDigest).toEqual(VIDEO_A_DIGEST);

    resetChatSessionStateForTests();
    setupConfiguredProviders();
    clearClipState();
    clipState.setSite("bilibili");
    clipState.setBvid("BV1hover00001");
    clipState.setCid("1001");

    const dom = createChatAndViewsDom();
    const { domain, ensureCommunitySignals } = createTestDomain(dom, {
      storage: localStorageArea,
      tabUrl: VIDEO_A_URL,
      bvid: "BV1hover00001",
      cid: "1001",
      title: "视频 A",
      subtitleBody: [{ from: 70, to: 80, content: "这一段展示表格中的响应时间指标" }],
      summaryIncludeDanmaku: false,
      clipDanmakuDigest: null
    });

    await domain.loadConversations();
    await domain.loadContextState({ forceRefresh: true, silent: true });
    const restored = await domain.restoreLatestConversation();
    expect(restored).toBe(true);
    domain.renderInitialState();
    await vi.waitFor(() => {
      expect(dom.messages.querySelector(".chat-timestamp-link")).not.toBeNull();
    });
    expect(ensureCommunitySignals).not.toHaveBeenCalled();

    const chatTsBtn = dom.messages.querySelector<HTMLButtonElement>(".chat-timestamp-link")!;
    chatTsBtn.dispatchEvent(new window.Event("mouseenter"));
    const chatTip = dom.messages.querySelector<HTMLElement>("[data-chat-timestamp-tooltip]")!;
    expect(chatTip).toBeTruthy();
    expect(chatTip.querySelector(".chat-timestamp-tooltip-text")?.textContent).toContain("表格中的响应时间指标");
    expect(chatTip.textContent).toContain("[UP]");
    expect(chatTip.textContent).toContain("UP 勘误：表格单位应为 ms");
    expect(chatTip.textContent).toContain("这里公式少了个系数 2");
    expect(chatTip.textContent).toContain("×6");
    dom.messages.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    const draftTarget = {
      site: "bilibili" as const,
      bvid: "BV1hover00001",
      cid: "1001",
      contextKey: "video:BV1hover00001|1001"
    };
    await saveVideoNoteDraft(draftTarget, "## 勘误笔记\n\n重点见 [01:15]");
    const drawer = createChatNoteDraftDrawer({
      els: dom.drawerEls,
      getDraftTarget: () => draftTarget,
      getTimestampNavDeps: () => domain.getTimestampNavDeps()
    });
    await drawer.open({ mode: "preview" });
    const draftTsBtn = dom.drawerEls.previewEl.querySelector<HTMLButtonElement>(".chat-timestamp-link")!;
    draftTsBtn.dispatchEvent(new window.Event("mouseenter"));
    const draftTip = dom.drawerEls.previewEl.querySelector<HTMLElement>("[data-chat-timestamp-tooltip]")!;
    expect(draftTip).toBeTruthy();
    expect(draftTip.textContent).toContain("UP 勘误：表格单位应为 ms");
    expect(draftTip.textContent).toContain("×6");
    dom.drawerEls.previewEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    drawer.dispose();

    const liveRecordsCtrl = createChatLiveTextRecords({
      root: dom.liveRecords,
      getRecords: () => [
        {
          callId: "call-1",
          source: "gemini",
          objective: "核查参数",
          status: "completed",
          summary: "已核查",
          markdown: "参数定位在 [01:15]",
          startedAt: 1,
          endedAt: 2
        }
      ],
      subscribe: () => () => {},
      getTimestampNavDeps: () => domain.getTimestampNavDeps(),
      onRetry: () => {},
      onContinue: () => {}
    });
    liveRecordsCtrl.setOpen(true);
    const liveTsBtn = dom.liveRecords.querySelector<HTMLButtonElement>(".chat-live-tool-record-markdown .chat-timestamp-link")!;
    liveTsBtn.dispatchEvent(new window.Event("mouseenter"));
    const liveTip = dom.chatRoot.querySelector<HTMLElement>("[data-chat-timestamp-tooltip]")!;
    expect(liveTip).toBeTruthy();
    expect(liveTip.textContent).toContain("UP 勘误：表格单位应为 ms");
    expect(liveTip.textContent).toContain("×6");
    liveRecordsCtrl.setOpen(false);
  });

  it("跨视频回看历史总结时仅展示原视频保存的弹幕且在无字幕时仍正常弹出浮层，不串用当前视频 B 弹幕", async () => {
    const savedConvA: OrdinaryConversation = {
      id: "conv_hover_pinned_a" as ConversationId,
      kind: "chat",
      title: "视频 A 历史总结",
      contextKey: "video:BV1hover00001|1001",
      contextTitle: "视频 A",
      contextUrl: VIDEO_A_URL,
      isVideoContext: true,
      createdAt: 1000,
      updatedAt: 2000,
      contextRef: { site: "bilibili", bvid: "BV1hover00001", cid: "1001", title: "视频 A", url: VIDEO_A_URL },
      messages: [
        { role: "user", content: "总结" },
        { role: "assistant", content: "原视频要点见 [01:15]" }
      ],
      danmakuDigest: VIDEO_A_DIGEST
    };
    await saveConversationEntry(savedConvA, { storage: localStorageArea });

    resetChatSessionStateForTests();
    setupConfiguredProviders();
    const dom = createChatAndViewsDom();
    const { domain } = createTestDomain(dom, {
      storage: localStorageArea,
      tabUrl: VIDEO_B_URL,
      bvid: "BV1hover00002",
      cid: "2002",
      title: "视频 B",
      subtitleBody: [{ from: 70, to: 80, content: "视频 B 的字幕不应出现在视频 A 预览里" }],
      summaryIncludeDanmaku: true,
      clipDanmakuDigest: VIDEO_B_DIGEST
    });

    await domain.loadConversations();
    await domain.loadContextState({ forceRefresh: true, silent: true });

    const opened = await domain.openConversation("conv_hover_pinned_a");
    expect(opened).toBe(true);
    await vi.waitFor(() => {
      expect(dom.messages.querySelector(".chat-timestamp-link")).not.toBeNull();
    });

    const tsBtn = dom.messages.querySelector<HTMLButtonElement>(".chat-timestamp-link")!;
    tsBtn.dispatchEvent(new window.Event("mouseenter"));

    const tip = dom.messages.querySelector<HTMLElement>("[data-chat-timestamp-tooltip]")!;
    expect(tip).toBeTruthy();
    expect(tip.querySelector(".chat-timestamp-tooltip-text")).toBeNull();
    expect(tip.textContent).toContain("[UP]");
    expect(tip.textContent).toContain("UP 勘误：表格单位应为 ms");
    expect(tip.textContent).not.toContain("视频 B 的 UP 弹幕");
  });

  it("跨端 readerTimestamps 通过 StoragePort 恢复缓存的 danmakuDigest 并在悬停时展示字幕与弹幕", async () => {
    const storage = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea: createMemoryStorageArea(),
      cacheArea: createMemoryStorageArea(),
      userAssetArea: createMemoryStorageArea()
    });
    const cache = createDanmakuDigestCache(storage);
    const clipKey = "bilibili:BV1hover00001:1001";
    await cache.save(clipKey, VIDEO_A_DIGEST);

    const restoredDigest = await cache.load(clipKey);
    expect(restoredDigest).toEqual(VIDEO_A_DIGEST);

    const host = document.createElement("div");
    host.className = "chat-messages";
    const body = document.createElement("div");
    body.textContent = "跨端回看见 [01:15]";
    host.appendChild(body);
    document.body.appendChild(host);

    const session = createDisposableContext();
    const navDeps = readerTimestamps(
      {
        player: { seek: vi.fn(async () => {}) }
      },
      clipKey,
      {
        clip: {
          site: "bilibili",
          bvid: "BV1hover00001",
          cid: "1001",
          url: VIDEO_A_URL,
          subtitleBody: [{ from: 70, to: 80, content: "跨端字幕内容" }],
          danmakuDigest: restoredDigest
        },
        overview: null,
        noteDraft: "",
        highlights: [],
        activeTasks: []
      },
      session,
      () => {},
      { tooltipContainer: host }
    );

    linkifyAssistantTimestamps(body, navDeps);
    const btn = body.querySelector<HTMLButtonElement>(".chat-timestamp-link")!;
    btn.dispatchEvent(new window.Event("mouseenter"));

    const tip = host.querySelector<HTMLElement>("[data-chat-timestamp-tooltip]")!;
    expect(tip).toBeTruthy();
    expect(tip.querySelector(".chat-timestamp-tooltip-text")?.textContent).toBe("跨端字幕内容");
    expect(tip.textContent).toContain("[UP]");
    expect(tip.textContent).toContain("UP 勘误：表格单位应为 ms");
    expect(tip.textContent).toContain("×6");

    session.dispose();
    host.remove();
  });

  it("开启总结纳入弹幕生成总结后自动将 danmakuDigest 随对话持久化，刷新页面后零弹幕请求即可悬停展示", async () => {
    setupConfiguredProviders();
    const firstDom = createChatAndViewsDom();
    const { domain: firstDomain } = createTestDomain(firstDom, {
      storage: localStorageArea,
      tabUrl: VIDEO_A_URL,
      bvid: "BV1hover00001",
      cid: "1001",
      title: "视频 A",
      subtitleBody: [{ from: 70, to: 80, content: "生成时命中的原字幕" }],
      summaryIncludeDanmaku: true,
      clipDanmakuDigest: VIDEO_A_DIGEST,
      replyText: "总结：注意参数勘误 [01:15]"
    });

    await firstDomain.loadConversations();
    await firstDomain.loadContextState({ forceRefresh: true, silent: true });
    const verdict = await firstDomain.sendTurn("帮我总结");
    expect(verdict).toBe("accepted");
    await firstDomain.settleTurn();

    await vi.waitFor(async () => {
      const saved = await idbStore.listConversations();
      expect(saved).toHaveLength(1);
      expect(saved[0]?.danmakuDigest).toEqual(VIDEO_A_DIGEST);
    });
    firstDom.root.remove();

    resetChatSessionStateForTests();
    setupConfiguredProviders();
    clearClipState();

    const reloadedDom = createChatAndViewsDom();
    const { domain: reloadedDomain, ensureCommunitySignals } = createTestDomain(reloadedDom, {
      storage: localStorageArea,
      tabUrl: VIDEO_A_URL,
      bvid: "BV1hover00001",
      cid: "1001",
      title: "视频 A",
      subtitleBody: [{ from: 70, to: 80, content: "刷新后的原字幕" }],
      summaryIncludeDanmaku: false,
      clipDanmakuDigest: null
    });

    await reloadedDomain.loadConversations();
    await reloadedDomain.loadContextState({ forceRefresh: true, silent: true });
    expect(await reloadedDomain.restoreLatestConversation()).toBe(true);
    reloadedDomain.renderInitialState();
    await vi.waitFor(() => {
      expect(reloadedDom.messages.querySelector(".chat-timestamp-link")).not.toBeNull();
    });
    expect(ensureCommunitySignals).not.toHaveBeenCalled();

    const tsBtn = reloadedDom.messages.querySelector<HTMLButtonElement>(".chat-timestamp-link")!;
    tsBtn.dispatchEvent(new window.Event("mouseenter"));
    const tip = reloadedDom.messages.querySelector<HTMLElement>("[data-chat-timestamp-tooltip]")!;
    expect(tip).toBeTruthy();
    expect(tip.querySelector(".chat-timestamp-tooltip-text")?.textContent).toBe("刷新后的原字幕");
    expect(tip.textContent).toContain("[UP]");
    expect(tip.textContent).toContain("UP 勘误：表格单位应为 ms");
    expect(tip.textContent).toContain("×6");
  });

  it("persistsChatTurns 宿主首轮生成完毕后同步已落盘的 danmakuDigest，无需重进且不破坏已渲染 DOM 即可悬停预览", async () => {
    const clipKey = "bilibili:BV1hover00001:1001";
    const storedConversations = new Map<string, OrdinaryConversation>();
    let submittedConversationId: ConversationId | "" = "";
    let submittedRequestId = "";

    const host: ReaderHost = {
      getSettings: vi.fn(async () => ({}) as Awaited<ReturnType<ReaderHost["getSettings"]>>),
      saveSettings: vi.fn(async () => {}),
      listProviders: vi.fn(async () => []),
      saveProviders: vi.fn(async () => []),
      deleteProvider: vi.fn(async () => []),
      testProvider: vi.fn(async () => ({ ok: true as const })),
      listModels: vi.fn(async () => []),
      loadSubtitles: vi.fn(async () => ({ body: [] })),
      loadCommunity: vi.fn(async () => ({
        comments: { comments: [], status: "empty" as const },
        danmaku: { digest: null, status: "empty" as const }
      })),
      loadOverview: vi.fn(async () => null),
      startTask: vi.fn(async (task) => {
        submittedRequestId = task.requestId;
        submittedConversationId = task.kind === "chat" ? task.conversationId : "";
      }),
      cancelTask: vi.fn(async () => {}),
      listConversations: vi.fn(async () => []),
      loadConversation: vi.fn(async (id) => storedConversations.get(id) ?? null),
      saveConversation: vi.fn(async (conv) => {
        storedConversations.set(conv.id, conv);
      }),
      deleteConversation: vi.fn(async (id) => {
        storedConversations.delete(id);
      }),
      saveNoteDraft: vi.fn(async () => {}),
      saveHighlights: vi.fn(async () => {}),
      exportArtifact: vi.fn(async () => ({ ok: true as const, mode: "download" as const }))
    };

    const capabilities: RuntimeCapabilities = {
      persistsChatTurns: true,
      isFirefox: false,
      hasEmbeddedPlayer: false,
      supportsTts: false,
      supportsLiveCompanion: false,
      supportsBuiltinOfflineAsr: false,
      supportsHoverExplain: false,
      supportsPanelResize: false,
      supportsBrowserSidePanel: false,
      supportsDetachedWindow: false,
      supportsShortcuts: false,
      supportsHostPermissionRecovery: false,
      supportsAgentBridge: false,
      supportsMcp: false,
      supportsScreenshot: false,
      supportsVideoFrames: false
    };

    const snapshot: ReaderSnapshot = {
      clip: {
        site: "bilibili",
        bvid: "BV1hover00001",
        cid: "1001",
        url: VIDEO_A_URL,
        title: "视频 A",
        subtitleBody: [{ from: 70, to: 80, content: "移动端首轮字幕" }],
        danmakuDigest: null
      },
      overview: null,
      noteDraft: "",
      highlights: [],
      activeTasks: []
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    const session = createDisposableContext();
    const panel = mountChatPanel(
      container,
      {
        options: { openSettings: () => {} },
        client: {
          host,
          player: { seek: vi.fn(async () => {}) },
          capabilities,
          subscribe: () => () => {}
        },
        session,
        clipKey,
        snapshot,
        seek: async () => true,
        reveal: () => true,
        report: () => {},
        clearError: () => {},
        updateSettings: (patch) => state.patchSettings(patch),
        jumpLabel: "跳转",
        settingsReady: Promise.resolve(),
        ensureSubtitlesForAiAction: async () => ({ ok: true }),
        cancelActiveAsr: async () => {}
      },
      undefined,
      undefined
    );

    const textarea = container.querySelector<HTMLTextAreaElement>(".chat-input-editor textarea")!;
    const sendBtn = container.querySelector<HTMLButtonElement>(".chat-send-btn")!;
    textarea.value = "请总结视频";
    textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
    sendBtn.click();
    await vi.waitFor(() => {
      expect(submittedConversationId).not.toBe("");
    });

    const convId = submittedConversationId as ConversationId;
    storedConversations.set(convId, {
      id: convId,
      kind: "chat",
      title: "请总结视频",
      contextKey: clipKey,
      contextTitle: "视频 A",
      contextUrl: VIDEO_A_URL,
      isVideoContext: true,
      createdAt: 1000,
      updatedAt: 2000,
      contextRef: { site: "bilibili", bvid: "BV1hover00001", cid: "1001", url: VIDEO_A_URL },
      messages: [
        { role: "user", content: "请总结视频" },
        { role: "assistant", content: "首轮总结见 [01:15]" }
      ],
      danmakuDigest: VIDEO_A_DIGEST
    });

    panel.handle({
      type: "chat",
      clipKey,
      requestId: submittedRequestId,
      conversationId: convId,
      event: { type: "token", data: "首轮总结见 [01:15]" }
    });
    panel.handle({
      type: "chat",
      clipKey,
      requestId: submittedRequestId,
      conversationId: convId,
      event: { type: "done" }
    });

    const tsBtnBeforeSync = container.querySelector<HTMLButtonElement>(".chat-timestamp-link")!;
    expect(tsBtnBeforeSync).not.toBeNull();
    await vi.waitFor(() => {
      expect(chatSessionState.currentConversationMeta?.danmakuDigest).toEqual(VIDEO_A_DIGEST);
    });
    expect(container.querySelector(".chat-timestamp-link")).toBe(tsBtnBeforeSync);

    tsBtnBeforeSync.dispatchEvent(new window.Event("mouseenter"));
    const tip = container.querySelector<HTMLElement>("[data-chat-timestamp-tooltip]")!;
    expect(tip).toBeTruthy();
    expect(tip.querySelector(".chat-timestamp-tooltip-text")?.textContent).toBe("移动端首轮字幕");
    expect(tip.textContent).toContain("[UP]");
    expect(tip.textContent).toContain("UP 勘误：表格单位应为 ms");
    expect(tip.textContent).toContain("×6");

    session.dispose();
    container.remove();
  });

  it("跨标签页增量同步 upsert 刷新当前会话时同步更新并清理 currentConversationMeta.danmakuDigest", async () => {
    const initialConv: OrdinaryConversation = {
      id: "conv_sync_dm" as ConversationId,
      kind: "chat",
      title: "跨标签会话",
      contextKey: "video:BV1hover00001|1001",
      contextTitle: "视频 A",
      contextUrl: VIDEO_A_URL,
      isVideoContext: true,
      createdAt: 1000,
      updatedAt: 2000,
      contextRef: { site: "bilibili", bvid: "BV1hover00001", cid: "1001", title: "视频 A", url: VIDEO_A_URL },
      messages: [
        { role: "user", content: "初始提问" },
        { role: "assistant", content: "初始回复见 [01:15]" }
      ]
    };
    await saveConversationEntry(initialConv, { storage: localStorageArea });

    resetChatSessionStateForTests();
    setupConfiguredProviders();
    const dom = createChatAndViewsDom();
    const { domain } = createTestDomain(dom, {
      storage: localStorageArea,
      tabUrl: VIDEO_A_URL,
      bvid: "BV1hover00001",
      cid: "1001",
      title: "视频 A",
      subtitleBody: [{ from: 70, to: 80, content: "字幕文本" }],
      summaryIncludeDanmaku: false,
      clipDanmakuDigest: null
    });
    await domain.loadConversations();
    await domain.loadContextState({ forceRefresh: true, silent: true });
    expect(await domain.restoreLatestConversation()).toBe(true);
    expect(chatSessionState.currentConversationMeta?.danmakuDigest).toBeUndefined();

    const updatedWithDanmaku: OrdinaryConversation = {
      ...initialConv,
      updatedAt: 3000,
      danmakuDigest: VIDEO_A_DIGEST
    };
    await saveConversationEntry(updatedWithDanmaku, { storage: localStorageArea, clientId: "other-tab" });
    const summaryWithDanmaku = toConversationSummaryItem(updatedWithDanmaku)!;

    const changedAdd = await applyConversationSyncSignal(
      {
        op: "upsert",
        originClientId: `${getTabClientId()}-remote`,
        seq: 1,
        summary: summaryWithDanmaku
      },
      { storage: localStorageArea }
    );
    expect(changedAdd).toBe(true);
    expect(chatSessionState.currentConversationMeta?.danmakuDigest).toEqual(VIDEO_A_DIGEST);

    const updatedWithoutDanmaku: OrdinaryConversation = {
      ...initialConv,
      updatedAt: 4000
    };
    await saveConversationEntry(updatedWithoutDanmaku, { storage: localStorageArea, clientId: "other-tab" });
    const summaryWithoutDanmaku = toConversationSummaryItem(updatedWithoutDanmaku)!;

    const changedClear = await applyConversationSyncSignal(
      {
        op: "upsert",
        originClientId: `${getTabClientId()}-remote`,
        seq: 2,
        summary: summaryWithoutDanmaku
      },
      { storage: localStorageArea }
    );
    expect(changedClear).toBe(true);
    expect(chatSessionState.currentConversationMeta?.danmakuDigest).toBeUndefined();
  });

  it("跨端对话在 summaryIncludeDanmaku=false 时不回退展示也不落盘视频级概览弹幕缓存", async () => {
    const clipKey = "bilibili:BV1hover00001:1001";
    const storedConversations = new Map<string, OrdinaryConversation>();
    let submittedRequestId = "";
    let submittedConversationId = "";

    state.setSettings({ ...DEFAULT_SETTINGS, summaryIncludeDanmaku: false });
    clipState.setDanmakuDigest(VIDEO_A_DIGEST);

    const host: ReaderHost = {
      getSettings: vi.fn(async () => ({ ...DEFAULT_SETTINGS, summaryIncludeDanmaku: false })),
      saveSettings: vi.fn(async () => {}),
      listProviders: vi.fn(async () => []),
      saveProviders: vi.fn(async () => []),
      deleteProvider: vi.fn(async () => []),
      testProvider: vi.fn(async () => ({ ok: true as const })),
      listModels: vi.fn(async () => []),
      loadSubtitles: vi.fn(async () => ({ body: [] })),
      loadCommunity: vi.fn(async () => ({
        comments: { comments: [], status: "empty" as const },
        danmaku: { digest: null, status: "empty" as const }
      })),
      loadOverview: vi.fn(async () => null),
      startTask: vi.fn(async (task) => {
        submittedRequestId = task.requestId;
        submittedConversationId = task.kind === "chat" ? task.conversationId : "";
      }),
      cancelTask: vi.fn(async () => {}),
      listConversations: vi.fn(async () => []),
      loadConversation: vi.fn(async (id) => storedConversations.get(id) ?? null),
      saveConversation: vi.fn(async (conv) => {
        storedConversations.set(conv.id, conv);
      }),
      deleteConversation: vi.fn(async (id) => {
        storedConversations.delete(id);
      }),
      saveNoteDraft: vi.fn(async () => {}),
      saveHighlights: vi.fn(async () => {}),
      exportArtifact: vi.fn(async () => ({ ok: true as const, mode: "download" as const }))
    };

    const capabilities: RuntimeCapabilities = {
      persistsChatTurns: false,
      isFirefox: false,
      hasEmbeddedPlayer: false,
      supportsTts: false,
      supportsLiveCompanion: false,
      supportsBuiltinOfflineAsr: false,
      supportsHoverExplain: false,
      supportsPanelResize: false,
      supportsBrowserSidePanel: false,
      supportsDetachedWindow: false,
      supportsShortcuts: false,
      supportsHostPermissionRecovery: false,
      supportsAgentBridge: false,
      supportsMcp: false,
      supportsScreenshot: false,
      supportsVideoFrames: false
    };

    const snapshot: ReaderSnapshot = {
      clip: {
        site: "bilibili",
        bvid: "BV1hover00001",
        cid: "1001",
        url: VIDEO_A_URL,
        title: "视频 A",
        subtitleBody: [{ from: 70, to: 80, content: "仅字幕内容" }],
        danmakuDigest: VIDEO_A_DIGEST
      },
      overview: null,
      noteDraft: "",
      highlights: [],
      activeTasks: []
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    const session = createDisposableContext();
    const panel = mountChatPanel(
      container,
      {
        options: { openSettings: () => {} },
        client: {
          host,
          player: { seek: vi.fn(async () => {}) },
          capabilities,
          subscribe: () => () => {}
        },
        session,
        clipKey,
        snapshot,
        seek: async () => true,
        reveal: () => true,
        report: () => {},
        clearError: () => {},
        updateSettings: (patch) => state.patchSettings(patch),
        jumpLabel: "跳转",
        settingsReady: Promise.resolve(),
        ensureSubtitlesForAiAction: async () => ({ ok: true }),
        cancelActiveAsr: async () => {}
      },
      undefined,
      undefined
    );

    const textarea = container.querySelector<HTMLTextAreaElement>(".chat-input-editor textarea")!;
    const sendBtn = container.querySelector<HTMLButtonElement>(".chat-send-btn")!;
    textarea.value = "只按字幕总结";
    textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
    sendBtn.click();
    await vi.waitFor(() => {
      expect(submittedConversationId).not.toBe("");
    });

    const convId = submittedConversationId as ConversationId;
    panel.handle({
      type: "chat",
      clipKey,
      requestId: submittedRequestId,
      conversationId: convId,
      event: { type: "token", data: "回复见 [01:15]" }
    });
    panel.handle({
      type: "chat",
      clipKey,
      requestId: submittedRequestId,
      conversationId: convId,
      event: { type: "done" }
    });

    await vi.waitFor(() => {
      expect(storedConversations.has(convId)).toBe(true);
    });
    expect(storedConversations.get(convId)?.danmakuDigest).toBeUndefined();

    const tsBtn = container.querySelector<HTMLButtonElement>(".chat-timestamp-link")!;
    tsBtn.dispatchEvent(new window.Event("mouseenter"));
    const tip = container.querySelector<HTMLElement>("[data-chat-timestamp-tooltip]")!;
    expect(tip).toBeTruthy();
    expect(tip.querySelector(".chat-timestamp-tooltip-text")?.textContent).toBe("仅字幕内容");
    expect(tip.querySelector(".chat-timestamp-tooltip-danmaku")).toBeNull();
    expect(tip.textContent).not.toContain("UP 勘误");

    session.dispose();
    container.remove();
  });
});
