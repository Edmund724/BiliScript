// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";

const domainMocks = vi.hoisted(() => ({
  ensureUiReady: vi.fn(async () => {}),
  ensureReaderDomain: vi.fn(),
  ensureReaderChatTab: vi.fn(),
  isReaderChatTabLoaded: vi.fn(() => false),
  applyMigrationState: vi.fn(async () => {}),
  focusReadingView: vi.fn(),
  restoreReadingViewFocus: vi.fn()
}));

vi.mock("../../apps/extension/src/ui/lazy-ui.js", () => ({
  ensureUiReady: domainMocks.ensureUiReady
}));
vi.mock("../../apps/extension/src/reader/lazy-reader.js", () => ({
  ensureReaderDomain: domainMocks.ensureReaderDomain
}));
vi.mock("../../apps/extension/src/reader/chat/lazy-tab.js", () => ({
  ensureReaderChatTab: domainMocks.ensureReaderChatTab,
  isReaderChatTabLoaded: domainMocks.isReaderChatTabLoaded
}));

import {
  clipState,
  isReaderViewOpen,
  state,
  transitionReaderShell
} from "@biliscript/reader/state/page-state";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { getReaderActiveScriptTab, setReaderActiveScriptTab } from "@biliscript/reader/state/tab-state";
import {
  isReaderDetached,
  resetActiveReaderHost
} from "@biliscript/reader/shared/active-host";
import { isAutoOpenSuppressedForUrl } from "../../apps/extension/src/reader/auto-open-suppression.js";
import {
  mountViewInDetachedHost,
  openDetachedWindowHost
} from "../../apps/extension/src/reader/window/detached.js";
import {
  applyReaderMigrationSnapshot,
  captureReaderMigrationSnapshot,
  imagePartToMigrationDraftImage,
  migrationDraftImageToImagePart,
  registerChatMigrationHooks,
  registerSettingsMigrationHooks
} from "../../apps/extension/src/reader/window/side-panel-migration.js";
import {
  closeReaderSettingsMode,
  openReaderSettingsMode
} from "../../apps/extension/src/reader/settings-mode.js";
import { resetDetachedShellStateForTests } from "../../apps/extension/src/reader/shell.js";
import {
  isBrowserSidePanelModeEnabled,
  isSidePanelOpenForTab,
  setSidePanelOpenForTab,
  syncSidePanelModePreference
} from "../../apps/extension/src/shared/side-panel-page-state.js";
import type {
  SidePanelIntent,
  SidePanelMigrationSnapshot,
  SidePanelTabVideoContext
} from "../../apps/extension/src/shared/side-panel-protocol.js";
import type { SidePanelHostHandle } from "../../apps/extension/src/side-panel/host-bootstrap.js";
import { startSidePanelRuntime } from "../../apps/extension/src/side-panel/side-panel-runtime.js";
import {
  openSettingsSection,
  renderReaderSettingsPanel
} from "../../apps/extension/src/ui/settings-panel.js";
import {
  bindRuntimeEvents,
  dispatchContentScriptMessage
} from "../../apps/extension/src/entry/message-handler.js";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import { createMemoryStorageArea } from "../helpers/memory-storage-area.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";
import { setLocationUrl } from "../setup.js";

const BILI_VIDEO_URL = "https://www.bilibili.com/video/BV1xx411c7mD/?p=1";
const BILI_READER_URL = "https://www.bilibili.com/video/BV1xx411c7mD/?p=1&biliscript_reader=1";

type SentMessage = { type: string } & Record<string, unknown>;

