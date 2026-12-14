import { state } from "@biliscript/reader/core/state";
import { toPermissionMatchPattern } from "../core/host-permissions.js";
import { normalizeSettingField } from "../core/settings-store.js";
import { normalizeNoteExportTarget } from "@biliscript/core/settings/validators";
import { activeById, getActiveReaderWindow, getOpenerDocument, getOpenerWindow, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { isElementNode, isTagElement, resolveNodeDocument, safeRemoveListener } from "@biliscript/reader/shared/cross-doc";
import {
  computeCurrentClipSignature,
  extractPageIndex,
  extractVideoId,
  resolveSafeVideoNavigationUrl
} from "../bilibili/video-id-shared.js";
import { isNativeSidePanelHost, supportsLiveCompanion } from "../shared/runtime-capabilities.js";
import { readLiveCredentialReady, watchLiveCredentialReady } from "../shared/live-credential-ready.js";
import {
  detectSiteFromUrl,
  extractYoutubeVideoId,
  getSiteCapabilities
} from "@biliscript/reader/shared/site";
import { isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import { shortsSwipeCoordinator } from "../youtube/shorts-swipe-coordinator.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { confirmDialog, dismissConfirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { cancelComposerStripMotion } from "@biliscript/reader/ui/composer-strip-motion";
import { buildVideoNotePrompt } from "@biliscript/core/notes/note-prompts";
import {
  captureLiveClipSignature,
  handleCommittedChatTurnForNotes
} from "../notes/auto-export-controller.js";
import { isVideoNoteTurn } from "../chat/protocol.js";
import { syncSaveNoteButtons } from "@biliscript/reader/chat/render/message-actions";
import {
  CHAT_DISPLAY_SLIDER_SPECS,
  bindChatDisplaySliders,
  watchChatDisplaySettings,
  type ChatDisplaySettingsPatch
} from "./chat-display-settings.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { createDisposableContext, type DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import {
  CONVERSATIONS_STORAGE_KEY,
  CONVERSATIONS_SYNC_SIGNAL_KEY,
  OFFSCREEN_CHAT_PORT_NAME,
  applyConversationSyncSignal,
  applyLiveContextToMain,
  chatSessionState,
  createChatTabDomain,
  detachConversationIdentity,
  isPinnedContextStrict,
  parseModelOptionValue,
  syncSavedConversationsFromStorage,
  type ChatTurnKind
} from "../chat/tab-domain.js";
import { subscribeQuickPromptsChange } from "@biliscript/reader/chat/quick-prompt-cache";
import { contentEventBus } from "../shared/content-event-bus.js";
import { subscribeSubtitleStatusPhase } from "@biliscript/core/shared/subtitle-status-bus";
import { isReaderTranscribing } from "./transcribe-banner.js";
import { syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import { requestReaderManualAsr } from "./manual-asr-trigger.js";
import { ensureOnDemandAsrSubtitle } from "./on-demand-asr.js";
import {
  buildBatchVideoKey,
  doesBatchItemMatchVideo,
  hasIdentifiableBatchVideo,
  type BatchSummaryItem
} from "@biliscript/core/ai/batch-summary";
import { createChatBatchUi } from "@biliscript/reader/reader/chat-batch-ui";
import {
  createBatchSummaryController,
  type BatchCurrentVideoState,
  type BatchPreviousVideoIdentity,
  type BatchSummaryTurnResult
} from "./batch-summary-controller.js";
import { desktopPlayer } from "./sync.js";
import { doesConversationMatchCurrentContext } from "@biliscript/core/ai/conversation";
import { DEFAULT_PLAYER_AI_QUICK_PROMPT } from "@biliscript/core/settings/current-default-prompts";
import { getSettings } from "../core/runtime.js";
import { createExplainIntentController } from "./explain-intent.js";
import { createReaderChatLists } from "./chat-lists.js";
import { createReaderChatFeedback } from "@biliscript/reader/reader/chat-notices";
import { createChatNoteBar } from "./chat-note-bar.js";
import { createChatNoteDraftDrawer } from "./chat-note-draft-drawer.js";
import { resolveCurrentVideoNoteContext } from "../notes/video-notes-tool-executor.js";
import { createChatSuggestionsSlot } from "./chat-suggestions-slot.js";
import { createReaderChatModelPanel } from "./chat-model-panel.js";
import { createChatSurfaceStack } from "@biliscript/reader/reader/chat-popovers";
import { createChatSetupFlow } from "./chat-setup-flow.js";
import { onReaderSettingsClosed } from "./settings-mode.js";
import { createChatLiveBridge } from "./chat-live-bridge.js";
import { createChatInputImages } from "@biliscript/reader/chat/chat-input-images";
import {
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  expandSlashSkillTurn,
  type SlashSkillMeta
} from "../chat/slash-skills.js";
import {
  buildMentionInjectedOutgoingPrompt,
  collectAtMentionCandidates,
  formatMentionDisplayText,
  type BiliVideoPartItem
} from "../chat/at-mentions.js";
import {
  buildQuoteInjectedOutgoingPrompt,
  type ChatMessageQuote
} from "@biliscript/reader/chat/message-quote";
import { createChatSlashSkillsUi } from "./chat-slash-skills-ui.js";
import { createChatQuoteUi } from "./chat-quote-ui.js";
import {
  createChatInputFileIntake,
  createChatInputTextAttachments
} from "@biliscript/reader/chat/chat-input-attachments";
import { createChatAtMentionsUi } from "./chat-at-mentions-ui.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";
import { AGENT_BRIDGE_TOKEN_STORAGE_KEY } from "../agent-bridge/auth.js";
import { createChatMcpMenu, ENABLE_AGENT_BRIDGE_STORAGE_KEY } from "./chat-mcp-menu.js";
import { CHAT_MCP_PREFS_STORAGE_KEY } from "../chat/mcp-prefs.js";
import { createReaderChatComposer } from "@biliscript/reader/reader/chat-tab-composer";
import { createScrollFollowController } from "./chat-scroll-follow.js";
import { createImageSupportGate } from "../chat/image-support.js";
import { createScreenshotCaptureSession } from "../screenshot/capture-session.js";

import {
  requestSubtitleRefresh,
  isAutoAsrOnOpenSuppressed,
  setAutoAsrOnOpenSuppressed,
  setChatTabOutsideClickHandler,
  subscribeReaderPresenter
} from "./reader-bus.js";
import { activateScriptTab, consumeNoteDraftReturnTab } from "./script-tab-activation.js";
import { kickSubtitleFetch } from "../subtitle/kick-subtitle-fetch.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { ensureReaderChatStyles } from "../shared/style-injector.js";
import { ids } from "@biliscript/reader/reader/state";
import {
  ensureFullscreenOverlay,
  getFullscreenLiveOverlay,
  getLiveController,
  startLiveCompanion,
  stopLiveCompanion
} from "../live/live-companion-session.js";
import { capturePageVideoFrame } from "../live/page-video-frame-capture.js";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { getSidePanelBridgeRuntime, resolveActiveVideoUrl } from "../shared/side-panel-runtime-hooks.js";
import type { SidePanelMigrationChatDraft } from "../shared/side-panel-protocol.js";
import {
  migrationDraftImageToImagePart,
  registerChatMigrationHooks
} from "./side-panel-migration.js";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { captureHistoricalVideoFrame, type HistoricalFrameRequestSpec } from "../chat/historical-video-frame.js";
import type { VideoFrameCaptureRequest } from "@biliscript/core/ai/types";
import { seekReadingTarget } from "./sync.js";
import { nativeVideoState, syncNativeVideoToggleBar } from "./native-video-state.js";
import {
  disposeReaderPlayerSession,
  ensureReaderPlayerSession
} from "./player-session.js";
import {
  invalidateReaderUndoAction,
  syncReaderUndoCapsuleLayout
} from "./undo-controller.js";

export {
  ensureFullscreenOverlay,
  getFullscreenLiveOverlay,
  getLiveController,
  startLiveCompanion,
  stopLiveCompanion
};

ensureReaderChatStyles();

function requireChatElement(id: string): HTMLElement;
function requireChatElement<K extends keyof HTMLElementTagNameMap>(
  id: string,
  tag: K
): HTMLElementTagNameMap[K];
function requireChatElement(id: string, tag?: keyof HTMLElementTagNameMap): HTMLElement {
  const el = activeById(id);
  if (!el) {
    throw new Error(`AI 对话 tab 壳未就绪（缺少必填节点 #${id}）`);
  }
  if (tag && !isTagElement(el, tag)) {
    throw new Error(`AI 对话 tab 壳节点类型不匹配（#${id} 需要 <${tag}>）`);
  }
  return el;
}

function requireChatChild(parent: HTMLElement, selector: string): HTMLElement {
  const el = parent.querySelector<HTMLElement>(selector);
  if (!el) {
    throw new Error(`AI 对话 tab 壳未就绪（缺少必填子节点 ${selector}）`);
  }
  return el;
}

function collectChatTabElements() {
  const modelChip = requireChatElement(ids.readingChatModelChip, "button");
  return {
    root: requireChatElement(ids.readingChatRoot),
    modelChip,
    modelChipModel: requireChatChild(modelChip, ".chat-model-chip-model"),
    modelChipLevel: requireChatChild(modelChip, ".chat-model-chip-level"),
    modelPanel: requireChatElement(ids.readingChatModelPanel),
    modelPanelList: requireChatElement(ids.readingChatModelList),
    thinkingToggle: requireChatElement(ids.readingChatThinkingToggle),
    thinkingRow: requireChatElement(ids.readingChatThinkingRow),
    thinkingRowValue: requireChatElement(ids.readingChatThinkingRowValue),
    thinkingHint: activeById(ids.readingChatThinkingHint),
    webSearchPill: activeById(ids.readingChatWebSearchPill),
    toolsBtn: activeById(ids.readingChatToolsBtn, "button"),
    toolsMenu: activeById(ids.readingChatToolsMenu),
    slashSkillBtn: activeById(ids.readingChatSlashSkillBtn, "button"),
    mcpSection: activeById(ids.readingChatMcpSection),
    newChatBtn: activeById(ids.readingChatNewBtn, "button"),
    historyBtn: requireChatElement(ids.readingChatHistoryBtn, "button"),
    moreBtn: activeById(ids.readingChatMoreBtn, "button"),
    moreMenu: activeById(ids.readingChatMoreMenu),
    batchBtn: activeById(ids.readingChatBatchBtn, "button"),
    batchPopover: activeById(ids.readingChatBatchPopover),
    batchBar: activeById(ids.readingChatBatchBar),
    moreNoteDraftBtn: activeById(ids.readingChatMoreNoteDraftBtn, "button"),
    displaySettingsBtn: activeById(ids.readingChatDisplaySettingsBtn, "button"),
    lineHeightSlider: activeById(ids.readingChatLineHeight, "input"),
    lineHeightValue: activeById(ids.readingChatLineHeightValue),
    lineHeightResetBtn: activeById(ids.readingChatLineHeightResetBtn, "button"),
    paraSpacingSlider: activeById(ids.readingChatParagraphSpacing, "input"),
    paraSpacingValue: activeById(ids.readingChatParagraphSpacingValue),
    paraSpacingResetBtn: activeById(ids.readingChatParagraphSpacingResetBtn, "button"),
    historyPopover: requireChatElement(ids.readingChatHistoryPopover),
    historyList: requireChatElement(ids.readingChatHistoryList),
    historyClearBtn: activeById(ids.readingChatHistoryClearBtn, "button"),
    historyBackBtn: activeById(ids.readingChatHistoryBackBtn, "button"),
    noteDraftBtn: activeById(ids.readingChatNoteDraftBtn, "button"),
    noteDraftBadge: activeById(ids.readingChatNoteDraftBadge),
    noteDraftDrawer: activeById(ids.readingChatNoteDraftDrawer),
    noteDraftBackBtn: activeById(ids.readingChatNoteDraftBackBtn, "button"),
    noteDraftCount: activeById(ids.readingChatNoteDraftCount),
    noteDraftModePreviewBtn: activeById(ids.readingChatNoteDraftModePreviewBtn, "button"),
    noteDraftModeEditBtn: activeById(ids.readingChatNoteDraftModeEditBtn, "button"),
    noteDraftPreview: activeById(ids.readingChatNoteDraftPreview),
    noteDraftEditor: activeById(ids.readingChatNoteDraftEditor, "textarea"),
    noteDraftClearBtn: activeById(ids.readingChatNoteDraftClearBtn, "button"),
    noteDraftCopyBtn: activeById(ids.readingChatNoteDraftCopyBtn, "button"),
    noteDraftExportBtn: activeById(ids.readingChatNoteDraftExportBtn, "button"),
    messages: requireChatElement(ids.readingChatMessages),
    selectionPop: activeById(ids.readingChatSelectionPop),
    scrollBottomBtn: requireChatElement(ids.readingChatScrollBottomBtn, "button"),
    noteBar: activeById(ids.readingChatNoteBar),
    slashMenu: activeById(ids.readingChatSlashMenu),
    mentionMenu: activeById(ids.readingChatMentionMenu),
    mentionBar: activeById(ids.readingChatMentionBar),
    quoteBar: activeById(ids.readingChatQuoteBar),
    input: requireChatElement(ids.readingChatInput, "textarea"),
    imageStrip: activeById(ids.readingChatImageStrip),
    fileStrip: activeById(ids.readingChatFileStrip),
    attachBtn: activeById(ids.readingChatAttachBtn, "button"),
    screenshotBtn: activeById(ids.readingChatScreenshotBtn, "button"),
    fileInput: activeById(ids.readingChatFileInput, "input"),
    sendBtn: requireChatElement(ids.readingChatSendBtn, "button"),
    nativeVideoBar: activeById(ids.readingChatNativeVideoBar),
    nativeVideoToggle: activeById(ids.readingChatNativeVideoToggle, "button"),
    nativeVideoReason: activeById(ids.readingChatNativeVideoReason),
    nativeVideoNotice: activeById(ids.readingChatNativeVideoNotice),
    asrNotice: activeById(ids.readingChatAsrNotice),
    liveStatus: activeById(ids.readingChatLiveStatus),
    intentCard: activeById(ids.readingChatIntent),
    speechVolume: activeById(ids.readingChatSpeechVolume),
    speechVolumeInput: activeById(ids.readingChatSpeechVolumeInput, "input"),
    speechVolumeValue: activeById(ids.readingChatSpeechVolumeValue),
    speechVolumeResetBtn: activeById(ids.readingChatSpeechVolumeResetBtn, "button")
  };
}

const els = collectChatTabElements();
const surfaceStack = createChatSurfaceStack();

function getNativeVideoBarElements() {
  return {
    bar: els.nativeVideoBar,
    toggle: els.nativeVideoToggle,
    reason: els.nativeVideoReason,
    notice: els.nativeVideoNotice
  };
}

function getSelectedChatProviderForNativeVideo(): {
  providerId: string;
  provider: { protocol?: string; baseUrl?: string } | null;
} {
  const providerId = parseModelOptionValue(modelPanel.getSelectedValue()).providerId;
  if (!providerId) {
    return { providerId: "", provider: null };
  }
  const matched = chatSessionState.providers.find((item) => item.id === providerId);
  if (matched && typeof matched.protocol === "string" && matched.protocol.trim()) {
    return {
      providerId,
      provider: {
        protocol: matched.protocol,
        ...(typeof matched.baseUrl === "string" ? { baseUrl: matched.baseUrl } : {})
      }
    };
  }
  return { providerId, provider: null };
}

function isChatNativeVideoActive(): boolean {
  return nativeVideoState.isActive("chat");
}

function getChatNativeVideoPayload() {
  return nativeVideoState.getActivePayload("chat");
}

function syncChatNativeVideoUi(): void {
  syncNativeVideoToggleBar(getNativeVideoBarElements(), nativeVideoState.getState(), "chat");
}

function refreshChatNativeVideoEligibility(): void {
  const { providerId, provider } = getSelectedChatProviderForNativeVideo();
  if (!providerId) {
    nativeVideoState.setChatProvider(null, state.clip);
    void nativeVideoState.refresh(() => state.clip);
    return;
  }
  if (provider) {
    nativeVideoState.setChatProvider(provider, state.clip);
    return;
  }
  void nativeVideoState.refresh(() => state.clip, { providerId });
}

let initialized = false;
let eventsBound = false;
let sessionGeneration = 0;
let initInFlight: Promise<void> | null = null;
let syncMoreMenuSlidersFromState = (): void => {};
let syncMoreMenuSlidersPatch = (_patch: ChatDisplaySettingsPatch): void => {};
let sessionClosed = false;

const suggestionsSlot = createChatSuggestionsSlot({
  messages: els.messages,
  id: ids.readingChatSuggestions,
  onPick: (prompt) => {
    void composer.sendViaInputBox(prompt);
  }
});

function syncToolsVideoContextItems(): void {
  const isVideo = Boolean(
    chatSessionState.contextData && chatSessionState.contextData.isVideoContext !== false
  );
  if (els.slashSkillBtn) {
    els.slashSkillBtn.hidden = !isVideo;
  }
  noteBar.refresh();
}

const noteBar = createChatNoteBar({
  host: els.noteBar,
  hasSelectableModels: () => modelPanel.hasSelectableModels(),
  surfaceStack,
  onPickVideoNote: () => {
    surfaceStack.close("tools", { restoreFocus: false });
    void runVideoNotePrompt();
  }
});

const feedback = createReaderChatFeedback({
  messages: els.messages,
  inputCard: els.input.closest(".chat-input-card"),
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (handle) => window.clearTimeout(handle),
  scrollToBottom: () => chatDomain.scrollToBottom(false, { smoothFollow: true }),
  onOpenSettings: (settingsTarget) => liveBridge.openChatSettings(settingsTarget)
});
const {
  messagesNotice,
  inputNotice,
  clearAllNotices,
  showConversationContextError,
  removeCenteredState
} = feedback;

const liveBridge = createChatLiveBridge({
  liveStatusRoot: els.liveStatus,
  getTimestampNavDeps: () => chatDomain.getTimestampNavDeps(),
  showNotice: (message, autoHideMs) => messagesNotice.show(message, autoHideMs),
  stopSpeech: () => chatDomain.stopSpeech(),
  isTurnActive: () => chatDomain.isTurnActive(),
  stopActiveStream: () => chatDomain.stopActiveStream(),
  updateSendBtnState: () => composer.updateSendBtnState(),
  hideHistoryPopover: () => surfaceStack.close("history", { focus: "none" }),
  hideMoreMenu: () => surfaceStack.close("more")
});

const inputImages = createChatInputImages({
  strip: els.imageStrip,
  isStreaming: () => chatDomain.isStreaming(),
  onReject: (message) => messagesNotice.show(message, 4000),
  onPendingChange: () => composer.updateSendBtnState(),
  focusInput: () => els.input.focus({ preventScroll: true })
});

const slashSkillsUi = createChatSlashSkillsUi({
  input: els.input,
  menu: els.slashMenu,
  storage: chrome.storage.local,
  isVideoContextAvailable: () => chatSessionState.contextData?.isVideoContext !== false,
  surfaceStack,
  onAttachedChange: () => composer.autosizeInput(),
  onInputMutated: () => composer.autosizeInput()
});

let pendingMentionIds: string[] = [];

async function loadCurrentBiliPartsForMentions(): Promise<BiliVideoPartItem[]> {
  if (state.clip.site !== "bilibili" || !state.clip.bvid || (state.clip.pageCount || 1) <= 1) {
    return [];
  }
  const resp = await sendRuntimeMessage({
    type: "fetch-json",
    url: `https://api.bilibili.com/x/player/pagelist?bvid=${encodeURIComponent(state.clip.bvid)}`
  }).catch(() => null);
  const rawList =
    resp?.ok && resp.data && typeof resp.data === "object" && Array.isArray((resp.data as { data?: unknown }).data)
      ? ((resp.data as { data: unknown[] }).data)
      : [];
  return rawList
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => ({
      cid: String(item.cid ?? "").trim(),
      page: Number(item.page ?? 0) || 0,
      part: String(item.part ?? "").trim(),
      duration: Number(item.duration ?? 0) || 0
    }))
    .filter((item) => item.page > 0);
}

const atMentionsUi = createChatAtMentionsUi({
  input: els.input,
  menu: els.mentionMenu,
  mentionBar: els.mentionBar,
  isVideoContextAvailable: () => chatSessionState.contextData?.isVideoContext !== false,
  loadCandidates: () => {
    const store = resolveActiveSubtitleStore();
    return collectAtMentionCandidates({
      currentSite: state.clip.site,
      currentBvid: state.clip.bvid,
      currentCid: state.clip.cid,
      currentPageIndex: state.clip.pageIndex,
      currentTitle: state.clip.title,
      subtitleSegmentationStrategy: state.settings?.subtitleSegmentationStrategy,
      listPageRecords: () => store.listPageRecords(),
      listConversationMetas: () => store.listConversationMetas(),
      listNoteHighlights: () => store.listNoteHighlights(),
      listOpenTabs: async () => {
        const resp = await sendRuntimeMessage({ type: "cross-video-tab", op: "list" }).catch(() => null);
        return resp?.ok && Array.isArray(resp.tabs) ? resp.tabs : [];
      },
      listCurrentBiliParts: loadCurrentBiliPartsForMentions
    });
  },
  onAttachedChange: () => composer.autosizeInput(),
  onInputMutated: () => {
    slashSkillsUi.syncFromInput();
    composer.autosizeInput();
  },
  surfaceStack
});

const chatMcpMenu = createChatMcpMenu({
  container: els.mcpSection,
  storage: chrome.storage.local,
  syncStorage: chrome.storage.sync,
  onOpenSettings: () => {
    surfaceStack.close("tools", { restoreFocus: false });
    liveBridge.openChatSettings("agent");
  },
  onRequestCloseMenu: () => {
    surfaceStack.close("tools", { restoreFocus: true });
  },
  onNotice: (message, autoHideMs) => messagesNotice.show(message, autoHideMs)
});

function expandSlashSkillForCurrentContext(skill: SlashSkillMeta, userInput: string) {
  const site = chatSessionState.contextData?.site ?? state.clip.site;
  const caps = getSiteCapabilities(site);
  return expandSlashSkillTurn(skill, userInput, {
    site,
    supportsHotComments: caps.supportsHotComments,
    includeComments: caps.supportsHotComments,
    supportsDanmaku: caps.supportsDanmaku,
    includeDanmaku: caps.supportsDanmaku,
    notePromptPreset: state.settings?.notePromptPreset,
    noteCustomPrompt: state.settings?.noteCustomPrompt,
    noteIncludeKeyframes: Boolean(state.settings?.noteIncludeKeyframes),
    customSkills: slashSkillsUi.getCustomSkills()
  });
}

const inputTextFiles = createChatInputTextAttachments({
  strip: els.fileStrip,
  isStreaming: () => chatDomain.isStreaming(),
  onReject: (message) => messagesNotice.show(message, 4000),
  onPendingChange: () => composer.updateSendBtnState(),
  onChange: () => composer.updateSendBtnState(),
  focusInput: () => els.input.focus({ preventScroll: true })
});

const fileIntake = createChatInputFileIntake({
  inputCard: els.input.closest<HTMLElement>(".chat-input-card"),
  attachBtn: els.attachBtn,
  fileInput: els.fileInput,
  inputImages,
  inputTextFiles,
  onAttachClick: () => surfaceStack.close("tools", { restoreFocus: false })
});

let pendingQuote: ChatMessageQuote | null = null;
let lastObservedConversationId = chatSessionState.currentConversationId;

const chatQuoteUi = createChatQuoteUi({
  root: els.root,
  messages: els.messages,
  selectionPop: els.selectionPop,
  quoteBar: els.quoteBar,
  input: els.input,
  isSelectionAllowed: () =>
    !state.reader.readingSettingsExpanded &&
    Boolean(els.historyPopover.hidden) &&
    (!els.noteDraftDrawer || Boolean(els.noteDraftDrawer.hidden)),
  onQuoteChange: () => composer.updateSendBtnState()
});

let liveCredentialReady = false;

function isLiveCompanionAllowed(): boolean {
  return supportsLiveCompanion() && getSiteCapabilities(state.clip.site).supportsLiveCompanion;
}

function isLiveCompanionCredentialReady(): boolean {
  return isLiveCompanionAllowed() && liveCredentialReady;
}

const composerLiveProps = liveBridge.getComposerLiveProps();

const composer = createReaderChatComposer({
  els: {
    input: els.input,
    sendBtn: els.sendBtn
  },
  chatRuntime: {
    sendTurn: (text, options) => {
      clearPendingQuickActionRetry();
      setupFlow.clearViewHold();
      return chatDomain.sendTurn(text, options);
    },
    isTurnActive: () => chatDomain.isTurnActive(),
    stopActiveStream: () => {
      chatDomain.stopActiveStream();
    }
  },
  onPasteImage: (e) => fileIntake.handlePaste(e),
  onCancelSubtitleWait: () => chatDomain.cancelSubtitleWait(),
  onNotice: messagesNotice.show,
  isImageProcessing: () => inputImages.isPending(),
  hasInputImages: () => inputImages.count() > 0,
  hasAttachedSkill: () => slashSkillsUi.hasAttachedSkill() || atMentionsUi.hasAttachedMentions(),
  onInputKeyDown: (e) => {
    if (atMentionsUi.isMenuOpen()) {
      return atMentionsUi.handleInputKeyDown(e);
    }
    if (slashSkillsUi.isMenuOpen()) {
      return slashSkillsUi.handleInputKeyDown(e);
    }
    return (
      atMentionsUi.handleInputKeyDown(e) ||
      slashSkillsUi.handleInputKeyDown(e) ||
      chatQuoteUi.handleInputKeyDown(e)
    );
  },
  isAttachmentProcessing: () => inputTextFiles.isPending(),
  hasInputAttachments: () => inputTextFiles.count() > 0,
  hasInputQuote: () => chatQuoteUi.hasQuote(),
  prepareManualPrompt: (text) => explainIntentController.buildFollowUpPrompt(text),
  prepareManualSend: (rawText) => {
    const attached = slashSkillsUi.getAttachedSkill();
    const attachedMentions = atMentionsUi.getAttachedMentions();
    const attachedQuote = chatQuoteUi.getQuote();
    pendingMentionIds = attachedMentions.map((item) => item.id);
    pendingQuote = attachedQuote;
    if (!attached && !attachedMentions.length && !attachedQuote) {
      return null;
    }
    const rawSupplement = attached ? slashSkillsUi.extractSupplement(rawText) : rawText;
    const supplement = rawSupplement.trim() ? explainIntentController.buildFollowUpPrompt(rawSupplement) : "";
    if (attached) {
      const expanded = expandSlashSkillForCurrentContext(attached, supplement);
      let outgoingPrompt = attachedMentions.length
        ? buildMentionInjectedOutgoingPrompt(expanded.outgoingPrompt, attachedMentions)
        : expanded.outgoingPrompt;
      if (attachedQuote) {
        outgoingPrompt = buildQuoteInjectedOutgoingPrompt(outgoingPrompt, attachedQuote);
      }
      const displayUserInput = attachedMentions.length
        ? formatMentionDisplayText(expanded.userInput, attachedMentions)
        : expanded.userInput;
      return {
        text: expanded.historyContent,
        options: {
          slashSkill: expanded.skillMeta,
          userInput: displayUserInput,
          ...(attachedQuote ? { quote: attachedQuote } : {}),
          outgoingPrompt,
          turnKind: expanded.turnKind,
          forceWebSearch: expanded.forceWebSearch,
          ...(isVideoNoteTurn(expanded.turnKind)
            ? { expectedClipSignature: captureLiveClipSignature() }
            : {})
        }
      };
    }
    if (attachedMentions.length) {
      let outgoingPrompt = buildMentionInjectedOutgoingPrompt(supplement, attachedMentions);
      if (attachedQuote) {
        outgoingPrompt = buildQuoteInjectedOutgoingPrompt(outgoingPrompt, attachedQuote);
      }
      return {
        text: formatMentionDisplayText(supplement || rawText, attachedMentions),
        options: {
          ...(attachedQuote ? { quote: attachedQuote } : {}),
          outgoingPrompt
        }
      };
    }
    const displayText = supplement || rawText.trim();
    return {
      text: displayText,
      options: {
        ...(attachedQuote ? { quote: attachedQuote } : {}),
        outgoingPrompt: buildQuoteInjectedOutgoingPrompt(displayText, attachedQuote)
      }
    };
  },
  getManualPromptAnchor: () => explainIntentController.getPendingFollowUpAnchor(),
  onManualPromptAccepted: () => {
    explainIntentController.completePendingFollowUp();
    if (pendingMentionIds.length) {
      const consumedIds = pendingMentionIds;
      pendingMentionIds = [];
      atMentionsUi.consumeAttachedMentions(consumedIds);
    }
    if (pendingQuote) {
      const consumedQuote = pendingQuote;
      pendingQuote = null;
      chatQuoteUi.consumeQuote(consumedQuote);
    }
    slashSkillsUi.syncFromInput();
  },
  ...(composerLiveProps.onStartLive
    ? {
        getLiveState: () =>
          isLiveCompanionAllowed() ? composerLiveProps.getLiveState() : "idle",
        canStartLive: () => isLiveCompanionCredentialReady(),
        onStartLive: () => {
          if (isLiveCompanionCredentialReady()) {
            composerLiveProps.onStartLive();
          }
        }
      }
    : {})
});

const explainIntentController = createExplainIntentController({
  card: els.intentCard,
  sendPrompt: (prompt, options) =>
    composer.sendViaInputBox(prompt, {
      preserveDraft: true,
      restoreOnReject: true,
      ...(options?.interactionAnchor ? { interactionAnchor: options.interactionAnchor } : {})
    }),
  isTurnActive: () => chatDomain.isTurnActive(),
  onNotice: messagesNotice.show,
  onFocusInput: () => els.input?.focus?.({ preventScroll: true })
});

const imageSupportGate = createImageSupportGate({
  getSelectedModelValue: () => modelPanel.getSelectedValue(),
  notify: (message) => messagesNotice.show(message, 4000)
});

const screenshotSession = createScreenshotCaptureSession({
  isStreaming: () => chatDomain.isStreaming(),
  getImageCount: () => inputImages.count(),
  onCaptured: (file) => {
    inputImages.addFiles([file]);
    imageSupportGate.check([{ mime: "image/png", data: "" }]);
  },
  onNotice: (message, autoHideMs) => messagesNotice.show(message, autoHideMs),
  focusInput: () => els.input.focus({ preventScroll: true }),
  getTheme: () => (state.reader.readingTheme === "dark" ? "dark" : "light"),
  getPalette: () => (state.reader.readingPalette === "editorial" ? "editorial" : "flyme")
});

const { controller: playerController } = ensureReaderPlayerSession();

const setupFlow = createChatSetupFlow({
  isSessionClosed: () => sessionClosed,
  isInitialized: () => initialized,
  hasSelectableModels: () => modelPanel.hasSelectableModels(),
  resolveSetupTarget: () => modelPanel.resolveSetupTarget(),
  reloadModelPanel: () => modelPanel.reload(),
  renderInitialState: () => chatDomain.renderInitialState(),
  autosizeInput: () => composer.autosizeInput(),
  focusInput: () => els.input?.focus?.({ preventScroll: true }),
  showNotice: messagesNotice.show
});

const chatDomain = createChatTabDomain({
  messages: els.messages,
  input: els.input,
  ui: {
    setStreamingUiState: composer.setStreamingUiState,
    messagesNotice,
    inputNotice,
    hideHistoryPopover: () => surfaceStack.close("history", { focus: "trigger" }),
    removeCenteredState,
    removeSuggestions: () => {
      suggestionsSlot.clear({ animate: true });
      noteBar.refresh();
    },
    autosizeInput: composer.autosizeInput,
    onTurnFailedRestoreDraft: ({ text, images, attachments, slashSkill, userInput, quote }) => {
      if (els.input.value.trim() === "") {
        if (slashSkill) {
          const supplement = String(userInput ?? "").trim();
          els.input.value = supplement ? `/${slashSkill.command} ${supplement}` : `/${slashSkill.command} `;
          slashSkillsUi.syncFromInput();
        } else if (text) {
          els.input.value = text;
        }
      }
      if (quote && !chatQuoteUi.hasQuote()) {
        chatQuoteUi.restoreQuote(quote);
      }
      if (inputImages.count() === 0 && !inputImages.isPending() && images.length > 0) {
        inputImages.restoreImages(images);
      }
      if (inputTextFiles.count() === 0 && !inputTextFiles.isPending() && attachments && attachments.length > 0) {
        inputTextFiles.restoreAttachments(attachments);
      }
      composer.autosizeInput();
    },
    onSetupRequired: setupFlow.showSetupAction
  },
  view: {
    hasSelectableModels: () => modelPanel.hasSelectableModels(),
    getSetupStateHtml: () => setupFlow.setupStateHtml(),
    focusSetupAction: () => activeById(ids.readingChatOpenSettings)?.focus({ preventScroll: true }),
    getInputImageCount: () => inputImages.count(),
    clearInputImages: () => inputImages.clear(),
    getInputAttachmentCount: () => inputTextFiles.count(),
    clearInputAttachments: () => inputTextFiles.clear(),
    suggestions: {
      refresh: () => {
        suggestionsSlot.refresh();
        noteBar.refresh();
      },
      clear: () => {
        suggestionsSlot.clear();
        noteBar.refresh();
      },
      reset: () => {
        suggestionsSlot.reset();
        noteBar.refresh();
      }
    },
    resetScrollFollow: () => scrollFollow.reset(),
    prepareForNewConversation: (opts) => {
      clearPendingQuickActionRetry();
      setupFlow.invalidate();
      surfaceStack.closeAll("new-chat");
      lastObservedConversationId = "";
      chatDomain.cancelUserMessageEdit();
      if (!opts?.preserveDraft) {
        slashSkillsUi.clearAttachedSkill();
        atMentionsUi.clearAttachedMentions();
        pendingQuote = null;
        chatQuoteUi.hidePop({ immediate: true });
        chatQuoteUi.clearQuote();
      }
    },
    seekReadingTarget: (seconds) => seekReadingTarget(seconds)
  },
  onConversationChanged: (change) => {
    clearPendingQuickActionRetry();
    const currentId = chatSessionState.currentConversationId;
    const switchedAway =
      Boolean(change.resetView || change.historyCleared) ||
      (lastObservedConversationId !== "" && currentId !== lastObservedConversationId);
    lastObservedConversationId = currentId;
    if (switchedAway) {
      pendingQuote = null;
      chatQuoteUi.hidePop({ immediate: true });
      chatQuoteUi.clearQuote();
    }
    if (change.historyCleared) {
      lists.settlePendingDeletion();
    }
    lists.renderHistoryList();
    noteBar.refresh();
    void noteDraftDrawer.refresh();
    if (change.historyCleared) {
      els.historyList.querySelector<HTMLButtonElement>(".chat-history-start-new")?.focus({ preventScroll: true });
    }
  },
  onContextNotice: (notice) => {
    if (notice.kind === "pending") {
      messagesNotice.show(notice.message);
    } else if (notice.kind === "clear") {
      clearAllNotices();
    } else {
      showConversationContextError(notice.message);
    }
  },
  renderHistoryList: () => lists.renderHistoryList(),
  storage: chrome.storage.local,
  clip: () => state.clip,
  settings: () => state.settings,
  getPageUrl: resolveActiveVideoUrl,
  isSessionClosed: () => sessionClosed,
  isReaderTranscribing,
  asrNotice: els.asrNotice,
  pageBvid: () => extractVideoId(resolveActiveVideoUrl()),
  startSubtitleFetch,
  subscribeStatusPhase: subscribeSubtitleStatusPhase,
  onWaitingChange: (waiting) => composer.setSubtitleWaitUi(waiting),
  hasPendingAutoResume: () => Boolean(pendingQuickActionRetry),
  startManualAsr,
  ensureOnDemandAsr: () => ensureOnDemandAsrSubtitle({ isStillActive: () => !sessionClosed }),
  onRetrySubtitleReady: async () => {
    const pending = pendingQuickActionRetry;
    if (!pending) {
      return false;
    }
    if (
      sessionClosed ||
      pending.clipSignature !== (state.clip.currentClipSignature || computeCurrentClipSignature(resolveActiveVideoUrl())) ||
      isPinnedContextStrict(chatSessionState.currentConversationMeta) ||
      chatDomain.isTurnActive()
    ) {
      if (
        sessionClosed ||
        pending.clipSignature !== (state.clip.currentClipSignature || computeCurrentClipSignature(resolveActiveVideoUrl()))
      ) {
        clearPendingQuickActionRetry();
      }
      return false;
    }
    clearPendingQuickActionRetry();
    return composer.sendDetachedPrompt(pending.prompt, {
      turnKind: pending.turnKind,
      expectedClipSignature: pending.expectedClipSignature
    });
  },
  getProviderId: () => parseModelOptionValue(modelPanel.getSelectedValue()).providerId,
  getSelectedModel: () => parseModelOptionValue(modelPanel.getSelectedValue()).model,
  resolveCurrentProviderOrigin: resolveCurrentChatProviderOrigin,
  onSettingsClosed: onReaderSettingsClosed,
  getInputImages: () => inputImages.getImages(),
  takeInputImages: (snapshot) => {
    const images = inputImages.takeImages(snapshot);
    imageSupportGate.check(images);
    return images;
  },
  getInputAttachments: () => inputTextFiles.getAttachments(),
  takeInputAttachments: (snapshot) => inputTextFiles.takeAttachments(snapshot),
  getInputQuote: () => chatQuoteUi.getQuote(),
  takeInputQuote: (snapshot) => chatQuoteUi.consumeQuote(snapshot),
  canUseVideoFrameTool: () => imageSupportGate.supportsImages(),
  executePlayerControl: (command) => playerController.executeCommand(command),
  isNativeVideoActive: isChatNativeVideoActive,
  getNativeVideoPayload: getChatNativeVideoPayload,
  onDisableNativeVideo: () => {
    nativeVideoState.setEnabled(false);
  },
  getPlaybackCursorSeconds: () => {
    const bridge = getSidePanelBridgeRuntime();
    if (bridge) {
      const remoteTime = Number(bridge.getPlaybackState().currentTime);
      return Number.isFinite(remoteTime) && remoteTime >= 0 ? remoteTime : undefined;
    }
    const video =
      state.clip.site === "youtube"
        ? getSiteRuntimeVideoElement()
        : getSiteRuntimeVideoElement() || state.reader.readingVideoEl;
    const currentTime = video?.currentTime;
    return typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime >= 0
      ? currentTime
      : undefined;
  },
  captureCurrentVideoFrame: async (request?: VideoFrameCaptureRequest, signal?: AbortSignal) => {
    const bridge = getSidePanelBridgeRuntime();
    if (bridge) {
      return bridge.captureVideoFrames(
        {
          ...(request !== undefined ? { request } : {}),
          site: state.clip.site,
          bvid: state.clip.bvid,
          cid: state.clip.cid,
          ...(state.clip.contentKind !== "ugc" ? { contentKind: state.clip.contentKind } : {}),
          ...(state.clip.aid ? { aid: state.clip.aid } : {}),
          ...(state.clip.epId ? { epId: state.clip.epId } : {})
        },
        signal
      );
    }
    if (request === undefined || (typeof request === "object" && !("times" in request))) {
      const detail = typeof request === "object" ? request.detail : undefined;
      const frame = await capturePageVideoFrame({
        getVideo: getSiteRuntimeVideoElement,
        ...(detail !== undefined ? { detail } : {})
      });
      return {
        image: { mime: "image/jpeg", data: bytesToBase64(frame.jpegBytes) },
        currentTime: frame.currentTime,
        detail: frame.detail,
        sourceResolution: frame.sourceResolution,
        outputResolution: frame.outputResolution,
        ...(frame.qualityWarning !== undefined ? { qualityWarning: frame.qualityWarning } : {})
      };
    }
    if (!getSiteCapabilities(state.clip.site).supportsHistoricalFrameCapture) {
      throw new Error(`当前站点不支持历史时间点截帧: ${state.clip.site}`);
    }
    const spec: HistoricalFrameRequestSpec =
      typeof request === "number" ? { times: [request], spanSeconds: 0 } : request;
    const frames = await captureHistoricalVideoFrame(
      {
        site: state.clip.site,
        bvid: state.clip.bvid,
        cid: state.clip.cid,
        times: spec.times,
        ...(spec.spanSeconds !== undefined ? { spanSeconds: spec.spanSeconds } : {}),
        ...(spec.maxFrames !== undefined ? { maxFrames: spec.maxFrames } : {}),
        ...(spec.detail !== undefined ? { detail: spec.detail } : {})
      },
      signal !== undefined ? { signal } : {}
    );
    return frames.map((frame) => ({
      image: { mime: "image/jpeg", data: bytesToBase64(frame.jpegBytes) },
      currentTime: frame.currentTime,
      ...(frame.targetTime !== undefined ? { targetTime: frame.targetTime } : {}),
      ...(frame.anchorTime !== undefined ? { anchorTime: frame.anchorTime } : {}),
      detail: frame.detail,
      sourceResolution: frame.sourceResolution,
      outputResolution: frame.outputResolution,
      ...(frame.qualityWarning !== undefined ? { qualityWarning: frame.qualityWarning } : {})
    }));
  },
  getSpeechVolume: () => CHAT_DISPLAY_SLIDER_SPECS.speechVoiceVolume.normalize(state.settings?.speechVoiceVolume) / 100,
  connectPort: async () => {
    if (sessionClosed) {
      throw new Error("阅读模式已关闭，对话已中止。");
    }
    await sendRuntimeMessage({ type: "ensure-offscreen-chat" }).catch(() => null);
    return chrome.runtime.connect({ name: OFFSCREEN_CHAT_PORT_NAME });
  },
  isLiveActive: () => isLiveCompanionAllowed() && liveBridge.isActive(),
  onAppendToNote: (historyIndex, raw) => noteDraftDrawer.appendReply(historyIndex, raw),
  getNoteExportTarget: () => normalizeNoteExportTarget(state.settings?.noteExportTarget),
  expandSlashSkill: (skill, userInput) => expandSlashSkillForCurrentContext(skill, userInput),
  getAvailableSlashSkills: () => slashSkillsUi.getAllSkills(),
  consumeAttachedSlashSkill: (expectedSkillId) => slashSkillsUi.consumeAttachedSkill(expectedSkillId),
  getMcpSelection: () => chatMcpMenu.getSelection(),
  onTurnCommitted: (info) => {
    const activeUrl = resolveActiveVideoUrl();
    const committedShortsVideoId = isYoutubeShortsPage(activeUrl) ? extractYoutubeVideoId(activeUrl) : "";
    if (committedShortsVideoId) {
      shortsSwipeCoordinator.clearDraft(committedShortsVideoId);
    }
    resolvePendingBatchTurnFromCommit(info);
    void handleCommittedChatTurnForNotes(info, {
      isSessionClosed: () => sessionClosed,
      onNotice: (message, autoHideMs, options) => messagesNotice.show(message, autoHideMs, options)
    });
  },
  onTurnFailed: (info) => {
    resolvePendingBatchTurnFromFailure(info.error);
  },
  onLiveContextSynced: () => {
    if (!pendingBatchNavigation) {
      return;
    }
    const current = getCurrentBatchVideoState();
    if (
      !pendingBatchNavigation.leftOrigin &&
      !doesBatchItemMatchVideo(pendingBatchNavigation.item, current) &&
      doesBatchItemMatchVideo(pendingBatchNavigation.originItem, current)
    ) {
      return;
    }
    pendingBatchNavigation.leftOrigin = true;
    pendingBatchNavigation.contextSynced = true;
    void tryFulfillPendingBatchNavigation();
  }
});

let pendingBatchTurn: {
  resolve: (result: BatchSummaryTurnResult) => void;
} | null = null;
let pendingClipSwitchSignature = "";
let pendingBatchNavigationSeq = 0;
let pendingBatchNavigation: {
  readonly seq: number;
  readonly item: BatchSummaryItem;
  readonly originItem: Pick<BatchSummaryItem, "videoKey" | "bvid" | "pageIndex" | "url">;
  readonly conversationId: string;
  leftOrigin: boolean;
  contextSynced: boolean;
} | null = null;

function clearPendingBatchNavigation(): void {
  pendingBatchNavigationSeq += 1;
  pendingBatchNavigation = null;
}

async function openBatchSummaryConversation(
  conversationId: string,
  verify?: () => boolean
): Promise<boolean> {
  if (verify && !verify()) {
    return false;
  }
  if (chatSessionState.currentConversationId === conversationId) {
    return true;
  }
  if (!chatSessionState.savedConversations.some((item) => item.id === conversationId)) {
    await chatDomain.loadConversations().catch(() => {});
  }
  if (verify && !verify()) {
    return false;
  }
  const opened = await chatDomain.openConversation(conversationId);
  if (opened) {
    pendingQuote = null;
    lastObservedConversationId = chatSessionState.currentConversationId;
    chatQuoteUi.hidePop({ immediate: true });
    chatQuoteUi.clearQuote();
  }
  return opened;
}

async function tryFulfillPendingBatchNavigation(): Promise<void> {
  const target = pendingBatchNavigation;
  if (!target || sessionClosed || batchController.isActive()) {
    return;
  }
  if (pendingClipSwitchSignature || !target.contextSynced) {
    return;
  }
  const current = getCurrentBatchVideoState();
  if (!doesBatchItemMatchVideo(target.item, current)) {
    if (!target.leftOrigin && doesBatchItemMatchVideo(target.originItem, current)) {
      return;
    }
    if (hasIdentifiableBatchVideo(current)) {
      clearPendingBatchNavigation();
    }
    return;
  }
  const expectedSeq = target.seq;
  pendingBatchNavigation = null;
  await openBatchSummaryConversation(
    target.conversationId,
    () =>
      !sessionClosed &&
      !batchController.isActive() &&
      pendingBatchNavigation === null &&
      pendingBatchNavigationSeq === expectedSeq &&
      doesBatchItemMatchVideo(target.item, getCurrentBatchVideoState())
  );
}

function settlePendingBatchTurn(result: BatchSummaryTurnResult): void {
  const waiter = pendingBatchTurn;
  if (!waiter) return;
  pendingBatchTurn = null;
  waiter.resolve(result);
}

function resolvePendingBatchTurnFromCommit(info: {
  stopped: boolean;
  conversationId?: string;
  persistPromise?: Promise<void>;
}): void {
  const waiter = pendingBatchTurn;
  if (!waiter) return;
  pendingBatchTurn = null;
  const finish = () => {
    waiter.resolve({
      ok: true,
      stopped: info.stopped,
      ...(info.conversationId ? { conversationId: info.conversationId } : {})
    });
  };
  if (info.persistPromise) {
    void info.persistPromise.then(finish, finish);
    return;
  }
  finish();
}

function resolvePendingBatchTurnFromFailure(error: string): void {
  settlePendingBatchTurn({ ok: false, error: error || "总结生成失败" });
}

function readBatchHostUrl(): string {
  if (getSidePanelBridgeRuntime()) {
    return resolveActiveVideoUrl();
  }
  const openerWin = getOpenerWindow();
  return openerWin?.location?.href || location.href;
}

function resolveBatchClipSignature(url: string): string {
  if (getSidePanelBridgeRuntime()) {
    const clipUrl = String(state.clip.currentUrl || "").trim();
    const clipSig = String(state.clip.currentClipSignature || "").trim();
    if (clipSig && (!url || clipUrl === url)) {
      return clipSig;
    }
  }
  return computeCurrentClipSignature(url);
}

function syncBatchAutoAsrSuppression(suppressed: boolean): void {
  setAutoAsrOnOpenSuppressed(suppressed);
  const bridge = getSidePanelBridgeRuntime();
  if (bridge) {
    void bridge.setAutoAsrSuppressed(suppressed).catch(() => {});
  }
}

function waitForBatchContextReady(opts: {
  isCancelled: () => boolean;
  timeoutMs: number;
  signal?: AbortSignal;
  previousVideo?: BatchPreviousVideoIdentity;
}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (opts.isCancelled() || opts.signal?.aborted || sessionClosed) {
      resolve(false);
      return;
    }
    let finished = false;
    let loading = false;
    let kickedFetch = false;
    let timer = 0;
    let poll = 0;
    let unsubPresenter: (() => void) | null = null;
    let unsubSettled: (() => void) | null = null;
    const onAbort = () => finish(false);
    const cleanup = () => {
      if (timer) window.clearTimeout(timer);
      if (poll) window.clearInterval(poll);
      unsubPresenter?.();
      unsubSettled?.();
      opts.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (ok: boolean) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(ok);
    };
    const check = () => {
      if (finished || loading) return;
      if (opts.isCancelled() || opts.signal?.aborted || sessionClosed) {
        finish(false);
        return;
      }
      const hostUrl = readBatchHostUrl();
      const site = detectSiteFromUrl(hostUrl);
      const expectedSig = resolveBatchClipSignature(hostUrl);
      if (pendingClipSwitchSignature && expectedSig && pendingClipSwitchSignature === expectedSig) {
        return;
      }
      const clipSig = String(state.clip.currentClipSignature || "");
      if (expectedSig && clipSig !== expectedSig) {
        return;
      }
      const fetchState = state.clip.subtitleFetchState;
      if (fetchState === "idle") {
        if (!kickedFetch) {
          kickedFetch = true;
          void startSubtitleFetch();
        }
        return;
      }
      if (fetchState === "loading" || isReaderTranscribing()) {
        return;
      }
      const urlBvid = extractVideoId(hostUrl);
      const clipBvid = String(state.clip.bvid || "").trim();
      if (urlBvid && clipBvid !== urlBvid) {
        return;
      }
      const urlPageIndex = site === "bilibili" ? extractPageIndex(hostUrl) : 1;
      if (site === "bilibili" && state.clip.pageIndex !== urlPageIndex) {
        return;
      }
      if (
        opts.previousVideo &&
        opts.previousVideo.signature &&
        expectedSig &&
        opts.previousVideo.signature !== expectedSig
      ) {
        const clipCid = String(state.clip.cid || "").trim();
        if (clipCid && opts.previousVideo.cid && clipCid === opts.previousVideo.cid) {
          return;
        }
        if (
          !urlBvid &&
          clipBvid &&
          opts.previousVideo.bvid &&
          clipBvid === opts.previousVideo.bvid &&
          (state.clip.pageIndex || 1) === opts.previousVideo.pageIndex
        ) {
          return;
        }
      }
      loading = true;
      void chatDomain
        .loadContextState({ forceRefresh: false, silent: true, preserveInput: true })
        .then((ok) => finish(ok && !opts.isCancelled() && !opts.signal?.aborted && !sessionClosed))
        .catch(() => finish(false));
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    unsubPresenter = subscribeReaderPresenter((event) => {
      if (event.kind === "subtitle-ready" || event.kind === "rerender") {
        check();
      }
    });
    unsubSettled = contentEventBus.on("clip:switch-settled", check);
    poll = window.setInterval(check, 200);
    timer = window.setTimeout(() => finish(false), opts.timeoutMs);
    check();
  });
}

