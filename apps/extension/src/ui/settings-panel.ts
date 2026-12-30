import { AI_PROVIDERS_STORAGE, AI_PROVIDER_MODELS_LOCAL_KEY } from "../core/ai-provider-store.js";
import { ASR_PROVIDERS_STORAGE } from "../asr/asr-provider-store.js";
import type { KnownSettingKey, Settings } from "@biliscript/core/settings/defaults";
import { LIVE_PROVIDERS_STORAGE } from "../live/live-provider-store.js";
import { SEARCH_PROVIDERS_STORAGE } from "../search/search-provider-store.js";
import type { OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
import { getSettings } from "../core/runtime.js";
import { bindReadingFontSettings } from "./settings/reading-font.js";
import { normalizeSettingField } from "@biliscript/core/settings/schema";
import { isReaderViewOpen, state } from "@biliscript/reader/state/page-state";
import type { LiveSettingsTarget } from "../live/fullscreen-live-overlay.js";
import {
  LIVE_VOICE_FALLBACK_NOTICE_TEXT,
  takeLiveVoiceFallbackNotice
} from "../live/live-voice-fallback-notice.js";
import {
  isChatDisplaySliderAvailable,
  watchChatDisplaySettings
} from "../reader/chat/display-settings.js";
import {
  applyReadingViewPresentation,
  hydrateReaderStateFromSettings
} from "../reader/presentation.js";
import { hasReaderSettingsOverlayOpen, openReaderSettingsMode, stepBackReaderSettings } from "../reader/settings-mode.js";
import { registerSettingsMigrationHooks } from "../reader/window/side-panel-migration.js";
import { peekAsrSetupResumeToken } from "../reader/setup-resume.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  activeById,
  getActiveReaderDocument,
  isReaderDetached,
  requestDetachedModeSwitch,
} from "@biliscript/reader/shared/active-host";
import { pinOpenerRealmWrappers } from "../reader/window/detached.js";
import { setInnerHtmlPreservingOpenerRealm } from "@biliscript/reader/shared/cross-doc";
import { ensureReaderSettingsStyles, whenReaderSettingsStylesReady } from "../shared/style-injector.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { readLiveCredentialReady, watchLiveCredentialReady } from "../shared/live-credential-ready.js";
import { closeAgentBridgeInstallDialog } from "./agent-bridge-install-dialog.js";
import { closeAgentBridgePairDialog } from "./agent-bridge-pair-dialog.js";
import {
  bindAgentBridgeSettings,
  type AgentBridgeSettingsController,
  type AgentBridgeSettingsState
} from "./agent-bridge-settings.js";
import {
  bindAgentMcpSettings,
  type AgentMcpSettingsController
} from "./agent-mcp-settings.js";
import {
  bindLiveRoomPermissionSettings,
  type LiveRoomPermissionSettingsController
} from "./live-room-permission-settings.js";
import {
  mountOfflineAsrModelPanel,
  type OfflineAsrModelPanelController
} from "./offline-asr-model-panel.js";
import { isFirefoxRuntime } from "../shared/runtime-capabilities.js";
import { mountTtsPanel } from "../tts/panel.js";
import { mountOcrModelPanel } from "../ocr/model-panel.js";
import {
  createProviderSettingsHost,
  type ProviderSettingsHost,
  type ProviderSummarySnapshot
} from "./provider-settings-host.js";
import { buildSettingsHtml } from "./settings-panel-html.js";
import { animateNavFadeIn } from "@biliscript/reader/ui/nav-motion";
import {
  collectElements,
  resolveSettingsCapabilities,
  setStatus,
  type SettingsCapabilities,
  type SettingsElements
} from "./settings/elements.js";
import {
  bindModelSelectEvents,
  refreshSiliconFlowTranslateKeyStatus,
  renderAiModelSelects,
  type ModelSelectsController
} from "./settings/model-selects.js";
import {
  SILICONFLOW_TRANSLATE_PROVIDER_ID,
  hasSavedSiliconFlowAsrKey
} from "../ai/subtitle-translate-config.js";
import {
  bindDataRetentionSettings,
  type DataRetentionSettingsController
} from "./settings/data-retention-settings.js";
import {
  bindConfigBackupSettings,
  type ConfigBackupSettingsController
} from "./settings/config-backup-settings.js";
import {
  bindShortcutsSettings,
  type ShortcutsSettingsController
} from "./settings/shortcuts-settings.js";
import {
  bindSettingsCollapsibles,
  type SettingsCollapsibleId,
  type SettingsCollapsiblesController
} from "./settings/collapsibles.js";
import {
  bindAboutSettings,
  type AboutSettingsController
} from "./settings/about-settings.js";
import {
  bindSlashSkillsSettings,
  type SlashSkillsSettingsController
} from "./settings/slash-skills-settings.js";
import {
  bindPersonalMemorySettings,
  type PersonalMemorySettingsController
} from "./settings/personal-memory-settings.js";
import { CUSTOM_SLASH_SKILLS_STORAGE_KEY } from "../chat/slash-skills.js";
import {
  createSettingsNavigator,
  resolveSettingsSubpageId,
  resolveSettingsUiTarget,
  resolveSubtitleRecognitionSubtitle,
  resolveSystemHubSubtitle
} from "./settings/navigation.js";
import {
  WATCHED_SCALAR_SYNC_KEYS,
  applyChatDisplayPatch,
  applyScalarStorageChanges,
  bindScalarSettings,
  disposeScalarBindings,
  hydrateScalarSettings,
  saveSettingField,
  syncBrowserSidePanelAvailability,
  syncSegmentedControlsLayout,
  syncPlayerLiveQuickActionAvailability,
  syncPlayerQuickPromptVisibility,
  type ScalarBindingRuntimeHooks
} from "./settings/scalar-engine.js";
import {
  createSetupFlows,
  ensureDownloadsPermissionForNoteSettings,
  loadAiProviders,
  resumeAsrSubtitleFetchAfterSetup,
  type AiSetupSession,
  type AiSetupTarget
} from "./settings/setup-flows.js";
import { syncAllSummaries } from "./settings/summaries.js";

