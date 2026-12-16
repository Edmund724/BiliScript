// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { resetModuleState, setLocationUrl, setupEnvironment } from "../setup.js";
import type {
  SidePanelBridgeContentMessage,
  SidePanelBridgeSubtitlesResult,
  SidePanelIntent,
  SidePanelPlaybackState,
  SidePanelTabBridgeEvent,
  SidePanelTabUpdatedEvent,
  SidePanelTabVideoContext
} from "../../apps/extension/src/shared/side-panel-protocol.js";
import type { SidePanelHostHandle } from "../../apps/extension/src/side-panel/host-bootstrap.js";
import type { ResponseOf } from "../../apps/extension/src/shared/messaging-protocol.js";

const VIDEO_A_URL = "https://www.bilibili.com/video/BV1test000001/?p=1";
const VIDEO_B_URL = "https://www.bilibili.com/video/BV1test000002/?p=2";

function makeContext(overrides: Partial<SidePanelTabVideoContext> = {}): SidePanelTabVideoContext {
  const playback: SidePanelPlaybackState = {
    currentTime: 12,
    duration: 180,
    paused: false,
    playbackRate: 1,
    loopRange: null,
    ...overrides.playback
  };
  return {
    url: VIDEO_A_URL,
    site: "bilibili",
    clipKey: "bilibili:BV1test000001:p1",
    title: "测试视频 A",
    author: "测试UP主",
    duration: 180,
    bvid: "BV1test000001",
    aid: "1001",
    cid: "2001",
    pageIndex: 1,
    totalPages: 2,
    pages: [
      { page: 1, cid: "2001", part: "第一话", duration: 180 },
      { page: 2, cid: "2002", part: "第二话", duration: 200 }
    ],
    playback,
    subtitleFetchState: "ready",
    subtitlesReady: true,
    ...overrides
  };
}

