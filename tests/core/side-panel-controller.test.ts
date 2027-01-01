// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSidePanelController,
  resolveSidePanelTabUrl,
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
import { createGeneralPanel } from "../../apps/extension/src/core/general-panel.js";
import { OPEN_COLLECTION_ACTIONS, TAKE_COLLECTION_INTENT } from "../../apps/extension/src/shared/collection-actions.js";
import { listenGeneralPanel } from "../../apps/extension/src/shared/general-panel-client.js";
import {
  GENERAL_PANEL_CLOSE,
  GENERAL_PANEL_PATH,
  GENERAL_PANEL_PORT,
  GENERAL_INTENT_READY,
  OPEN_WORKBENCH,
  WORKBENCH_PATH
} from "../../apps/extension/src/shared/general-panel.js";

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
  readSettingsOverride?: () => Promise<SidePanelSettingsSnapshot | null>;
  queryAllTabsOverride?: () => Promise<SidePanelTabRef[]>;
}) {
  const calls: string[] = [];
  const sidePanel = {
    setOptions: vi.fn(async (opts: chrome.sidePanel.PanelOptions) => {
      calls.push(`setOptions:${JSON.stringify(opts)}`);
    }),
    setPanelBehavior: vi.fn(async (behavior: chrome.sidePanel.PanelBehavior) => {
      calls.push(`setPanelBehavior:${JSON.stringify(behavior)}`);
    }),
    open: vi.fn(async (opts: chrome.sidePanel.OpenOptions) => {
      calls.push(`open:${JSON.stringify(opts)}`);
    })
  } satisfies SidePanelApiAdapter;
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
  const fallbackActionClick = vi.fn(async (_tab: SidePanelTabRef) => {});
  const fallbackCommand = vi.fn(async (_command: string, _tab?: SidePanelTabRef) => {});
  const logWarn = vi.fn();

  const controller = createSidePanelController({
    getSidePanel: () => activeSidePanel,
    readSettings: vi.fn(options?.readSettingsOverride ?? (async () => settings)),
    queryAllTabs: vi.fn(options?.queryAllTabsOverride ?? (async () => tabs)),
    notifyTabStateChanged,
    persistSidePanelMode,
    restoreOverlayInTab,
    clearUnsupportedPageFeedback,
    fallbackActionClick,
    fallbackCommand,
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
    fallbackActionClick,
    fallbackCommand,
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
  it("默认不启用窗口通用对话，按文摘偏好注册视频标签页侧栏", async () => {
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
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ path: GENERAL_PANEL_PATH, enabled: false });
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
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith({ tabId: 12, enabled: false });
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith({ tabId: 13, enabled: false });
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

  it("关闭 readerSplitLayout 只关闭文摘侧栏并拒绝文摘请求，保留通用对话", async () => {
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
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith({ enabled: false });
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
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith({ enabled: false });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 91, enabled: false });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 92, enabled: false });
    expect(persistSidePanelMode).toHaveBeenCalledWith(false);
    expect(restoreOverlayInTab).toHaveBeenCalledTimes(1);
    expect(restoreOverlayInTab).toHaveBeenCalledWith(91, migration);

    await vi.waitFor(() => {
      expect(reply).toHaveBeenCalledWith({ ok: true });
    });
  });

  it("后台冷启动时重连与换片等待偏好读取完成，仅在侧栏模式关闭时收起", async () => {
    let resolveSettingsTrue!: (v: SidePanelSettingsSnapshot) => void;
    const settingsTruePromise = new Promise<SidePanelSettingsSnapshot>((resolve) => {
      resolveSettingsTrue = resolve;
    });
    const hTrue = createHarness({
      tabs: [{ id: 101, url: BILI_VIDEO_B }],
      readSettingsOverride: () => settingsTruePromise
    });
    const initTrue = hTrue.controller.initialize();

    const portOpen = createFakePort();
    hTrue.controller.attachPort(portOpen.port);
    portOpen.emitMessage({ type: "side-panel-hello", tabId: 101, windowId: 1, reconnect: true });
    portOpen.emitMessage({ type: "side-panel-ready", tabId: 101, windowId: 1 });
    hTrue.controller.handleTabUpdated(101, { url: BILI_VIDEO_B }, { id: 101, url: BILI_VIDEO_B });

    expect(portOpen.posted).toEqual([]);
    expect(hTrue.notifyTabStateChanged).not.toHaveBeenCalled();

    resolveSettingsTrue({ readerSplitLayout: true });
    await initTrue;

    expect(portOpen.posted).toEqual([{ type: "side-panel-reconnected", tabId: 101 }]);
    expect(hTrue.notifyTabStateChanged).toHaveBeenCalledWith(101, true);

    let resolveSettingsFalse!: (v: SidePanelSettingsSnapshot) => void;
    const settingsFalsePromise = new Promise<SidePanelSettingsSnapshot>((resolve) => {
      resolveSettingsFalse = resolve;
    });
    const hFalse = createHarness({
      readSettingsOverride: () => settingsFalsePromise
    });
    const initFalse = hFalse.controller.initialize();

    const portClose = createFakePort();
    const portDisconnected = createFakePort();
    hFalse.controller.attachPort(portClose.port);
    hFalse.controller.attachPort(portDisconnected.port);
    portClose.emitMessage({ type: "side-panel-hello", tabId: 102, windowId: 2 });
    portDisconnected.emitMessage({ type: "side-panel-hello", tabId: 103, windowId: 2 });
    portDisconnected.emitDisconnect();

    expect(portClose.posted).toEqual([]);
    resolveSettingsFalse({ readerSplitLayout: false });
    await initFalse;

    expect(portClose.posted).toContainEqual({ type: "side-panel-close", reason: "mode-disabled" });
    expect(hFalse.notifyTabStateChanged).not.toHaveBeenCalledWith(102, true);
    expect(portDisconnected.posted).toEqual([]);
  });

  it("SW 冷唤醒：handleOpenRequest / handleToggleRequest 零前置异步放行，初始化发现实际关闭时自动对账禁用", async () => {
    let resolveSettings!: (v: SidePanelSettingsSnapshot) => void;
    const settingsPromise = new Promise<SidePanelSettingsSnapshot>((resolve) => {
      resolveSettings = resolve;
    });
    const { controller, sidePanel } = createHarness({
      readSettingsOverride: () => settingsPromise
    });
    const initP = controller.initialize();
    vi.mocked(sidePanel.setOptions).mockClear();
    vi.mocked(sidePanel.open).mockClear();

    let openSyncCalled = false;
    vi.mocked(sidePanel.open).mockImplementationOnce(async () => {
      openSyncCalled = true;
    });
    const openReply = vi.fn();
    expect(
      controller.handleOpenRequest(
        { type: "side-panel-open-request", intent: { action: "open", readerUrl: BILI_VIDEO_A } },
        { tab: { id: 111, url: BILI_VIDEO_A } },
        openReply
      )
    ).toBe("hold");
    expect(openSyncCalled).toBe(true);
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 111 });

    let toggleSyncCalled = false;
    vi.mocked(sidePanel.open).mockImplementationOnce(async () => {
      toggleSyncCalled = true;
    });
    const toggleReply = vi.fn();
    expect(
      controller.handleToggleRequest(
        { type: "side-panel-toggle-request" },
        { tab: { id: 112, url: YT_VIDEO } },
        toggleReply
      )
    ).toBe("hold");
    expect(toggleSyncCalled).toBe(true);
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 112 });

    await vi.waitFor(() => {
      expect(openReply).toHaveBeenCalledWith({ ok: true, alreadyOpen: false });
      expect(toggleReply).toHaveBeenCalledWith({ ok: true, open: true });
    });

    resolveSettings({ readerSplitLayout: false });
    await initP;

    await vi.waitFor(() => {
      expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 111, enabled: false });
      expect(sidePanel.setOptions).toHaveBeenCalledWith({ tabId: 112, enabled: false });
    });
  });

  it("SW 冷唤醒：handleActionClick / handleCommand 不误回退页内覆盖，等待初始化后按真实模式分发", async () => {
    let resolveEnabled!: (v: SidePanelSettingsSnapshot) => void;
    const enabledPromise = new Promise<SidePanelSettingsSnapshot>((resolve) => {
      resolveEnabled = resolve;
    });
    const hEnabled = createHarness({
      readSettingsOverride: () => enabledPromise
    });
    const initEnabled = hEnabled.controller.initialize();
    vi.mocked(hEnabled.sidePanel.open).mockClear();

    expect(hEnabled.controller.handleActionClick({ id: 121, url: BILI_VIDEO_A })).toBe(true);
    expect(
      hEnabled.controller.handleCommand("generate-overview", { id: 122, url: YT_VIDEO })
    ).toBe("handled");
    expect(hEnabled.sidePanel.open).not.toHaveBeenCalled();
    expect(hEnabled.fallbackActionClick).not.toHaveBeenCalled();
    expect(hEnabled.fallbackCommand).not.toHaveBeenCalled();

    resolveEnabled({ readerSplitLayout: true });
    await initEnabled;

    expect(hEnabled.sidePanel.open).toHaveBeenCalledWith({ tabId: 121 });
    expect(hEnabled.sidePanel.open).toHaveBeenCalledWith({ tabId: 122 });
    expect(hEnabled.fallbackActionClick).not.toHaveBeenCalled();
    expect(hEnabled.fallbackCommand).not.toHaveBeenCalled();

    let resolveDisabled!: (v: SidePanelSettingsSnapshot) => void;
    const disabledPromise = new Promise<SidePanelSettingsSnapshot>((resolve) => {
      resolveDisabled = resolve;
    });
    const hDisabled = createHarness({
      readSettingsOverride: () => disabledPromise
    });
    const initDisabled = hDisabled.controller.initialize();
    vi.mocked(hDisabled.sidePanel.open).mockClear();

    const clickTab = { id: 123, url: BILI_VIDEO_A };
    const cmdTab = { id: 124, url: YT_VIDEO };
    expect(hDisabled.controller.handleActionClick(clickTab)).toBe(true);
    expect(hDisabled.controller.handleCommand("toggle-reader", cmdTab)).toBe("handled");

    resolveDisabled({ readerSplitLayout: false });
    await initDisabled;

    expect(hDisabled.sidePanel.open).not.toHaveBeenCalled();
    expect(hDisabled.fallbackActionClick).toHaveBeenCalledWith(clickTab);
    expect(hDisabled.fallbackCommand).toHaveBeenCalledWith("toggle-reader", cmdTab);
  });

  it("SW 冷唤醒：modeReadyPromise 仅等待 readSettings，不阻塞在 setPanelBehavior 或 reconcileAllTabs 上且 open 失败记录告警", async () => {
    let resolveBehavior!: () => void;
    let resolveTabs!: (tabs: SidePanelTabRef[]) => void;
    const tabsPromise = new Promise<SidePanelTabRef[]>((resolve) => {
      resolveTabs = resolve;
    });
    const h = createHarness({
      initialSettings: { readerSplitLayout: true },
      queryAllTabsOverride: () => tabsPromise
    });
    vi.mocked(h.sidePanel.setPanelBehavior).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveBehavior = resolve;
        })
    );
    vi.mocked(h.sidePanel.open).mockRejectedValueOnce(new Error("user gesture expired"));

    const initP = h.controller.initialize();

    expect(h.controller.handleActionClick({ id: 131, url: BILI_VIDEO_A })).toBe(true);
    expect(h.controller.handleCommand("generate-overview", { id: 132, url: YT_VIDEO })).toBe("handled");

    await vi.waitFor(() => {
      expect(h.sidePanel.open).toHaveBeenCalledWith({ tabId: 131 });
      expect(h.sidePanel.open).toHaveBeenCalledWith({ tabId: 132 });
      expect(h.logWarn).toHaveBeenCalledWith(
        "[BILISCRIPT] sidePanel.open failed on action click",
        expect.any(Error)
      );
    });

    resolveBehavior();
    resolveTabs([{ id: 131, url: BILI_VIDEO_A }]);
    await initP;
  });

  it("handleMigrateToOverlay 拒绝内容脚本、非 side-panel 页面与跨扩展发送方，仅放行合法侧边栏页", async () => {
    const { controller, restoreOverlayInTab } = createHarness({
      initialSettings: { readerSplitLayout: true }
    });
    await controller.initialize();
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: { ...globalThis.chrome?.runtime, id: "ext-self-id" }
    });

    try {
      const contentReply = vi.fn();
      expect(
        controller.handleMigrateToOverlay(
          { type: "side-panel-migrate-to-overlay", tabId: 91 },
          { tab: { id: 91, url: BILI_VIDEO_A }, id: "ext-self-id" },
          contentReply
        )
      ).toBe("answered");
      expect(contentReply).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
      expect(controller.isModeEnabled()).toBe(true);
      expect(restoreOverlayInTab).not.toHaveBeenCalled();

      const wrongUrlReply = vi.fn();
      expect(
        controller.handleMigrateToOverlay(
          { type: "side-panel-migrate-to-overlay", tabId: 91 },
          { id: "ext-self-id", url: "chrome-extension://ext-self-id/onboarding.html" },
          wrongUrlReply
        )
      ).toBe("answered");
      expect(wrongUrlReply).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));

      const foreignReply = vi.fn();
      expect(
        controller.handleMigrateToOverlay(
          { type: "side-panel-migrate-to-overlay", tabId: 91 },
          { id: "other-ext-id", url: "chrome-extension://other-ext-id/side-panel.html" },
          foreignReply
        )
      ).toBe("answered");
      expect(foreignReply).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));

      const validReply = vi.fn();
      expect(
        controller.handleMigrateToOverlay(
          { type: "side-panel-migrate-to-overlay", tabId: 91 },
          { id: "ext-self-id", url: "chrome-extension://ext-self-id/side-panel.html" },
          validReply
        )
      ).toBe("hold");
      await vi.waitFor(() => {
        expect(validReply).toHaveBeenCalledWith({ ok: true });
      });
      expect(controller.isModeEnabled()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("handlePanelClosed 在端口已丢失时仍通知视频页关闭，并避免与后续 port.onDisconnect 重复通知", async () => {
    const { controller, notifyTabStateChanged } = createHarness({
      initialSettings: { readerSplitLayout: true },
      tabs: [{ id: 88, url: BILI_VIDEO_A }]
    });
    await controller.initialize();

    controller.handlePanelClosed({ windowId: 9, path: SIDE_PANEL_PAGE_PATH });
    expect(notifyTabStateChanged).not.toHaveBeenCalled();

    controller.handlePanelClosed({ tabId: 88, windowId: 9, path: SIDE_PANEL_PAGE_PATH });
    expect(notifyTabStateChanged).toHaveBeenCalledTimes(1);
    expect(notifyTabStateChanged).toHaveBeenLastCalledWith(88, false);

    notifyTabStateChanged.mockClear();
    const fakePort = createFakePort();
    controller.attachPort(fakePort.port);
    fakePort.emitMessage({ type: "side-panel-hello", tabId: 88, windowId: 9 });
    expect(controller.isPanelOpen(88)).toBe(true);
    expect(notifyTabStateChanged).toHaveBeenCalledWith(88, true);

    notifyTabStateChanged.mockClear();
    controller.handlePanelClosed({ tabId: 88, windowId: 9, path: SIDE_PANEL_PAGE_PATH });
    expect(controller.isPanelOpen(88)).toBe(false);
    expect(fakePort.port.disconnect).toHaveBeenCalledTimes(1);
    expect(notifyTabStateChanged).toHaveBeenCalledTimes(1);
    expect(notifyTabStateChanged).toHaveBeenLastCalledWith(88, false);

    fakePort.emitDisconnect();
    expect(notifyTabStateChanged).toHaveBeenCalledTimes(1);
  });

  it("复制视频标签页（仅含 pendingUrl）：onCreated 预绑定、冷启动 reconcileAllTabs、onUpdated/图标/快捷键均识别为视频文摘", async () => {
    expect(resolveSidePanelTabUrl({ id: 1, url: "", pendingUrl: BILI_VIDEO_A })).toBe(BILI_VIDEO_A);
    expect(resolveSidePanelTabUrl({ id: 1, url: "about:blank", pendingUrl: YT_VIDEO })).toBe(YT_VIDEO);
    expect(resolveSidePanelTabUrl({ id: 1, url: BILI_VIDEO_A, pendingUrl: BILI_HOME })).toBe(BILI_VIDEO_A);
    expect(resolveSidePanelTabUrl({ id: 1, url: BILI_VIDEO_A }, BILI_HOME)).toBe(BILI_HOME);
    expect(resolveSidePanelTabUrl({ id: 1, url: "about:blank" })).toBe("about:blank");

    const { controller, sidePanel } = createHarness({
      initialSettings: { readerSplitLayout: true },
      tabs: [{ id: 150, url: "", pendingUrl: BILI_VIDEO_A }]
    });

    await controller.initialize();
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 150,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });

    vi.mocked(sidePanel.setOptions).mockClear();
    vi.mocked(sidePanel.open).mockClear();

    controller.handleTabCreated({ id: 151, url: "", pendingUrl: YT_VIDEO });
    controller.handleTabCreated({ id: 152, url: "about:blank", pendingUrl: BILI_HOME });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 151,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith(expect.objectContaining({ tabId: 152 }));

    vi.mocked(sidePanel.setOptions).mockClear();
    controller.handleTabUpdated(153, { status: "loading" }, { id: 153, url: "", pendingUrl: BILI_VIDEO_B });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 153,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });

    expect(controller.handleActionClick({ id: 154, url: "", pendingUrl: BILI_VIDEO_A })).toBe(true);
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 154 });
    const port154 = createFakePort();
    controller.attachPort(port154.port);
    port154.emitMessage({ type: "side-panel-hello", tabId: 154 });
    expect(port154.posted).toContainEqual({
      type: "side-panel-intent",
      tabId: 154,
      intent: { action: "open", readerUrl: BILI_VIDEO_A }
    });

    vi.mocked(sidePanel.open).mockClear();
    expect(
      controller.handleCommand("generate-overview", { id: 155, url: "about:blank", pendingUrl: YT_VIDEO })
    ).toBe("handled");
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 155 });
    const port155 = createFakePort();
    controller.attachPort(port155.port);
    port155.emitMessage({ type: "side-panel-hello", tabId: 155 });
    expect(port155.posted).toContainEqual({
      type: "side-panel-intent",
      tabId: 155,
      intent: { action: "overview", manual: true, readerUrl: YT_VIDEO }
    });
  });

  it("空页临时进入通用对话后提交视频 URL 可自动解除 generalTabs 锁定，显式打开的通用对话保持锁定", async () => {
    const { controller, sidePanel } = createHarness({
      initialSettings: { readerSplitLayout: true, generalChatMode: "tab" }
    });
    await controller.initialize();
    vi.mocked(sidePanel.setOptions).mockClear();

    await controller.openGeneral(160, 1, false, { provisional: true });
    vi.mocked(sidePanel.setOptions).mockClear();
    controller.handleTabUpdated(160, { url: BILI_VIDEO_A }, { id: 160, url: BILI_VIDEO_A });
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      tabId: 160,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });

    await controller.openGeneral(161, 1, false, { provisional: true });
    controller.handleTabUpdated(161, { url: BILI_HOME }, { id: 161, url: BILI_HOME });
    vi.mocked(sidePanel.setOptions).mockClear();
    controller.handleTabUpdated(161, { url: BILI_VIDEO_A }, { id: 161, url: BILI_VIDEO_A });
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith({
      tabId: 161,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });

    await controller.openGeneral(162, 1, true);
    vi.mocked(sidePanel.setOptions).mockClear();
    controller.handleTabUpdated(162, { url: BILI_VIDEO_B }, { id: 162, url: BILI_VIDEO_B });
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith({
      tabId: 162,
      path: SIDE_PANEL_PAGE_PATH,
      enabled: true
    });
  });
});

