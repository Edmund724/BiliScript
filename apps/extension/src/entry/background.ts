import { createBrowserTasks } from "../browser/background.js";
import { VIDEO_TAGS_TIMEOUT_MS } from "@biliscript/core/bilibili/gateway-core";
import { formatReaderOpenFailureMessage } from "@biliscript/core/shared/content-error-sentinels";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { ASR_PROVIDER_PRESETS } from "@biliscript/core/settings/presets";
import { EXTENSION_AI_PRESETS } from "../core/ai-presets.js";
import { normalizeChatHistoryMaxCount, videoCacheMaxMbToBytes } from "@biliscript/core/settings/validators";
import { isSupportedPage } from "../bilibili/video-id-shared.js";
import { createBatchRetryHandoff } from "../core/batch-retry.js";
import { clearLegacySessionData, ONBOARDING_PAGE_PATH, reinjectOpenSupportedTabs, runOnInstalled } from "./on-installed.js";
import { SUPPORT_PATHS } from "../shared/support-paths.js";
import { CREDENTIAL_TRANSFER_PATH } from "../shared/messaging-protocol.js";
import { DIAGNOSTIC_EXPIRY_ALARM, loadFeedbackCatalog, maintainDiagnosticLog } from "../core/diagnostics.js";
import { fetchGitHubLatestRelease } from "./release-check.js";
import { sendMessageToTab, waitForTabComplete } from "../shared/tab-utils.js";
import {
  createBackgroundContentOrchestrator,
  isBenignTabUnavailableError,
  isTerminalTabError
} from "../core/background-content-orchestration.js";
import {
  applyUnsupportedPageFeedback,
  clearUnsupportedPageFeedback,
  showUnsupportedPageToast
} from "./unsupported-page-feedback.js";
import {
  SYNC_SETTINGS_READ_DEFAULTS,
  saveSettings,
  stripUnsupportedRuntimeSettingsPatch
} from "../core/settings-store.js";
import { mergeSettingsWithDefaults } from "@biliscript/core/settings/schema";
import { createSaveSettingsHandler } from "@biliscript/core/settings/save-settings-handler";
import {
  getSettingsSnapshot,
  getProviderStore as getProviderStoreSnapshot,
  getSearchProviderOrder,
  getSelectedProviderSnapshot,
  getSearchHealth,
  getTencentFlashExhaustedMonthSnapshot,
  invalidatingWrite,
  writeSnapshotKeys,
  PROVIDER_FAMILY_STORAGE_KEYS
} from "../core/settings-snapshot.js";
import {
  applyNoteIncludeDateMigration,
  applyPlayerAiQuickActionDefaultOnMigration,
  applySubtitleTranslateDefaultMigration,
} from "./settings-migration.js";
import { planSearchPresetsAutoActivation } from "@biliscript/core/search/search-presets-auto-activation";
import { registerDebugLogGate } from "../shared/debug-log-gate.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { logWarn, logWarnAlways } from "@biliscript/core/shared/logging";
import { createAgentBridge, probeAgentBridgeConnection } from "../agent-bridge/background.js";
import { createAgentBridgeCommandRouter } from "../agent-bridge/command-router.js";
import {
  AGENT_BRIDGE_ALARM,
  AGENT_BRIDGE_TOKEN_STORAGE_KEY,
  type AgentBridgeSubtitlesResult,
  type OpenVideoResult
} from "../agent-bridge/protocol.js";
import { createYoutubeTempTabCollector } from "../core/youtube-temp-tab.js";
import { revokeGeneralSharing, updateGeneralTab } from "../general/registry.js";
import {
  attachLiveRoomPermissionListeners,
  syncLiveRoomContentScriptRegistration
} from "../live/live-room-script-registration.js";
import {
  AI_PROVIDER_KEYS_STORAGE, aiProviderStore
} from "../core/ai-provider-store.js";
import { asrProviderStore } from "../asr/asr-provider-store.js";
import { resolveAsrCredentialTarget } from "../asr/linked-credential.js";
import { TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE } from "../asr/tencent-flash-quota.js";
import { createTencentFlashQuotaHandler } from "../asr/tencent-flash-quota-handler.js";
import { liveProviderStore } from "../live/live-provider-store.js";
import {
  liveSessionTracker,
  clearMossLiveWsAuthRule
} from "../live/live-session-tracker.js";
import { SEARCH_PROVIDERS_STORAGE, SEARCH_PROVIDER_KEYS_STORAGE, resetChangedSearchHealth, searchProviderStore } from "../search/search-provider-store.js";
import { readAiFallbackState, recordAiFallbackHealth, resetChangedAiCooldowns } from "../core/ai-fallback-health.js";
import { deleteSearchProviderAndClearCache } from "../search/search-provider-deletion.js";
import { createSearchCacheHandler } from "../search/search-cache-handler.js";
import { createSearchHealthHandler } from "../search/search-health-handler.js";
import { createResolveSearchProviderHandler } from "../search/resolve-search-provider-handler.js";
import { cancelProviderHttpRequest, handleProviderHttpRequest } from "../core/provider-http.js";
import {
  createProviderMessageHandlers,
  createAsrRuntimeConfigHandler,
  enrichAsrProvidersWithAiCredential,
  createAiResolvedProviderHandler,
  createSubtitleTranslateProviderHandler,
  createSubtitleTranslateSiliconFlowKeyHandlers,
  withOkResponse
} from "../core/provider-handlers.js";
import { SILICONFLOW_TRANSLATE_KEY_STORAGE } from "../ai/subtitle-translate-config.js";
import { createSegmentCacheHandler } from "../ai/segment-cache-handler.js";
import { createSubtitleCacheHandler } from "../subtitle/subtitle-cache-handler.js";
import { defaultSubtitleIdbStore } from "../subtitle/idb-store.js";
import { migrateLegacyLocalStorageToIdb } from "../subtitle/storage-migration.js";
import { handleLiveVoiceFallback } from "../live/live-voice-fallback-handler.js";
import { bgFetchJson, fetchDanmakuSegmentBytes, isBiliUrl } from "../bilibili/bg-transport.js";
import { createHostPermissionHandlers } from "../core/host-permission-handlers.js";
import { createReadingFontHandler } from "../core/reading-font-handler.js";
import { READING_FONT_PROGRESS_PORT } from "../shared/reading-font.js";
import {
  ALL_URLS_MATCH_PATTERN,
  SCREENSHOT_CAPTURE_PERMISSION_DENIED_MESSAGE
} from "../core/host-permissions.js";
import { createDownloadNoteArtifactHandler } from "../core/download-handler.js";
import { createContentStyleHandlers } from "../core/content-style-handlers.js";
import { createContentChunkHandlers } from "../core/content-chunk-handlers.js";
import { createScreenshotCaptureHandler } from "../core/screenshot-capture-handlers.js";
import { createYoutubeScriptingHandlers } from "../core/youtube-scripting-handlers.js";
import {
  getBrowserSidePanel,
  createSidePanelController,
  resolveSidePanelTabUrl
} from "../core/side-panel-controller.js";
import { createGeneralPanel, installGeneralMenus, updateGeneralMenus } from "../core/general-panel.js";
import { normalizeGeneralChatMode } from "@biliscript/core/settings/validators";
import { GENERAL_PANEL_PATH, GENERAL_TAB_PATH, OPEN_GENERAL_CHAT } from "../shared/general-panel.js";
import { SIDE_PANEL_RECONNECT } from "../shared/side-panel-protocol.js";
import {
  ensureIndexTranslateSessionRule,
  ensureOffscreenDocument,
  recreateOffscreenDocument,
  handleMediaSessionRuleCleanup,
  handleMediaSessionRulePrepare,
  handleOffscreenRequestClose,
  hasOffscreenDocument,
  hasOpenSupportedTabs,
  isOffscreenDocumentSender,
  OFFSCREEN_SENDER_REJECTION_MESSAGE,
  reapAllBiliMediaSessionRules
} from "../core/offscreen-host.js";
import { attachTtsPort } from "../tts/background.js";
import { attachChatSpeechPort } from "../chat/chat-speech-bg.js";
import { requestOfflineAsrModel } from "../asr/offscreen-bridge.bg.js";
import { LIVE_CAPTION_PORT } from "../asr/live-caption-protocol.js";
import { safePostMessage } from "../shared/messaging.js";
import { ASR_TASK_PREPARE, ASR_TASK_CLEANUP } from "../asr/protocol.js";
import { handleDictationSource, handleDictationRuntime } from "../asr/dictation-source.bg.js";
import { createMessageRouter } from "../core/message-router.js";
import {
  type AgentBridgeEnabledChangedBroadcast,
  type BackgroundMessage,
  type BackgroundMessageHandler,
  type BackgroundMessageHandlers,
  type BackgroundMessageType,
  type BackgroundResponseOf,
  type AsrProviderListEntry,
  type MessageReplyDecision,
  type MessageSender,
  type ProviderListEntry,
  type SearchProviderListEntry,
  type LiveProviderListEntry
} from "../shared/messaging-protocol.js";