ensureReaderSettingsStyles();

const AI_MODEL_EXTERNAL_SYNC_KEYS = [
  "defaultModel",
  "defaultAiModel",
  "subtitleTranslateProviderId",
  "subtitleTranslateModel",
  AI_PROVIDERS_STORAGE
] as const;

interface MountedSettingsHost {
  readonly host: HTMLElement;
  readonly elements: SettingsElements;
  capabilities: SettingsCapabilities;
  settings: Settings | null;
  agentBridge?: AgentBridgeSettingsController;
  agentMcp?: AgentMcpSettingsController;
  liveRoomPermission?: LiveRoomPermissionSettingsController;
  offlineAsrModel?: OfflineAsrModelPanelController;
  ocrModel?: ReturnType<typeof mountOcrModelPanel>;
  tts?: ReturnType<typeof mountTtsPanel>;
  dataRetention?: DataRetentionSettingsController;
  configBackup?: ConfigBackupSettingsController;
  shortcuts?: ShortcutsSettingsController;
  slashSkills?: SlashSkillsSettingsController;
  personalMemories?: PersonalMemorySettingsController;
  modelSelects?: ModelSelectsController;
  collapsibles?: SettingsCollapsiblesController;
  aboutSettings?: AboutSettingsController;
  providerHost?: ProviderSettingsHost;
  lastProviderSnapshot?: ProviderSummarySnapshot;
  lastAgentBridgeState?: AgentBridgeSettingsState;
  unbindFloatingStatus?: (() => void);
  unwatchReadingFont?: () => void;
  unwatchStorageSync?: (() => void);
  unwatchChatDisplay?: (() => void);
  unwatchLiveCredentialReady?: (() => void);
}

function bindFloatingStatusVisibility(statusEl: HTMLElement): () => void {
  statusEl.dataset.floating = "1";
  const desc = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
  const sync = (): void => {
    const raw = desc?.get ? String(desc.get.call(statusEl) ?? "") : String(statusEl.textContent ?? "");
    statusEl.hidden = raw.trim().length === 0;
  };
  sync();
  const get = desc?.get;
  const set = desc?.set;
  if (!get || !set) {
    return () => {};
  }
  Object.defineProperty(statusEl, "textContent", {
    configurable: true,
    get() {
      return get.call(this);
    },
    set(value: string | null) {
      set.call(this, value);
      sync();
    }
  });
  return () => {
    try {
      Reflect.deleteProperty(statusEl, "textContent");
    } catch {}
  };
}

let mounted: MountedSettingsHost | null = null;
let renderSettingsPromise: Promise<void> | null = null;
let renderSettingsHost: HTMLElement | null = null;

function syncSummaries(ctx: MountedSettingsHost): void {
  syncAllSummaries(ctx.elements, {
    providerSnapshot: ctx.lastProviderSnapshot ?? null,
    agentBridgeState: ctx.lastAgentBridgeState ?? ctx.agentBridge?.getSummaryState() ?? null,
    shortcutsBindings: ctx.shortcuts?.getBindings() ?? null,
    capabilities: ctx.capabilities
  });
}

const collapsibleBySetting: Partial<Record<KnownSettingKey, SettingsCollapsibleId>> = {
  aiSystemPrompt: "system-prompt",
  subtitleTranslateGlossary: "subtitle-glossary",
  noteExportTemplate: "note-export-template"
};

function syncScalarSummary(ctx: MountedSettingsHost, key: KnownSettingKey): void {
  if (key === "enableAgentBridge") {
    syncSummaries(ctx);
    return;
  }
  const id = collapsibleBySetting[key];
  if (id) ctx.collapsibles?.syncStatuses(id);
}

