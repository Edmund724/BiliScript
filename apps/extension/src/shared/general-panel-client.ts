import {
  GENERAL_INTENT_READY,
  parseGeneralChatTarget,
  TAKE_GENERAL_INTENT,
  type GeneralPanelIntent
} from "./general-panel.js";

function isGeneralPanelIntent(value: unknown): value is GeneralPanelIntent {
  return !!value && typeof value === "object" &&
    "tabId" in value && typeof value.tabId === "number" &&
    "explicit" in value && typeof value.explicit === "boolean" &&
    (!("selectionText" in value) || typeof value.selectionText === "string") &&
    (!("target" in value) || parseGeneralChatTarget(value.target) !== undefined) &&
    (!("conversationId" in value) || typeof value.conversationId === "string");
}

export function listenGeneralPanel(
  windowId: number,
  onIntent: (intent: GeneralPanelIntent) => void
): () => void {
  let disposed = false;
  let started = false;

  async function receive(initial: boolean): Promise<void> {
    const intent = await chrome.runtime.sendMessage({
      type: TAKE_GENERAL_INTENT, windowId
    }).catch(() => null);
    if (disposed) return;
    if (isGeneralPanelIntent(intent)) {
      started = true;
      onIntent(intent);
      return;
    }
    if (!initial || started) return;
    const [tab] = await chrome.tabs.query({ windowId, active: true }).catch(() => []);
    if (!disposed && !started && tab?.id && !tab.incognito) {
      onIntent({ tabId: tab.id, explicit: false });
    }
  }

  function onMessage(message: unknown, sender: chrome.runtime.MessageSender): void {
    if (sender.id === chrome.runtime.id && message && typeof message === "object" &&
        Reflect.get(message, "type") === GENERAL_INTENT_READY && Reflect.get(message, "windowId") === windowId) {
      void receive(false);
    }
  }

  chrome.runtime.onMessage.addListener(onMessage);
  void receive(true);
  return () => {
    disposed = true;
    chrome.runtime.onMessage.removeListener(onMessage);
  };
}
