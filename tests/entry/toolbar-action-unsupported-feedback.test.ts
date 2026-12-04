// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setupEnvironment } from "../setup.js";
import { sendMessageToTab } from "../../extension/shared/tab-utils.js";
import {
  renderUnsupportedPageToast,
  UNSUPPORTED_PAGE_ACTION_TITLE,
  UNSUPPORTED_PAGE_TOAST_DURATION_MS,
  UNSUPPORTED_PAGE_TOAST_MESSAGE
} from "../../extension/entry/unsupported-page-feedback.js";

vi.mock("../../extension/shared/tab-utils.js", () => ({
  sendMessageToTab: vi.fn(async () => ({ ok: true })),
  waitForTabComplete: vi.fn(async () => true)
}));

const VIDEO_URL = "https://www.bilibili.com/video/BV1abc000000/";

function flushMicrotasks() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("SW 半边：非支持页 action 点击的可见反馈", () => {
  let onClickedListener: (tab: chrome.tabs.Tab) => void;
  let updatedListeners: Array<
    (tabId: number, changeInfo: { status?: string; url?: string }, tab: unknown) => void
  >;
  const actionOnClickedAddListener = vi.fn();
  const tabsOnUpdatedAddListener = vi.fn();
  const setBadgeText = vi.fn<(details: { tabId?: number; text: string }) => Promise<void>>(async () => {});
  const setBadgeBackgroundColor = vi.fn<
    (details: { tabId?: number; color: string }) => Promise<void>
  >(async () => {});
  const setTitle = vi.fn<(details: { tabId?: number; title: string }) => Promise<void>>(async () => {});
  const executeScript = vi.fn<
    (injection: { target: { tabId: number }; func: unknown; args?: unknown[] }) => Promise<unknown[]>
  >(async () => []);

  beforeAll(async () => {
    setupEnvironment();
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        lastError: null,
        getURL: (path: string) => `chrome-extension://test/${path}`,
        sendMessage: vi.fn(),
        getManifest: () => ({ version: "9.9.9" }),
        onInstalled: { addListener: vi.fn() },
        onMessage: { addListener: vi.fn() }
      },
      tabs: { ...globalThis.chrome.tabs, onUpdated: { addListener: tabsOnUpdatedAddListener } },
      action: {
        ...globalThis.chrome.action,
        onClicked: { addListener: actionOnClickedAddListener },
        setBadgeText,
        setBadgeBackgroundColor,
        setTitle
      },
      scripting: { executeScript },
      storage: {
        ...globalThis.chrome.storage,
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
        sync: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
      }
    });
    await import("../../extension/entry/background.js");
    onClickedListener = actionOnClickedAddListener.mock.calls[0][0] as typeof onClickedListener;
    updatedListeners = tabsOnUpdatedAddListener.mock.calls.map(
      (call) =>
        call[0] as (tabId: number, changeInfo: { status?: string; url?: string }, tab: unknown) => void
    );
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.mocked(sendMessageToTab).mockClear();
    vi.mocked(sendMessageToTab).mockImplementation(async () => ({ ok: true }));
    setBadgeText.mockClear();
    setBadgeBackgroundColor.mockClear();
    setTitle.mockClear();
    executeScript.mockReset();
    executeScript.mockResolvedValue([]);
  });

  it("受支持视频页：零打扰——无「!」徽标/无引导标题/无注入，照常派发 reader-enter", async () => {
    onClickedListener({ id: 7, url: VIDEO_URL });

    await vi.waitFor(() => expect(sendMessageToTab).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    const badgeCalls = setBadgeText.mock.calls.map((call) => call[0]);
    expect(badgeCalls.every((details) => details.text === "")).toBe(true);
    expect(setBadgeBackgroundColor).not.toHaveBeenCalled();
    const titleCalls = setTitle.mock.calls.map((call) => call[0]);
    expect(titleCalls.every((details) => details.title === "")).toBe(true);
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("受支持页成功打开面板后：清掉本标签页的非支持反馈（徽标清空、标题回落默认）", async () => {
    onClickedListener({ id: 7, url: "https://www.bilibili.com/" });
    await vi.waitFor(() => expect(setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "!" }));

    onClickedListener({ id: 7, url: VIDEO_URL });
    await vi.waitFor(() => expect(sendMessageToTab).toHaveBeenCalledTimes(1));

    await vi.waitFor(() => expect(setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "" }));
    await vi.waitFor(() => expect(setTitle).toHaveBeenCalledWith({ tabId: 7, title: "" }));
  });

  it("首页（www.bilibili.com 非支持页）：! 徽标 + 标题引导 + 页内提示注入", async () => {
    onClickedListener({ id: 7, url: "https://www.bilibili.com/" });

    await vi.waitFor(() => expect(setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "!" }));
    await flushMicrotasks();

    expect(setBadgeBackgroundColor).toHaveBeenCalledWith({ tabId: 7, color: expect.any(String) });
    expect(setTitle).toHaveBeenCalledWith({ tabId: 7, title: UNSUPPORTED_PAGE_ACTION_TITLE });
    expect(executeScript).toHaveBeenCalledTimes(1);
    const injection = executeScript.mock.calls[0][0];
    expect(injection.target).toEqual({ tabId: 7 });
    expect(typeof injection.func).toBe("function");
    expect(injection.args).toEqual([UNSUPPORTED_PAGE_TOAST_MESSAGE, UNSUPPORTED_PAGE_TOAST_DURATION_MS]);
  });

  it("番剧/课堂/av/带目标连播页：均属受支持视频页，零打扰派发 reader-enter", async () => {
    const supportedUrls = [
      "https://www.bilibili.com/bangumi/play/ep123456",
      "https://www.bilibili.com/cheese/play/ep7890",
      "https://www.bilibili.com/video/av170001",
      "https://www.bilibili.com/medialist/play/watchlater?bvid=BV1xx411c7mD"
    ];
    for (let i = 0; i < supportedUrls.length; i += 1) {
      onClickedListener({ id: 30 + i, url: supportedUrls[i] });
    }

    await vi.waitFor(() => expect(sendMessageToTab).toHaveBeenCalledTimes(supportedUrls.length));
    await flushMicrotasks();

    const badgeCalls = setBadgeText.mock.calls.map((call) => call[0]);
    expect(badgeCalls.every((details) => details.text === "")).toBe(true);
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("非播放子页（如 /anime/、/bangumi/media/ 介绍页）：同属 www.bilibili.com 非支持页，同样徽标 + 页内提示", async () => {
    onClickedListener({ id: 8, url: "https://www.bilibili.com/anime/" });
    onClickedListener({ id: 9, url: "https://www.bilibili.com/bangumi/media/md123456" });

    await vi.waitFor(() => expect(setBadgeText).toHaveBeenCalledWith({ tabId: 8, text: "!" }));
    await vi.waitFor(() => expect(setBadgeText).toHaveBeenCalledWith({ tabId: 9, text: "!" }));
    await flushMicrotasks();

    expect(setTitle).toHaveBeenCalledWith({ tabId: 8, title: UNSUPPORTED_PAGE_ACTION_TITLE });
    expect(setTitle).toHaveBeenCalledWith({ tabId: 9, title: UNSUPPORTED_PAGE_ACTION_TITLE });
    expect(executeScript).toHaveBeenCalledTimes(2);
    expect(executeScript.mock.calls[0][0].target).toEqual({ tabId: 8 });
    expect(executeScript.mock.calls[1][0].target).toEqual({ tabId: 9 });
  });

  it("权限边界：search./space. 子域、裸域与站外页只徽标+标题，绝不尝试注入", async () => {
    onClickedListener({ id: 7, url: "https://search.bilibili.com/all?keyword=x" });
    onClickedListener({ id: 8, url: "https://space.bilibili.com/123" });
    onClickedListener({ id: 9, url: "https://bilibili.com/" });
    onClickedListener({ id: 10, url: "https://example.com/" });
    onClickedListener({ id: 11, url: "https://m.youtube.com/watch?v=dQw4w9WgXcQ" });

    await vi.waitFor(() => expect(setBadgeText).toHaveBeenCalledTimes(5));
    await flushMicrotasks();

    for (const tabId of [7, 8, 9, 10, 11]) {
      expect(setBadgeText).toHaveBeenCalledWith({ tabId, text: "!" });
      expect(setTitle).toHaveBeenCalledWith({ tabId, title: UNSUPPORTED_PAGE_ACTION_TITLE });
    }
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("YouTube 桌面非 watch 页（首页 / Shorts）：触发 ! 徽标 + 标题 + 页内提示注入", async () => {
    onClickedListener({ id: 21, url: "https://www.youtube.com/" });
    onClickedListener({ id: 22, url: "https://www.youtube.com/shorts/dQw4w9WgXcQ" });

    await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(2));
    await flushMicrotasks();

    expect(setBadgeText).toHaveBeenCalledWith({ tabId: 21, text: "!" });
    expect(setBadgeText).toHaveBeenCalledWith({ tabId: 22, text: "!" });
    expect(executeScript.mock.calls[0][0].target).toEqual({ tabId: 21 });
    expect(executeScript.mock.calls[1][0].target).toEqual({ tabId: 22 });
  });

  it("缺 tab.url 的非支持页：仍给徽标+标题（所有不支持页都有反馈），不注入", async () => {
    onClickedListener({ id: 7 });

    await vi.waitFor(() => expect(setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "!" }));
    await flushMicrotasks();

    expect(setTitle).toHaveBeenCalledWith({ tabId: 7, title: UNSUPPORTED_PAGE_ACTION_TITLE });
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("注入失败降级：徽标+标题已先落保留，失败被记录不静默、不进 unhandled rejection", async () => {
    executeScript.mockRejectedValue(new Error("Cannot inject"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    onClickedListener({ id: 7, url: "https://www.bilibili.com/" });

    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalled());
    await flushMicrotasks();

    expect(setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "!" });
    expect(setTitle).toHaveBeenCalledWith({ tabId: 7, title: UNSUPPORTED_PAGE_ACTION_TITLE });
    const logged = warnSpy.mock.calls.some((call) =>
      String(call[0]).includes("unsupported-page toast injection failed")
    );
    expect(logged).toBe(true);
    warnSpy.mockRestore();
  });

  it("标签页开始导航（loading）：清徽标并恢复默认标题，不跨导航残留", async () => {
    for (const listener of updatedListeners) {
      listener(7, { status: "loading" }, {});
    }
    await flushMicrotasks();

    expect(setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "" });
    expect(setTitle).toHaveBeenCalledWith({ tabId: 7, title: "" });
  });

  it("YouTube 首页 SPA 切入 /watch（仅 changeInfo.url，无 loading）：同样清除旧的 ! 徽标与引导标题", async () => {
    updatedListeners.forEach((listener) =>
      listener(
        21,
        { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
        { id: 21, status: "complete", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }
      )
    );
    await flushMicrotasks();

    expect(setBadgeText).toHaveBeenCalledWith({ tabId: 21, text: "" });
    expect(setTitle).toHaveBeenCalledWith({ tabId: 21, title: "" });
  });
});

describe("页内提示渲染（renderUnsupportedPageToast）", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    delete (globalThis as unknown as Record<string, unknown>).__BILISCRIPT_UNSUPPORTED_PAGE_TOAST__;
  });

  it("顶部居中渲染，约 6 秒后自动移除", () => {
    vi.useFakeTimers();
    try {
      renderUnsupportedPageToast(UNSUPPORTED_PAGE_TOAST_MESSAGE, UNSUPPORTED_PAGE_TOAST_DURATION_MS);

      const toast = document.getElementById("biliscript-unsupported-toast");
      expect(toast).not.toBeNull();
      expect(toast!.textContent).toBe(UNSUPPORTED_PAGE_TOAST_MESSAGE);
      expect(toast!.getAttribute("role")).toBe("status");
      const style = toast!.style;
      expect(style.position).toBe("fixed");
      expect(style.top).toBe("16px");
      expect(style.left).toBe("50%");
      expect(style.transform).toContain("translateX(-50%)");
      expect(document.querySelectorAll("#biliscript-unsupported-toast")).toHaveLength(1);

      vi.advanceTimersByTime(UNSUPPORTED_PAGE_TOAST_DURATION_MS);
      expect(document.getElementById("biliscript-unsupported-toast")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("重复点击复用同一节点并重置计时器（重新计满时长，不叠节点）", () => {
    vi.useFakeTimers();
    try {
      renderUnsupportedPageToast(UNSUPPORTED_PAGE_TOAST_MESSAGE, UNSUPPORTED_PAGE_TOAST_DURATION_MS);
      vi.advanceTimersByTime(3000);

      renderUnsupportedPageToast(UNSUPPORTED_PAGE_TOAST_MESSAGE, UNSUPPORTED_PAGE_TOAST_DURATION_MS);
      expect(document.querySelectorAll("#biliscript-unsupported-toast")).toHaveLength(1);

      vi.advanceTimersByTime(UNSUPPORTED_PAGE_TOAST_DURATION_MS - 1);
      expect(document.getElementById("biliscript-unsupported-toast")).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(document.getElementById("biliscript-unsupported-toast")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
