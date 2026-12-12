import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";
import {
  buildDefaultPreferencePatch,
  normalizeSettings,
  normalizeSettingsPatch
} from "../../apps/extension/src/core/settings-store.js";
import {
  SPLIT_PAGE_TIER_ATTR,
  SPLIT_PANEL_DEFAULT_WIDTH,
  SPLIT_ROOT_ATTR,
  SPLIT_SCROLLBAR_WIDTH_VAR,
  SPLIT_SITE_ATTR,
  SPLIT_VIEW_ATTR,
  SPLIT_WIDTH_VAR,
  createSplitLayoutController,
  isSyntheticSplitResize,
  type SplitLayoutEvaluationContext
} from "../../apps/extension/src/reader/split-layout.js";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";

const exitReaderShellMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../../apps/extension/src/reader/lazy-shell.js", () => ({
  ensureReaderShell: vi.fn(async () => ({
    exitReaderShell: exitReaderShellMock
  }))
}));

type ScriptHost = typeof import("../../apps/extension/src/reader/script-host.js");
type CoreState = typeof import("../../apps/extension/src/core/state.js");
type ActiveHost = typeof import("../../apps/extension/src/shared/active-host.js");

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

function mountAnchor(selector: string, rect: DOMRect): HTMLElement {
  const node = document.createElement("div");
  if (selector.startsWith("#")) {
    node.id = selector.slice(1);
  } else {
    node.className = selector.slice(1);
  }
  node.getBoundingClientRect = () => rect;
  document.body.appendChild(node);
  return node;
}

function mountBiliPlayer(screen: string = "normal"): HTMLElement {
  const player = document.createElement("div");
  player.className = "bpx-player-container";
  player.setAttribute("data-screen", screen);
  player.getBoundingClientRect = () => makeRect(0, 64, 960, 540);
  const video = document.createElement("video");
  player.appendChild(video);
  document.body.appendChild(player);
  return player;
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

async function loadModules(url = READER_MODE_URL): Promise<void> {
  setLocationUrl(url);
  coreState = await import("../../apps/extension/src/core/state.js");
  activeHost = await import("../../apps/extension/src/shared/active-host.js");
  scriptHost = await import("../../apps/extension/src/reader/script-host.js");
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = '<div id="biliscript-reading-view" class="open"></div>';
  document.documentElement.removeAttribute(SPLIT_ROOT_ATTR);
  document.documentElement.removeAttribute(SPLIT_SITE_ATTR);
  document.documentElement.removeAttribute(SPLIT_PAGE_TIER_ATTR);
  document.documentElement.style.removeProperty(SPLIT_WIDTH_VAR);
  document.documentElement.style.removeProperty(SPLIT_SCROLLBAR_WIDTH_VAR);
  document.documentElement.style.removeProperty("--biliscript-split-page-width");
  document.body.className = "";
  Object.defineProperty(document, "fullscreenElement", {
    value: null,
    configurable: true
  });
  setViewport(1920, 1080);
});

afterEach(() => {
  scriptHost?.closeScriptHost();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute(SPLIT_ROOT_ATTR);
  document.documentElement.removeAttribute(SPLIT_SITE_ATTR);
  document.documentElement.removeAttribute(SPLIT_PAGE_TIER_ATTR);
  document.documentElement.style.removeProperty(SPLIT_WIDTH_VAR);
  document.documentElement.style.removeProperty(SPLIT_SCROLLBAR_WIDTH_VAR);
  document.documentElement.style.removeProperty("--biliscript-split-page-width");
  document.body.className = "";
  Object.defineProperty(document, "fullscreenElement", {
    value: null,
    configurable: true
  });
  vi.restoreAllMocks();
});

function makeSplitContext(
  overrides: Partial<SplitLayoutEvaluationContext> = {}
): SplitLayoutEvaluationContext {
  return {
    enabled: true,
    viewportWidth: 1920,
    url: "https://www.bilibili.com/video/BV1xx411c7mD/",
    detached: false,
    open: true,
    doc: document,
    ...overrides
  };
}

