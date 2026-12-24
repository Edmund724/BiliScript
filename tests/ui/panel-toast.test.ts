// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  notifyDetachedDocumentCleanup,
  resetActiveReaderHost,
  setActiveReaderHost
} from "@biliscript/reader/shared/active-host";
import { state } from "@biliscript/reader/state/page-state";
import { dismissPanelToast, showPanelToast } from "@biliscript/reader/ui/panel-toast";

describe("panel-toast：跨文档挂载与减弱透明响应", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    resetActiveReaderHost();
    state.patchSettings({ reduceTransparency: false });
  });

  afterEach(() => {
    dismissPanelToast();
    resetActiveReaderHost();
    state.patchSettings({ reduceTransparency: false });
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("独立窗口下挂载到 getActiveReaderDocument() 而非主文档，并随清理回调移除", () => {
    const detachedDoc = document.implementation.createHTMLDocument("detached");
    const detachedWin = {
      closed: false,
      document: detachedDoc,
      matchMedia: vi.fn(() => ({ matches: false }))
    } as unknown as Window;
    Object.defineProperty(detachedDoc, "defaultView", { value: detachedWin, configurable: true });
    setActiveReaderHost(detachedDoc, detachedWin);

    showPanelToast("朗读失败，请重试", 4000);

    expect(document.getElementById("biliscript-panel-toast")).toBeNull();
    const toast = detachedDoc.getElementById("biliscript-panel-toast");
    expect(toast).not.toBeNull();
    expect(toast?.textContent).toBe("朗读失败，请重试");
    expect(toast?.getAttribute("role")).toBe("status");
    expect(toast?.dataset.reducedTransparency).toBeUndefined();

    notifyDetachedDocumentCleanup(detachedDoc);
    expect(detachedDoc.getElementById("biliscript-panel-toast")).toBeNull();
  });

  it("开启扩展 reduceTransparency 后使用不透明底色并标记 reducedTransparency", () => {
    state.patchSettings({ reduceTransparency: true });

    showPanelToast("已关闭全部 AI 概览内容", 4000);

    const toast = document.getElementById("biliscript-panel-toast");
    expect(toast).not.toBeNull();
    expect(toast?.dataset.reducedTransparency).toBe("1");
    expect(toast?.style.background).toBe("rgb(24, 25, 28)");
  });
});