function waitForBatchVideoSwitch(opts: {
  previousSignature: string;
  timeoutMs: number;
  isCancelled: () => boolean;
  signal?: AbortSignal;
}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (opts.isCancelled() || opts.signal?.aborted || sessionClosed) {
      resolve(false);
      return;
    }
    let finished = false;
    let timer = 0;
    let poll = 0;
    let unsubUrl: (() => void) | null = null;
    let unsubStart: (() => void) | null = null;
    let unsubSettled: (() => void) | null = null;
    const onAbort = () => finish(false);
    const cleanup = () => {
      if (timer) window.clearTimeout(timer);
      if (poll) window.clearInterval(poll);
      unsubUrl?.();
      unsubStart?.();
      unsubSettled?.();
      opts.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (switched: boolean) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(switched);
    };
    const check = () => {
      if (finished) return;
      if (opts.isCancelled() || opts.signal?.aborted || sessionClosed) {
        finish(false);
        return;
      }
      const nextSig = resolveBatchClipSignature(readBatchHostUrl());
      if (nextSig && nextSig !== opts.previousSignature) {
        finish(true);
      }
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    unsubUrl = contentEventBus.on("host:url-change", check);
    unsubStart = contentEventBus.on("clip:switch-start", check);
    unsubSettled = contentEventBus.on("clip:switch-settled", check);
    poll = window.setInterval(check, 200);
    timer = window.setTimeout(() => finish(false), opts.timeoutMs);
    check();
  });
}