const navigator = createSettingsNavigator({
  getMounted: () => mounted,
  ensureRendered: () => renderReaderSettingsPanel(),
  onAgentAddressClosed: (options) => mounted?.agentBridge?.onAddressViewClosed(options),
  onViewEntered: (view, previousView) => {
    const ctx = mounted;
    if (!ctx) return;
    const { elements } = ctx;
    if (view !== "shortcuts") {
      ctx.shortcuts?.cancelRecording({ restoreFocus: false });
    }
    if (view === "system") {
      if (!ctx.dataRetention) {
        ctx.dataRetention = bindDataRetentionSettings(elements, {
          syncSummaries: () => syncSummaries(ctx)
        });
        if (ctx.settings) ctx.dataRetention.sync(ctx.settings);
      } else {
        void ctx.dataRetention.refreshUsage();
      }
      ctx.configBackup ??= bindConfigBackupSettings(elements, {
        onImported: (result) => syncSettingsAndReaderFromStorage(ctx, result.settings),
        onImportRollback: () => syncSettingsAndReaderFromStorage(ctx)
      });
    }
    if ((view === "shortcuts" || view === "system") && !ctx.shortcuts) {
      ctx.shortcuts = bindShortcutsSettings(ctx.host, elements, {
        savePatch: saveSettingField,
        syncSummaries: () => syncSummaries(ctx)
      });
      if (ctx.settings) ctx.shortcuts.sync(ctx.settings);
      syncSummaries(ctx);
    } else if (view === "shortcuts" && ctx.shortcuts) {
      void ctx.shortcuts.refreshBrowserCommands();
    }
    if (view === "ai-prompt" && !ctx.slashSkills) {
      ctx.slashSkills = bindSlashSkillsSettings(elements, {
        onStatus: (message, isError) => setStatus(elements, message, isError),
        onChange: () => syncSummaries(ctx)
      });
      void ctx.slashSkills.load();
    }
    if (view === "ai-prompt" && !ctx.personalMemories) {
      ctx.personalMemories = bindPersonalMemorySettings(elements, {
        onStatus: (message, isError) => setStatus(elements, message, isError)
      });
      void ctx.personalMemories.load(ctx.settings?.personalMemories);
    }
    if (view === "about") {
      ctx.aboutSettings ??= bindAboutSettings(elements, {
        onStatus: (message, isError) => setStatus(elements, message, isError)
      });
    }
    if (view === "subtitle-recognition") {
      enterSubtitleRecognition();
    }
    if (view === "appearance") {
      syncSegmentedControlsLayout();
      if (ctx.capabilities.ttsAvailable && ctx.tts) {
        ctx.tts.refresh();
      }
    }
    if (view === "live" && ctx.capabilities.liveAvailable) {
      void syncLiveVoiceFallbackHint(elements, true);
    }
    if (ctx.capabilities.agentAvailable && (view === "system" || view === "agent" || view === "agent-address")) {
      ensureAgentBridge(ctx);
      if (view === "agent-address" && previousView !== view) {
        ctx.agentBridge?.prepareAddressView();
      }
      if (view === "agent") {
        if (!ctx.agentMcp) {
          ctx.agentMcp = bindAgentMcpSettings(elements, {
            onStatus: (text, isError) => setStatus(elements, text, isError)
          });
          ctx.agentMcp.setBridgeConnected(ctx.lastAgentBridgeState?.connected === true);
        } else {
          void ctx.agentMcp.refresh();
        }
      }
    }
  },
  openLinkedCredentialEditor: (target) => mounted?.providerHost?.openLinkedCredentialEditor(target)
});

const setupFlows = createSetupFlows({
  ensureRendered: () => renderReaderSettingsPanel(),
  getHost: () => mounted?.host ?? null,
  getProviderHost: () => mounted?.providerHost ?? null,
  openView: (view) => navigator.focusSettingsView(view)
});

function setElementGated(el: HTMLElement | null | undefined, gated: boolean): void {
  if (!el) return;
  el.hidden = gated;
  if (gated) {
    el.setAttribute("aria-hidden", "true");
  } else {
    el.removeAttribute("aria-hidden");
  }
}

