import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import { state } from "@biliscript/reader/state/page-state";
import { parseConversationId } from "@biliscript/core/shared/brand";
import { createGeneralStreamView } from "@biliscript/reader/chat/general-stream-view";
import { applyConversationIdentity, ensureConversationId, setVideoContextRemoved } from "@biliscript/reader/chat/chat-state";
import { createBrowserControl } from "../../browser/scope.js";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import { parseVideoRef } from "@biliscript/core/shared/video-ref";
import { generalPanel, pageReader, isWorkbenchVideoReader } from "../../general/panel-link.js";
import { getMessageSegmentId } from "@biliscript/core/ai/general-stream";
import { createFocusScope, isolateHostSiblings } from "@biliscript/reader/ui/focus-scope";
import { getReaderActiveScriptTab } from "@biliscript/reader/state/tab-state";
import { createComposerDraft, createSegmentDrafts, type ComposerDraftEditor } from "../../chat/composer-draft.js";
import { bindWorkspaceNavigation, openWorkbench } from "../../workbench/navigation.js";
import { createReaderWorkspace } from "./workspace.js";
import { CHAT_WINDOW, type GeneralChatTarget } from "../../shared/general-panel.js";
import {
  bindChatDraft, initGeneralComposer, initChatPages, clearSharedPages, connectGeneralComposer, captureGeneralScreenshot, chatDraftChanged
} from "../../general/composer.js";
import { toPermissionMatchPattern } from "../../core/host-permissions.js";
import { normalizeSettingField } from "@biliscript/core/settings/schema";
import { AI_PROVIDER_MODELS_LOCAL_KEY } from "@biliscript/core/settings/defaults";
import { MAGPIE_THINKING_LEVELS_STORAGE } from "../../ai/magpie-thinking-levels.js";
import { normalizeNoteExportTarget } from "@biliscript/core/settings/validators";
import { activeById, getActiveReaderWindow, getOpenerWindow, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { isElementNode, isTagElement, resolveNodeDocument, safeRemoveListener } from "@biliscript/reader/shared/cross-doc";
import {
  computeCurrentClipSignature,
  extractPageIndex,
  extractVideoId,
  parseBiliUrlTarget
} from "../../bilibili/video-id-shared.js";
import { isNativeSidePanelHost, supportsLiveCompanion } from "../../shared/runtime-capabilities.js";
import { createChatDictation } from "./dictation.js";
import { setWidgetFollowUpHandler } from "../../ui/widget-actions.js";
import {
  encodeBiliEpisodeStorageKey,
  extractYoutubeVideoId,
  getSiteCapabilities
} from "@biliscript/reader/shared/site";
import { isYoutubeShortsPage } from "../../youtube/broadcast-phase.js";
import { shortsSwipeCoordinator } from "../../youtube/shorts-swipe-coordinator.js";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import { openOffscreenPort } from "../../core/offscreen-port-client.js";
import type { ChatRuntimePort } from "../../chat/chat-runtime.js";
import { confirmDialog, dismissConfirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { cancelComposerStripMotion } from "@biliscript/reader/ui/composer-strip-motion";
import { buildVideoNotePrompt } from "@biliscript/core/notes/note-prompts";
import {
  captureLiveClipSignature,
  handleCommittedChatTurnForNotes
} from "../../notes/auto-export-controller.js";
import { isVideoNoteTurn } from "../../chat/protocol.js";
import { syncSaveNoteButtons } from "@biliscript/reader/chat/render/message-actions";
import {
  CHAT_DISPLAY_SLIDER_SPECS,
  bindChatDisplaySliders,
  watchChatDisplaySettings,
  type ChatDisplaySettingsPatch
} from "./display-settings.js";
import { watchStorageKeys } from "../../shared/watch-storage-keys.js";
import { createDisposableContext, type DisposableContext } from "../../shared/disposable-context.js";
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
} from "../../chat/tab-domain.js";
import { subscribeReaderOverviewSource } from "../overview/live-source.js";
import { contentEventBus } from "../../shared/content-event-bus.js";
import { subscribeSubtitleStatusPhase } from "@biliscript/core/shared/subtitle-status-bus";
import { isReaderTranscribing } from "../subtitle/transcribe-banner.js";
import { syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import { ensureOnDemandAsrSubtitle, requestReaderManualAsr } from "../../asr/asr-trigger.js";
import { createChatBatchUi } from "@biliscript/reader/views/chat-batch-ui";
import { createBackgroundBatchClient } from "./background-batch-client.js";
import { DEFAULT_PLAYER_AI_QUICK_PROMPT } from "@biliscript/core/settings/current-default-prompts";
import { createExplainIntentController } from "../explain-intent.js";
import { createHistoryDeletion, createReaderChatLists, type HistoryDeletionDeps } from "./lists.js";
import { createReaderChatFeedback } from "@biliscript/reader/views/chat-notices";
import { createChatNoteBar } from "./note-bar.js";
import { createChatNoteDraftDrawer } from "./note-draft-drawer.js";
import { resolveCurrentVideoNoteContext } from "../../notes/video-notes-tool-executor.js";
import { createChatSuggestionsSlot } from "./suggestions-slot.js";
import { createReaderChatModelPanel } from "./model-panel.js";
import { createChatSurfaceStack } from "@biliscript/reader/views/chat-popovers";
import { createChatSetupFlow, MISSING_CHAT_KEY_TAG } from "./setup-flow.js";
import { onReaderSettingsClosed, onReaderSettingsOpened } from "../settings-mode.js";
import { createChatLiveBridge } from "./live-bridge.js";
import { createChatInputImages } from "@biliscript/reader/chat/chat-input-images";
import {
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  expandSlashSkillTurn,
  matchLeadingSlashSkill,
  type SlashSkillMeta
} from "../../chat/slash-skills.js";
import {
  buildMentionInjectedOutgoingPrompt,
  collectAtMentionCandidates,
  formatMentionDisplayText,
  type BiliVideoPartItem
} from "../../chat/at-mentions.js";
import {
  buildQuoteInjectedOutgoingPrompt,
  type ChatMessageQuote
} from "@biliscript/reader/chat/message-quote";
import { createChatSlashSkillsUi } from "./slash-skills-ui.js";
import { createChatQuoteUi } from "./quote-ui.js";
import {
  createChatInputFileIntake,
  createChatInputTextAttachments
} from "@biliscript/reader/chat/chat-input-attachments";
import { createChatAtMentionsUi } from "./at-mentions-ui.js";
import { createCollectionActions } from "./collection-actions.js";
import { resolveActiveSubtitleStore } from "../../subtitle/store-client.js";
import { AGENT_BRIDGE_TOKEN_STORAGE_KEY } from "../../agent-bridge/auth.js";
import { createChatMcpMenu, ENABLE_AGENT_BRIDGE_STORAGE_KEY } from "./mcp-menu.js";
import { CHAT_MCP_PREFS_STORAGE_KEY } from "../../chat/mcp-prefs.js";
import { createReaderChatComposer } from "@biliscript/reader/views/chat-tab-composer";
import { createScrollFollowController } from "./scroll-follow.js";
import { createImageSupportGate } from "../../chat/image-support.js";
import { createScreenshotCaptureSession } from "../../screenshot/capture-session.js";

import {
  requestSubtitleRefresh,
  setChatTabOutsideClickHandler,
  subscribeReaderPresenter
} from "../event-bus.js";
import { activateScriptTab, consumeNoteDraftReturnTab } from "../script-tab-activation.js";
import { kickSubtitleFetch } from "../../subtitle/kick-subtitle-fetch.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { ensureReaderChatStyles } from "../../shared/style-injector.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  ensureFullscreenOverlay,
  getFullscreenLiveOverlay,
  getLiveController,
  startLiveCompanion,
  stopLiveCompanion
} from "../../live/live-companion-session.js";
import { getSiteRuntimeVideoElement } from "../../core/site-video-probe.js";
import { getSidePanelBridgeRuntime, resolveActiveVideoUrl } from "../../shared/side-panel-runtime-hooks.js";
import type { SidePanelMigrationChatDraft } from "../../shared/side-panel-protocol.js";
import {
  migrationDraftImageToImagePart,
  registerChatMigrationHooks
} from "../window/side-panel-migration.js";
import { captureActiveClipVideoFrames } from "../../chat/clip-video-frame-capture.js";
import type { VideoFrameCaptureRequest } from "@biliscript/core/ai/types";
import { seekReadingTarget } from "../sync.js";
import { nativeVideoState, syncNativeVideoToggleBar } from "../native-video-state.js";
import {
  disposeReaderPlayerSession,
  ensureReaderPlayerSession
} from "../player-session.js";
import {
  invalidateReaderUndoAction,
  syncReaderUndoCapsuleLayout
} from "../undo-controller.js";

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
    modelChipLogo: requireChatChild(modelChip, ".chat-model-chip-logo"),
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
    historyNewBtn: activeById(ids.readingChatHistoryNewBtn, "button"),
    compactChatBtn: activeById(ids.readingChatCompactBtn, "button"),
    historyBtn: activeById(ids.readingChatHistoryBtn, "button"),
    moreBtn: activeById(ids.readingChatMoreBtn, "button"),
    moreMenu: activeById(ids.readingChatMoreMenu),
    batchBtn: activeById(ids.readingChatBatchBtn, "button"),
    batchPopover: activeById(ids.readingChatBatchPopover),
    batchBar: activeById(ids.readingChatBatchBar),
    displaySettingsBtn: activeById(ids.readingChatDisplaySettingsBtn, "button"),
    lineHeightSlider: activeById(ids.readingChatLineHeight, "input"),
    lineHeightValue: activeById(ids.readingChatLineHeightValue),
    lineHeightResetBtn: activeById(ids.readingChatLineHeightResetBtn, "button"),
    paraSpacingSlider: activeById(ids.readingChatParagraphSpacing, "input"),
    paraSpacingValue: activeById(ids.readingChatParagraphSpacingValue),
    paraSpacingResetBtn: activeById(ids.readingChatParagraphSpacingResetBtn, "button"),
    historyPopover: activeById(ids.readingChatHistoryPopover),
    historyList: activeById(ids.readingChatHistoryList),
    historyClearBtn: activeById(ids.readingChatHistoryClearBtn, "button"),
    historyBackBtn: activeById(ids.readingChatHistoryBackBtn, "button"),
    historyMainBtn: activeById(ids.readingChatHistoryMainBtn, "button"),
    historyLibraryBtn: activeById(ids.readingChatHistoryLibraryBtn, "button"),
    historyTasksBtn: activeById(ids.readingChatHistoryTasksBtn, "button"),
    historyOpenWorkbenchBtn: activeById(ids.readingChatHistoryOpenWorkbenchBtn, "button"),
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
const general = generalPanel();
const videoContextButton = els.root.querySelector<HTMLButtonElement>(".chat-video-context");
const videoInputPlaceholder = els.input.placeholder;
const videoPanel = general ? undefined : pageReader();
const workspacePanel = general ?? videoPanel;
const workbenchVideo = isWorkbenchVideoReader();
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
  if (chatSessionState.videoContextRemoved && els.nativeVideoBar) {
    els.nativeVideoBar.hidden = true;
    return;
  }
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
    void composer.sendViaInputBox(prompt, { preserveDraft: true, restoreOnReject: true });
  }
});