function makeSubtitlesResult(
  context: SidePanelTabVideoContext,
  overrides: Partial<SidePanelBridgeSubtitlesResult> = {}
): SidePanelBridgeSubtitlesResult {
  const body = [
    { from: 0, to: 10, content: "第一句字幕" },
    { from: 10, to: 25, content: "第二句字幕" },
    { from: 25, to: 40, content: "第三句字幕" }
  ];
  return {
    context,
    subtitleFetchState: "ready",
    subtitles: [
      { id: "track-zh", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://example.com/zh.json" }
    ],
    selectedSubtitleId: "track-zh",
    selectedSubtitleUrl: "https://example.com/zh.json",
    selectedSubtitleLang: "中文",
    subtitleTrackIsManual: true,
    subtitleBody: body,
    rawSubtitleBody: body,
    aiSubtitleBody: body,
    secondarySubtitle: { id: "", url: "", body: [], state: "idle" },
    chapters: [{ from: 0, to: 60, title: "开场" }],
    ...overrides
  };
}

function createMockHost(tabId: number, initialUrl = VIDEO_A_URL) {
  const root = document.createElement("main");
  root.id = "biliscriptSidePanelRoot";
  document.body.appendChild(root);

  const intentListeners = new Set<(intent: SidePanelIntent) => void>();
  const tabUpdatedListeners = new Set<(event: SidePanelTabUpdatedEvent) => void>();
  const tabEventListeners = new Set<(event: SidePanelTabBridgeEvent) => void>();
  const closeListeners = new Set<(reason?: string) => void>();
  let currentUrl = initialUrl;
  let disposed = false;

  const host: SidePanelHostHandle = {
    root,
    tabId,
    windowId: 1,
    getCurrentUrl: () => currentUrl,
    onIntent(listener) {
      intentListeners.add(listener);
      return () => intentListeners.delete(listener);
    },
    onTabUpdated(listener) {
      tabUpdatedListeners.add(listener);
      return () => tabUpdatedListeners.delete(listener);
    },
    onTabEvent(listener) {
      tabEventListeners.add(listener);
      return () => tabEventListeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    dispose: vi.fn(() => {
      disposed = true;
      intentListeners.clear();
      tabUpdatedListeners.clear();
      tabEventListeners.clear();
      closeListeners.clear();
    })
  };

  return {
    host,
    isDisposed: () => disposed,
    emitIntent(intent: SidePanelIntent) {
      for (const fn of [...intentListeners]) fn(intent);
    },
    emitTabUpdated(event: Partial<SidePanelTabUpdatedEvent> & { url: string }) {
      currentUrl = event.url;
      const full: SidePanelTabUpdatedEvent = {
        type: "side-panel-tab-updated",
        tabId: event.tabId ?? tabId,
        url: event.url,
        ...(event.status !== undefined ? { status: event.status } : {})
      };
      for (const fn of [...tabUpdatedListeners]) fn(full);
    },
    emitTabEvent(event: SidePanelTabBridgeEvent) {
      for (const fn of [...tabEventListeners]) fn(event);
    },
    emitClose(reason?: string) {
      for (const fn of [...closeListeners]) fn(reason);
    }
  };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe("原生侧边栏宿主能力与运行时闭环（Task 220-C）", () => {
  beforeEach(() => {
    resetModuleState();
    setupEnvironment();
    document.documentElement.removeAttribute("data-biliscript-side-panel");
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.documentElement.removeAttribute("data-biliscript-side-panel");
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetModuleState();
  });

  it("原生侧边栏宿主裁剪调宽手柄、退出与拆出窗口按钮，页内覆盖模式保留全部控件", async () => {
    const capsMod = await import("../../apps/extension/src/shared/runtime-capabilities.js");
    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");

    expect(capsMod.isNativeSidePanelHost()).toBe(false);
    const overlayCaps = capsMod.getRuntimeCapabilities();
    expect(overlayCaps.supportsPanelResize).toBe(true);
    expect(overlayCaps.supportsDetachedWindow).toBe(true);
    expect(overlayCaps.supportsPanelClose).toBeUndefined();

    document.body.innerHTML = uiRenderer.buildUiHtml();
    expect(document.getElementById("biliscript-reading-resize-handle")).not.toBeNull();
    expect(document.getElementById("biliscript-reading-detach-btn")).not.toBeNull();
    expect(document.getElementById("biliscript-reading-close-btn")).not.toBeNull();

    document.documentElement.dataset.biliscriptSidePanel = "1";
    expect(capsMod.isNativeSidePanelHost()).toBe(true);
    const panelCaps = capsMod.getRuntimeCapabilities();
    expect(panelCaps.supportsPanelResize).toBe(false);
    expect(panelCaps.supportsDetachedWindow).toBe(false);
    expect(panelCaps.supportsPanelClose).toBe(false);
    expect(panelCaps.supportsTts).toBe(true);
    expect(panelCaps.supportsBuiltinOfflineAsr).toBe(true);
    expect(panelCaps.supportsHoverExplain).toBe(true);
    expect(panelCaps.supportsMcp).toBe(true);
    expect(panelCaps.supportsBatchSummary).toBe(true);

    document.body.innerHTML = uiRenderer.buildUiHtml();
    expect(document.getElementById("biliscript-reading-resize-handle")).toBeNull();
    expect(document.getElementById("biliscript-reading-detach-btn")).toBeNull();
    expect(document.getElementById("biliscript-reading-close-btn")).toBeNull();
    expect(document.getElementById("biliscript-reading-chat-batch-btn")).not.toBeNull();
    expect(document.getElementById("biliscript-reading-chat-batch-popover")).not.toBeNull();
  });

  it("设置读取期间预取侧栏上下文，切换视频后保留新上下文并先应用主题", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const mockHost = createMockHost(77);
    const next = makeContext({ url: VIDEO_B_URL, bvid: "BV1test000002", clipKey: "bilibili:BV1test000002:p2" });
    const sendTabMessage = vi.fn()
      .mockResolvedValueOnce({ ok: true, context: makeContext() })
      .mockResolvedValueOnce({ ok: true, context: next })
      .mockResolvedValue({ ok: true, result: makeSubtitlesResult(next) });
    const applyPrePaintTheme = vi.fn(async () => {});
    const enterReaderShell = vi.fn(async () => {});
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { startSidePanelRuntime } = await import("../../apps/extension/src/side-panel/side-panel-runtime.js");
    const mounting = startSidePanelRuntime({
      host: mockHost.host,
      loadSettings: async () => { await gate; return { ...DEFAULT_SETTINGS }; },
      sendTabMessage,
      bindSettingsWatcher: () => {},
      applyPrePaintTheme,
      enterReaderShell
    });
    expect(sendTabMessage).toHaveBeenCalledWith(77, { type: "side-panel-bridge-get-context" });
    await flushMicrotasks();
    mockHost.emitTabUpdated({ url: VIDEO_B_URL });
    await vi.waitFor(() => expect(sendTabMessage).toHaveBeenCalledWith(77,
      expect.objectContaining({ type: "side-panel-bridge-fetch-subtitles" })));
    expect(enterReaderShell).not.toHaveBeenCalled();
    release();
    const runtime = await mounting;
    expect(applyPrePaintTheme).toHaveBeenCalledBefore(enterReaderShell);
    expect(runtime.getContext()?.url).toBe(VIDEO_B_URL);
    expect(enterReaderShell).toHaveBeenCalledWith(expect.objectContaining({ readerUrl: VIDEO_B_URL }));
    runtime.dispose();
  });

  it("侧栏绑定 tabId 上下文（含有限重试）、消费 playback-update 跟随、发 seek/setLoopRange/sync-player-subtitles", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const mockHost = createMockHost(77, VIDEO_A_URL);
    const contextA = makeContext();
    const subtitlesA = makeSubtitlesResult(contextA);

    let getContextCalls = 0;
    const sentMessages: Array<{ tabId: number; message: SidePanelBridgeContentMessage }> = [];

    const sendTabMessage = vi.fn(
      async <M extends SidePanelBridgeContentMessage>(
        tabId: number,
        message: M
      ): Promise<ResponseOf<M>> => {
        sentMessages.push({ tabId, message });
        if (message.type === "side-panel-bridge-get-context") {
          getContextCalls += 1;
          if (getContextCalls === 1) {
            throw new Error("Could not establish connection. Receiving end does not exist.");
          }
          return { ok: true, context: contextA } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-fetch-subtitles") {
          return { ok: true, result: subtitlesA } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-player-command") {
          const payload = message.payload;
          const nextPlayback: SidePanelPlaybackState = {
            currentTime: payload.command === "seek" ? payload.time : contextA.playback.currentTime,
            duration: contextA.duration,
            paused: payload.command === "pause",
            playbackRate: payload.command === "setPlaybackRate" ? payload.rate : 1,
            loopRange: payload.command === "setLoopRange" ? payload.range : null
          };
          return { ok: true, playback: nextPlayback } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-sync-player-subtitles") {
          return { ok: true } as ResponseOf<M>;
        }
        return { ok: false, error: "unexpected" } as ResponseOf<M>;
      }
    );

    const { state, clipState, transitionReaderShell } = await import(
      "../../packages/reader/src/core/state.js"
    );
    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    const { registerReaderPorts, notifyReaderPresenter, requestSubtitleRefresh } = await import(
      "../../apps/extension/src/reader/reader-bus.js"
    );
    const { seekReadingTarget, syncReadingViewPlayback } = await import(
      "../../apps/extension/src/reader/sync.js"
    );
    const syncPlaybackSpy = vi.fn((forceScroll?: boolean, overrideTime?: number) => {
      syncReadingViewPlayback(forceScroll, overrideTime);
    });
    registerReaderPorts({
      noteManualReaderInteraction: vi.fn(),
      syncReadingViewPlayback: syncPlaybackSpy,
      flushReadingSubtitleToIndex: () => true
    });

    const { startSidePanelRuntime } = await import(
      "../../apps/extension/src/side-panel/side-panel-runtime.js"
    );
    const { startSubtitleRangeLoop, disposeReaderPlayerSession } = await import(
      "../../apps/extension/src/reader/player-session.js"
    );

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS }),
      saveSettings: async () => {},
      retryDelaysMs: [0, 0],
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async () => {
        const container = document.createElement("div");
        container.id = "biliscript-root";
        container.innerHTML = uiRenderer.buildUiHtml();
        mockHost.host.root?.appendChild(container);
        const view = document.getElementById("biliscript-reading-view");
        if (view) {
          view.hidden = false;
          view.classList.add("open");
        }
        const list = document.getElementById("biliscript-reading-subtitle");
        if (list) {
          list.innerHTML = subtitlesA.subtitleBody
            .map(
              (item, index) =>
                `<div class="biliscript-reading-item" data-index="${index}" data-subtitle-index="${index}" data-seconds="${item.from}">${item.content}</div>`
            )
            .join("");
        }
        transitionReaderShell("open");
        await requestSubtitleRefresh();
      },
      ensureReaderDomain: async () => ({ focusReadingView: vi.fn() })
    });

    expect(getContextCalls).toBe(2);
    expect(state.clip.bvid).toBe("BV1test000001");
    expect(state.clip.subtitleBody).toHaveLength(3);
    expect(sentMessages.every((entry) => entry.tabId === 77)).toBe(true);

    mockHost.emitTabEvent({
      kind: "playback-update",
      playback: { currentTime: 18.5, duration: 180, paused: false, playbackRate: 1, loopRange: null }
    });
    expect(syncPlaybackSpy).toHaveBeenCalledWith(false, 18.5);
    expect(runtime.bridge?.getPlaybackState().currentTime).toBe(18.5);
    expect(
      document.querySelector('.biliscript-reading-item[data-index="1"]')?.classList.contains("is-active")
    ).toBe(true);

    const sought = seekReadingTarget(27.5, { resumePlayback: true });
    expect(sought).toBe(27.5);
    await flushMicrotasks();
    expect(
      sentMessages.some(
        (entry) =>
          entry.tabId === 77 &&
          entry.message.type === "side-panel-bridge-player-command" &&
          entry.message.payload.command === "seek" &&
          entry.message.payload.time === 27.5 &&
          entry.message.payload.autoPlay === true
      )
    ).toBe(true);

    const loopResult = await startSubtitleRangeLoop(1, 1);
    expect(loopResult?.ok).toBe(true);
    expect(
      sentMessages.some(
        (entry) =>
          entry.tabId === 77 &&
          entry.message.type === "side-panel-bridge-player-command" &&
          entry.message.payload.command === "setLoopRange" &&
          entry.message.payload.range !== null &&
          entry.message.payload.range.start === 10
      )
    ).toBe(true);

    disposeReaderPlayerSession("user-exit");
    await flushMicrotasks();
    expect(
      sentMessages.some(
        (entry) =>
          entry.tabId === 77 &&
          entry.message.type === "side-panel-bridge-player-command" &&
          entry.message.payload.command === "setLoopRange" &&
          entry.message.payload.range === null
      )
    ).toBe(true);

    clipState.applySecondarySubtitle({
      id: "translate-en",
      url: "",
      body: [
        { from: 0, to: 10, content: "First line" },
        { from: 10, to: 25, content: "Second line" }
      ]
    });
    notifyReaderPresenter({ kind: "secondary-subtitle-ready" });
    await flushMicrotasks();

    const syncCall = sentMessages.find(
      (entry) => entry.message.type === "side-panel-bridge-sync-player-subtitles"
    );
    expect(syncCall?.tabId).toBe(77);
    if (syncCall?.message.type === "side-panel-bridge-sync-player-subtitles") {
      expect(syncCall.message.secondary?.id).toBe("translate-en");
      expect(syncCall.message.secondary?.body).toHaveLength(2);
    }

    runtime.dispose();
  });

  it("收到 clip-changed 与 tab-updated 换片/刷新后自动切换会话或重连同步", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const mockHost = createMockHost(88, VIDEO_A_URL);
    const contextA = makeContext();
    const contextB = makeContext({
      url: VIDEO_B_URL,
      clipKey: "bilibili:BV1test000002:p2",
      title: "测试视频 B",
      bvid: "BV1test000002",
      cid: "3002",
      pageIndex: 2
    });
    let activeContext = contextA;

    const syncCalls: SidePanelBridgeContentMessage[] = [];
    const sendTabMessage = vi.fn(
      async <M extends SidePanelBridgeContentMessage>(
        _tabId: number,
        message: M
      ): Promise<ResponseOf<M>> => {
        if (message.type === "side-panel-bridge-get-context") {
          return { ok: true, context: activeContext } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-fetch-subtitles") {
          return { ok: true, result: makeSubtitlesResult(activeContext) } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-sync-player-subtitles") {
          syncCalls.push(message);
          return { ok: true } as ResponseOf<M>;
        }
        return { ok: true } as ResponseOf<M>;
      }
    );

    const { state, transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    const { registerReaderPorts, requestSubtitleRefresh } = await import(
      "../../apps/extension/src/reader/reader-bus.js"
    );
    registerReaderPorts({
      noteManualReaderInteraction: vi.fn(),
      syncReadingViewPlayback: vi.fn(),
      flushReadingSubtitleToIndex: () => true
    });

    const switchEvents: string[] = [];
    const urlChangeEvents: string[] = [];
    contentEventBus.on("clip:switch-start", (ev) => switchEvents.push(ev.signature));
    contentEventBus.on("host:url-change", (ev) => urlChangeEvents.push(ev.url));

    const { startSidePanelRuntime } = await import(
      "../../apps/extension/src/side-panel/side-panel-runtime.js"
    );

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS }),
      saveSettings: async () => {},
      retryDelaysMs: [0],
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async () => {
        transitionReaderShell("open");
        await requestSubtitleRefresh();
      },
      ensureReaderDomain: async () => ({ focusReadingView: vi.fn() })
    });

    expect(state.clip.bvid).toBe("BV1test000001");

    mockHost.emitTabUpdated({ url: VIDEO_A_URL, status: "complete" });
    await flushMicrotasks(10);
    expect(syncCalls).toHaveLength(1);
    expect(switchEvents).toHaveLength(0);

    activeContext = contextB;
    await requestSubtitleRefresh();
    expect(state.clip.bvid).toBe(contextA.bvid);
    expect(state.clip.subtitleFetchState).toBe("ready");
    mockHost.emitTabEvent({
      kind: "clip-changed",
      url: VIDEO_B_URL,
      clipKey: "bilibili:BV1test000002:p2"
    });
    await flushMicrotasks(10);

    expect(state.clip.bvid).toBe("BV1test000002");
    expect(state.clip.cid).toBe("3002");
    expect(state.clip.pageIndex).toBe(2);
    expect(switchEvents).toEqual(["bilibili:BV1test000002:p2"]);
    expect(urlChangeEvents).toEqual([VIDEO_B_URL]);

    runtime.dispose();
  });

  it.each([
    { phase: "保存旧会话", fetchState: "idle", flush: (gate: Promise<void>) => gate },
    { phase: "读取新字幕", fetchState: "loading", flush: () => undefined }
  ])("稍后再看换片时，$phase期间的重复通知不打断对话切换", async ({ fetchState, flush }) => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const list = "https://www.bilibili.com/list/watchlater?bvid=";
    const video = (bvid: string, cid: string) => makeContext({
      url: list + bvid, bvid, cid, clipKey: `${bvid}|1`, title: bvid
    });
    const first = video("BV1test00001", "2001");
    const next = video("BV1test00002", "3002");
    const mockHost = createMockHost(88, first.url);
    let current = first;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const sendTabMessage = async (_tabId: number, message: SidePanelBridgeContentMessage) => {
      if (message.type === "side-panel-bridge-get-context") return { ok: true, context: current };
      if (message.type === "side-panel-bridge-fetch-subtitles") {
        await gate;
        return { ok: true, result: makeSubtitlesResult(current) };
      }
      return { ok: true };
    };
    const { startSidePanelRuntime } = await import("../../apps/extension/src/side-panel/side-panel-runtime.js");
    const { registerSubtitleSessionBoundaryHooks, state } = await import("../../packages/reader/src/core/state.js");
    const { chatSessionState } = await import("../../packages/reader/src/chat/chat-state.js");
    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS }),
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async () => {
        (await import("../../apps/extension/src/ui/ui-renderer.js")).ensureUiReady({ forceRecreate: true });
      }
    });
    const { ensureReaderChatTab } = await import("../../apps/extension/src/reader/lazy-chat-tab.js");
    const chat = await ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const unregister = registerSubtitleSessionBoundaryHooks({ flush: () => flush(gate) });
    try {
      expect(chatSessionState.contextData?.bvid).toBe(first.bvid);
      current = next;
      mockHost.emitTabUpdated({ url: next.url });
      await vi.waitFor(() => {
        expect(state.clip.bvid).toBe(next.bvid);
        expect(state.clip.subtitleFetchState).toBe(fetchState);
      });
      mockHost.emitTabEvent({ kind: "clip-changed", url: next.url, clipKey: next.clipKey });
      release();
      await vi.waitFor(() => expect(chatSessionState.contextData?.bvid).toBe(next.bvid));
      await vi.waitFor(() => expect(state.clip.subtitleFetchState).toBe("ready"));
    } finally {
      release();
      unregister();
      chat.closeChatSession();
      runtime.dispose();
    }
  });

  it("视频页刷新后 query-state 返回 open:true 时自动重新挂载 side-panel-tab-bridge 恢复播放推送", async () => {
    globalThis.__BILISCRIPT_SIDE_PANEL_PAGE_STATE__ = undefined;
    setLocationUrl(VIDEO_A_URL);
    const video = document.createElement("video");
    Object.defineProperty(video, "duration", { configurable: true, get: () => 90 });
    Object.defineProperty(video, "currentTime", { configurable: true, value: 15, writable: true });
    Object.defineProperty(video, "paused", { configurable: true, get: () => false });
    document.body.appendChild(video);

    const forwardedEvents: unknown[] = [];
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        getURL: vi.fn((path = "") => `chrome-extension://test/${path}`),
        sendMessage: vi.fn((message: Record<string, unknown>, cb?: (resp: unknown) => void) => {
          if (message.type === "side-panel-query-state") {
            cb?.({ ok: true, enabled: true, open: true });
            return;
          }
          if (message.type === "side-panel-tab-event") {
            forwardedEvents.push(message.event);
            cb?.({ ok: true, delivered: true });
            return;
          }
          cb?.({ ok: true });
        }),
        onMessage: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
          hasListener: vi.fn(() => false)
        }
      },
      storage: {
        ...globalThis.chrome.storage,
        sync: {
          ...globalThis.chrome.storage.sync,
          get: vi.fn(async () => ({ readerSplitLayout: true }))
        }
      }
    });

    const bridgeMod = await import("../../apps/extension/src/reader/side-panel-tab-bridge.js");
    const { bindRuntimeEvents } = await import(
      "../../apps/extension/src/entry/message-handler.js"
    );
    const { initSidePanelPageState } = await import(
      "../../apps/extension/src/shared/side-panel-page-state.js"
    );

    bindRuntimeEvents();
    initSidePanelPageState();

    await vi.waitFor(() => {
      video.dispatchEvent(new Event("play"));
      expect(
        forwardedEvents.some(
          (ev) =>
            typeof ev === "object" &&
            ev !== null &&
            Reflect.get(ev, "kind") === "playback-update"
        )
      ).toBe(true);
    });

    bridgeMod.syncSidePanelTabBridgeOpenState(false);
  });

  it("消费 overview / quick-action / open-settings 意图，且 visibilitychange 隐藏不断流不断端口", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const mockHost = createMockHost(99, VIDEO_A_URL);
    const contextA = makeContext();

    const enteredCalls: Array<Record<string, unknown>> = [];
    const uiCommands: Array<unknown[]> = [];
    const focusSpy = vi.fn();

    const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { subscribeUiCommand } = await import("../../apps/extension/src/reader/reader-bus.js");
    subscribeUiCommand((...args) => {
      uiCommands.push(args);
    });

    const { startSidePanelRuntime } = await import(
      "../../apps/extension/src/side-panel/side-panel-runtime.js"
    );

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage: async <M extends SidePanelBridgeContentMessage>(
        _tabId: number,
        message: M
      ): Promise<ResponseOf<M>> => {
        if (message.type === "side-panel-bridge-get-context") {
          return { ok: true, context: contextA } as ResponseOf<M>;
        }
        return { ok: true, result: makeSubtitlesResult(contextA) } as ResponseOf<M>;
      },
      loadSettings: async () => ({ ...DEFAULT_SETTINGS }),
      saveSettings: async () => {},
      retryDelaysMs: [0],
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async (opts) => {
        enteredCalls.push(opts as unknown as Record<string, unknown>);
        transitionReaderShell("open");
      },
      ensureReaderDomain: async () => ({ focusReadingView: focusSpy })
    });

    mockHost.emitIntent({ action: "overview", manual: true, readerUrl: VIDEO_A_URL });
    mockHost.emitIntent({
      action: "quick-action",
      readerUrl: VIDEO_A_URL,
      chat: { prompt: "总结这个视频", mode: "summary", turnKind: "player-ai" }
    });
    mockHost.emitIntent({ action: "open-settings", section: "appearance" });
    mockHost.emitIntent({ action: "focus" });

    await vi.waitFor(() => {
      expect(focusSpy).toHaveBeenCalledTimes(1);
    });

    expect(enteredCalls).toContainEqual(
      expect.objectContaining({ intent: "overview", readerUrl: VIDEO_A_URL })
    );
    expect(enteredCalls).toContainEqual(
      expect.objectContaining({
        intent: "chat",
        prompt: "总结这个视频",
        chatMode: "summary",
        chatTurnKind: "player-ai"
      })
    );
    expect(uiCommands).toContainEqual(["open-settings", { target: "appearance" }]);
    expect(focusSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden"
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks(6);

    expect(mockHost.isDisposed()).toBe(false);
    expect(mockHost.host.dispose).not.toHaveBeenCalled();

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible"
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks(6);
    expect(mockHost.isDisposed()).toBe(false);

    runtime.dispose();
    expect(mockHost.isDisposed()).toBe(true);
  });

  it("侧栏看点连播（startRangeSequence）消费 playback-update 自动跨段推进，尾段触发 pause 与 onComplete 且解绑订阅", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const mockHost = createMockHost(81, VIDEO_A_URL);
    const contextA = makeContext({
      playback: { currentTime: 0, duration: 180, paused: false, playbackRate: 1, loopRange: null }
    });

    const playerCommands: Array<Record<string, unknown>> = [];
    const sendTabMessage = vi.fn(
      async <M extends SidePanelBridgeContentMessage>(
        _tabId: number,
        message: M
      ): Promise<ResponseOf<M>> => {
        if (message.type === "side-panel-bridge-get-context") {
          return { ok: true, context: contextA } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-fetch-subtitles") {
          return { ok: true, result: makeSubtitlesResult(contextA) } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-player-command") {
          playerCommands.push(message.payload as unknown as Record<string, unknown>);
          const payload = message.payload;
          return {
            ok: true,
            playback: {
              currentTime: payload.command === "seek" ? payload.time : 40,
              duration: 180,
              paused: payload.command === "pause",
              playbackRate: 1,
              loopRange: null
            }
          } as ResponseOf<M>;
        }
        return { ok: true } as ResponseOf<M>;
      }
    );

    const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { startSidePanelRuntime } = await import(
      "../../apps/extension/src/side-panel/side-panel-runtime.js"
    );
    const { createVideoPlayerController } = await import(
      "../../apps/extension/src/reader/video-player-controller.js"
    );

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS }),
      saveSettings: async () => {},
      retryDelaysMs: [0],
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async () => {
        transitionReaderShell("open");
      },
      ensureReaderDomain: async () => ({ focusReadingView: vi.fn() })
    });

    const controller = createVideoPlayerController({
      getBridge: () => runtime.bridge,
      getSite: () => "bilibili",
      getDurationFallback: () => 180,
      getVideoKey: () => "bilibili:BV1test000001:p1"
    });

    const onSegmentChange = vi.fn();
    const onComplete = vi.fn();
    const onStop = vi.fn();

    const startRes = await controller.startRangeSequence(
      [
        { from: 10, to: 20, label: "第一段" },
        { from: 30, to: 40, label: "第二段" }
      ],
      { onSegmentChange, onComplete, onStop }
    );
    expect(startRes.ok).toBe(true);
    expect(onSegmentChange).toHaveBeenNthCalledWith(1, 0, { from: 10, to: 20, label: "第一段" });
    expect(playerCommands).toEqual([{ command: "seek", time: 10, autoPlay: true }]);

    mockHost.emitTabEvent({
      kind: "playback-update",
      playback: { currentTime: 15, duration: 180, paused: false, playbackRate: 1, loopRange: null }
    });
    expect(onSegmentChange).toHaveBeenCalledTimes(1);

    mockHost.emitTabEvent({
      kind: "playback-update",
      playback: { currentTime: 20, duration: 180, paused: true, playbackRate: 1, loopRange: null }
    });
    expect(onSegmentChange).toHaveBeenCalledTimes(1);

    mockHost.emitTabEvent({
      kind: "playback-update",
      playback: { currentTime: 19.95, duration: 180, paused: false, playbackRate: 1, loopRange: null }
    });
    await flushMicrotasks();
    expect(onSegmentChange).toHaveBeenNthCalledWith(2, 1, { from: 30, to: 40, label: "第二段" });
    expect(playerCommands).toContainEqual({ command: "seek", time: 30, autoPlay: true });
    expect(controller.getRangeState()).toMatchObject({ mode: "sequence", activeIndex: 1 });

    mockHost.emitTabEvent({
      kind: "playback-update",
      playback: { currentTime: 40, duration: 180, paused: false, playbackRate: 1, loopRange: null }
    });
    await flushMicrotasks();
    expect(playerCommands).toContainEqual({ command: "pause" });
    expect(onStop).toHaveBeenCalledWith("completed");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(controller.getRangeState()).toEqual({ mode: "idle" });

    const countAfterComplete = playerCommands.length;
    mockHost.emitTabEvent({
      kind: "playback-update",
      playback: { currentTime: 45, duration: 180, paused: false, playbackRate: 1, loopRange: null }
    });
    expect(playerCommands).toHaveLength(countAfterComplete);

    controller.dispose();
    runtime.dispose();
  });

  it("desktopPlayer 切集方法在原生侧边栏下经桥接透传，ASR 抑制与切集保序并在侧栏关闭时自动复位", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const mockHost = createMockHost(91, VIDEO_A_URL);
    const contextA = makeContext();
    const callOrder: string[] = [];
    let releaseSuppress!: () => void;

    const sendTabMessage = vi.fn(
      async <M extends SidePanelBridgeContentMessage>(
        _tabId: number,
        message: M
      ): Promise<ResponseOf<M>> => {
        if (message.type === "side-panel-bridge-get-context") {
          return { ok: true, context: contextA } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-set-auto-asr-suppressed") {
          callOrder.push(`suppress:${message.suppressed}`);
          if (message.suppressed) {
            await new Promise<void>((resolve) => {
              releaseSuppress = resolve;
            });
          }
          return { ok: true, suppressed: message.suppressed } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-player-command") {
          callOrder.push(`player:${message.payload.command}`);
          if (message.payload.command === "canAdvanceToNextVideo") {
            return { ok: true, playback: contextA.playback, canAdvance: true } as ResponseOf<M>;
          }
          if (message.payload.command === "advanceToNextVideo") {
            return {
              ok: true,
              playback: contextA.playback,
              advanceResult: { triggered: true }
            } as ResponseOf<M>;
          }
          return { ok: true, playback: contextA.playback } as ResponseOf<M>;
        }
        return { ok: true } as ResponseOf<M>;
      }
    );

    const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    const { desktopPlayer } = await import("../../apps/extension/src/reader/sync.js");
    const { startSidePanelRuntime } = await import(
      "../../apps/extension/src/side-panel/side-panel-runtime.js"
    );

    const closedEvents: boolean[] = [];
    const unsubState = contentEventBus.on("side-panel:state-changed", ({ open }) => {
      closedEvents.push(open);
    });

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS }),
      saveSettings: async () => {},
      retryDelaysMs: [0],
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async () => {
        transitionReaderShell("open");
      },
      ensureReaderDomain: async () => ({ focusReadingView: vi.fn() })
    });

    expect(await desktopPlayer.canAdvanceToNextVideo!()).toBe(true);

    const suppressPromise = runtime.bridge!.setAutoAsrSuppressed(true);
    const advancePromise = desktopPlayer.advanceToNextVideo!();
    await flushMicrotasks();
    expect(callOrder).toEqual(["player:canAdvanceToNextVideo", "suppress:true"]);

    releaseSuppress();
    await suppressPromise;
    expect(await advancePromise).toEqual({ triggered: true });
    expect(callOrder).toEqual([
      "player:canAdvanceToNextVideo",
      "suppress:true",
      "player:advanceToNextVideo"
    ]);

    mockHost.emitClose("toggle");
    await flushMicrotasks();
    expect(closedEvents).toContain(false);
    expect(callOrder).toContain("suppress:false");
    unsubState();
  });

  it("bridge.navigateVideoTab 仅对合法受支持视频页原位更新绑定 tabId、拒绝非法协议且不改侧栏自身地址（#233）", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const panelUrl = "https://www.bilibili.com/side-panel.html";
    setLocationUrl(panelUrl);

    const mockHost = createMockHost(95, VIDEO_A_URL);
    const contextA = makeContext();
    const contextB = makeContext({
      url: VIDEO_B_URL,
      clipKey: "bilibili:BV1test000002:p2",
      title: "测试视频 B",
      bvid: "BV1test000002",
      cid: "3002",
      pageIndex: 2
    });
    let activeContext = contextA;

    const updatedTabs: Array<{ tabId: number; url: string }> = [];
    const updateTab = vi.fn(async (tabId: number, props: { url: string }) => {
      updatedTabs.push({ tabId, url: props.url });
      if (props.url === VIDEO_B_URL) {
        activeContext = contextB;
        mockHost.emitTabUpdated({ tabId, url: VIDEO_B_URL, status: "complete" });
      }
      return { id: tabId, url: props.url };
    });

    const sendTabMessage = vi.fn(
      async <M extends SidePanelBridgeContentMessage>(
        _tabId: number,
        message: M
      ): Promise<ResponseOf<M>> => {
        if (message.type === "side-panel-bridge-get-context") {
          return { ok: true, context: activeContext } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-fetch-subtitles") {
          return { ok: true, result: makeSubtitlesResult(activeContext) } as ResponseOf<M>;
        }
        return { ok: true } as ResponseOf<M>;
      }
    );

    const { state, transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    const { startSidePanelRuntime } = await import(
      "../../apps/extension/src/side-panel/side-panel-runtime.js"
    );

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage,
      updateTab,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS }),
      saveSettings: async () => {},
      retryDelaysMs: [0],
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async () => {
        transitionReaderShell("open");
      },
      ensureReaderDomain: async () => ({ focusReadingView: vi.fn() })
    });

    expect(await runtime.bridge!.navigateVideoTab("javascript:alert(1)")).toBe(false);
    expect(await runtime.bridge!.navigateVideoTab("data:text/html,<h1>x</h1>")).toBe(false);
    expect(await runtime.bridge!.navigateVideoTab("chrome-extension://abc/side-panel.html")).toBe(false);
    expect(await runtime.bridge!.navigateVideoTab("https://example.com/video/BV1test000002/")).toBe(false);
    expect(updateTab).not.toHaveBeenCalled();

    expect(await runtime.bridge!.navigateVideoTab(VIDEO_B_URL)).toBe(true);
    expect(updatedTabs).toEqual([{ tabId: 95, url: VIDEO_B_URL }]);
    expect(location.href).toBe(panelUrl);

    await vi.waitFor(() => {
      expect(state.clip.bvid).toBe("BV1test000002");
      expect(state.clip.pageIndex).toBe(2);
    });
    expect(mockHost.isDisposed()).toBe(false);

    const ytUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    expect(await runtime.bridge!.navigateVideoTab(ytUrl)).toBe(true);
    expect(updatedTabs.at(-1)).toEqual({ tabId: 95, url: ytUrl });

    runtime.dispose();
    const countAfterDispose = updatedTabs.length;
    expect(await runtime.bridge!.navigateVideoTab(VIDEO_A_URL)).toBe(false);
    expect(updatedTabs).toHaveLength(countAfterDispose);
  });

  it("原生侧边栏 YouTube runOnDemandAsr 遵守三档 ASR 策略、传递 onDemandAsr 标志、映射失败原因并响应中止信号", async () => {
    const { registerSidePanelBridgeRuntime } = await import(
      "../../apps/extension/src/shared/side-panel-runtime-hooks.js"
    );
    const { state, clipState } = await import("../../packages/reader/src/core/state.js");
    const { runOnDemandAsr } = await import("../../apps/extension/src/asr/asr-trigger.js");

    clipState.setSite("youtube");
    clipState.setBvid("yt_dQw4w9WgXcQ");
    clipState.setCid("yt");
    clipState.setFetchRunId(11);

    const fetchSubtitlesMock = vi.fn();
    const cancelAsrMock = vi.fn(async () => true);
    const unregister = registerSidePanelBridgeRuntime({
      tabId: 96,
      getVideoUrl: () => "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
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
      fetchSubtitles: fetchSubtitlesMock,
      cancelAsr: cancelAsrMock,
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
      state.setSettings({ ...DEFAULT_SETTINGS, asrAutoFallback: "manual" });
      expect(await runOnDemandAsr({ runId: 11 })).toBe("skip");
      expect(fetchSubtitlesMock).not.toHaveBeenCalled();

      state.setSettings({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" });
      fetchSubtitlesMock.mockResolvedValueOnce({
        subtitleFetchState: "ready",
        subtitles: [],
        subtitleBody: [{ from: 0, to: 5, content: "ASR subtitle" }],
        rawSubtitleBody: [{ from: 0, to: 5, content: "ASR subtitle" }],
        selectedSubtitleLang: "asr",
        selectedSubtitleId: "asr",
        selectedSubtitleUrl: "",
        chapters: []
      });
      expect(await runOnDemandAsr({ runId: 11 })).toBe("done");
      expect(fetchSubtitlesMock).toHaveBeenCalledWith({
        onDemandAsr: true,
        requestId: expect.any(String)
      });

      fetchSubtitlesMock.mockResolvedValueOnce({
        subtitleFetchState: "empty",
        subtitles: [],
        subtitleBody: [],
        rawSubtitleBody: [],
        selectedSubtitleLang: "",
        selectedSubtitleId: "",
        selectedSubtitleUrl: "",
        chapters: [],
        noSubtitleReason: "asr-disabled"
      });
      expect(await runOnDemandAsr({ runId: 11 })).toBe("skip");

      fetchSubtitlesMock.mockResolvedValueOnce({
        subtitleFetchState: "empty",
        subtitles: [],
        subtitleBody: [],
        rawSubtitleBody: [],
        selectedSubtitleLang: "",
        selectedSubtitleId: "",
        selectedSubtitleUrl: "",
        chapters: [],
        noSubtitleReason: "asr-empty"
      });
      expect(await runOnDemandAsr({ runId: 11 })).toBe("empty");

      fetchSubtitlesMock.mockResolvedValueOnce({
        subtitleFetchState: "empty",
        subtitles: [],
        subtitleBody: [],
        rawSubtitleBody: [],
        selectedSubtitleLang: "",
        selectedSubtitleId: "",
        selectedSubtitleUrl: "",
        chapters: [],
        noSubtitleReason: "asr-failed"
      });
      expect(await runOnDemandAsr({ runId: 11 })).toBe("error");

      let abortedRequestId = "";
      fetchSubtitlesMock.mockImplementationOnce((opts?: { requestId?: string }) => {
        abortedRequestId = String(opts?.requestId || "");
        return new Promise(() => {});
      });
      const ac = new AbortController();
      const abortPromise = runOnDemandAsr({ runId: 11, signal: ac.signal });
      await vi.waitFor(() => expect(abortedRequestId.length).toBeGreaterThan(0));
      ac.abort();
      expect(await abortPromise).toBe("skip");
      expect(cancelAsrMock).toHaveBeenCalledWith(abortedRequestId);
    } finally {
      unregister();
    }
  });

  it("YouTube 侧栏按需 ASR 本地 AbortSignal 中止时向视频页发送匹配 requestId 的远端取消、阻止滞后回写且不误杀新转写", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const ytUrl = "https://www.youtube.com/watch?v=cancelTest01";
    const ytContext = makeContext({
      url: ytUrl,
      site: "youtube",
      clipKey: "youtube|yt_cancelTest01|yt",
      title: "YouTube 取消测试视频",
      bvid: "yt_cancelTest01",
      cid: "yt",
      pageIndex: 1,
      totalPages: 1,
      youtubeVideoId: "cancelTest01",
      subtitleFetchState: "empty",
      subtitlesReady: false
    });
    delete ytContext.aid;
    delete ytContext.pages;
    const mockHost = createMockHost(97, ytUrl);

    const sentMessages: SidePanelBridgeContentMessage[] = [];
    const remoteTasks = new Map<
      string,
      {
        aborted: boolean;
        resolve: (value: { ok: true; result: SidePanelBridgeSubtitlesResult }) => void;
      }
    >();

    const sendTabMessage = vi.fn(
      async <M extends SidePanelBridgeContentMessage>(
        _tabId: number,
        message: M
      ): Promise<ResponseOf<M>> => {
        sentMessages.push(message);
        if (message.type === "side-panel-bridge-get-context") {
          return { ok: true, context: ytContext } as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-fetch-subtitles") {
          if (!message.onDemandAsr) {
            return {
              ok: true,
              result: makeSubtitlesResult(ytContext, {
                subtitleFetchState: "empty",
                subtitles: [],
                subtitleBody: [],
                rawSubtitleBody: [],
                aiSubtitleBody: [],
                noSubtitleReason: "asr-disabled"
              })
            } as ResponseOf<M>;
          }
          const reqKey = message.requestId ?? `missing-id-${remoteTasks.size + 1}`;
          return (await new Promise<{ ok: true; result: SidePanelBridgeSubtitlesResult }>((resolve) => {
            remoteTasks.set(reqKey, { aborted: false, resolve });
          })) as ResponseOf<M>;
        }
        if (message.type === "side-panel-bridge-cancel-asr") {
          const task = remoteTasks.get(message.requestId);
          if (task) {
            task.aborted = true;
            return { ok: true, cancelled: true } as ResponseOf<M>;
          }
          return { ok: true, cancelled: false } as ResponseOf<M>;
        }
        return { ok: true } as ResponseOf<M>;
      }
    );

    const { state, clipState, transitionReaderShell } = await import(
      "../../packages/reader/src/core/state.js"
    );
    const { startSidePanelRuntime } = await import(
      "../../apps/extension/src/side-panel/side-panel-runtime.js"
    );
    const { runOnDemandAsr } = await import("../../apps/extension/src/asr/asr-trigger.js");

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" }),
      saveSettings: async () => {},
      retryDelaysMs: [0],
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async () => {
        transitionReaderShell("open");
      },
      ensureReaderDomain: async () => ({ focusReadingView: vi.fn() })
    });

    try {
      clipState.setSite("youtube");
      clipState.setBvid("yt_cancelTest01");
      clipState.setCid("yt");
      clipState.setFetchRunId(21);
      clipState.setSubtitleFetchState("empty");
      clipState.setNoSubtitleReason("asr-disabled");
      clipState.setSubtitleBody([]);
      state.setSettings({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" });

      const firstAbort = new AbortController();
      const firstRun = runOnDemandAsr({ runId: 21, signal: firstAbort.signal });

      await vi.waitFor(() => {
        expect(
          sentMessages.filter((m) => m.type === "side-panel-bridge-fetch-subtitles" && m.onDemandAsr)
        ).toHaveLength(1);
      });

      const firstFetchMsg = sentMessages.find(
        (m): m is Extract<SidePanelBridgeContentMessage, { type: "side-panel-bridge-fetch-subtitles" }> =>
          m.type === "side-panel-bridge-fetch-subtitles" && m.onDemandAsr === true
      );
      expect(typeof firstFetchMsg?.requestId).toBe("string");
      const firstRequestId = String(firstFetchMsg?.requestId || "");
      expect(firstRequestId.length).toBeGreaterThan(0);

      const { ensureOnDemandAsrSubtitle } = await import(
        "../../apps/extension/src/asr/asr-trigger.js"
      );

      firstAbort.abort();
      expect(clipState.subtitleFetchState).toBe("empty");

      const sameTickSecondAbort = new AbortController();
      const sameTickSecond = ensureOnDemandAsrSubtitle({
        runId: 21,
        signal: sameTickSecondAbort.signal,
        deps: {
          readSettings: async () => ({ asrAutoFallback: "on-demand" }),
          isTranscribing: () => false
        }
      });

      expect(await firstRun).toBe("skip");
      await vi.waitFor(() => {
        const cancelMsgs = sentMessages.filter((m) => m.type === "side-panel-bridge-cancel-asr");
        expect(cancelMsgs).toEqual([
          { type: "side-panel-bridge-cancel-asr", requestId: firstRequestId }
        ]);
      });
      expect(remoteTasks.get(firstRequestId)?.aborted).toBe(true);

      await vi.waitFor(() => {
        expect(
          sentMessages.filter((m) => m.type === "side-panel-bridge-fetch-subtitles" && m.onDemandAsr)
        ).toHaveLength(2);
      });
      const secondFetchMsg = sentMessages
        .filter(
          (m): m is Extract<SidePanelBridgeContentMessage, { type: "side-panel-bridge-fetch-subtitles" }> =>
            m.type === "side-panel-bridge-fetch-subtitles" && m.onDemandAsr === true
        )
        .at(-1);
      const secondRequestId = String(secondFetchMsg?.requestId || "");
      expect(secondRequestId).not.toBe(firstRequestId);
      expect(remoteTasks.get(secondRequestId)?.aborted).toBe(false);

      remoteTasks.get(firstRequestId)?.resolve({
        ok: true,
        result: makeSubtitlesResult(ytContext, {
          subtitleFetchState: "ready",
          subtitleBody: [{ from: 0, to: 5, content: "滞后脏字幕" }],
          rawSubtitleBody: [{ from: 0, to: 5, content: "滞后脏字幕" }],
          aiSubtitleBody: [{ from: 0, to: 5, content: "滞后脏字幕" }]
        })
      });
      await flushMicrotasks();
      expect(clipState.subtitleBody).toEqual([]);

      remoteTasks.get(secondRequestId)?.resolve({
        ok: true,
        result: makeSubtitlesResult(ytContext, {
          subtitleFetchState: "ready",
          subtitleBody: [{ from: 0, to: 6, content: "新转写字幕" }],
          rawSubtitleBody: [{ from: 0, to: 6, content: "新转写字幕" }],
          aiSubtitleBody: [{ from: 0, to: 6, content: "新转写字幕" }]
        })
      });
      expect(await sameTickSecond).toEqual({ ok: true, status: "transcribed" });
      expect(clipState.subtitleBody).toEqual([{ from: 0, to: 6, content: "新转写字幕" }]);

      clipState.setSubtitleBody([]);
      clipState.setNoSubtitleReason("asr-disabled");
      clipState.setSubtitleFetchState("empty");
      const overlapFirst = runtime.bridge!.fetchSubtitles({ onDemandAsr: true });
      expect(clipState.subtitleFetchState).toBe("loading");
      const overlapSecondAbort = new AbortController();
      const overlapSecond = runtime.bridge!.fetchSubtitles({
        onDemandAsr: true,
        signal: overlapSecondAbort.signal
      });
      overlapSecondAbort.abort();
      expect(clipState.subtitleFetchState).toBe("empty");
      await expect(overlapSecond).resolves.toBeNull();
      void overlapFirst;

      const thirdRun = runtime.bridge!.fetchSubtitles({ onDemandAsr: true });
      await vi.waitFor(() => {
        expect(
          sentMessages.filter((m) => m.type === "side-panel-bridge-fetch-subtitles" && m.onDemandAsr)
        ).toHaveLength(5);
      });
      const thirdFetchMsg = sentMessages
        .filter(
          (m): m is Extract<SidePanelBridgeContentMessage, { type: "side-panel-bridge-fetch-subtitles" }> =>
            m.type === "side-panel-bridge-fetch-subtitles" && m.onDemandAsr === true
        )
        .at(-1);
      const thirdRequestId = String(thirdFetchMsg?.requestId || "");
      runtime.dispose();
      await expect(thirdRun).resolves.toBeNull();
      await vi.waitFor(() => {
        expect(sentMessages).toContainEqual({
          type: "side-panel-bridge-cancel-asr",
          requestId: thirdRequestId
        });
      });
    } finally {
      runtime.dispose();
    }
  });

  it("beforeunload 与 pagehide 均触发幂等 dispose，确保 window.close 路径仅清理一次", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    const mockHost = createMockHost(73, VIDEO_A_URL);
    const contextA = makeContext();
    const { startSidePanelRuntime } = await import(
      "../../apps/extension/src/side-panel/side-panel-runtime.js"
    );

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      sendTabMessage: async <M extends SidePanelBridgeContentMessage>(
        _tabId: number,
        _message: M
      ): Promise<ResponseOf<M>> => ({ ok: true, context: contextA }) as ResponseOf<M>,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS }),
      saveSettings: async () => {},
      retryDelaysMs: [0],
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      enterReaderShell: async () => {},
      ensureReaderDomain: async () => ({ focusReadingView: vi.fn() })
    });

    window.dispatchEvent(new Event("beforeunload"));
    expect(mockHost.isDisposed()).toBe(true);
    expect(mockHost.host.dispose).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event("pagehide"));
    expect(mockHost.host.dispose).toHaveBeenCalledTimes(1);

    runtime.dispose();
  });
});