const EXPECTED_CONTENT_SCRIPT_VERSION = chrome.runtime.getManifest().version || "";

const {
  probeContentScriptVersion,
  injectReaderContent,
  triggerReaderEntryInTab,
  handleCommand,
  triggerQuickAction
} = createBackgroundContentOrchestrator({
  probeOnce: async (tabId: number) => {
    const probe = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => globalThis.__BILISCRIPT_CONTENT_SCRIPT_LOADED__ || ""
    });
    return String(probe?.[0]?.result || "");
  },
  injectAssets: async (tabId: number) => {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["entry/content-resident.iife.js"]
    });
  },
  reloadTab: (tabId: number) => chrome.tabs.reload(tabId),
  waitForTabComplete,
  sendMessageToTab,
  canInject: (tabId: number) => Boolean(chrome.scripting) && Boolean(tabId),
  expectedVersion: EXPECTED_CONTENT_SCRIPT_VERSION,
  queryActiveTab: async () => (await chrome.tabs.query({ active: true, currentWindow: true }))?.[0],
  entryFeedback: {
    clearUnsupportedPageFeedback,
    applyUnsupportedPageFeedback,
    showUnsupportedPageToast,
    showTriggerFailureBadge: async (tabId: number, error?: unknown) => {
      await Promise.allSettled([
        chrome.action.setBadgeText({ tabId, text: "!" }),
        chrome.action.setTitle({
          tabId,
          title: `BiliScript｜${formatReaderOpenFailureMessage(error)}`
        })
      ]);
    },
    logWarnAlways
  }
});

const saveSettingsWithInvalidate = invalidatingWrite(
  saveSettings,
  (payload) => (payload && typeof payload === "object" ? Object.keys(payload) : [])
);

type Msg<T extends BackgroundMessageType> = Extract<BackgroundMessage, { type: T }>;
type Reply<T extends BackgroundMessageType> = (response: BackgroundResponseOf<T>) => void;

function handleGetSettings(_message: Msg<"get-settings">, _sender: MessageSender, sendResponse: Reply<"get-settings">): void {
  withOkResponse(
    (async () => ({ ok: true, settings: await getSettingsSnapshot() }))(),
    sendResponse
  );
}

function handleGetBrowserCommands(
  _message: Msg<"get-browser-commands">,
  _sender: MessageSender,
  sendResponse: Reply<"get-browser-commands">
): void {
  withOkResponse(
    (async () => {
      const raw = (await chrome.commands?.getAll?.()) ?? [];
      const commands = raw
        .filter((item): item is chrome.commands.Command & { name: string } => typeof item?.name === "string" && item.name.length > 0)
        .map((item) => ({
          name: item.name,
          shortcut: typeof item.shortcut === "string" ? item.shortcut : "",
          ...(typeof item.description === "string" ? { description: item.description } : {})
        }));
      return { ok: true as const, commands };
    })(),
    sendResponse
  );
}

function handleOpenBrowserShortcuts(
  _message: Msg<"open-browser-shortcuts">,
  _sender: MessageSender,
  sendResponse: Reply<"open-browser-shortcuts">
): void {
  const isFirefox = typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox";
  if (isFirefox) {
    sendResponse({
      ok: false,
      manualGuide: "请在 Firefox 地址栏输入 about:addons，点击右上角齿轮选择「管理扩展快捷键」。"
    });
    return;
  }
  void (async () => {
    try {
      await chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
      sendResponse({ ok: true });
    } catch {
      sendResponse({
        ok: false,
        manualGuide: "无法直接打开浏览器快捷键页，请前往浏览器的「扩展程序 → 键盘快捷键」中修改。"
      });
    }
  })();
}

const bridgeRouter = createAgentBridgeCommandRouter();

const agentBridge = createAgentBridge({
  getConfig: async () => {
    const settings = await getSettingsSnapshot();
    return { enabled: settings.enableAgentBridge === true, url: settings.agentBridgeUrl };
  },
  onPaired: async () => {
    await saveSettingsWithInvalidate({ enableAgentBridge: true });
  },
  getAsrDiagnostics: () => bridgeRouter.getAsrDiagnostics?.() ?? Promise.resolve(undefined)
});

const ytTempTab = createYoutubeTempTabCollector({
  createTab: (props) => chrome.tabs.create(props),
  updateTab: (tabId, props) => chrome.tabs.update(tabId, props),
  removeTab: (tabId) => chrome.tabs.remove(tabId),
  waitForTabComplete,
  ensureContentReady: async (tabId) => {
    const loaded = await probeContentScriptVersion(tabId).catch(() => "");
    if (loaded !== EXPECTED_CONTENT_SCRIPT_VERSION) {
      await injectReaderContent(tabId);
    }
  },
  requestSubtitles: (tabId) => sendMessageToTab(tabId, { type: "agent-bridge-subtitles" }),
  storage: chrome.storage.session ?? chrome.storage.local
});

