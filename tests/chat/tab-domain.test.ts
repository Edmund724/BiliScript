// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import {
  NON_VIDEO_CONTEXT_MESSAGE,
  chatSessionState,
  createChatTabDomain,
  type CreateChatTabDomainDeps
} from "../../apps/extension/src/chat/tab-domain.js";
import {
  applyConversationIdentity,
  chatSessionStateForTests,
  resetChatSessionStateForTests,
  type ChatSessionContextSnapshot
} from "@biliscript/reader/chat/chat-state";
import type { ContextFetchOutcome } from "../../apps/extension/src/core/context-assembly.js";
import type { ChatRuntimePort } from "../../apps/extension/src/chat/chat-runtime.js";
import { createReaderChatFeedback } from "@biliscript/reader/views/chat-notices";

function makeSnapshot(overrides: Partial<ChatSessionContextSnapshot> = {}): ChatSessionContextSnapshot {
  return {
    site: "bilibili",
    bvid: "BV1alpha00001",
    cid: "101",
    title: "视频甲",
    url: "https://www.bilibili.com/video/BV1alpha00001/",
    isVideoContext: true,
    signature: "sig-alpha",
    subtitleFetchState: "ready",
    subtitleBody: [{ from: 5, to: 12, content: "核心字幕句" }],
    ...overrides
  };
}

function makePort() {
  const messageListeners: Array<(msg: unknown) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const port: ChatRuntimePort = {
    name: "offscreen-chat",
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) }
  };
  return { port, messageListeners, disconnectListeners };
}

function makeMemoryStorage() {
  const store = new Map<string, unknown>();
  return {
    store,
    get: vi.fn(async (keys: string[]) =>
      Object.fromEntries(keys.filter((k) => store.has(k)).map((k) => [k, store.get(k)]))
    ),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
    })
  };
}

interface HarnessOptions {
  clip?: CreateChatTabDomainDeps["clip"];
  fetchOutcome?: () => ContextFetchOutcome;
  hasSelectableModels?: () => boolean;
  providerId?: () => string;
  selectedModel?: () => string;
  inputImageCount?: () => number;
  confirmResult?: boolean;
  isSessionClosed?: () => boolean;
  syncDebounceMs?: number;
  settings?: () => Partial<import("@biliscript/core/settings/defaults").Settings>;
  getNoteExportTarget?: () => import("@biliscript/core/settings/defaults").NoteExportTarget;
}