function applySiteSettingsGating(
  elements: SettingsElements,
  capabilities: SettingsCapabilities
): void {
  const { siteCaps, sidePanelAvailable, liveAvailable, asrAvailable, ocrAvailable, agentAvailable } = capabilities;
  const toggleRow = (input: HTMLElement) => input.closest<HTMLElement>(".biliscript-toggle-row");

  const sidePanelRow = toggleRow(elements.readerSplitLayout);
  setElementGated(sidePanelRow, !sidePanelAvailable);
  setElementGated(elements.generalChatMode.closest(".biliscript-set-row"), !sidePanelAvailable);
  if (sidePanelAvailable && isFirefoxRuntime() && !elements.readerSplitLayout.hasAttribute("aria-describedby")) {
    const label = sidePanelRow?.querySelector(".biliscript-toggle-text");
    if (label) {
      const hint = label.ownerDocument.createElement("small");
      hint.id = "biliscript-firefox-sidebar-hint";
      hint.className = "biliscript-set-hint";
      hint.style.display = "block";
      hint.textContent = "侧栏收起时，网页按钮会打开页内浮层。要打开侧栏，请点击工具栏中的 BiliScript 图标。";
      label.appendChild(hint);
      elements.readerSplitLayout.setAttribute("aria-describedby", hint.id);
    }
  }
  if (!sidePanelAvailable) {
    setElementGated(elements.sidePanelOverlayOnlyHint, true);
    setElementGated(elements.autoOpenReaderSidePanelHint, true);
  } else {
    elements.sidePanelOverlayOnlyHint.removeAttribute("aria-hidden");
    elements.autoOpenReaderSidePanelHint.removeAttribute("aria-hidden");
  }
  syncBrowserSidePanelAvailability(elements, sidePanelAvailable);

  elements.subtitleRecognitionSubtitle.textContent = resolveSubtitleRecognitionSubtitle(capabilities);

  const subtitleRecognitionGated = !(asrAvailable || ocrAvailable);
  setElementGated(elements.openSubtitleRecognitionBtn, subtitleRecognitionGated);
  if (subtitleRecognitionGated) {
    elements.subpageSubtitleRecognition.hidden = true;
  }
  setElementGated(elements.openLiveSettingsBtn, !liveAvailable);
  if (!liveAvailable) {
    elements.subpageLive.hidden = true;
  }
  setElementGated(elements.ttsSettingsHost, !capabilities.ttsAvailable);

  setElementGated(elements.subtitleRecognitionStrategy, subtitleRecognitionGated);
  const asrAutoFallbackRow = elements.asrAutoFallback.closest<HTMLElement>(
    '[data-settings-item="asr-auto-fallback"]'
  );
  setElementGated(asrAutoFallbackRow, !asrAvailable);
  const ocrPriorityRow = elements.ocrEnabled.closest<HTMLElement>('[data-settings-item="ocr-priority"]');
  setElementGated(ocrPriorityRow, !ocrAvailable);
  setElementGated(elements.ocrHint, !ocrAvailable);
  setElementGated(elements.subtitleRecognitionAsrSection, !asrAvailable);
  setElementGated(elements.ocrPreferences, !ocrAvailable);
  setElementGated(elements.liveCaptionPreferences, !asrAvailable);
  setElementGated(elements.liveRoomPreferences, !asrAvailable || !liveAvailable);

  elements.systemHubSubtitle.textContent = resolveSystemHubSubtitle(capabilities);
  setElementGated(elements.openAgentSettingsBtn, !agentAvailable);
  if (!agentAvailable) {
    elements.subpageAgent.hidden = true;
    elements.agentBridgeAddressView.hidden = true;
  }
  navigator.syncCapabilities();

  const aiQuickActionRow = toggleRow(elements.enablePlayerAiQuickAction);
  const aiQuickActionGated = !siteCaps.supportsPlayerQuickAiButton;
  setElementGated(aiQuickActionRow, aiQuickActionGated);
  const aiActionModeRow = elements.playerAiActionMode.closest<HTMLElement>(".biliscript-set-row");
  const aiQuickPromptRow = elements.playerAiQuickPrompt.closest<HTMLElement>(".biliscript-set-row");
  if (aiQuickActionGated) {
    setElementGated(aiActionModeRow, true);
    setElementGated(aiQuickPromptRow ?? elements.playerAiQuickPrompt, true);
  } else {
    aiActionModeRow?.removeAttribute("aria-hidden");
    elements.playerAiQuickPrompt.removeAttribute("aria-hidden");
    syncPlayerQuickPromptVisibility(elements);
  }

  const liveQuickActionRow = toggleRow(elements.enablePlayerLiveQuickAction);
  setElementGated(liveQuickActionRow, !liveAvailable);
  if (!liveAvailable) {
    setElementGated(elements.enablePlayerLiveQuickActionHint, true);
  } else {
    elements.enablePlayerLiveQuickActionHint.removeAttribute("aria-hidden");
  }

  const extraRatesRow = toggleRow(elements.enableExtraPlaybackRates);
  setElementGated(extraRatesRow, !siteCaps.supportsExtraPlaybackRates);

  const watchLaterRemoveRow =
    toggleRow(elements.enableWatchLaterRemoveButton);
  setElementGated(watchLaterRemoveRow, !capabilities.watchLaterRemoveAvailable);

  const enhancedSubtitlesRow =
    toggleRow(elements.enableEnhancedPlayerSubtitles);
  setElementGated(enhancedSubtitlesRow, !siteCaps.supportsPlayerInterpretOverlay);
}

async function syncLiveVoiceFallbackHint(
  elements: SettingsElements,
  liveAvailable: boolean
): Promise<void> {
  if (!liveAvailable) {
    return;
  }
  const notice = await takeLiveVoiceFallbackNotice();
  const hint = elements.liveVoiceFallbackHint;
  hint.textContent = notice ? LIVE_VOICE_FALLBACK_NOTICE_TEXT : "";
  hint.hidden = !notice;
}