function handleCrossVideoTab(
  message: Msg<"cross-video-tab">,
  _sender: MessageSender,
  sendResponse: Reply<"cross-video-tab">
): void {
  withOkResponse(
    (async () => {
      if (message.op === "list") {
        return { ok: true, tabs: (await bridgeRouter.listTabs()).tabs };
      }
      if (message.op === "subtitles") {
        return {
          ok: true,
          subtitles: (await bridgeRouter.execute("subtitles", { tabId: message.tabId })) as AgentBridgeSubtitlesResult
        };
      }
      if (message.op === "yt-temp-cancel") {
        return { ok: true, cancelled: ytTempTab.cancel(message.requestId) };
      }
      if (message.op === "open") {
        return {
          ok: true,
          opened: (await bridgeRouter.execute("open", {
            video: message.video,
            ...(message.page !== undefined ? { page: message.page } : {}),
            ...(message.time !== undefined ? { time: message.time } : {}),
            ...(message.active !== undefined ? { active: message.active } : {})
          })) as OpenVideoResult
        };
      }
      return {
        ok: true,
        contentSubtitles: await ytTempTab.collect(message.url, {
          ...(message.timeoutMs !== undefined ? { timeoutMs: message.timeoutMs } : {}),
          ...(message.requestId !== undefined ? { requestId: message.requestId } : {})
        })
      };
    })(),
    sendResponse
  );
}

function handleAgentBridgeStatus(_message: Msg<"agent-bridge-status">, _sender: MessageSender, sendResponse: Reply<"agent-bridge-status">): void {
  withOkResponse(
    (async () => ({ ok: true, ...(await agentBridge.getStatusWithDiagnostics()) }))(),
    sendResponse
  );
}

function handleAgentBridgeConnect(_message: Msg<"agent-bridge-connect">, _sender: MessageSender, sendResponse: Reply<"agent-bridge-connect">): void {
  withOkResponse(
    (async () => ({ ok: true, ...(await agentBridge.connect()) }))(),
    sendResponse
  );
}

function handleAgentBridgeTest(message: Msg<"agent-bridge-test">, _sender: MessageSender, sendResponse: Reply<"agent-bridge-test">): void {
  withOkResponse(
    (async () => ({ ok: true, ...(await probeAgentBridgeConnection(message.url)) }))(),
    sendResponse
  );
}

function handleAgentBridgePair(message: Msg<"agent-bridge-pair">, _sender: MessageSender, sendResponse: Reply<"agent-bridge-pair">): void {
  withOkResponse(
    (async () => ({ ok: true, ...(await agentBridge.pair(message.code, message.url)) }))(),
    sendResponse
  );
}

function handleAgentBridgeHostRequest(
  m: Msg<"agent-bridge-host-request">,
  _s: MessageSender,
  reply: Reply<"agent-bridge-host-request">
): void {
  void agentBridge.invokeHost(m.command, m.options as never, m).then(
    (result) => reply({ ok: true, result }),
    (err: unknown) => {
      const e = err as { code?: unknown; aborted?: unknown } | null;
      const out: { ok: false; error: string; code?: string; aborted?: boolean } = {
        ok: false,
        error: err instanceof Error ? err.message : String(err ?? "Error")
      };
      if (typeof e?.code === "string") out.code = e.code;
      if (e?.aborted === true) out.aborted = true;
      reply(out);
    }
  );
}

const sidePanelController = createSidePanelController({
  getSidePanel: getBrowserSidePanel,
  queryGeneralPanelTabs: async () => {
    if (!chrome.runtime.getContexts) return [];
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] });
    const prefix = chrome.runtime.getURL(GENERAL_TAB_PATH);
    return contexts.flatMap(context => {
      const url = context && typeof context === "object" && Reflect.get(context, "documentUrl");
      if (typeof url !== "string" || !url.startsWith(prefix)) return [];
      const id = Number(url.slice(prefix.length));
      return Number.isInteger(id) && id > 0 ? [id] : [];
    });
  },
  readSettings: async () => getSettingsSnapshot(),
  queryAllTabs: async () =>
    typeof chrome.tabs?.query === "function" ? chrome.tabs.query({}) : [],
  notifyTabStateChanged: async (tabId, open) => {
    const reply = await sendMessageToTab(tabId, { type: "side-panel-state-changed", open });
    return reply?.ok ? reply.migration : undefined;
  },
  persistSidePanelMode: async (enabled) => {
    await saveSettingsWithInvalidate({ readerSplitLayout: enabled });
  },
  restoreOverlayInTab: async (tabId, migration) => {
    await sendMessageToTab(tabId, {
      type: "reader-enter",
      ...(migration ? { migration } : {})
    });
  },
  clearUnsupportedPageFeedback,
  fallbackActionClick: async (tab) => {
    const tabUrl = resolveSidePanelTabUrl(tab);
    await triggerReaderEntryInTab({
      mode: "enter",
      tabId: tab.id ?? 0,
      ...(tabUrl ? { url: tabUrl } : {})
    });
  },
  fallbackCommand: async (command, commandTab) => {
    await handleCommand(command, commandTab);
  },
  logWarn
});

const generalPanel = createGeneralPanel(sidePanelController);

const handleSaveSettings = createSaveSettingsHandler({
  saveSettingsWithInvalidate,
  getSettingsSnapshot,
  onSettingsSaved: async ({ prevSnapshot, payload }) => {
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      if (Object.hasOwn(payload, "readerSplitLayout")) {
        sidePanelController.setModeEnabled(Reflect.get(payload, "readerSplitLayout") === true);
      }
      if (Object.hasOwn(payload, "videoCacheMaxMb")) {
        const settings = await getSettingsSnapshot();
        if (settings.videoCacheMaxMb !== prevSnapshot.videoCacheMaxMb) {
          defaultSubtitleIdbStore.syncVideoCacheMaxBytes(videoCacheMaxMbToBytes(settings.videoCacheMaxMb));
        }
      }
    }
  }
});

const hostPermissionHandlers = createHostPermissionHandlers({
  get permissions() {
    return chrome.permissions;
  },
  get windows() {
    return chrome.windows;
  },
  getRuntimeUrl: (path) => chrome.runtime.getURL(path),
  get runtimeId() {
    return chrome.runtime?.id;
  }
});

const browserTasks = createBrowserTasks(hostPermissionHandlers);

const handleDownloadNoteArtifact = createDownloadNoteArtifactHandler({
  get permissions() {
    return chrome.permissions;
  },
  get downloads() {
    return chrome.downloads;
  }
});

const contentStyleHandlers = createContentStyleHandlers({
  get scripting() {
    return chrome.scripting;
  },
  getRuntimeUrl: (path) => chrome.runtime.getURL(path)
});

const contentChunkHandlers = createContentChunkHandlers({
  get scripting() {
    return chrome.scripting;
  }
});

