import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CUSTOM_PANEL_WIDTH_MIN,
  CUSTOM_PANEL_WIDTH_STORAGE_MIN,
  normalizeCustomPanelWidth
} from "../../apps/extension/src/core/validators.js";
import {
  SPLIT_PAGE_TIER_ATTR,
  SPLIT_ROOT_ATTR,
  SPLIT_SCROLLBAR_WIDTH_VAR,
  SPLIT_SITE_ATTR,
  SPLIT_VIEW_ATTR,
  SPLIT_WIDTH_VAR,
  createSplitLayoutController
} from "../../apps/extension/src/reader/split-layout.js";
import { resetModuleState, setLocationUrl } from "../setup.js";

const exitReaderShellMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../../apps/extension/src/reader/lazy-shell.js", () => ({
  ensureReaderShell: vi.fn(async () => ({
    exitReaderShell: exitReaderShellMock
  }))
}));

type ScriptHost = typeof import("../../apps/extension/src/reader/script-host.js");
type CoreState = typeof import("../../apps/extension/src/core/state.js");

let scriptHost: ScriptHost;
let coreState: CoreState;

const BILI_VIDEO_URL = "https://www.bilibili.com/video/BV1xx411c7mD/";

function readingView(): HTMLElement {
  const node = document.getElementById("biliscript-reading-view");
  if (!node) {
    throw new Error("missing #biliscript-reading-view");
  }
  return node;
}

function mountResizeHandle(): HTMLElement {
  const handle = document.createElement("div");
  handle.id = "biliscript-reading-resize-handle";
  handle.className = "biliscript-reading-resize-handle";
  readingView().appendChild(handle);
  return handle;
}