function hasVideoContext(): boolean {
  return !general && !chatSessionState.videoContextRemoved && chatSessionState.contextData?.isVideoContext !== false;
}

function syncToolsVideoContextItems(): void {
  if (videoContextButton) {
    const removed = chatSessionState.videoContextRemoved;
    const label = removed ? "附上视频字幕" : "移除视频字幕";
    videoContextButton.setAttribute("aria-pressed", String(!removed));
    videoContextButton.setAttribute("aria-label", label);
    videoContextButton.title = label;
    requireChatChild(videoContextButton, "span").textContent = removed ? label : "视频字幕";
    els.input.placeholder = removed ? "输入问题" : videoInputPlaceholder;
    syncChatNativeVideoUi();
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
  syncMicrophone: () => dictation.sync(),
  hideHistoryPopover: () => surfaceStack.close("history", { focus: "none" }),
  hideMoreMenu: () => surfaceStack.close("more")
});

const inputImages = createChatInputImages({
  strip: els.imageStrip,
  onChange: chatDraftChanged,
  onReject: (message) => messagesNotice.show(message, 4000),
  onPendingChange: () => composer.updateSendBtnState(),
  focusInput: () => els.input.focus({ preventScroll: true })
});

const slashSkillsUi = createChatSlashSkillsUi({
  input: els.input,
  menu: els.slashMenu,
  storage: chrome.storage.local,
  isVideoContextAvailable: hasVideoContext,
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
  ...(state.clip.site === "bilibili" ? {
    pickCollection: (source, query) => collectionActions.pickForChat(source, query)
  } : {}),
  input: els.input,
  menu: els.mentionMenu,
  mentionBar: els.mentionBar,
  isVideoContextAvailable: hasVideoContext,
  loadCandidates: () => {
    const store = resolveActiveSubtitleStore();
    return collectAtMentionCandidates({
      currentSite: state.clip.site,
      currentBvid: state.clip.bvid,
      currentCid: state.clip.cid,
      currentPageIndex: state.clip.pageIndex,
      currentTitle: state.clip.title,
      subtitleSegmentationStrategy: state.settings?.subtitleSegmentationStrategy,
      listPageHeaders: () => store.listPageHeaders(),
      listConversationMetas: () => store.listConversationMetas(),
      listNoteHighlights: () => store.listNoteHighlights(),
      listOpenTabs: async () => {
        const resp = await sendRuntimeMessage({ type: "cross-video-tab", op: "list" }).catch(() => null);
        return resp?.ok && Array.isArray(resp.tabs) ? resp.tabs : [];
      },
      listCurrentBiliParts: loadCurrentBiliPartsForMentions
    });
  },
  onAttachedChange: () => { composer.autosizeInput(); chatDraftChanged(); },
  onInputMutated: () => {
    slashSkillsUi.syncFromInput();
    composer.autosizeInput();
  },
  onNotice: (message, autoHideMs) => inputNotice.show(message, autoHideMs),
  surfaceStack
});

