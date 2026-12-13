// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createNoopSidePanelController,
  createSidePanelController,
  type SidePanelApiAdapter,
  type SidePanelSettingsSnapshot,
  type SidePanelTabRef
} from "../../apps/extension/src/core/side-panel-controller.js";
import {
  SIDE_PANEL_PAGE_PATH,
  SIDE_PANEL_PORT_NAME
} from "../../apps/extension/src/shared/side-panel-protocol.js";
import { installSidePanelChunkLoader } from "../../apps/extension/src/side-panel/chunk-loader.js";
import { mountSidePanelHost } from "../../apps/extension/src/side-panel/host-bootstrap.js";

const BILI_VIDEO_A = "https://www.bilibili.com/video/BV1xx411c7mD/";
const BILI_VIDEO_B = "https://www.bilibili.com/video/BV1yy411c7mD/?p=2";
const YT_VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const BILI_HOME = "https://www.bilibili.com/";
const BILI_LIVE = "https://live.bilibili.com/12345";

interface FakePort {
  port: chrome.runtime.Port;
  posted: unknown[];
  emitMessage: (msg: unknown) => void;
  emitDisconnect: () => void;
  disconnected: boolean;
}

function createFakePort(name: string = SIDE_PANEL_PORT_NAME): FakePort {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: unknown[] = [];
  const state: FakePort = {
    posted,
    disconnected: false,
    port: {
      name,
      postMessage: vi.fn((msg: unknown) => {
        posted.push(msg);
      }),
      disconnect: vi.fn(() => {
        if (state.disconnected) return;
        state.disconnected = true;
        for (const fn of [...disconnectListeners]) {
          fn();
        }
      }),
      onMessage: {
        addListener: (fn: (msg: unknown) => void) => {
          messageListeners.add(fn);
        },
        removeListener: (fn: (msg: unknown) => void) => {
          messageListeners.delete(fn);
        }
      },
      onDisconnect: {
        addListener: (fn: () => void) => {
          disconnectListeners.add(fn);
        },
        removeListener: (fn: () => void) => {
          disconnectListeners.delete(fn);
        }
      }
    },
    emitMessage(msg: unknown) {
      for (const fn of [...messageListeners]) {
        fn(msg);
      }
    },
    emitDisconnect() {
      state.disconnected = true;
      for (const fn of [...disconnectListeners]) {
        fn();
      }
    }
  };
  return state;
}

function createHarness(options?: {
  initialSettings?: SidePanelSettingsSnapshot;
  tabs?: SidePanelTabRef[];
  sidePanelOverride?: SidePanelApiAdapter | undefined;
}) {
  const calls: string[] = [];
  const sidePanel: SidePanelApiAdapter = {
    setOptions: vi.fn(async (opts: chrome.sidePanel.PanelOptions) => {
      calls.push(`setOptions:${JSON.stringify(opts)}`);
    }),
    setPanelBehavior: vi.fn(async (behavior: chrome.sidePanel.PanelBehavior) => {
      calls.push(`setPanelBehavior:${JSON.stringify(behavior)}`);
    }),
    open: vi.fn(async (opts: chrome.sidePanel.OpenOptions) => {
      calls.push(`open:${JSON.stringify(opts)}`);
    })
  };
  const hasOverride = options !== undefined && "sidePanelOverride" in options;
  const activeSidePanel = hasOverride ? options.sidePanelOverride : sidePanel;

  let settings: SidePanelSettingsSnapshot = options?.initialSettings ?? {
    readerSplitLayout: true
  };
  let tabs: SidePanelTabRef[] = options?.tabs ?? [];
  const notifyTabStateChanged = vi.fn(async (_tabId: number, _open: boolean) => {});
  const persistSidePanelMode = vi.fn(async (_enabled: boolean) => {});
  const restoreOverlayInTab = vi.fn(async (_tabId: number, _migration?: unknown) => {});
  const clearUnsupportedPageFeedback = vi.fn(async (_tabId: number) => {});
  const logWarn = vi.fn();

  const controller = createSidePanelController({
    getSidePanel: () => activeSidePanel,
    readSettings: vi.fn(async () => settings),
    queryAllTabs: vi.fn(async () => tabs),
    notifyTabStateChanged,
    persistSidePanelMode,
    restoreOverlayInTab,
    clearUnsupportedPageFeedback,
    logWarn
  });

  return {
    controller,
    sidePanel,
    calls,
    notifyTabStateChanged,
    persistSidePanelMode,
    restoreOverlayInTab,
    clearUnsupportedPageFeedback,
    logWarn,
    setTabs(next: SidePanelTabRef[]) {
      tabs = next;
    },
    setSettings(next: SidePanelSettingsSnapshot) {
      settings = next;
    }
  };
}