function createScalarHooks(ctx: MountedSettingsHost): ScalarBindingRuntimeHooks {
  return {
    onAgentBridgeSaved: () => {
      if (mounted !== ctx || !ctx.capabilities.agentAvailable) return;
      void ctx.agentBridge?.refresh();
    },
    onAsrAutoFallbackSaved: (val, elements) => {
      if (mounted !== ctx || !ctx.capabilities.asrAvailable) return;
      if (val === "always" && peekAsrSetupResumeToken() !== null) {
        void setupFlows.continueAsrSetupAfterToggleEnabled(elements);
      }
    },
    onDetachedWindowModeChanged: (mode, elements) => {
      if (isReaderDetached()) {
        try {
          void Promise.resolve(requestDetachedModeSwitch(mode))
            .then((switched) => {
              if (switched === false && mounted === ctx && ctx.host.isConnected) {
                setStatus(
                  elements,
                  "浏览器阻止了模式切换，已保留当前窗口；下次弹出时生效。",
                  true
                );
              }
            })
            .catch(() => {});
        } catch {
        }
      }
    },
    onDownloadsPermissionNeeded: (elements) =>
      ensureDownloadsPermissionForNoteSettings(
        elements,
        () => mounted === ctx && ctx.host.isConnected
      )
  };
}

async function loadPanelSettings(ctx: MountedSettingsHost): Promise<void> {
  const settings = await getSettings();
  if (mounted !== ctx) return;

  ctx.settings = settings;
  hydrateScalarSettings(ctx.elements, settings);
  ctx.collapsibles?.syncStatuses();
  ctx.dataRetention?.sync(settings);
  ctx.shortcuts?.sync(settings);
  if (ctx.capabilities.agentAvailable) {
    ctx.agentBridge?.sync(settings);
  }
  syncSummaries(ctx);

  await Promise.all([
    ctx.providerHost?.load(settings),
    ctx.slashSkills?.load(),
    ctx.personalMemories?.load(settings.personalMemories)
  ]);
  if (mounted !== ctx) return;
  if (ctx.capabilities.liveAvailable) {
    const liveReady = await readLiveCredentialReady();
    if (mounted !== ctx) return;
    syncPlayerLiveQuickActionAvailability(ctx.elements, liveReady);
  }
  await syncLiveVoiceFallbackHint(ctx.elements, ctx.capabilities.liveAvailable);
}

async function syncSettingsAndReaderFromStorage(
  ctx: MountedSettingsHost,
  settingsOverride?: Settings
): Promise<void> {
  const settings = settingsOverride ?? (await getSettings());
  if (mounted !== ctx) return;
  state.setSettings(settings);
  await loadPanelSettings(ctx);
  if (mounted !== ctx) return;
  if (isReaderViewOpen()) {
    hydrateReaderStateFromSettings(settings);
    applyReadingViewPresentation();
  }
}

function bindExternalSync(ctx: MountedSettingsHost): void {
  if (ctx.capabilities.liveAvailable) {
    ctx.unwatchLiveCredentialReady = watchLiveCredentialReady((ready) => {
      if (mounted !== ctx || !ctx.host.isConnected) return;
      syncPlayerLiveQuickActionAvailability(ctx.elements, ready);
    });
  }

  ctx.unwatchChatDisplay = watchChatDisplaySettings((patch) => {
    if (mounted !== ctx || !ctx.host.isConnected) return;
    applyChatDisplayPatch(ctx.elements, patch);
  });

  ctx.unwatchStorageSync = watchStorageKeys(
    (changes) => {
      if (mounted !== ctx || !ctx.host.isConnected) return;
      applyScalarStorageChanges(ctx.elements, changes, key => syncScalarSummary(ctx, key));
      if (ctx.settings) {
        for (const key of [
          "shortcuts",
          "chatHistoryMaxCount",
          "videoCacheMaxMb",
          "agentBridgeUrl",
          "enableAgentBridge",
          "liveCaptionPlatformId",
          "liveCaptionCloudConfirmedProviderId"
        ] as const) {
          if (changes[key]) {
            ctx.settings = { ...ctx.settings, [key]: normalizeSettingField(key, changes[key].newValue) };
          }
        }
      }
      ctx.dataRetention?.applyStorageChanges(changes);
      ctx.shortcuts?.applyStorageChanges(changes);
      ctx.slashSkills?.applyStorageChanges(changes);
      ctx.personalMemories?.applyStorageChanges(changes);
      if (changes.agentBridgeUrl && ctx.capabilities.agentAvailable) {
        ctx.agentBridge?.updateUrl(changes.agentBridgeUrl.newValue);
      }
      if (changes.enableAgentBridge && ctx.capabilities.agentAvailable) {
        void ctx.agentBridge?.refresh();
      }
      if (
        Boolean(changes[ASR_PROVIDERS_STORAGE]) ||
        Boolean(changes[SEARCH_PROVIDERS_STORAGE]) ||
        Boolean(changes[LIVE_PROVIDERS_STORAGE]) ||
        Boolean(changes.activeAsrProviderId)
      ) {
        void ctx.providerHost?.load();
      }
      if (changes.asrSiliconFlowPreBillingDismissed) {
        ctx.providerHost?.syncAsrBillingNotice({
          asrSiliconFlowPreBillingDismissed: changes.asrSiliconFlowPreBillingDismissed.newValue === true
        });
      }
      if (changes.liveCaptionPlatformId || changes.liveCaptionCloudConfirmedProviderId) {
        ctx.providerHost?.syncLiveCaptionPlatform({
          ...(changes.liveCaptionPlatformId
            ? {
                liveCaptionPlatformId: normalizeSettingField(
                  "liveCaptionPlatformId",
                  changes.liveCaptionPlatformId.newValue
                )
              }
            : {}),
          ...(changes.liveCaptionCloudConfirmedProviderId
            ? {
                liveCaptionCloudConfirmedProviderId: normalizeSettingField(
                  "liveCaptionCloudConfirmedProviderId",
                  changes.liveCaptionCloudConfirmedProviderId.newValue
                )
              }
            : {})
        });
      }
      if (
        AI_MODEL_EXTERNAL_SYNC_KEYS.some((key) => Boolean(changes[key])) ||
        Boolean(changes[AI_PROVIDER_MODELS_LOCAL_KEY])
      ) {
        void Promise.all([loadAiProviders(ctx.providerHost), getSettings()]).then(([providers, settings]) => {
          if (mounted !== ctx || !ctx.host.isConnected) return;
          renderAiModelSelects({
            elements: ctx.elements,
            providers,
            settings,
            syncSummaries: () => syncSummaries(ctx)
          });
        });
      }
      if (changes.shortcuts) syncSummaries(ctx);
    },
    {
      sync: [
        ...WATCHED_SCALAR_SYNC_KEYS,
        "chatHistoryMaxCount",
        "videoCacheMaxMb",
        "agentBridgeUrl",
        "shortcuts",
        ASR_PROVIDERS_STORAGE,
        "activeAsrProviderId",
        "asrSiliconFlowPreBillingDismissed",
        "asrSiliconFlowPaidConfirmed",
        "liveCaptionPlatformId",
        "liveCaptionCloudConfirmedProviderId",
        SEARCH_PROVIDERS_STORAGE,
        LIVE_PROVIDERS_STORAGE,
        ...AI_MODEL_EXTERNAL_SYNC_KEYS
      ],
      local: [AI_PROVIDER_MODELS_LOCAL_KEY, CUSTOM_SLASH_SKILLS_STORAGE_KEY]
    }
  );
}