function getCurrentBatchVideoState(): BatchCurrentVideoState {
  const url = readBatchHostUrl();
  const site = detectSiteFromUrl(url);
  const signature = resolveBatchClipSignature(url);
  const urlBvid = extractVideoId(url);
  const urlPageIndex = site === "bilibili" ? extractPageIndex(url) : 1;
  const clipBvid = String(state.clip.bvid || "").trim();
  const clipSig = String(state.clip.currentClipSignature || "");
  const clipMatchesUrl =
    (!signature || clipSig === signature) &&
    (!urlBvid || clipBvid === urlBvid) &&
    (site !== "bilibili" || state.clip.pageIndex === urlPageIndex);
  const bvid = urlBvid || (clipMatchesUrl ? clipBvid : "");
  const pageIndex = site === "bilibili" ? urlPageIndex : 1;
  return {
    site,
    bvid,
    aid: clipMatchesUrl ? String(state.clip.aid || "") : "",
    cid: clipMatchesUrl ? String(state.clip.cid || "") : "",
    pageIndex,
    title: clipMatchesUrl ? String(state.clip.title || "").trim() : "",
    url,
    signature,
    contextKey: clipMatchesUrl
      ? String(chatSessionState.liveContextKey || chatSessionState.currentContextKey || "").trim()
      : "",
    subtitleFetchState: clipMatchesUrl ? state.clip.subtitleFetchState : "idle",
    noSubtitleReason: clipMatchesUrl ? state.clip.noSubtitleReason : null,
    hasSubtitles:
      clipMatchesUrl && Array.isArray(state.clip.subtitleBody) && state.clip.subtitleBody.length > 0
  };
}