const youtubeScriptingHandlers = createYoutubeScriptingHandlers({
  get scripting() {
    return chrome.scripting;
  }
});

const handleCaptureVisibleTab = createScreenshotCaptureHandler({
  getTab: (tabId) => chrome.tabs.get(tabId),
  updateTab: (tabId, props) => chrome.tabs.update(tabId, props),
  updateWindow: (windowId, props) =>
    typeof chrome.windows?.update === "function"
      ? chrome.windows.update(windowId, props)
      : Promise.resolve(),
  captureVisibleTab: (windowId, options) => chrome.tabs.captureVisibleTab(windowId, options),
  requestCapturePermission: () =>
    hostPermissionHandlers.requestOriginPermission({
      origins: [ALL_URLS_MATCH_PATTERN],
      deniedError: SCREENSHOT_CAPTURE_PERMISSION_DENIED_MESSAGE,
      timeoutPrefix: "申请页面截图权限失败"
    })
});

function handleEnsureOffscreen(message: Msg<"ensure-offscreen">, _sender: MessageSender, sendResponse: Reply<"ensure-offscreen">): void {
  withOkResponse(
    (async (): Promise<BackgroundResponseOf<"ensure-offscreen">> => {
      const permission = message.origin === undefined ? undefined : await hostPermissionHandlers.checkOrigin(message.origin);
      if (permission && !permission.granted) {
        return { ok: false, granted: false, status: permission.status };
      }
      await ensureIndexTranslateSessionRule().catch((error) => {
        logWarn("[BILISCRIPT] ensureIndexTranslateSessionRule failed", error);
      });
      const ensured = message.recreate === true
        ? await recreateOffscreenDocument()
        : await ensureOffscreenDocument();
      return { ok: true, ensured, ...(permission ? { granted: true } : {}) };
    })(),
    sendResponse
  );
}

function handlePlayerAiQuickAction(message: Msg<"player-ai-quick-action">, sender: MessageSender, sendResponse: Reply<"player-ai-quick-action">): MessageReplyDecision {
  const senderTabId = Number(sender.tab?.id) || 0;
  const requestedTabId = Number(message.tabId) || 0;
  if (senderTabId && requestedTabId && requestedTabId !== senderTabId) {
    sendResponse({ ok: false, error: "请求目标与发送者标签页不一致，已拒绝。" });
    return "answered";
  }
  const tabId = senderTabId || requestedTabId;
  if (!tabId) {
    sendResponse({ ok: false, error: "找不到当前标签页。" });
    return "answered";
  }

  withOkResponse(
    (async () =>
      triggerQuickAction({
        tabId,
        settings: await getSettingsSnapshot()
      }))(),
    sendResponse,
    (error) => {
      if (error instanceof Error && error.message) return error.message;
      if (error && typeof error === "object" && "message" in error && typeof error.message === "string" && error.message) {
        return error.message;
      }
      return "打开 AI 对话失败";
    }
  );
  return "hold";
}

function handleFetchJson(message: Msg<"fetch-json">, _sender: MessageSender, sendResponse: Reply<"fetch-json">): MessageReplyDecision {
  const url = typeof message.url === "string" ? message.url : "";
  if (!url) {
    sendResponse({ ok: false, error: "Missing subtitle URL" });
    return "answered";
  }
  if (!isBiliUrl(url)) {
    sendResponse({ ok: false, error: "Non-Bilibili URL" });
    return "answered";
  }

  const timeoutMs = message.timeoutMs;
  const options = typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? { signal: AbortSignal.timeout(Math.min(timeoutMs, VIDEO_TAGS_TIMEOUT_MS)) }
    : undefined;
  withOkResponse(
    (async () => ({ ok: true, data: await bgFetchJson(url, options) }))(),
    sendResponse,
    (error) => {
      if (error instanceof SyntaxError) return "Invalid JSON response";
      if (error instanceof Error) return error.message;
      if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
        return error.message;
      }
      return String(error);
    }
  );
  return "hold";
}

const aiProviderHandlers = createProviderMessageHandlers<ProviderListEntry>({
  loadProviders: aiProviderStore.loadProviders,
  saveProviders: invalidatingWrite(aiProviderStore.saveProviders, PROVIDER_FAMILY_STORAGE_KEYS.ai),
  deleteProvider: invalidatingWrite(aiProviderStore.deleteProvider, PROVIDER_FAMILY_STORAGE_KEYS.ai),
  loadKeys: aiProviderStore.loadKeys
});

const aiResolvedProviderHandler = createAiResolvedProviderHandler({
  getMergedSettings: getSettingsSnapshot,
  loadProviders: async () => (await getProviderStoreSnapshot("ai")).providers,
  loadKeys: async () => (await getProviderStoreSnapshot("ai")).keys,
  loadSelectedModel: getSelectedProviderSnapshot
});

async function loadSiliconFlowTranslateKey(): Promise<string> {
  const localData = await chrome.storage.local.get([SILICONFLOW_TRANSLATE_KEY_STORAGE]);
  return String(localData?.[SILICONFLOW_TRANSLATE_KEY_STORAGE] || "").trim();
}

async function saveSiliconFlowTranslateKey(apiKey: string): Promise<void> {
  const trimmed = String(apiKey || "").trim();
  if (!trimmed) {
    await chrome.storage.local.remove(SILICONFLOW_TRANSLATE_KEY_STORAGE);
    return;
  }
  await chrome.storage.local.set({ [SILICONFLOW_TRANSLATE_KEY_STORAGE]: trimmed });
}

const subtitleTranslateProviderHandler = createSubtitleTranslateProviderHandler({
  getMergedSettings: getSettingsSnapshot,
  loadProviders: async () => (await getProviderStoreSnapshot("ai")).providers,
  loadKeys: async () => (await getProviderStoreSnapshot("ai")).keys,
  loadAsrProviders: async () => (await getProviderStoreSnapshot("asr")).providers,
  loadAsrKeys: async () => (await getProviderStoreSnapshot("asr")).keys,
  loadSiliconFlowTranslateKey
});

const subtitleTranslateSiliconFlowKeyHandlers = createSubtitleTranslateSiliconFlowKeyHandlers({
  getMergedSettings: getSettingsSnapshot,
  loadAsrProviders: async () => (await getProviderStoreSnapshot("asr")).providers,
  loadAsrKeys: async () => (await getProviderStoreSnapshot("asr")).keys,
  loadOwnKey: loadSiliconFlowTranslateKey,
  saveOwnKey: saveSiliconFlowTranslateKey
});

function handleAiPresetsList(_message: Msg<"ai-presets-list">, _sender: MessageSender, sendResponse: Reply<"ai-presets-list">): void {
  sendResponse({ ok: true, presets: EXTENSION_AI_PRESETS.slice() });
}