function teardownMountedHost(): void {
  disposeScalarBindings();
  const prev = mounted;
  mounted = null;
  if (!prev) return;
  delete prev.host.dataset.biliscriptSettingsRendered;
  prev.unbindFloatingStatus?.();
  prev.unwatchReadingFont?.();
  prev.unwatchChatDisplay?.();
  prev.unwatchStorageSync?.();
  prev.unwatchLiveCredentialReady?.();
  for (const controller of [
    prev.tts, prev.agentBridge, prev.agentMcp, prev.liveRoomPermission, prev.offlineAsrModel, prev.ocrModel,
    prev.dataRetention, prev.configBackup, prev.shortcuts, prev.slashSkills, prev.personalMemories, prev.modelSelects,
    prev.collapsibles, prev.aboutSettings, prev.providerHost
  ]) {
    controller?.dispose();
  }
}

function ensureAgentBridge(ctx: MountedSettingsHost): void {
  if (ctx.agentBridge) {
    void ctx.agentBridge.refresh();
    return;
  }
  const { elements } = ctx;
  ctx.agentBridge = bindAgentBridgeSettings(
    elements,
    (text, isError) => setStatus(elements, text, isError),
    {
      onOpenAddress: () => {
        if (mounted !== ctx || !ctx.capabilities.agentAvailable) return;
        navigator.requestNavigateSettingsView("agent-address", {
          focusOnEnter: false,
          onAfterEnter: () => elements.agentBridgeUrl.focus({ preventScroll: true })
        });
      },
      onStateChange: (bridgeState) => {
        if (mounted !== ctx) return;
        ctx.lastAgentBridgeState = bridgeState;
        ctx.agentMcp?.setBridgeConnected(bridgeState.connected);
        syncSummaries(ctx);
      }
    }
  );
  if (ctx.settings) ctx.agentBridge.sync(ctx.settings);
}

function enterSubtitleRecognition(): void {
  const ctx = mounted;
  if (!ctx) return;
  const { capabilities, elements } = ctx;
  if (capabilities.asrAvailable) {
    if (capabilities.liveAvailable) {
      ctx.liveRoomPermission ??= bindLiveRoomPermissionSettings(
        elements,
        (text, isError) => setStatus(elements, text, isError)
      );
      void ctx.liveRoomPermission.refresh();
    }
    if (ctx.offlineAsrModel) {
      void ctx.offlineAsrModel.refresh();
    } else {
      ctx.offlineAsrModel = mountOfflineAsrModelPanel({
        container: elements.subtitleRecognitionAsrSection,
        onStatus: (text, isError) => setStatus(elements, text, isError)
      });
      void ctx.offlineAsrModel.refresh();
    }
  }
  if (capabilities.ocrAvailable) {
    if (ctx.ocrModel) {
      void ctx.ocrModel.refresh();
    } else {
      ctx.ocrModel = mountOcrModelPanel(elements.ocrModelHost);
    }
  }
}