const batchController = createBatchSummaryController({
  player: desktopPlayer,
  getCurrentVideo: getCurrentBatchVideoState,
  readSettings: () => getSettings().catch(() => state.settings),
  ensureContextReady: waitForBatchContextReady,
  reloadContext: () => chatDomain.loadContextState({ forceRefresh: true, silent: true, preserveInput: true }),
  findExistingSummary: async () => {
    await chatDomain.loadConversations().catch(() => {});
    const liveContext = chatSessionState.liveContextData || chatSessionState.contextData;
    const liveKey = String(chatSessionState.liveContextKey || chatSessionState.currentContextKey || "").trim();
    const matched = chatSessionState.savedConversations.find(
      (item) =>
        item.kind === "chat" &&
        item.messageCount >= 2 &&
        doesConversationMatchCurrentContext(item, liveContext, liveKey)
    );
    return matched ? matched.id : null;
  },
  ensureOnDemandAsr: ({ isStillActive, signal }) =>
    ensureOnDemandAsrSubtitle({
      isStillActive: () => !sessionClosed && isStillActive(),
      ...(signal ? { signal } : {})
    }),
  startFreshConversation: async () => {
    await chatDomain.startNewConversation({ silent: true, preserveDraft: true });
  },
  runSummaryTurn: async ({ prompt, expectedClipSignature, isCancelled }) => {
    if (isCancelled() || sessionClosed) {
      return { ok: false, error: "已停止" };
    }
    const outcomePromise = new Promise<BatchSummaryTurnResult>((resolve) => {
      pendingBatchTurn = { resolve };
    });
    const verdict = await chatDomain.sendTurn(prompt, {
      turnKind: "player-ai",
      expectedClipSignature,
      preserveInputDraft: true
    });
    if (verdict !== "accepted") {
      settlePendingBatchTurn({
        ok: false,
        error: verdict === "blocked" ? "当前视频无法发送总结请求" : "当前对话繁忙，已跳过"
      });
    }
    return outcomePromise;
  },
  stopActiveTurn: async () => {
    settlePendingBatchTurn({ ok: false, error: "已手动停止" });
    if (chatDomain.isTurnActive()) {
      await chatDomain.settleTurn();
    }
  },
  waitForVideoSwitch: waitForBatchVideoSwitch,
  onSnapshot: (next) => {
    batchUi.render(next);
  },
  onSuppressAutoAsrChange: (suppressed) => {
    syncBatchAutoAsrSuppression(suppressed);
  }
});

