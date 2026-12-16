import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import type { TestState } from "./reader-test-env.js";

const shellMocks = vi.hoisted(() => ({
  enterReaderShell: vi.fn(async () => {}),
  enterReaderShellOnUrlNavigation: vi.fn(async () => {}),
  exitReaderShell: vi.fn(async () => {})
}));

vi.mock("../../apps/extension/src/reader/lazy-shell.js", () => ({
  ensureReaderShell: vi.fn(async () => shellMocks)
}));

vi.mock("../../apps/extension/src/reader/index.js", async (importActual) => {
  const actual = await importActual() as typeof import("../../apps/extension/src/reader/index.js");
  return { ...actual, enterReaderMode: vi.fn(async () => {}) };
});

const OTHER_VIDEO_URL = "https://www.bilibili.com/video/BV1test999999/";
const OTHER_VIDEO_READER_URL = "https://www.bilibili.com/video/BV1test999999/?biliscript_reader=1";

let state: TestState;
let clipState: typeof import("../../packages/reader/src/core/state.js").clipState;
let transitionReaderShell: typeof import("../../packages/reader/src/core/state.js").transitionReaderShell;
let readerUrl: typeof import("../../apps/extension/src/bilibili/reader-url.js");
let messageHandler: typeof import("../../apps/extension/src/entry/message-handler.js");
let videoIdShared: typeof import("../../apps/extension/src/bilibili/video-id-shared.js");
let readerState: typeof import("../../apps/extension/src/reader/page-state.js");
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");

async function loadModules() {
  setLocationUrl(NORMAL_PAGE_URL);
  const stateModule = await import("../../packages/reader/src/core/state.js") as typeof import("../../packages/reader/src/core/state.js");
  state = stateModule.state as TestState;
  clipState = stateModule.clipState;
  transitionReaderShell = stateModule.transitionReaderShell;
  readerUrl = await import("../../apps/extension/src/bilibili/reader-url.js");
  messageHandler = await import("../../apps/extension/src/entry/message-handler.js");
  videoIdShared = await import("../../apps/extension/src/bilibili/video-id-shared.js");
  readerState = await import("../../apps/extension/src/reader/page-state.js");
  uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
}

function seedFetchedClip() {
  state.clip.title = "测试视频";
  state.clip.chapters = [
    { title: "开场", from: 0 },
    { title: "正片", from: 30 }
  ];
  clipState.setCurrentClipSignature(videoIdShared.computeCurrentClipSignature());
}

beforeEach(async () => {
  vi.clearAllMocks();
  resetModuleState();
  document.body.innerHTML = "";
  await loadModules();
  uiRenderer.ensureUiReady({ forceRecreate: true });
});

afterEach(() => {
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("SPA URL 变化的阅读壳分支", () => {
  it("pushState 串联同 clip reader 入口与非支持页退出，且入口不重置内容", async () => {
    const pageUrl = "https://www.bilibili.com/video/BV1test000000/?p=2";
    setLocationUrl(pageUrl);
    seedFetchedClip();
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "保留字幕" }];
    clipState.setFetchRunId(7);
    messageHandler.bindUrlChangeHandler();

    history.pushState(history.state, "", `${pageUrl}&biliscript_reader=1`);
    messageHandler.dispatchContentScriptMessage({ type: "host-url-changed" }, vi.fn());

    await vi.waitFor(() => {
      expect(shellMocks.enterReaderShellOnUrlNavigation).toHaveBeenCalledTimes(1);
    });
    expect(state.clip.chapters).toHaveLength(2);
    expect(state.clip.subtitleBody).toHaveLength(1);
    expect(clipState.fetchRunId).toBe(7);
    expect(shellMocks.exitReaderShell).not.toHaveBeenCalled();

    transitionReaderShell("open");
    history.pushState(history.state, "", "https://www.bilibili.com/read/cv123/?biliscript_reader=1");
    messageHandler.dispatchContentScriptMessage({ type: "host-url-changed" }, vi.fn());

    await vi.waitFor(() => {
      expect(shellMocks.exitReaderShell).toHaveBeenCalledTimes(1);
    });
    expect(shellMocks.enterReaderShellOnUrlNavigation).toHaveBeenCalledTimes(1);
  });

  it("稍后再看页关闭面板后切下一个视频，即便 URL 残留 biliscript_reader=1 也不重新打开面板", async () => {
    setLocationUrl("https://www.bilibili.com/list/watchlater?bvid=BV1wl000001&oid=101");
    seedFetchedClip();
    messageHandler.bindUrlChangeHandler();

    history.pushState(
      history.state,
      "",
      "https://www.bilibili.com/list/watchlater?bvid=BV1wl000002&oid=102&biliscript_reader=1"
    );
    messageHandler.dispatchContentScriptMessage({ type: "host-url-changed" }, vi.fn());

    await vi.waitFor(() => {
      expect(clipState.currentClipSignature).toBe("BV1wl000002|1");
    });
    expect(shellMocks.enterReaderShellOnUrlNavigation).not.toHaveBeenCalled();
    expect(shellMocks.exitReaderShell).not.toHaveBeenCalled();
  });

  it("活动专题页关闭面板后切下一个视频，即便 URL 残留 biliscript_reader=1 也不重新打开面板", async () => {
    setLocationUrl("https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1fest00001");
    seedFetchedClip();
    messageHandler.bindUrlChangeHandler();

    history.pushState(
      history.state,
      "",
      "https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1fest00002&biliscript_reader=1"
    );
    messageHandler.dispatchContentScriptMessage({ type: "host-url-changed" }, vi.fn());

    await vi.waitFor(() => {
      expect(clipState.currentClipSignature).toBe("BV1fest00002|1");
    });
    expect(shellMocks.enterReaderShellOnUrlNavigation).not.toHaveBeenCalled();
    expect(shellMocks.exitReaderShell).not.toHaveBeenCalled();
  });
});

describe("replaceState 导航通知与章节清空", () => {
  it("replaceReaderModeUrl 同步视频签名后，收到通知仍保留已抓取章节", () => {
    seedFetchedClip();
    messageHandler.bindUrlChangeHandler();

    readerUrl.replaceReaderModeUrl(OTHER_VIDEO_READER_URL);
    messageHandler.dispatchContentScriptMessage({ type: "host-url-changed" }, vi.fn());

    expect(state.clip.chapters.length).toBe(2);
    expect(state.clip.title).toBe("测试视频");
  });

  it("宿主 replaceState 换片后，收到导航通知清空旧章节", async () => {
    seedFetchedClip();
    messageHandler.bindUrlChangeHandler();

    history.replaceState(history.state, "", OTHER_VIDEO_READER_URL);
    messageHandler.dispatchContentScriptMessage({ type: "host-url-changed" }, vi.fn());

    await vi.waitFor(() => {
      expect(state.clip.chapters.length).toBe(0);
    }, { timeout: 5000 });
  });
});

describe("非支持页的 reader 页面状态", () => {
  it("即使 URL 带 reader 参数且视图状态仍开着，也清除阅读模式页面属性", () => {
    transitionReaderShell("open");
    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reader-mode", "1");
    const unsupportedReaderUrl = "https://www.bilibili.com/read/cv123/?biliscript_reader=1";

    readerState.enforceNormalPageStateIfNeeded(unsupportedReaderUrl);

    expect(document.documentElement.hasAttribute("data-biliscript-reader-mode")).toBe(false);
    expect(document.body.hasAttribute("data-biliscript-reader-mode")).toBe(false);
  });
});
