import { isRecord } from "@biliscript/core/shared/record";
import { computeCropSourceRect, isValidSelectionRect } from "../screenshot/geometry.js";
import type { PageCrop } from "./page-crop.js";
import { pageFromTab } from "./page-source.js";

export class PageCaptureError extends Error {}

function isPageCrop(value: unknown): value is PageCrop {
  if (!isRecord(value) || !isRecord(value.rect) || !isRecord(value.viewport)) return false;
  const { x, y, width, height } = value.rect;
  return [x, y, width, height, value.viewport.width, value.viewport.height].every(Number.isFinite);
}

export async function capturePageRegion(signal: AbortSignal): Promise<File | null> {
  const [tab] = await chrome.tabs.query({ currentWindow: true, active: true, windowType: "normal" });
  const page = tab && pageFromTab(tab);
  if (!tab?.id || !tab.windowId || !page || tab.pendingUrl || tab.status === "loading") {
    throw new PageCaptureError("当前标签页无法截图，请在普通网页加载完成后重试。");
  }
  if (page.origin === "file:" && !await chrome.extension.isAllowedFileSchemeAccess()) {
    throw new PageCaptureError("请在浏览器的扩展权限中开启本地文件访问，再重新框选。");
  }
  if (signal.aborted) return null;
  const tabId = tab.id;
  const unchanged = async () => {
    const target = await chrome.tabs.get(tabId).catch(() => null);
    if (!target?.active || target.incognito || target.windowId !== tab.windowId ||
        target.url !== tab.url || target.pendingUrl || target.status === "loading") {
      throw new PageCaptureError("截图期间页面已切换，请回到原网页重新框选。");
    }
  };
  const [result] = await chrome.scripting.executeScript({
    target: { tabId }, files: ["general/page-crop.js"]
  }).catch(() => []);
  if (signal.aborted || result?.result === null) return null;
  if (result?.result === false) throw new PageCaptureError("当前页面无法框选，请切换到普通网页。");
  if (!isPageCrop(result?.result)) throw new PageCaptureError("无法在此页框选，请点击当前网站的扩展图标授权后重试。");
  const { rect, viewport } = result.result;
  if (!isValidSelectionRect(rect) || !viewport.width || !viewport.height) return null;
  await unchanged();
  if (signal.aborted) return null;
  const image = new Image();
  image.src = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  await unchanged();
  await image.decode();
  if (signal.aborted) return null;
  const area = computeCropSourceRect(rect, viewport, { width: image.naturalWidth, height: image.naturalHeight });
  const canvas = document.createElement("canvas");
  canvas.width = area.width;
  canvas.height = area.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PageCaptureError("无法裁切截图，请缩小框选范围后重试。");
  ctx.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new PageCaptureError("截图导出失败，请重新框选。");
  return new File([blob], "screenshot.png", { type: blob.type });
}