const batchUi = createChatBatchUi({
  triggerBtn: els.batchBtn,
  popoverEl: els.batchPopover,
  barEl: els.batchBar,
  surfaceStack,
  getDefaultPrompt: () =>
    String(state.settings?.playerAiQuickPrompt || "").trim() || DEFAULT_PLAYER_AI_QUICK_PROMPT,
  isBusy: () => chatDomain.isTurnActive(),
  onStart: (config) => {
    clearPendingBatchNavigation();
    batchController.start(config);
  },
  onPause: () => batchController.pause(),
  onResume: () => batchController.resume(),
  onStop: () => {
    clearPendingBatchNavigation();
    void batchController.stop();
  },
  onDismissSummary: () => {
    clearPendingBatchNavigation();
    batchController.dismiss();
  },
  onSelectItem: (item) => {
    const currentVideo = getCurrentBatchVideoState();
    const sameVideo = doesBatchItemMatchVideo(item, currentVideo);
    if (sameVideo) {
      clearPendingBatchNavigation();
      if (item.conversationId) {
        const expectedSeq = pendingBatchNavigationSeq;
        void openBatchSummaryConversation(
          item.conversationId,
          () => !sessionClosed && pendingBatchNavigationSeq === expectedSeq
        );
      }
      return;
    }

    const safeUrl = resolveSafeVideoNavigationUrl(item.url);
    if (!safeUrl) {
      clearPendingBatchNavigation();
      return;
    }

    let navSeq = 0;
    if (item.conversationId) {
      pendingBatchNavigationSeq += 1;
      navSeq = pendingBatchNavigationSeq;
      pendingBatchNavigation = {
        seq: navSeq,
        item,
        originItem: {
          videoKey: buildBatchVideoKey(currentVideo),
          bvid: String(currentVideo.bvid || ""),
          pageIndex: currentVideo.pageIndex ?? 1,
          url: String(currentVideo.url || "")
        },
        conversationId: item.conversationId,
        leftOrigin: false,
        contextSynced: false
      };
    } else {
      clearPendingBatchNavigation();
    }

    const bridge = getSidePanelBridgeRuntime();
    if (bridge) {
      void bridge
        .navigateVideoTab(safeUrl)
        .then((ok) => {
          if (!ok && navSeq && pendingBatchNavigation?.seq === navSeq) {
            clearPendingBatchNavigation();
          }
        })
        .catch(() => {
          if (navSeq && pendingBatchNavigation?.seq === navSeq) {
            clearPendingBatchNavigation();
          }
        });
      return;
    }

    try {
      getOpenerWindow().location.assign(safeUrl);
    } catch {
      location.assign(safeUrl);
    }
  }
});