function handleProviderHttp(message: Msg<"provider-http">, _sender: MessageSender, sendResponse: Reply<"provider-http">): void {
  const { type: _type, ...req } = message;
  withOkResponse(handleProviderHttpRequest(req), sendResponse);
}

function handleProviderHttpCancel(
  message: Msg<"provider-http-cancel">,
  _sender: MessageSender,
  sendResponse: Reply<"provider-http-cancel">
): void {
  sendResponse({ ok: true, cancelled: cancelProviderHttpRequest(message.requestId) });
}

const handleResolveSearchProvider = createResolveSearchProviderHandler({
  getSettings: getSettingsSnapshot,
  getSearchStore: () => getProviderStoreSnapshot("search"),
  getAiStore: () => getProviderStoreSnapshot("ai"),
  getOrder: getSearchProviderOrder,
  getHealth: getSearchHealth,
  now: () => Date.now()
});

const handleSearchCache = createSearchCacheHandler();
const handleSearchHealth = createSearchHealthHandler();

function handleAsrPresetsList(_message: Msg<"asr-presets-list">, _sender: MessageSender, sendResponse: Reply<"asr-presets-list">): void {
  sendResponse({ ok: true, presets: ASR_PROVIDER_PRESETS.slice() });
}

async function withAsrAiCredentialState(
  providers: AsrProviderListEntry[]
): Promise<AsrProviderListEntry[]> {
  if (!providers.some((item) => resolveAsrCredentialTarget(item))) {
    return providers;
  }
  const aiStore = await getProviderStoreSnapshot("ai");
  return enrichAsrProvidersWithAiCredential(providers, aiStore);
}

const ASR_MUTATION_INVALIDATION_KEYS = [
  ...PROVIDER_FAMILY_STORAGE_KEYS.asr,
  TENCENT_FLASH_EXHAUSTED_MONTH_STORAGE
];

const asrProviderHandlers = createProviderMessageHandlers<AsrProviderListEntry>({
  loadProviders: async () => withAsrAiCredentialState(await asrProviderStore.loadProviders()),
  saveProviders: async (items) =>
    withAsrAiCredentialState(
      await invalidatingWrite(asrProviderStore.saveProviders, ASR_MUTATION_INVALIDATION_KEYS)(items)
    ),
  deleteProvider: async (providerId) =>
    withAsrAiCredentialState(
      await invalidatingWrite(asrProviderStore.deleteProvider, ASR_MUTATION_INVALIDATION_KEYS)(providerId)
    ),
  loadKeys: asrProviderStore.loadKeys
});

const handleTencentAsrFlashQuota = createTencentFlashQuotaHandler();

const searchProviderHandlers = createProviderMessageHandlers<SearchProviderListEntry>({
  loadProviders: searchProviderStore.loadProviders,
  saveProviders: invalidatingWrite(searchProviderStore.saveProviders, PROVIDER_FAMILY_STORAGE_KEYS.search),
  deleteProvider: deleteSearchProviderAndClearCache({
    invalidatingWrite,
    storageKeys: PROVIDER_FAMILY_STORAGE_KEYS.search,
    writeSnapshotKeys
  }),
  loadKeys: searchProviderStore.loadKeys
});

const saveSearchProvidersWithInvalidate = invalidatingWrite(
  searchProviderStore.saveProviders,
  PROVIDER_FAMILY_STORAGE_KEYS.search
);

const handleGetAsrRuntimeConfig = createAsrRuntimeConfigHandler({
  getMergedSettings: getSettingsSnapshot,
  loadProviders: async () => (await getProviderStoreSnapshot("asr")).providers,
  getAsrProviderKey: async (providerId) => {
    const { keys } = await getProviderStoreSnapshot("asr");
    return String(keys[providerId] || "").trim();
  },
  getAiStore: () => getProviderStoreSnapshot("ai"),
  getTencentFlashExhaustedMonth: getTencentFlashExhaustedMonthSnapshot
});

const resolveVideoCacheMaxBytes = async (): Promise<number> => {
  const settings = await getSettingsSnapshot();
  return videoCacheMaxMbToBytes(settings.videoCacheMaxMb);
};

const resolveChatHistoryMaxCount = async (): Promise<number> => {
  const settings = await getSettingsSnapshot();
  return normalizeChatHistoryMaxCount(settings.chatHistoryMaxCount);
};

const handleSegmentCache = createSegmentCacheHandler({
  store: defaultSubtitleIdbStore,
  resolveVideoCacheMaxBytes
});
const handleSubtitleCache = createSubtitleCacheHandler(defaultSubtitleIdbStore, {
  resolveVideoCacheMaxBytes,
  resolveChatHistoryMaxCount
});

const liveProviderHandlers = createProviderMessageHandlers<LiveProviderListEntry>({
  loadProviders: liveProviderStore.loadProviders,
  saveProviders: invalidatingWrite(liveProviderStore.saveProviders, PROVIDER_FAMILY_STORAGE_KEYS.live),
  deleteProvider: invalidatingWrite(liveProviderStore.deleteProvider, PROVIDER_FAMILY_STORAGE_KEYS.live),
  loadKeys: liveProviderStore.loadKeys
});

function handleLiveSessionPrepare(
  message: Msg<"live-session-prepare">,
  sender: MessageSender,
  sendResponse: Reply<"live-session-prepare">
): void {
  withOkResponse(
    liveSessionTracker.prepare(
      message?.sessionId || "",
      sender.tab?.id
    ),
    sendResponse
  );
}

function handleLiveSessionCleanup(
  message: Msg<"live-session-cleanup">,
  _sender: MessageSender,
  sendResponse: Reply<"live-session-cleanup">
): void {
  withOkResponse(
    liveSessionTracker.cleanup(
      message?.sessionId
    ),
    sendResponse
  );
}

const offloadTaskHandlers = new Map<string, (message: unknown, sender: MessageSender, sendResponse: Reply<"offload-task">) => void>([
  [ASR_TASK_PREPARE, (_message, sender, sendResponse) => {
    void handleMediaSessionRulePrepare("audio-xhr", sender, sendResponse);
  }],
  [ASR_TASK_CLEANUP, (message, sender, sendResponse) => {
    void handleMediaSessionRuleCleanup(message, sender, sendResponse);
  }]
]);

function handleOffloadTask(message: Msg<"offload-task">, _sender: MessageSender, sendResponse: Reply<"offload-task">): MessageReplyDecision {
  const taskType = String(message.taskType || "").trim();
  const handler = offloadTaskHandlers.get(taskType);
  if (!handler) {
    sendResponse({ ok: false, error: "不支持的 offscreen 任务类型：" + taskType });
    return "answered";
  }
  handler(message, _sender, sendResponse);
  return "hold";
}

function handleOffscreenRequestCloseMsg(_message: Msg<"offscreen-request-close">, sender: MessageSender, sendResponse: Reply<"offscreen-request-close">): void {
  void handleOffscreenRequestClose(_message, sender, sendResponse);
}

