import { state } from "@biliscript/reader/state/page-state";
import { getRuntimeCapabilities } from "../../shared/runtime-capabilities.js";
import { supportsLocalTrackSite } from "../../ocr/protocol.js";
import { detectActiveSite, getSiteCapabilities, type SiteCapabilities } from "@biliscript/reader/shared/site";
import { SETTINGS_PANEL_DOM_IDS, type SettingsPanelDomId } from "@biliscript/reader/ui/settings/dom-ids";

export interface SettingsCapabilities {
  readonly siteCaps: SiteCapabilities;
  readonly sidePanelAvailable: boolean;
  readonly liveAvailable: boolean;
  readonly asrAvailable: boolean;
  readonly ocrAvailable: boolean;
  readonly agentAvailable: boolean;
  readonly playerQuickAiAvailable: boolean;
  readonly watchLaterRemoveAvailable: boolean;
  readonly ttsAvailable: boolean;
}

export function resolveSettingsCapabilities(): SettingsCapabilities {
  const site =
    state.clip.site === "youtube" || detectActiveSite() === "youtube"
      ? "youtube"
      : state.clip.site;
  const siteCaps = getSiteCapabilities(site);
  const runtimeCaps = getRuntimeCapabilities();
  return {
    siteCaps,
    sidePanelAvailable: runtimeCaps.supportsBrowserSidePanel,
    liveAvailable: runtimeCaps.supportsLiveCompanion && siteCaps.supportsLiveCompanion,
    asrAvailable: siteCaps.supportsAsr,
    ocrAvailable: supportsLocalTrackSite(site),
    agentAvailable: siteCaps.supportsAgentBridge,
    playerQuickAiAvailable: siteCaps.supportsPlayerQuickAiButton,
    watchLaterRemoveAvailable: runtimeCaps.hasEmbeddedPlayer && siteCaps.supportsWatchLaterRemoveButton,
    ttsAvailable: runtimeCaps.supportsTts
  };
}

export function queryElementByIdIn<T extends HTMLElement>(host: HTMLElement, id: SettingsPanelDomId): T | null {
  const doc = host.ownerDocument;
  if (host.isConnected && doc) {
    const candidate = doc.getElementById(id);
    if (candidate && candidate !== host && host.contains(candidate)) {
      return candidate as T;
    }
  }
  return host.querySelector<T>(`#${id}`);
}