describe("通用对话入口", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupGeneralPanel() {
    const { controller, sidePanel } = createHarness({ initialSettings: { readerSplitLayout: false } });
    const panel = createGeneralPanel(controller);
    const id = "biliscript";
    const getURL = (path: string) => `chrome-extension://${id}/${path}`;
    const query = vi.fn(async () => [{ id: 42, windowId: 5 }]);
    let listener: ((msg: unknown, sender: chrome.runtime.MessageSender) => void) | undefined;
    vi.stubGlobal("chrome", {
      runtime: {
        id,
        getURL,
        onMessage: {
          addListener(fn: (msg: unknown, sender: chrome.runtime.MessageSender) => void) {
            listener = fn;
          },
          removeListener() {
            listener = undefined;
          }
        },
        sendMessage(msg: { type: string }) {
          if (msg.type === GENERAL_INTENT_READY) {
            listener?.(msg, { id });
            return Promise.resolve();
          }
          return new Promise(resolve => {
            panel.handleMessage(msg, { id, url: getURL(GENERAL_PANEL_PATH) }, resolve);
          });
        }
      },
      tabs: { query }
    });
    return { panel, controller, sidePanel, query };
  }

  function setupCollection() {
    const { panel } = setupGeneralPanel();
    const sender = {
      id: chrome.runtime.id, frameId: 0, tab: { id: 41, windowId: 5 },
      url: "https://space.bilibili.com/42/favlist?fid=123"
    };
    const urls: string[] = [];
    const create = vi.fn(async ({ url }: { url: string }) => {
      urls.push(url);
      return { id: 10 + urls.length };
    });
    vi.stubGlobal("chrome", { ...chrome, windows: { create } });
    const send = (message: unknown, from: chrome.runtime.MessageSender) =>
      new Promise(resolve => panel.handleMessage(message, from, resolve));
    const request = {
      type: OPEN_COLLECTION_ACTIONS, action: "summary",
      bvids: ["BV1xx411c7mD", "BV1yy411c7mD", "BV1xx411c7mD"]
    };
    const take = (url: string, windowId: number) => send({ type: TAKE_COLLECTION_INTENT }, {
      id: chrome.runtime.id, url, frameId: 0, tab: { id: 77, windowId }
    });
    return { send, take, sender, request, urls, create };
  }

  it("收藏夹选择仅由各自的新窗口领取一次，视频标识不进入地址", async () => {
    const { send, take, sender, request, urls } = setupCollection();
    const first = send(request, sender);
    const second = send({ ...request, action: "ask", bvids: ["BV1yy411c7mD"] }, sender);
    await expect(first).resolves.toEqual({ ok: true });
    await expect(second).resolves.toEqual({ ok: true });
    expect(urls[0]).not.toContain("BV1xx411c7mD");
    expect(urls[0]).not.toBe(urls[1]);
    await expect(take(urls[0], 12)).resolves.toBeNull();
    await expect(take(urls[1], 12)).resolves.toEqual({ action: "ask", bvids: ["BV1yy411c7mD"] });
    const winners = await Promise.all([take(urls[0], 11), take(urls[0], 11)]);
    expect(winners).toEqual([{ action: "summary", bvids: ["BV1xx411c7mD", "BV1yy411c7mD"] }, null]);
  });

  it("拒绝非收藏夹、子框架、无痕窗口和格式错误的批量请求", async () => {
    const { send, sender, request, create } = setupCollection();
    await expect(send(request, { ...sender, url: BILI_HOME })).resolves.toMatchObject({ ok: false });
    await expect(send(request, { ...sender, frameId: 3 })).resolves.toMatchObject({ ok: false });
    await expect(send(request, { ...sender, tab: { ...sender.tab, incognito: true } })).resolves.toMatchObject({ ok: false });
    await expect(send({ ...request, bvids: [BILI_VIDEO_A] }, sender)).resolves.toMatchObject({ ok: false });
    await expect(send({ ...request, action: "other" }, sender)).resolves.toMatchObject({ ok: false });
    expect(create).not.toHaveBeenCalled();
  });

  it("文摘模式关闭时右键引用先于侧栏加载，已有侧栏再次唤起只投递新来源", async () => {
    const { panel, controller, sidePanel, query } = setupGeneralPanel();
    await controller.initialize();
    controller.setGeneralChatMode("window");
    const onIntent = vi.fn();
    panel.onMenu({ menuItemId: "quote-general-chat", selectionText: "引用原文", editable: false },
      { id: 41, windowId: 5, url: BILI_HOME });
    expect(sidePanel.setOptions).not.toHaveBeenCalledWith(expect.objectContaining({ tabId: 41 }));
    expect(sidePanel.setOptions).toHaveBeenCalledWith({ path: GENERAL_PANEL_PATH, enabled: true });
    expect(sidePanel.open).toHaveBeenCalledWith({ windowId: 5 });
    const dispose = listenGeneralPanel(5, onIntent);
    await vi.waitFor(() => expect(onIntent).toHaveBeenCalledOnce());
    expect(onIntent).toHaveBeenCalledWith({ tabId: 41, explicit: true, selectionText: "引用原文" });
    expect(query).not.toHaveBeenCalled();
    await panel.open({ id: 42, windowId: 5, url: BILI_VIDEO_A });
    await vi.waitFor(() => expect(onIntent).toHaveBeenCalledTimes(2));
    expect(onIntent).toHaveBeenLastCalledWith({ tabId: 42, explicit: true });
    dispose();
  });

  it("非视频页下全局快捷键可直接关闭已打开的通用对话侧边栏或残留视频侧边栏", async () => {
    const { panel, controller } = setupGeneralPanel();
    await controller.initialize();

    const generalPort = createFakePort(GENERAL_PANEL_PORT);
    generalPort.port.sender = {
      id: "biliscript",
      url: "chrome-extension://biliscript/side-panel.html?general=1"
    };
    expect(panel.attach(generalPort.port)).toBe(true);
    generalPort.emitMessage({ windowId: 5, tabId: 41 });

    expect(panel.closeOpenSync(9)).toBe(false);
    expect(panel.closeOpenSync(5)).toBe(true);
    expect(generalPort.posted).toContainEqual({ type: GENERAL_PANEL_CLOSE });

    generalPort.emitDisconnect();
    expect(panel.closeOpenSync(5)).toBe(false);

    const openPort = createFakePort();
    controller.attachPort(openPort.port);
    openPort.emitMessage({ type: "side-panel-hello", tabId: 77 });
    expect(controller.handleCommand("toggle-reader", { id: 77, url: BILI_HOME })).toBe("handled");
    expect(openPort.posted).toContainEqual({ type: "side-panel-close", reason: "toggle" });
  });

  it("浏览器直接打开时读取当前标签，不接收其他窗口的引用", async () => {
    const { panel } = setupGeneralPanel();
    const onIntent = vi.fn();
    await panel.open({ id: 3, windowId: 2, url: BILI_HOME }, { selectionText: "另一个窗口" });
    const dispose = listenGeneralPanel(5, onIntent);
    await vi.waitFor(() => expect(onIntent).toHaveBeenCalledWith({ tabId: 42, explicit: false }));
    await panel.open({ id: 4, windowId: 2, url: BILI_HOME }, { selectionText: "仍在另一个窗口" });
    expect(onIntent).toHaveBeenCalledOnce();
    dispose();
  });

  it.each([
    { conversationId: "general-8" },
    { target: { segmentId: "seg-8" } },
    { target: { mainChat: true } },
    { target: { newChat: true } }
  ])("文摘侧栏传递聊天请求 %j，下次使用文摘快捷键仍回到视频", async (request) => {
    const { panel, controller, sidePanel } = setupGeneralPanel();
    await controller.initialize();
    controller.setModeEnabled(true);
    const onIntent = vi.fn();
    const reply = vi.fn();
    panel.handleMessage(
      { type: "open-general-chat", tabId: 41, windowId: 5, ...request },
      { id: "biliscript", url: chrome.runtime.getURL(SIDE_PANEL_PAGE_PATH) },
      reply
    );
    expect(sidePanel.open).toHaveBeenCalledWith({ tabId: 41 });
    const dispose = listenGeneralPanel(5, onIntent);
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith({ ok: true }));
    expect(onIntent).toHaveBeenCalledWith({ tabId: 41, explicit: true, ...request });
    controller.handleCommand("toggle-reader", { id: 41, windowId: 5, url: BILI_VIDEO_A });
    expect(sidePanel.open).toHaveBeenLastCalledWith({ tabId: 41 });
    dispose();
  });

  it("请求工作台页时按 hash 直达，已有工作台标签页只切活跃并更新页面 hash", async () => {
    const { panel, controller } = setupGeneralPanel();
    await controller.initialize();
    const base = chrome.runtime.getURL(WORKBENCH_PATH);
    const queryTabs = vi.fn(async () => [{ id: 7, windowId: 5, url: `${base}#chat` }]);
    const update = vi.fn(async () => ({}));
    const create = vi.fn(async () => ({ id: 9 }));
    (chrome as unknown as { tabs: unknown }).tabs = { query: queryTabs, update, create };
    const send = (message: unknown) => new Promise(resolve => panel.handleMessage(
      message,
      { id: "biliscript", url: BILI_HOME, tab: { id: 41, windowId: 5 } },
      resolve
    ));

    await expect(send({ type: OPEN_WORKBENCH, page: "library" })).resolves.toEqual({ ok: true });
    expect(update).toHaveBeenCalledWith(7, { active: true, url: `${base}#library` });
    expect(create).not.toHaveBeenCalled();

    update.mockClear();
    queryTabs.mockResolvedValueOnce([]);
    await expect(send({ type: OPEN_WORKBENCH, page: "tasks" })).resolves.toEqual({ ok: true });
    expect(create).toHaveBeenCalledWith({ url: `${base}#tasks` });

    update.mockClear();
    create.mockClear();
    queryTabs.mockResolvedValueOnce([{ id: 7, windowId: 5, url: `${base}#tasks` }]);
    await expect(send({ type: OPEN_WORKBENCH })).resolves.toEqual({ ok: true });
    expect(update).toHaveBeenCalledWith(7, { active: true });

    queryTabs.mockResolvedValueOnce([]);
    await expect(send({ type: OPEN_WORKBENCH })).resolves.toEqual({ ok: true });
    expect(create).toHaveBeenCalledWith({ url: base });
  });

  it("无痕标签、输入框选区和其他扩展的请求不能唤起通用对话", async () => {
    const { panel, sidePanel } = setupGeneralPanel();
    await panel.open({ id: 41, windowId: 5, incognito: true });
    panel.onMenu({ menuItemId: "quote-general-chat", selectionText: "编辑中", editable: true },
      { id: 41, windowId: 5, url: BILI_HOME });
    panel.handleMessage({ type: "open-general-chat" }, { id: "another", tab: { id: 41, windowId: 5 } }, vi.fn());
    expect(sidePanel.open).not.toHaveBeenCalled();
  });
});

