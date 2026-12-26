import { isRecord } from "@biliscript/core/shared/record";

const KEY = "browserTaskTabs";
export const TAKEN = "用户已接管或关闭临时页，请跳过此页。";
export class BrowserError extends Error {}

export interface TemporaryTab {
  tabId: number;
  windowId: number;
  controller: AbortController;
}

function unattended(tab: chrome.tabs.Tab, windowId: number) {
  return tab.windowId === windowId && !tab.active && !tab.incognito && !tab.pinned;
}

export function createTemporaryTabs() {
  const owned = new Map<number, TemporaryTab>();
  const store = chrome.storage.session;
  const duringRecovery = new Set<number>();
  let recovering = true;

  const save = () => store?.set({
    [KEY]: Array.from(owned.values(), ({ tabId, windowId }) => ({ tabId, windowId }))
  }).catch(() => {});

  function detach(tabId: number) {
    if (recovering) duringRecovery.add(tabId);
    const entry = owned.get(tabId);
    if (!entry) return;
    owned.delete(tabId);
    entry.controller.abort();
    if (!owned.size) {
      chrome.tabs.onUpdated.removeListener(onUpdate);
      chrome.tabs.onRemoved.removeListener(detach);
    }
    void save();
  }

  function onUpdate(id: number, change: { status?: string }, tab: chrome.tabs.Tab) {
    if (owned.has(id) && (tab.pinned || ("mutedInfo" in change && !tab.mutedInfo?.muted))) detach(id);
  }

  chrome.tabs.onActivated.addListener(({ tabId }) => detach(tabId));
  chrome.tabs.onDetached.addListener(detach);

  const ready = (async () => {
    const previous = (await store?.get(KEY))?.[KEY];
    if (!Array.isArray(previous)) return;
    await Promise.allSettled(previous.map(async (item: unknown) => {
      if (!isRecord(item) || typeof item.tabId !== "number" || typeof item.windowId !== "number") return;
      const tab = await chrome.tabs.get(item.tabId);
      if (!duringRecovery.has(item.tabId) && unattended(tab, item.windowId) && tab.mutedInfo?.muted &&
          (!tab.mutedInfo.extensionId || tab.mutedInfo.extensionId === chrome.runtime.id)) {
        await chrome.tabs.remove(item.tabId);
      }
    }));
    await store?.remove(KEY);
  })().catch(() => {}).finally(() => {
    recovering = false;
    duringRecovery.clear();
  });

  async function close(entry: TemporaryTab) {
    const tab = await chrome.tabs.get(entry.tabId).catch(() => null);
    if (owned.get(entry.tabId) !== entry) return;
    if (tab && unattended(tab, entry.windowId)) {
      await chrome.tabs.remove(entry.tabId).catch(() => {});
    }
    detach(entry.tabId);
  }

  async function create(windowId: number, signal: AbortSignal) {
    await ready;
    signal.throwIfAborted();
    const tab = await chrome.tabs.create({ url: "about:blank", active: false, windowId });
    if (!tab.id || !unattended(tab, windowId)) throw new BrowserError(TAKEN);
    const entry = { tabId: tab.id, windowId, controller: new AbortController() };
    if (!owned.size) {
      chrome.tabs.onUpdated.addListener(onUpdate);
      chrome.tabs.onRemoved.addListener(detach);
    }
    owned.set(tab.id, entry);
    try {
      await chrome.tabs.update(tab.id, { muted: true });
      await save();
      signal.throwIfAborted();
      if (entry.controller.signal.aborted) throw new BrowserError(TAKEN);
      return entry;
    } catch (error) {
      await close(entry);
      throw error;
    }
  }

  return { create, close };
}

export function loadDocument(tabId: number, previousUrl: string, url: string, signal: AbortSignal): Promise<chrome.tabs.Tab> {
  return new Promise((resolve, reject) => {
    const finish = (tab?: chrome.tabs.Tab) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      signal.removeEventListener("abort", abort);
      if (tab) resolve(tab);
      else reject(new BrowserError(signal.aborted ? TAKEN : "网页未加载完成，请跳过此页。"));
    };
    const abort = () => finish();
    const check = (tab: chrome.tabs.Tab) => {
      if (tab.status === "complete" && !tab.pendingUrl && tab.url !== previousUrl && tab.url !== "about:blank") finish(tab);
    };
    const updated = (id: number, change: { status?: string }, tab: chrome.tabs.Tab) => {
      if (id === tabId && change.status === "complete") check(tab);
    };
    const timer = setTimeout(abort, 15_000);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    chrome.tabs.onUpdated.addListener(updated);
    void chrome.tabs.update(tabId, { url }).then(() => chrome.tabs.get(tabId)).then(check, abort);
  });
}