function handleOfflineAsrModel(
  message: Msg<"offline-asr-model">,
  _sender: MessageSender,
  sendResponse: Reply<"offline-asr-model">
): void {
  withOkResponse(requestOfflineAsrModel(message), sendResponse);
}

function handleGetDebugLogGate(_message: Msg<"get-debug-log-gate">, _sender: MessageSender, sendResponse: Reply<"get-debug-log-gate">): void {
  withOkResponse(
    (async () => {
      const settings = await getSettingsSnapshot();
      return { ok: true, enabled: settings.enableDebugLogs };
    })(),
    sendResponse
  );
}

function openSettingsPage(
  path: typeof ONBOARDING_PAGE_PATH | typeof CREDENTIAL_TRANSFER_PATH | typeof SUPPORT_PATHS[keyof typeof SUPPORT_PATHS],
  reply: Reply<"open-onboarding" | "open-credential-transfer" | "open-support-page">
): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(path) }).then(
    () => reply({ ok: true }),
    () => reply({ ok: false })
  );
}

function handleCheckUpdate(_message: Msg<"check-update">, _sender: MessageSender, sendResponse: Reply<"check-update">): void {
  withOkResponse(fetchGitHubLatestRelease(), sendResponse);
}

const readingFontProgressPorts = new Set<chrome.runtime.Port>();
const batchRetry = createBatchRetryHandoff();
const messageHandlerTable = {
  "get-settings": handleGetSettings,
  "save-settings": handleSaveSettings,
  "get-browser-commands": handleGetBrowserCommands,
  "open-browser-shortcuts": handleOpenBrowserShortcuts,
  "reading-font": createReadingFontHandler(hostPermissionHandlers, percent => {
    for (const port of readingFontProgressPorts) safePostMessage(port, percent);
  }),
  "agent-bridge-status": handleAgentBridgeStatus,
  "agent-bridge-connect": handleAgentBridgeConnect,
  "agent-bridge-test": handleAgentBridgeTest,
  "agent-bridge-pair": handleAgentBridgePair,
  "agent-bridge-host-request": handleAgentBridgeHostRequest,
  "agent-bridge-host-cancel": (m: Msg<"agent-bridge-host-cancel">, _s: MessageSender, reply: Reply<"agent-bridge-host-cancel">) =>
    reply({ ok: true, cancelled: agentBridge.cancelHostRequest(m.requestId) }),
  "request-provider-origins": hostPermissionHandlers.requestProviderOrigins,
  "check-provider-origin": hostPermissionHandlers.checkProviderOrigin,
  "revoke-provider-origin": hostPermissionHandlers.revokeProviderOrigin,
  "check-optional-permission": hostPermissionHandlers.checkOptionalPermission,
  "request-optional-permission": hostPermissionHandlers.requestOptionalPermission,
  "download-note-artifact": handleDownloadNoteArtifact,
  "ensure-offscreen": handleEnsureOffscreen,
  "player-ai-quick-action": handlePlayerAiQuickAction,
  "fetch-json": handleFetchJson,
  "fetch-danmaku-segment": ({ cid, segmentIndex }, _sender, reply) => withOkResponse(
    fetchDanmakuSegmentBytes(cid, segmentIndex, AbortSignal.timeout(10_000))
      .then((bytes) => ({ ok: true, dataBase64: bytesToBase64(bytes) })),
    reply
  ),
  "ai-providers-list": aiProviderHandlers.list,
  "ai-presets-list": handleAiPresetsList,
  "get-ai-provider-key": aiProviderHandlers.get,
  "ai-providers-save": aiProviderHandlers.save,
  "ai-providers-delete": aiProviderHandlers.remove,
  "provider-http": handleProviderHttp,
  "provider-http-cancel": handleProviderHttpCancel,
  "resolve-ai-provider": aiResolvedProviderHandler,
  "ai-fallback-health": (message, _sender, sendResponse) => {
    withOkResponse(recordAiFallbackHealth(message), sendResponse);
  },
  "get-ai-fallback-prefs": (_message, _sender, sendResponse) => {
    withOkResponse(readAiFallbackState(), sendResponse);
  },
  "resolve-subtitle-translate-provider": subtitleTranslateProviderHandler,
  "subtitle-translate-siliconflow-key-status": subtitleTranslateSiliconFlowKeyHandlers.status,
  "subtitle-translate-siliconflow-key-save": subtitleTranslateSiliconFlowKeyHandlers.save,
  "asr-presets-list": handleAsrPresetsList,
  "asr-providers-list": asrProviderHandlers.list,
  "asr-providers-save": asrProviderHandlers.save,
  "asr-providers-delete": asrProviderHandlers.remove,
  "dictation-source": handleDictationSource,
  "dictation-runtime": handleDictationRuntime,
  "get-asr-runtime-config": handleGetAsrRuntimeConfig,
  "tencent-asr-flash-quota": handleTencentAsrFlashQuota,
  "offline-asr-model": handleOfflineAsrModel,
  "search-providers-list": searchProviderHandlers.list,
  "search-providers-save": searchProviderHandlers.save,
  "search-providers-delete": searchProviderHandlers.remove,
  "live-providers-list": liveProviderHandlers.list,
  "live-providers-save": liveProviderHandlers.save,
  "live-providers-delete": liveProviderHandlers.remove,
  "live-voice-fallback": (message, _sender, reply) => withOkResponse(handleLiveVoiceFallback(message), reply),
  "live-session-prepare": handleLiveSessionPrepare,
  "live-session-cleanup": handleLiveSessionCleanup,

  "resolve-search-provider": handleResolveSearchProvider,
  "search-cache": handleSearchCache,
  "search-health": handleSearchHealth,
  "segment-cache": handleSegmentCache,
  "subtitle-cache": handleSubtitleCache,
  "offload-task": handleOffloadTask,
  "offscreen-keepalive": (_message, _sender, reply) => reply({ ok: true }),
  "offscreen-request-close": handleOffscreenRequestCloseMsg,
  "get-debug-log-gate": handleGetDebugLogGate,
  "open-onboarding": (_message, _sender, reply) => openSettingsPage(ONBOARDING_PAGE_PATH, reply),
  "open-credential-transfer": (_message, _sender, reply) => openSettingsPage(CREDENTIAL_TRANSFER_PATH, reply),
  "open-support-page": (message, _sender, reply) => openSettingsPage(SUPPORT_PATHS[message.page], reply),
  "feedback-catalog": (_message, _sender, reply) => {
    void loadFeedbackCatalog().then(catalog => reply({ ok: true, catalog }), () => reply({ ok: false }));
  },
  "record-diagnostic": (message, _sender, reply) => {
    void maintainDiagnosticLog(message.record).then(() => reply({ ok: true }), () => reply({ ok: false }));
  },
  "check-update": handleCheckUpdate,
  "permission-grant-result": hostPermissionHandlers.permissionGrantResult,
  "youtube-page-snapshot": youtubeScriptingHandlers.pageSnapshot,
  "youtube-capture-timedtext-pot": youtubeScriptingHandlers.captureTimedtextPot,
  "youtube-ensure-sabr-worker": youtubeScriptingHandlers.ensureSabrWorker,
  "content-style-insert": contentStyleHandlers.insert,
  "content-style-remove": contentStyleHandlers.remove,
  "content-style-read": contentStyleHandlers.read,
  "content-chunk-load": contentChunkHandlers.load,
  "browser-host": (_message, sender, reply) => reply({ tabId: sender.tab?.id ?? 0 }),
  "batch-retry": batchRetry.handle,
  "browser-task": (message, _sender, reply) => {
    void browserTasks(message).then(reply, () => reply({ ok: false, error: "网页操作中断，请检查目标标签页后重试。" }));
  },
  "cross-video-tab": handleCrossVideoTab,
  "capture-visible-tab": handleCaptureVisibleTab,
  "side-panel-open-request": sidePanelController.handleOpenRequest,
  "side-panel-toggle-request": sidePanelController.handleToggleRequest,
  "side-panel-migrate-to-overlay": sidePanelController.handleMigrateToOverlay,
  "side-panel-query-state": sidePanelController.handleQueryState,
  "side-panel-tab-event": sidePanelController.handleTabEvent
} satisfies BackgroundMessageHandlers;

