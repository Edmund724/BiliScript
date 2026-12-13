// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState, setLocationUrl, NORMAL_PAGE_URL, READER_MODE_URL } from "../setup.js";

const mocks = vi.hoisted(() => ({
  loadScriptButton: vi.fn(() => Promise.resolve({})),
  enterReaderMode: vi.fn(async () => {
    const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
    transitionReaderShell("open");
  })
}));

vi.mock("../../apps/extension/src/ui/lazy-script-button.js", () => ({
  loadScriptButton: mocks.loadScriptButton
}));
vi.mock("../../apps/extension/src/ui/lazy-ui.js", () => ({
  ensureUiReady: vi.fn(() => Promise.resolve())
}));
vi.mock("../../apps/extension/src/reader/lazy-reader-presentation.js", () => ({
  hydrateReaderStateFromSettings: vi.fn(() => Promise.resolve()),
  applyPrePaintReaderTheme: vi.fn(() => Promise.resolve()),
  applyReadingViewPresentation: vi.fn(() => Promise.resolve()),
  announceReadingStatus: vi.fn()
}));
vi.mock("../../apps/extension/src/reader/lazy-reader.js", () => ({
  ensureReaderDomain: vi.fn(() => Promise.resolve({
    enterReaderMode: mocks.enterReaderMode
  }))
}));

function stubChrome(settings?: { autoOpenReader?: boolean }, holdStyleInsert = false) {
  const pendingStyleInserts: Array<{ files: string[]; resolve: () => void }> = [];
  vi.stubGlobal("chrome", {
    runtime: {
      getURL: vi.fn((path) => `chrome-extension://test/${path}`),
      lastError: null,
      sendMessage: vi.fn((_message, callback) => {
        if (_message?.type === "get-settings") {
          if (settings) {
            callback?.({ ok: true, settings });
          }
        } else if (_message?.type === "content-style-insert") {
          if (holdStyleInsert) {
            pendingStyleInserts.push({
              files: [...(_message.files ?? [])],
              resolve: () => callback?.({ ok: true })
            });
          } else {
            callback?.({ ok: true });
          }
        } else {
          callback?.({ ok: true });
        }
        return undefined;
      }),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: vi.fn(() => false) }
    },
    storage: {
      sync: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {})
      },
      local: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {})
      },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
    }
  });
  return { pendingStyleInserts };
}