const browserControl = createBrowserControl(activeById(ids.readingChatBrowserPill, "button"), message => {
  messagesNotice.show(message, 6500);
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

function slashSkillContext() {
  const site = chatSessionState.contextData?.site ?? state.clip.site;
  const caps = getSiteCapabilities(site);
  return {
    isVideoContext: hasVideoContext(),
    site,
    supportsHotComments: caps.supportsHotComments,
    includeComments: caps.supportsHotComments,
    supportsDanmaku: caps.supportsDanmaku,
    includeDanmaku: caps.supportsDanmaku,
    notePromptPreset: state.settings?.notePromptPreset,
    noteCustomPrompt: state.settings?.noteCustomPrompt,
    noteIncludeKeyframes: Boolean(state.settings?.noteIncludeKeyframes),
    customSkills: slashSkillsUi.getCustomSkills()
  };
}

const inputTextFiles = createChatInputTextAttachments({
  strip: els.fileStrip,
  onReject: (message) => messagesNotice.show(message, 4000),
  onPendingChange: () => composer.updateSendBtnState(),
  onChange: () => { composer.updateSendBtnState(); chatDraftChanged(); },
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
    els.historyPopover?.hidden !== false &&
    (!els.noteDraftDrawer || Boolean(els.noteDraftDrawer.hidden)),
  onQuoteChange: () => { composer.updateSendBtnState(); chatDraftChanged(); }
});

function isLiveCompanionAllowed(): boolean {
  return !general && supportsLiveCompanion() && getSiteCapabilities(state.clip.site).supportsLiveCompanion;
}

const composer = createReaderChatComposer({
  els: {
    input: els.input,
    sendBtn: els.sendBtn
  },
  chatRuntime: {
    get followUps() { return chatDomain.followUps; },
    sendManualTurn: (text, options, reverse) => {
      clearPendingQuickActionRetry();
      setupFlow.clearViewHold();
      return chatDomain.sendManualTurn(text, options, reverse);
    },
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
  getSendOnEnter: () => state.settings.chatSendOnEnter,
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
    const collectionLinks = attachedMentions.flatMap(item => item.category === "collection-video" && item.url ? [item.url] : []);
    const attachedQuote = chatQuoteUi.getQuote();
    pendingMentionIds = attachedMentions.map((item) => item.id);
    pendingQuote = attachedQuote;
    const prefix = explainIntentController.buildFollowUpPrompt("");
    if (!attached && !attachedMentions.length && !attachedQuote && !prefix) return null;
    const raw = attached ? slashSkillsUi.extractSupplement(rawText) : rawText;
    const context = attached ? slashSkillContext() : null;
    const signature = captureLiveClipSignature();
    const prepare = (value: string) => {
      const supplement = value.trim() ? prefix + value : "";
      const expanded = attached && context ? expandSlashSkillTurn(attached, supplement, context) : null;
      const userInput = expanded?.userInput ?? (supplement || value.trim());
      const display = attachedMentions.length ? formatMentionDisplayText(userInput, attachedMentions) : userInput;
      let outgoingPrompt = expanded?.outgoingPrompt ?? userInput;
      if (attachedMentions.length) outgoingPrompt = buildMentionInjectedOutgoingPrompt(outgoingPrompt, attachedMentions);
      if (attachedQuote) outgoingPrompt = buildQuoteInjectedOutgoingPrompt(outgoingPrompt, attachedQuote);
      return {
        text: expanded?.historyContent ?? display,
        options: {
          ...(attachedQuote ? { quote: attachedQuote } : {}),
          ...(collectionLinks.length ? { collectionLinks } : {}),
          outgoingPrompt,
          ...(expanded ? {
            slashSkill: expanded.skillMeta,
            userInput: display,
            turnKind: expanded.turnKind,
            forceWebSearch: expanded.forceWebSearch,
            ...(isVideoNoteTurn(expanded.turnKind) ? { expectedClipSignature: signature } : {})
          } : {})
        }
      };
    };
    const prepared = prepare(raw);
    return { text: prepared.text, options: { ...prepared.options, followUpEdit: { text: raw, prepare } } };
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
  }
});

setWidgetFollowUpHandler((block, quote, repair) => {
  if (!els.messages.contains(block)) return;
  if (chatQuoteUi.hasQuote()) {
    inputNotice.show("输入框已有引用，请先发送或移除后再试。", 4000);
    return;
  }
  if (repair) {
    if (els.input.value.trim() || slashSkillsUi.hasAttachedSkill()) {
      inputNotice.show("输入框已有草稿，请先发送或清空后再修复工具。", 4000);
      return;
    }
    els.input.value = "请根据引用的诊断信息修复这段交互工具，保留原有功能，输出完整可运行的 widget。";
    composer.autosizeInput();
  }
  chatQuoteUi.setQuote({ sourceRole: "assistant", text: quote }, { focusInput: true });
});

const dictation = createChatDictation({
  input: els.input,
  root: els.root,
  isLive: () => isLiveCompanionAllowed() && liveBridge.isActive(),
  stopSpeech: () => chatDomain.stopSpeech(),
  onChange: () => composer.autosizeInput(),
  showNotice: message => messagesNotice.show(message, 6000),
  getSkillPrefix: () => matchLeadingSlashSkill(els.input.value, slashSkillsUi.getAllSkills())?.prefixEnd ?? 0,
  getConversation: () => chatSessionState.currentConversationId || ""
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

const workspaceRoot = workspacePanel ? activeById(ids.readingView) : null;
const workbenchVideoSourceLink = (() => {
  if (!workbenchVideo || !workspaceRoot) return null;
  const copy = workspaceRoot.querySelector(".biliscript-reading-header-copy");
  if (!copy) return null;
  const link = document.createElement("a");
  link.className = "workbench-video-source-link";
  link.textContent = "打开原视频";
  link.target = "_blank";
  link.rel = "noreferrer noopener";
  link.hidden = true;
  copy.append(link);
  return link;
})();

function sanitizeHttpUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function resolveWorkbenchVideoUrl(): string {
  const meta = chatSessionState.currentConversationMeta;
  const direct = sanitizeHttpUrl(String(chatSessionState.contextData?.url || meta?.contextUrl || "").trim());
  if (direct) return direct;
  const ref = parseVideoRef(meta?.contextRef);
  if (!ref) return "";
  const pageIndex = typeof meta?.contextRef?.pageIndex === "number" ? meta.contextRef.pageIndex : undefined;
  return sanitizeHttpUrl(buildCanonicalVideoUrl(ref, pageIndex) || "");
}

function syncWorkbenchVideoHeader(): void {
  videoPanel?.conversationChanged(window, chatSessionState.currentConversationId);
  if (!workbenchVideo) return;
  const meta = chatSessionState.currentConversationMeta;
  const titleText = String(meta?.title || meta?.contextTitle || "视频会话").trim();
  const title = workspaceRoot?.querySelector<HTMLElement>(".general-chat-title");
  if (title) {
    title.textContent = titleText;
    title.title = titleText;
  }
  const url = resolveWorkbenchVideoUrl();
  if (workbenchVideoSourceLink) {
    workbenchVideoSourceLink.hidden = !url;
    if (url) workbenchVideoSourceLink.href = url;
    else workbenchVideoSourceLink.removeAttribute("href");
  }
}

function openWorkbenchVideoAt(seconds: number): number | null {
  const safe = resolveWorkbenchVideoUrl();
  if (!safe) {
    messagesNotice.show("没有可用的原视频链接。", 4000);
    return null;
  }
  const targetTime = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const parsed = new URL(safe);
  parsed.searchParams.set("t", String(targetTime));
  window.open(parsed.href, "_blank", "noopener,noreferrer");
  return targetTime;
}

function updateVideoContext(removed: boolean) {
  if (removed && slashSkillsUi.requiresVideo()) slashSkillsUi.clearAttachedSkill();
  setVideoContextRemoved(removed);
  clearPendingQuickActionRetry();
  if (removed) {
    explainIntentController.hide();
    inputNotice.clear();
  }
  syncToolsVideoContextItems();
  suggestionsSlot.refresh();
  chatDomain.syncNoSubtitleNotice();
}

let chatWindowId: number | undefined;

async function bindVideoSession() {
  if (chatWindowId) await chatDomain.bindChatSession(chatWindowId);
}

let changingSegment = false;

async function changeVideoSegment(id: string, open: () => Promise<boolean>): Promise<boolean> {
  const generation = sessionGeneration;
  const previous = chatSessionState.currentConversationId;
  const draft = videoDrafts.capture();
  changingSegment = true;
  const card = els.input.closest<HTMLElement>(".chat-input-card:not([inert])");
  if (card) card.inert = true;
  try {
    const opened = await open();
    if (sessionClosed || generation !== sessionGeneration || !opened) return false;
    if (!previous || !chatWindowId) videoDrafts.save(previous, draft);
    videoDrafts.restore(id);
    videoDrafts.forget(id);
    await bindVideoSession();
    syncToolsVideoContextItems();
    return true;
  } finally {
    if (card) card.inert = false;
    changingSegment = false;
  }
}

async function openVideoConversation(id: string): Promise<boolean> {
  if (sessionClosed || !canChangeSegment()) return false;
  if (general) {
    general.open(id);
    return true;
  }
  const generation = sessionGeneration;
  if (!chatSessionState.savedConversations.some(item => item.id === id)) {
    await chatDomain.loadConversations().catch(() => {});
    if (sessionClosed || generation !== sessionGeneration || !canChangeSegment()) return false;
  }
  if (id !== chatSessionState.currentConversationId) {
    const opened = await changeVideoSegment(id, () => chatDomain.openConversation(id, { silentContextNotice: false }));
    if (!opened) {
      if (!sessionClosed && generation === sessionGeneration) {
        messagesNotice.show("没有找到对应的视频会话，请在侧栏刷新后重试。", 5000);
      }
      return false;
    }
  }
  videoPanel?.stayInChat();
  if (getReaderActiveScriptTab() !== "chat") {
    surfaceStack.close("history", { focus: "none" });
    await activateScriptTab("chat", { consumeIntent: false });
  }
  syncWorkbenchVideoHeader();
  els.input.focus({ preventScroll: true });
  return true;
}

const sidebarToggle = workspaceRoot?.querySelector<HTMLButtonElement>(".workspace-sidebar-toggle");
if (sidebarToggle) {
  sidebarToggle.onclick = () => {
    workspacePanel?.openSidebar?.();
  };
}
const generalStreamView = general
  ? createGeneralStreamView({
      activeSegmentId: general.activeSegmentId,
      parallel: general.isParallelWindow,
      onRequestReplay: () => chatDomain.renderConversationReplay(),
      onSegmentChanged: id => general.segmentChanged(id),
      onHistoryChanged(cards, currentId, pending) {
        const title = workspaceRoot?.querySelector<HTMLElement>(".general-chat-title");
        if (title) {
          title.title = title.textContent = cards.find(card => card.segmentId === currentId)?.title
            ?? (pending ? "新聊天" : "通用对话");
        }
        chatDomain.syncGeneralSegment(currentId ?? "");
        general.historyChanged(cards, currentId);
      }
    })
  : undefined;

function canChangeSegment(): boolean {
  if (changingSegment) return false;
  if (chatDomain.isTurnActive()) {
    inputNotice.show("请等回复完成或停止生成后再切换或删除聊天。", 4000);
    return false;
  }
  if (inputImages.isPending() || inputTextFiles.isPending()) {
    inputNotice.show("附件正在处理，请稍后再切换聊天。", 4000);
    return false;
  }
  dictation.close();
  chatDomain.stopSpeech();
  return true;
}

function selectSegment(id: string) {
  if (!canChangeSegment()) return;
  if (!chatSessionState.chatHistory.some(message => getMessageSegmentId(message) === id)) {
    messagesNotice.show("未找到这段对话，请刷新历史列表后重试。", 4000);
    return;
  }
  generalStreamView?.selectSegment(id);
  els.input.focus({ preventScroll: true });
}

async function deleteVideo(raw: string) {
  const id = parseConversationId(raw);
  if (!id) return;
  await chatDomain.loadConversations();
  await historyDeletion.deleteConversation(id);
}

function deleteSegment(id: string) {
  if (!canChangeSegment()) return;
  void historyDeletion.deleteSegment(id);
}

const chatDomain = createChatTabDomain({
  ...(generalStreamView ? { generalStreamView } : {}),
  messages: els.messages,
  input: els.input,
  ui: {
    onNewChat: startNewChatConversation,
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
    clearInputImages: () => inputImages.clear(),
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
    prepareForNewConversation: () => {
      dictation.close();
      clearPendingQuickActionRetry();
      setupFlow.invalidate();
      surfaceStack.closeAll("new-chat");
      lastObservedConversationId = "";
      chatDomain.cancelUserMessageEdit();
      clearSharedPages();
      slashSkillsUi.clearAttachedSkill();
      atMentionsUi.clearAttachedMentions();
      pendingQuote = null;
      chatQuoteUi.hidePop({ immediate: true });
      chatQuoteUi.clearQuote();
    },
    seekReadingTarget: (seconds) => workbenchVideo ? openWorkbenchVideoAt(seconds) : seekReadingTarget(seconds)
  },
  onConversationChanged: (change) => {
    clearPendingQuickActionRetry();
    const currentId = chatSessionState.currentConversationId;
    const switchedAway =
      Boolean(change.resetView || change.historyCleared) ||
      (lastObservedConversationId !== "" && currentId !== lastObservedConversationId);
    if (!general && initialized && !changingSegment && !sessionClosed && currentId !== lastObservedConversationId) {
      void bindVideoSession();
    }
    lastObservedConversationId = currentId;
    if (switchedAway) {
      if (!general) {
        browserControl.sync(false);
        clearSharedPages();
      }
      dictation.close();
      pendingQuote = null;
      chatQuoteUi.hidePop({ immediate: true });
      chatQuoteUi.clearQuote();
    }
    if (change.historyCleared) {
      videoDrafts.clear();
      historyDeletion.settlePendingDeletion();
    }
    lists?.renderHistoryList();
    syncWorkbenchVideoHeader();
    syncToolsVideoContextItems();
    void noteDraftDrawer.refresh();
    if (change.historyCleared) {
      els.historyList?.querySelector<HTMLButtonElement>(".chat-history-start-new")?.focus({ preventScroll: true });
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
  renderHistoryList: () => lists?.renderHistoryList(),
  storage: chrome.storage.local,
  ...(general ? {
    fetchContext: async () => ({
      kind: "payload" as const, tabUrl: "",
      payload: { isVideoContext: false, aiSystemPrompt: chatSessionState.aiPrefs.aiSystemPrompt }
    })
  } : workbenchVideo ? {
    fetchContext: async () => ({ kind: "no-tab" as const, tabUrl: "" })
  } : {}),
  clip: () => state.clip,
  settings: () => state.settings,
  getPageUrl: resolveActiveVideoUrl,
  isSessionClosed: () => sessionClosed,
  isReaderTranscribing,
  asrNotice: els.asrNotice,
  pageBvid: () => extractVideoId(resolveActiveVideoUrl()),
  startSubtitleFetch,
  subscribeStatusPhase: subscribeSubtitleStatusPhase,
  onWaitingChange: (waiting) => {
    dictation.setWaiting(waiting);
    composer.setSubtitleWaitUi(waiting);
  },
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
  canUseVideoFrameTool: async () => !general && await imageSupportGate.supportsImages(),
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
  captureCurrentVideoFrame: (request?: VideoFrameCaptureRequest, signal?: AbortSignal) =>
    captureActiveClipVideoFrames({
      target: {
        site: state.clip.site,
        bvid: state.clip.bvid,
        cid: state.clip.cid,
        ...(state.clip.contentKind !== "ugc" ? { contentKind: state.clip.contentKind } : {}),
        ...(state.clip.aid ? { aid: state.clip.aid } : {}),
        ...(state.clip.epId ? { epId: state.clip.epId } : {})
      },
      ...(request !== undefined ? { request } : {}),
      ...(signal !== undefined ? { signal } : {})
    }),
  getSpeechVolume: () => CHAT_DISPLAY_SLIDER_SPECS.speechVoiceVolume.normalize(state.settings?.speechVoiceVolume) / 100,
  connectPort: async (): Promise<ChatRuntimePort> => {
    if (sessionClosed) {
      throw new Error("阅读模式已关闭，对话已中止。");
    }
    const connection = await openOffscreenPort({
      name: OFFSCREEN_CHAT_PORT_NAME,
      policy: "stateful"
    });
    return {
      name: connection.name,
      postMessage(message) {
        connection.postMessage(message);
      },
      disconnect() {
        connection.close();
      },
      onMessage: {
        addListener(listener) {
          connection.onMessage(listener);
        }
      },
      onDisconnect: {
        addListener(listener) {
          connection.onDisconnect(() => listener());
        }
      }
    };
  },
  isLiveActive: () => isLiveCompanionAllowed() && liveBridge.isActive(),
  onAppendToNote: (historyIndex, raw) => noteDraftDrawer.appendReply(historyIndex, raw),
  getNoteExportTarget: () => normalizeNoteExportTarget(state.settings?.noteExportTarget),
  expandSlashSkill: (skill, userInput) => expandSlashSkillTurn(skill, userInput, slashSkillContext()),
  getAvailableSlashSkills: () => slashSkillsUi.getAllSkills(),
  consumeAttachedSlashSkill: (expectedSkillId) => slashSkillsUi.consumeAttachedSkill(expectedSkillId),
  browserControl,
  getMcpSelection: () => chatMcpMenu.getSelection(),
  onTurnCommitted: (info) => {
    const activeUrl = resolveActiveVideoUrl();
    const committedShortsVideoId = isYoutubeShortsPage(activeUrl) ? extractYoutubeVideoId(activeUrl) : "";
    if (committedShortsVideoId) {
      shortsSwipeCoordinator.clearDraft(committedShortsVideoId);
    }
    void handleCommittedChatTurnForNotes(info, {
      isSessionClosed: () => sessionClosed,
      onNotice: (message, autoHideMs, options) => messagesNotice.show(message, autoHideMs, options)
    });
  }
});

function getBatchVideo() {
  const clip = state.clip;
  if (general || clip.site !== "bilibili" || clip.contentKind === "bangumi") return null;
  const url = resolveActiveVideoUrl();
  const target = parseBiliUrlTarget(url);
  if (target?.kind === "bangumi") return null;
  if (target?.kind === "cheese" || clip.contentKind === "cheese") {
    const epId = target?.kind === "cheese" && target.targetType === "ep" ? target.id : clip.epId;
    const bvid = encodeBiliEpisodeStorageKey("cheese", epId);
    return bvid ? { bvid, cid: clip.cid, pageIndex: clip.pageIndex, url } : null;
  }
  const bvid = target?.kind === "ugc" ? target.bvid : clip.bvid;
  if (!bvid) return null;
  const pageIndex = extractPageIndex(url);
  const current = bvid === clip.bvid && pageIndex === clip.pageIndex;
  return {
    bvid, cid: current ? clip.cid : "", pageIndex,
    mid: current ? clip.authorMid : "", url
  };
}

const backgroundBatch = createBackgroundBatchClient({
  getBatchVideo,
  model: () => parseModelOptionValue(modelPanel.getSelectedValue()),
  render: snapshot => {
    if (!sessionClosed && (general || getBatchVideo())) batchUi.render(snapshot);
  },
  notice: text => messagesNotice.show(text, 5000)
});

function visibleBackgroundBatch() {
  return general || getBatchVideo() ? backgroundBatch.snapshot() : null;
}

const defaultBatchPrompt = () =>
  String(state.settings?.playerAiQuickPrompt || "").trim() || DEFAULT_PLAYER_AI_QUICK_PROMPT;

const collectionActions = createCollectionActions({
  input: els.input,
  batch: backgroundBatch,
  models: () => modelPanel,
  mentions: atMentionsUi,
  defaultPrompt: defaultBatchPrompt,
  notice: text => messagesNotice.show(text, 5000)
});

const batchUi = createChatBatchUi({
  onPickCollection: collectionActions.pickCollection,
  background: backgroundBatch.directory,
  triggerBtn: els.batchBtn,
  exitFocusTarget: els.moreBtn ?? els.batchBtn,
  popoverEl: els.batchPopover,
  barEl: els.batchBar,
  surfaceStack,
  getDefaultPrompt: defaultBatchPrompt,
  onRetry: async (indices) => {
    const remote = visibleBackgroundBatch();
    if (!remote) return;
    const approved = await confirmDialog({
      title: indices.length === 1 ? "重试这项总结？" : `重试 ${indices.length} 项失败的总结？`,
      message: "后台将沿用原模型、提示词和覆盖策略。转写或总结可能再次计费。",
      confirmText: "开始重试"
    });
    if (approved && !sessionClosed && visibleBackgroundBatch()?.background.id === remote.background.id) {
      backgroundBatch.control("retry", [...indices]);
    }
  },
  onPause: () => backgroundBatch.control("pause"),
  onResume: () => backgroundBatch.control("resume"),
  onStop: () => backgroundBatch.control("stop"),
  onDismissSummary: () => backgroundBatch.control("dismiss"),
  onSelectItem: (item) => {
    if (item.conversationId) void openVideoConversation(item.conversationId);
  }
});

async function openGeneralChat(target?: GeneralChatTarget): Promise<void> {
  if (!canChangeSegment()) return;
  surfaceStack.close("more");
  if (state.settings.generalChatMode === "off") {
    messagesNotice.show("通用对话已关闭，请在「外观与阅读」中开启。", 6000);
    return;
  }
  const tabId = getSidePanelBridgeRuntime()?.tabId;
  const windowId = tabId ? (await chrome.windows.getCurrent()).id : undefined;
  const result = await chrome.runtime.sendMessage({ type: "open-general-chat", tabId, windowId, target }).catch(() => null);
  if (!result || typeof result !== "object" || !("ok" in result) || !result.ok) {
    messagesNotice.show("无法从网页打开侧栏，请右键点击扩展图标，选择「打开通用对话」。", 6000);
  }
}

const deletionDeps: HistoryDeletionDeps = {
  onDeleteError: () => messagesNotice.show("删除聊天失败，请刷新历史记录后重试。", 4000),
  onSegmentHistory(messages, removedId) {
    if (!general || sessionClosed) return;
    applyConversationIdentity({ history: messages });
    if (removedId) chatDomain.forgetGeneralSegment(removedId);
    chatDomain.renderConversationReplay();
  },
  deleteById: (id) => chatDomain.deleteConversation(id),
  isTurnActive: () => chatDomain.isTurnActive(),
  confirmDeleteCurrent: (message) => confirmDialog({ message, confirmText: "删除", danger: true })
};
const historyPopover = els.historyPopover;
const lists = historyPopover && els.historyList ? createReaderChatLists({
  ...deletionDeps,
  historyPopover,
  historyList: els.historyList,
  historyClearBtn: els.historyClearBtn,
  historyBackBtn: els.historyBackBtn,
  openGeneralSegment: segmentId => openGeneralChat({ segmentId }),
  applyById: async (id) => {
    const item = chatSessionState.savedConversations.find(entry => entry.id === id);
    if (item?.isVideoContext === false) {
      await openGeneralChat();
      return true;
    }
    return openVideoConversation(id);
  },
  startNewConversation: startFreshConversation,
  hideHistoryPopover: () => surfaceStack.close("history", { focus: "input" })
}) : null;
const historyDeletion = lists ?? createHistoryDeletion(deletionDeps);

const historyHost = historyPopover?.closest<HTMLElement>(".chat-history-host");
const historyScrim = historyHost?.querySelector<HTMLElement>(".chat-history-scrim") ?? null;
let releaseHistoryFocus: (() => void) | undefined;
if (els.historyBtn && lists && historyPopover) surfaceStack.register({
  id: "history",
  kind: "sheet",
  element: historyPopover,
  trigger: els.historyBtn,
  escPriority: 30,
  sheetTitleSelector: ".chat-history-popover-title",
  sheetTransition: "drawer-left",
  sheetScrim: historyScrim,
  dismissOnOutsideClick: false,
  openFocusTarget: els.historyBackBtn,
  exitFocusTarget: els.historyBtn,
  syncTriggerPopupAria: true,
  inputFocusTarget: els.input,
  onOpen: () => {
    chatQuoteUi.hidePop({ immediate: true });
    if (els.historyOpenWorkbenchBtn) {
      els.historyOpenWorkbenchBtn.hidden = Boolean(workspacePanel?.workbench) || state.settings.generalChatMode === "off";
    }
    lists.resetSearch();
    if (historyHost) {
      const restore = isolateHostSiblings(historyHost);
      const scope = createFocusScope(historyPopover, {
        initialFocus: els.historyBackBtn,
        isActive: () => !historyHost.closest("[inert]")
      });
      releaseHistoryFocus = () => {
        scope.dispose(false);
        restore();
      };
    }
    lists.resetScrollState({ resetScrollTop: true });
    lists.renderHistoryList({ revealCurrent: true });
    lists.syncScrollState();
    syncReaderUndoCapsuleLayout();
  },
  onClose: () => {
    releaseHistoryFocus?.();
    releaseHistoryFocus = undefined;
    lists?.cancelPendingSwitch();
    lists.resetSearch();
    lists.resetScrollState();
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
  syncTriggerPopupAria: true,
  onOpen: () => {
    const workbench = activeById(ids.chatWorkbenchBtn, "button");
    if (workbench) workbench.hidden = Boolean(workspacePanel?.workbench) || state.settings.generalChatMode === "off";
    const popout = els.moreMenu?.querySelector<HTMLButtonElement>(".general-popout");
    if (popout) popout.hidden = !pageReader()?.openWindow || state.settings.showReaderDetachButton === false ||
      (!general && !chatSessionState.savedConversations.some(item => item.id === chatSessionState.currentConversationId));
  },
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
    const compact = els.compactChatBtn;
    if (compact) {
      const enabled = chatDomain.canCompactConversation();
      compact.disabled = enabled !== true;
      if (typeof enabled !== "boolean") void enabled.then(ready => { compact.disabled = !ready; });
    }
    void chatMcpMenu.refresh({ discoverTools: true });
  }
});

const modelPanel = createReaderChatModelPanel({
  chip: els.modelChip,
  chipLogo: els.modelChipLogo,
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
  onFollowUpMode: value => {
    state.patchSettings({ chatFollowUpMode: normalizeSettingField("chatFollowUpMode", value) });
    chatDomain.refreshFollowUps();
  },
  onSelect: (value) => {
    if (value) messagesNotice.clear(MISSING_CHAT_KEY_TAG);
    refreshChatNativeVideoEligibility();
  },
  openSettings: () => {
    const { errorClass, providerId } = modelPanel.resolveSetupTarget();
    setupFlow.beginSetup(errorClass, { providerId });
  }
});

export async function getChatThinkingControls() {
  if (!initialized || sessionClosed) await modelPanel.reload();
  return { getThinkingView: modelPanel.getThinkingView, setThinkingLevel: modelPanel.setThinkingLevel };
}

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
  onClose: ({ restoreFocus }) => {
    const returnTab = consumeNoteDraftReturnTab();
    if (!returnTab || !restoreFocus) return false;
    void activateScriptTab(returnTab, { consumeIntent: false, persist: false }).then(() => {
      els.moreBtn?.focus({ preventScroll: true });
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
  scope.track(onReaderSettingsOpened(() => {
    surfaceStack.close("history", { focus: "none", animate: false });
    surfaceStack.close("more", { focus: "none" });
    dictation.close();
  }));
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
    quickActionGeneration += 1;
    clearPendingQuickActionRetry();
    if (!general) clearSharedPages();
    playerController.handleVideoContextChanged(nextSignature);
    setupFlow.invalidate();
    deactivateChatTabOverlays();
    atMentionsUi.invalidateCache();
    dismissConfirmDialog();
    chatDomain.handleHostClipChanged(nextShortsVideoId ? { preserveInput: true } : undefined);
    syncToolsVideoContextItems();
    if (nextShortsVideoId && els.input) {
      els.input.value = shortsSwipeCoordinator.loadDraft(nextShortsVideoId);
      composer.autosizeInput();
      composer.updateSendBtnState();
    }
    void noteDraftDrawer.handleVideoContextChanged();
  }));

  scope.track(collectionActions.dispose);
  if (general || state.clip.site === "bilibili") {
    scope.track(backgroundBatch.subscribe());
    scope.track(contentEventBus.on("clip:switch-settled", () => {
      batchUi.render(visibleBackgroundBatch());
    }));
  }
  scope.track(contentEventBus.on("side-panel:state-changed", ({ open }) => {
    if (!open && isNativeSidePanelHost()) {
      closeChatSession();
    }
  }));

  scope.track(subscribeReaderPresenter((event) => {
    if (event.kind === "subtitle-ready") {
      batchUi.render(visibleBackgroundBatch());
      chatDomain.scheduleLiveContextSync({ forceRefresh: false, preserveInput: true });
    }
  }));

  scope.track(watchStorageKeys(modelPanel.applyPreferenceChanges, {
    sync: ["aiSystemPrompt", "chatThinkingLevel", "webSearchEnabled", "chatFollowUpMode"],
    local: [MAGPIE_THINKING_LEVELS_STORAGE]
  }));
  scope.track(watchStorageKeys(() => {
    void refreshProvidersAfterExternalChange();
  }, {
    sync: ["aiProviders", "defaultModel", "defaultAiModel"],
    local: ["aiProviderKeys", AI_PROVIDER_MODELS_LOCAL_KEY]
  }));
  scope.track(watchStorageKeys(() => {
    if (isLiveCompanionAllowed()) void liveBridge.refreshTarget();
  }, {
    sync: ["aiProviders", "liveProviders", "activeLiveProviderId"],
    local: ["aiProviderKeys", "liveProviderKeys"]
  }));
  const unwatchPresentation = watchChatDisplaySettings((patch) => {
    syncMoreMenuSlidersPatch(patch);
  });
  const unwatchConversations = watchStorageKeys((changes) => {
    if (CONVERSATIONS_SYNC_SIGNAL_KEY in changes) {
      const signal = changes[CONVERSATIONS_SYNC_SIGNAL_KEY]?.newValue;
      const local = typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
      void applyConversationSyncSignal(signal, {
        waitForTurn: chatDomain.waitForTurn,
        ...(local !== undefined ? { storage: local } : {}),
        onCurrentUpdated: () => {
          if (general) ensureConversationId(GENERAL_MAIN_STREAM_ID);
          if (!chatDomain.isTurnActive()) chatDomain.renderInitialState();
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
            lists?.renderHistoryList();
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
      lists?.renderHistoryList();
    }
  }, {
    local: [CONVERSATIONS_SYNC_SIGNAL_KEY, CONVERSATIONS_STORAGE_KEY]
  });
  const chatSettingKeys = [
    "autoGenerateQuestions",
    "asrAutoFallback",
    "notePromptPreset",
    "noteCustomPrompt",
    "noteExportTarget",
    "noteDownloadSubdir",
    "noteIncludeKeyframes",
    "playerAiActionMode",
    "playerAiAutoExportNote"
  ] as const;
  const unwatchChatSettings = watchStorageKeys((changes) => {
    const patch: Record<string, unknown> = {};
    for (const key of chatSettingKeys) {
      if (key in changes) {
        patch[key] = normalizeSettingField(key, changes[key]?.newValue);
      }
    }
    if (Object.keys(patch).length > 0) {
      state.patchSettings(patch);
    }
    if ("autoGenerateQuestions" in patch) {
      suggestionsSlot.refresh();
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
  }, { sync: chatSettingKeys });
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
    lists?.renderHistoryList();
  }));
  scope.track(() => {
    unwatchCustomSlashSkills();
    unwatchChatSettings();
    unwatchConversations();
    unwatchPresentation();
  });

  scope.track(subscribeReaderOverviewSource(() => {
    if (!initialized || chatDomain.isStreaming() || chatSessionState.chatHistory.length) {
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
    dictation.close();
    clearPendingQuickActionRetry();
    chatDomain.cancelScrollFollow();
    scrollFollow.reset();
    chatDomain.invalidatePermissionRecovery();
    if (boundWin === getOpenerWindow()) {
      disposeReaderPlayerSession("panel-close");
    }
    void noteDraftDrawer.flushPendingSave();
    lists?.resetLiveHistoryDetail();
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
    dictation.close();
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
  const current = sessionTriggerScope;
  sessionTriggerScope = null;
  current?.dispose();
}

const draftEditor: ComposerDraftEditor = {
  ...(!general ? { videoContext: {
    removed: () => Boolean(chatSessionState.currentConversationId) && chatSessionState.videoContextRemoved,
    restore: updateVideoContext
  } } : {}),
  input: els.input,
  images: inputImages,
  files: inputTextFiles,
  getMentions: atMentionsUi.getAttachedMentions,
  setMentions(items) {
    atMentionsUi.clearAttachedMentions();
    atMentionsUi.restoreAttachedMentions(items);
  },
  getQuote: chatQuoteUi.getQuote,
  setQuote: quote => quote ? chatQuoteUi.restoreQuote(quote) : chatQuoteUi.clearQuote(),
  resize: () => { slashSkillsUi.syncFromInput(); composer.autosizeInput(); composer.updateSendBtnState(); },
};
const composerDraft = createComposerDraft(draftEditor);
const videoDrafts = createSegmentDrafts(composerDraft);
function openSettings() {
  if (!state.reader.readingSettingsExpanded) liveBridge.openChatSettings();
}

const workspace = createReaderWorkspace({
  attachMaterial: composerDraft.attachMaterial,
  openGeneralChat: segmentId => void openGeneralChat({ segmentId }),
  openVideoChat: id => void openVideoConversation(id),
  openSidebar: () => void openChatHistoryPopover(),
  back() {
    if (getReaderActiveScriptTab() !== "chat") void activateScriptTab("chat", { consumeIntent: false });
    else els.input.focus({ preventScroll: true });
  }
});

function onWindowEscapeKey(event: KeyboardEvent): void {
  if (workspace.escape(event)) return;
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
  void sendRuntimeMessage({ type: "ensure-offscreen" }).catch(() => null);
  await Promise.all([
    modelPanel.reload(),
    chatDomain.loadConversations(),
    workbenchVideo ? Promise.resolve(false) : chatDomain.loadContextState({ deferRestore: true }),
    slashSkillsUi.reloadCustomSkills(),
    chatMcpMenu.reloadPrefs(),
    isLiveCompanionAllowed() ? liveBridge.refreshTarget() : Promise.resolve()
  ]);
  if (isStale()) {
    deactivateSessionTriggers();
    return;
  }
  if (general) {
    const id = parseConversationId(general.id);
    if (!id) throw new Error("通用对话标识无效");
    if (chatSessionState.savedConversations.some(item => item.id === id && !item.isVideoContext)) {
      await chatDomain.openConversation(id);
    }
    ensureConversationId(id);
  } else if (!workbenchVideo) {
    await chatDomain.restoreLatestConversation();
  }
  if (isStale()) {
    deactivateSessionTriggers();
    return;
  }
  chatDomain.renderInitialState();
  syncToolsVideoContextItems();
  const view = {
    deleteVideo,
    deleteSegment,
    openSettings,
    attachMaterial: composerDraft.attachMaterial,
    cancelDictation: () => dictation.close()
  };
  const editor = {
    ...draftEditor,
    ...view,
    pickCollection: collectionActions.pickForChat,
    notice: (text: string) => messagesNotice.show(text, 5000)
  };
  const pageButton = els.toolsMenu?.querySelector<HTMLButtonElement>(".general-page-add");
  function bindPagePicker({ openPagePicker }: ReturnType<typeof initChatPages>) {
    if (!pageButton) return;
    pageButton.onclick = event => {
      event.stopPropagation();
      surfaceStack.close("tools", { restoreFocus: false });
      openPagePicker();
    };
  }
  const popout = workspaceRoot?.querySelector<HTMLButtonElement>(".general-popout");
  const openWindow = pageReader()?.openWindow;
  if (popout && openWindow) {
    popout.onclick = () => {
      surfaceStack.close("more");
      void openWindow().catch(() => messagesNotice.show("无法弹出独立窗口，请重试。", 4000));
    };
  }
  if (general) {
    bindPagePicker(initGeneralComposer(general, {
      ...editor,
      newSegment: () => void startNewChatConversation(),
      followLatest() {
        chatDomain.setAutoScroll(true);
        chatDomain.scrollToBottom(true, { instant: true });
        scrollFollow.reset();
      },
      selectSegment,
      openCollection: collectionActions.openCollection
    }, composerDraft));
    await chatDomain.bindChatSession(general.windowId);
    connectGeneralComposer(general);
  } else {
    bindChatDraft(composerDraft);
    if (pageButton) bindPagePicker(initChatPages(editor));
    const id: unknown = chrome.windows?.getCurrent
      ? (await chrome.windows.getCurrent()).id
      : await chrome.runtime.sendMessage({ type: CHAT_WINDOW });
    if (isStale()) return;
    if (typeof id === "number" && id > 0) chatWindowId = id;
    await bindVideoSession();
  }
  void noteDraftDrawer.refresh();
  refreshChatNativeVideoEligibility();
  initialized = true;
  videoPanel?.connect(window, {
    ...view,
    async select(action) {
      if (typeof action === "object") {
        await openVideoConversation(action.conversationId);
        return;
      }
      if (action === "new") await startNewChatConversation();
      else await activateScriptTab(action, { consumeIntent: false, persist: false });
    }
  });
  if (consumeIntent) {
    await explainIntentController.consumeIfPending();
  }
}

async function restoreChatSession(): Promise<void> {
  const generation = ++sessionGeneration;
  const isStale = () => sessionClosed || generation !== sessionGeneration;
  const liveAllowed = isLiveCompanionAllowed();
  if (liveAllowed) {
    liveBridge.bindHooksIfSupported();
    void liveBridge.refreshTarget();
  }
  void chatMcpMenu.reloadPrefs();
  const [ok] = await Promise.all([
    chatDomain.loadContextState({ silent: true, deferRestore: true }).catch(() => false),
    modelPanel.reload().catch(() => null)
  ]);
  if (isStale()) {
    return;
  }
  if (!ok) {
    return;
  }
  const restored = await chatDomain.restoreLatestConversation();
  if (isStale()) {
    return;
  }
  await bindVideoSession();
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
  dictation.close();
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
  dictation.close();
  screenshotSession.cancel();
  chatQuoteUi.hidePop({ immediate: true });
  surfaceStack.closeAll("all");
  chatDomain.closeImageViewer({ restoreFocus: false });
  inputImages.closeViewer(false);
  inputTextFiles.closeViewer(false);
}

export function closeChatSession(): void {
  browserControl.sync(false);
  sessionGeneration += 1;
  sessionClosed = true;
  chatDomain.unbindChatSession();
  dictation.close();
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
  workspace.dispose();
  if (!general) clearSharedPages();
  videoDrafts.clear();
  chatDomain.closeSession({ resetRuntime: initialized });
  liveBridge.closeSession();
  if (!initialized) {
    deactivateSessionTriggers();
    return;
  }
  deactivateChatTabOverlays();
  lists?.cancelPendingSwitch();
  historyDeletion.settlePendingDeletion();
  lists?.resetLiveHistoryDetail();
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

async function startFreshConversation(): Promise<boolean> {
  if (!canChangeSegment()) return false;
  if (general) {
    chatDomain.startGeneralNewSegment();
    return true;
  }
  return changeVideoSegment("", chatDomain.startNewConversation);
}

export async function startNewChatConversation(): Promise<void> {
  surfaceStack.closeAll("new-chat");
  const reader = pageReader();
  if (workbenchVideo || (general && reader?.tabId)) {
    if (canChangeSegment()) reader?.newChat();
    return;
  }
  if (!general && getReaderActiveScriptTab() !== "chat") {
    await activateScriptTab("chat", { consumeIntent: false });
  } else if (!initialized || sessionClosed) {
    await ensureChatTabActivated({ consumeIntent: false });
  }
  if (await startFreshConversation()) {
    reader?.stayInChat();
    els.input.focus({ preventScroll: true });
  }
}

export async function toggleChatHeaderSurface(kind: "history" | "more", event: MouseEvent): Promise<void> {
  event.stopPropagation();
  if (!initialized || sessionClosed) await ensureChatTabActivated({ consumeIntent: false });
  if (sessionClosed) return;
  if (kind === "history") {
    dictation.close();
    chatDomain.stopSpeech();
  } else {
    syncMoreMenuSlidersFromState();
  }
  surfaceStack.toggle(kind, event);
}

export async function openChatHistoryPopover(): Promise<void> {
  await ensureChatTabActivated({ consumeIntent: false });
  if (workspacePanel) return workspacePanel.openSidebar?.();
  chatDomain.stopSpeech();
  dictation.close();
  surfaceStack.open("history");
}

export async function startChatScreenshot(): Promise<void> {
  await ensureChatTabActivated({ consumeIntent: false });
  surfaceStack.closeAll("all");
  dictation.close();
  if (general || workbenchVideo) await captureGeneralScreenshot();
  else await screenshotSession.start();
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
  composer.updateSendBtnState();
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

  if (els.moreBtn) els.moreBtn.onclick = event => toggleChatHeaderSurface("more", event);
  if (els.historyBtn) els.historyBtn.onclick = event => toggleChatHeaderSurface("history", event);
  historyHost?.addEventListener("click", event => {
    const target = isElementNode(event.target) ? event.target : null;
    if (target && !historyPopover?.contains(target)) surfaceStack.close("history", { focus: "trigger" });
  });
  if (els.newChatBtn) els.newChatBtn.onclick = () => void startNewChatConversation();
  if (historyPopover) bindWorkspaceNavigation({
    newChat: els.historyNewBtn,
    chat: els.historyMainBtn,
    library: els.historyLibraryBtn,
    tasks: els.historyTasksBtn,
    openWorkbench: els.historyOpenWorkbenchBtn
  }, {
    closeDrawer: () => surfaceStack.close("history", { focus: "none", animate: false }),
    newChat: () => void startNewChatConversation(),
    chat: () => void openGeneralChat({ mainChat: true }),
    open: workspace.open,
    notify: message => messagesNotice.show(message, 5000)
  });
  for (const id of [ids.readingThemeSelect, ids.readingDetachBtn, ids.readingOverviewExportBtn]) {
    activeById(id)?.addEventListener("click", () => surfaceStack.close("more"));
  }
  els.compactChatBtn?.addEventListener("click", () => {
    surfaceStack.close("tools");
    chatDomain.compactConversation();
  });
  videoContextButton?.addEventListener("click", () => {
    if (chatDomain.isTurnActive()) {
      inputNotice.show("请等本轮结束或停止发送后再调整视频引用。", 4000);
      return;
    }
    updateVideoContext(!chatSessionState.videoContextRemoved);
    composerDraft.changed();
    els.input.focus({ preventScroll: true });
  });
  activeById(ids.chatWorkbenchBtn, "button")?.addEventListener("click", async () => {
    surfaceStack.close("more");
    await openWorkbench(message => messagesNotice.show(message, 5000));
  });
  els.nativeVideoToggle?.addEventListener("click", () => {
    nativeVideoState.toggle("chat");
  });
  syncChatNativeVideoUi();
  els.displaySettingsBtn?.addEventListener("click", () => {
    liveBridge.openChatSettings("appearance");
  });
  els.historyClearBtn?.addEventListener("click", () => {
    void chatDomain.clearConversations();
  });
  els.historyBackBtn?.addEventListener("click", () => {
    if (lists?.exitLiveHistoryDetail()) {
      return;
    }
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
    void startChatScreenshot();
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

async function refreshProvidersAfterExternalChange(): Promise<void> {
  const previousProviderId = modelPanel.isFollowingDefault()
    ? ""
    : String(modelPanel.getSelectedValue() || "").trim();
  await modelPanel.reload(previousProviderId ? { preferredProviderId: previousProviderId } : {});
  if (modelPanel.getSelectedValue()) messagesNotice.clear(MISSING_CHAT_KEY_TAG);
  if (!els.modelPanel.hidden) {
    modelPanel.renderPanel();
  }
  refreshChatNativeVideoEligibility();
  lists?.renderHistoryList();
  noteBar.refresh();
  const hasModels = modelPanel.hasSelectableModels();
  if (
    chatDomain.isTurnActive() ||
    setupFlow.isViewHeld() ||
    (hasModels && chatSessionState.chatHistory.length > 0 && !activeById(ids.readingChatOpenSettings)) ||
    (hasModels && chatDomain.hasPendingPermissionRecovery())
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