function buildReaderDom(): HTMLElement {
  document.body.innerHTML = `
    <div id="${ids.root}">
      <div id="${ids.readingView}" class="open reader-page">
        <div id="${ids.readingScriptPanel}">
          <div class="biliscript-reading-tabs-row">
            <button id="${ids.readingTabSubtitle}" type="button"></button>
            <button id="${ids.readingTabOverview}" type="button"></button>
            <button id="${ids.readingTabChat}" type="button"></button>
            <button id="${ids.readingSettingsBtn}" type="button"></button>
          </div>
          <div id="${ids.readingTabBodySubtitle}" class="biliscript-reading-tab-body is-active"></div>
          <div id="${ids.readingTabBodyOverview}" class="biliscript-reading-tab-body" hidden></div>
          <div id="${ids.readingTabBodyChat}" class="biliscript-reading-tab-body" hidden>
            <textarea id="${ids.readingChatInput}"></textarea>
          </div>
          <div id="${ids.readingSettingsPanel}" hidden>
            <button id="${ids.readingSettingsBackBtn}" type="button"></button>
            <div id="${ids.readingSettingsHost}"></div>
          </div>
        </div>
      </div>
    </div>
  `;
  const view = document.getElementById(ids.readingView);
  if (!view) {
    throw new Error("missing reading view");
  }
  return view;
}

function makeFakeDetachedWindow(): {
  win: Window;
  doc: Document;
  closeSpy: ReturnType<typeof vi.fn>;
} {
  const doc = document.implementation.createHTMLDocument("detached");
  const pageHideListeners = new Set<() => void>();
  let closed = false;
  const closeSpy = vi.fn(() => {
    if (closed) return;
    closed = true;
    for (const fn of [...pageHideListeners]) {
      fn();
    }
  });
  const win = {
    document: doc,
    get closed() {
      return closed;
    },
    close: closeSpy,
    focus: vi.fn(),
    innerWidth: 440,
    innerHeight: 720,
    addEventListener: vi.fn((type: string, fn: () => void) => {
      if (type === "pagehide" || type === "beforeunload") {
        pageHideListeners.add(fn);
      }
    }),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      if (type === "pagehide" || type === "beforeunload") {
        pageHideListeners.delete(fn);
      }
    })
  } as unknown as Window;
  return { win, doc, closeSpy };
}

function createMockSidePanelHost(tabId: number, windowId = 10, url = BILI_VIDEO_URL) {
  const root = document.createElement("main");
  root.id = "biliscriptSidePanelRoot";
  document.body.appendChild(root);

  const intentListeners = new Set<(intent: SidePanelIntent) => void>();
  const host: SidePanelHostHandle = {
    root,
    tabId,
    windowId,
    getCurrentUrl: () => url,
    onIntent(listener) {
      intentListeners.add(listener);
      return () => intentListeners.delete(listener);
    },
    onTabUpdated: () => () => {},
    onTabEvent: () => () => {},
    onClose: () => () => {},
    dispose: vi.fn()
  };
  return {
    host,
    emitIntent(intent: SidePanelIntent) {
      for (const listener of [...intentListeners]) {
        listener(intent);
      }
    }
  };
}

function makeVideoContext(): SidePanelTabVideoContext {
  return {
    url: BILI_VIDEO_URL,
    site: "bilibili",
    clipKey: "bilibili:BV1xx411c7mD:p1",
    title: "测试迁移视频",
    duration: 120,
    bvid: "BV1xx411c7mD",
    aid: "1001",
    cid: "2001",
    pageIndex: 1,
    totalPages: 1,
    playback: {
      currentTime: 8,
      duration: 120,
      paused: false,
      playbackRate: 1,
      loopRange: null
    },
    subtitleFetchState: "ready",
    subtitlesReady: true
  };
}

