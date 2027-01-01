import { pageFromTab } from "../general/page-source.js";
import { closeGeneralWindow, removeGeneralTab } from "../general/registry.js";
import { OPEN_COLLECTION_ACTIONS, TAKE_COLLECTION_INTENT } from "../shared/collection-actions.js";
import { createCollectionHandoff } from "./collection-handoff.js";
import {
  GENERAL_INTENT_READY,
  GENERAL_PANEL_CLOSE,
  GENERAL_PANEL_PORT,
  GENERAL_PANEL_PATH,
  GENERAL_TAB_PATH,
  OPEN_WORKBENCH,
  WORKBENCH_PATH,
  CHAT_WINDOW, OPEN_GENERAL_CHAT,
  TAKE_GENERAL_INTENT,
  parseGeneralChatTarget,
  parseWorkbenchPage,
  type GeneralPanelIntent,
  type WorkbenchPage
} from "../shared/general-panel.js";
import { SIDE_PANEL_PAGE_PATH } from "../shared/side-panel-protocol.js";
import type { SidePanelController } from "./side-panel-controller.js";

const QUOTE = "quote-general-chat";

export function installGeneralMenus(visible: boolean): void {
  chrome.contextMenus?.create({
    id: OPEN_WORKBENCH, title: "打开工作台", contexts: ["action"], visible
  });
  chrome.contextMenus?.create({
    id: OPEN_GENERAL_CHAT, title: "打开通用对话", contexts: ["action"], visible
  });
  chrome.contextMenus?.create({
    id: QUOTE, title: "引用到 BiliScript", contexts: ["selection"], visible,
    documentUrlPatterns: ["http://*/*", "https://*/*", "file:///*"]
  });
}

export function updateGeneralMenus(visible: boolean): void {
  for (const id of [OPEN_WORKBENCH, OPEN_GENERAL_CHAT, QUOTE]) {
    void chrome.contextMenus?.update(id, { visible }).catch(() => {});
  }
}