function createPairedPortConnector(
  getController: () => ReturnType<typeof createSidePanelController>,
  createdClientPorts: FakePort[]
): (name: string) => chrome.runtime.Port {
  return (name: string) => {
    const client = createFakePort(name);
    const server = createFakePort(name);
    client.port.postMessage = vi.fn((msg: unknown) => {
      client.posted.push(msg);
      server.emitMessage(msg);
    });
    server.port.postMessage = vi.fn((msg: unknown) => {
      server.posted.push(msg);
      client.emitMessage(msg);
    });
    client.port.disconnect = vi.fn(() => {
      if (client.disconnected) return;
      client.disconnected = true;
      server.emitDisconnect();
    });
    getController().attachPort(server.port);
    createdClientPorts.push(client);
    return client.port;
  };
}

function stubDocumentVisibility(initial: DocumentVisibilityState): {
  set(next: DocumentVisibilityState): void;
  restore(): void;
} {
  const original = Object.getOwnPropertyDescriptor(document, "visibilityState");
  let current = initial;
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => current
  });
  return {
    set(next) {
      current = next;
    },
    restore() {
      if (original) {
        Object.defineProperty(document, "visibilityState", original);
      } else {
        delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
      }
    }
  };
}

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

  it("SW 空闲重启断链后 mountSidePanelHost 自动重连新控制器、恢复事件送达并在关闭时双路通知视频页", async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `<main id="biliscriptSidePanelRoot"></main>`;
      const root = document.getElementById("biliscriptSidePanelRoot") as HTMLElement;

      const sw1 = createHarness({
        initialSettings: { readerSplitLayout: true },
        tabs: [{ id: 88, url: BILI_VIDEO_A }]
      });
      await sw1.controller.initialize();

      const sw2 = createHarness({
        initialSettings: { readerSplitLayout: true },
        tabs: [{ id: 88, url: BILI_VIDEO_A }]
      });
      await sw2.controller.initialize();

      let activeController = sw1.controller;
      const clientPorts: FakePort[] = [];
      const notifyTabClosed = vi.fn();

      const host = await mountSidePanelHost({
        doc: document,
        win: { close: vi.fn(), location: window.location },
        connectPort: createPairedPortConnector(() => activeController, clientPorts),
        notifyTabClosed,
        getCurrentWindow: async () => ({ id: 9 }),
        queryActiveTab: async () => ({ id: 88, windowId: 9, url: BILI_VIDEO_A })
      });

      root.dataset.sidePanelState = "mounted";
      expect(sw1.controller.isPanelOpen(88)).toBe(true);
      expect(sw1.notifyTabStateChanged).toHaveBeenCalledWith(88, true);

      const receivedTabEvents: unknown[] = [];
      host.onTabEvent((event) => receivedTabEvents.push(event));

      vi.advanceTimersByTime(31_000);
      activeController = sw2.controller;
      expect(sw2.controller.isPanelOpen(88)).toBe(false);

      clientPorts[0]!.emitDisconnect();
      vi.advanceTimersByTime(150);

      expect(clientPorts).toHaveLength(2);
      expect(root.dataset.sidePanelState).toBe("mounted");
      expect(sw2.controller.isPanelOpen(88)).toBe(true);
      expect(sw2.notifyTabStateChanged).toHaveBeenCalledWith(88, true);

      const tabEventReply = vi.fn();
      sw2.controller.handleTabEvent(
        {
          type: "side-panel-tab-event",
          event: { kind: "shortcut-action", action: "toggleSubtitleLoop" }
        },
        { tab: { id: 88, url: BILI_VIDEO_A } },
        tabEventReply
      );
      expect(tabEventReply).toHaveBeenCalledWith({ ok: true, delivered: true });
      expect(receivedTabEvents).toEqual([{ kind: "shortcut-action", action: "toggleSubtitleLoop" }]);

      host.dispose();
      expect(notifyTabClosed).toHaveBeenCalledTimes(1);
      expect(notifyTabClosed).toHaveBeenCalledWith(88);
      expect(sw2.controller.isPanelOpen(88)).toBe(false);
      expect(sw2.notifyTabStateChanged).toHaveBeenLastCalledWith(88, false);

      vi.advanceTimersByTime(10_000);
      expect(clientPorts).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("面板隐藏时延后重连至切回可见，连续快速断链按退避封顶，已断链时关闭仍直通通知视频页", async () => {
    vi.useFakeTimers();
    const visibility = stubDocumentVisibility("hidden");

    try {
      document.body.innerHTML = `<main id="biliscriptSidePanelRoot"></main>`;
      const createdPorts: FakePort[] = [];
      const notifyTabClosed = vi.fn();

      const host = await mountSidePanelHost({
        doc: document,
        win: {
          close: vi.fn(),
          location: window.location,
          addEventListener: window.addEventListener.bind(window),
          removeEventListener: window.removeEventListener.bind(window)
        },
        connectPort: (name) => {
          const fake = createFakePort(name);
          createdPorts.push(fake);
          return fake.port;
        },
        notifyTabClosed,
        getCurrentWindow: async () => ({ id: 9 }),
        queryActiveTab: async () => ({ id: 88, windowId: 9, url: BILI_VIDEO_A })
      });

      expect(createdPorts).toHaveLength(1);
      vi.advanceTimersByTime(31_000);
      createdPorts[0]!.emitDisconnect();

      vi.advanceTimersByTime(10_000);
      expect(createdPorts).toHaveLength(1);

      visibility.set("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      expect(createdPorts).toHaveLength(2);

      createdPorts[1]!.emitDisconnect();
      vi.advanceTimersByTime(249);
      expect(createdPorts).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(createdPorts).toHaveLength(3);

      createdPorts[2]!.emitDisconnect();
      vi.advanceTimersByTime(500);
      expect(createdPorts).toHaveLength(4);

      createdPorts[3]!.emitDisconnect();
      vi.advanceTimersByTime(1000);
      expect(createdPorts).toHaveLength(5);

      createdPorts[4]!.emitDisconnect();
      vi.advanceTimersByTime(2000);
      expect(createdPorts).toHaveLength(6);

      createdPorts[5]!.emitDisconnect();
      vi.advanceTimersByTime(5000);
      expect(createdPorts).toHaveLength(7);

      createdPorts[6]!.emitDisconnect();
      vi.advanceTimersByTime(30_000);
      expect(createdPorts).toHaveLength(7);

      window.dispatchEvent(new Event("focus"));
      expect(createdPorts).toHaveLength(8);

      visibility.set("hidden");
      createdPorts[7]!.emitDisconnect();
      vi.advanceTimersByTime(30_000);
      expect(createdPorts).toHaveLength(8);

      visibility.set("visible");
      const pageShow = new Event("pageshow");
      Object.defineProperty(pageShow, "persisted", { value: true });
      window.dispatchEvent(pageShow);
      expect(createdPorts).toHaveLength(9);

      host.dispose();
      expect(notifyTabClosed).toHaveBeenCalledTimes(1);
      expect(notifyTabClosed).toHaveBeenCalledWith(88);
    } finally {
      visibility.restore();
      vi.useRealTimers();
    }
  });
});
