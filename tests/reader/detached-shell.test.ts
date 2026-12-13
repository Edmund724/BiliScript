import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NORMAL_PAGE_URL,
  READER_MODE_URL,
  resetModuleState,
  setLocationUrl
} from "../setup.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { installConnectPortHost } from "../helpers/fake-chrome-port.js";
import { OFFSCREEN_CHAT_PORT_NAME } from "../../packages/reader/src/chat/protocol.js";
import {
  MERMAID_BLOCK_ATTR,
  MERMAID_SOURCE_CLASS
} from "../../packages/reader/src/ui/markdown-block-constants.js";

const mermaidBoundary = vi.hoisted(() => ({
  initialize: vi.fn(),
  detectType: vi.fn(() => "flowchart"),
  render: vi.fn(async (id: string) => ({ svg: `<svg id="${id}"></svg>` }))
}));

vi.mock("mermaid", () => ({
  default: mermaidBoundary
}));

class StubChildWindow extends EventTarget {
  closed = false;
  innerWidth: number;
  innerHeight: number;
  document: Document;
  focus = vi.fn();
  private closeTriggersPagehide: boolean;

  constructor(options: { width?: number; height?: number; closeTriggersPagehide?: boolean } = {}) {
    super();
    this.innerWidth = options.width ?? 540;
    this.innerHeight = options.height ?? 720;
    this.closeTriggersPagehide = options.closeTriggersPagehide ?? true;
    this.document = document.implementation.createHTMLDocument("Detached");
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.closeTriggersPagehide) {
      this.dispatchEvent(new Event("pagehide"));
    }
  }
}

interface ChildRealmConstructors {
  MouseEvent: typeof MouseEvent;
  KeyboardEvent: typeof KeyboardEvent;
}

function asChildWindow(win: StubChildWindow): Window {
  return win as unknown as Window;
}

function stubPipWindow(requestWindow: () => Promise<Window>) {
  vi.stubGlobal("documentPictureInPicture", { requestWindow });
}

function createCrossRealmIframe(): {
  iframe: HTMLIFrameElement;
  childDoc: Document;
  childWin: StubChildWindow;
  events: ChildRealmConstructors;
} {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const childDoc = iframe.contentDocument!;
  const contentWin = iframe.contentWindow! as Window & ChildRealmConstructors;
  const childWin = new StubChildWindow({ width: 540, height: 720 });
  childWin.document = childDoc;
  return {
    iframe,
    childDoc,
    childWin,
    events: {
      MouseEvent: contentWin.MouseEvent,
      KeyboardEvent: contentWin.KeyboardEvent
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildStylesReply(message: unknown) {
  const styles: Record<string, string> = {};
  if (isRecord(message) && Array.isArray(message.files)) {
    for (const file of message.files) {
      if (typeof file === "string") {
        styles[file] = `/* ${file} */`;
      }
    }
  }
  return { ok: true, styles };
}

function readChatPrompt(message: unknown): string | null {
  if (isRecord(message) && message.action === "chat" && typeof message.prompt === "string") {
    return message.prompt;
  }
  return null;
}

function mountRightAnchor(): void {
  const anchor = document.createElement("div");
  anchor.className = "right-container";
  document.body.appendChild(anchor);
}

let state: typeof import("../../packages/reader/src/core/state.js").state;
let clipState: typeof import("../../packages/reader/src/core/state.js").clipState;
let getReaderShellState: typeof import("../../packages/reader/src/core/state.js").getReaderShellState;
let contentEventBus: typeof import("../../apps/extension/src/shared/content-event-bus.js").contentEventBus;
let activeHost: typeof import("../../packages/reader/src/shared/active-host.js");
let styleInjector: typeof import("../../apps/extension/src/shared/style-injector.js");
let detachedWindow: typeof import("../../apps/extension/src/reader/detached-window.js");
let shell: typeof import("../../apps/extension/src/reader/shell.js");
let presentation: typeof import("../../apps/extension/src/reader/presentation.js");
let readerState: typeof import("../../packages/reader/src/reader/state.js");
let readerBus: typeof import("../../apps/extension/src/reader/reader-bus.js");
let settingsMode: typeof import("../../apps/extension/src/reader/settings-mode.js");
let commandPalette: typeof import("../../apps/extension/src/reader/command-palette.js");
let scriptHost: typeof import("../../apps/extension/src/reader/script-host.js");
let lazyPlayerAi: typeof import("../../apps/extension/src/ai/lazy-player-ai.js");
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
let clipTxMod: typeof import("../../apps/extension/src/entry/clip-switch-transaction.js");
let videoShared: typeof import("../../apps/extension/src/bilibili/video-id-shared.js");

let chatPromptsSent: string[];
let cleanupDisposers: Array<() => void>;

function getReadingView(doc: Document = activeHost.getActiveReaderDocument()): HTMLElement | null {
  return doc.getElementById(readerState.ids.readingView);
}

function installDeferredLocalStorageGet(): {
  started: () => boolean;
  resolve: (value: Record<string, unknown>) => void;
} {
  let isStarted = false;
  let release: (value: Record<string, unknown>) => void = () => {};
  const originalGet = chrome.storage.local.get.bind(chrome.storage.local);
  const deferredGet: typeof chrome.storage.local.get = ((keys?: unknown, callback?: (items: Record<string, unknown>) => void) => {
    chrome.storage.local.get = originalGet;
    const promise = new Promise<Record<string, unknown>>((resolve) => {
      isStarted = true;
      release = (value) => {
        callback?.(value);
        resolve(value);
      };
    });
    return callback ? undefined : promise;
  }) as typeof chrome.storage.local.get;
  chrome.storage.local.get = deferredGet;
  return {
    started: () => isStarted,
    resolve: (value) => release(value)
  };
}

beforeAll(async () => {
  const ui = await import("../../apps/extension/src/ui/ui-renderer.js");
  ui.ensureUiReady();
  await Promise.all([
    import("../../apps/extension/src/reader/shell.js"),
    import("../../apps/extension/src/reader/index.js"),
    import("../../apps/extension/src/reader/chat-tab.js"),
    import("../../apps/extension/src/reader/command-palette.js"),
    import("../../packages/reader/src/ui/mermaid-render.js")
  ]);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
}, 30_000);

beforeEach(async () => {
  resetModuleState();
  setLocationUrl(NORMAL_PAGE_URL);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  mountRightAnchor();
  Reflect.deleteProperty(globalThis, "documentPictureInPicture");
  vi.clearAllMocks();

  chatPromptsSent = [];
  cleanupDisposers = [];

  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false)
    }))
  );

  installChromeHost({
    runtime: {
      lastError: null,
      getURL: (path: string) => `chrome-extension://test/${path}`,
      getManifest: () => ({ version: "0.0.0" }),
      sendMessage: vi.fn((message: unknown, callback?: (response: unknown) => void) => {
        const msgType = isRecord(message) && typeof message.type === "string" ? message.type : "";
        if (msgType === "content-style-read") {
          callback?.(buildStylesReply(message));
          return undefined;
        }
        if (msgType === "ai-providers-list") {
          callback?.({
            ok: true,
            providers: [
              {
                id: "p1",
                name: "Test AI",
                type: "openai",
                model: "gpt-test",
                enabled: true,
                hasSavedKey: true
              }
            ]
          });
          return undefined;
        }
        if (msgType === "get-settings") {
          callback?.({ ok: true, settings: {} });
          return undefined;
        }
        if (msgType === "subtitle-cache") {
          callback?.({ handled: false });
          return undefined;
        }
        if (msgType === "fetch-json") {
          callback?.({ ok: true, data: { code: 0, data: { replies: [] } } });
          return undefined;
        }
        callback?.({ ok: true });
        return undefined;
      })
    }
  });

  installConnectPortHost((port, info) => {
    if (info.name !== OFFSCREEN_CHAT_PORT_NAME) {
      return;
    }
    port.postMessage.mockImplementation((msg: unknown) => {
      port.posted.push(msg);
      const prompt = readChatPrompt(msg);
      if (prompt) {
        chatPromptsSent.push(prompt);
        queueMicrotask(() => {
          port.emitMessage({ type: "done" });
        });
      }
    });
  });

  const [
    coreState,
    eventBusModule,
    activeHostModule,
    styleInjectorModule,
    detachedWindowModule,
    shellModule,
    presentationModule,
    readerStateModule,
    readerBusModule,
    settingsModeModule,
    commandPaletteModule,
    scriptHostModule,
    lazyPlayerAiModule,
    uiRendererModule,
    clipTxModule,
    videoSharedModule
  ] = await Promise.all([
    import("../../packages/reader/src/core/state.js"),
    import("../../apps/extension/src/shared/content-event-bus.js"),
    import("../../packages/reader/src/shared/active-host.js"),
    import("../../apps/extension/src/shared/style-injector.js"),
    import("../../apps/extension/src/reader/detached-window.js"),
    import("../../apps/extension/src/reader/shell.js"),
    import("../../apps/extension/src/reader/presentation.js"),
    import("../../packages/reader/src/reader/state.js"),
    import("../../apps/extension/src/reader/reader-bus.js"),
    import("../../apps/extension/src/reader/settings-mode.js"),
    import("../../apps/extension/src/reader/command-palette.js"),
    import("../../apps/extension/src/reader/script-host.js"),
    import("../../apps/extension/src/ai/lazy-player-ai.js"),
    import("../../apps/extension/src/ui/ui-renderer.js"),
    import("../../apps/extension/src/entry/clip-switch-transaction.js"),
    import("../../apps/extension/src/bilibili/video-id-shared.js")
  ]);

  state = coreState.state;
  clipState = coreState.clipState;
  getReaderShellState = coreState.getReaderShellState;
  contentEventBus = eventBusModule.contentEventBus;
  activeHost = activeHostModule;
  styleInjector = styleInjectorModule;
  detachedWindow = detachedWindowModule;
  shell = shellModule;
  presentation = presentationModule;
  readerState = readerStateModule;
  readerBus = readerBusModule;
  settingsMode = settingsModeModule;
  commandPalette = commandPaletteModule;
  scriptHost = scriptHostModule;
  lazyPlayerAi = lazyPlayerAiModule;
  uiRenderer = uiRendererModule;
  clipTxMod = clipTxModule;
  videoShared = videoSharedModule;
});