function makeHarness(options: HarnessOptions = {}) {
  const messages = document.createElement("div");
  const inputCard = document.createElement("div");
  const input = document.createElement("textarea");
  inputCard.appendChild(input);
  document.body.append(messages, inputCard);

  const storage = makeMemoryStorage();
  const ports: Array<ReturnType<typeof makePort>> = [];
  let statusListener: ((phase: string) => void) | null = null;
  const fetchContext = vi.fn(async (): Promise<ContextFetchOutcome> => {
    if (options.fetchOutcome) {
      return options.fetchOutcome();
    }
    const snapshot = makeSnapshot();
    return { kind: "payload", tabUrl: snapshot.url || "", payload: snapshot };
  });
  const feedback = createReaderChatFeedback({
    messages,
    inputCard,
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle),
    scrollToBottom: vi.fn(),
    onOpenSettings: vi.fn()
  });
  const messagesNoticeShow = vi.spyOn(feedback.messagesNotice, "show");
  const messagesNoticeClear = vi.spyOn(feedback.messagesNotice, "clear");
  const inputNoticeShow = vi.spyOn(feedback.inputNotice, "show");
  const inputNoticeClear = vi.spyOn(feedback.inputNotice, "clear");
  const ui = {
    setStreamingUiState: vi.fn(),
    messagesNotice: feedback.messagesNotice,
    inputNotice: feedback.inputNotice,
    hideHistoryPopover: vi.fn(),
    removeCenteredState: feedback.removeCenteredState,
    removeSuggestions: vi.fn(),
    autosizeInput: vi.fn()
  };
  const view = {
    hasSelectableModels: vi.fn(options.hasSelectableModels ?? (() => true)),
    getSetupStateHtml: vi.fn(() => '还没有配置 AI 平台，<a href="#" id="setup-link">前往设置</a>'),
    focusSetupAction: vi.fn(),
    getInputImageCount: vi.fn(options.inputImageCount ?? (() => 0)),
    clearInputImages: vi.fn(),
    suggestions: {
      refresh: vi.fn(),
      clear: vi.fn(),
      reset: vi.fn()
    },
    resetScrollFollow: vi.fn(),
    prepareForNewConversation: vi.fn(),
    seekReadingTarget: vi.fn((seconds: number) => seconds),
    confirmDialog: vi.fn(async () => options.confirmResult ?? true)
  };
  const onConversationChanged = vi.fn();
  const onContextNotice = vi.fn();
  const renderHistoryList = vi.fn();
  const onWaitingChange = vi.fn();

  const deps: CreateChatTabDomainDeps = {
    messages,
    input,
    ui,
    view,
    onConversationChanged,
    onContextNotice,
    renderHistoryList,
    storage,
    clip: options.clip ?? (() => ({})),
    settings: options.settings ?? (() => ({})),
    ...(options.getNoteExportTarget !== undefined ? { getNoteExportTarget: options.getNoteExportTarget } : {}),
    fetchContext,
    isSessionClosed: options.isSessionClosed ?? (() => false),
    isReaderTranscribing: () => false,
    asrNotice: null,
    pageBvid: () => "BV1alpha00001",
    startSubtitleFetch: vi.fn(async () => true),
    subscribeStatusPhase: (listener) => {
      statusListener = listener;
      return () => {
        statusListener = null;
      };
    },
    onWaitingChange,
    getProviderId: options.providerId ?? (() => "p1"),
    getSelectedModel: options.selectedModel ?? (() => "m1"),
    connectPort: vi.fn(async () => {
      const created = makePort();
      ports.push(created);
      return created.port;
    }),
    syncDebounceMs: options.syncDebounceMs ?? 120
  };

  const domain = createChatTabDomain(deps);
  return {
    domain,
    messages,
    inputCard,
    input,
    feedback,
    messagesNoticeShow,
    messagesNoticeClear,
    inputNoticeShow,
    inputNoticeClear,
    fireStatusPhase: (phase: string) => statusListener?.(phase),
    ui,
    view,
    fetchContext,
    storage,
    ports,
    onConversationChanged,
    onContextNotice,
    renderHistoryList,
    onWaitingChange
  };
}