export function collectElements(host: HTMLElement) {
  const dom = SETTINGS_PANEL_DOM_IDS;
  const byIdIn = <T extends HTMLElement>(id: SettingsPanelDomId): T => {
    const el = queryElementByIdIn<T>(host, id);
    if (!el) {
      throw new Error(`Missing required settings element: #${id}`);
    }
    return el;
  };
  return {
    backBtn: byIdIn<HTMLButtonElement>(dom.readingSettingsBackBtn),
    settingsTitle: byIdIn<HTMLElement>(dom.settingsTitle),
    settingsSearchBtn: byIdIn<HTMLButtonElement>(dom.settingsSearchBtn),
    settingsSearchView: byIdIn<HTMLElement>(dom.settingsSearchView),
    settingsSearchInput: byIdIn<HTMLInputElement>(dom.settingsSearchInput),
    settingsSearchCancelBtn: byIdIn<HTMLButtonElement>(dom.settingsSearchCancelBtn),
    settingsSearchResults: byIdIn<HTMLElement>(dom.settingsSearchResults),
    settingsSearchEmpty: byIdIn<HTMLElement>(dom.settingsSearchEmpty),
    settingsRootView: byIdIn<HTMLElement>(dom.settingsRootView),
    subpageAiProviders: byIdIn<HTMLElement>(dom.subpageAiProviders),
    subpageSubtitleRecognition: byIdIn<HTMLElement>(dom.subpageSubtitleRecognition),
    subtitleRecognitionStrategy: byIdIn<HTMLElement>(dom.subtitleRecognitionStrategy),
    subtitleRecognitionAsrSection: byIdIn<HTMLElement>(dom.subtitleRecognitionAsrSection),
    subpageLive: byIdIn<HTMLElement>(dom.subpageLive),
    subpageAiPrompt: byIdIn<HTMLElement>(dom.subpageAiPrompt),
    subpageSubtitle: byIdIn<HTMLElement>(dom.subpageSubtitle),
    subpageNotes: byIdIn<HTMLElement>(dom.subpageNotes),
    subpageAppearance: byIdIn<HTMLElement>(dom.subpageAppearance),
    ttsSettingsHost: byIdIn<HTMLElement>(dom.ttsSettingsHost),
    subpageSystemHub: byIdIn<HTMLElement>(dom.subpageSystemHub),
    subpageShortcuts: byIdIn<HTMLElement>(dom.subpageShortcuts),
    subpageAgent: byIdIn<HTMLElement>(dom.subpageAgent),
    subpageAbout: byIdIn<HTMLElement>(dom.subpageAbout),
    openAiProvidersBtn: byIdIn<HTMLButtonElement>(dom.openAiProvidersBtn),
    aiProvidersSummary: byIdIn<HTMLElement>(dom.aiProvidersSummary),
    openSubtitleRecognitionBtn: byIdIn<HTMLButtonElement>(dom.openSubtitleRecognitionBtn),
    subtitleRecognitionSubtitle: byIdIn<HTMLElement>(dom.subtitleRecognitionSubtitle),
    subtitleRecognitionSummary: byIdIn<HTMLElement>(dom.subtitleRecognitionSummary),
    openLiveSettingsBtn: byIdIn<HTMLButtonElement>(dom.openLiveSettingsBtn),
    liveSettingsSummary: byIdIn<HTMLElement>(dom.liveSettingsSummary),
    openAiPromptBtn: byIdIn<HTMLButtonElement>(dom.openAiPromptBtn),
    openSubtitleSettingsBtn: byIdIn<HTMLButtonElement>(dom.openSubtitleSettingsBtn),
    openNotesSettingsBtn: byIdIn<HTMLButtonElement>(dom.openNotesSettingsBtn),
    openAppearanceBtn: byIdIn<HTMLButtonElement>(dom.openAppearanceBtn),
    openSystemHubBtn: byIdIn<HTMLButtonElement>(dom.openSystemHubBtn),
    systemHubSubtitle: byIdIn<HTMLElement>(dom.systemHubSubtitle),
    openShortcutsBtn: byIdIn<HTMLButtonElement>(dom.openShortcutsBtn),
    shortcutsSettingsSummary: byIdIn<HTMLElement>(dom.shortcutsSettingsSummary),
    shortcutsResetAllBtn: byIdIn<HTMLButtonElement>(dom.shortcutsResetAllBtn),
    openAgentSettingsBtn: byIdIn<HTMLButtonElement>(dom.openAgentSettingsBtn),
    agentSettingsSummary: byIdIn<HTMLElement>(dom.agentSettingsSummary),
    openCredentialTransferBtn: byIdIn<HTMLButtonElement>(dom.openCredentialTransferBtn),
    openOnboardingBtn: byIdIn<HTMLButtonElement>(dom.openOnboardingBtn),
    openFeedbackBtn: byIdIn<HTMLButtonElement>(dom.openFeedbackBtn),
    openThirdPartyNoticesBtn: byIdIn<HTMLButtonElement>(dom.openThirdPartyNoticesBtn),
    openAboutSettingsBtn: byIdIn<HTMLButtonElement>(dom.openAboutSettingsBtn),
    aboutVersionSummary: byIdIn<HTMLElement>(dom.aboutVersionSummary),
    aboutCopyVersionBtn: byIdIn<HTMLButtonElement>(dom.aboutCopyVersionBtn),
    aboutVersionValue: byIdIn<HTMLElement>(dom.aboutVersionValue),
    aboutCheckUpdateBtn: byIdIn<HTMLButtonElement>(dom.aboutCheckUpdateBtn),
    aboutUpdateFeedback: byIdIn<HTMLElement>(dom.aboutUpdateFeedback),
    aboutLicenseToggle: byIdIn<HTMLButtonElement>(dom.aboutLicenseToggle),
    aboutLicenseStatus: byIdIn<HTMLElement>(dom.aboutLicenseStatus),
    aboutLicenseBody: byIdIn<HTMLElement>(dom.aboutLicenseBody),
    downloadFormat: byIdIn<HTMLSelectElement>(dom.downloadFormat),
    noteExportTemplate: byIdIn<HTMLTextAreaElement>(dom.noteExportTemplate),
    noteExportTemplateToggle: byIdIn<HTMLButtonElement>(dom.noteExportTemplateToggle),
    noteExportTemplateStatus: byIdIn<HTMLElement>(dom.noteExportTemplateStatus),
    noteExportTemplateBody: byIdIn<HTMLElement>(dom.noteExportTemplateBody),
    noteExportResetTemplateBtn: byIdIn<HTMLButtonElement>(dom.noteExportResetTemplateBtn),
    noteExportTarget: byIdIn<HTMLElement>(dom.noteExportTarget),
    noteDownloadSubdir: byIdIn<HTMLInputElement>(dom.noteDownloadSubdir),
    notePromptPreset: byIdIn<HTMLSelectElement>(dom.notePromptPreset),
    noteCustomPrompt: byIdIn<HTMLTextAreaElement>(dom.noteCustomPrompt),
    noteIncludeKeyframes: byIdIn<HTMLInputElement>(dom.noteIncludeKeyframes),
    noteIncludeDateInFilename: byIdIn<HTMLInputElement>(dom.noteIncludeDateInFilename),
    obsidianVaultName: byIdIn<HTMLInputElement>(dom.obsidianVaultName),
    obsidianFolder: byIdIn<HTMLInputElement>(dom.obsidianFolder),
    readerTheme: byIdIn<HTMLSelectElement>(dom.readerTheme),
    readerPalette: byIdIn<HTMLElement>(dom.readerPalette),
    readerContentWidth: byIdIn<HTMLElement>(dom.readerContentWidth),
    readerTableDisplay: byIdIn<HTMLElement>(dom.readerTableDisplay),
    chatInputGlow: byIdIn<HTMLInputElement>(dom.chatInputGlow),
    reduceTransparency: byIdIn<HTMLInputElement>(dom.reduceTransparency),
    readerSplitLayout: byIdIn<HTMLInputElement>(dom.readerSplitLayout),
    biliSidePanelReduceMargins: byIdIn<HTMLInputElement>(dom.biliSidePanelReduceMargins),
    generalChatMode: byIdIn<HTMLElement>(dom.generalChatMode),
    sidePanelOverlayOnlyHint: byIdIn<HTMLElement>(dom.sidePanelOverlayOnlyHint),
    showReaderThemeButton: byIdIn<HTMLInputElement>(dom.showReaderThemeButton),
    showReaderDetachButton: byIdIn<HTMLInputElement>(dom.showReaderDetachButton),
    readerFontFamily: byIdIn<HTMLElement>(dom.readerFontFamily),
    readerFontDetails: byIdIn<HTMLElement>(dom.readerFontDetails),
    readerFontPreview: byIdIn<HTMLElement>(dom.readerFontPreview),
    readerFontSample: byIdIn<HTMLElement>(dom.readerFontSample),
    readerFontLicense: byIdIn<HTMLButtonElement>(dom.readerFontLicense),
    readerFontDownload: byIdIn<HTMLButtonElement>(dom.readerFontDownload),
    readerFontDelete: byIdIn<HTMLButtonElement>(dom.readerFontDelete),
    readerFontStatus: byIdIn<HTMLElement>(dom.readerFontStatus),
    readerFontSizeScaleContainer: byIdIn<HTMLElement>(dom.readerFontSizeScaleContainer),
    readerFontSizeScale: byIdIn<HTMLInputElement>(dom.readerFontSizeScale),
    readerFontSizeScaleValue: byIdIn<HTMLElement>(dom.readerFontSizeScaleValue),
    readerFontSizeScaleResetBtn: byIdIn<HTMLButtonElement>(dom.readerFontSizeScaleResetBtn),
    chatPreferencesHeading: byIdIn<HTMLElement>(dom.chatPreferencesHeading),
    chatLineHeight: byIdIn<HTMLInputElement>(dom.chatLineHeight),
    chatLineHeightValue: byIdIn<HTMLElement>(dom.chatLineHeightValue),
    chatLineHeightResetBtn: byIdIn<HTMLButtonElement>(dom.chatLineHeightResetBtn),
    chatParagraphSpacing: byIdIn<HTMLInputElement>(dom.chatParagraphSpacing),
    chatParagraphSpacingValue: byIdIn<HTMLElement>(dom.chatParagraphSpacingValue),
    chatParagraphSpacingResetBtn: byIdIn<HTMLButtonElement>(dom.chatParagraphSpacingResetBtn),
    speechVoiceVolume: byIdIn<HTMLInputElement>(dom.speechVoiceVolume),
    speechVoiceVolumeValue: byIdIn<HTMLElement>(dom.speechVoiceVolumeValue),
    speechVoiceVolumeResetBtn: byIdIn<HTMLButtonElement>(dom.speechVoiceVolumeResetBtn),
    liveVoiceVolume: byIdIn<HTMLInputElement>(dom.liveVoiceVolume),
    liveVoiceVolumeValue: byIdIn<HTMLElement>(dom.liveVoiceVolumeValue),
    liveVoiceVolumeResetBtn: byIdIn<HTMLButtonElement>(dom.liveVoiceVolumeResetBtn),
    liveVoiceSpeed: byIdIn<HTMLInputElement>(dom.liveVoiceSpeed),
    liveVoiceSpeedValue: byIdIn<HTMLElement>(dom.liveVoiceSpeedValue),
    liveVoiceSpeedResetBtn: byIdIn<HTMLButtonElement>(dom.liveVoiceSpeedResetBtn),
    liveShareVideoAudio: byIdIn<HTMLInputElement>(dom.liveShareVideoAudio),
    liveVoicePriority: byIdIn<HTMLInputElement>(dom.liveVoicePriority),
    liveRoomPermissionStatus: byIdIn<HTMLElement>(dom.liveRoomPermissionStatus),
    liveRoomPermissionBtn: byIdIn<HTMLButtonElement>(dom.liveRoomPermissionBtn),
    detachedWindowMode: byIdIn<HTMLElement>(dom.detachedWindowMode),
    autoOpenReader: byIdIn<HTMLInputElement>(dom.autoOpenReader),
    autoOpenReaderSidePanelHint: byIdIn<HTMLElement>(dom.autoOpenReaderSidePanelHint),
    showVideoPageReaderButton: byIdIn<HTMLInputElement>(dom.showVideoPageReaderButton),
    timestampSeekAutoPlay: byIdIn<HTMLInputElement>(dom.timestampSeekAutoPlay),
    enableExtraPlaybackRates: byIdIn<HTMLInputElement>(dom.enableExtraPlaybackRates),
    enableWatchLaterRemoveButton: byIdIn<HTMLInputElement>(dom.enableWatchLaterRemoveButton),
    enableEnhancedPlayerSubtitles: byIdIn<HTMLInputElement>(dom.enableEnhancedPlayerSubtitles),
    includeDateInFilename: byIdIn<HTMLInputElement>(dom.includeDateInFilename),
    autoGenerateOverview: byIdIn<HTMLInputElement>(dom.autoGenerateOverview),
    overviewAiSummary: byIdIn<HTMLInputElement>(dom.overviewAiSummary),
    overviewAiChapters: byIdIn<HTMLInputElement>(dom.overviewAiChapters),
    overviewDanmakuHotspots: byIdIn<HTMLInputElement>(dom.overviewDanmakuHotspots),
    autoGenerateQuestions: byIdIn<HTMLInputElement>(dom.autoGenerateQuestions),
    showChatTimeline: byIdIn<HTMLInputElement>(dom.showChatTimeline),
    chatTimelineCompact: byIdIn<HTMLElement>(dom.chatTimelineCompact),
    chatTimelineRight: byIdIn<HTMLElement>(dom.chatTimelineRight),
    summaryIncludeComments: byIdIn<HTMLInputElement>(dom.summaryIncludeComments),
    summaryIncludeDanmaku: byIdIn<HTMLInputElement>(dom.summaryIncludeDanmaku),
    chatFollowUpMode: byIdIn<HTMLElement>(dom.chatFollowUpMode),
    chatSendOnEnter: byIdIn<HTMLElement>(dom.chatSendOnEnter),
    enablePlayerAiQuickAction: byIdIn<HTMLInputElement>(dom.enablePlayerAiQuickAction),
    playerAiActionMode: byIdIn<HTMLElement>(dom.playerAiActionMode),
    playerAiQuickPrompt: byIdIn<HTMLTextAreaElement>(dom.playerAiQuickPrompt),
    playerAiAutoExportNote: byIdIn<HTMLInputElement>(dom.playerAiAutoExportNote),
    includeTimestampInBody: byIdIn<HTMLInputElement>(dom.includeTimestampInBody),
    enableDebugLogs: byIdIn<HTMLInputElement>(dom.enableDebugLogs),
    enableAgentBridge: byIdIn<HTMLInputElement>(dom.enableAgentBridge),
    agentBridgeConnectBtn: byIdIn<HTMLButtonElement>(dom.agentBridgeConnectBtn),
    agentBridgeAddressBtn: byIdIn<HTMLButtonElement>(dom.agentBridgeAddressBtn),
    agentBridgeAddressSummary: byIdIn<HTMLElement>(dom.agentBridgeAddressSummary),
    agentBridgeAddressView: byIdIn<HTMLElement>(dom.agentBridgeAddressView),
    agentBridgeUrl: byIdIn<HTMLInputElement>(dom.agentBridgeUrl),
    agentBridgeResetUrlBtn: byIdIn<HTMLButtonElement>(dom.agentBridgeResetUrlBtn),
    agentBridgeTestBtn: byIdIn<HTMLButtonElement>(dom.agentBridgeTestBtn),
    agentBridgeSaveBtn: byIdIn<HTMLButtonElement>(dom.agentBridgeSaveBtn),
    agentBridgeAddressStatus: byIdIn<HTMLElement>(dom.agentBridgeAddressStatus),
    agentBridgeDiagSection: byIdIn<HTMLElement>(dom.agentBridgeDiagSection),
    agentBridgeDiagRefreshBtn: byIdIn<HTMLButtonElement>(dom.agentBridgeDiagRefreshBtn),
    agentBridgeDiagSummary: byIdIn<HTMLElement>(dom.agentBridgeDiagSummary),
    agentBridgeDiagList: byIdIn<HTMLElement>(dom.agentBridgeDiagList),
    agentMcpSection: byIdIn<HTMLElement>(dom.agentMcpSection),
    agentMcpRefreshBtn: byIdIn<HTMLButtonElement>(dom.agentMcpRefreshBtn),
    agentMcpImportJsonBtn: byIdIn<HTMLButtonElement>(dom.agentMcpImportJsonBtn),
    agentMcpAddBtn: byIdIn<HTMLButtonElement>(dom.agentMcpAddBtn),
    agentMcpOfflineHint: byIdIn<HTMLElement>(dom.agentMcpOfflineHint),
    agentMcpEmpty: byIdIn<HTMLElement>(dom.agentMcpEmpty),
    agentMcpList: byIdIn<HTMLElement>(dom.agentMcpList),
    agentMcpEditorHost: byIdIn<HTMLElement>(dom.agentMcpEditorHost),
    chatHistoryMaxCount: byIdIn<HTMLSelectElement>(dom.chatHistoryMaxCount),
    videoCacheMaxMb: byIdIn<HTMLSelectElement>(dom.videoCacheMaxMb),
    conversationUsage: byIdIn<HTMLElement>(dom.conversationUsage),
    chatAttachmentsUsage: byIdIn<HTMLElement>(dom.chatAttachmentsUsage),
    videoCacheUsage: byIdIn<HTMLElement>(dom.videoCacheUsage),
    clearVideoCacheBtn: byIdIn<HTMLButtonElement>(dom.clearVideoCacheBtn),
    configBackupIncludeSecrets: byIdIn<HTMLInputElement>(dom.configBackupIncludeSecrets),
    configBackupExportBtn: byIdIn<HTMLButtonElement>(dom.configBackupExportBtn),
    configBackupImportBtn: byIdIn<HTMLButtonElement>(dom.configBackupImportBtn),
    configBackupFileInput: byIdIn<HTMLInputElement>(dom.configBackupFileInput),
    configBackupStatus: byIdIn<HTMLElement>(dom.configBackupStatus),
    configBackupGrantOriginsBtn: byIdIn<HTMLButtonElement>(dom.configBackupGrantOriginsBtn),
    aiProvidersList: byIdIn<HTMLElement>(dom.aiProvidersList),
    aiProvidersEmpty: byIdIn<HTMLElement>(dom.aiProvidersEmpty),
    addAiProviderBtn: byIdIn<HTMLButtonElement>(dom.addAiProviderBtn),
    liveSettingsHeader: byIdIn<HTMLElement>(dom.liveSettingsHeader),
    liveProvidersList: byIdIn<HTMLElement>(dom.liveProvidersList),
    liveProvidersEmpty: byIdIn<HTMLElement>(dom.liveProvidersEmpty),
    liveVoiceFallbackHint: byIdIn<HTMLElement>(dom.liveVoiceFallbackHint),
    addLiveProviderBtn: byIdIn<HTMLButtonElement>(dom.addLiveProviderBtn),
    liveLowBandwidth: byIdIn<HTMLInputElement>(dom.liveLowBandwidth),
    enablePlayerLiveQuickAction: byIdIn<HTMLInputElement>(dom.enablePlayerLiveQuickAction),
    enablePlayerLiveQuickActionHint: byIdIn<HTMLElement>(dom.enablePlayerLiveQuickActionHint),
    subtitleTranslateSource: byIdIn<HTMLSelectElement>(dom.subtitleTranslateSource),
    subtitleTranslateModelRow: byIdIn<HTMLElement>(dom.subtitleTranslateModelRow),
    subtitleTranslateModel: byIdIn<HTMLSelectElement>(dom.subtitleTranslateModel),
    subtitleTranslateSiliconFlowKeyRow: byIdIn<HTMLElement>(dom.subtitleTranslateSiliconFlowKeyRow),
    subtitleTranslateSiliconFlowKey: byIdIn<HTMLInputElement>(dom.subtitleTranslateSiliconFlowKey),
    subtitleTranslateSiliconFlowKeySaveBtn: byIdIn<HTMLButtonElement>(dom.subtitleTranslateSiliconFlowKeySaveBtn),
    subtitleTranslateGlossary: byIdIn<HTMLTextAreaElement>(dom.subtitleTranslateGlossary),
    subtitleTranslateGlossaryToggle: byIdIn<HTMLButtonElement>(dom.subtitleTranslateGlossaryToggle),
    subtitleTranslateGlossaryStatus: byIdIn<HTMLElement>(dom.subtitleTranslateGlossaryStatus),
    subtitleTranslateGlossaryBody: byIdIn<HTMLElement>(dom.subtitleTranslateGlossaryBody),
    bilingualDisplayOrder: byIdIn<HTMLElement>(dom.bilingualDisplayOrder),
    subtitleSegmentationStrategy: byIdIn<HTMLSelectElement>(dom.subtitleSegmentationStrategy),
    asrBillingWarningBanner: byIdIn<HTMLElement>(dom.asrBillingWarningBanner),
    asrBillingWarningText: byIdIn<HTMLElement>(dom.asrBillingWarningText),
    asrBillingWarningSwitchBtn: byIdIn<HTMLButtonElement>(dom.asrBillingWarningSwitchBtn),
    asrBillingWarningDismissBtn: byIdIn<HTMLButtonElement>(dom.asrBillingWarningDismissBtn),
    asrProvidersList: byIdIn<HTMLElement>(dom.asrProvidersList),
    asrProvidersEmpty: byIdIn<HTMLElement>(dom.asrProvidersEmpty),
    addAsrProviderBtn: byIdIn<HTMLButtonElement>(dom.addAsrProviderBtn),
    liveCaptionPreferences: byIdIn<HTMLElement>(dom.liveCaptionPreferences),
    liveCaptionPlatform: byIdIn<HTMLSelectElement>(dom.liveCaptionPlatform),
    liveCaptionPlatformHint: byIdIn<HTMLElement>(dom.liveCaptionPlatformHint),
    asrAutoFallback: byIdIn<HTMLElement>(dom.asrAutoFallback),
    ocrPreferences: byIdIn<HTMLElement>(dom.ocrPreferences),
    ocrEnabled: byIdIn<HTMLElement>(dom.ocrEnabled),
    ocrModelHost: byIdIn<HTMLElement>(dom.ocrModelHost),
    ocrHint: byIdIn<HTMLElement>(dom.ocrHint),
    liveRoomPreferences: byIdIn<HTMLElement>(dom.liveRoomPreferences),
    searchProvidersList: byIdIn<HTMLElement>(dom.searchProvidersList),
    searchProvidersEmpty: byIdIn<HTMLElement>(dom.searchProvidersEmpty),
    searchProvidersDanglingHint: byIdIn<HTMLElement>(dom.searchProvidersDanglingHint),
    addSearchProviderBtn: byIdIn<HTMLButtonElement>(dom.addSearchProviderBtn),
    resetSearchProviderOrderBtn: byIdIn<HTMLButtonElement>(dom.resetSearchProviderOrderBtn),
    allowPaidSearchProviders: byIdIn<HTMLInputElement>(dom.allowPaidSearchProviders),
    webSearchMaxToolCallsContainer: byIdIn<HTMLElement>(dom.webSearchMaxToolCallsContainer),
    webSearchMaxToolCalls: byIdIn<HTMLInputElement>(dom.webSearchMaxToolCalls),
    webSearchMaxToolCallsValue: byIdIn<HTMLElement>(dom.webSearchMaxToolCallsValue),
    webSearchMaxToolCallsResetBtn: byIdIn<HTMLButtonElement>(dom.webSearchMaxToolCallsResetBtn),
    aiSystemPrompt: byIdIn<HTMLTextAreaElement>(dom.aiSystemPrompt),
    aiSystemPromptToggle: byIdIn<HTMLButtonElement>(dom.aiSystemPromptToggle),
    aiSystemPromptStatus: byIdIn<HTMLElement>(dom.aiSystemPromptStatus),
    aiSystemPromptBody: byIdIn<HTMLElement>(dom.aiSystemPromptBody),
    aiSystemPromptResetBtn: byIdIn<HTMLButtonElement>(dom.aiSystemPromptResetBtn),
    slashSkillsList: byIdIn<HTMLElement>(dom.slashSkillsList),
    slashSkillsEmpty: byIdIn<HTMLElement>(dom.slashSkillsEmpty),
    addSlashSkillBtn: byIdIn<HTMLButtonElement>(dom.addSlashSkillBtn),
    personalMemoriesList: byIdIn<HTMLElement>(dom.personalMemoriesList),
    personalMemoriesEmpty: byIdIn<HTMLElement>(dom.personalMemoriesEmpty),
    addPersonalMemoryBtn: byIdIn<HTMLButtonElement>(dom.addPersonalMemoryBtn),
    clearPersonalMemoriesBtn: byIdIn<HTMLButtonElement>(dom.clearPersonalMemoriesBtn),
    overviewSummaryMode: byIdIn<HTMLElement>(dom.overviewSummaryMode),
    enableCostGuard: byIdIn<HTMLInputElement>(dom.enableCostGuard),
    resetBtn: byIdIn<HTMLButtonElement>(dom.resetBtn),
    status: byIdIn<HTMLElement>(dom.status)
  };
}