describe("side-panel-controller（后台 Tab-scoped 侧边栏控制器）", () => {
  it("初始化时禁用全局侧边栏与 openPanelOnActionClick，并按当前所有标签页对账启用/禁用", async () => {
    const { controller, sidePanel } = createHarness({
      initialSettings: { readerSplitLayout: true },
      tabs: [
        { id: 10, url: BILI_VIDEO_A },
        { id: 11, url: YT_VIDEO },
        { id: 12, url: BILI_HOME },
        { id: 13, url: BILI_LIVE }
      ]
    });

    await controller.initialize();

    expect(sidePanel.setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: false });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ enabled: false });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 10,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 11,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 12, enabled: false });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 13, enabled: false });
    expect(controller.isModeEnabled()).toBe(true);
  });

  it("同标签页视频换片保持 enabled:true 并推送 side-panel-tab-updated，离页导航立即禁用并关闭侧栏", async () => {
    const { controller, sidePanel } = createHarness({
      initialSettings: { readerSplitLayout: true }
    });
    await controller.initialize();

    const fakePort = createFakePort();
    expect(controller.attachPort(fakePort.port)).toBe(true);
    fakePort.emitMessage({ type: "side-panel-hello", tabId: 21, windowId: 1 });
    vi.mocked(sidePanel.setOptions).mockClear();

    controller.handleTabUpdated(21, { url: BILI_VIDEO_B }, { id: 21, url: BILI_VIDEO_B });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 21,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });
    expect(fakePort.posted).toContainEqual({
      type: "side-panel-tab-updated",
      tabId: 21,
      url: BILI_VIDEO_B
    });
    expect(
      fakePort.posted.some((m) => typeof m === "object" && m !== null && Reflect.get(m, "type") === "side-panel-close")
    ).toBe(false);

    vi.mocked(sidePanel.setOptions).mockClear();
    controller.handleTabUpdated(21, { url: BILI_HOME }, { id: 21, url: BILI_HOME });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 21, enabled: false });
    expect(fakePort.posted).toContainEqual({
      type: "side-panel-close",
      reason: "unsupported-navigation"
    });
  });

  it("工具栏图标与 Alt+B 零前置异步同步打开侧栏；已打开时下发关闭指令且保留 enabled:true；非视频页回退", async () => {
    const { controller, sidePanel } = createHarness({
      initialSettings: { readerSplitLayout: true }
    });
    await controller.initialize();
    vi.mocked(sidePanel.setOptions).mockClear();
    vi.mocked(sidePanel.open).mockClear();

    expect(controller.handleActionClick({ id: 30, url: BILI_HOME })).toBe(false);
    expect(sidePanel.open).not.toHaveBeenCalled();

    const openStartedBeforeMicrotask = { called: false };
    vi.mocked(sidePanel.open).mockImplementationOnce(async () => {
      openStartedBeforeMicrotask.called = true;
    });
    expect(controller.handleActionClick({ id: 31, url: BILI_VIDEO_A })).toBe(true);
    expect(openStartedBeforeMicrotask.called).toBe(true);
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 31 });

    const fakePort = createFakePort();
    controller.attachPort(fakePort.port);
    fakePort.emitMessage({ type: "side-panel-hello", tabId: 31 });
    expect(fakePort.posted).toContainEqual({
      type: "side-panel-intent",
      tabId: 31,
      intent: { action: "open", readerUrl: BILI_VIDEO_A }
    });

    vi.mocked(sidePanel.setOptions).mockClear();
    vi.mocked(sidePanel.open).mockClear();
    expect(controller.handleActionClick({ id: 31, url: BILI_VIDEO_A })).toBe(true);
    expect(fakePort.posted).toContainEqual({ type: "side-panel-close", reason: "toggle" });
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith({ tabId: 31, enabled: false });
    expect(sidePanel.open).not.toHaveBeenCalled();

    fakePort.emitDisconnect();
    expect(controller.handleCommand("toggle-reader", { id: 31, url: BILI_VIDEO_A })).toBe("handled");
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 31 });

    const port2 = createFakePort();
    controller.attachPort(port2.port);
    port2.emitMessage({ type: "side-panel-hello", tabId: 31 });
    vi.mocked(sidePanel.setOptions).mockClear();
    expect(controller.handleCommand("toggle-reader", { id: 31, url: BILI_VIDEO_A })).toBe("handled");
    expect(port2.posted).toContainEqual({ type: "side-panel-close", reason: "toggle" });
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith({ tabId: 31, enabled: false });
  });

  it("Alt+G 未开时同步开侧栏并在握手后投递 overview 意图；已开时不关闭并直接下发 overview", async () => {
    const { controller, sidePanel } = createHarness({
      initialSettings: { readerSplitLayout: true }
    });
    await controller.initialize();
    vi.mocked(sidePanel.open).mockClear();

    expect(controller.handleCommand("generate-overview", { id: 40, url: YT_VIDEO })).toBe("handled");
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 40 });

    const fakePort = createFakePort();
    controller.attachPort(fakePort.port);
    fakePort.emitMessage({ type: "side-panel-hello", tabId: 40 });
    expect(fakePort.posted).toContainEqual({
      type: "side-panel-intent",
      tabId: 40,
      intent: { action: "overview", manual: true, readerUrl: YT_VIDEO }
    });

    fakePort.posted.length = 0;
    vi.mocked(sidePanel.open).mockClear();
    expect(controller.handleCommand("generate-overview", { id: 40, url: YT_VIDEO })).toBe("handled");
    expect(sidePanel.open).not.toHaveBeenCalled();
    expect(fakePort.posted).toEqual([
      {
        type: "side-panel-intent",
        tabId: 40,
        intent: { action: "overview", manual: true, readerUrl: YT_VIDEO }
      }
    ]);
  });

  it("内容脚本 side-panel-open-request 未开时零前置异步调 open 并握手投递意图，已开时不关闭且直接下发意图", async () => {
    const { controller, sidePanel } = createHarness({
      initialSettings: { readerSplitLayout: true }
    });
    await controller.initialize();
    vi.mocked(sidePanel.open).mockClear();

    let resolveReply1: ((value: unknown) => void) | undefined;
    const reply1Done = new Promise<unknown>((resolve) => {
      resolveReply1 = resolve;
    });
    const reply1 = vi.fn((resp: unknown) => {
      resolveReply1?.(resp);
    });
    let openInvokedSync = false;
    vi.mocked(sidePanel.open).mockImplementationOnce(async () => {
      openInvokedSync = true;
    });

    const decision1 = controller.handleOpenRequest(
      {
        type: "side-panel-open-request",
        intent: { action: "quick-action", chat: { prompt: "总结重点" } }
      },
      { tab: { id: 50, url: BILI_VIDEO_A } },
      reply1
    );
    expect(decision1).toBe("hold");
    expect(openInvokedSync).toBe(true);
    await expect(reply1Done).resolves.toEqual({ ok: true, alreadyOpen: false });

    const fakePort = createFakePort();
    controller.attachPort(fakePort.port);
    fakePort.emitMessage({ type: "side-panel-hello", tabId: 50 });
    expect(fakePort.posted).toContainEqual({
      type: "side-panel-intent",
      tabId: 50,
      intent: { action: "quick-action", chat: { prompt: "总结重点" } }
    });

    fakePort.posted.length = 0;
    vi.mocked(sidePanel.open).mockClear();
    const reply2 = vi.fn();
    const decision2 = controller.handleOpenRequest(
      {
        type: "side-panel-open-request",
        intent: { action: "open-settings", section: "appearance" }
      },
      { tab: { id: 50, url: BILI_VIDEO_A } },
      reply2
    );
    expect(decision2).toBe("answered");
    expect(reply2).toHaveBeenCalledWith({ ok: true, alreadyOpen: true });
    expect(sidePanel.open).not.toHaveBeenCalled();
    expect(fakePort.posted).toEqual([
      {
        type: "side-panel-intent",
        tabId: 50,
        intent: { action: "open-settings", section: "appearance" }
      }
    ]);
  });

  it("多标签页并发端口与意图完全隔离，端口断开（模拟右上角 ×）仅通知对应标签页 open:false", async () => {
    const { controller, notifyTabStateChanged } = createHarness({
      initialSettings: { readerSplitLayout: true }
    });
    await controller.initialize();

    controller.handleCommand("generate-overview", { id: 61, url: BILI_VIDEO_A });
    controller.handleActionClick({ id: 62, url: YT_VIDEO });

    const portA = createFakePort();
    const portB = createFakePort();
    controller.attachPort(portA.port);
    controller.attachPort(portB.port);

    portA.emitMessage({ type: "side-panel-hello", tabId: 61 });
    portB.emitMessage({ type: "side-panel-hello", tabId: 62 });

    expect(notifyTabStateChanged).toHaveBeenCalledWith(61, true);
    expect(notifyTabStateChanged).toHaveBeenCalledWith(62, true);
    expect(portA.posted).toEqual([
      {
        type: "side-panel-intent",
        tabId: 61,
        intent: { action: "overview", manual: true, readerUrl: BILI_VIDEO_A }
      }
    ]);
    expect(portB.posted).toEqual([
      {
        type: "side-panel-intent",
        tabId: 62,
        intent: { action: "open", readerUrl: YT_VIDEO }
      }
    ]);

    const queryA = vi.fn();
    controller.handleQueryState({ type: "side-panel-query-state" }, { tab: { id: 61 } }, queryA);
    expect(queryA).toHaveBeenCalledWith({ ok: true, enabled: true, open: true });

    portA.emitDisconnect();
    expect(notifyTabStateChanged).toHaveBeenCalledWith(61, false);
    expect(controller.isPanelOpen(61)).toBe(false);
    expect(controller.isPanelOpen(62)).toBe(true);

    const queryA2 = vi.fn();
    const queryB = vi.fn();
    controller.handleQueryState({ type: "side-panel-query-state" }, { tab: { id: 61 } }, queryA2);
    controller.handleQueryState({ type: "side-panel-query-state" }, { tab: { id: 62 } }, queryB);
    expect(queryA2).toHaveBeenCalledWith({ ok: true, enabled: true, open: false });
    expect(queryB).toHaveBeenCalledWith({ ok: true, enabled: true, open: true });
  });

  it("关闭 readerSplitLayout 模式后全局禁用、关闭所有存活侧栏并拒绝 open 请求", async () => {
    const { controller, sidePanel } = createHarness({
      initialSettings: { readerSplitLayout: true },
      tabs: [{ id: 70, url: BILI_VIDEO_A }]
    });
    await controller.initialize();
    const port = createFakePort();
    controller.attachPort(port.port);
    port.emitMessage({ type: "side-panel-hello", tabId: 70 });
    vi.mocked(sidePanel.setOptions).mockClear();

    controller.setModeEnabled(false);
    await Promise.resolve();

    expect(controller.isModeEnabled()).toBe(false);
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ enabled: false });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 70, enabled: false });
    expect(port.posted).toContainEqual({ type: "side-panel-close", reason: "mode-disabled" });

    const reply = vi.fn();
    expect(
      controller.handleOpenRequest(
        { type: "side-panel-open-request" },
        { tab: { id: 70, url: BILI_VIDEO_A } },
        reply
      )
    ).toBe("answered");
    expect(reply).toHaveBeenCalledWith({ ok: false, error: "浏览器侧边栏模式未开启。" });
  });

  it("正向即时迁移：side-panel-open-request(enableSidePanelMode:true) 零前置异步开侧栏、投递迁移快照、持久化并全量对账；失败自动回滚", async () => {
    const { controller, sidePanel, persistSidePanelMode } = createHarness({
      initialSettings: { readerSplitLayout: false },
      tabs: [
        { id: 81, windowId: 1, url: BILI_VIDEO_A },
        { id: 82, windowId: 1, url: YT_VIDEO }
      ]
    });
    await controller.initialize();
    expect(controller.isModeEnabled()).toBe(false);
    vi.mocked(sidePanel.setOptions).mockClear();
    vi.mocked(sidePanel.open).mockClear();

    const migration = {
      activeTab: "chat" as const,
      activeConversationId: "conv-mig-1",
      chatDraft: {
        text: "迁移测试草稿",
        images: [{ dataUrl: "data:image/png;base64,QUJD", mimeType: "image/png" }]
      },
      settings: { open: true, section: "appearance" }
    };

    let openCalledSync = false;
    vi.mocked(sidePanel.open).mockImplementationOnce(async () => {
      openCalledSync = true;
    });

    const reply = vi.fn();
    const decision = controller.handleOpenRequest(
      {
        type: "side-panel-open-request",
        enableSidePanelMode: true,
        intent: {
          action: "hydrate-migration",
          readerUrl: BILI_VIDEO_A,
          migration
        }
      },
      { tab: { id: 81, url: BILI_VIDEO_A } },
      reply
    );

    expect(decision).toBe("hold");
    expect(openCalledSync).toBe(true);
    expect(controller.isModeEnabled()).toBe(true);
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 81,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 81 });

    await vi.waitFor(() => {
      expect(reply).toHaveBeenCalledWith({ ok: true, alreadyOpen: false });
    });
    expect(persistSidePanelMode).toHaveBeenCalledWith(true);
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 82,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });

    const port = createFakePort();
    controller.attachPort(port.port);
    port.emitMessage({ type: "side-panel-hello", tabId: 81, windowId: 1 });
    expect(port.posted).toContainEqual({
      type: "side-panel-intent",
      tabId: 81,
      intent: {
        action: "hydrate-migration",
        readerUrl: BILI_VIDEO_A,
        migration
      }
    });

    controller.setModeEnabled(false);
    port.emitDisconnect();
    vi.mocked(sidePanel.open).mockRejectedValueOnce(new Error("user gesture expired"));
    const failReply = vi.fn();
    controller.handleOpenRequest(
      {
        type: "side-panel-open-request",
        enableSidePanelMode: true,
        intent: { action: "hydrate-migration", readerUrl: BILI_VIDEO_A, migration }
      },
      { tab: { id: 81, url: BILI_VIDEO_A } },
      failReply
    );
    await vi.waitFor(() => {
      expect(failReply).toHaveBeenCalledWith({ ok: false, error: "user gesture expired" });
    });
    expect(controller.isModeEnabled()).toBe(false);
  });

  it("反向即时迁移：side-panel-migrate-to-overlay 同步关闭并禁用同窗口全部原生侧栏实例、持久化设置并通知目标页展开水合", async () => {
    const { controller, sidePanel, persistSidePanelMode, restoreOverlayInTab } = createHarness({
      initialSettings: { readerSplitLayout: true },
      tabs: [
        { id: 91, windowId: 10, url: BILI_VIDEO_A },
        { id: 92, windowId: 10, url: BILI_VIDEO_B },
        { id: 93, windowId: 20, url: YT_VIDEO }
      ]
    });
    await controller.initialize();

    const port91 = createFakePort();
    const port92 = createFakePort();
    const port93 = createFakePort();
    controller.attachPort(port91.port);
    controller.attachPort(port92.port);
    controller.attachPort(port93.port);
    port91.emitMessage({ type: "side-panel-hello", tabId: 91, windowId: 10 });
    port92.emitMessage({ type: "side-panel-hello", tabId: 92, windowId: 10 });
    port93.emitMessage({ type: "side-panel-hello", tabId: 93, windowId: 20 });

    vi.mocked(sidePanel.setOptions).mockClear();

    const migration = {
      activeTab: "chat" as const,
      activeConversationId: "conv-91",
      chatDraft: { text: "反向迁移草稿" },
      settings: { open: true, section: "appearance" }
    };
    const reply = vi.fn();
    const decision = controller.handleMigrateToOverlay(
      {
        type: "side-panel-migrate-to-overlay",
        tabId: 91,
        windowId: 10,
        migration
      },
      {},
      reply
    );

    expect(decision).toBe("hold");
    expect(controller.isModeEnabled()).toBe(false);
    expect(port91.posted).toContainEqual({ type: "side-panel-close", reason: "mode-disabled" });
    expect(port92.posted).toContainEqual({ type: "side-panel-close", reason: "mode-disabled" });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ enabled: false });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 91, enabled: false });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 92, enabled: false });
    expect(persistSidePanelMode).toHaveBeenCalledWith(false);
    expect(restoreOverlayInTab).toHaveBeenCalledTimes(1);
    expect(restoreOverlayInTab).toHaveBeenCalledWith(91, migration);

    await vi.waitFor(() => {
      expect(reply).toHaveBeenCalledWith({ ok: true });
    });
  });

  it("Noop 控制器在 Firefox 下安全降级不抛错", async () => {
    const noop = createNoopSidePanelController();
    await expect(noop.initialize()).resolves.toBeUndefined();
    expect(noop.isModeEnabled()).toBe(false);
    expect(noop.handleActionClick({ id: 1, url: BILI_VIDEO_A })).toBe(false);
    expect(noop.handleCommand("toggle-reader", { id: 1, url: BILI_VIDEO_A })).toBe("fallback");
    const openReply = vi.fn();
    expect(
      noop.handleOpenRequest({ type: "side-panel-open-request" }, { tab: { id: 1 } }, openReply)
    ).toBe("answered");
    expect(openReply).toHaveBeenCalledWith({ ok: false, error: "当前浏览器不支持原生侧边栏。" });
    const queryReply = vi.fn();
    expect(
      noop.handleQueryState({ type: "side-panel-query-state" }, { tab: { id: 1 } }, queryReply)
    ).toBe("answered");
    expect(queryReply).toHaveBeenCalledWith({ ok: true, enabled: false, open: false });
  });
});

