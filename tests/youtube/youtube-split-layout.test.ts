// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SPLIT_ROOT_ATTR,
  SPLIT_SCROLLBAR_WIDTH_VAR,
  SPLIT_SITE_ATTR,
  SPLIT_VIEW_ATTR,
  SPLIT_WIDTH_VAR,
  resolveSplitLayoutSite
} from "../../extension/reader/split-layout.js";
import {
  isYoutubeSplitFullscreen,
  isYoutubeSplitLayoutEligible
} from "../../extension/youtube/split-layout.js";
import { NORMAL_PAGE_URL, resetModuleState } from "../setup.js";

function setTestUrl(url: string): void {
  const jsdom = Reflect.get(globalThis, "jsdom");
  if (jsdom && typeof jsdom === "object" && "reconfigure" in jsdom) {
    const reconfigure = Reflect.get(jsdom, "reconfigure");
    if (typeof reconfigure === "function") {
      reconfigure.call(jsdom, { url });
    }
  }
}

const exitReaderShellMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../../extension/reader/lazy-shell.js", () => ({
  ensureReaderShell: vi.fn(async () => ({
    exitReaderShell: exitReaderShellMock
  }))
}));

const YT_WATCH_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const YT_LIVE_URL = "https://www.youtube.com/live/dQw4w9WgXcQ";
const YT_SHORTS_URL = "https://www.youtube.com/shorts/dQw4w9WgXcQ";

type ScriptHost = typeof import("../../extension/reader/script-host.js");
type CoreState = typeof import("../../extension/core/state.js");
type ActiveHost = typeof import("../../extension/shared/active-host.js");

let scriptHost: ScriptHost;
let coreState: CoreState;
let activeHost: ActiveHost;

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({})
  };
}

function mockElementRect(el: Element, rect: DOMRect): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => rect
  });
}

function setViewport(width: number, height = 1080): void {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
  Object.defineProperty(document.documentElement, "clientWidth", {
    value: width,
    configurable: true
  });
}

function runRafSynchronously(): void {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
}

function readingView(): HTMLElement {
  const node = document.getElementById("biliscript-reading-view");
  if (!node) {
    throw new Error("missing #biliscript-reading-view");
  }
  return node;
}

function vars(el: HTMLElement): Record<string, string> {
  return {
    left: el.style.getPropertyValue("--biliscript-script-left"),
    top: el.style.getPropertyValue("--biliscript-script-top"),
    width: el.style.getPropertyValue("--biliscript-script-width"),
    height: el.style.getPropertyValue("--biliscript-script-height")
  };
}

function mountYoutubeWatchDom(options: { theater?: boolean } = {}): {
  flexy: HTMLElement;
  player: HTMLElement;
  secondary: HTMLElement;
} {
  const theaterAttrs = options.theater ? ' theater="" full-bleed-player=""' : "";
  document.body.innerHTML = `
    <ytd-app>
      <div id="masthead-container"><ytd-masthead id="masthead"></ytd-masthead></div>
      <ytd-page-manager id="page-manager">
        <ytd-watch-flexy${theaterAttrs}>
          <div id="full-bleed-container">
            <div id="player-full-bleed-container"></div>
          </div>
          <div id="columns">
            <div id="primary">
              <div id="movie_player" class="html5-video-player">
                <video class="html5-main-video"></video>
              </div>
            </div>
            <div id="secondary"></div>
          </div>
        </ytd-watch-flexy>
      </ytd-page-manager>
    </ytd-app>
    <div id="biliscript-reading-view" class="open"></div>
  `;
  const flexy = document.querySelector<HTMLElement>("ytd-watch-flexy")!;
  const player = document.querySelector<HTMLElement>("#movie_player")!;
  const secondary = document.querySelector<HTMLElement>("#secondary")!;
  mockElementRect(player, makeRect(24, 56, 1280, 720));
  mockElementRect(secondary, makeRect(1328, 56, 402, 900));
  return { flexy, player, secondary };
}