function mountSettingsHost(host: HTMLElement): MountedSettingsHost {
  teardownMountedHost();

  const elements = collectElements(host);
  const capabilities = resolveSettingsCapabilities();
  const ctx: MountedSettingsHost = { host, elements, capabilities, settings: null };
  mounted = ctx;

  ctx.unbindFloatingStatus = bindFloatingStatusVisibility(elements.status);
  ctx.collapsibles = bindSettingsCollapsibles(elements);

  navigator.bindSettingsNavigation(host, elements);
  navigator.registerDirtyGuard({
    view: "agent-address",
    isDirty: () => ctx.agentBridge?.hasUnsavedChanges() ?? false,
    discard: () => ctx.agentBridge?.discardUnsavedChanges()
  });
  navigator.registerDirtyGuard({
    view: "subtitle",
    isDirty: () => ctx.modelSelects?.hasUnsavedChanges() ?? false,
    discard: () => ctx.modelSelects?.discardUnsavedChanges()
  });
  navigator.registerDirtyGuard({
    view: "agent",
    isDirty: () => ctx.agentMcp?.hasUnsavedChanges() ?? false,
    discard: () => ctx.agentMcp?.discardUnsavedChanges()
  });
  navigator.registerDirtyGuard({
    view: "ai-prompt",
    isDirty: () => ctx.slashSkills?.hasUnsavedChanges() ?? false,
    discard: () => ctx.slashSkills?.discardUnsavedChanges()
  });
  applySiteSettingsGating(elements, capabilities);
  if (capabilities.ttsAvailable) {
    ctx.tts = mountTtsPanel(elements.ttsSettingsHost);
  }
  if (!isChatDisplaySliderAvailable("speechVoiceVolume")) {
    elements.chatPreferencesHeading.textContent = "对话阅读";
    const speechVolumeRow = elements.speechVoiceVolume.closest<HTMLElement>(".biliscript-slider-row");
    if (speechVolumeRow) {
      speechVolumeRow.hidden = true;
    }
  }

  elements.backBtn?.addEventListener("click", (event) => {
    if (hasReaderSettingsOverlayOpen()) return;
    event.stopPropagation();
    stepBackReaderSettings();
  });

  const mountedFamilies: Array<"ai" | "live" | "asr" | "search"> = ["ai"];
  if (capabilities.liveAvailable) {
    mountedFamilies.push("live");
  }
  if (capabilities.asrAvailable) {
    mountedFamilies.push("asr");
  }
  mountedFamilies.push("search");

  ctx.providerHost = createProviderSettingsHost({
    host,
    mountedFamilies,
    onStatus: (message, isError) => setStatus(elements, message, isError),
    canRestoreConsumerEditor: () => !activeById(ids.readingSettingsPanel)?.hidden,
    onAiChanged: (providers, { settings: known }) => {
      if (mounted !== ctx) return;
      if (known) {
        renderAiModelSelects({
          elements,
          providers,
          settings: known,
          syncSummaries: () => syncSummaries(ctx)
        });
        return;
      }
      void getSettings().then((s) => {
        if (mounted !== ctx) return;
        renderAiModelSelects({
          elements,
          providers,
          settings: s,
          syncSummaries: () => syncSummaries(ctx)
        });
      });
    },
    onSummaryChange: (snapshot) => {
      if (mounted !== ctx) return;
      ctx.lastProviderSnapshot = snapshot;
      syncSummaries(ctx);
      if (ctx.capabilities.liveAvailable) {
        void readLiveCredentialReady().then((ready) => {
          if (mounted !== ctx || !ctx.host.isConnected) return;
          syncPlayerLiveQuickActionAvailability(ctx.elements, ready);
        });
      }
      if (elements.subtitleTranslateSource?.value === SILICONFLOW_TRANSLATE_PROVIDER_ID) {
        void refreshSiliconFlowTranslateKeyStatus(elements, hasSavedSiliconFlowAsrKey(snapshot.asrProviders));
      }
    }
  });

  ctx.modelSelects = bindModelSelectEvents(elements, {
    savePatch: saveSettingField,
    loadAiProviders: () => loadAiProviders(ctx.providerHost),
    syncSummaries: () => syncSummaries(ctx),
    setStatus
  });

  bindScalarSettings(elements, {
    syncSummary: key => syncScalarSummary(ctx, key),
    reloadSettings: () => loadPanelSettings(ctx),
    hooks: createScalarHooks(ctx)
  });

  ctx.unwatchReadingFont = bindReadingFontSettings(elements);
  bindExternalSync(ctx);
  registerSettingsMigrationHooks({
    getActiveSection: resolveCurrentSettingsSection
  });

  return ctx;
}

