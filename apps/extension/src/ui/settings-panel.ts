import { AI_PROVIDERS_STORAGE, AI_PROVIDER_MODELS_LOCAL_KEY } from "../core/ai-provider-store.js";
import { ASR_PROVIDERS_STORAGE } from "../asr/asr-provider-store.js";
import type { Settings } from "@biliscript/core/settings/defaults";
import { LIVE_PROVIDERS_STORAGE } from "../live/live-provider-store.js";
import { SEARCH_PROVIDERS_STORAGE } from "../search/search-provider-store.js";
import type { OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
import { getSettings } from "../core/runtime.js";
import { normalizeSettingField } from "../core/settings-store.js";
import { state } from "@biliscript/reader/core/state";
import type { LiveSettingsTarget } from "../live/fullscreen-live-overlay.js";
import {
  LIVE_VOICE_FALLBACK_NOTICE_TEXT,
  takeLiveVoiceFallbackNotice
} from "../live/live-voice-fallback-notice.js";
import {
  isChatDisplaySliderAvailable,
  watchChatDisplaySettings
} from "../reader/chat-display-settings.js";
import {
  applyReadingViewPresentation,
  hydrateReaderStateFromSettings
} from "../reader/presentation.js";
import { hasReaderSettingsOverlayOpen, openReaderSettingsMode, stepBackReaderSettings } from "../reader/settings-mode.js";
import { registerSettingsMigrationHooks } from "../reader/side-panel-migration.js";
import { peekAsrSetupResumeToken } from "../reader/setup-resume.js";
import { ids, isReaderViewOpen } from "@biliscript/reader/reader/state";
import {
  activeById,
  getActiveReaderDocument,
  isReaderDetached,
  requestDetachedModeSwitch,
} from "@biliscript/reader/shared/active-host";
import { pinOpenerRealmWrappers } from "../reader/detached-window.js";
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
import { supportsBuiltinOfflineAsr } from "../shared/runtime-capabilities.js";
import {
  createProviderSettingsHost,
  type ProviderSettingsHost,
  type ProviderSummarySnapshot
} from "./provider-settings-host.js";
import { buildSettingsHtml } from "./settings-panel-html.js";
import { animateNavFadeIn } from "@biliscript/reader/ui/nav-motion";
import {
  applySectionContainment,
  collectElements,
  resolveSettingsCapabilities,
  setStatus,
  type SettingsCapabilities,
  type SettingsElements
} from "./settings/elements.js";
import {
  bindModelSelectEvents,
  refreshSiliconFlowTranslateKeyStatus,
  renderAiModelSelects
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
import { CUSTOM_SLASH_SKILLS_STORAGE_KEY } from "../chat/slash-skills.js";
import {
  createSettingsNavigator,
  resolveSettingsSubpageId,
  resolveSettingsUiTarget,
  resolveSystemHubSubtitle,
  resolveSystemHubTitle,
  resolveVoiceSearchLiveSegment,
  resolveVoiceSearchLiveSubtitle,
  resolveVoiceSearchLiveTitle,
  type VoiceSearchLiveSegment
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
  agentBridge: AgentBridgeSettingsController | null;
  agentMcp: AgentMcpSettingsController | null;
  liveRoomPermission: LiveRoomPermissionSettingsController | null;
  offlineAsrModel: OfflineAsrModelPanelController | null;
  dataRetention: DataRetentionSettingsController | null;
  configBackup: ConfigBackupSettingsController | null;
  shortcuts: ShortcutsSettingsController | null;
  slashSkills: SlashSkillsSettingsController | null;
  collapsibles: SettingsCollapsiblesController | null;
  aboutSettings: AboutSettingsController | null;
  providerHost: ProviderSettingsHost | null;
  lastProviderSnapshot: ProviderSummarySnapshot | null;
  lastAgentBridgeState: AgentBridgeSettingsState | null;
  unwatchStorageSync: (() => void) | null;
  unwatchChatDisplay: (() => void) | null;
  unwatchLiveCredentialReady: (() => void) | null;
}

let mounted: MountedSettingsHost | null = null;
let renderSettingsPromise: Promise<void> | null = null;
let renderSettingsHost: HTMLElement | null = null;

function syncSummaries(ctx: MountedSettingsHost): void {
  syncAllSummaries(ctx.elements, {
    providerSnapshot: ctx.lastProviderSnapshot,
    agentBridgeState: ctx.lastAgentBridgeState ?? ctx.agentBridge?.getSummaryState() ?? null,
    shortcutsBindings: ctx.shortcuts?.getBindings() ?? null,
    capabilities: ctx.capabilities
  });
  ctx.collapsibles?.syncStatuses();
}

const navigator = createSettingsNavigator({
  getMounted: () => mounted,
  ensureRendered: () => renderReaderSettingsPanel(),
  onAgentAddressClosed: (options) => mounted?.agentBridge?.onAddressViewClosed(options),
  onViewEntered: (view, context) => {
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
    }
    if (view === "ai-prompt" && !ctx.slashSkills) {
      ctx.slashSkills = bindSlashSkillsSettings(elements, {
        onStatus: (message, isError) => setStatus(elements, message, isError),
        onChange: () => syncSummaries(ctx)
      });
      void ctx.slashSkills.load();
    }
    if (view === "about") {
      ctx.aboutSettings ??= bindAboutSettings(elements, {
        onStatus: (message, isError) => setStatus(elements, message, isError)
      });
    }
    if (view === "voice-search-live" && context?.segment) {
      enterVoiceSearchLiveSegment(context.segment);
    }
    if (ctx.capabilities.agentAvailable && (view === "system" || view === "agent" || view === "agent-address")) {
      ensureAgentBridge(ctx);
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
  onVoiceSearchLiveSegmentEntered: enterVoiceSearchLiveSegment,
  openLinkedCredentialEditor: (target) => mounted?.providerHost?.openLinkedCredentialEditor(target)
});

const setupFlows = createSetupFlows({
  ensureRendered: () => renderReaderSettingsPanel(),
  getHost: () => mounted?.host ?? null,
  getProviderHost: () => mounted?.providerHost ?? null,
  openView: (view, options) => navigator.focusSettingsView(view, options)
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
  const { siteCaps, sidePanelAvailable, liveAvailable, asrAvailable, agentAvailable } = capabilities;

  const sidePanelRow = elements.readerSplitLayout.closest<HTMLElement>(".biliscript-toggle-row");
  setElementGated(sidePanelRow, !sidePanelAvailable);
  if (!sidePanelAvailable) {
    setElementGated(elements.sidePanelOverlayOnlyHint, true);
    setElementGated(elements.autoOpenReaderSidePanelHint, true);
  } else {
    elements.sidePanelOverlayOnlyHint.removeAttribute("aria-hidden");
    elements.autoOpenReaderSidePanelHint.removeAttribute("aria-hidden");
  }
  syncBrowserSidePanelAvailability(elements, sidePanelAvailable);

  const voiceSearchLiveTitle = resolveVoiceSearchLiveTitle(capabilities);
  elements.voiceSearchLiveLabel.textContent = voiceSearchLiveTitle;
  elements.voiceSearchLiveSubtitle.textContent = resolveVoiceSearchLiveSubtitle(capabilities);
  elements.voiceSearchLiveTabs.setAttribute("aria-label", voiceSearchLiveTitle);

  setElementGated(elements.voiceSearchLiveTabLive, !liveAvailable);
  if (!liveAvailable) {
    elements.voiceSearchLivePanelLive.hidden = true;
  }

  setElementGated(elements.voiceSearchLiveTabAsr, !asrAvailable);
  if (!asrAvailable) {
    elements.voiceSearchLivePanelAsr.hidden = true;
  }

  elements.systemHubLabel.textContent = resolveSystemHubTitle(capabilities);
  elements.systemHubSubtitle.textContent = resolveSystemHubSubtitle(capabilities);
  setElementGated(elements.openAgentSettingsBtn, !agentAvailable);
  if (!agentAvailable) {
    elements.subpageAgent.hidden = true;
    elements.agentBridgeAddressView.hidden = true;
  }
  navigator.syncCapabilities(capabilities);

  const aiQuickActionRow = elements.enablePlayerAiQuickAction.closest<HTMLElement>(".biliscript-toggle-row");
  const aiQuickActionGated = !siteCaps.supportsPlayerQuickAiButton;
  setElementGated(aiQuickActionRow, aiQuickActionGated);
  const aiActionModeRow = elements.playerAiActionMode.closest<HTMLElement>(".biliscript-set-row");
  if (aiQuickActionGated) {
    setElementGated(aiActionModeRow, true);
    setElementGated(elements.playerAiQuickPrompt, true);
  } else {
    aiActionModeRow?.removeAttribute("aria-hidden");
    elements.playerAiQuickPrompt.removeAttribute("aria-hidden");
    syncPlayerQuickPromptVisibility(elements);
  }

  const liveQuickActionRow = elements.enablePlayerLiveQuickAction.closest<HTMLElement>(".biliscript-toggle-row");
  setElementGated(liveQuickActionRow, !liveAvailable);
  if (!liveAvailable) {
    setElementGated(elements.enablePlayerLiveQuickActionHint, true);
  } else {
    elements.enablePlayerLiveQuickActionHint.removeAttribute("aria-hidden");
  }

  const extraRatesRow = elements.enableExtraPlaybackRates.closest<HTMLElement>(".biliscript-toggle-row");
  setElementGated(extraRatesRow, !siteCaps.supportsExtraPlaybackRates);

  const watchLaterRemoveRow =
    elements.enableWatchLaterRemoveButton.closest<HTMLElement>(".biliscript-toggle-row");
  setElementGated(watchLaterRemoveRow, !capabilities.watchLaterRemoveAvailable);

  const enhancedSubtitlesRow =
    elements.enableEnhancedPlayerSubtitles.closest<HTMLElement>(".biliscript-toggle-row");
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
  ctx.dataRetention?.sync(settings);
  ctx.shortcuts?.sync(settings);
  if (ctx.capabilities.agentAvailable) {
    ctx.agentBridge?.sync(settings);
  }
  syncSummaries(ctx);

  await Promise.all([
    ctx.providerHost?.load(settings),
    ctx.slashSkills?.load()
  ]);
  if (mounted !== ctx) return;
  if (ctx.capabilities.liveAvailable) {
    const liveReady = await readLiveCredentialReady();
    if (mounted !== ctx) return;
    syncPlayerLiveQuickActionAvailability(ctx.elements, liveReady);
  }
  await syncLiveVoiceFallbackHint(ctx.elements, ctx.capabilities.liveAvailable);
  if (mounted !== ctx) return;
  syncSummaries(ctx);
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
    syncSummaries(ctx);
  });

  ctx.unwatchStorageSync = watchStorageKeys(
    (changes) => {
      if (mounted !== ctx || !ctx.host.isConnected) return;
      applyScalarStorageChanges(ctx.elements, changes);
      if (ctx.settings) {
        for (const key of ["shortcuts", "chatHistoryMaxCount", "videoCacheMaxMb", "agentBridgeUrl", "enableAgentBridge"] as const) {
          if (changes[key]) {
            ctx.settings = { ...ctx.settings, [key]: normalizeSettingField(key, changes[key].newValue) };
          }
        }
      }
      ctx.dataRetention?.applyStorageChanges(changes);
      ctx.shortcuts?.applyStorageChanges(changes);
      ctx.slashSkills?.applyStorageChanges(changes);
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
      syncSummaries(ctx);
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
  prev.unwatchChatDisplay?.();
  prev.unwatchChatDisplay = null;
  prev.unwatchStorageSync?.();
  prev.unwatchStorageSync = null;
  prev.unwatchLiveCredentialReady?.();
  prev.unwatchLiveCredentialReady = null;
  prev.agentBridge?.dispose();
  prev.agentBridge = null;
  prev.agentMcp?.dispose();
  prev.agentMcp = null;
  prev.liveRoomPermission?.dispose();
  prev.liveRoomPermission = null;
  prev.offlineAsrModel?.dispose();
  prev.offlineAsrModel = null;
  prev.dataRetention?.dispose();
  prev.dataRetention = null;
  prev.configBackup?.dispose();
  prev.configBackup = null;
  prev.shortcuts?.dispose();
  prev.shortcuts = null;
  prev.slashSkills?.dispose();
  prev.slashSkills = null;
  prev.collapsibles?.dispose();
  prev.collapsibles = null;
  prev.aboutSettings?.dispose();
  prev.aboutSettings = null;
  prev.providerHost?.dispose();
  prev.providerHost = null;
  prev.lastProviderSnapshot = null;
  prev.lastAgentBridgeState = null;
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
        navigator.navigateSettingsView("agent-address", { focusOnEnter: false });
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

function enterVoiceSearchLiveSegment(segment: VoiceSearchLiveSegment): void {
  const ctx = mounted;
  if (!ctx) return;
  const { capabilities, elements } = ctx;
  if (segment === "live" && capabilities.liveAvailable) {
    ctx.liveRoomPermission ??= bindLiveRoomPermissionSettings(
      elements,
      (text, isError) => setStatus(elements, text, isError)
    );
    void ctx.liveRoomPermission.refresh();
  }

  if (
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    segment === "asr" && capabilities.asrAvailable &&
    supportsBuiltinOfflineAsr()
  ) {
    if (ctx.offlineAsrModel) {
      void ctx.offlineAsrModel.refresh();
      return;
    }
    const asrPrefSection = elements.voiceSearchLivePanelAsr.querySelector(
      '[data-settings-section="asr-preferences"]'
    );
    ctx.offlineAsrModel = mountOfflineAsrModelPanel({
      container: elements.voiceSearchLivePanelAsr,
      insertBefore: asrPrefSection,
      onStatus: (text, isError) => setStatus(elements, text, isError)
    });
    void ctx.offlineAsrModel.refresh();
  }
}

function mountSettingsHost(host: HTMLElement): MountedSettingsHost {
  teardownMountedHost();

  const elements = collectElements(host);
  const capabilities = resolveSettingsCapabilities();
  const ctx: MountedSettingsHost = {
    host,
    elements,
    capabilities,
    settings: null,
    agentBridge: null,
    agentMcp: null,
    liveRoomPermission: null,
    offlineAsrModel: null,
    dataRetention: null,
    configBackup: null,
    shortcuts: null,
    slashSkills: null,
    collapsibles: null,
    aboutSettings: null,
    providerHost: null,
    lastProviderSnapshot: null,
    lastAgentBridgeState: null,
    unwatchStorageSync: null,
    unwatchChatDisplay: null,
    unwatchLiveCredentialReady: null
  };
  mounted = ctx;

  ctx.collapsibles = bindSettingsCollapsibles(elements);

  navigator.bindSettingsNavigation(host, elements);
  applySiteSettingsGating(elements, capabilities);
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

  bindModelSelectEvents(elements, {
    savePatch: saveSettingField,
    loadAiProviders: () => loadAiProviders(ctx.providerHost),
    syncSummaries: () => syncSummaries(ctx),
    setStatus
  });

  bindScalarSettings(elements, {
    syncSummaries: () => syncSummaries(ctx),
    reloadSettings: () => loadPanelSettings(ctx),
    hooks: createScalarHooks(ctx)
  });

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
    applySectionContainment(host);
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
  const view = navigator.getActiveSettingsView();
  if (view === "voice-search-live") {
    return navigator.getActiveVoiceSearchLiveSegment();
  }
  return view;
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
  const target = resolveSettingsUiTarget(normalized);
  if (target === "asr" || target === "live") {
    navigator.focusSettingsView("voice-search-live", { segment: target });
    return;
  }
  const segment = resolveVoiceSearchLiveSegment(normalized);
  if (segment) {
    navigator.focusSettingsView("voice-search-live", { segment });
    return;
  }
  if (target === "gemini-key") {
    await openLiveSettings("gemini-key");
    return;
  }
  if (target === "note-export") {
    navigator.focusSettingsView("notes");
    return;
  }
  if (target === "agent-address") {
    await openAgentAddressSettings();
    return;
  }
  const subpage = resolveSettingsSubpageId(target ?? normalized);
  if (subpage) {
    navigator.focusSettingsView(subpage);
  }
}

export function openLiveSettings(target: LiveSettingsTarget): Promise<void> {
  if (!resolveSettingsCapabilities().liveAvailable) {
    return Promise.resolve();
  }
  return navigator.openSettingsTarget(target);
}

export function openAppearanceSettings(): Promise<void> {
  return navigator.openSettingsTarget("appearance");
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