const lists = createReaderChatLists({
  historyList: els.historyList,
  historyClearBtn: els.historyClearBtn,
  applyById: async (id) => {
    clearPendingBatchNavigation();
    const opened = await chatDomain.openConversation(id);
    if (opened) {
      pendingQuote = null;
      lastObservedConversationId = chatSessionState.currentConversationId;
      chatQuoteUi.hidePop({ immediate: true });
      chatQuoteUi.clearQuote();
    }
    return opened;
  },
  settleTurn: () => (chatDomain.isTurnActive() ? chatDomain.settleTurn() : undefined),
  deleteById: (id) => chatDomain.deleteConversation(id),
  isTurnActive: () => chatDomain.isTurnActive(),
  confirmDeleteCurrent: (message) => confirmDialog({ message, confirmText: "删除", danger: true }),
  startNewConversation: () => chatDomain.startNewConversation(),
  hideHistoryPopover: () => surfaceStack.close("history", { focus: "input" })
});

surfaceStack.register({
  id: "history",
  kind: "sheet",
  element: els.historyPopover,
  trigger: els.historyBtn,
  escPriority: 30,
  sheetTitleSelector: ".chat-history-popover-title",
  openFocusTarget: els.historyBackBtn,
  exitFocusTarget: els.moreBtn ?? els.historyBtn,
  inputFocusTarget: els.input,
  outsideClickFocus: "trigger",
  onOpen: () => {
    chatQuoteUi.hidePop({ immediate: true });
    lists.renderHistoryList({ revealCurrent: true });
    syncReaderUndoCapsuleLayout();
  },
  onClose: () => {
    lists.cancelPendingSwitch();
    syncReaderUndoCapsuleLayout();
  },
  onExitAnimationDone: () => lists.resetLiveHistoryDetail(),
  onEscape: () => lists.exitLiveHistoryDetail()
});

surfaceStack.register({
  id: "model",
  kind: "popover",
  element: els.modelPanel,
  trigger: els.modelChip,
  triggerActiveClass: "is-open",
  syncTriggerPopupAria: true,
  fallbackOrigin: "bottom right",
  escPriority: 25,
  onOpen: () => modelPanel.renderPanel()
});

surfaceStack.register({
  id: "more",
  kind: "popover",
  element: els.moreMenu,
  trigger: els.moreBtn,
  triggerActiveClass: "is-active",
  fallbackOrigin: "top right",
  escPriority: 20,
  openFocusTarget: () =>
    els.moreMenu?.querySelector<HTMLElement>(
      ".biliscript-reading-chat-more-item:not([hidden]), button:not([hidden]), input:not([hidden])"
    )
});

surfaceStack.register({
  id: "tools",
  kind: "popover",
  element: els.toolsMenu,
  trigger: els.toolsBtn,
  triggerActiveClass: "is-open",
  fallbackOrigin: "bottom left",
  escPriority: 15,
  onOpen: () => {
    syncToolsVideoContextItems();
    void chatMcpMenu.refresh({ discoverTools: true });
  }
});

const modelPanel = createReaderChatModelPanel({
  chip: els.modelChip,
  chipModel: els.modelChipModel,
  chipLevel: els.modelChipLevel,
  panelList: els.modelPanelList,
  panel: els.modelPanel,
  thinkingToggle: els.thinkingToggle,
  thinkingRow: els.thinkingRow,
  thinkingRowValue: els.thinkingRowValue,
  thinkingHint: els.thinkingHint,
  webSearchPill: els.webSearchPill,
  storage: chrome.storage.local,
  hidePanel: () => surfaceStack.close("model", { restoreFocus: true }),
  onSelect: () => {
    refreshChatNativeVideoEligibility();
  },
  openSettings: () => {
    const { errorClass, providerId } = modelPanel.resolveSetupTarget();
    setupFlow.beginSetup(errorClass, { providerId });
  }
});

const scrollFollow = createScrollFollowController({
  messages: els.messages,
  scrollBottomBtn: els.scrollBottomBtn,
  setAutoScroll: (autoScroll) => chatDomain.setAutoScroll(autoScroll),
  scrollToBottom: (smooth) => chatDomain.scrollToBottom(smooth),
  isProgrammaticFollowActive: () => chatDomain.isScrollFollowActive()
});

const noteDraftDrawer = createChatNoteDraftDrawer({
  els: {
    triggerBtn: els.noteDraftBtn,
    triggerBadge: els.noteDraftBadge,
    moreBtn: els.moreBtn,
    moreNoteDraftBtn: els.moreNoteDraftBtn,
    drawer: els.noteDraftDrawer,
    backBtn: els.noteDraftBackBtn,
    countEl: els.noteDraftCount,
    previewModeBtn: els.noteDraftModePreviewBtn,
    editModeBtn: els.noteDraftModeEditBtn,
    previewEl: els.noteDraftPreview,
    editorEl: els.noteDraftEditor,
    clearBtn: els.noteDraftClearBtn,
    copyBtn: els.noteDraftCopyBtn,
    exportBtn: els.noteDraftExportBtn
  },
  getDraftTarget: () => resolveCurrentVideoNoteContext(),
  getTimestampNavDeps: () => chatDomain.getTimestampNavDeps(),
  getNoteExportTarget: () => normalizeNoteExportTarget(state.settings?.noteExportTarget),
  onNotice: (message, autoHideMs) => messagesNotice.show(message, autoHideMs),
  surfaceStack,
  onClose: ({ restoreFocus, hasDraft }) => {
    const returnTab = consumeNoteDraftReturnTab();
    if (!returnTab || !restoreFocus) return false;
    const ownerDoc = resolveNodeDocument(els.noteDraftDrawer ?? els.noteDraftBtn);
    void activateScriptTab(returnTab, { consumeIntent: false, persist: false }).then(() => {
      const draftBtn = ownerDoc.getElementById(ids.readingChatNoteDraftBtn);
      if (hasDraft && draftBtn && !draftBtn.hidden) {
        draftBtn.focus({ preventScroll: true });
        return;
      }
      const tabBtnId =
        returnTab === "overview"
          ? ids.readingTabOverview
          : returnTab === "subtitle"
            ? ids.readingTabSubtitle
            : ids.readingTabChat;
      const tabBtn = ownerDoc.getElementById(tabBtnId);
      if (tabBtn && !tabBtn.hidden) {
        tabBtn.focus({ preventScroll: true });
      }
    });
    return true;
  }
});

let sessionTriggerScope: DisposableContext | null = null;

