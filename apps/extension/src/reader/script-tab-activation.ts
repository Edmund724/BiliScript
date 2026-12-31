import { logWarn } from "@biliscript/core/shared/logging";
import { requestUiCommand, subscribeTabIntent } from "./event-bus.js";
import { saveReaderScriptTab } from "./script-tab-persistence.js";
import { createSerialQueue } from "../shared/serial-queue.js";
import { getReaderActiveScriptTab, setReaderActiveScriptTab, type ReaderScriptTab } from "@biliscript/reader/state/tab-state";
import { closeReaderSettingsMode } from "./settings-mode.js";
import { ensureReaderChatTab, isReaderChatTabLoaded } from "./chat/lazy-tab.js";
import { ensureReaderChatStyles } from "../shared/style-injector.js";
import { ensureReaderDomain } from "./lazy-reader.js";
import { onSubtitlePanelOpen } from "../ocr/task.js";
import { stopReadingSpeech } from "./speech.js";

export interface ActivateScriptTabOptions {
  consumeIntent?: boolean;
  persist?: boolean;
}

const activationQueue = createSerialQueue();
let noteDraftReturnTab: ReaderScriptTab | null = null;

export function consumeNoteDraftReturnTab(): ReaderScriptTab | null {
  const tab = noteDraftReturnTab;
  noteDraftReturnTab = null;
  return tab;
}

export function openNoteDraftOverlay(): Promise<void> {
  return activationQueue.enqueue(async () => {
    const currentTab = getReaderActiveScriptTab();
    if (currentTab !== "chat") {
      noteDraftReturnTab = currentTab;
      await runActivation("chat", { consumeIntent: false, persist: false, keepNoteDraftReturn: true });
    }
    try {
      const chat = await ensureReaderChatTab();
      await chat.openNoteDraftDrawer();
    } catch (error) {
      logWarn("[BILISCRIPT] open note draft drawer failed", error);
    }
  });
}

export function activateScriptTab(
  tab: ReaderScriptTab,
  { consumeIntent = true, persist = true }: ActivateScriptTabOptions = {}
): Promise<void> {
  return activationQueue.enqueue(() =>
    runActivation(tab, { consumeIntent, persist, keepNoteDraftReturn: false })
  );
}

async function runActivation(
  tab: ReaderScriptTab,
  {
    consumeIntent,
    persist,
    keepNoteDraftReturn
  }: Required<ActivateScriptTabOptions> & { keepNoteDraftReturn: boolean }
): Promise<void> {
  if (!keepNoteDraftReturn) {
    noteDraftReturnTab = null;
  }
  closeReaderSettingsMode();
  if (tab !== getReaderActiveScriptTab()) stopReadingSpeech();
  setReaderActiveScriptTab(tab);
  if (persist) {
    saveReaderScriptTab(tab);
  }
  if (tab === "chat") {
    const chatLoad = ensureReaderChatTab();
    void chatLoad.catch(() => {});
    await ensureReaderChatStyles();
    requestUiCommand("project-tab", { tab });
    try {
      const chat = await chatLoad;
      await chat.ensureChatTabActivated({ consumeIntent });
    } catch (error) {
      logWarn("[BILISCRIPT] chat tab activate failed", error);
    }
    return;
  }
  requestUiCommand("project-tab", { tab });
  if (tab === "subtitle") onSubtitlePanelOpen();
  if (isReaderChatTabLoaded()) {
    try {
      const chat = await ensureReaderChatTab();
      chat.stopChatSpeech();
      chat.deactivateChatTabOverlays();
    } catch (error) {
      logWarn("[BILISCRIPT] chat speech stop failed", error);
    }
  }
  if (tab === "overview") {
    try {
      const reader = await ensureReaderDomain();
      reader.ensureReaderOverviewTab();
    } catch (error) {
      logWarn("[BILISCRIPT] overview tab enter failed", error);
    }
  }
}

subscribeTabIntent((tab) => {
  void activateScriptTab(tab);
});