export function renderReaderSettingsPanel(): Promise<void> {
  const host = activeById(ids.readingSettingsHost);
  if (!host) {
    return Promise.resolve();
  }
  if (renderSettingsPromise && renderSettingsHost === host) {
    return renderSettingsPromise;
  }
  if (mounted?.host === host && host.contains(mounted.elements.status)) {
    mounted.capabilities = resolveSettingsCapabilities();
    applySiteSettingsGating(mounted.elements, mounted.capabilities);
    return loadPanelSettings(mounted);
  }
  renderSettingsHost = host;
  const promise = whenReaderSettingsStylesReady().then(async () => {
    if (!host.isConnected || renderSettingsPromise !== promise || activeById(ids.readingSettingsHost) !== host) {
      return;
    }
    const shouldRestoreBackFocus = getActiveReaderDocument().activeElement?.id === ids.readingSettingsBackBtn;
    const wrappedSettingsNodes = setInnerHtmlPreservingOpenerRealm(host, buildSettingsHtml());
    pinOpenerRealmWrappers(wrappedSettingsNodes);
    const ctx = mountSettingsHost(host);
    if (shouldRestoreBackFocus) {
      activeById(ids.readingSettingsBackBtn)?.focus({ preventScroll: true });
    }
    host.dataset.biliscriptSettingsRendered = "1";
    const settingsPanel = activeById(ids.readingSettingsPanel);
    if (settingsPanel && !settingsPanel.hidden) {
      const visibleView = host.querySelector<HTMLElement>(".biliscript-settings-view:not([hidden])");
      animateNavFadeIn(visibleView, 140);
    }
    await loadPanelSettings(ctx);
    if (mounted === ctx) {
      navigator.flushPendingTarget();
      syncSegmentedControlsLayout();
    }
  }).finally(() => {
    if (renderSettingsPromise === promise) {
      renderSettingsPromise = null;
      renderSettingsHost = null;
    }
  });
  renderSettingsPromise = promise;
  return promise;
}

export function disposeReaderSettingsPanel(): void {
  registerSettingsMigrationHooks(null);
  navigator.dispose();
  teardownMountedHost();
  closeAgentBridgeInstallDialog();
  closeAgentBridgePairDialog();
  renderSettingsPromise = null;
  renderSettingsHost = null;
}

function resolveCurrentSettingsSection(): string {
  return navigator.getActiveSettingsView();
}

export async function openSettingsSection(section?: string): Promise<void> {
  ensureReaderSettingsStyles();
  openReaderSettingsMode();
  await renderReaderSettingsPanel();
  const normalized = String(section || "").trim().toLowerCase();
  if (!normalized || normalized === "root") {
    navigator.navigateSettingsView("root", { focusOnEnter: false, animate: false });
    return;
  }
  const subpage = resolveSettingsSubpageId(normalized);
  if (subpage) {
    navigator.focusSettingsView(subpage);
    return;
  }
  const target = resolveSettingsUiTarget(normalized);
  if (target) {
    await navigator.openSettingsTarget(target);
  }
}

export function openLiveSettings(target: LiveSettingsTarget): Promise<void> {
  if (!resolveSettingsCapabilities().liveAvailable) {
    return Promise.resolve();
  }
  return navigator.openSettingsTarget(target);
}

export function openAsrSettings(): Promise<void> {
  if (!resolveSettingsCapabilities().asrAvailable) {
    return Promise.resolve();
  }
  return navigator.openSettingsTarget("asr-settings");
}

export function openAppearanceSettings(): Promise<void> {
  return navigator.openSettingsTarget("appearance");
}

export function openTtsSettings(): Promise<void> {
  if (!resolveSettingsCapabilities().ttsAvailable) {
    return Promise.resolve();
  }
  return navigator.openSettingsTarget("tts");
}

export function openNoteExportSettings(): Promise<void> {
  return navigator.openSettingsTarget("note-export");
}

export function openShortcutsSettings(): Promise<void> {
  return navigator.openSettingsTarget("shortcuts");
}

export function openAgentSettings(): Promise<void> {
  if (!resolveSettingsCapabilities().agentAvailable) {
    return Promise.resolve();
  }
  return navigator.openSettingsTarget("agent");
}

export function openAgentAddressSettings(): Promise<void> {
  if (!resolveSettingsCapabilities().agentAvailable) {
    return Promise.resolve();
  }
  return navigator.openSettingsTarget("agent-address");
}

export function openAboutSettings(): Promise<void> {
  return navigator.openSettingsTarget("about");
}

export { resumeAsrSubtitleFetchAfterSetup, type AiSetupSession, type AiSetupTarget };

export function openReaderAiSetup(
  errorClass: OverviewSetupErrorClass,
  session: AiSetupSession,
  target: AiSetupTarget = {}
): Promise<void> {
  return setupFlows.openReaderAiSetup(errorClass, session, target);
}

export function openReaderAsrSetup(): Promise<void> {
  if (!resolveSettingsCapabilities().asrAvailable) {
    return Promise.resolve();
  }
  return setupFlows.openReaderAsrSetup();
}

export function resolveEditableAiProviderId(): Promise<string> {
  return setupFlows.resolveEditableAiProviderId();
}