function activateSessionTriggers(): void {
  if (sessionTriggerScope && !sessionTriggerScope.isDisposed()) {
    return;
  }
  const scope = createDisposableContext();
  sessionTriggerScope = scope;

  scope.track(chatDomain.bindStatusBus());
  ensureReaderPlayerSession();
  scope.track(nativeVideoState.subscribe(() => {
    syncChatNativeVideoUi();
    if (isChatNativeVideoActive()) {
      chatDomain.clearNoSubtitleBlock();
    } else {
      chatDomain.syncNoSubtitleNotice();
    }
  }));
  syncChatNativeVideoUi();

  const resolveChatClipSig = () =>
    getSidePanelBridgeRuntime()
      ? state.clip.currentClipSignature || computeCurrentClipSignature(resolveActiveVideoUrl())
      : computeCurrentClipSignature();
  let clipSignature = resolveChatClipSig();
  const initialActiveUrl = resolveActiveVideoUrl();
  let activeShortsVideoId = isYoutubeShortsPage(initialActiveUrl) ? extractYoutubeVideoId(initialActiveUrl) : "";
  scope.track(contentEventBus.on("host:url-change", () => {
    const nextSignature = resolveChatClipSig();
    if (nextSignature === clipSignature) {
      return;
    }
    const prevShortsVideoId = activeShortsVideoId;
    const nextActiveUrl = resolveActiveVideoUrl();
    const nextShortsVideoId = isYoutubeShortsPage(nextActiveUrl) ? extractYoutubeVideoId(nextActiveUrl) : "";
    if (prevShortsVideoId && els.input) {
      shortsSwipeCoordinator.saveDraft(prevShortsVideoId, els.input.value);
    }
    clipSignature = nextSignature;
    activeShortsVideoId = nextShortsVideoId;
    if (pendingBatchNavigation) {
      const currentAfterSwitch = getCurrentBatchVideoState();
      if (doesBatchItemMatchVideo(pendingBatchNavigation.item, currentAfterSwitch)) {
        pendingBatchNavigation.contextSynced = false;
      } else if (hasIdentifiableBatchVideo(currentAfterSwitch)) {
        clearPendingBatchNavigation();
      }
    }
    quickActionGeneration += 1;
    clearPendingQuickActionRetry();
    settlePendingBatchTurn({ ok: false, error: "视频已切换，总结中止" });
    playerController.handleVideoContextChanged(nextSignature);
    setupFlow.invalidate();
    deactivateChatTabOverlays();
    atMentionsUi.invalidateCache();
    dismissConfirmDialog();
    chatDomain.handleHostClipChanged(nextShortsVideoId ? { preserveInput: true } : undefined);
    if (nextShortsVideoId && els.input) {
      els.input.value = shortsSwipeCoordinator.loadDraft(nextShortsVideoId);
      composer.autosizeInput();
      composer.updateSendBtnState();
    }
    void noteDraftDrawer.handleVideoContextChanged();
  }));

  scope.track(contentEventBus.on("clip:switch-start", (event) => {
    pendingClipSwitchSignature = String(event?.signature || resolveBatchClipSignature(readBatchHostUrl()) || "");
    if (pendingBatchNavigation) {
      pendingBatchNavigation.leftOrigin = true;
    }
  }));
  scope.track(contentEventBus.on("clip:switch-settled", (event) => {
    const settledSig = String(event?.signature || "");
    if (!settledSig || !pendingClipSwitchSignature || settledSig === pendingClipSwitchSignature) {
      pendingClipSwitchSignature = "";
    }
    if (pendingBatchNavigation && !pendingClipSwitchSignature) {
      const currentAfterSettled = getCurrentBatchVideoState();
      if (!doesBatchItemMatchVideo(pendingBatchNavigation.item, currentAfterSettled)) {
        if (
          !pendingBatchNavigation.leftOrigin &&
          doesBatchItemMatchVideo(pendingBatchNavigation.originItem, currentAfterSettled)
        ) {
          return;
        }
        if (hasIdentifiableBatchVideo(currentAfterSettled)) {
          clearPendingBatchNavigation();
        }
      } else if (pendingBatchNavigation.contextSynced) {
        void tryFulfillPendingBatchNavigation();
      }
    }
  }));
  scope.track(contentEventBus.on("side-panel:state-changed", ({ open }) => {
    if (!open && isNativeSidePanelHost()) {
      closeChatSession();
    }
  }));

  scope.track(subscribeReaderPresenter((event) => {
    if (event.kind === "subtitle-ready") {
      chatDomain.scheduleLiveContextSync({ forceRefresh: false, preserveInput: true });
    }
  }));

  if (isLiveCompanionAllowed()) {
    scope.track(
      watchLiveCredentialReady((ready) => {
        liveCredentialReady = ready;
        composer.updateSendBtnState();
      })
    );
  }

  const unwatchProviders = watchStorageKeys(() => {
    void refreshProvidersAndPrefsAfterExternalChange();
    if (isLiveCompanionAllowed()) {
      void liveBridge.refreshTarget();
    }
  }, {
    sync: [
      "aiProviders",
      "aiSystemPrompt",
      "defaultModel",
      "defaultAiModel",
      "aiThinkingLevel",
      "liveProviders",
      "activeLiveProviderId",
      "webSearchEnabled"
    ],
    local: ["aiProviderKeys"]
  });
  const unwatchPresentation = watchChatDisplaySettings((patch) => {
    syncMoreMenuSlidersPatch(patch);
  });
  const unwatchConversations = watchStorageKeys((changes) => {
    if (CONVERSATIONS_SYNC_SIGNAL_KEY in changes) {
      const signal = changes[CONVERSATIONS_SYNC_SIGNAL_KEY]?.newValue;
      const local = typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
      void applyConversationSyncSignal(signal, {
        ...(local !== undefined ? { storage: local } : {}),
        onCurrentUpdated: () => {
          chatDomain.renderInitialState();
        }
      })
        .then((changed) => {
          if (changed) {
            if (signal && typeof signal === "object" && "op" in signal) {
              if (signal.op === "clear") {
                invalidateReaderUndoAction({ kind: "chat-session" });
              } else if (
                signal.op === "upsert" &&
                "summary" in signal &&
                signal.summary &&
                typeof signal.summary === "object" &&
                "id" in signal.summary &&
                typeof signal.summary.id === "string"
              ) {
                invalidateReaderUndoAction({ kind: "chat-session", targetKey: signal.summary.id });
              }
            }
            lists.renderHistoryList();
          }
        })
        .catch(() => {});
      return;
    }
    if (!(CONVERSATIONS_STORAGE_KEY in changes)) {
      return;
    }
    const rawNext = changes[CONVERSATIONS_STORAGE_KEY]?.newValue;
    if (!Array.isArray(rawNext) || rawNext.length === 0) {
      return;
    }
    if (syncSavedConversationsFromStorage(rawNext)) {
      lists.renderHistoryList();
    }
  }, {
    local: [CONVERSATIONS_SYNC_SIGNAL_KEY, CONVERSATIONS_STORAGE_KEY]
  });
  const unwatchNoteSettings = watchStorageKeys((changes) => {
    const patch: Record<string, unknown> = {};
    const keys = [
      "asrAutoFallback",
      "notePromptPreset",
      "noteCustomPrompt",
      "noteExportTarget",
      "noteDownloadSubdir",
      "noteIncludeKeyframes",
      "playerAiActionMode",
      "playerAiAutoExportNote"
    ] as const;
    for (const key of keys) {
      if (key in changes) {
        patch[key] = normalizeSettingField(key, changes[key]?.newValue);
      }
    }
    if (Object.keys(patch).length > 0) {
      state.patchSettings(patch);
    }
    if ("asrAutoFallback" in patch) {
      chatDomain.syncNoSubtitleNotice();
    }
    if ("notePromptPreset" in patch) {
      noteBar.refresh();
    }
    if ("noteExportTarget" in patch) {
      syncSaveNoteButtons(els.messages, patch.noteExportTarget);
      noteDraftDrawer.syncExportTarget(patch.noteExportTarget);
    }
  }, {
    sync: [
      "asrAutoFallback",
      "notePromptPreset",
      "noteCustomPrompt",
      "noteExportTarget",
      "noteDownloadSubdir",
      "noteIncludeKeyframes",
      "playerAiActionMode",
      "playerAiAutoExportNote"
    ]
  });
  const unwatchCustomSlashSkills = watchStorageKeys((changes) => {
    if (CUSTOM_SLASH_SKILLS_STORAGE_KEY in changes) {
      slashSkillsUi.setCustomSkills(changes[CUSTOM_SLASH_SKILLS_STORAGE_KEY]?.newValue);
    }
    if (
      ENABLE_AGENT_BRIDGE_STORAGE_KEY in changes ||
      CHAT_MCP_PREFS_STORAGE_KEY in changes ||
      AGENT_BRIDGE_TOKEN_STORAGE_KEY in changes
    ) {
      chatMcpMenu.applyStorageChanges(changes);
    }
  }, {
    sync: [ENABLE_AGENT_BRIDGE_STORAGE_KEY],
    local: [CUSTOM_SLASH_SKILLS_STORAGE_KEY, CHAT_MCP_PREFS_STORAGE_KEY, AGENT_BRIDGE_TOKEN_STORAGE_KEY]
  });
  scope.track(contentEventBus.on("chat:history-pruned", (event) => {
    for (const id of event.removedIds) {
      invalidateReaderUndoAction({ kind: "chat-session", targetKey: id });
    }
    if (event.detachedCurrent) {
      if (chatDomain.isTurnActive()) {
        chatDomain.stopActiveStream();
      }
      chatDomain.renderInitialState();
      syncToolsVideoContextItems();
    }
    lists.renderHistoryList();
  }));
  scope.track(() => {
    unwatchCustomSlashSkills();
    unwatchNoteSettings();
    unwatchConversations();
    unwatchPresentation();
    unwatchProviders();
  });

  scope.track(subscribeQuickPromptsChange(() => {
    if (!initialized || chatDomain.isStreaming()) {
      return;
    }
    suggestionsSlot.refresh();
  }));

  setChatTabOutsideClickHandler((event) => {
    surfaceStack.handleOutsideClick(event);
  });
  scope.track(() => setChatTabOutsideClickHandler(null));

  let boundWin: Window | null = getActiveReaderWindow();
  const onWindowUnload = (): void => {
    clearPendingBatchNavigation();
    void batchController.stop();
    batchController.dismiss();
    if (isAutoAsrOnOpenSuppressed()) {
      syncBatchAutoAsrSuppression(false);
    }
    clearPendingQuickActionRetry();
    chatDomain.cancelScrollFollow();
    scrollFollow.reset();
    chatDomain.invalidatePermissionRecovery();
    if (boundWin === getOpenerWindow()) {
      disposeReaderPlayerSession("panel-close");
    }
    void noteDraftDrawer.flushPendingSave();
    lists.resetLiveHistoryDetail();
    detachConversationIdentity();
    if (els.messages) {
      els.messages.innerHTML = "";
      els.messages.scrollTop = 0;
      syncScrollTopRecedeState(els.messages);
    }
  };
  boundWin.addEventListener("keydown", onWindowEscapeKey);
  boundWin.addEventListener("pagehide", onWindowUnload);
  const stopHostWatch = onActiveHostChange((ctx) => {
    chatDomain.cancelScrollFollow();
    scrollFollow.reset();
    composer.cancelAnimations();
    inputImages.cancelAnimations();
    inputTextFiles.cancelAnimations();
    cancelComposerStripMotion(els.mentionBar);
    surfaceStack.closeAll("host-change");
    ensureReaderPlayerSession();
    safeRemoveListener(boundWin, "keydown", onWindowEscapeKey);
    safeRemoveListener(boundWin, "pagehide", onWindowUnload);
    boundWin = ctx.win;
    boundWin.addEventListener("keydown", onWindowEscapeKey);
    boundWin.addEventListener("pagehide", onWindowUnload);
  });
  scope.track(() => {
    stopHostWatch();
    safeRemoveListener(boundWin, "keydown", onWindowEscapeKey);
    safeRemoveListener(boundWin, "pagehide", onWindowUnload);
    boundWin = null;
  });
}

function deactivateSessionTriggers(): void {
  pendingClipSwitchSignature = "";
  const current = sessionTriggerScope;
  sessionTriggerScope = null;
  current?.dispose();
}

function onWindowEscapeKey(event: KeyboardEvent): void {
  if (surfaceStack.handleEscapeKey(event)) {
    return;
  }
  chatDomain.handleUserMessageEditEscape(event);
}

async function initChatTab({ consumeIntent }: { consumeIntent: boolean }): Promise<void> {
  const generation = ++sessionGeneration;
  sessionClosed = false;
  const isStale = () => sessionClosed || generation !== sessionGeneration;
  bindEvents();
  activateSessionTriggers();
  await Promise.all([
    sendRuntimeMessage({ type: "ensure-offscreen-chat" }).catch(() => null),
    modelPanel.reload(),
    chatDomain.loadConversations(),
    chatDomain.loadContextState(),
    slashSkillsUi.reloadCustomSkills(),
    chatMcpMenu.reloadPrefs(),
    isLiveCompanionAllowed() ? liveBridge.refreshTarget() : Promise.resolve(),
    isLiveCompanionAllowed()
      ? readLiveCredentialReady().then((ready) => {
          liveCredentialReady = ready;
        })
      : Promise.resolve()
  ]);
  if (isStale()) {
    deactivateSessionTriggers();
    return;
  }
  await chatDomain.restoreLatestConversation();
  if (isStale()) {
    deactivateSessionTriggers();
    return;
  }
  chatDomain.renderInitialState();
  syncToolsVideoContextItems();
  void noteDraftDrawer.refresh();
  refreshChatNativeVideoEligibility();
  initialized = true;
  if (consumeIntent) {
    await explainIntentController.consumeIfPending();
  }
}

async function restoreChatSession(): Promise<void> {
  const generation = ++sessionGeneration;
  const isStale = () => sessionClosed || generation !== sessionGeneration;
  if (isLiveCompanionAllowed()) {
    liveBridge.bindHooksIfSupported();
  }
  await modelPanel.reload().catch(() => null);
  void chatMcpMenu.reloadPrefs();
  if (isStale()) {
    return;
  }
  if (isLiveCompanionAllowed()) {
    void liveBridge.refreshTarget();
    liveCredentialReady = await readLiveCredentialReady();
    if (isStale()) {
      return;
    }
    composer.updateSendBtnState();
  }
  const ok = await chatDomain.loadContextState({ forceRefresh: false, silent: true }).catch(() => false);
  if (!ok || isStale()) {
    return;
  }
  const restored = await chatDomain.restoreLatestConversation();
  if (isStale()) {
    return;
  }
  if (!restored && chatSessionState.liveContextData) {
    applyLiveContextToMain();
  }
  chatDomain.renderInitialState();
  syncToolsVideoContextItems();
  void noteDraftDrawer.refresh();
  refreshChatNativeVideoEligibility();
}

export async function ensureChatTabActivated({ consumeIntent = true }: { consumeIntent?: boolean } = {}): Promise<void> {
  if (!initialized) {
    if (!initInFlight) {
      const currentInit = initChatTab({ consumeIntent }).finally(() => {
        if (initInFlight === currentInit) {
          initInFlight = null;
        }
      });
      initInFlight = currentInit;
    }
    await initInFlight;
    return;
  }
  if (sessionClosed) {
    sessionClosed = false;
    activateSessionTriggers();
    await restoreChatSession();
  } else {
    refreshChatNativeVideoEligibility();
  }
  if (consumeIntent && !sessionClosed) {
    await explainIntentController.consumeIfPending();
  }
}

export async function openNoteDraftDrawer(): Promise<void> {
  chatQuoteUi.hidePop({ immediate: true });
  await noteDraftDrawer.open();
}

export async function refreshNoteDraftIndicator(): Promise<void> {
  await noteDraftDrawer.refresh();
}

export function stopChatSpeech(): void {
  chatDomain.stopSpeech();
}

export function deactivateChatTabOverlays(): void {
  screenshotSession.cancel();
  chatQuoteUi.hidePop({ immediate: true });
  surfaceStack.closeAll("all");
  chatDomain.closeImageViewer({ restoreFocus: false });
  inputImages.closeViewer(false);
  inputTextFiles.closeViewer(false);
}

export function closeChatSession(): void {
  sessionGeneration += 1;
  sessionClosed = true;
  clearPendingBatchNavigation();
  void batchController.stop();
  batchController.dismiss();
  if (isAutoAsrOnOpenSuppressed()) {
    syncBatchAutoAsrSuppression(false);
  }
  liveCredentialReady = false;
  initInFlight = null;
  quickActionGeneration += 1;
  clearPendingQuickActionRetry();
  disposeReaderPlayerSession("panel-close");
  setupFlow.invalidate();
  slashSkillsUi.clearAttachedSkill();
  atMentionsUi.clearAttachedMentions();
  pendingQuote = null;
  lastObservedConversationId = "";
  chatQuoteUi.hidePop({ immediate: true });
  chatQuoteUi.clearQuote({ immediate: true });
  composer.cancelAnimations();
  inputImages.cancelAnimations();
  inputTextFiles.cancelAnimations();
  chatQuoteUi.cancelAnimations();
  cancelComposerStripMotion(els.mentionBar);
  cancelComposerStripMotion(els.quoteBar);
  chatDomain.cancelUserMessageEdit();
  chatDomain.closeSession({ resetRuntime: initialized });
  liveBridge.closeSession();
  if (!initialized) {
    deactivateSessionTriggers();
    return;
  }
  deactivateChatTabOverlays();
  lists.cancelPendingSwitch();
  lists.settlePendingDeletion();
  lists.resetLiveHistoryDetail();
  clearAllNotices();
  explainIntentController.hide();
  deactivateSessionTriggers();
}

