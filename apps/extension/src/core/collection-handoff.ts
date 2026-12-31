import { isCollectionIntent, isCollectionPage, type CollectionIntent } from "../shared/collection-actions.js";
import { GENERAL_PANEL_PATH } from "../shared/general-panel.js";

interface PendingCollection {
  intent: CollectionIntent;
  opening: Promise<chrome.windows.Window>;
  windowId?: number;
}

function isCollectionSource(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && sender.frameId === 0 && Boolean(sender.tab?.id) &&
    !sender.tab?.incognito && isCollectionPage(sender.url ?? "");
}

export function createCollectionHandoff() {
  const pending = new Map<string, PendingCollection>();

  async function open(message: unknown, sender: chrome.runtime.MessageSender) {
    if (!isCollectionSource(sender) || !isCollectionIntent(message)) {
      return { ok: false, error: "请在普通窗口的 B 站收藏夹中重新勾选视频。" };
    }
    const url = chrome.runtime.getURL(GENERAL_PANEL_PATH + "&collection=" + crypto.randomUUID());
    try {
      const request: PendingCollection = {
        intent: { action: message.action, bvids: Array.from(new Set(message.bvids)) },
        opening: chrome.windows.create({ url, type: "popup", width: 540, height: 760 })
      };
      pending.set(url, request);
      const win = await request.opening;
      if (!win.id || win.incognito) throw new Error("无法创建普通窗口");
      request.windowId = win.id;
      return { ok: true };
    } catch {
      pending.delete(url);
      return { ok: false, error: "无法打开文摘，请重新点击收藏夹中的文摘按钮。" };
    }
  }

  async function take(sender: chrome.runtime.MessageSender): Promise<CollectionIntent | null> {
    const { url, tab } = sender;
    if (sender.id !== chrome.runtime.id || !url || sender.frameId !== 0 || !tab?.id || tab.incognito) return null;
    const request = pending.get(url);
    if (!request) return null;
    const win = await request.opening;
    if (!win.id || win.id !== tab.windowId || win.incognito || !pending.delete(url)) return null;
    return request.intent;
  }

  function close(windowId: number) {
    for (const [url, request] of pending) {
      if (request.windowId === windowId) pending.delete(url);
    }
  }
  return { open, take, close };
}
