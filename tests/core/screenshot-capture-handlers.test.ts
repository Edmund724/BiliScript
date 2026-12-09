import { describe, expect, it, vi } from "vitest";
import {
  createScreenshotCaptureHandler,
  type ScreenshotCaptureAdapter
} from "../../extension/core/screenshot-capture-handlers.js";
import type { CaptureVisibleTabResponse, MessageSender } from "../../extension/shared/messaging-protocol.js";

function invokeHandler(
  adapter: ScreenshotCaptureAdapter,
  message: { type: "capture-visible-tab"; activateTab?: boolean },
  sender: MessageSender
): Promise<CaptureVisibleTabResponse> {
  const handler = createScreenshotCaptureHandler(adapter);
  return new Promise((resolve) => {
    handler(message, sender, (response) => {
      resolve(response);
    });
  });
}

describe("createScreenshotCaptureHandler", () => {
  it("captures the active sender tab directly without redundant activation", async () => {
    const adapter: ScreenshotCaptureAdapter = {
      getTab: vi.fn(),
      updateTab: vi.fn(),
      updateWindow: vi.fn(),
      captureVisibleTab: vi.fn().mockResolvedValue("data:image/png;base64,AAAA"),
      waitAfterActivate: vi.fn().mockResolvedValue(undefined)
    };

    const response = await invokeHandler(
      adapter,
      { type: "capture-visible-tab" },
      { tab: { id: 42, windowId: 7, active: true } }
    );

    expect(response).toEqual({ ok: true, dataUrl: "data:image/png;base64,AAAA" });
    expect(adapter.updateTab).not.toHaveBeenCalled();
    expect(adapter.updateWindow).not.toHaveBeenCalled();
    expect(adapter.waitAfterActivate).not.toHaveBeenCalled();
    expect(adapter.captureVisibleTab).toHaveBeenCalledWith(7, { format: "png" });
  });

  it("rejects when sender has no valid tab id", async () => {
    const adapter: ScreenshotCaptureAdapter = {
      getTab: vi.fn(),
      updateTab: vi.fn(),
      updateWindow: vi.fn(),
      captureVisibleTab: vi.fn(),
      waitAfterActivate: vi.fn()
    };

    const response = await invokeHandler(adapter, { type: "capture-visible-tab" }, {});

    expect(response.ok).toBe(false);
    if (!response.ok) {
      expect(response.error).toContain("视频标签页");
    }
    expect(adapter.captureVisibleTab).not.toHaveBeenCalled();
  });

  it("focuses window and activates tab before capturing when activateTab is true", async () => {
    const order: string[] = [];
    const adapter: ScreenshotCaptureAdapter = {
      getTab: vi.fn(),
      updateWindow: vi.fn(async () => {
        order.push("updateWindow");
      }),
      updateTab: vi.fn(async () => {
        order.push("updateTab");
      }),
      waitAfterActivate: vi.fn(async () => {
        order.push("wait");
      }),
      captureVisibleTab: vi.fn(async () => {
        order.push("capture");
        return "data:image/png;base64,BBBB";
      })
    };

    const response = await invokeHandler(
      adapter,
      { type: "capture-visible-tab", activateTab: true },
      { tab: { id: 12, windowId: 3, active: true } }
    );

    expect(response).toEqual({ ok: true, dataUrl: "data:image/png;base64,BBBB" });
    expect(order).toEqual(["updateWindow", "updateTab", "wait", "capture"]);
    expect(adapter.updateWindow).toHaveBeenCalledWith(3, { focused: true });
    expect(adapter.updateTab).toHaveBeenCalledWith(12, { active: true });
    expect(adapter.captureVisibleTab).toHaveBeenCalledWith(3, { format: "png" });
  });

  it("resolves missing active/windowId from tabs.get and activates inactive tab", async () => {
    const adapter: ScreenshotCaptureAdapter = {
      getTab: vi.fn().mockResolvedValue({ id: 9, windowId: 5, active: false }),
      updateWindow: vi.fn().mockResolvedValue(undefined),
      updateTab: vi.fn().mockResolvedValue(undefined),
      waitAfterActivate: vi.fn().mockResolvedValue(undefined),
      captureVisibleTab: vi.fn().mockResolvedValue("data:image/png;base64,CCCC")
    };

    const response = await invokeHandler(
      adapter,
      { type: "capture-visible-tab" },
      { tab: { id: 9 } }
    );

    expect(response).toEqual({ ok: true, dataUrl: "data:image/png;base64,CCCC" });
    expect(adapter.getTab).toHaveBeenCalledWith(9);
    expect(adapter.updateWindow).toHaveBeenCalledWith(5, { focused: true });
    expect(adapter.updateTab).toHaveBeenCalledWith(9, { active: true });
    expect(adapter.captureVisibleTab).toHaveBeenCalledWith(5, { format: "png" });
  });

  it("returns friendly error when captureVisibleTab throws", async () => {
    const adapter: ScreenshotCaptureAdapter = {
      getTab: vi.fn(),
      updateTab: vi.fn(),
      updateWindow: vi.fn(),
      captureVisibleTab: vi.fn().mockRejectedValue(new Error("Missing activeTab permission")),
      waitAfterActivate: vi.fn()
    };

    const response = await invokeHandler(
      adapter,
      { type: "capture-visible-tab" },
      { tab: { id: 5, windowId: 1, active: true } }
    );

    expect(response).toEqual({
      ok: false,
      error: "当前页面受限，无法截取画面"
    });
  });

  it("returns error when captureVisibleTab resolves non-image data", async () => {
    const adapter: ScreenshotCaptureAdapter = {
      getTab: vi.fn(),
      updateTab: vi.fn(),
      updateWindow: vi.fn(),
      captureVisibleTab: vi.fn().mockResolvedValue(""),
      waitAfterActivate: vi.fn()
    };

    const response = await invokeHandler(
      adapter,
      { type: "capture-visible-tab" },
      { tab: { id: 5, windowId: 1, active: true } }
    );

    expect(response).toEqual({
      ok: false,
      error: "未能获取页面画面，请重试"
    });
  });
});