describe("侧边分栏设置与 SplitLayoutController 接口行为", () => {
  it("readerSplitLayout 默认关闭、支持规范化且包含在偏好重置补丁中", () => {
    expect(DEFAULT_SETTINGS.readerSplitLayout).toBe(false);
    expect(normalizeSettings({ readerSplitLayout: true }).readerSplitLayout).toBe(true);
    expect(normalizeSettings({ readerSplitLayout: "yes" }).readerSplitLayout).toBe(false);
    expect(normalizeSettingsPatch({ readerSplitLayout: true })).toEqual({ readerSplitLayout: true });
    expect(buildDefaultPreferencePatch().readerSplitLayout).toBe(false);
  });

  it("sync 与 getResizeConstraints 保障网页 >= 860px、面板落在 [300, min(900, vw - 860)] 且不改写用户偏好", () => {
    const controller = createSplitLayoutController();
    const view = readingView();

    expect(SPLIT_PANEL_DEFAULT_WIDTH).toBe(420);
    expect(controller.getResizeConstraints(makeSplitContext({ viewportWidth: 1159 }))).toBeNull();
    expect(controller.sync(makeSplitContext({ viewportWidth: 1159 }), null, view)).toEqual({
      active: false,
      site: null,
      width: 0,
      maxWidth: 300
    });

    expect(controller.getResizeConstraints(makeSplitContext({ viewportWidth: 1160 }))).toEqual({
      minWidth: 300,
      maxWidth: 300,
      snapWidth: null
    });
    expect(
      controller.sync(
        makeSplitContext({ viewportWidth: 1160 }),
        { customPanelWidthEnabled: false, customPanelWidth: 540 },
        view
      )
    ).toEqual({ active: true, site: "bilibili", width: 300, maxWidth: 300 });

    expect(controller.getResizeConstraints(makeSplitContext({ viewportWidth: 1200 }))).toEqual({
      minWidth: 300,
      maxWidth: 340,
      snapWidth: null
    });
    expect(
      controller.sync(
        makeSplitContext({ viewportWidth: 1200 }),
        { customPanelWidthEnabled: false, customPanelWidth: 540 },
        view
      )
    ).toEqual({ active: true, site: "bilibili", width: 340, maxWidth: 340 });

    const saved = { customPanelWidthEnabled: true, customPanelWidth: 820 };
    expect(controller.getResizeConstraints(makeSplitContext({ viewportWidth: 1440 }))).toEqual({
      minWidth: 300,
      maxWidth: 580,
      snapWidth: 420
    });
    expect(controller.sync(makeSplitContext({ viewportWidth: 1440 }), saved, view)).toEqual({
      active: true,
      site: "bilibili",
      width: 580,
      maxWidth: 580
    });
    expect(saved.customPanelWidth).toBe(820);

    const wideSaved = { customPanelWidthEnabled: true, customPanelWidth: 960 };
    expect(controller.getResizeConstraints(makeSplitContext({ viewportWidth: 1920 }))).toEqual({
      minWidth: 300,
      maxWidth: 900,
      snapWidth: 420
    });
    expect(
      controller.sync(
        makeSplitContext({ viewportWidth: 1920 }),
        { customPanelWidthEnabled: false, customPanelWidth: 760 },
        view
      )
    ).toEqual({ active: true, site: "bilibili", width: 420, maxWidth: 900 });
    expect(controller.sync(makeSplitContext({ viewportWidth: 1920 }), wideSaved, view)).toEqual({
      active: true,
      site: "bilibili",
      width: 900,
      maxWidth: 900
    });
    expect(wideSaved.customPanelWidth).toBe(960);
    expect(
      controller.sync(
        makeSplitContext({ viewportWidth: 1920 }),
        { customPanelWidthEnabled: true, customPanelWidth: 200 },
        view
      )
    ).toEqual({ active: true, site: "bilibili", width: 300, maxWidth: 900 });
  });

  it.each([
    [1787, 420, null],
    [1786, 420, "compact"],
    [1700, 420, "compact"],
    [1699, 420, "tight"],
    [1480, 420, "tight"],
    [1479, 420, "narrow"],
    [1280, 420, "narrow"]
  ])("sync 按剩余页宽写入页面分档属性：vw=%i panel=%i -> tier=%s", (viewportWidth, panelWidth, expectedTier) => {
    setViewport(viewportWidth, 1080);
    const controller = createSplitLayoutController();
    controller.sync(
      makeSplitContext({ viewportWidth }),
      { customPanelWidthEnabled: true, customPanelWidth: panelWidth },
      readingView()
    );
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBe(expectedTier);
  });

  it.each([
    ["https://www.bilibili.com/video/BV1xx411c7mD/", "bilibili"],
    ["https://www.bilibili.com/list/watchlater?bvid=BV1xx411c7mD", "bilibili"],
    ["https://www.bilibili.com/medialist/play/ml123456/BV1xx411c7mD", "bilibili"],
    ["https://www.bilibili.com/festival/2025spring?bvid=BV1xx411c7mD", "bilibili"],
    ["https://www.bilibili.com/bangumi/play/ep123456", "bilibili"],
    ["https://www.bilibili.com/cheese/play/ep654321", "bilibili"],
    ["https://live.bilibili.com/12345", null],
    ["https://www.bilibili.com/", null],
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube"],
    ["https://www.youtube.com/live/dQw4w9WgXcQ", "youtube"],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", null]
  ])("站点分栏范围判定：%s -> %s", (url, expected) => {
    const controller = createSplitLayoutController();
    const res = controller.sync(makeSplitContext({ url }), null, readingView(), { notifyResize: false });
    expect(res.site).toBe(expected);
    expect(res.active).toBe(expected !== null);
  });

  it("控制器生命周期：激活/撤除单次派发合成 resize、previewDrag 实时阻尼与收起态隔离、endDrag 与 clear 闭环", () => {
    const controller = createSplitLayoutController();
    const view = readingView();
    const ctx = makeSplitContext({ viewportWidth: 1920 });
    const settings = { customPanelWidthEnabled: true, customPanelWidth: 500 };

    const syntheticStates: boolean[] = [];
    const onResize = () => {
      syntheticStates.push(isSyntheticSplitResize());
    };
    window.addEventListener("resize", onResize);

    controller.sync(ctx, settings, view);
    expect(syntheticStates).toEqual([true]);
    expect(isSyntheticSplitResize()).toBe(false);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("500px");
    expect(view.getAttribute(SPLIT_VIEW_ATTR)).toBe("1");

    expect(controller.previewDrag(ctx, settings, view, { width: 300, shiftPx: 28, collapsed: false })).toBe(true);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("272px");
    expect(syntheticStates).toHaveLength(1);

    expect(controller.previewDrag(ctx, settings, view, { width: 300, shiftPx: 0, collapsed: true })).toBe(true);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBeNull();
    expect(view.getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(syntheticStates).toHaveLength(1);

    controller.sync(ctx, settings, view);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBeNull();
    expect(syntheticStates).toHaveLength(1);

    expect(controller.endDrag(ctx, settings, view, "close", true)).toBe(true);
    expect(syntheticStates).toEqual([true, true]);

    controller.sync(ctx, settings, view);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBeNull();
    expect(view.getAttribute(SPLIT_VIEW_ATTR)).toBe("1");

    expect(controller.clear(view, { doc: document })).toBe(false);
    expect(view.getAttribute(SPLIT_VIEW_ATTR)).toBeNull();
    expect(syntheticStates).toHaveLength(2);

    controller.sync(ctx, settings, view);
    expect(syntheticStates).toHaveLength(3);
    expect(controller.clear(null, { doc: document })).toBe(true);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBeNull();
    expect(view.getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(syntheticStates).toHaveLength(4);

    expect(controller.endDrag(ctx, settings, view, "commit", true)).toBe(false);
    expect(controller.previewDrag(makeSplitContext({ enabled: false }), settings, view, { width: 420, shiftPx: 0, collapsed: false })).toBe(false);

    window.removeEventListener("resize", onResize);
  });

  it("控制器拖拽提交、取消恢复与拖拽中分栏失活清理均保持单次 resize 节律", () => {
    const controller = createSplitLayoutController();
    const view = readingView();
    const ctx = makeSplitContext({ viewportWidth: 1920 });
    const settings = { customPanelWidthEnabled: true, customPanelWidth: 520 };

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    controller.sync(ctx, settings, view);
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    expect(controller.previewDrag(ctx, settings, view, { width: 300, shiftPx: 20, collapsed: false })).toBe(true);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("280px");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    expect(controller.endDrag(ctx, { customPanelWidthEnabled: true, customPanelWidth: 300 }, view, "commit", true)).toBe(true);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("300px");
    expect(resizeSpy).toHaveBeenCalledTimes(2);

    expect(controller.previewDrag(ctx, settings, view, { width: 300, shiftPx: 0, collapsed: true })).toBe(true);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBeNull();
    expect(controller.endDrag(ctx, settings, view, "cancel", true)).toBe(true);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("520px");
    expect(resizeSpy).toHaveBeenCalledTimes(3);

    expect(controller.previewDrag(ctx, settings, view, { width: 600, shiftPx: 0, collapsed: false })).toBe(true);
    expect(controller.previewDrag(makeSplitContext({ viewportWidth: 1100 }), settings, view, { width: 600, shiftPx: 0, collapsed: false })).toBe(false);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBeNull();
    expect(view.getAttribute(SPLIT_VIEW_ATTR)).toBeNull();
    expect(resizeSpy).toHaveBeenCalledTimes(4);
    expect(controller.endDrag(ctx, settings, view, "commit", true)).toBe(false);

    window.removeEventListener("resize", resizeSpy);
  });
});

describe("script-host 侧边分栏几何与生命周期", () => {
  it("开启分栏后贴右通顶、不设置 FLOAT_ATTR、写入根挤压变量并单次派发 window resize", async () => {
    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    runRafSynchronously();
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    coreState.state.patchSettings({ readerSplitLayout: true });

    const rectAtResize: Array<Record<string, string>> = [];
    const resizeSpy = vi.fn(() => {
      rectAtResize.push(vars(readingView()));
    });
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();

    expect(rectAtResize).toEqual([
      {
        left: "1500px",
        top: "0px",
        width: "420px",
        height: "100vh"
      }
    ]);
    expect(vars(readingView())).toEqual({
      left: "1500px",
      top: "0px",
      width: "420px",
      height: "100vh"
    });
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe("bilibili");
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("420px");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
    expect(document.documentElement.style.getPropertyValue("--biliscript-split-page-width")).toBe("");
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBeNull();
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    coreState.state.patchSettings({ customPanelWidthEnabled: true, customPanelWidth: 500 });
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("500px");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
    expect(document.documentElement.style.getPropertyValue("--biliscript-split-page-width")).toBe("");
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBeNull();
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    coreState.state.patchSettings({ customPanelWidth: 600 });
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBe("compact");

    coreState.state.patchSettings({ customPanelWidth: 700 });
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBe("tight");

    coreState.state.patchSettings({ customPanelWidth: 900 });
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBe("narrow");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    coreState.state.patchSettings({ customPanelWidthEnabled: false, readerSplitLayout: false });
    scriptHost.relayoutScriptHost();

    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_SITE_ATTR)).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBe(null);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("");
    expect(vars(readingView()).left).toBe("1520px");
    expect(resizeSpy).toHaveBeenCalledTimes(2);
    window.removeEventListener("resize", resizeSpy);
  });

  it("大自定义宽度在较窄分栏视口动态夹紧且不改写 state.settings.customPanelWidth", async () => {
    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    runRafSynchronously();
    setViewport(1440, 900);
    coreState.state.patchSettings({
      readerSplitLayout: true,
      customPanelWidthEnabled: true,
      customPanelWidth: 820
    });

    scriptHost.openScriptHost();

    expect(vars(readingView())).toEqual({
      left: "860px",
      top: "0px",
      width: "580px",
      height: "100vh"
    });
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("580px");
    expect(coreState.state.settings.customPanelWidth).toBe(820);
  });

  it("B 站宽屏模式下无右栏锚点仍保持侧边分栏而不降级为居中浮层", async () => {
    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    runRafSynchronously();
    mountBiliPlayer("wide");
    coreState.state.patchSettings({ readerSplitLayout: true });

    scriptHost.openScriptHost();

    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(vars(readingView())).toEqual({
      left: "1500px",
      top: "0px",
      width: "420px",
      height: "100vh"
    });
  });

  it("系统全屏与 B 站网页全屏立即撤除挤压并派发 resize，退出后恢复分栏", async () => {
    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    runRafSynchronously();
    const player = mountBiliPlayer("normal");
    coreState.state.patchSettings({ readerSplitLayout: true });

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "fullscreenElement", { value: player, configurable: true });
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(3);

    player.setAttribute("data-screen", "web");
    await vi.waitFor(() => {
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    });
    expect(resizeSpy).toHaveBeenCalledTimes(4);

    player.setAttribute("data-screen", "normal");
    await vi.waitFor(() => {
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    });
    expect(resizeSpy).toHaveBeenCalledTimes(5);
    window.removeEventListener("resize", resizeSpy);
  });

  it("窄屏 <1160px 自动回退覆盖/窄抽屉并释放挤压，拉宽 >=1160px 后自动恢复分栏", async () => {
    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    runRafSynchronously();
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
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe("drawer");
    expect(resizeSpy).toHaveBeenCalledTimes(2);

    setViewport(1160, 900);
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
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

  it("关闭面板与弹出独立窗口立即释放 100% 宽度，重新展开/归位恢复分栏", async () => {
    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    runRafSynchronously();
    coreState.state.patchSettings({ readerSplitLayout: true });

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    scriptHost.closeScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(2);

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
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("");
    expect(viewNode.getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(4);

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);

    document.body.appendChild(viewNode);
    activeHost.resetActiveReaderHost();
    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(5);
    window.removeEventListener("resize", resizeSpy);
  });

  it("beginClosingReadingView 在过渡开始时即刻释放页面挤压，过渡期间重排不破坏直角属性直至完全关闭", async () => {
    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    runRafSynchronously();
    coreState.state.patchSettings({ readerSplitLayout: true });
    const lifecycle = await import("../../apps/extension/src/reader/lifecycle.js");

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    lifecycle.beginClosingReadingView();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(resizeSpy).toHaveBeenCalledTimes(2);

    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);

    scriptHost.closeScriptHost();
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(2);
    window.removeEventListener("resize", resizeSpy);
  });

  it("reader-gate.css 包含通顶直角样式、内层面板直角覆盖、左侧 1px 分割线与 B 站全屏豁免挤压规则", () => {
    const css = readFileSync(
      resolve(process.cwd(), "apps/extension/src/entry/styles/reader-gate.css"),
      "utf8"
    );
    expect(css).toContain('#biliscript-reading-view[data-biliscript-script-split="1"]');
    expect(css).toContain(
      '#biliscript-reading-view[data-biliscript-script-split="1"] .biliscript-reading-script-panel'
    );
    expect(css).toContain("border-left: 1px solid var(--biliscript-reader-border");
    expect(css).toContain("box-shadow: none;");
    expect(css).toContain("left: auto;");
    expect(css).toContain("right: 0;");
    expect(css).toContain("--biliscript-split-scrollbar-width");
    expect(css).toContain("--biliscript-split-effective-width");
    expect(css).toContain("--biliscript-split-page-width");
    expect(css).toContain('html[data-biliscript-split-layout="1"][data-biliscript-split-site="bilibili"]');
    expect(css).toContain(".bili-header__bar");
    expect(css).toContain('data-biliscript-split-page-tier="compact"');
    expect(css).toContain('data-biliscript-split-page-tier="tight"');
    expect(css).toContain('data-biliscript-split-page-tier="narrow"');
    expect(css).toContain(".left-loc-entry");
    expect(css).toContain(".upload-entry__trigger");
    expect(css).toContain(".palette-button-wrap");
    expect(css).toContain(".fixed-sidenav-storage");
    expect(css).toContain("justify-content: safe center !important;");
    expect(css).toContain(".left-container, .playlist-container--left");
    expect(css).toContain(".right-container, .playlist-container--right");
    expect(css).toContain("aspect-ratio: 16 / 9 !important;");
    expect(css).toContain(':not([data-screen="mini"]):not([data-screen="wide"]):not(.bpx-state-wide)');
    expect(css).toContain("overflow-x: auto !important;");
    expect(css).toContain("justify-content: flex-start !important;");
    expect(css).toContain('html[data-biliscript-bili-wide-dock="1"]');
    expect(css).toContain("--biliscript-bili-wide-area-width");
    expect(css).toContain(".bpx-player-control-bottom-right:has(:focus-visible)");
    expect(css).not.toContain(".bpx-player-control-bottom-right:focus-within");
  });

  it("关闭 readerSplitLayout 开关后断开 B 站全屏观察器，后续播放器属性变化不再触发多余重排", async () => {
    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    runRafSynchronously();
    mountAnchor(".right-container-inner", makeRect(1520, 80, 360, 2000));
    const player = mountBiliPlayer("normal");
    coreState.state.patchSettings({ readerSplitLayout: true });

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");

    coreState.state.patchSettings({ readerSplitLayout: false });
    scriptHost.relayoutScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);

    const querySpy = vi.spyOn(document, "querySelector");
    player.setAttribute("data-screen", "web");
    await Promise.resolve();
    await Promise.resolve();
    expect(querySpy).not.toHaveBeenCalled();
  });

  it("documentElement 宽度变化通过 ResizeObserver 立即重算分栏与滚动条变量，纯高度变化不触发多余重排", async () => {
    const observers: Array<{ callback: ResizeObserverCallback; observed: Element[] }> = [];
    class FakeResizeObserver {
      readonly callback: ResizeObserverCallback;
      readonly observed: Element[] = [];
      constructor(cb: ResizeObserverCallback) {
        this.callback = cb;
        observers.push(this);
      }
      observe(el: Element): void {
        this.observed.push(el);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    Object.defineProperty(window, "innerWidth", { value: 1600, configurable: true, writable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1585, configurable: true });
    coreState.state.patchSettings({ readerSplitLayout: true });

    scriptHost.openScriptHost();
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("15px");
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBe("tight");

    const rootObserver = observers.find((item) => item.observed.includes(document.documentElement));
    expect(rootObserver).toBeTruthy();

    rafSpy.mockClear();
    rootObserver!.callback([], {} as ResizeObserver);
    expect(rafSpy).not.toHaveBeenCalled();

    Object.defineProperty(window, "innerWidth", { value: 1380, configurable: true, writable: true });
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1365, configurable: true });
    rootObserver!.callback([], {} as ResizeObserver);

    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(vars(readingView())).toEqual({
      left: "945px",
      top: "0px",
      width: "420px",
      height: "100vh"
    });
    expect(document.documentElement.getAttribute(SPLIT_PAGE_TIER_ATTR)).toBe("narrow");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("15px");

    Object.defineProperty(window, "innerWidth", { value: 1365, configurable: true, writable: true });
    rootObserver!.callback([], {} as ResizeObserver);
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");

    vi.unstubAllGlobals();
  });

  it("visualViewport resize 事件同样触发分栏重排", async () => {
    const vvTarget = new EventTarget();
    const origVisualViewport = window.visualViewport;
    Object.defineProperty(window, "visualViewport", {
      value: vvTarget,
      configurable: true
    });
    try {
      await loadModules("https://www.bilibili.com/video/BV1xx411c7mD/");
      runRafSynchronously();
      coreState.state.patchSettings({ readerSplitLayout: true });

      scriptHost.openScriptHost();
      expect(vars(readingView()).left).toBe("1500px");

      setViewport(1200, 900);
      vvTarget.dispatchEvent(new Event("resize"));
      expect(vars(readingView())).toEqual({
        left: "860px",
        top: "0px",
        width: "340px",
        height: "100vh"
      });
    } finally {
      Object.defineProperty(window, "visualViewport", {
        value: origVisualViewport,
        configurable: true
      });
    }
  });
});
