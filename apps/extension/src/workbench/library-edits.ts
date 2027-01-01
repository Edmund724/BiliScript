import { isSupportedPage } from "@biliscript/core/bilibili/video-id-shared";
import { safePostMessage } from "../shared/messaging.js";

export const LIBRARY_KEY = "workbench-library-v1";
const EDIT_PORT = "biliscript-workbench-library-edit";

export function attachLibraryEditPort(port: chrome.runtime.Port): boolean {
  if (port.name !== EDIT_PORT) return false;
  const sender = port.sender;
  if (sender?.frameId !== 0 || !isSupportedPage(sender.url)) {
    port.disconnect();
    return true;
  }
  const released = new Promise<void>(resolve => port.onDisconnect.addListener(() => resolve()));
  void navigator.locks.request(LIBRARY_KEY, () => {
    safePostMessage(port, "locked");
    return released;
  }).catch(() => port.disconnect());
  return true;
}

export async function editUnderLibraryLock(edit: () => Promise<void>): Promise<void> {
  if (typeof location === "undefined" || !["http:", "https:"].includes(location.protocol)) {
    return navigator.locks.request(LIBRARY_KEY, edit);
  }
  const port = chrome.runtime.connect({ name: EDIT_PORT });
  try {
    await new Promise<void>((resolve, reject) => {
      port.onMessage.addListener(message => {
        if (message === "locked") resolve();
      });
      port.onDisconnect.addListener(() => {
        reject(new Error(chrome.runtime.lastError?.message || "未能锁定资料，请刷新后重试。"));
      });
    });
    await edit();
  } finally {
    port.disconnect();
  }
}