function resetDomainMocks(): void {
  domainMocks.ensureUiReady.mockReset().mockResolvedValue(undefined);
  domainMocks.applyMigrationState.mockReset().mockResolvedValue(undefined);
  domainMocks.focusReadingView.mockReset();
  domainMocks.restoreReadingViewFocus.mockReset();
  domainMocks.isReaderChatTabLoaded.mockReset().mockReturnValue(false);
  domainMocks.ensureReaderDomain.mockReset().mockResolvedValue({
    enterReaderMode: vi.fn(async () => {
      transitionReaderShell("open");
      state.reader.setViewReady(true);
    }),
    focusReadingView: domainMocks.focusReadingView,
    beginClosingReadingView: vi.fn(() => false),
    closeReadingView: vi.fn(() => {
      transitionReaderShell("closed");
      state.reader.setViewReady(false);
    }),
    restoreReadingViewFocus: domainMocks.restoreReadingViewFocus,
    ensureReaderOverviewTab: vi.fn(),
    renderReadingOverview: vi.fn(),
    renderReaderPanels: vi.fn(),
    relayoutScriptHost: vi.fn()
  });
  domainMocks.ensureReaderChatTab.mockReset().mockResolvedValue({
    ensureChatTabActivated: vi.fn(async () => {}),
    applyMigrationState: domainMocks.applyMigrationState,
    openNoteDraftDrawer: vi.fn(async () => {}),
    refreshNoteDraftIndicator: vi.fn(async () => {}),
    stopChatSpeech: vi.fn(),
    deactivateChatTabOverlays: vi.fn(),
    closeChatSession: vi.fn(),
    runQuickActionPrompt: vi.fn(async () => true),
    runVideoNotePrompt: vi.fn(async () => true),
    startNewChatConversation: vi.fn(async () => {}),
    openChatHistoryPopover: vi.fn(async () => {}),
    startChatScreenshot: vi.fn(async () => {}),
    stopLiveCompanion: vi.fn(),
    startLiveCompanion: vi.fn(async () => true),
    getLiveController: () => null,
    ensureFullscreenOverlay: vi.fn(),
    getFullscreenLiveOverlay: () => null
  });
}

beforeEach(() => {
  resetSettingsPanelState();
  resetDetachedShellStateForTests();
  resetActiveReaderHost();
  resetDomainMocks();
  delete document.documentElement.dataset.biliscriptSidePanel;
  delete window.__BILISCRIPT_SIDE_PANEL_HOST__;
  registerChatMigrationHooks(null);
  registerSettingsMigrationHooks(null);
  syncSidePanelModePreference(false);
  setSidePanelOpenForTab(false);
  setReaderActiveScriptTab("subtitle");
  state.setSettings({ ...DEFAULT_SETTINGS, readerSplitLayout: false });
  clipState.setSite("bilibili");
  setLocationUrl(BILI_READER_URL);
});

afterEach(() => {
  registerChatMigrationHooks(null);
  registerSettingsMigrationHooks(null);
  resetDetachedShellStateForTests();
  resetActiveReaderHost();
  delete document.documentElement.dataset.biliscriptSidePanel;
  delete window.__BILISCRIPT_SIDE_PANEL_HOST__;
  transitionReaderShell("closed");
  closeReaderSettingsMode({ restoreFocus: false });
  vi.restoreAllMocks();
});

describe("迁移快照编解码与同步捕获", () => {
  it("同步捕获活跃标签页、活跃对话 ID、未发文本草稿、待发附图与设置视图", () => {
    buildReaderDom();
    setReaderActiveScriptTab("chat");
    openReaderSettingsMode();
    registerChatMigrationHooks({
      getActiveConversationId: () => "conv-42",
      getDraftText: () => "请帮我总结第二段",
      getDraftImages: () => [{ mime: "image/png", data: "QUJDRA==" }]
    });
    registerSettingsMigrationHooks({
      getActiveSection: () => "appearance"
    });

    const snapshot = captureReaderMigrationSnapshot();

    expect(snapshot).toEqual({
      activeTab: "chat",
      activeConversationId: "conv-42",
      chatDraft: {
        text: "请帮我总结第二段",
        images: [{ dataUrl: "data:image/png;base64,QUJDRA==", mimeType: "image/png" }]
      },
      settings: {
        open: true,
        section: "appearance"
      }
    });

    const roundTripped = migrationDraftImageToImagePart(
      imagePartToMigrationDraftImage({ mime: "image/jpeg", data: "WFlZ" })
    );
    expect(roundTripped).toEqual({ mime: "image/jpeg", data: "WFlZ" });
  });
});