function makePointerEvent(
  type: string,
  init: { clientX?: number; button?: number; pointerId?: number } = {}
): Event {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    button: init.button ?? 0
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  return event;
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

async function loadModules(): Promise<void> {
  setLocationUrl(BILI_VIDEO_URL);
  coreState = await import("../../apps/extension/src/core/state.js");
  scriptHost = await import("../../apps/extension/src/reader/script-host.js");
}

beforeEach(() => {
  resetModuleState();
  exitReaderShellMock.mockClear();
  document.body.innerHTML = '<div id="biliscript-reading-view" class="open"></div>';
  document.documentElement.removeAttribute(SPLIT_ROOT_ATTR);
  document.documentElement.removeAttribute(SPLIT_SITE_ATTR);
  document.documentElement.removeAttribute(SPLIT_PAGE_TIER_ATTR);
  document.documentElement.style.removeProperty(SPLIT_WIDTH_VAR);
  document.documentElement.style.removeProperty(SPLIT_SCROLLBAR_WIDTH_VAR);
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
  vi.restoreAllMocks();
});

describe("侧边分栏拖拽调宽、动态夹紧与 a59dca2c 手感同步 (#126)", () => {
  it("分栏最小宽度复用存储下限 300，previewDrag 允许 0..299 阻尼挤压宽度并下限钳至 0px", () => {
    expect(CUSTOM_PANEL_WIDTH_STORAGE_MIN).toBe(300);
    expect(CUSTOM_PANEL_WIDTH_MIN).toBe(400);
    expect(normalizeCustomPanelWidth(300)).toBe(300);
    expect(normalizeCustomPanelWidth(340)).toBe(340);

    const controller = createSplitLayoutController();
    const ctx = {
      enabled: true,
      viewportWidth: 1920,
      url: BILI_VIDEO_URL,
      detached: false,
      open: true,
      doc: document
    };
    expect(controller.getResizeConstraints(ctx)?.minWidth).toBe(CUSTOM_PANEL_WIDTH_STORAGE_MIN);

    const view = readingView();
    controller.sync(ctx, null, view, { notifyResize: false });
    expect(controller.previewDrag(ctx, null, view, { width: 300, shiftPx: 28, collapsed: false })).toBe(true);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("272px");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");

    expect(controller.previewDrag(ctx, null, view, { width: 10, shiftPx: 30, collapsed: false })).toBe(true);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("0px");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
  });

  it("正常拖拽通过 rAF 实时同步面板与网页挤压宽度，拖拽中不触发 resize，松手后仅派发一次 resize 并持久化", async () => {
    await loadModules();
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    coreState.state.patchSettings({ readerSplitLayout: true });
    const handle = mountResizeHandle();

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);

    scriptHost.openScriptHost();
    expect(vars(readingView())).toEqual({
      left: "1500px",
      top: "0px",
      width: "420px",
      height: "100vh"
    });
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("420px");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
    expect(resizeSpy).toHaveBeenCalledTimes(1);
    resizeSpy.mockClear();

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1500, pointerId: 1 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1360, pointerId: 1 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1300, pointerId: 1 }));
    expect(rafQueue).toHaveLength(1);
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("420px");

    rafQueue.shift()?.(16);
    expect(vars(readingView())).toMatchObject({ left: "1300px", width: "620px" });
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("620px");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
    expect(resizeSpy).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();

    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1580, pointerId: 1 }));
    rafQueue.shift()?.(32);
    expect(vars(readingView())).toMatchObject({ left: "1580px", width: "340px" });
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("340px");
    expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
    expect(resizeSpy).not.toHaveBeenCalled();

    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1580, pointerId: 1 }));
    expect(resizeSpy).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: "save-settings",
        settings: { customPanelWidth: 340, customPanelWidthEnabled: true }
      },
      expect.any(Function)
    );
    window.removeEventListener("resize", resizeSpy);
  });

  it("拖拽靠近 420px（±12px）磁吸恢复默认并持久化 customPanelWidthEnabled=false；默认态小幅抖动不持久化不发 resize", async () => {
    await loadModules();
    runRafSynchronously();
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    coreState.state.patchSettings({
      readerSplitLayout: true,
      customPanelWidthEnabled: true,
      customPanelWidth: 620
    });
    const handle = mountResizeHandle();

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);
    scriptHost.openScriptHost();
    resizeSpy.mockClear();

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1300, pointerId: 2 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1492, pointerId: 2 }));
    expect(vars(readingView())).toMatchObject({ left: "1500px", width: "420px" });
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("420px");
    expect(readingView().getAttribute("data-biliscript-script-snapped")).toBe("1");
    expect(coreState.state.settings.customPanelWidthEnabled).toBe(false);
    expect(resizeSpy).not.toHaveBeenCalled();

    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1492, pointerId: 2 }));
    expect(readingView().getAttribute("data-biliscript-script-snapped")).toBe(null);
    expect(resizeSpy).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: "save-settings",
        settings: { customPanelWidthEnabled: false, customPanelWidth: 540 }
      },
      expect.any(Function)
    );

    sendMessage.mockClear();
    resizeSpy.mockClear();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1500, pointerId: 3 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1494, pointerId: 3 }));
    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1494, pointerId: 3 }));
    expect(coreState.state.settings.customPanelWidthEnabled).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(resizeSpy).not.toHaveBeenCalled();
    window.removeEventListener("resize", resizeSpy);
  });

  it("拖拽上限受 min(900, vw - 860) 动态夹紧且不跳变回覆盖模式；大自定义宽度切入分栏不改写保存值", async () => {
    await loadModules();
    runRafSynchronously();
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    setViewport(1440, 900);
    coreState.state.patchSettings({
      readerSplitLayout: true,
      customPanelWidthEnabled: true,
      customPanelWidth: 820
    });
    const handle = mountResizeHandle();

    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "860px", width: "580px" });
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("580px");
    expect(coreState.state.settings.customPanelWidth).toBe(820);

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 860, pointerId: 4 }));
    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 860, pointerId: 4 }));
    expect(coreState.state.settings.customPanelWidth).toBe(820);
    expect(sendMessage).not.toHaveBeenCalled();

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 860, pointerId: 5 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 200, pointerId: 5 }));
    expect(vars(readingView())).toMatchObject({ left: "860px", width: "580px" });
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    expect(readingView().getAttribute("data-biliscript-script-dock")).toBe(null);

    window.dispatchEvent(makePointerEvent("pointercancel", { clientX: 200, pointerId: 5 }));
    expect(coreState.state.settings.customPanelWidth).toBe(820);

    setViewport(1920, 1080);
    scriptHost.relayoutScriptHost();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1100, pointerId: 6 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 600, pointerId: 6 }));
    expect(vars(readingView())).toMatchObject({ left: "1020px", width: "900px" });
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("900px");
    expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 600, pointerId: 6 }));
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: "save-settings",
        settings: { customPanelWidth: 900, customPanelWidthEnabled: true }
      },
      expect.any(Function)
    );
  });

  it("阻尼区（160 < rawWidth < 300）：挤压实时紧贴 300 - shiftPx 无缝隙，ratio > 0.65 触发 danger 色，松手 220ms 回弹并恢复 300px 挤压", async () => {
    vi.useFakeTimers();
    try {
      await loadModules();
      runRafSynchronously();
      const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
      vi.stubGlobal("chrome", { runtime: { sendMessage } });

      coreState.state.patchSettings({ readerSplitLayout: true });
      const handle = mountResizeHandle();

      const resizeSpy = vi.fn();
      window.addEventListener("resize", resizeSpy);
      scriptHost.openScriptHost();
      resizeSpy.mockClear();

      handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1500, pointerId: 7 }));

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1680, pointerId: 7 }));
      expect(vars(readingView())).toMatchObject({ left: "1620px", width: "300px" });
      const shiftMid = Number.parseFloat(
        readingView().style.getPropertyValue("--biliscript-script-drag-shift")
      );
      expect(shiftMid).toBeGreaterThan(0);
      expect(shiftMid).toBeLessThanOrEqual(28);
      expect(readingView().getAttribute("data-biliscript-script-drag-close-armed")).toBe(null);
      expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe(
        `${300 - shiftMid}px`
      );
      expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
      expect(resizeSpy).not.toHaveBeenCalled();

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1750, pointerId: 7 }));
      const shiftArmed = Number.parseFloat(
        readingView().style.getPropertyValue("--biliscript-script-drag-shift")
      );
      const opacityArmed = Number.parseFloat(
        readingView().style.getPropertyValue("--biliscript-script-drag-content-opacity")
      );
      expect(shiftArmed).toBeGreaterThan(shiftMid);
      expect(shiftArmed).toBeLessThanOrEqual(28);
      expect(opacityArmed).toBeGreaterThanOrEqual(0.72);
      expect(opacityArmed).toBeLessThan(1);
      expect(readingView().getAttribute("data-biliscript-script-drag-close-armed")).toBe("1");
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe(null);
      expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe(
        `${300 - shiftArmed}px`
      );
      expect(resizeSpy).not.toHaveBeenCalled();

      window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1750, pointerId: 7 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-reopening")).toBe("1");
      expect(readingView().style.getPropertyValue("--biliscript-script-drag-shift")).toBe("");
      expect(readingView().getAttribute("data-biliscript-script-drag-close-armed")).toBe(null);
      expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("300px");
      expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
      expect(resizeSpy).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        {
          type: "save-settings",
          settings: { customPanelWidth: 300, customPanelWidthEnabled: true }
        },
        expect.any(Function)
      );

      await vi.advanceTimersByTimeAsync(220);
      expect(readingView().getAttribute("data-biliscript-script-drag-reopening")).toBe(null);
      window.removeEventListener("resize", resizeSpy);
    } finally {
      vi.useRealTimers();
    }
  });

  it("拖过 160px 收起预览立刻撤除挤压（0 resize），松手后恢复拖拽前宽度、单次 resize 并走 skipTransition 关闭", async () => {
    vi.useFakeTimers();
    try {
      await loadModules();
      runRafSynchronously();
      const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
      vi.stubGlobal("chrome", { runtime: { sendMessage } });

      coreState.state.patchSettings({
        readerSplitLayout: true,
        customPanelWidthEnabled: true,
        customPanelWidth: 560
      });
      const handle = mountResizeHandle();

      const resizeSpy = vi.fn();
      window.addEventListener("resize", resizeSpy);
      scriptHost.openScriptHost();
      resizeSpy.mockClear();

      handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1360, pointerId: 8 }));
      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1765, pointerId: 8 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");
      expect(readingView().getAttribute(SPLIT_VIEW_ATTR)).toBe("1");
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
      expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("");
      expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("");
      expect(resizeSpy).not.toHaveBeenCalled();

      window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1765, pointerId: 8 }));
      expect(resizeSpy).toHaveBeenCalledTimes(1);
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
      expect(sendMessage).not.toHaveBeenCalled();
      expect(exitReaderShellMock).not.toHaveBeenCalled();

      scriptHost.relayoutScriptHost();
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);

      await vi.advanceTimersByTimeAsync(220);
      expect(exitReaderShellMock).toHaveBeenCalledTimes(1);
      expect(exitReaderShellMock).toHaveBeenCalledWith({ skipTransition: true, reason: "manual" });
      expect(coreState.state.settings.customPanelWidthEnabled).toBe(true);
      expect(coreState.state.settings.customPanelWidth).toBe(560);
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
      expect(resizeSpy).toHaveBeenCalledTimes(1);
      window.removeEventListener("resize", resizeSpy);
    } finally {
      vi.useRealTimers();
    }
  });

  it("收起预览回拉遵守 220px 迟滞，拖回 >= 220px 恢复挤压且不触发中间 resize，松手后单次 resize 并持久化", async () => {
    vi.useFakeTimers();
    try {
      await loadModules();
      runRafSynchronously();
      const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
      vi.stubGlobal("chrome", { runtime: { sendMessage } });

      coreState.state.patchSettings({ readerSplitLayout: true });
      const handle = mountResizeHandle();

      const resizeSpy = vi.fn();
      window.addEventListener("resize", resizeSpy);
      scriptHost.openScriptHost();
      resizeSpy.mockClear();

      handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1500, pointerId: 9 }));
      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1770, pointerId: 9 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
      expect(resizeSpy).not.toHaveBeenCalled();

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1710, pointerId: 9 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1690, pointerId: 9 }));
      expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe(null);
      expect(readingView().getAttribute("data-biliscript-script-drag-reopening")).toBe("1");
      expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
      expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("300px");
      expect(vars(readingView())).toMatchObject({ left: "1620px", width: "300px" });
      expect(resizeSpy).not.toHaveBeenCalled();

      window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1400, pointerId: 9 }));
      expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("520px");
      expect(document.documentElement.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR)).toBe("0px");
      expect(resizeSpy).not.toHaveBeenCalled();

      window.dispatchEvent(makePointerEvent("pointerup", { clientX: 1400, pointerId: 9 }));
      expect(resizeSpy).toHaveBeenCalledTimes(1);
      expect(exitReaderShellMock).not.toHaveBeenCalled();
      expect(sendMessage).toHaveBeenCalledWith(
        {
          type: "save-settings",
          settings: { customPanelWidth: 520, customPanelWidthEnabled: true }
        },
        expect.any(Function)
      );

      await vi.advanceTimersByTimeAsync(220);
      expect(readingView().getAttribute("data-biliscript-script-drag-reopening")).toBe(null);
      window.removeEventListener("resize", resizeSpy);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pointercancel 与 window blur 在正常拖拽与收起预览态均恢复原宽与挤压，且最多派发一次 resize", async () => {
    await loadModules();
    runRafSynchronously();
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    coreState.state.patchSettings({
      readerSplitLayout: true,
      customPanelWidthEnabled: true,
      customPanelWidth: 520
    });
    const handle = mountResizeHandle();

    const resizeSpy = vi.fn();
    window.addEventListener("resize", resizeSpy);
    scriptHost.openScriptHost();
    resizeSpy.mockClear();

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1400, pointerId: 10 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1220, pointerId: 10 }));
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("700px");
    expect(resizeSpy).not.toHaveBeenCalled();

    window.dispatchEvent(makePointerEvent("pointercancel", { clientX: 1220, pointerId: 10 }));
    expect(vars(readingView())).toMatchObject({ left: "1400px", width: "520px" });
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("520px");
    expect(coreState.state.settings.customPanelWidth).toBe(520);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    resizeSpy.mockClear();
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1400, pointerId: 11 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1770, pointerId: 11 }));
    expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);

    window.dispatchEvent(new Event("blur"));
    expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe(null);
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("520px");
    expect(vars(readingView())).toMatchObject({ left: "1400px", width: "520px" });
    expect(coreState.state.settings.customPanelWidth).toBe(520);
    expect(exitReaderShellMock).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(resizeSpy).toHaveBeenCalledTimes(1);
    window.removeEventListener("resize", resizeSpy);
  });

  it("reader-gate.css 与 reader.css 不渲染左侧拖拽伪元素竖条并保留拖拽热区与位移动画", () => {
    const gateCss = readFileSync(
      resolve(process.cwd(), "apps/extension/src/entry/styles/reader-gate.css"),
      "utf8"
    );
    const readerCss = readFileSync(
      resolve(process.cwd(), "apps/extension/src/entry/styles/reader.css"),
      "utf8"
    );

    expect(gateCss).toContain(".biliscript-reading-resize-handle {");
    expect(gateCss).not.toContain(".biliscript-reading-resize-handle::after");
    expect(gateCss).toContain('[data-biliscript-script-drag-collapsing="1"]');
    expect(gateCss).toContain('[data-biliscript-script-drag-reopening="1"]');
    expect(readerCss).toContain("--biliscript-script-drag-shift");
    expect(readerCss).toContain("--biliscript-script-drag-content-opacity");

    const splitPanelBlock = gateCss.match(
      /body\[data-biliscript-reader-mode="1"\] #biliscript-reading-view\[data-biliscript-script-split="1"\]\s*\{[^}]*\}/
    )?.[0];
    expect(splitPanelBlock).toBeTruthy();
    expect(splitPanelBlock).not.toContain("translate:");
    expect(splitPanelBlock).not.toContain("transition:");
    expect(splitPanelBlock).not.toContain("overflow:");
  });

  it("1200px 视口（maxWidth=340 < 420）拖到上限 340px 不误磁吸，正确保存自定义宽度", async () => {
    await loadModules();
    runRafSynchronously();
    setViewport(1200, 900);
    const sendMessage = vi.fn((_msg, cb?: (resp: unknown) => void) => cb?.({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    coreState.state.patchSettings({
      readerSplitLayout: true,
      customPanelWidthEnabled: true,
      customPanelWidth: 310
    });
    const handle = mountResizeHandle();

    scriptHost.openScriptHost();
    expect(vars(readingView())).toMatchObject({ left: "890px", width: "310px" });

    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 890, pointerId: 12 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 860, pointerId: 12 }));
    expect(readingView().getAttribute("data-biliscript-script-snapped")).toBe(null);
    expect(vars(readingView())).toMatchObject({ left: "860px", width: "340px" });
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("340px");

    window.dispatchEvent(makePointerEvent("pointerup", { clientX: 860, pointerId: 12 }));
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: "save-settings",
        settings: { customPanelWidth: 340, customPanelWidthEnabled: true }
      },
      expect.any(Function)
    );
  });

  it("单帧直接拖入收起预览时同帧撤除挤压，不先写入 300px 新挤压再撤除", async () => {
    await loadModules();
    runRafSynchronously();
    coreState.state.patchSettings({ readerSplitLayout: true });
    const handle = mountResizeHandle();

    scriptHost.openScriptHost();
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe("1");
    expect(document.documentElement.style.getPropertyValue(SPLIT_WIDTH_VAR)).toBe("420px");

    const setPropertySpy = vi.spyOn(document.documentElement.style, "setProperty");
    handle.dispatchEvent(makePointerEvent("pointerdown", { clientX: 1500, pointerId: 13 }));
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 1770, pointerId: 13 }));

    expect(readingView().getAttribute("data-biliscript-script-drag-collapsing")).toBe("1");
    expect(document.documentElement.getAttribute(SPLIT_ROOT_ATTR)).toBe(null);
    expect(
      setPropertySpy.mock.calls.filter(([prop]) => prop === SPLIT_WIDTH_VAR)
    ).toEqual([]);
  });
});