export function createGeneralPanel(controller: SidePanelController) {
  const collections = createCollectionHandoff();
  const pending = new Map<number, GeneralPanelIntent & { local?: boolean }>();
  const views = new Map<chrome.runtime.Port, { windowId: number; tabId: number; workbench: boolean }>();

  async function openWorkbench(page?: WorkbenchPage) {
    const base = chrome.runtime.getURL(WORKBENCH_PATH);
    const url = page ? `${base}#${page}` : base;
    const tab = (await chrome.tabs.query({ currentWindow: true }))
      .find(item => item.url?.split(/[?#]/, 1)[0] === base);
    if (tab?.id) await chrome.tabs.update(tab.id, { active: true, ...(page ? { url } : {}) });
    else await chrome.tabs.create({ url });
  }

  function attach(port: chrome.runtime.Port): boolean {
    if (port.name !== GENERAL_PANEL_PORT) return false;
    const workbench = port.sender?.url === chrome.runtime.getURL(WORKBENCH_PATH);
    if (port.sender?.id !== chrome.runtime.id || (!workbench && port.sender?.url?.split("?")[0] !== chrome.runtime.getURL(SIDE_PANEL_PAGE_PATH))) {
      port.disconnect();
      return true;
    }
    port.onMessage.addListener(info => {
      if (!info || typeof info !== "object") return;
      const windowId: unknown = Reflect.get(info, "windowId");
      const tabId: unknown = Reflect.get(info, "tabId");
      if (typeof windowId === "number" && typeof tabId === "number") views.set(port, { windowId, tabId, workbench });
    });
    port.onDisconnect.addListener(() => {
      const view = views.get(port);
      views.delete(port);
      if (view) void checkClosed(view.windowId, view.workbench ? undefined : view.tabId).catch(() => {});
    });
    return true;
  }

  async function open(
    tab?: chrome.tabs.Tab,
    options: Pick<GeneralPanelIntent, "selectionText" | "conversationId" | "target"> &
      { fromPage?: boolean; provisional?: boolean } = {}
  ) {
    if (!tab) {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    }
    if (!tab?.id || !tab.windowId || tab.incognito) {
      return { ok: false, error: "请在普通浏览器窗口中打开通用对话。" };
    }
    const { id: tabId, windowId } = tab;
    const { selectionText, conversationId, target, fromPage, provisional } = options;
    const intent = {
      tabId, explicit: true,
      ...(conversationId ? { conversationId } : {}),
      ...(target ? { target } : {}),
      ...(selectionText ? { selectionText } : {}),
      ...(selectionText && tab.url?.startsWith("file:") ? { local: true } : {})
    };
    pending.set(windowId, intent);
    try {
      await controller.openGeneral(
        tabId,
        windowId,
        fromPage === true,
        provisional ? { provisional: true } : undefined
      );
      if (pending.get(windowId) === intent) {
        void chrome.runtime.sendMessage({ type: GENERAL_INTENT_READY, windowId }).catch(() => {});
      }
      return { ok: true };
    } catch (error) {
      if (pending.get(windowId) === intent) pending.delete(windowId);
      return { ok: false, error: error instanceof Error ? error.message : "无法打开通用对话，请重新点击扩展图标。" };
    }
  }

  function onMenu(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): void {
    if (!tab || tab.incognito) return;
    if (info.menuItemId === OPEN_WORKBENCH) {
      void openWorkbench();
    } else if (info.menuItemId === OPEN_GENERAL_CHAT) {
      void open(tab);
    } else if (info.menuItemId === QUOTE && info.selectionText?.trim() && !info.editable && pageFromTab(tab)) {
      void open(tab, { selectionText: info.selectionText });
    }
  }

  function onTabRemoved(tabId: number, windowId?: number): void {
    if (windowId !== undefined && pending.get(windowId)?.tabId === tabId) pending.delete(windowId);
    void removeGeneralTab(tabId);
  }

  function close(windowId: number): void {
    collections.close(windowId);
    pending.delete(windowId);
    void closeGeneralWindow(windowId);
    const channel = new BroadcastChannel("biliscript-general-close");
    channel.postMessage({ windowId });
    channel.close();
  }

  async function checkClosed(windowId: number, lastTabId?: number): Promise<void> {
    if (lastTabId !== undefined) {
      const [active] = await chrome.tabs.query({ windowId, active: true });
      if (active?.id !== lastTabId || active.status === "loading") return;
    }
    if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
      if (await browser.sidebarAction.isOpen({ windowId })) return;
    } else if ((await chrome.runtime.getContexts({
      contextTypes: ["SIDE_PANEL"], windowIds: [windowId]
    })).length) return;
    if (!pending.has(windowId) && ![...views.values()].some(v => v.windowId === windowId)) close(windowId);
  }

  function handleMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
    reply: chrome.runtime.SendMessageCallback
  ): boolean | undefined {
    if (!message || typeof message !== "object" || !("type" in message)) return;
    const { type } = message;
    if (type === OPEN_COLLECTION_ACTIONS) {
      void collections.open(message, sender).then(reply);
      return true;
    }
    if (type === TAKE_COLLECTION_INTENT) {
      void collections.take(sender).then(reply, () => reply(null));
      return true;
    }
    if (type === CHAT_WINDOW && sender.id === chrome.runtime.id && sender.frameId === 0 && !sender.tab?.incognito) {
      reply(sender.tab?.windowId);
      return false;
    }
    if (type !== OPEN_GENERAL_CHAT && type !== TAKE_GENERAL_INTENT && type !== OPEN_WORKBENCH) return;
    if (!sender.id || sender.id !== chrome.runtime.id) return false;
    const windowId: unknown = Reflect.get(message, "windowId");
    const tabId: unknown = Reflect.get(message, "tabId");
    const panelUrl = chrome.runtime.getURL(SIDE_PANEL_PAGE_PATH);
    const isPanel = sender.url?.split("?")[0] === panelUrl;
    if (type === OPEN_WORKBENCH) {
      if ((!sender.tab && !isPanel) || sender.tab?.incognito || !controller.isGeneralChatEnabled()) return false;
      const page = parseWorkbenchPage(Reflect.get(message, "page"));
      void openWorkbench(page).then(() => reply({ ok: true }), () => reply({ ok: false }));
      return true;
    }
    if (type === OPEN_GENERAL_CHAT) {
      const tab = sender.tab ?? (isPanel && typeof tabId === "number" && typeof windowId === "number"
        ? { id: tabId, windowId } : undefined);
      const conversationId: unknown = Reflect.get(message, "conversationId");
      const target = parseGeneralChatTarget(Reflect.get(message, "target"));
      void open(tab, {
        fromPage: true,
        ...(target ? { target } : {}),
        ...(typeof conversationId === "string" && conversationId.trim() ? { conversationId } : {})
      }).then(reply);
      return true;
    }
    if (typeof windowId !== "number" ||
        (sender.url?.split("&")[0] !== chrome.runtime.getURL(GENERAL_PANEL_PATH) && sender.url !== panelUrl)) return false;
    const intent = pending.get(windowId);
    if (intent && sender.url?.startsWith(chrome.runtime.getURL(GENERAL_TAB_PATH)) &&
        sender.url !== chrome.runtime.getURL(GENERAL_TAB_PATH + intent.tabId)) return false;
    pending.delete(windowId);
    if (intent?.local) {
      void chrome.extension.isAllowedFileSchemeAccess().then(
        allowed => reply(allowed ? { tabId: intent.tabId, explicit: true, selectionText: intent.selectionText } : null),
        () => reply(null)
      );
      return true;
    }
    reply(intent ?? null);
    return false;
  }

  function closeOpenSync(windowId?: number): boolean {
    const matchedPorts: chrome.runtime.Port[] = [];
    for (const [port, view] of views.entries()) {
      if (!view.workbench && (windowId === undefined || view.windowId === windowId)) {
        matchedPorts.push(port);
      }
    }
    if (matchedPorts.length === 0) {
      return false;
    }
    if (controller.closeOnGesture?.()) {
      return true;
    }
    for (const port of matchedPorts) {
      try {
        port.postMessage({ type: GENERAL_PANEL_CLOSE });
      } catch {}
    }
    return true;
  }

  async function closeOpenAsync(tab?: chrome.tabs.Tab): Promise<boolean> {
    let targetWindowId = tab?.windowId;
    if (targetWindowId === undefined) {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      targetWindowId = active?.windowId;
    }
    if (closeOpenSync(targetWindowId)) {
      return true;
    }
    if (targetWindowId === undefined) {
      return false;
    }
    if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
      try {
        if (await browser.sidebarAction.isOpen({ windowId: targetWindowId })) {
          return Boolean(controller.closeOnGesture?.());
        }
      } catch {}
      return false;
    }
    try {
      const contexts = await chrome.runtime.getContexts?.({
        contextTypes: ["SIDE_PANEL"],
        windowIds: [targetWindowId]
      });
      if (Array.isArray(contexts) && contexts.length > 0) {
        await chrome.runtime.sendMessage({ type: GENERAL_PANEL_CLOSE, windowId: targetWindowId }).catch(() => {});
        return true;
      }
    } catch {}
    return false;
  }

  return { open, attach, onMenu, onTabRemoved, handleMessage, close, checkClosed, closeOpenSync, closeOpenAsync };
}