function mountYoutubeShortsDom(): {
  activeReel: HTMLElement;
  activePlayer: HTMLElement;
  activeActions: HTMLElement;
} {
  document.body.innerHTML = `
    <ytd-app>
      <div id="masthead-container"><ytd-masthead id="masthead"></ytd-masthead></div>
      <ytd-shorts>
        <div id="shorts-container">
          <ytd-reel-video-renderer id="reel-active" is-active>
            <div id="shorts-player" class="html5-video-player">
              <video class="html5-main-video"></video>
            </div>
            <div id="actions"></div>
          </ytd-reel-video-renderer>
        </div>
      </ytd-shorts>
    </ytd-app>
    <div id="biliscript-reading-view" class="open"></div>
  `;
  const activeReel = document.querySelector<HTMLElement>("#reel-active")!;
  const activePlayer = activeReel.querySelector<HTMLElement>("#shorts-player")!;
  const activeActions = activeReel.querySelector<HTMLElement>("#actions")!;
  mockElementRect(activePlayer, makeRect(540, 64, 420, 748));
  mockElementRect(activeActions, makeRect(972, 340, 56, 360));
  return { activeReel, activePlayer, activeActions };
}

async function loadModules(url: string): Promise<void> {
  setTestUrl(url);
  coreState = await import("../../extension/core/state.js");
  activeHost = await import("../../extension/shared/active-host.js");
  scriptHost = await import("../../extension/reader/script-host.js");
  coreState.state.clip.setSite("youtube");
}

function resetRootSplitState(): void {
  document.documentElement.removeAttribute(SPLIT_ROOT_ATTR);
  document.documentElement.removeAttribute(SPLIT_SITE_ATTR);
  document.documentElement.style.removeProperty(SPLIT_WIDTH_VAR);
  document.documentElement.style.removeProperty(SPLIT_SCROLLBAR_WIDTH_VAR);
  Object.defineProperty(document, "fullscreenElement", {
    value: null,
    configurable: true
  });
  Object.defineProperty(document, "webkitFullscreenElement", {
    value: null,
    configurable: true
  });
}

beforeEach(() => {
  setTestUrl(NORMAL_PAGE_URL);
  resetModuleState();
  resetRootSplitState();
  setViewport(1920, 1080);
});

afterEach(() => {
  scriptHost?.closeScriptHost();
  document.body.innerHTML = "";
  resetRootSplitState();
  setTestUrl(NORMAL_PAGE_URL);
  vi.restoreAllMocks();
});

describe("YouTube 分栏站点与全屏判定纯逻辑", () => {
  it.each([
    [YT_WATCH_URL, true, "youtube"],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=42s", true, "youtube"],
    [YT_LIVE_URL, true, "youtube"],
    ["https://www.youtube.com/live/dQw4w9WgXcQ?si=abc123", true, "youtube"],
    [YT_SHORTS_URL, false, null],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share", false, null],
    ["https://www.youtube.com/", false, null],
    ["https://www.youtube.com/results?search_query=test", false, null],
    ["https://www.youtube.com/watch", false, null],
    ["https://www.youtube.com/embed/dQw4w9WgXcQ", false, null]
  ])("URL 适用性：%s -> eligible=%s, site=%s", (url, eligible, site) => {
    expect(isYoutubeSplitLayoutEligible(url)).toBe(eligible);
    expect(resolveSplitLayoutSite(url)).toBe(site);
  });

  it("准确识别全屏态且不将剧场模式误判为全屏", () => {
    const { flexy, player } = mountYoutubeWatchDom();
    expect(isYoutubeSplitFullscreen(document)).toBe(false);

    flexy.setAttribute("theater", "");
    flexy.setAttribute("full-bleed-player", "");
    expect(isYoutubeSplitFullscreen(document)).toBe(false);

    flexy.setAttribute("fullscreen", "false");
    expect(isYoutubeSplitFullscreen(document)).toBe(false);
    flexy.setAttribute("fullscreen", "0");
    expect(isYoutubeSplitFullscreen(document)).toBe(false);
    flexy.removeAttribute("fullscreen");

    flexy.setAttribute("fullscreen", "");
    expect(isYoutubeSplitFullscreen(document)).toBe(true);
    flexy.removeAttribute("fullscreen");

    player.classList.add("ytp-fullscreen");
    expect(isYoutubeSplitFullscreen(document)).toBe(true);
    player.classList.remove("ytp-fullscreen");

    Object.defineProperty(document, "fullscreenElement", { value: player, configurable: true });
    expect(isYoutubeSplitFullscreen(document)).toBe(true);
    Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });

    Object.defineProperty(document, "webkitFullscreenElement", { value: flexy, configurable: true });
    expect(isYoutubeSplitFullscreen(document)).toBe(true);
    Object.defineProperty(document, "webkitFullscreenElement", { value: null, configurable: true });

    const mini = document.createElement("ytd-miniplayer");
    mini.innerHTML = '<div class="html5-video-player ytp-fullscreen"></div>';
    document.body.appendChild(mini);
    expect(isYoutubeSplitFullscreen(document)).toBe(false);
  });
});