describe("side-panel 宿主骨架（chunk-loader 与 host-bootstrap）", () => {
  afterEach(() => {
    globalThis.__BILISCRIPT_CHUNKS__ = undefined;
    globalThis.__BILISCRIPT_CHUNK_FACTORIES__ = undefined;
    globalThis.__BILISCRIPT_CHUNK_INFLIGHT__ = undefined;
    globalThis.__BILISCRIPT_CORE_READY__ = undefined;
    globalThis.__BILISCRIPT_SHARED_READY__ = undefined;
    globalThis.__BILISCRIPT_SUBTITLE_READY__ = undefined;
    globalThis.__BILISCRIPT_RESOLVE_CHUNK__ = undefined;
    globalThis.__BILISCRIPT_LOAD_CHUNK__ = undefined;
    document.body.innerHTML = "";
  });

  it("installSidePanelChunkLoader 按前置依赖通过同源脚本顺序装载 g-subtitle 与 g-app 并复用已就绪层", async () => {
    globalThis.__BILISCRIPT_CORE_READY__ = true;
    globalThis.__BILISCRIPT_SHARED_READY__ = true;
    const loaded: Array<{ src: string; chunkId: string }> = [];

    const { loadChunk } = installSidePanelChunkLoader({
      loadScript: async (src, chunkId) => {
        loaded.push({ src, chunkId });
        if (chunkId === "g-subtitle") {
          globalThis.__BILISCRIPT_SUBTITLE_READY__ = true;
        }
        if (chunkId === "g-app") {
          const factories = (globalThis.__BILISCRIPT_CHUNK_FACTORIES__ =
            globalThis.__BILISCRIPT_CHUNK_FACTORIES__ || {});
          factories["reader/shell.ts"] = () => ({
            marker: "shell-ok"
          });
        }
      }
    });

    const mod = await loadChunk("g-app", "reader/shell.ts", true, true, true);
    expect(mod).toEqual({ marker: "shell-ok" });
    expect(loaded).toEqual([
      { src: "./entry/chunks/g-subtitle.iife.js", chunkId: "g-subtitle" },
      { src: "./entry/chunks/g-app.iife.js", chunkId: "g-app" }
    ]);

    const cached = await loadChunk("g-app", "reader/shell.ts", true, true, true);
    expect(cached).toBe(mod);
    expect(loaded).toHaveLength(2);
  });

  it("mountSidePanelHost 完成 hello/ready 握手、缓存重放 intent、响应 tab-updated 与 close 指令", async () => {
    document.body.innerHTML = `<main id="biliscriptSidePanelRoot"></main>`;
    const fakePort = createFakePort();
    const closeSpy = vi.fn();

    const host = await mountSidePanelHost({
      doc: document,
      win: { close: closeSpy, location: window.location },
      connectPort: () => fakePort.port,
      getCurrentWindow: async () => ({ id: 9 }),
      queryActiveTab: async () => ({ id: 88, windowId: 9, url: BILI_VIDEO_A })
    });

    expect(host.tabId).toBe(88);
    expect(host.windowId).toBe(9);
    expect(fakePort.posted).toEqual([
      { type: "side-panel-hello", tabId: 88, windowId: 9 },
      { type: "side-panel-ready", tabId: 88, windowId: 9 }
    ]);

    fakePort.emitMessage({
      type: "side-panel-intent",
      tabId: 88,
      intent: { action: "overview", manual: true }
    });
    const receivedIntents: unknown[] = [];
    host.onIntent((intent) => receivedIntents.push(intent));
    expect(receivedIntents).toEqual([{ action: "overview", manual: true }]);

    const updatedEvents: unknown[] = [];
    host.onTabUpdated((event) => updatedEvents.push(event));
    fakePort.emitMessage({
      type: "side-panel-tab-updated",
      tabId: 88,
      url: BILI_VIDEO_B,
      status: "complete"
    });
    expect(host.getCurrentUrl()).toBe(BILI_VIDEO_B);
    expect(updatedEvents).toEqual([
      { type: "side-panel-tab-updated", tabId: 88, url: BILI_VIDEO_B, status: "complete" }
    ]);

    const closeReasons: unknown[] = [];
    host.onClose((reason) => closeReasons.push(reason));
    fakePort.emitMessage({ type: "side-panel-close", reason: "toggle" });
    expect(closeReasons).toEqual(["toggle"]);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(fakePort.disconnected).toBe(true);
  });
});