afterEach(async () => {
  for (const dispose of cleanupDisposers) {
    dispose();
  }
  cleanupDisposers = [];
  readerBus?.setChatTabOutsideClickHandler(null);
  commandPalette?.disposeCommandPalette();
  try {
    detachedWindow?.closeDetachedWindowHost(true);
  } catch {
  }
  try {
    await shell?.exitReaderShell();
  } catch {
  }
  Reflect.deleteProperty(globalThis, "documentPictureInPicture");
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("M2 独立窗口 Shell 生命周期与路由", () => {
  it("detachReaderShell 迁移面板与滚动位置至独立窗口，暂停 script-host 并保持 #biliscript-root 在页内", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 760 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await styleInjector.ensureReaderStyles();

    const openerRoot = document.getElementById(readerState.ids.root)!;
    const openerView = document.getElementById(readerState.ids.readingView)!;
    expect(openerView.style.getPropertyValue("--biliscript-script-left")).not.toBe("");
    const subtitleList = document.getElementById(readerState.ids.readingSubtitleList)!;
    subtitleList.scrollTop = 184;

    const ok = await shell.detachReaderShell();

    expect(ok).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(true);
    expect(state.reader.readingDetached).toBe(true);
    expect(state.reader.readingDetachedMode).toBe("pip");
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(shell.isReaderShellIntact()).toBe(true);

    expect(document.getElementById(readerState.ids.root)).toBe(openerRoot);
    expect(openerRoot.contains(document.getElementById(readerState.ids.readingView))).toBe(false);

    const movedView = getReadingView(pipWin.document)!;
    expect(movedView).not.toBeNull();
    expect(movedView.ownerDocument).toBe(pipWin.document);
    expect(movedView.style.getPropertyValue("--biliscript-script-left")).toBe("");
    expect(movedView.getAttribute("data-biliscript-detached")).toBe("1");
    expect(pipWin.document.documentElement.getAttribute("data-biliscript-reader-mode")).toBe("1");
    expect(pipWin.document.documentElement.getAttribute("data-biliscript-detached")).toBe("1");
    expect(pipWin.document.body.getAttribute("data-biliscript-reading-active")).toBe("1");
    expect(pipWin.document.head.querySelectorAll('link[data-biliscript-style="1"]').length).toBe(0);
    expect(pipWin.document.head.querySelectorAll('style[data-biliscript-style="1"]').length).toBeGreaterThan(0);
    expect(pipWin.document.getElementById(readerState.ids.readingSubtitleList)!.scrollTop).toBe(184);
    expect(pipWin.focus).toHaveBeenCalled();
    expect(pipWin.document.getElementById(uiRenderer.DETACH_BTN_ID)!.getAttribute("aria-pressed")).toBe("true");
    expect(pipWin.document.getElementById(uiRenderer.DETACH_BTN_ID)!.title).toBe("归位回页面");
    expect((pipWin.document.getElementById(uiRenderer.DETACH_BTN_ID) as HTMLButtonElement).hidden).toBe(true);
    expect((pipWin.document.getElementById(readerState.ids.readingCloseBtn) as HTMLButtonElement).hidden).toBe(true);
  });

  it("弹窗被拦截时 detachReaderShell 保持面板留在页内并展示非阻塞提示", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    state.setSettings({ ...state.settings, detachedWindowMode: "popup" });

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    const ok = await shell.detachReaderShell();

    expect(ok).toBe(false);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(state.reader.readingDetached).toBe(false);
    expect(
      document.getElementById(readerState.ids.root)!.contains(document.getElementById(readerState.ids.readingView))
    ).toBe(true);

    const notice = document.getElementById(uiRenderer.DETACHED_NOTICE_ID)!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("阻止");
  });

  it("redockReaderShell 归位面板、清理镜像样式、恢复 script-host 与滚动位置并保持打开", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 760 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await styleInjector.ensureReaderStyles();
    await shell.detachReaderShell();

    const detachedSub = pipWin.document.getElementById(readerState.ids.readingSubtitleList)!;
    detachedSub.scrollTop = 312;
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });

    const ok = await shell.redockReaderShell();
    rafSpy.mockRestore();

    expect(ok).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(state.reader.readingDetached).toBe(false);
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(shell.isReaderShellIntact()).toBe(true);
    expect(pipWin.closed).toBe(true);
    expect(pipWin.document.head.querySelectorAll('style[data-biliscript-style="1"]').length).toBe(0);

    const openerView = document.getElementById(readerState.ids.readingView)!;
    expect(document.getElementById(readerState.ids.root)!.contains(openerView)).toBe(true);
    expect(openerView.getAttribute("data-biliscript-detached")).toBeNull();
    expect(openerView.getAttribute("data-biliscript-reader-restore")).toBe("1");
    rafCallbacks.forEach((cb) => cb(0));
    expect(openerView.getAttribute("data-biliscript-reader-restore")).toBeNull();
    expect(openerView.style.getPropertyValue("--biliscript-script-left")).not.toBe("");
    expect(document.getElementById(readerState.ids.readingSubtitleList)!.scrollTop).toBe(312);
    expect(document.getElementById(uiRenderer.DETACH_BTN_ID)!.getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById(uiRenderer.DETACH_BTN_ID)!.title).toBe("弹出独立窗口");
    expect((document.getElementById(uiRenderer.DETACH_BTN_ID) as HTMLButtonElement).hidden).toBe(false);
    expect((document.getElementById(readerState.ids.readingCloseBtn) as HTMLButtonElement).hidden).toBe(false);
  });

  it("子窗口外部 pagehide 关闭时同步抢救面板回 #biliscript-root 并完整归位回页内", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 760 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await styleInjector.ensureReaderStyles();
    await shell.detachReaderShell();
    pipWin.document.getElementById(readerState.ids.readingSubtitleList)!.scrollTop = 275;

    pipWin.closed = true;
    pipWin.dispatchEvent(new Event("pagehide"));

    const rescuedView = document.getElementById(readerState.ids.readingView)!;
    expect(document.getElementById(readerState.ids.root)!.contains(rescuedView)).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(state.reader.readingDetached).toBe(false);
    expect(rescuedView.style.getPropertyValue("--biliscript-script-left")).not.toBe("");

    await vi.waitFor(() => {
      expect(getReaderShellState()).toBe("open");
      expect(readerState.isReaderViewOpen()).toBe(true);
      expect(shell.isReaderShellIntact()).toBe(true);
    });
    const view = document.getElementById(readerState.ids.readingView)!;
    expect(view.hidden).toBe(false);
    expect(view.classList.contains("open")).toBe(true);
    expect(view.getAttribute("data-biliscript-detached")).toBeNull();
    expect(document.getElementById(readerState.ids.readingSubtitleList)!.scrollTop).toBe(275);
    expect((document.getElementById(uiRenderer.DETACH_BTN_ID) as HTMLButtonElement).hidden).toBe(false);
    expect((document.getElementById(readerState.ids.readingCloseBtn) as HTMLButtonElement).hidden).toBe(false);
    expect(pipWin.document.head.querySelectorAll('style[data-biliscript-style="1"]').length).toBe(0);
  });

  it("原位模式切换迁移 DOM/样式并在被拦截时保留原窗口且显示非阻塞提示", async () => {
    const pipWin = new StubChildWindow({ width: 560, height: 700 });
    const popupWin = new StubChildWindow({ width: 560, height: 700 });
    const requestWindow = vi.fn(async () => asChildWindow(pipWin));
    stubPipWindow(requestWindow);
    vi.spyOn(window, "open").mockImplementation(() => asChildWindow(popupWin));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await styleInjector.ensureReaderStyles();
    await shell.detachReaderShell();
    pipWin.document.getElementById(readerState.ids.readingSubtitleList)!.scrollTop = 220;

    const switchedToPopup = await activeHost.requestDetachedModeSwitch("popup");
    expect(switchedToPopup).toBe(true);
    expect(pipWin.closed).toBe(true);
    expect(popupWin.closed).toBe(false);
    expect(state.reader.readingDetachedMode).toBe("popup");
    expect(activeHost.getActiveReaderDocument()).toBe(popupWin.document);
    expect(popupWin.document.title).toContain("文摘");
    const popupView = popupWin.document.getElementById(readerState.ids.readingView)!;
    expect(detachedWindow.isOpenerRealmWrapperPinnedForTests(popupView)).toBe(true);
    expect((popupWin.document.getElementById(uiRenderer.DETACH_BTN_ID) as HTMLButtonElement).hidden).toBe(false);
    expect((popupWin.document.getElementById(readerState.ids.readingCloseBtn) as HTMLButtonElement).hidden).toBe(true);
    expect(popupWin.document.getElementById(readerState.ids.readingSubtitleList)!.scrollTop).toBe(220);
    expect(pipWin.document.head.querySelectorAll('style[data-biliscript-style="1"]').length).toBe(0);
    expect(popupWin.document.head.querySelectorAll('link[data-biliscript-style="1"]').length).toBe(0);
    expect(popupWin.document.head.querySelectorAll('style[data-biliscript-style="1"]').length).toBeGreaterThan(0);

    requestWindow.mockRejectedValueOnce(new Error("blocked"));
    const switchedBackBlocked = await shell.switchDetachedWindowMode("pip");
    expect(switchedBackBlocked).toBe(false);
    expect(popupWin.closed).toBe(false);
    expect(activeHost.isReaderDetached()).toBe(true);
    expect(detachedWindow.getDetachedWindowHost()?.document).toBe(popupWin.document);

    const notice = popupWin.document.getElementById(uiRenderer.DETACHED_NOTICE_ID)!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("下次弹出时生效");
  });

  it("并发 detach/switch/redock 在 shellTransactionQueue 上串行收敛", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    const popupWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));
    vi.spyOn(window, "open").mockImplementation(() => asChildWindow(popupWin));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });

    const [d, s, r] = await Promise.all([
      shell.detachReaderShell(),
      shell.switchDetachedWindowMode("popup"),
      shell.redockReaderShell()
    ]);

    expect(d).toBe(true);
    expect(s).toBe(true);
    expect(r).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(
      document.getElementById(readerState.ids.root)!.contains(document.getElementById(readerState.ids.readingView))
    ).toBe(true);
  });

  it("独立窗口态执行 exitReaderShell 直接关闭窗口、归还隐藏面板并跳过退场动画等待", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();
    expect(activeHost.isReaderDetached()).toBe(true);

    await shell.exitReaderShell();

    expect(pipWin.closed).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(readerState.isReaderViewOpen()).toBe(false);
    const view = document.getElementById(readerState.ids.readingView)!;
    expect(document.getElementById(readerState.ids.root)!.contains(view)).toBe(true);
    expect(view.hidden).toBe(true);
    expect(view.getAttribute("data-biliscript-detached")).toBeNull();
  });

  it("独立窗口态同步主题/色板/排版变量/发光/降透/头部按钮且 B 站探测保持在 opener", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const movedView = pipWin.document.getElementById(readerState.ids.readingView)!;
    const mermaidBlock = pipWin.document.createElement("div");
    mermaidBlock.setAttribute(MERMAID_BLOCK_ATTR, "done");
    mermaidBlock.setAttribute("data-biliscript-mermaid-theme", "light");
    const srcPre = pipWin.document.createElement("pre");
    srcPre.className = MERMAID_SOURCE_CLASS;
    const srcCode = pipWin.document.createElement("code");
    srcCode.textContent = "graph TD; A-->B";
    srcPre.appendChild(srcCode);
    mermaidBlock.appendChild(srcPre);
    movedView.appendChild(mermaidBlock);

    state.reader.setTheme("dark");
    state.reader.setThemeMode("dark");
    state.reader.setPalette("editorial");
    state.setSettings({
      ...state.settings,
      readerFontSizeScale: 120,
      chatLineHeight: 170,
      chatParagraphSpacing: 16,
      chatInputGlow: false,
      reduceTransparency: true
    });

    presentation.applyReadingViewPresentation();

    expect(pipWin.document.documentElement.dataset.biliscriptReaderTheme).toBe("dark");
    expect(pipWin.document.documentElement.dataset.biliscriptReaderPalette).toBe("editorial");
    expect(pipWin.document.body.dataset.biliscriptReaderTheme).toBe("dark");
    expect(pipWin.document.body.dataset.biliscriptReaderPalette).toBe("editorial");
    expect(pipWin.document.documentElement.dataset.chatInputGlow).toBe("0");
    expect(pipWin.document.documentElement.dataset.biliscriptReduceTransparency).toBe("1");
    expect(pipWin.document.documentElement.style.getPropertyValue("--biliscript-reader-font-scale")).toBe("1.2");
    expect(pipWin.document.documentElement.style.getPropertyValue("--biliscript-chat-line-height")).toBe("1.7");
    expect(pipWin.document.documentElement.style.getPropertyValue("--biliscript-chat-paragraph-spacing")).toBe("16px");
    expect(pipWin.document.getElementById(readerState.ids.readingThemeSelect)!.title).toBe("主题：深色");
    await vi.waitFor(() => {
      expect(mermaidBlock.getAttribute("data-biliscript-mermaid-theme")).toBe("dark");
      expect(mermaidBlock.querySelector(".biliscript-md-mermaid-svg svg")).not.toBeNull();
    });
    expect(mermaidBoundary.initialize).toHaveBeenCalledWith(expect.objectContaining({ theme: "dark" }));
    expect(activeHost.getOpenerDocument()).toBe(document);
  });

  it("独立窗口态外部入口：open 仅聚焦窗口，chat 聚焦并执行提问且不摘除快速按钮，restore 为空操作", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    clipState.setSite("bilibili");
    clipState.setBvid("BV1test000000");
    clipState.setAid("100");
    clipState.setCid("101");
    clipState.setTitle("测试视频");
    clipState.setVideoDuration(300);
    clipState.setSubtitleBody([{ from: 0, to: 10, content: "测试字幕内容" }]);
    clipState.setSubtitleFetchState("ready");

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const quickBtn = document.createElement("button");
    quickBtn.id = "biliscript-player-ai-quick-action";
    document.body.appendChild(quickBtn);

    const replaceStateSpy = vi.spyOn(history, "replaceState");
    pipWin.focus.mockClear();

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    expect(pipWin.focus).toHaveBeenCalledTimes(1);
    expect(document.getElementById("biliscript-player-ai-quick-action")).toBe(quickBtn);
    expect(lazyPlayerAi.isPlayerAiLoaded()).toBe(false);
    expect(replaceStateSpy).not.toHaveBeenCalled();
    expect(activeHost.isReaderDetached()).toBe(true);

    await shell.enterReaderShell({ readerUrl: "", intent: "chat", prompt: "总结这期视频" });
    expect(pipWin.focus).toHaveBeenCalledTimes(2);
    expect(chatPromptsSent).toEqual(["总结这期视频"]);
    expect(document.getElementById("biliscript-player-ai-quick-action")).toBe(quickBtn);
    expect(lazyPlayerAi.isPlayerAiLoaded()).toBe(false);
    expect(activeHost.isReaderDetached()).toBe(true);

    pipWin.focus.mockClear();
    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "restore" });
    expect(pipWin.focus).not.toHaveBeenCalled();
    expect(activeHost.isReaderDetached()).toBe(true);
  });

  it("独立窗口态 script-host 保持暂停，不写锚定变量", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const movedView = pipWin.document.getElementById(readerState.ids.readingView)!;
    scriptHost.openScriptHost();
    scriptHost.relayoutScriptHost();

    expect(movedView.style.getPropertyValue("--biliscript-script-left")).toBe("");
    expect(movedView.getAttribute("data-biliscript-script-dock")).toBeNull();
  });

  it("SPA 切 P/切视频保持独立窗口打开且 ensureUiReady 不重复建壳，离开视频页时退出", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    let currentUrl = READER_MODE_URL;
    let currentSig = "BV1test000000:1";
    let runId = 0;
    const refreshReaderClip = vi.fn(async () => {});
    const enterReaderShellOnUrlNavigation = vi.fn(async () => {});

    const tx = clipTxMod.createClipSwitchTransaction({
      readUrl: () => currentUrl,
      computeSignature: () => (currentUrl.includes("BV1other00001") ? "BV1other00001:1" : currentUrl.includes("t.bilibili.com") ? "" : "BV1test000000:1"),
      readSignature: () => currentSig,
      writeIdentity: (u, s) => {
        currentUrl = u;
        currentSig = s;
      },
      readRunId: () => runId,
      writeRunId: (id) => {
        runId = id;
      },
      enforceNormalPageStateIfNeeded: vi.fn(),
      isReaderViewOpen: readerState.isReaderViewOpen,
      isReaderMode: videoShared.isReaderMode,
      isSupportedVideoPage: videoShared.isSupportedVideoPage,
      shouldAutoOpen: () => true,
      isPlayerAiLoaded: () => false,
      ensureUiReady: async () => {
        uiRenderer.ensureUiReady();
      },
      resetClipState: vi.fn(),
      syncPlayerAiQuickAction: vi.fn(),
      enterReaderShellOnUrlNavigation,
      refreshReaderClip,
      exitReaderShell: shell.exitReaderShell,
      startSubtitlePrefetch: vi.fn(),
      logWarn: vi.fn()
    });

    currentUrl = "https://www.bilibili.com/video/BV1other00001/";
    tx.handleUrlChange();

    await vi.waitFor(() => {
      expect(refreshReaderClip).toHaveBeenCalledTimes(1);
    });
    expect(enterReaderShellOnUrlNavigation).not.toHaveBeenCalled();
    expect(
      document.getElementById(readerState.ids.root)!.querySelectorAll(`#${readerState.ids.readingView}`)
    ).toHaveLength(0);
    expect(activeHost.isReaderDetached()).toBe(true);
    expect(pipWin.closed).toBe(false);

    currentUrl = "https://t.bilibili.com/";
    tx.handleUrlChange();

    await vi.waitFor(() => {
      expect(readerState.isReaderViewOpen()).toBe(false);
    });
    expect(pipWin.closed).toBe(true);
  });

  it("reader-gate.css 全屏规则豁免独立窗口且无多余溢出/裸写滚动条", () => {
    const gateCss = readFileSync(join(process.cwd(), "packages/reader/src/styles/reader-gate.css"), "utf8");
    expect(gateCss).toContain('#biliscript-reading-view:not([data-biliscript-detached="1"])');
    expect(gateCss).toContain('html[data-biliscript-detached="1"]');
    expect(gateCss).toContain("--biliscript-script-width: 100vw;");
    expect(gateCss).toContain("width: 100vw;");
    expect(gateCss).toContain("height: 100vh;");
    expect(gateCss).toContain("overflow: hidden;");

    styleInjector.syncStylesToDocument(document);
  });

  it("switchDetachedWindowMode 在等待几何尺寸期间触发子窗口 pagehide 时取消切换且不打开幽灵窗口", async () => {
    const popupWin = new StubChildWindow({ width: 0, height: 0 });
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    const pipRequest = vi.fn(async () => asChildWindow(pipWin));
    stubPipWindow(pipRequest);
    vi.spyOn(window, "open").mockImplementation(() => asChildWindow(popupWin));
    state.setSettings({ ...state.settings, detachedWindowMode: "popup" });

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const storageGate = installDeferredLocalStorageGet();

    const switchPromise = shell.switchDetachedWindowMode("pip");
    await vi.waitFor(() => {
      expect(storageGate.started()).toBe(true);
    });
    popupWin.close();
    storageGate.resolve({});

    expect(await switchPromise).toBe(false);
    expect(pipRequest).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(getReaderShellState()).toBe("open");
      expect(readerState.isReaderViewOpen()).toBe(true);
      expect(activeHost.isReaderDetached()).toBe(false);
    });
    const openerView = document.getElementById(readerState.ids.readingView)!;
    expect(document.getElementById(readerState.ids.root)!.contains(openerView)).toBe(true);
    expect(openerView.hidden).toBe(false);
    expect(openerView.classList.contains("open")).toBe(true);
  });

  it("requestWindow 期间触发子窗口 pagehide 且切换被拦截时不将面板重迁回已关闭子窗口", async () => {
    const popupWin = new StubChildWindow({ width: 540, height: 720 });
    vi.spyOn(window, "open").mockImplementation(() => asChildWindow(popupWin));
    state.setSettings({ ...state.settings, detachedWindowMode: "popup" });

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();
    const originalView = popupWin.document.getElementById(readerState.ids.readingView)!;

    stubPipWindow(
      vi.fn(async () => {
        popupWin.close();
        throw new Error("blocked");
      })
    );

    const switched = await shell.switchDetachedWindowMode("pip");

    expect(switched).toBe(false);
    expect(originalView.ownerDocument).toBe(document);
    expect(document.getElementById(readerState.ids.root)!.contains(originalView)).toBe(true);
    expect(state.reader.readingDetached).toBe(false);
    expect(activeHost.isReaderDetached()).toBe(false);

    await vi.waitFor(() => {
      expect(getReaderShellState()).toBe("open");
      expect(readerState.isReaderViewOpen()).toBe(true);
      expect(originalView.hidden).toBe(false);
    });
  });

  it("独立窗口态阅读视图节点被移除后执行 exitReaderShell 仍能干净收尾退出", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const onClosed = vi.fn();
    const unsubscribe = contentEventBus.on("reader:closed", onClosed);
    pipWin.document.getElementById(readerState.ids.readingView)!.remove();

    await expect(shell.exitReaderShell()).resolves.toBeUndefined();
    unsubscribe();

    expect(getReaderShellState()).toBe("closed");
    expect(readerState.isReaderViewOpen()).toBe(false);
    expect(pipWin.closed).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("独立窗口态面板损坏时 enterReaderShell restore 会自愈关闭并重新在页内打开", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const movedView = pipWin.document.getElementById(readerState.ids.readingView)!;
    movedView.hidden = true;
    expect(shell.isReaderShellIntact()).toBe(false);

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "restore" });

    expect(getReaderShellState()).toBe("open");
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(pipWin.closed).toBe(true);
    expect(shell.isReaderShellIntact()).toBe(true);
    expect(
      document.getElementById(readerState.ids.root)!.contains(document.getElementById(readerState.ids.readingView))
    ).toBe(true);
  });

  it("独立窗口态阅读视图被移除后，enterReaderShell restore 能自愈重建视图并页内重开", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    pipWin.document.getElementById(readerState.ids.readingView)!.remove();
    expect(shell.isReaderShellIntact()).toBe(false);

    await expect(
      shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "restore" })
    ).resolves.toBeUndefined();

    expect(getReaderShellState()).toBe("open");
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(pipWin.closed).toBe(true);
    expect(shell.isReaderShellIntact()).toBe(true);
    const rebuiltView = document.getElementById(readerState.ids.readingView);
    expect(rebuiltView).not.toBeNull();
    expect(document.getElementById(readerState.ids.root)!.contains(rebuiltView)).toBe(true);
  });

  it("独立窗口态阅读视图被移除并 exitReaderShell 后，再次 enterReaderShell open 能重建视图并打开", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    pipWin.document.getElementById(readerState.ids.readingView)!.remove();
    await shell.exitReaderShell();
    expect(getReaderShellState()).toBe("closed");

    await expect(
      shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" })
    ).resolves.toBeUndefined();

    expect(getReaderShellState()).toBe("open");
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(shell.isReaderShellIntact()).toBe(true);
    const rebuiltView = document.getElementById(readerState.ids.readingView);
    expect(rebuiltView).not.toBeNull();
    expect(document.getElementById(readerState.ids.root)!.contains(rebuiltView)).toBe(true);
  });

  it("跨 realm 独立窗口内元素聚焦时，exitReaderShell 先 blur 再归还节点并恢复宿主焦点", async () => {
    const { iframe, childDoc, childWin } = createCrossRealmIframe();
    stubPipWindow(vi.fn(async () => asChildWindow(childWin)));

    const returnBtn = document.createElement("button");
    returnBtn.id = "test-return-focus-btn";
    document.body.appendChild(returnBtn);
    returnBtn.focus();

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const movedView = childDoc.getElementById(readerState.ids.readingView)!;
    const childInput = childDoc.createElement("input");
    movedView.appendChild(childInput);
    expect(childInput instanceof HTMLElement).toBe(false);
    childInput.focus();
    expect(childDoc.activeElement).toBe(childInput);
    const blurSpy = vi.spyOn(childInput, "blur");

    await shell.exitReaderShell();

    expect(blurSpy).toHaveBeenCalledTimes(1);
    expect(getReaderShellState()).toBe("closed");
    expect(document.activeElement).toBe(returnBtn);
    iframe.remove();
  });

  it("跨 realm 独立窗口内元素聚焦时，外部 pagehide 归位不触发退出焦点恢复且保持阅读视图开启并聚焦", async () => {
    const { iframe, childDoc, childWin } = createCrossRealmIframe();
    stubPipWindow(vi.fn(async () => asChildWindow(childWin)));

    const returnBtn = document.createElement("button");
    returnBtn.id = "test-external-close-return-btn";
    document.body.appendChild(returnBtn);
    returnBtn.focus();

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const movedView = childDoc.getElementById(readerState.ids.readingView)!;
    const childInput = childDoc.createElement("input");
    movedView.appendChild(childInput);
    childInput.focus();
    const blurSpy = vi.spyOn(childInput, "blur");

    childWin.closed = true;
    childWin.dispatchEvent(new Event("pagehide"));

    expect(blurSpy).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(getReaderShellState()).toBe("open");
      expect(readerState.isReaderViewOpen()).toBe(true);
      expect(activeHost.isReaderDetached()).toBe(false);
    });
    expect(document.activeElement).not.toBe(returnBtn);
    iframe.remove();
  });

  it("redockReaderShell 归位时不触发关闭焦点恢复，且保持阅读视图打开并聚焦", async () => {
    const pipWin = new StubChildWindow({ width: 540, height: 720 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));

    const returnBtn = document.createElement("button");
    returnBtn.id = "test-redock-return-btn";
    document.body.appendChild(returnBtn);
    returnBtn.focus();

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const movedView = pipWin.document.getElementById(readerState.ids.readingView)!;
    const childInput = pipWin.document.createElement("input");
    movedView.appendChild(childInput);
    childInput.focus();
    const blurSpy = vi.spyOn(childInput, "blur");

    const ok = await shell.redockReaderShell();

    expect(ok).toBe(true);
    expect(blurSpy).not.toHaveBeenCalled();
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(document.activeElement).not.toBe(returnBtn);
  });

  it("pendingDetachedExternalClose 期间排队的 detachReaderShell 直接返回 false 且不打开新窗口", async () => {
    const pipWin1 = new StubChildWindow({ width: 0, height: 0 });
    const pipWin2 = new StubChildWindow({ width: 540, height: 720 });
    const requestWindow = vi
      .fn<() => Promise<Window>>()
      .mockResolvedValueOnce(asChildWindow(pipWin1))
      .mockResolvedValueOnce(asChildWindow(pipWin2));
    stubPipWindow(requestWindow);

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await shell.detachReaderShell();

    const storageGate = installDeferredLocalStorageGet();

    const switchPromise = shell.switchDetachedWindowMode("popup");
    await vi.waitFor(() => {
      expect(storageGate.started()).toBe(true);
    });

    const queuedDetach = shell.detachReaderShell();
    pipWin1.close();
    storageGate.resolve({});

    expect(await switchPromise).toBe(false);
    expect(await queuedDetach).toBe(false);
    expect(requestWindow).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(getReaderShellState()).toBe("open");
      expect(readerState.isReaderViewOpen()).toBe(true);
      expect(activeHost.isReaderDetached()).toBe(false);
    });
    expect(document.getElementById(readerState.ids.readingView)!.hidden).toBe(false);
  });

  it("跨 realm iframe 独立窗口态 detachReaderShell 与完整态 ensureUiReady 正确切换按钮并单次响应子文档监听", async () => {
    const { iframe, childDoc, childWin, events: iframeWin } = createCrossRealmIframe();
    stubPipWindow(vi.fn(async () => asChildWindow(childWin)));

    const onOutsideClick = vi.fn();
    const onSettingsClose = vi.fn();
    const onSettingsBack = vi.fn(() => false);
    readerBus.setChatTabOutsideClickHandler(onOutsideClick);
    cleanupDisposers.push(settingsMode.registerReaderSettingsCloseListener(onSettingsClose));
    cleanupDisposers.push(settingsMode.registerReaderSettingsBackInterceptor(onSettingsBack));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    expect(await shell.detachReaderShell()).toBe(true);

    const detachBtn = childDoc.getElementById(uiRenderer.DETACH_BTN_ID) as HTMLButtonElement;
    const closeBtn = childDoc.getElementById(readerState.ids.readingCloseBtn) as HTMLButtonElement;
    expect(detachBtn.title).toBe("归位回页面");
    expect(detachBtn.getAttribute("aria-pressed")).toBe("true");
    expect(detachBtn.hidden).toBe(true);
    expect(closeBtn.hidden).toBe(true);

    state.reader.setSettingsExpanded(true);
    onOutsideClick.mockClear();
    onSettingsClose.mockClear();
    onSettingsBack.mockClear();

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).not.toHaveBeenCalled();
    expect(onSettingsClose).not.toHaveBeenCalled();
    expect(state.reader.readingSettingsExpanded).toBe(true);

    childDoc.body.dispatchEvent(new iframeWin.MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(onSettingsClose).toHaveBeenCalledTimes(1);
    expect(state.reader.readingSettingsExpanded).toBe(false);

    state.reader.setSettingsExpanded(true);
    childDoc.dispatchEvent(new iframeWin.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onSettingsBack).toHaveBeenCalledTimes(1);
    expect(state.reader.readingSettingsExpanded).toBe(false);

    childDoc.dispatchEvent(
      new iframeWin.KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })
    );
    await vi.waitFor(() => {
      expect(commandPalette.isCommandPaletteOpen()).toBe(true);
    });
    expect(childDoc.getElementById("biliscript-command-palette")).not.toBeNull();
    commandPalette.closeCommandPalette();

    uiRenderer.ensureUiReady({ forceRecreate: false });
    state.reader.setSettingsExpanded(true);
    onOutsideClick.mockClear();
    onSettingsClose.mockClear();
    onSettingsBack.mockClear();

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).not.toHaveBeenCalled();
    expect(onSettingsClose).not.toHaveBeenCalled();
    expect(state.reader.readingSettingsExpanded).toBe(true);

    childDoc.body.dispatchEvent(new iframeWin.MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(onSettingsClose).toHaveBeenCalledTimes(1);
    expect(state.reader.readingSettingsExpanded).toBe(false);

    state.reader.setSettingsExpanded(true);
    childDoc.dispatchEvent(new iframeWin.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onSettingsBack).toHaveBeenCalledTimes(1);
    expect(state.reader.readingSettingsExpanded).toBe(false);

    childDoc.dispatchEvent(
      new iframeWin.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true })
    );
    await vi.waitFor(() => {
      expect(commandPalette.isCommandPaletteOpen()).toBe(true);
    });
    commandPalette.closeCommandPalette();

    await shell.exitReaderShell();
    iframe.remove();
  });

  it("空根重建（restore 与 exit+open）后再次进入跨 realm iframe 独立窗口，按钮状态与子文档监听均单次生效", async () => {
    const pipWin0 = new StubChildWindow({ width: 540, height: 720 });
    const realm1 = createCrossRealmIframe();
    const realm2 = createCrossRealmIframe();

    stubPipWindow(
      vi
        .fn<() => Promise<Window>>()
        .mockResolvedValueOnce(asChildWindow(pipWin0))
        .mockResolvedValueOnce(asChildWindow(realm1.childWin))
        .mockResolvedValueOnce(asChildWindow(realm2.childWin))
    );

    const onOutsideClick = vi.fn();
    const onSettingsClose = vi.fn();
    const onSettingsBack = vi.fn(() => false);
    readerBus.setChatTabOutsideClickHandler(onOutsideClick);
    cleanupDisposers.push(settingsMode.registerReaderSettingsCloseListener(onSettingsClose));
    cleanupDisposers.push(settingsMode.registerReaderSettingsBackInterceptor(onSettingsBack));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    expect(await shell.detachReaderShell()).toBe(true);

    pipWin0.document.getElementById(readerState.ids.readingView)!.remove();
    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "restore" });
    expect(await shell.detachReaderShell()).toBe(true);

    const btn1 = realm1.childDoc.getElementById(uiRenderer.DETACH_BTN_ID) as HTMLButtonElement;
    expect(btn1.title).toBe("归位回页面");
    expect(btn1.getAttribute("aria-pressed")).toBe("true");

    state.reader.setSettingsExpanded(true);
    onOutsideClick.mockClear();
    onSettingsClose.mockClear();
    onSettingsBack.mockClear();

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).not.toHaveBeenCalled();

    realm1.childDoc.body.dispatchEvent(new realm1.events.MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(onSettingsClose).toHaveBeenCalledTimes(1);

    state.reader.setSettingsExpanded(true);
    realm1.childDoc.dispatchEvent(new realm1.events.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onSettingsBack).toHaveBeenCalledTimes(1);

    realm1.childDoc.dispatchEvent(
      new realm1.events.KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })
    );
    await vi.waitFor(() => {
      expect(commandPalette.isCommandPaletteOpen()).toBe(true);
    });
    commandPalette.closeCommandPalette();

    realm1.childDoc.getElementById(readerState.ids.readingView)!.remove();
    await shell.exitReaderShell();
    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    expect(await shell.detachReaderShell()).toBe(true);

    const btn2 = realm2.childDoc.getElementById(uiRenderer.DETACH_BTN_ID) as HTMLButtonElement;
    expect(btn2.title).toBe("归位回页面");
    expect(btn2.getAttribute("aria-pressed")).toBe("true");

    state.reader.setSettingsExpanded(true);
    onOutsideClick.mockClear();
    onSettingsClose.mockClear();
    onSettingsBack.mockClear();

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    realm1.childDoc.body.dispatchEvent(new realm1.events.MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).not.toHaveBeenCalled();

    realm2.childDoc.body.dispatchEvent(new realm2.events.MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(onSettingsClose).toHaveBeenCalledTimes(1);

    state.reader.setSettingsExpanded(true);
    realm2.childDoc.dispatchEvent(new realm2.events.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onSettingsBack).toHaveBeenCalledTimes(1);

    realm2.childDoc.dispatchEvent(
      new realm2.events.KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })
    );
    await vi.waitFor(() => {
      expect(commandPalette.isCommandPaletteOpen()).toBe(true);
    });
    commandPalette.closeCommandPalette();

    await shell.exitReaderShell();
    realm1.iframe.remove();
    realm2.iframe.remove();
  });

  it("Probe R3-6：独立窗口态视图被移除且未先 exit/restore 时调用 ensureUiReady 关闭残留宿主并重建页内面板", async () => {
    const { iframe, childDoc, childWin, events: iframeWin } = createCrossRealmIframe();
    stubPipWindow(vi.fn(async () => asChildWindow(childWin)));

    const onOutsideClick = vi.fn();
    const onSettingsClose = vi.fn();
    const onSettingsBack = vi.fn(() => false);
    readerBus.setChatTabOutsideClickHandler(onOutsideClick);
    cleanupDisposers.push(settingsMode.registerReaderSettingsCloseListener(onSettingsClose));
    cleanupDisposers.push(settingsMode.registerReaderSettingsBackInterceptor(onSettingsBack));

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    expect(await shell.detachReaderShell()).toBe(true);

    childDoc.getElementById(readerState.ids.readingView)!.remove();
    expect(activeHost.isReaderDetached()).toBe(true);
    expect(state.reader.readingDetached).toBe(true);

    const cleanedDocs: Document[] = [];
    const unregisterCleanup = detachedWindow.registerDetachedDocumentCleanup((doc) => {
      cleanedDocs.push(doc);
    });
    try {
      expect(() => uiRenderer.ensureUiReady()).not.toThrow();
      expect(cleanedDocs).toContain(childDoc);
    } finally {
      unregisterCleanup();
    }

    expect(childWin.closed).toBe(true);
    expect(activeHost.isReaderDetached()).toBe(false);
    expect(state.reader.readingDetached).toBe(false);
    expect(state.reader.readingDetachedMode).toBeNull();

    const rebuiltRoot = document.getElementById(readerState.ids.root)!;
    const rebuiltView = document.getElementById(readerState.ids.readingView)!;
    expect(rebuiltRoot).not.toBeNull();
    expect(rebuiltView).not.toBeNull();
    expect(rebuiltRoot.contains(rebuiltView)).toBe(true);
    const detachBtn = document.getElementById(uiRenderer.DETACH_BTN_ID) as HTMLButtonElement;
    expect(detachBtn.title).toBe("弹出独立窗口");
    expect(detachBtn.getAttribute("aria-pressed")).toBe("false");

    state.reader.setSettingsExpanded(true);
    onOutsideClick.mockClear();
    onSettingsClose.mockClear();
    onSettingsBack.mockClear();

    childDoc.body.dispatchEvent(new iframeWin.MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).not.toHaveBeenCalled();

    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
    expect(onSettingsClose).toHaveBeenCalledTimes(1);

    state.reader.setSettingsExpanded(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onSettingsBack).toHaveBeenCalledTimes(1);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    await vi.waitFor(() => {
      expect(commandPalette.isCommandPaletteOpen()).toBe(true);
    });
    commandPalette.closeCommandPalette();

    await shell.exitReaderShell();
    iframe.remove();
  });

  it("switchDetachedWindowMode 在候选窗口于迁移后立即关闭时回滚至原窗口，保留包装器固定与标题并清理失败文档", async () => {
    const pipWin = new StubChildWindow({ width: 560, height: 700 });
    const flakyPopup = new StubChildWindow({ width: 560, height: 700 });
    stubPipWindow(vi.fn(async () => asChildWindow(pipWin)));
    vi.spyOn(window, "open").mockImplementation(() => asChildWindow(flakyPopup));
    clipState.setTitle("回滚测试视频");

    await shell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    await styleInjector.ensureReaderStyles();
    await shell.detachReaderShell();

    const cleanedDocs: Document[] = [];
    const unregister = detachedWindow.registerDetachedDocumentCleanup((doc) => {
      cleanedDocs.push(doc);
    });
    const origAppendChild = flakyPopup.document.body.appendChild.bind(flakyPopup.document.body);
    vi.spyOn(flakyPopup.document.body, "appendChild").mockImplementation(<T extends Node>(node: T): T => {
      const appended = origAppendChild(node);
      flakyPopup.closed = true;
      return appended;
    });

    try {
      const switched = await shell.switchDetachedWindowMode("popup");
      expect(switched).toBe(false);
      const restoredView = pipWin.document.getElementById(readerState.ids.readingView)!;
      expect(restoredView).not.toBeNull();
      expect(restoredView.ownerDocument).toBe(pipWin.document);
      expect(activeHost.getActiveReaderDocument()).toBe(pipWin.document);
      expect(state.reader.readingDetachedMode).toBe("pip");
      expect(pipWin.document.title).toBe("回滚测试视频 - 文摘");
      expect(detachedWindow.isOpenerRealmWrapperPinnedForTests(restoredView)).toBe(true);
      expect(cleanedDocs).toContain(flakyPopup.document);
    } finally {
      unregister();
    }
  });
});