export type SettingsElements = ReturnType<typeof collectElements>;

let statusVersion = 0;
let statusClearTimer: ReturnType<typeof setTimeout> | null = null;

export function getStatusVersion(): number {
  return statusVersion;
}

export function clearStatusClearTimer(): void {
  if (statusClearTimer) {
    clearTimeout(statusClearTimer);
    statusClearTimer = null;
  }
}

export function setStatus(elements: SettingsElements, text: unknown, isError = false): void {
  clearStatusClearTimer();
  statusVersion += 1;
  const message = String(text || "");
  elements.status.textContent = message;
  elements.status.hidden = message.trim().length === 0;
  elements.status.dataset.error = isError ? "true" : "false";
}

export function scheduleStatusAutoClear(
  elements: SettingsElements,
  expectedText: string,
  delayMs: number
): void {
  clearStatusClearTimer();
  statusClearTimer = setTimeout(() => {
    statusClearTimer = null;
    if (elements.status.dataset.error !== "true" && elements.status.textContent === expectedText) {
      setStatus(elements, "");
    }
  }, delayMs);
}

export function setBusy(elements: SettingsElements, isBusy: boolean): void {
  elements.resetBtn.disabled = isBusy;
  if (isBusy) {
    elements.resetBtn.setAttribute("aria-busy", "true");
  } else {
    elements.resetBtn.removeAttribute("aria-busy");
  }
  elements.resetBtn.textContent = isBusy ? "处理中..." : "恢复默认偏好";
}

export function debounce<T extends (...args: never[]) => void>(
  fn: T,
  delayMs: number
): ((...args: Parameters<T>) => void) & { cancel: () => void; flush: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: Parameters<T> | null = null;
  const debounced = (...args: Parameters<T>): void => {
    lastArgs = args;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      lastArgs = null;
      fn(...args);
    }, delayMs);
  };

  const cancel = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      lastArgs = null;
    }
  };
  const flush = (): void => {
    if (timer && lastArgs) {
      clearTimeout(timer);
      timer = null;
      const args = lastArgs;
      lastArgs = null;
      fn(...args);
    }
  };
  return Object.assign(debounced, { cancel, flush });
}