describe("正向即时迁移：页内覆盖 / 独立窗口 -> 浏览器原生侧边栏", () => {
  it("页内覆盖下开启侧边栏开关：零前置异步发 side-panel-open-request（含完整迁移快照）、卸载页内覆盖并剥离 biliscript_reader=1", async () => {
    buildReaderDom();
    transitionReaderShell("open");
    setReaderActiveScriptTab("chat");
    openReaderSettingsMode();

    const bus = installSettingsPanelBus<SentMessage>({
      "get-settings": () => ({ ok: true, settings: { readerSplitLayout: false } }),
      "side-panel-open-request": () => ({ ok: true, alreadyOpen: false })
    });

    await renderReaderSettingsPanel();
    await openSettingsSection("appearance");

    registerChatMigrationHooks({
      getActiveConversationId: () => "conv-overlay-1",
      getDraftText: () => "未发送草稿文本",
      getDraftImages: () => [{ mime: "image/png", data: "iVBORw0KGgo=" }]
    });

    const toggle = document.querySelector<HTMLInputElement>("#readerSplitLayout");
    expect(toggle).not.toBeNull();
    if (!toggle) return;

    bus.sent.length = 0;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    const syncOpenReq = bus.sent.find((msg) => msg.type === "side-panel-open-request");
    expect(syncOpenReq).toEqual({
      type: "side-panel-open-request",
      enableSidePanelMode: true,
      intent: {
        action: "hydrate-migration",
        readerUrl: BILI_VIDEO_URL,
        migration: {
          activeTab: "chat",
          activeConversationId: "conv-overlay-1",
          chatDraft: {
            text: "未发送草稿文本",
            images: [{ dataUrl: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/png" }]
          },
          settings: {
            open: true,
            section: "appearance"
          }
        }
      }
    });

    await waitForFast(() => {
      expect(isBrowserSidePanelModeEnabled()).toBe(true);
      expect(isReaderViewOpen()).toBe(false);
    });
    expect(location.href).toBe(BILI_VIDEO_URL);
    expect(isAutoOpenSuppressedForUrl(BILI_READER_URL)).toBe(false);
    expect(domainMocks.restoreReadingViewFocus).not.toHaveBeenCalled();
  });

  it("已拆出独立窗口下开启侧边栏开关：同步关闭独立窗口且不归位留在页内，彻底卸载阅读壳", async () => {
    const readingView = buildReaderDom();
    transitionReaderShell("open");
    setReaderActiveScriptTab("chat");
    openReaderSettingsMode();

    const bus = installSettingsPanelBus<SentMessage>({
      "get-settings": () => ({ ok: true, settings: { readerSplitLayout: false } }),
      "side-panel-open-request": () => ({ ok: true, alreadyOpen: false })
    });
    await renderReaderSettingsPanel();
    await openSettingsSection("appearance");

    const fakeDetached = makeFakeDetachedWindow();
    const onExternalClose = vi.fn();
    vi.spyOn(window, "open").mockReturnValue(fakeDetached.win);

    const opened = await openDetachedWindowHost({
      mode: "popup",
      bounds: { width: 440, height: 720 },
      onExternalClose,
      onResizeBounds: vi.fn()
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;

    mountViewInDetachedHost(readingView, opened, {
      title: "独立窗口",
      onDetachedModeChange: (mode) => state.reader.setDetachedMode(mode)
    });
    expect(isReaderDetached()).toBe(true);

    const toggle = fakeDetached.doc.querySelector<HTMLInputElement>("#readerSplitLayout");
    expect(toggle).not.toBeNull();
    if (!toggle) return;

    bus.sent.length = 0;
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    expect(
      bus.sent.some((msg) => msg.type === "side-panel-open-request" && msg.enableSidePanelMode === true)
    ).toBe(true);

    await waitForFast(() => {
      expect(fakeDetached.closeSpy).toHaveBeenCalledTimes(1);
      expect(isReaderDetached()).toBe(false);
      expect(isReaderViewOpen()).toBe(false);
    });
    expect(onExternalClose).not.toHaveBeenCalled();
    expect(location.href).toBe(BILI_VIDEO_URL);
  });

  it("收到 side-panel-state-changed(open:true) 时幂等兜底卸载残留页内覆盖并清理 URL 参数", async () => {
    buildReaderDom();
    transitionReaderShell("open");
    bindRuntimeEvents();

    const reply = vi.fn();
    dispatchContentScriptMessage({ type: "side-panel-state-changed", open: true }, reply);
    expect(reply).toHaveBeenCalledWith({ ok: true });

    await waitForFast(() => {
      expect(isReaderViewOpen()).toBe(false);
      expect(location.href).toBe(BILI_VIDEO_URL);
    });
  });

  it("侧栏运行时消费 hydrate-migration 意图并调用迁移水合器还原状态", async () => {
    const mockHost = createMockSidePanelHost(77, 10, BILI_VIDEO_URL);
    const enterShell = vi.fn(async () => {
      transitionReaderShell("open");
    });
    const applyMigrationSnapshot = vi.fn(async () => {});
    const focusReadingView = vi.fn();

    const runtime = await startSidePanelRuntime({
      host: mockHost.host,
      loadSettings: async () => ({ ...DEFAULT_SETTINGS, readerSplitLayout: true }),
      saveSettings: async () => {},
      sendTabMessage: async (_tabId, message) => {
        if (message.type === "side-panel-bridge-get-context") {
          return { ok: true, context: makeVideoContext() };
        }
        return { ok: false };
      },
      enterReaderShell: enterShell,
      ensureReaderDomain: async () => ({ focusReadingView }),
      bindSettingsWatcher: () => {},
      applyPrePaintTheme: async () => {},
      applyMigrationSnapshot
    });

    const snapshot: SidePanelMigrationSnapshot = {
      activeTab: "chat",
      activeConversationId: "conv-77",
      chatDraft: {
        text: "继续追问",
        images: [{ dataUrl: "data:image/png;base64,QUJD", mimeType: "image/png" }]
      },
      settings: { open: true, section: "appearance" }
    };

    mockHost.emitIntent({
      action: "hydrate-migration",
      readerUrl: BILI_VIDEO_URL,
      migration: snapshot
    });

    await waitForFast(() => {
      expect(applyMigrationSnapshot).toHaveBeenCalledWith(snapshot);
    });
    expect(focusReadingView).not.toHaveBeenCalled();
    runtime.dispose();
  });
});

describe("反向即时迁移：浏览器原生侧边栏 -> 页内覆盖面板", () => {
  it("原生侧边栏内关闭侧边栏开关：发送 side-panel-migrate-to-overlay（带完整快照）并立即关闭侧栏窗口", async () => {
    document.documentElement.dataset.biliscriptSidePanel = "1";
    buildReaderDom();
    transitionReaderShell("open");
    setReaderActiveScriptTab("chat");
    openReaderSettingsMode();

    const mockHost = createMockSidePanelHost(95, 12, BILI_VIDEO_URL);
    window.__BILISCRIPT_SIDE_PANEL_HOST__ = mockHost.host;

    const closeSpy = vi.spyOn(window, "close").mockImplementation(() => {});
    const bus = installSettingsPanelBus<SentMessage>({
      "get-settings": () => ({ ok: true, settings: { readerSplitLayout: true } }),
      "side-panel-migrate-to-overlay": () => ({ ok: true })
    });

    await renderReaderSettingsPanel();
    await openSettingsSection("appearance");

    registerChatMigrationHooks({
      getActiveConversationId: () => "conv-sidepanel-95",
      getDraftText: () => "侧边栏未发草稿",
      getDraftImages: () => [{ mime: "image/webp", data: "UklGRg==" }]
    });

    const toggle = document.querySelector<HTMLInputElement>("#readerSplitLayout");
    expect(toggle?.checked).toBe(true);
    if (!toggle) return;

    bus.sent.length = 0;
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    await waitForFast(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    const migrateReq = bus.sent.find((msg) => msg.type === "side-panel-migrate-to-overlay");
    expect(migrateReq).toEqual({
      type: "side-panel-migrate-to-overlay",
      tabId: 95,
      windowId: 12,
      migration: {
        activeTab: "chat",
        activeConversationId: "conv-sidepanel-95",
        chatDraft: {
          text: "侧边栏未发草稿",
          images: [{ dataUrl: "data:image/webp;base64,UklGRg==", mimeType: "image/webp" }]
        },
        settings: {
          open: true,
          section: "appearance"
        }
      }
    });
  });

  it("视频页收到带 migration 的 reader-enter：关闭侧边栏模式态、展开页内覆盖并水合主标签页、对话草稿与设置视图", async () => {
    setLocationUrl(BILI_VIDEO_URL);
    buildReaderDom();
    syncSidePanelModePreference(true);
    setSidePanelOpenForTab(true);
    state.patchSettings({ readerSplitLayout: true });

    installSettingsPanelBus<SentMessage>({
      "get-settings": () => ({ ok: true, settings: { readerSplitLayout: false } })
    });

    const snapshot: SidePanelMigrationSnapshot = {
      activeTab: "chat",
      activeConversationId: "conv-back-1",
      chatDraft: {
        text: "回迁页内草稿",
        images: [{ dataUrl: "data:image/png;base64,QUJD", mimeType: "image/png" }]
      },
      settings: { open: true, section: "appearance" }
    };

    const reply = vi.fn();
    const pending = dispatchContentScriptMessage(
      {
        type: "reader-enter",
        readerUrl: BILI_VIDEO_URL,
        migration: snapshot
      },
      reply
    );
    expect(pending).toBe(true);

    await waitForFast(() => {
      expect(reply).toHaveBeenCalledWith({ ok: true });
    });

    expect(isBrowserSidePanelModeEnabled()).toBe(false);
    expect(isSidePanelOpenForTab()).toBe(false);
    expect(state.settings.readerSplitLayout).toBe(false);
    expect(isReaderViewOpen()).toBe(true);
    expect(getReaderActiveScriptTab()).toBe("chat");
    expect(domainMocks.applyMigrationState).toHaveBeenCalledWith({
      activeConversationId: "conv-back-1",
      chatDraft: snapshot.chatDraft
    });
    expect(state.reader.readingSettingsExpanded).toBe(true);
    const appearanceView = document.getElementById("biliscriptSettingsSubpageAppearance");
    expect(appearanceView?.hidden).toBe(false);
  });

  it("浏览器侧边栏模式开启时，视频页收到非迁移 reader-enter / reader-restore / reader-toggle 绝不弹出页内覆盖", async () => {
    setLocationUrl(BILI_VIDEO_URL);
    buildReaderDom();
    syncSidePanelModePreference(true);
    transitionReaderShell("closed");

    const enterReply = vi.fn();
    expect(
      dispatchContentScriptMessage({ type: "reader-enter", readerUrl: BILI_VIDEO_URL }, enterReply)
    ).toBe(false);
    expect(enterReply).toHaveBeenCalledWith({ ok: true });

    const restoreReply = vi.fn();
    expect(
      dispatchContentScriptMessage({ type: "reader-restore", readerUrl: BILI_VIDEO_URL }, restoreReply)
    ).toBe(false);
    expect(restoreReply).toHaveBeenCalledWith({ ok: true });

    const toggleReply = vi.fn();
    expect(
      dispatchContentScriptMessage({ type: "reader-toggle", readerUrl: BILI_VIDEO_URL }, toggleReply)
    ).toBe(false);
    expect(toggleReply).toHaveBeenCalledWith({ ok: true, open: false });

    expect(isReaderViewOpen()).toBe(false);
    expect(domainMocks.ensureReaderDomain).not.toHaveBeenCalled();
  });

  it("真实路径迁移水合：直接通过真实 chat-tab.ts applyMigrationState 还原活跃对话、文本草稿与 ImagePart 附图并由 captureReaderMigrationSnapshot 完整回读", async () => {
    setLocationUrl(BILI_VIDEO_URL);
    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    document.body.innerHTML = `<div id="${ids.root}">${uiRenderer.buildUiHtml()}</div>`;

    const view = document.getElementById(ids.readingView);
    if (view) {
      view.hidden = false;
      view.classList.add("open");
    }
    transitionReaderShell("open");
    clipState.setSite("bilibili");
    clipState.setBvid("BV1xx411c7mD");
    clipState.setCid("2001");
    clipState.setTitle("真实迁移测试视频");
    clipState.setCurrentUrl(BILI_VIDEO_URL);
    clipState.setSubtitleBody([{ from: 0, to: 10, content: "字幕内容" }]);
    clipState.setSubtitleFetchState("ready");

    const memLocal = createMemoryStorageArea();
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome?.runtime,
        id: "test-ext-id",
        getURL: vi.fn((path = "") => `chrome-extension://test-ext-id/${path}`),
        sendMessage: vi.fn((message: { type?: string }, cb?: (resp: unknown) => void) => {
          if (message?.type === "ai-providers-list") {
            cb?.({
              ok: true,
              providers: [
                {
                  id: "prov-test",
                  name: "Test AI",
                  protocol: "openai",
                  enabled: true,
                  hasApiKey: true,
                  models: ["gpt-4o-mini"]
                }
              ]
            });
            return;
          }
          if (message?.type === "get-settings") {
            cb?.({ ok: true, settings: { ...DEFAULT_SETTINGS } });
            return;
          }
          if (message?.type === "subtitle-cache") {
            cb?.({ handled: false });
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
        ...globalThis.chrome?.storage,
        local: memLocal,
        sync: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {})
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn()
        }
      }
    });

    const { saveConversationEntry } = await import(
      "../../apps/extension/src/chat/conversation-storage.js"
    );
    const { createSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const { configureSubtitleCacheStoreForTests } = await import(
      "../../apps/extension/src/subtitle/store-client.js"
    );
    configureSubtitleCacheStoreForTests(createSubtitleIdbStore({ indexedDB: null }));

    const convOther = {
      id: mustConversationId("conv-real-other"),
      kind: "chat" as const,
      title: "旧对话",
      contextKey: "video:BV1xx411c7mD|2001",
      contextTitle: "真实迁移测试视频",
      contextUrl: BILI_VIDEO_URL,
      isVideoContext: true,
      createdAt: 1000,
      updatedAt: 1000,
      contextRef: { bvid: "BV1xx411c7mD", cid: "2001", url: BILI_VIDEO_URL, title: "真实迁移测试视频" },
      messages: [{ role: "user" as const, content: "旧对话消息" }]
    };
    const convTarget = {
      id: mustConversationId("conv-real-target"),
      kind: "chat" as const,
      title: "目标迁移对话",
      contextKey: "video:BV1xx411c7mD|2001",
      contextTitle: "真实迁移测试视频",
      contextUrl: BILI_VIDEO_URL,
      isVideoContext: true,
      createdAt: 2000,
      updatedAt: 2000,
      contextRef: { bvid: "BV1xx411c7mD", cid: "2001", url: BILI_VIDEO_URL, title: "真实迁移测试视频" },
      messages: [
        { role: "user" as const, content: "目标对话提问内容" },
        { role: "assistant" as const, content: "目标对话历史回答" }
      ]
    };
    await saveConversationEntry(convOther, { maxCount: 0 });
    await saveConversationEntry(convTarget, { maxCount: 0 });

    const realChatTab = await vi.importActual<
      typeof import("../../apps/extension/src/reader/chat/tab.js")
    >("../../apps/extension/src/reader/chat/tab.js");
    domainMocks.ensureReaderChatTab.mockResolvedValue(realChatTab);

    const snapshot: SidePanelMigrationSnapshot = {
      activeTab: "chat",
      activeConversationId: "conv-real-target",
      chatDraft: {
        text: "真实路径未发送草稿",
        images: [{ dataUrl: "data:image/png;base64,QUJDRA==", mimeType: "image/png" }]
      },
      settings: { open: false }
    };

    try {
      await applyReaderMigrationSnapshot(snapshot);

      const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement | null;
      const messages = document.getElementById(ids.readingChatMessages);
      const imageStrip = document.getElementById(ids.readingChatImageStrip);

      expect(getReaderActiveScriptTab()).toBe("chat");
      expect(input?.value).toBe("真实路径未发送草稿");
      expect(messages?.textContent).toContain("目标对话提问内容");
      expect(messages?.textContent).toContain("目标对话历史回答");
      expect(imageStrip?.querySelectorAll("img").length).toBeGreaterThan(0);

      const roundTripped = captureReaderMigrationSnapshot();
      expect(roundTripped).toEqual({
        activeTab: "chat",
        activeConversationId: "conv-real-target",
        chatDraft: {
          text: "真实路径未发送草稿",
          images: [{ dataUrl: "data:image/png;base64,QUJDRA==", mimeType: "image/png" }]
        },
        settings: { open: false }
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