async function flushMicrotasks(times = 20) {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

const trackedObservers = new Set<MutationObserver>();
const NativeMutationObserver = globalThis.MutationObserver;
class TrackedMutationObserver extends NativeMutationObserver {
  constructor(callback: MutationCallback) {
    super(callback);
    trackedObservers.add(this);
  }
}

function disconnectTrackedObservers() {
  for (const observer of trackedObservers) {
    observer.disconnect();
  }
  trackedObservers.clear();
}

function setPageUrl(url: string) {
  if (new URL(url).origin !== location.origin) {
    (globalThis as unknown as { jsdom: { reconfigure: (opts: { url: string }) => void } }).jsdom.reconfigure({
      url
    });
  } else {
    setLocationUrl(url);
  }
}

beforeEach(() => {
  vi.stubGlobal("MutationObserver", TrackedMutationObserver);
  disconnectTrackedObservers();
  setPageUrl(NORMAL_PAGE_URL);
  resetModuleState();
  sessionStorage.clear();
  mocks.loadScriptButton.mockClear();
  mocks.enterReaderMode.mockClear();
});

afterEach(() => {
  disconnectTrackedObservers();
  sessionStorage.clear();
  setPageUrl(NORMAL_PAGE_URL);
  document.body.innerHTML = "";
  document.head.querySelectorAll('link[data-biliscript-style="1"]').forEach((link) => link.remove());
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  vi.restoreAllMocks();
});

describe("script-button 快路径（不等 getSettings 水合）", () => {
  it("SW 冷启动（get-settings 未回包）时 script 按钮模块已装载", async () => {
    setLocationUrl(NORMAL_PAGE_URL);
    stubChrome();

    await import("../../apps/extension/src/entry/content.js");
    await flushMicrotasks();

    expect(mocks.loadScriptButton).toHaveBeenCalledTimes(1);
  });
});

describe("阅读模式首屏样式门控", () => {
  async function expectGateAfterStyleLoad(url: string, settings?: { autoOpenReader?: boolean }) {
    setLocationUrl(url);
    const { pendingStyleInserts } = stubChrome(settings, true);
    const htmlSetAttribute = vi.spyOn(document.documentElement, "setAttribute");
    const bodySetAttribute = vi.spyOn(document.body, "setAttribute");

    await import("../../apps/extension/src/entry/content.js");
    await flushMicrotasks();

    expect(document.documentElement.getAttribute("data-biliscript-reader-mode")).toBeNull();
    expect(document.body.getAttribute("data-biliscript-reader-mode")).toBeNull();
    expect(htmlSetAttribute).not.toHaveBeenCalledWith("data-biliscript-reader-mode", "1");
    expect(bodySetAttribute).not.toHaveBeenCalledWith("data-biliscript-reader-mode", "1");
    expect(document.head.querySelectorAll('link[data-biliscript-style="1"]')).toHaveLength(0);

    expect(pendingStyleInserts).toHaveLength(1);
    expect(pendingStyleInserts[0].files).toEqual([
      "entry/styles/tokens-primitive.css",
      "entry/styles/reader.css",
      "entry/styles/reader-gate.css"
    ]);
    pendingStyleInserts[0].resolve();
    await flushMicrotasks();

    expect(htmlSetAttribute).toHaveBeenCalledWith("data-biliscript-reader-mode", "1");
    expect(bodySetAttribute).toHaveBeenCalledWith("data-biliscript-reader-mode", "1");
  }

  it("直达阅读 URL：insertCSS 完成前不设置门控属性", async () => {
    await expectGateAfterStyleLoad(READER_MODE_URL);
  });

  it("autoOpenReader：insertCSS 完成前不设置门控属性", async () => {
    await expectGateAfterStyleLoad(NORMAL_PAGE_URL, { autoOpenReader: true });
  });
});

describe("无 URL 参数同步页面的刷新恢复", () => {
  const WATCHLATER_URL = "https://www.bilibili.com/list/watchlater?bvid=BV1wl000001&oid=101";

  function trackPageHideListeners() {
    const nativeAdd = window.addEventListener.bind(window);
    const nativeRemove = window.removeEventListener.bind(window);
    const listeners: Array<{
      listener: EventListenerOrEventListenerObject;
      options?: boolean | AddEventListenerOptions;
    }> = [];
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
      if (type === "pagehide" && listener) {
        listeners.push({ listener, ...(options !== undefined ? { options } : {}) });
      }
      return nativeAdd(type, listener as EventListenerOrEventListenerObject, options);
    });
    return {
      detachAll() {
        for (const item of listeners.splice(0)) {
          nativeRemove("pagehide", item.listener, item.options);
        }
      }
    };
  }

  function stubNavigationType(type: NavigationTimingType) {
    vi.spyOn(performance, "getEntriesByType").mockImplementation((entryType: string) => {
      if (entryType === "navigation") {
        return [{ type } as PerformanceNavigationTiming];
      }
      return [];
    });
  }

  function stubReferrer(value: string) {
    vi.spyOn(document, "referrer", "get").mockReturnValue(value);
  }

  async function bootContent(
    url: string,
    options: { settings?: { autoOpenReader?: boolean }; holdStyleInsert?: boolean } = {}
  ) {
    setPageUrl(url);
    const chromeStub = stubChrome(options.settings ?? { autoOpenReader: false }, options.holdStyleInsert);
    await import("../../apps/extension/src/entry/content.js");
    await flushMicrotasks();
    return chromeStub;
  }

  async function simulateReloadBoundary(
    tracker: ReturnType<typeof trackPageHideListeners>,
    nextUrl: string,
    options: { invokePersist?: boolean } = {}
  ) {
    if (options.invokePersist) {
      const { getReaderShellState } = await import("../../packages/reader/src/core/state.js");
      const { persistReaderReloadRestoreState } = await import("../../apps/extension/src/reader/page-state.js");
      const shellState = getReaderShellState();
      persistReaderReloadRestoreState(shellState === "open" || shellState === "entering");
    }
    const saved = sessionStorage.getItem("biliscript:reload-open");
    window.dispatchEvent(new Event("pagehide"));
    const afterHide = sessionStorage.getItem("biliscript:reload-open");
    tracker.detachAll();
    disconnectTrackedObservers();
    document.documentElement.removeAttribute("data-biliscript-reader-mode");
    document.body.removeAttribute("data-biliscript-reader-mode");
    setPageUrl(NORMAL_PAGE_URL);
    resetModuleState();
    setPageUrl(nextUrl);
    if (afterHide !== null) {
      sessionStorage.setItem("biliscript:reload-open", afterHide);
    } else if (saved !== null) {
      sessionStorage.removeItem("biliscript:reload-open");
    }
    mocks.enterReaderMode.mockClear();
  }

  it.each([
    ["稍后再看页", WATCHLATER_URL, WATCHLATER_URL],
    [
      "稍后再看页（刷新后队列切到下一条）",
      WATCHLATER_URL,
      "https://www.bilibili.com/list/watchlater?bvid=BV1wl000002&oid=102"
    ],
    [
      "收藏夹播单页",
      "https://www.bilibili.com/list/ml4110522184?oid=117323927129038&bvid=BV1RWaw6jEay",
      "https://www.bilibili.com/list/ml4110522184?oid=117323927129038&bvid=BV1RWaw6jEay"
    ],
    [
      "活动专题页",
      "https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f",
      "https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f"
    ],
    [
      "YouTube 观看页",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    ]
  ])("%s：开着面板刷新（reload）后自动重新打开且门控属性不被守卫清除", async (_label, beforeUrl, afterUrl) => {
    const tracker = trackPageHideListeners();
    try {
      await bootContent(beforeUrl);
      const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
      transitionReaderShell("open");

      await simulateReloadBoundary(tracker, afterUrl, { invokePersist: true });
      stubNavigationType("reload");

      const { pendingStyleInserts } = await bootContent(afterUrl, { holdStyleInsert: true });
      expect(pendingStyleInserts).toHaveLength(1);
      pendingStyleInserts[0].resolve();
      await flushMicrotasks();

      expect(document.documentElement.getAttribute("data-biliscript-reader-mode")).toBe("1");
      expect(document.body.getAttribute("data-biliscript-reader-mode")).toBe("1");
      expect(mocks.enterReaderMode).toHaveBeenCalledTimes(1);
    } finally {
      tracker.detachAll();
    }
  });

  it("稍后再看页：关闭面板后刷新不会自动重新打开", async () => {
    const tracker = trackPageHideListeners();
    try {
      await bootContent(WATCHLATER_URL);
      const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
      transitionReaderShell("open");
      transitionReaderShell("closed");

      await simulateReloadBoundary(tracker, WATCHLATER_URL, { invokePersist: true });
      stubNavigationType("reload");

      await bootContent(WATCHLATER_URL);
      expect(mocks.enterReaderMode).not.toHaveBeenCalled();
      expect(document.documentElement.getAttribute("data-biliscript-reader-mode")).toBeNull();
    } finally {
      tracker.detachAll();
    }
  });

  it("稍后再看页：从首页链接导航回来（navigate + 非空 referrer）不误开面板，且消费掉旧记录", async () => {
    const tracker = trackPageHideListeners();
    try {
      await bootContent(WATCHLATER_URL);
      const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
      transitionReaderShell("open");

      await simulateReloadBoundary(tracker, WATCHLATER_URL, { invokePersist: true });
      stubNavigationType("navigate");
      stubReferrer("https://www.bilibili.com/");

      await bootContent(WATCHLATER_URL);
      expect(mocks.enterReaderMode).not.toHaveBeenCalled();

      await simulateReloadBoundary(tracker, WATCHLATER_URL);
      stubNavigationType("reload");
      await bootContent(WATCHLATER_URL);
      expect(mocks.enterReaderMode).not.toHaveBeenCalled();
    } finally {
      tracker.detachAll();
    }
  });

  it("稍后再看页：地址栏直接回车同页重载（navigate + 空 referrer）自动恢复打开", async () => {
    const tracker = trackPageHideListeners();
    try {
      await bootContent(WATCHLATER_URL);
      const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
      transitionReaderShell("open");

      await simulateReloadBoundary(tracker, WATCHLATER_URL, { invokePersist: true });
      stubNavigationType("navigate");
      stubReferrer("");

      await bootContent(WATCHLATER_URL);
      expect(mocks.enterReaderMode).toHaveBeenCalledTimes(1);
    } finally {
      tracker.detachAll();
    }
  });

  it("稍后再看页：刷新恢复中途（entering 状态）连按第二次刷新仍能恢复打开", async () => {
    const tracker = trackPageHideListeners();
    try {
      await bootContent(WATCHLATER_URL);
      const { transitionReaderShell } = await import("../../packages/reader/src/core/state.js");
      transitionReaderShell("open");

      await simulateReloadBoundary(tracker, WATCHLATER_URL, { invokePersist: true });
      stubNavigationType("reload");
      await bootContent(WATCHLATER_URL, { holdStyleInsert: true });
      expect(mocks.enterReaderMode).not.toHaveBeenCalled();

      await simulateReloadBoundary(tracker, WATCHLATER_URL);
      stubNavigationType("reload");
      await bootContent(WATCHLATER_URL);
      expect(mocks.enterReaderMode).toHaveBeenCalledTimes(1);
    } finally {
      tracker.detachAll();
    }
  });
});