chrome.runtime.onInstalled.addListener(async (details) => {
  await runOnInstalled(details, {
    installReason: chrome.runtime.OnInstalledReason?.INSTALL ?? "install",
    getURL: (path) => chrome.runtime.getURL(path),
    createTab: (createProperties) => chrome.tabs.create(createProperties),
    logWarn,
    reapSessionRules: async () => {
      await reapAllBiliMediaSessionRules();
      await clearMossLiveWsAuthRule();
      await ensureIndexTranslateSessionRule();
      await syncLiveRoomContentScriptRegistration();
    },
    initializeSettingsStorage,
    autoActivateSearchPresets,
    migrateLegacyStorage: async () => {
      await clearLegacySessionData();
      await migrateLegacyLocalStorageToIdb();
    }
  });
  await sidePanelController.initialize();
  const installReason = chrome.runtime.OnInstalledReason?.INSTALL ?? "install";
  const updateReason = chrome.runtime.OnInstalledReason?.UPDATE ?? "update";
  if (details?.reason === installReason || details?.reason === updateReason) {
    installGeneralMenus(sidePanelController.isGeneralChatEnabled());
    await reinjectOpenSupportedTabs({
      queryTabs: async () =>
        typeof chrome.tabs?.query === "function" ? chrome.tabs.query({}) : [],
      isSupportedPage,
      probeContentScriptVersion,
      injectReaderContent,
      expectedVersion: EXPECTED_CONTENT_SCRIPT_VERSION,
      isBenignTabError: isTerminalTabError,
      logWarn
    });
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== "complete") return;
  const candidateUrl = changeInfo.url || tab.url;
  if (!candidateUrl) return;
  if (changeInfo.url && /^https:\/\/www\.(?:bilibili|youtube)\.com\//.test(candidateUrl)) {
    const reply = await sendMessageToTab(tabId, { type: "host-url-changed" }).catch(() => null);
    if (reply?.ok && reply.version === EXPECTED_CONTENT_SCRIPT_VERSION) return;
  }
  if (changeInfo.status === "loading" || tab.status === "loading") return;
  if (!isSupportedPage(candidateUrl)) return;

  try {
    const loadedVersion = await probeContentScriptVersion(tabId);
    if (loadedVersion !== EXPECTED_CONTENT_SCRIPT_VERSION) {
      await injectReaderContent(tabId);
    }
  } catch (error) {
    if (!isBenignTabUnavailableError(error)) {
      logWarn("[BILISCRIPT] speculative reader content reinjection failed", error);
    }
  }
});

chrome.action.onClicked.addListener((tab) => {
  const tabUrl = resolveSidePanelTabUrl(tab);
  if (!isSupportedPage(tabUrl)) {
    void generalPanel.open(
      tab,
      !tabUrl || tabUrl === "about:blank" ? { provisional: true } : undefined
    );
    return;
  }
  if (sidePanelController.handleActionClick(tab)) {
    return;
  }
  void triggerReaderEntryInTab({
    mode: "enter",
    tabId: tab.id ?? 0,
    ...(tabUrl ? { url: tabUrl } : {})
  });
});

chrome.commands.onCommand.addListener((command, commandTab) => {
  if (command === OPEN_GENERAL_CHAT) {
    if (generalPanel.closeOpenSync(commandTab?.windowId)) {
      return;
    }
    void generalPanel.open(commandTab);
    return;
  }
  if (command === "toggle-player-subtitles") {
    void handleCommand(command, commandTab);
    return;
  }
  if (sidePanelController.handleCommand(command, commandTab) !== "fallback") {
    return;
  }
  if (command === "toggle-reader") {
    if (generalPanel.closeOpenSync(commandTab?.windowId)) {
      return;
    }
    if (!isSupportedPage(resolveSidePanelTabUrl(commandTab))) {
      void (async () => {
        if (await generalPanel.closeOpenAsync(commandTab)) {
          return;
        }
        await handleCommand(command, commandTab);
      })();
      return;
    }
  }
  void handleCommand(command, commandTab);
});

chrome.contextMenus?.onClicked.addListener(generalPanel.onMenu);
chrome.windows?.onRemoved?.addListener(generalPanel.close);
chrome.permissions?.onRemoved?.addListener(({ origins }) => {
  if (origins?.includes(ALL_URLS_MATCH_PATTERN)) void revokeGeneralSharing();
});

chrome.tabs.onCreated.addListener((tab) => {
  sidePanelController.handleTabCreated(tab);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  sidePanelController.handleTabUpdated(tabId, changeInfo, tab);
  if (changeInfo.url && !tab.incognito) void updateGeneralTab(tab);
  if (changeInfo.status !== "loading" && !changeInfo.url) return;
  void clearUnsupportedPageFeedback(tabId);
});

chrome.tabs.onRemoved.addListener((tabId, info) => {
  batchRetry.clear(tabId);
  generalPanel.onTabRemoved(tabId, info?.windowId);
  sidePanelController.handleTabRemoved(tabId);
  void (async () => {
    if (await hasOpenSupportedTabs()) {
      return;
    }
    if (!(await hasOffscreenDocument())) {
      return;
    }
    await Promise.resolve(
      chrome.runtime.sendMessage({ type: "offscreen-bilibili-tabs-empty" })
    ).catch(() => {});
  })().catch(() => {});
});

const FOREIGN_SENDER_REJECTION_MESSAGE = "拒绝来自非本扩展的消息";

function isSameExtensionSender(sender: MessageSender | undefined): boolean {
  const runtimeId = chrome.runtime?.id;
  if (!runtimeId) {
    return true;
  }
  return sender?.id === runtimeId;
}

