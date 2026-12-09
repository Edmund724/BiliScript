import { SCREENSHOT_CAPTURE_PERMISSION_DENIED_MESSAGE } from "./host-permissions.js";
import { withOkResponse } from "./provider-handlers.js";
import type {
  BackgroundMessage,
  BackgroundMessageHandler,
  BackgroundResponseOf,
  MessageSender
} from "../shared/messaging-protocol.js";

export interface ScreenshotCaptureTabSnapshot {
  id?: number;
  active?: boolean;
  windowId?: number;
}

export interface ScreenshotCapturePermissionResult {
  ok: boolean;
  alreadyGranted?: boolean;
  error?: string;
}

export interface ScreenshotCaptureAdapter {
  getTab: (tabId: number) => Promise<ScreenshotCaptureTabSnapshot | null | undefined>;
  updateTab: (tabId: number, props: { active: boolean }) => Promise<unknown>;
  updateWindow?: (windowId: number, props: { focused: boolean }) => Promise<unknown>;
  captureVisibleTab: (windowId: number, options: { format: "png" }) => Promise<string>;
  requestCapturePermission?: () => Promise<ScreenshotCapturePermissionResult>;
  waitAfterActivate?: () => Promise<void>;
}

const DEFAULT_ACTIVATE_WAIT_MS = 80;
const CAPTURE_PERMISSION_ERROR_RE = /<all_urls>|activeTab|missing host permission|cannot access contents/i;

function defaultWaitAfterActivate(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, DEFAULT_ACTIVATE_WAIT_MS);
  });
}

function isValidTabId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isValidWindowId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function readErrorDetail(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  return detail.trim();
}

function isCapturePermissionError(error: unknown): boolean {
  return CAPTURE_PERMISSION_ERROR_RE.test(readErrorDetail(error));
}

function formatCaptureError(error: unknown): string {
  const trimmed = readErrorDetail(error);
  if (!trimmed) {
    return "截图失败，请稍后重试";
  }
  if (CAPTURE_PERMISSION_ERROR_RE.test(trimmed) || /permission|cannot capture|not allowed/i.test(trimmed)) {
    return "当前页面受限，无法截取画面";
  }
  return `截图失败：${trimmed}`;
}

export function createScreenshotCaptureHandler(
  adapter: ScreenshotCaptureAdapter
): BackgroundMessageHandler<"capture-visible-tab"> {
  const waitAfterActivate = adapter.waitAfterActivate ?? defaultWaitAfterActivate;

  return (
    message: Extract<BackgroundMessage, { type: "capture-visible-tab" }>,
    sender: MessageSender,
    sendResponse: (response: BackgroundResponseOf<"capture-visible-tab">) => void
  ): void => {
    withOkResponse<BackgroundResponseOf<"capture-visible-tab">>(
      (async () => {
        const senderTab = sender?.tab;
        const tabId = senderTab?.id;
        if (!isValidTabId(tabId)) {
          return { ok: false, error: "当前页面无法截图，请在视频标签页中重试" };
        }

        let windowId = senderTab?.windowId;
        let isActive = senderTab?.active;
        if (!isValidWindowId(windowId) || typeof isActive !== "boolean") {
          const tabSnapshot = await adapter.getTab(tabId).catch(() => null);
          if (!isValidWindowId(windowId) && tabSnapshot && isValidWindowId(tabSnapshot.windowId)) {
            windowId = tabSnapshot.windowId;
          }
          if (typeof isActive !== "boolean" && tabSnapshot && typeof tabSnapshot.active === "boolean") {
            isActive = tabSnapshot.active;
          }
        }

        if (!isValidWindowId(windowId)) {
          return { ok: false, error: "未能定位视频所在窗口，请切回原标签页后重试" };
        }

        const resolvedWindowId = windowId;
        const focusAndActivateTab = async (): Promise<void> => {
          if (typeof adapter.updateWindow === "function") {
            await adapter.updateWindow(resolvedWindowId, { focused: true }).catch(() => {});
          }
          await adapter.updateTab(tabId, { active: true });
          await waitAfterActivate();
        };

        const needsActivate = message.activateTab === true || isActive !== true;
        if (needsActivate) {
          await focusAndActivateTab();
        }

        let dataUrl: string;
        try {
          dataUrl = await adapter.captureVisibleTab(resolvedWindowId, { format: "png" });
        } catch (captureError) {
          if (
            !isCapturePermissionError(captureError) ||
            typeof adapter.requestCapturePermission !== "function"
          ) {
            throw captureError;
          }
          const permissionResult = await adapter.requestCapturePermission();
          if (!permissionResult.ok) {
            return {
              ok: false,
              error: permissionResult.error || SCREENSHOT_CAPTURE_PERMISSION_DENIED_MESSAGE
            };
          }
          if (permissionResult.alreadyGranted === true) {
            throw captureError;
          }
          await focusAndActivateTab();
          dataUrl = await adapter.captureVisibleTab(resolvedWindowId, { format: "png" });
        }

        if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
          return { ok: false, error: "未能获取页面画面，请重试" };
        }

        return { ok: true, dataUrl };
      })(),
      sendResponse,
      formatCaptureError
    );
  };
}