beforeEach(() => {
  resetModuleState();
  resetChatSessionStateForTests();
  document.body.innerHTML = "";
  chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", models: ["m1"], enabled: true }];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("createChatTabDomain 任务级接口行为", () => {
  it("同一回复中对话字幕缺失的时间戳能跳转，悬停预览字幕页对应的原文", async () => {
    const clip = {
      site: "bilibili" as const,
      bvid: "BV1alpha00001",
      cid: "102",
      subtitleBody: [{ from: 70, to: 80, content: "字幕页可见的原文" }]
    };
    const { domain, messages, view } = makeHarness({ clip: () => clip });
    await domain.loadContextState({ silent: true });
    applyConversationIdentity({ history: [{ role: "assistant", content: "开场 [00:08]，重点 [01:15]" }] });
    domain.renderInitialState();
    const buttons = messages.querySelectorAll<HTMLButtonElement>(".chat-timestamp-link");
    buttons[0]!.dispatchEvent(new window.Event("mouseenter"));
    expect(messages.querySelector(".chat-timestamp-tooltip-text")?.textContent).toBe("核心字幕句");
    messages.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    buttons[1]!.dispatchEvent(new window.Event("mouseenter"));
    expect(messages.querySelector("[data-chat-timestamp-tooltip]")).toBeNull();
    buttons[1]!.dispatchEvent(new window.Event("mouseleave"));

    clip.cid = "101";
    buttons[1]!.click();
    expect(view.seekReadingTarget).toHaveBeenCalledWith(75);
    buttons[1]!.dispatchEvent(new window.Event("mouseenter"));
    expect(messages.querySelector(".chat-timestamp-tooltip-text")?.textContent).toBe("字幕页可见的原文");
  });

  it.each([
    { state: "尚未加载", initial: makeSnapshot({ subtitleBody: [], subtitleFetchState: "loading" }) },
    { state: "部分加载", initial: makeSnapshot() }
  ])("恢复对话时字幕$state，悬停可读取同一分 P 后续补齐的字幕", async ({ initial }) => {
    let snapshot = initial;
    const { domain, messages } = makeHarness({
      fetchOutcome: () => ({ kind: "payload", tabUrl: snapshot.url || "", payload: snapshot })
    });
    await domain.loadContextState({ silent: true });
    applyConversationIdentity({
      meta: { pinnedContext: true, contextKey: chatSessionState.currentContextKey, resolvedContext: snapshot },
      history: [{ role: "assistant", content: "开场 [00:08]，重点 [01:15]" }]
    });
    domain.renderInitialState();
    const buttons = messages.querySelectorAll<HTMLButtonElement>(".chat-timestamp-link");
    expect(buttons).toHaveLength(2);

    const ending = { from: 70, to: 80, content: "补齐的字幕" };
    snapshot = makeSnapshot({ cid: "102", subtitleBody: [ending], signature: "other-part" });
    await domain.loadContextState({ silent: true, preserveInput: true });
    buttons[1]!.dispatchEvent(new window.Event("mouseenter"));
    expect(messages.querySelector("[data-chat-timestamp-tooltip]")).toBeNull();
    buttons[1]!.dispatchEvent(new window.Event("mouseleave"));

    snapshot = makeSnapshot({
      subtitleBody: [{ from: 5, to: 12, content: "核心字幕句" }, ending],
      signature: "complete"
    });
    await domain.loadContextState({ silent: true, preserveInput: true });
    buttons[0]!.dispatchEvent(new window.Event("mouseenter"));
    expect(messages.querySelector(".chat-timestamp-tooltip-text")?.textContent).toBe("核心字幕句");
    messages.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    buttons[1]!.dispatchEvent(new window.Event("mouseenter"));
    expect(messages.querySelector(".chat-timestamp-tooltip-text")?.textContent).toBe("补齐的字幕");
  });

  it("startNewConversation：重启时视图重置与流式态退出各仅执行一次，并清空草稿与图片", async () => {
    let snapshot = makeSnapshot();
    const h = makeHarness({
      fetchOutcome: () => ({ kind: "payload", tabUrl: snapshot.url || "", payload: snapshot }),
      inputImageCount: () => 2,
      confirmResult: true
    });

    await h.domain.loadContextState({ silent: true });
    applyConversationIdentity({
      id: mustConversationId("conv-1"),
      meta: {
        id: mustConversationId("conv-1"),
        title: "视频甲",
        createdAt: 1,
        updatedAt: 1,
        contextKey: "video:BV1alpha00001|101",
        contextTitle: "视频甲",
        contextUrl: snapshot.url || "",
        isVideoContext: true,
        pinnedContext: true
      },
      history: [{ role: "user", content: "旧问题" }]
    });
    h.messages.innerHTML = '<div class="chat-msg">旧消息</div>';
    h.input.value = "未发草稿";
    h.view.suggestions.reset.mockClear();
    h.view.resetScrollFollow.mockClear();
    h.ui.setStreamingUiState.mockClear();
    h.ui.autosizeInput.mockClear();

    const started = await h.domain.startNewConversation();

    expect(started).toBe(true);
    expect(h.view.confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "新建会话",
        message: "新建会话会清空未发送的草稿，移除 2 张已添加的图片。"
      })
    );
    expect(h.view.prepareForNewConversation).toHaveBeenCalledTimes(1);
    expect(h.view.clearInputImages).toHaveBeenCalledTimes(1);
    expect(h.input.value).toBe("");
    expect(chatSessionState.currentConversationId).toBe("");
    expect(chatSessionState.chatHistory).toEqual([]);
    expect(h.messages.innerHTML).toBe("");
    expect(h.view.suggestions.reset).toHaveBeenCalledTimes(1);
    expect(h.view.resetScrollFollow).toHaveBeenCalledTimes(1);
    expect(h.ui.setStreamingUiState).toHaveBeenCalledTimes(1);
    expect(h.ui.setStreamingUiState).toHaveBeenCalledWith(false);
    expect(h.ui.autosizeInput).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(h.input);
  });

  it("startNewConversation：取消确认时不动草稿、会话与视图", async () => {
    const h = makeHarness({ confirmResult: false });
    await h.domain.loadContextState({ silent: true });
    h.input.value = "保留草稿";
    h.messages.innerHTML = '<div class="chat-msg">保留消息</div>';
    h.view.suggestions.reset.mockClear();

    const started = await h.domain.startNewConversation();

    expect(started).toBe(false);
    expect(h.input.value).toBe("保留草稿");
    expect(h.messages.innerHTML).toContain("保留消息");
    expect(h.view.prepareForNewConversation).not.toHaveBeenCalled();
    expect(h.view.suggestions.reset).not.toHaveBeenCalled();
  });

  it("上下文切换到新视频：去重后仅执行一次视图重置，并按 preserveInput 控制是否保留草稿与图片", async () => {
    let snapshot = makeSnapshot();
    const h = makeHarness({
      fetchOutcome: () => ({ kind: "payload", tabUrl: snapshot.url || "", payload: snapshot })
    });
    await h.domain.loadContextState({ silent: true });

    snapshot = makeSnapshot({
      bvid: "BV1beta000002",
      cid: "202",
      title: "视频乙",
      url: "https://www.bilibili.com/video/BV1beta000002/",
      signature: "sig-beta"
    });
    h.input.value = "切视频前草稿";
    h.view.suggestions.reset.mockClear();
    h.view.resetScrollFollow.mockClear();
    h.view.clearInputImages.mockClear();

    await h.domain.loadContextState({ forceRefresh: true, silent: true, preserveInput: true });
    expect(h.input.value).toBe("切视频前草稿");
    expect(h.view.clearInputImages).not.toHaveBeenCalled();
    expect(h.view.suggestions.reset).toHaveBeenCalledTimes(1);
    expect(h.view.resetScrollFollow).toHaveBeenCalledTimes(1);

    snapshot = makeSnapshot({
      bvid: "BV1gamma00003",
      cid: "303",
      title: "视频丙",
      url: "https://www.bilibili.com/video/BV1gamma00003/",
      signature: "sig-gamma"
    });
    h.view.suggestions.reset.mockClear();
    h.view.resetScrollFollow.mockClear();
    await h.domain.loadContextState({ forceRefresh: true, silent: true, preserveInput: false });
    expect(h.input.value).toBe("");
    expect(h.view.clearInputImages).toHaveBeenCalledTimes(1);
    expect(h.view.suggestions.reset).toHaveBeenCalledTimes(1);
    expect(h.view.resetScrollFollow).toHaveBeenCalledTimes(1);
  });

  it("scheduleLiveContextSync：120ms 防抖合并且 closeSession 取消待执行同步", async () => {
    vi.useFakeTimers();
    let closed = false;
    let snapshot = makeSnapshot();
    const h = makeHarness({
      fetchOutcome: () => ({ kind: "payload", tabUrl: snapshot.url || "", payload: snapshot }),
      isSessionClosed: () => closed,
      syncDebounceMs: 120
    });

    await h.domain.loadContextState({ silent: true });
    h.fetchContext.mockClear();
    h.view.suggestions.reset.mockClear();

    snapshot = makeSnapshot({
      bvid: "BV1beta000002",
      cid: "202",
      title: "视频乙",
      url: "https://www.bilibili.com/video/BV1beta000002/",
      signature: "sig-beta"
    });
    h.domain.scheduleLiveContextSync();
    vi.advanceTimersByTime(60);
    h.domain.scheduleLiveContextSync();
    vi.advanceTimersByTime(60);
    expect(h.fetchContext).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60);
    expect(h.fetchContext).toHaveBeenCalledTimes(1);
    expect(chatSessionState.contextData?.bvid).toBe("BV1beta000002");
    expect(h.view.suggestions.reset).toHaveBeenCalledTimes(1);

    h.fetchContext.mockClear();
    h.domain.scheduleLiveContextSync();
    closed = true;
    h.domain.closeSession({ resetRuntime: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(h.fetchContext).not.toHaveBeenCalled();
  });

  it("renderInitialState 按上下文/模型/非视频页分支渲染居中状态", () => {
    const h = makeHarness({ hasSelectableModels: () => false });

    h.domain.renderInitialState();
    expect(h.messages.querySelector(".chat-center-error")?.textContent).toContain("当前页面不是支持的视频页");

    chatSessionStateForTests.contextData = makeSnapshot();
    h.domain.renderInitialState();
    expect(h.messages.querySelector("#setup-link")?.textContent).toBe("前往设置");

    h.view.hasSelectableModels.mockReturnValue(true);
    chatSessionStateForTests.contextData = makeSnapshot({ isVideoContext: false });
    h.domain.renderInitialState();
    expect(h.messages.querySelector(".chat-center-error")?.innerHTML).toBe(NON_VIDEO_CONTEXT_MESSAGE);
  });

  it("未配置模型时 sendTurn 返回 blocked、渲染引导空态、聚焦设置动作并在输入槽提示", async () => {
    const h = makeHarness({
      providerId: () => "",
      selectedModel: () => ""
    });

    const verdict = await h.domain.sendTurn("总结一下");

    expect(verdict).toBe("blocked");
    expect(h.messages.querySelector("#setup-link")?.textContent).toBe("前往设置");
    expect(h.view.focusSetupAction).toHaveBeenCalledTimes(1);
    expect(h.inputCard.querySelector(".chat-context-notice")?.textContent).toContain(
      "请先配置平台与模型，点击下方「前往设置」"
    );
    expect(h.messages.querySelector(".chat-context-notice")).toBeNull();
  });

  it("getTimestampNavDeps 按 liveContextKey 校验上下文有效性并读取字幕预览", async () => {
    const h = makeHarness();
    await h.domain.loadContextState({ silent: true });

    const navDeps = h.domain.getTimestampNavDeps();
    expect(navDeps.contextUrl).toBe("https://www.bilibili.com/video/BV1alpha00001/");
    expect(navDeps.isContextValid?.()).toBe(true);
    expect(navDeps.getSubtitlePreview?.(8)).toEqual({ time: "0:05", text: "核心字幕句" });
    expect(navDeps.seek?.(15)).toBe(15);
    expect(navDeps.tooltipContainer).toBe(h.messages);

    chatSessionStateForTests.liveContextKey = "video:BV1other00009|999";
    expect(navDeps.isContextValid?.()).toBe(false);
  });

  it("syncLiveContextState：抓取等待期间即使外部触发 renderInitialState，抓取失败后仍渲染无上下文态", async () => {
    vi.useFakeTimers();
    let resolveFetch!: (outcome: ContextFetchOutcome) => void;
    const h = makeHarness({
      fetchOutcome: () =>
        new Promise<ContextFetchOutcome>((resolve) => {
          resolveFetch = resolve;
        }) as unknown as ContextFetchOutcome,
      syncDebounceMs: 20
    });
    chatSessionStateForTests.contextData = makeSnapshot();

    h.domain.scheduleLiveContextSync({ forceRefresh: true });
    vi.advanceTimersByTime(20);
    h.domain.renderInitialState();
    expect(h.messages.querySelector(".chat-center-error")).toBeNull();

    resolveFetch({ kind: "error", error: "上下文异常" });
    await vi.runAllTimersAsync();

    expect(chatSessionState.contextData).toBeNull();
    expect(h.messages.querySelector(".chat-center-error")?.textContent).toContain("当前页面不是支持的视频页");
  });

  it("restoreLatestConversation：异步期间不泄漏视图重置抑制，并发 handleHostClipChanged 立即清视图", async () => {
    const h = makeHarness();
    await h.domain.loadContextState({ silent: true });
    chatSessionStateForTests.savedConversations = [
      {
        id: mustConversationId("conv-bili"),
        kind: "chat",
        title: "视频甲",
        createdAt: 1,
        updatedAt: 1,
        contextKey: "video:BV1alpha00001|101",
        contextTitle: "视频甲",
        contextUrl: "https://www.bilibili.com/video/BV1alpha00001/",
        isVideoContext: true,
        contextRef: {
          site: "bilibili",
          bvid: "BV1alpha00001",
          cid: "101",
          url: "https://www.bilibili.com/video/BV1alpha00001/"
        },
        messageCount: 1,
        hasImages: false
      }
    ];
    h.messages.innerHTML = '<div class="chat-msg">旧视频消息</div>';
    h.view.suggestions.reset.mockClear();

    const restoring = h.domain.restoreLatestConversation();
    h.domain.handleHostClipChanged();

    expect(h.messages.innerHTML).toBe("");
    expect(h.view.suggestions.reset).toHaveBeenCalledTimes(1);
    h.domain.closeSession({ resetRuntime: true });
    await restoring.catch(() => false);
  });

  it("双槽通知联测：sendGate 仅操作 inputCard 槽，subtitle-ready 清理不误删 messages 槽提示", async () => {
    const emptySnapshot = makeSnapshot({
      subtitleFetchState: "empty",
      subtitleBody: [],
      noSubtitleReason: "youtube-captions-unavailable"
    });
    const h = makeHarness({
      fetchOutcome: () => ({ kind: "payload", tabUrl: emptySnapshot.url || "", payload: emptySnapshot })
    });
    const unbind = h.domain.bindStatusBus();
    h.feedback.messagesNotice.show("保留的消息槽提示", 0, { tone: "success" });

    const verdict = await h.domain.sendTurn("总结一下");
    expect(verdict).toBe("blocked");
    expect(h.inputCard.querySelector(".chat-context-notice")).not.toBeNull();
    expect(h.messages.querySelector(".chat-context-notice")?.textContent).toBe("保留的消息槽提示");

    h.fireStatusPhase("subtitle-ready");
    expect(h.inputCard.querySelector(".chat-context-notice")).toBeNull();
    expect(h.messages.querySelector(".chat-context-notice")?.textContent).toBe("保留的消息槽提示");
    unbind();
  });

  it("双槽通知联测：首 token 按 tag 仅清慢响应提示，不误删消息槽 toast 与输入槽提示", async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    await h.domain.loadContextState({ silent: true });

    const sending = h.domain.sendTurn("开始回答");
    await vi.waitFor(() => expect(h.ports).toHaveLength(1));
    await sending;

    h.feedback.inputNotice.show("输入槽提示", 0);
    h.feedback.messagesNotice.show("临时消息 toast", 4000);
    vi.advanceTimersByTime(1000);
    h.ports[0].messageListeners.forEach((fn) => fn({ type: "token", data: "首字" }));
    expect(h.messages.querySelector(".chat-context-notice")?.textContent).toBe("临时消息 toast");
    expect(h.inputCard.querySelector(".chat-context-notice")?.textContent).toBe("输入槽提示");
    h.ports[0].messageListeners.forEach((fn) => fn({ type: "done" }));

    const sending2 = h.domain.sendTurn("慢响应测试");
    await vi.waitFor(() => expect(h.ports).toHaveLength(2));
    await sending2;
    h.feedback.inputNotice.show("输入槽提示", 0);
    vi.advanceTimersByTime(15000);
    expect(h.messages.querySelector(".chat-context-notice")).toBeNull();
    expect(h.messages.querySelector(".chat-stream-status")?.textContent).toContain("模型响应较慢");

    h.ports[1].messageListeners.forEach((fn) => fn({ type: "token", data: "迟到首字" }));
    expect(h.messages.querySelector(".chat-stream-status")).toBeNull();
    expect(h.messages.querySelector(".chat-context-notice")).toBeNull();
    expect(h.inputCard.querySelector(".chat-context-notice")?.textContent).toBe("输入槽提示");
  });

  it("noteExportTarget 为 obsidian 时不向 offscreen-chat 透传隐藏态 noteDownloadSubdir，切回 download 后恢复透传", async () => {
    let target: "obsidian" | "download" = "obsidian";
    const h = makeHarness({
      settings: () => ({
        noteExportTarget: target,
        noteDownloadSubdir: "HiddenVaultDir"
      }),
      getNoteExportTarget: () => target
    });
    await h.domain.loadContextState({ silent: true });

    const turn1 = h.domain.sendTurn("第一轮对话");
    await vi.waitFor(() => expect(h.ports).toHaveLength(1));
    await turn1;
    const msg1 = vi.mocked(h.ports[0].port.postMessage).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(msg1.noteExportTarget).toBe("obsidian");
    expect(msg1.noteDownloadSubdir).toBeUndefined();
    h.ports[0].messageListeners.forEach((fn) => fn({ type: "done" }));

    target = "download";
    const turn2 = h.domain.sendTurn("第二轮对话");
    await vi.waitFor(() => expect(h.ports).toHaveLength(2));
    await turn2;
    const msg2 = vi.mocked(h.ports[1].port.postMessage).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(msg2.noteExportTarget).toBe("download");
    expect(msg2.noteDownloadSubdir).toBe("HiddenVaultDir");
    h.ports[1].messageListeners.forEach((fn) => fn({ type: "done" }));
  });
});