const captionPorts = new Set<chrome.runtime.Port>();
chrome.runtime.onConnect.addListener((port) => {
  if (!isSameExtensionSender(port.sender)) {
    port.disconnect?.();
    return;
  }
  if (port.name === READING_FONT_PROGRESS_PORT) {
    readingFontProgressPorts.add(port);
    port.onDisconnect.addListener(() => readingFontProgressPorts.delete(port));
    return;
  }
  if (port.name === LIVE_CAPTION_PORT) {
    captionPorts.add(port);
    port.onDisconnect.addListener(() => captionPorts.delete(port));
    return;
  }
  if (attachChatSpeechPort(port) || attachTtsPort(port)) {
    return;
  }
  if (generalPanel.attach(port) || sidePanelController.attachPort(port)) {
    return;
  }
  hostPermissionHandlers.attachKeepalivePort(port);
});

const syncVideoCacheQuotaFromSettings = (): void => {
  void resolveVideoCacheMaxBytes()
    .then((bytes) => defaultSubtitleIdbStore.syncVideoCacheMaxBytes(bytes))
    .catch(() => {});
};

watchStorageKeys(
  (changes) => {
    if ("enableAgentBridge" in changes) {
      const broadcast: AgentBridgeEnabledChangedBroadcast = {
        type: "agent-bridge-enabled-changed",
        enabled: changes.enableAgentBridge?.newValue === true
      };
      void Promise.resolve(chrome.runtime.sendMessage(broadcast)).catch(() => {});
    }
    void agentBridge.sync();
  },
  { sync: ["enableAgentBridge", "agentBridgeUrl"], local: [AGENT_BRIDGE_TOKEN_STORAGE_KEY] }
);
watchStorageKeys((changes) => {
  void resetChangedAiCooldowns(changes);
  void resetChangedSearchHealth(changes);
}, { sync: [SEARCH_PROVIDERS_STORAGE], local: [AI_PROVIDER_KEYS_STORAGE, SEARCH_PROVIDER_KEYS_STORAGE] });
watchStorageKeys(syncVideoCacheQuotaFromSettings, { sync: ["videoCacheMaxMb"] });
watchStorageKeys(changes => {
  const mode = normalizeGeneralChatMode(changes.generalChatMode?.newValue);
  sidePanelController.setGeneralChatMode(mode);
  updateGeneralMenus(mode !== "off");
}, { sync: ["generalChatMode"] });
if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") && chrome.sidePanel) {
  void Promise.resolve(chrome.runtime.sendMessage({ type: SIDE_PANEL_RECONNECT })).catch(() => {});
  chrome.sidePanel.onClosed?.addListener((info) => {
    if (info.tabId === undefined || info.path.startsWith(GENERAL_PANEL_PATH)) {
      void generalPanel.checkClosed(info.windowId, info.tabId).catch(() => {});
      return;
    }
    sidePanelController.handlePanelClosed(info);
  });
}
watchStorageKeys(
  (changes) => {
    if ("readerSplitLayout" in changes) {
      sidePanelController.setModeEnabled(changes.readerSplitLayout?.newValue === true);
    }
  },
  { sync: ["readerSplitLayout"] }
);
attachLiveRoomPermissionListeners(() => {
  void agentBridge.sync();
  if (!captionPorts.size) return;
  void syncLiveRoomContentScriptRegistration().then(({ granted }) => {
    if (granted) return;
    for (const port of captionPorts) safePostMessage(port, { kind: "revoked" });
  });
});
chrome.runtime.onStartup.addListener(() => {
  handleSubtitleCache({ type: "subtitle-cache", op: "asr-recovery", request: { action: "list" } }, {}, () => {});
  void maintainDiagnosticLog().catch(() => {});
  void ytTempTab.reapZombieTabs();
  void agentBridge.sync();
  void syncLiveRoomContentScriptRegistration();
  void sidePanelController.initialize();
  syncVideoCacheQuotaFromSettings();
  void ensureIndexTranslateSessionRule().catch((error) => {
    logWarn("[BILISCRIPT] ensureIndexTranslateSessionRule onStartup failed", error);
  });
  void migrateLegacyLocalStorageToIdb().catch((error) => {
    logWarn("[BILISCRIPT] legacy storage migration onStartup failed", error);
  });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === DIAGNOSTIC_EXPIRY_ALARM) void maintainDiagnosticLog().catch(() => {});
  if (alarm.name === AGENT_BRIDGE_ALARM) void agentBridge.sync();
});
void ytTempTab.reapZombieTabs();
void agentBridge.sync();
void syncLiveRoomContentScriptRegistration();
void sidePanelController.initialize();
syncVideoCacheQuotaFromSettings();
void migrateLegacyLocalStorageToIdb().catch((error) => {
  logWarn("[BILISCRIPT] legacy storage migration on cold start failed", error);
});

registerDebugLogGate();

watchStorageKeys((changes) => {
  void Promise.resolve(
    chrome.runtime.sendMessage({
      type: "debug-log-gate-changed",
      enabled: Boolean(changes.enableDebugLogs?.newValue)
    })
  ).catch(() => {});
}, { sync: ["enableDebugLogs"] });

const messageRouter = createMessageRouter({
  handlers: messageHandlerTable,
  senders: { offscreen: isOffscreenDocumentSender },
  rejectionMessage: OFFSCREEN_SENDER_REJECTION_MESSAGE
});

chrome.runtime.onMessage.addListener((rawMessage, rawSender, sendResponse) => {
  if (!isSameExtensionSender(rawSender)) {
    sendResponse({ ok: false, error: FOREIGN_SENDER_REJECTION_MESSAGE });
    return false;
  }
  return generalPanel.handleMessage(rawMessage, rawSender, sendResponse)
    ?? messageRouter(rawMessage, rawSender, sendResponse);
});

async function initializeSettingsStorage() {
  const syncCurrent = await chrome.storage.sync.get(SYNC_SETTINGS_READ_DEFAULTS);
  applyPlayerAiQuickActionDefaultOnMigration(syncCurrent);
  applySubtitleTranslateDefaultMigration(syncCurrent);
  applyNoteIncludeDateMigration(syncCurrent);
  await writeSnapshotKeys(stripUnsupportedRuntimeSettingsPatch(mergeSettingsWithDefaults(syncCurrent)));
}

async function autoActivateSearchPresets(): Promise<void> {
  const settings = await getSettingsSnapshot();
  const { providers } = await getProviderStoreSnapshot("search");
  const plan = planSearchPresetsAutoActivation(settings, providers);
  if (plan.providersToAdd.length > 0) {
    await saveSearchProvidersWithInvalidate([...providers, ...plan.providersToAdd]);
  }
  if (plan.activeSearchProviderId !== undefined) {
    await writeSnapshotKeys({ activeSearchProviderId: plan.activeSearchProviderId });
  }
  if (plan.shouldWriteFlag) {
    await writeSnapshotKeys({ searchPresetsAutoActivated: true });
  }
}