describe("YouTube 播放页、直播页、剧场模式与 Shorts 侧边分栏闭环", () => {
  it("watch 与 live 页面启用侧边分栏、写入 youtube 站点挤压属性并单次派发 resize", async () => {
    await loadModules(YT_WATCH_URL);
    runRafSynchronously();
    mountYoutubeWatchDom();
    coreState.state.patchSettings({ readerSplitLayout: true });

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();

    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("youtube");
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("420px");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
    expect(document.documentElement.style.getPropertyValue("--biliscript-split-page-width")).toBe("");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);
    expect(readingView().getAttribute("data-biliscript-youtube-surface")).toBe("watch");
    expect(vars(readingView())).toEqual({
      left: "1500px",
      top: "0px",
      width: "420px",
      height: "100vh"
    });
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    setTestUrl(YT_LIVE_URL);
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("youtube");
    expect(readingView().getAttribute("data-biliscript-youtube-surface")).toBe("live");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    coreState.state.patchSettings({ readerSplitLayout: false });
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe(null);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(2);
    window.removeEventListener("resize", resizeSpy);
  });

  it("剧场模式切换或初始进入时保持侧边分栏，不降级为居中浮层", async () => {
    await loadModules(YT_WATCH_URL);
    runRafSynchronously();
    const { flexy } = mountYoutubeWatchDom({ theater: true });
    coreState.state.patchSettings({ readerSplitLayout: true });

    expect(await scriptHost.waitForScriptAnchor(200)).toBe(true);
    scriptHost.openScriptHost();

    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("youtube");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);
    expect(vars(readingView())).toEqual({
      left: "1500px",
      top: "0px",
      width: "420px",
      height: "100vh"
    });

    flexy.removeAttribute("theater");
    flexy.removeAttribute("full-bleed-player");
    await Promise.resolve();
    flexy.setAttribute("theater", "");
    flexy.setAttribute("full-bleed-player", "");
    await Promise.resolve();

    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);
  });

  it("系统全屏与 ytd-watch-flexy[fullscreen] 立即释放 100% 宽度，退出全屏后恢复分栏（含剧场模式）", async () => {
    await loadModules(YT_WATCH_URL);
    runRafSynchronously();
    const { flexy, player } = mountYoutubeWatchDom({ theater: true });
    coreState.state.patchSettings({ readerSplitLayout: true });

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "fullscreenElement", { value: player, configurable: true });
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe(null);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("youtube");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(3);

    flexy.setAttribute("fullscreen", "");
    await vi.waitFor(() => {
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    });
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(4);

    flexy.removeAttribute("fullscreen");
    await vi.waitFor(() => {
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    });
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("youtube");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(5);
    window.removeEventListener("resize", resizeSpy);
  });

  it("YouTube Shorts 明确豁免侧边分栏并保持原有悬浮/侧停靠布局；从 watch 切至 Shorts 时立即释放挤压", async () => {
    await loadModules(YT_SHORTS_URL);
    runRafSynchronously();
    mountYoutubeShortsDom();
    coreState.state.patchSettings({ readerSplitLayout: true });

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();

    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe(null);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(readingView().getAttribute("data-biliscript-youtube-surface")).toBe("shorts");
    expect(resizeSpy).toHaveBeenCalledTimes(0);

    scriptHost.closeScriptHost();
    setTestUrl(YT_WATCH_URL);
    mountYoutubeWatchDom();
    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    setTestUrl(YT_SHORTS_URL);
    mountYoutubeShortsDom();
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe(null);
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(2);
    window.removeEventListener("resize", resizeSpy);
  });

  it("窄屏 <1160px 回退覆盖/浮层并释放挤压，拉宽 >=1160px 后恢复分栏", async () => {
    await loadModules(YT_WATCH_URL);
    runRafSynchronously();
    mountYoutubeWatchDom({ theater: true });
    coreState.state.patchSettings({ readerSplitLayout: true });

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    setViewport(1159, 900);
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(["below", "drawer"]).toContain(readingView().getAttribute("data-biliscript-script-dock"));
    expect(resizeSpy).toHaveBeenCalledTimes(2);

    setViewport(1160, 900);
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("youtube");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);
    expect(vars(readingView())).toEqual({
      left: "860px",
      top: "0px",
      width: "300px",
      height: "100vh"
    });
    expect(resizeSpy).toHaveBeenCalledTimes(3);
    window.removeEventListener("resize", resizeSpy);
  });

  it("关闭面板与弹出独立窗口立即释放 YouTube 100% 宽度，归位重新展开后恢复分栏", async () => {
    await loadModules(YT_LIVE_URL);
    runRafSynchronously();
    mountYoutubeWatchDom();
    coreState.state.patchSettings({ readerSplitLayout: true });
    const lifecycle = await import("../../extension/reader/lifecycle.js");

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("youtube");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    lifecycle.beginClosingReadingView();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(2);

    scriptHost.closeScriptHost();
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    readingView().classList.remove("closing");
    readingView().classList.add("open");

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(3);

    const childDoc = document.implementation.createHTMLDocument("detached");
    const childWin: Window = Object.create(window, {
      closed: { value: false, configurable: true }
    });
    const viewNode = readingView();
    childDoc.body.appendChild(viewNode);
    activeHost.setActiveReaderHost(childDoc, childWin);
    scriptHost.closeScriptHost();

    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe(null);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("");
    expect(viewNode.getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(4);

    document.body.appendChild(viewNode);
    activeHost.resetActiveReaderHost();
    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("youtube");
    expect(resizeSpy).toHaveBeenCalledTimes(5);
    window.removeEventListener("resize", resizeSpy);
  });

  it("reader-gate.css 包含 YouTube 挤压、固定顶栏收窄、剧场容器限宽与全屏兜底撤除规则", () => {
    const css = readFileSync(
      resolve(process.cwd(), "extension/entry/styles/reader-gate.css"),
      "utf8"
    );
    const ytStart = css.indexOf(
      'html[data-biliscript-split-layout="1"][data-biliscript-split-site="youtube"]'
    );
    expect(ytStart).toBeGreaterThan(0);
    const ytSection = css.slice(ytStart);

    expect(css).toContain(
      'body:has(ytd-watch-flexy:not([hidden])[fullscreen]:not([fullscreen="false"]):not([fullscreen="0"])) #biliscript-reading-view:not([data-biliscript-detached="1"])'
    );
    expect(ytSection).toContain(":fullscreen");
    expect(ytSection).toContain(":has(:fullscreen)");
    expect(ytSection).toContain('ytd-watch-flexy:not([hidden])[fullscreen]:not([fullscreen="false"]):not([fullscreen="0"])');
    expect(ytSection).toContain(":has(#movie_player.ytp-fullscreen)");
    expect(ytSection).toContain(":has(.html5-video-player.ytp-fullscreen)");
    expect(ytSection).not.toContain("ytd-watch-flexy[theater]");
    expect(ytSection).not.toContain("ytd-watch-flexy[full-bleed-player]");
    expect(ytSection).toContain("ytd-app");
    expect(ytSection).toContain("#page-manager");
    expect(ytSection).toContain("ytd-watch-flexy #full-bleed-container");
    expect(ytSection).toContain("ytd-watch-flexy #player-full-bleed-container");
    expect(ytSection).toContain("#masthead-container");
    expect(ytSection).toContain("ytd-masthead");
    expect(ytSection).toContain("--biliscript-split-page-width");
    expect(ytSection).toContain("--biliscript-split-width");
  });
});