let quickActionInFlight: Promise<boolean> | null = null;
let quickActionGeneration = 0;
let pendingQuickActionRetry: {
  prompt: string;
  clipSignature: string;
  turnKind: ChatTurnKind;
  expectedClipSignature: string;
} | null = null;

function clearPendingQuickActionRetry(): void {
  if (!pendingQuickActionRetry) {
    return;
  }
  pendingQuickActionRetry = null;
  chatDomain.refreshAsrNotice();
}

async function startManualAsr(): Promise<void> {
  await requestReaderManualAsr({
    isStillActive: () => !sessionClosed,
    onNotConfigured: () => {
      liveBridge.openChatSettings("asr");
    },
    onError: (message) => {
      messagesNotice.show(message, 4000);
    }
  });
}

export async function runQuickActionPrompt(
  prompt: string,
  opts?: { turnKind?: ChatTurnKind }
): Promise<boolean> {
  if (quickActionInFlight) {
    return false;
  }
  const generation = quickActionGeneration;
  const turnKind: ChatTurnKind = opts?.turnKind ?? "player-ai";
  quickActionInFlight = (async () => {
    await activateScriptTab("chat", { consumeIntent: false });
    if (generation !== quickActionGeneration || sessionClosed) {
      return false;
    }
    const text = String(prompt || "").trim();
    if (!text) {
      composer.autosizeInput();
      els.input?.focus?.({ preventScroll: true });
      return false;
    }
    if (chatDomain.isTurnActive()) {
      messagesNotice.show("当前对话正在生成或发送，请稍后再试。", 4000);
      els.input?.focus?.({ preventScroll: true });
      return false;
    }
    const expectedClipSignature = captureLiveClipSignature();
    const accepted = await composer.sendDetachedPrompt(text, {
      turnKind,
      expectedClipSignature
    });
    if (!accepted && !sessionClosed && generation === quickActionGeneration && chatDomain.isNoSubtitleBlocked()) {
      pendingQuickActionRetry = {
        prompt: text,
        clipSignature: computeCurrentClipSignature(),
        turnKind,
        expectedClipSignature
      };
      chatDomain.refreshAsrNotice();
    }
    return accepted;
  })();
  try {
    return await quickActionInFlight;
  } finally {
    quickActionInFlight = null;
  }
}

export async function runVideoNotePrompt(): Promise<boolean> {
  const site = state.clip.site;
  const caps = getSiteCapabilities(site);
  const prompt = buildVideoNotePrompt({
    preset: state.settings?.notePromptPreset,
    customPrompt: state.settings?.noteCustomPrompt,
    site,
    supportsHotComments: caps.supportsHotComments,
    includeComments: caps.supportsHotComments,
    supportsDanmaku: caps.supportsDanmaku,
    includeDanmaku: caps.supportsDanmaku,
    includeKeyframes: Boolean(state.settings?.noteIncludeKeyframes)
  });
  return runQuickActionPrompt(prompt, { turnKind: "video-note" });
}

export async function startNewChatConversation(): Promise<void> {
  await ensureChatTabActivated({ consumeIntent: false });
  surfaceStack.closeAll("new-chat");
  await chatDomain.startNewConversation();
  els.input.focus({ preventScroll: true });
}

export async function openChatHistoryPopover(): Promise<void> {
  await ensureChatTabActivated({ consumeIntent: false });
  chatDomain.stopSpeech();
  surfaceStack.open("history");
}

export async function startChatScreenshot(): Promise<void> {
  await ensureChatTabActivated({ consumeIntent: false });
  surfaceStack.closeAll("all");
  await screenshotSession.start();
}

export async function applyMigrationState(patch: {
  activeConversationId?: string;
  chatDraft?: SidePanelMigrationChatDraft;
}): Promise<void> {
  await ensureChatTabActivated({ consumeIntent: false });
  if (patch.activeConversationId) {
    if (chatSessionState.currentConversationId !== patch.activeConversationId) {
      await chatDomain.loadConversations();
      const opened = await chatDomain.openConversation(patch.activeConversationId);
      if (opened) {
        pendingQuote = null;
        lastObservedConversationId = chatSessionState.currentConversationId;
        chatQuoteUi.hidePop({ immediate: true });
        chatQuoteUi.clearQuote();
      }
    }
  }
  if (patch.chatDraft) {
    if (typeof patch.chatDraft.text === "string") {
      els.input.value = patch.chatDraft.text;
      slashSkillsUi.syncFromInput();
    }
    if (Array.isArray(patch.chatDraft.images) && patch.chatDraft.images.length > 0) {
      const parts = patch.chatDraft.images
        .map(migrationDraftImageToImagePart)
        .filter((part): part is NonNullable<typeof part> => part !== null);
      if (parts.length > 0) {
        inputImages.clear();
        inputImages.restoreImages(parts);
      }
    }
    composer.autosizeInput();
    composer.updateSendBtnState();
  }
}

registerChatMigrationHooks({
  getActiveConversationId: () => chatSessionState.currentConversationId || undefined,
  getDraftText: () => els.input.value,
  getDraftImages: () => inputImages.getImages()
});

function bindEvents(): void {
  if (eventsBound) {
    if (isLiveCompanionAllowed()) {
      liveBridge.bindHooksIfSupported();
    }
    return;
  }
  eventsBound = true;
  composer.bind();
  batchUi.bind();
  slashSkillsUi.bind();
  atMentionsUi.bind();
  chatQuoteUi.bind();
  scrollFollow.bind();
  const chatDisplaySliders = bindChatDisplaySliders({
    chatLineHeight: {
      input: els.lineHeightSlider,
      badge: els.lineHeightValue,
      resetBtn: els.lineHeightResetBtn
    },
    chatParagraphSpacing: {
      input: els.paraSpacingSlider,
      badge: els.paraSpacingValue,
      resetBtn: els.paraSpacingResetBtn
    },
    speechVoiceVolume: {
      input: els.speechVolumeInput,
      badge: els.speechVolumeValue,
      resetBtn: els.speechVolumeResetBtn,
      row: els.speechVolume
    }
  });

  syncMoreMenuSlidersFromState = () => chatDisplaySliders.syncFromState();
  syncMoreMenuSlidersPatch = (patch) => chatDisplaySliders.syncPatch(patch);

  els.moreBtn?.addEventListener("click", (event) => {
    syncMoreMenuSlidersFromState();
    surfaceStack.toggle("more", event);
  });
  els.newChatBtn?.addEventListener("click", () => {
    clearPendingBatchNavigation();
    surfaceStack.closeAll("new-chat");
    void chatDomain.startNewConversation();
  });
  els.nativeVideoToggle?.addEventListener("click", () => {
    nativeVideoState.toggle("chat");
  });
  syncChatNativeVideoUi();
  els.historyBtn?.addEventListener("click", (event) => {
    chatDomain.stopSpeech();
    surfaceStack.toggle("history", event);
  });
  els.moreNoteDraftBtn?.addEventListener("click", () => {
    surfaceStack.close("more");
    void noteDraftDrawer.open();
  });
  els.displaySettingsBtn?.addEventListener("click", () => {
    liveBridge.openChatSettings("appearance");
  });
  els.historyClearBtn?.addEventListener("click", () => {
    void chatDomain.clearConversations();
  });
  els.historyBackBtn?.addEventListener("click", () => {
    surfaceStack.close("history", { focus: "trigger" });
  });

  if (isLiveCompanionAllowed()) {
    liveBridge.initEvents();
  }
  els.toolsBtn?.addEventListener("click", (event) => {
    surfaceStack.toggle("tools", event);
  });
  els.screenshotBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    surfaceStack.close("tools", { restoreFocus: false });
    void screenshotSession.start();
  });
  els.slashSkillBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    surfaceStack.close("tools", { restoreFocus: false });
    slashSkillsUi.invokeSkillPicker();
  });
  els.modelChip.addEventListener("click", (event) => {
    surfaceStack.toggle("model", event);
  });
  els.root.addEventListener("click", (event) => {
    const target = isElementNode(event.target) ? event.target : null;
    const removeBtn = target?.closest<HTMLElement>("[data-chat-image-remove]");
    if (removeBtn) {
      inputImages.removeAt(Number(removeBtn.dataset.chatImageRemove));
      return;
    }
    const removeFileBtn = target?.closest<HTMLElement>("[data-chat-file-remove]");
    if (removeFileBtn) {
      inputTextFiles.removeAt(Number(removeFileBtn.dataset.chatFileRemove));
      return;
    }
    if (target?.closest<HTMLElement>(`[id="${ids.readingChatOpenSettings}"]`)) {
      event.preventDefault();
      event.stopPropagation();
      const { errorClass, providerId } = modelPanel.resolveSetupTarget();
      setupFlow.beginSetup(errorClass, { providerId, mode: "blocked" });
    }
  });
  fileIntake.bind();
}

function isConversationViewActive(): boolean {
  return chatDomain.isTurnActive();
}

async function resolveCurrentChatProviderOrigin(): Promise<string | null | undefined> {
  const currentSelected = String(modelPanel.getSelectedValue() || "").trim();
  const currentProviderId = parseModelOptionValue(currentSelected).providerId;
  const localProvider = chatSessionState.providers.find(
    (item) => String(item.id || "").trim() === currentProviderId
  );
  const fallbackOrigin = localProvider ? toPermissionMatchPattern(localProvider.baseUrl) : undefined;
  try {
    const resp = await sendRuntimeMessage({ type: "ai-providers-list" });
    if (resp?.ok && Array.isArray(resp.providers)) {
      const enabled = resp.providers.filter((item) => item && item.enabled);
      const matched = enabled.find((item) => String(item.id || "").trim() === currentProviderId);
      if (matched) {
        const nextOrigin = toPermissionMatchPattern(matched.baseUrl);
        if (localProvider && nextOrigin !== fallbackOrigin) {
          const preferred = modelPanel.isFollowingDefault() ? "" : currentSelected;
          await modelPanel
            .reload(preferred ? { preferredProviderId: preferred } : {})
            .catch(() => null);
        }
        return nextOrigin;
      }
      await modelPanel.reload().catch(() => null);
      const nextProviderId = parseModelOptionValue(modelPanel.getSelectedValue()).providerId;
      const nextProvider = chatSessionState.providers.find(
        (item) => String(item.id || "").trim() === nextProviderId
      );
      return nextProvider ? toPermissionMatchPattern(nextProvider.baseUrl) : undefined;
    }
  } catch {
  }
  return fallbackOrigin;
}

async function refreshProvidersAndPrefsAfterExternalChange(): Promise<void> {
  const previousProviderId = modelPanel.isFollowingDefault()
    ? ""
    : String(modelPanel.getSelectedValue() || "").trim();
  await modelPanel.reload(previousProviderId ? { preferredProviderId: previousProviderId } : {});
  if (!els.modelPanel.hidden) {
    modelPanel.renderPanel();
  }
  refreshChatNativeVideoEligibility();
  lists.renderHistoryList();
  noteBar.refresh();
  if (
    isConversationViewActive() ||
    setupFlow.isViewHeld() ||
    (chatDomain.hasPendingPermissionRecovery() && modelPanel.hasSelectableModels())
  ) {
    return;
  }
  chatDomain.renderInitialState();
}

async function startSubtitleFetch(options?: { forceRefresh?: boolean; awaitRefresh?: boolean }): Promise<boolean> {
  const forceRefresh = options?.forceRefresh === true;
  return kickSubtitleFetch(
    () => requestSubtitleRefresh(forceRefresh ? { forceRefresh: true } : undefined),
    {
      onChainLoadFailed: (error) => logWarn("[BILISCRIPT] subtitle fetch start failed", { error }),
      awaitRefresh: options?.awaitRefresh === true,
      onRefreshFailed: (error) => logWarn("[BILISCRIPT] subtitle refresh failed", { error })
    }
  );
}
